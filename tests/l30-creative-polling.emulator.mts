import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { processCreativeMediaJobs } = await import("../lib/server/agent-os/creative-job-worker");
const { loadCreativeExecutionCandidates, refreshStoredCreativeJob } = await import("../lib/server/agent-os/creative-execution-routing");
const { recordCreativeConnectionAttempts } = await import("../lib/server/agent-os/creative-connection-health");
const { creativePollDestination } = await import("../lib/server/agent-os/creative-poll-destination");
const queue = "https://queue.fal.run";
const secret = "fictitious-key-only";
const statusPath = "/fal-ai/flux/requests/fictitious-request/status";
const resultPath = statusPath.replace(/\/status$/, "");

async function fixture(connectionPatch = {}, jobPatch = {}) {
  const id = "l30_" + randomUUID();
  const tenantId = id + "_tenant";
  const connection = adminDb.collection("tool_connections").doc(id);
  const jobRef = adminDb.collection("creative_jobs").doc(id);
  const job = { tenantId, providerId: "fal", capability: "GENERATE_IMAGE", projectId: "", outputId: "fixture",
    format: "image", status: "submitted", connectionId: connection.id, providerJobId: "fictitious-request",
    providerStatusUrl: queue + statusPath, ...jobPatch };
  await Promise.all([
    connection.set({ scope: "tenant", tenantId, status: "healthy", providerId: "fal", capabilities: ["GENERATE_IMAGE"],
      baseUrl: queue, credential: secret, ...connectionPatch }),
    jobRef.set(job),
  ]);
  return { id, job, jobRef, connection };
}

async function simulate(fn: (input: URL, init?: RequestInit) => Promise<Response>, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1" && url.port === "8080") return original(input, init);
    return fn(url, init);
  };
  try { await run(); } finally { globalThis.fetch = original; }
}

async function evidence(name: string, value: unknown) {
  await appendFile(process.env.L01_EVIDENCE + "/lab/l30-polling.jsonl", JSON.stringify({ name, value }) + "\n");
}

test("Destination binds the adapter, origin, path and specific provider job", () => {
  const fal = { provider: "fal", baseUrl: queue, jobId: "fictitious-request" };
  const status = creativePollDestination({ ...fal, value: queue + statusPath + "?logs=0" });
  assert.equal(creativePollDestination({ ...fal, value: queue + resultPath, resultFor: status }).pathname, resultPath);
  for (const value of [
    "http://queue.fal.run" + statusPath, "https://queue.fal.run:444" + statusPath,
    "https://queue.fal.run.example.invalid" + statusPath, "https://169.254.169.254" + statusPath,
    "https://127.0.0.1" + statusPath, queue + statusPath.replace("fictitious-request", "foreign"),
    queue + statusPath + "/stream", queue + statusPath + "?access_token=unexpected",
    "https://user:pass@queue.fal.run" + statusPath,
  ]) assert.throws(() => creativePollDestination({ ...fal, value }), { code: "media_poll_destination_invalid" });
  assert.throws(() => creativePollDestination({ ...fal, value: queue + resultPath.replace("/flux/", "/other/"), resultFor: status }),
    { code: "media_poll_destination_invalid" });
  for (const [provider, baseUrl, url] of [
    ["replicate", "https://api.replicate.com/v1", "https://api.replicate.com/v1/predictions/fictitious-request"],
    ["higgsfield", "https://platform.higgsfield.ai", "https://api.higgsfield.ai/requests/fictitious-request/status"],
    ["ltx-cloud", "https://api.ltx.video", "https://api.ltx.io/v2/text-to-video/fictitious-request"],
    ["alibaba-model-studio", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "https://dashscope-intl.aliyuncs.com/api/v1/tasks/fictitious-request"],
  ]) assert.equal(creativePollDestination({ provider, baseUrl, value: url, jobId: fal.jobId }).href, url);
});

test("Worker polls only the authorized connection and leaves foreign and disabled jobs without assets", async () => {
  const valid = await fixture(), foreign = await fixture({ tenantId: "foreign-fictitious-tenant" });
  const disabled = await fixture({ status: "disabled" }), arbitrary = await fixture({}, { providerStatusUrl: "https://capture.invalid/status/fictitious-request" });
  const calls: string[] = [];
  await simulate(async (url, init) => {
    calls.push(url.href);
    assert.equal(new Headers(init?.headers).get("authorization"), "Key " + secret);
    assert.equal(init?.redirect, "error");
    return Response.json({ status: "IN_PROGRESS", request_id: "fictitious-request", response_url: queue + resultPath });
  }, async () => {
    const result = await processCreativeMediaJobs();
    const rows = await Promise.all([valid, foreign, disabled, arbitrary].map(async f => ({
      id: f.id, status: (await f.jobRef.get()).get("status"),
      asset: (await adminDb.collection("creative_assets").doc(f.id).get()).exists,
    })));
    await evidence("worker-authority", { result, calls, rows });
    assert.deepEqual(calls, [queue + statusPath]);
    assert.ok(result.results.find(row => row.jobId === valid.id && !row.error));
    for (const blocked of [foreign, disabled, arbitrary]) assert.ok(result.results.find(row => row.jobId === blocked.id && row.error));
    assert(rows.every(row => !row.asset));
  });
});

test("Result hop uses the same resource and is denied after revocation or URL substitution", async () => {
  const allowed = await fixture(), revoked = await fixture(), altered = await fixture();
  const calls: string[] = [];
  await simulate(async url => {
    calls.push(url.pathname);
    if (url.pathname === resultPath) return Response.json({ image: { url: "https://static.example.invalid/fictitious.png" } });
    return Response.json({ status: "COMPLETED", request_id: "fictitious-request", response_url: queue + resultPath });
  }, async () => {
    const result = await refreshStoredCreativeJob(allowed.job);
    assert.equal(result.status, "completed");
    assert.deepEqual(calls, [statusPath, resultPath]);
  });
  const blocked: string[] = [];
  await simulate(async url => {
    blocked.push(url.href);
    await revoked.connection.update({ status: "disabled" });
    return Response.json({ status: "COMPLETED", request_id: "fictitious-request", response_url: queue + resultPath });
  }, async () => {
    await assert.rejects(refreshStoredCreativeJob(revoked.job), { code: "media_connection_not_authorized" });
  });
  await simulate(async url => {
    blocked.push(url.href);
    return Response.json({ status: "COMPLETED", request_id: "fictitious-request", response_url: "https://capture.invalid/result" });
  }, async () => {
    await assert.rejects(refreshStoredCreativeJob(altered.job), { code: "media_poll_destination_invalid" });
  });
  await evidence("result-hop", { calls, blocked });
  assert.deepEqual(blocked, [queue + statusPath, queue + statusPath]);
});

test("Previously selected fallback is revalidated and late health cannot revive a disabled connection", async () => {
  const f = await fixture();
  const [candidate] = await loadCreativeExecutionCandidates(f.job);
  assert(candidate);
  await f.connection.update({ status: "disabled" });
  await assert.rejects(candidate.refreshConnection(), { code: "media_connection_not_authorized" });
  await recordCreativeConnectionAttempts([{ connectionId: f.connection.id, providerId: "fal", tenantId: f.job.tenantId, status: "completed" }]);
  const status = (await f.connection.get()).get("status");
  await evidence("revoked-fallback", { id: f.id, status });
  assert.equal(status, "disabled");
});

after(async () => { await adminDb.terminate(); });
