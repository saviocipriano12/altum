import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { approveLatestConversationAction } = await import("../lib/server/agent-os/conversation-approval");
const { processAutomaticCreativeContinuations, processCreativeMediaJobs } = await import("../lib/server/agent-os/creative-job-worker");
const { authorizeCreativeSubmission, CreativeSubmissionDenied } = await import("../lib/server/agent-os/creative-mission-admission");

async function fixture(missionStatus: string, jobStatus = "queued") {
  const id = "l31_" + randomUUID(), tenantId = id + "_tenant", conversationId = id + "_chat";
  const mission = adminDb.collection("agent_missions").doc(id);
  const project = adminDb.collection("creative_projects").doc(id);
  const job = adminDb.collection("creative_jobs").doc(id);
  const connection = adminDb.collection("tool_connections").doc(id);
  await Promise.all([
    mission.set({ tenantId, conversationId, status: missionStatus }),
    project.set({ tenantId, missionId: mission.id, status: "active" }),
    connection.set({ scope: "tenant", tenantId, providerId: "fal", baseUrl: "https://queue.fal.run",
      capabilities: ["GENERATE_IMAGE"], credential: "fictitious-l31", status: "healthy" }),
    job.set({ tenantId, projectId: project.id, outputId: id + "_output", capability: "GENERATE_IMAGE", format: "image",
      autoStart: true, connectionId: connection.id, providerId: "fal", prompt: "Fictitious", status: jobStatus }),
  ]);
  return { mission, project, job, connection, tenantId, conversationId };
}

test("Worker refuses a queued generation after cancellation and persists the reason without POST", async () => {
  const f = await fixture("cancelled");
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected provider call"); };
  try {
    await processAutomaticCreativeContinuations({ jobId: f.job.id });
    const final = (await f.job.get()).data();
    const audits = await adminDb.collection("audit_logs").where("creativeJobId", "==", f.job.id).get();
    assert.equal(calls, 0);
    assert.equal(final?.status, "cancelled");
    assert.equal(final?.failureReason, "creative_mission_cancelled");
    assert.equal(audits.docs[0]?.get("type"), "creative_submission_refused");
  } finally { globalThis.fetch = original; }
});

test("Legitimate active mission submits once through the original executor", async () => {
  const f = await fixture("running");
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string | undefined }> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    return Response.json({ request_id: "fictitious-l31", status_url: "https://queue.fal.run/fal-ai/flux/requests/fictitious-l31/status" });
  };
  try {
    await processAutomaticCreativeContinuations({ jobId: f.job.id });
    const final = (await f.job.get()).data();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");
    assert.equal(final?.status, "submitted");
    assert.equal(final?.providerJobId, "fictitious-l31");
    assert.ok(final?.lastSubmissionAuthorizedAt);
    await f.job.update({ nextPollAt: new Date(Date.now() + 600_000) });
  } finally { globalThis.fetch = original; }
});

test("Cancellation after claim is rechecked at submission and does not restart the mission", async () => {
  const f = await fixture("running", "running");
  const claimed = (await f.job.get()).data()!;
  await f.mission.update({ status: "cancelled" });
  await assert.rejects(authorizeCreativeSubmission(f.job, claimed), CreativeSubmissionDenied);
  assert.equal((await f.job.get()).get("status"), "cancelled");
  const approval = adminDb.collection("agent_approvals").doc(f.job.id);
  await approval.set({ tenantId: f.tenantId, missionId: f.mission.id, creativeJobId: f.job.id, status: "pending" });
  const response = await approveLatestConversationAction({ tenantId: f.tenantId, conversationId: f.conversationId,
    actor: { uid: "fictitious", name: "Fictitious" } });
  assert.deepEqual(response, { found: false });
  assert.equal((await approval.get()).get("status"), "pending");
  assert.equal((await f.mission.get()).get("status"), "cancelled");
});

test("Cancellation during an explicit provider rejection forbids the next fallback POST", async () => {
  const f = await fixture("running");
  const fallback = adminDb.collection("tool_connections").doc(f.connection.id + "_fallback");
  await fallback.set((await f.connection.get()).data()!);
  await f.job.update({ fallbackConnectionIds: [fallback.id] });
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (_, init) => {
    calls.push(init?.method || "GET");
    await f.mission.update({ status: "cancelled" });
    return Response.json({ error: "fictitious quota rejection" }, { status: 429 });
  };
  try {
    await processAutomaticCreativeContinuations({ jobId: f.job.id });
    assert.deepEqual(calls, ["POST"]);
    assert.equal((await f.job.get()).get("status"), "cancelled");
    assert.equal((await fallback.get()).get("status"), "healthy");
  } finally { globalThis.fetch = original; }
});

test("A job already accepted by the provider may still be polled after cancellation", async () => {
  const f = await fixture("cancelled", "submitted");
  await f.job.update({ providerJobId: "fictitious-l31-poll",
    providerStatusUrl: "https://queue.fal.run/fal-ai/flux/requests/fictitious-l31-poll/status" });
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (_, init) => {
    calls.push(init?.method || "GET");
    return Response.json({ request_id: "fictitious-l31-poll", status: "IN_PROGRESS" });
  };
  try {
    const result = await processCreativeMediaJobs();
    assert.deepEqual(calls, ["GET"]);
    assert.ok(result.results.some(row => row.jobId === f.job.id && row.status === "submitted" && !row.error));
    assert.equal((await f.mission.get()).get("status"), "cancelled");
  } finally { globalThis.fetch = original; }
});

after(async () => { await adminDb.terminate(); });
