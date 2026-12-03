import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { processAutomaticCreativeContinuations } = await import("../lib/server/agent-os/creative-job-worker");
const suffix = randomUUID();
const tenantId = "fictitious_l32_" + suffix;
const jobs = adminDb.collection("creative_jobs");
const connectionId = "l32_" + suffix;

before(async () => {
  await adminDb.collection("tool_connections").doc(connectionId).set({
    tenantId, scope: "tenant", providerId: "fal", baseUrl: "https://queue.fal.run",
    credential: "fictitious-only", status: "healthy", capabilities: ["GENERATE_IMAGE"],
  });
  const batch = adminDb.batch();
  for (let index = 0; index < 170; index++) {
    batch.set(jobs.doc(`a_l32_${suffix}_${String(index).padStart(3, "0")}`),
      { tenantId, status: "queued", autoStart: false, connectionId });
  }
  await batch.commit();
});

async function queued(label: string, autoStart: boolean) {
  const ref = jobs.doc(`z_l32_${suffix}_${label}`);
  await ref.set({ tenantId, status: "queued", autoStart, connectionId, capability: "GENERATE_IMAGE",
    format: "image", providerId: "fal", outputId: label, prompt: "Fictitious rendering" });
  return ref;
}

async function simulatedSubmission(run: (calls: string[]) => Promise<void>) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).origin, "https://queue.fal.run");
    assert.equal(init?.method, "POST");
    calls.push(String(input));
    const request = "fictitious-" + randomUUID();
    return Response.json({ request_id: request, status_url: `https://queue.fal.run/fal-ai/flux/requests/${request}/status` });
  };
  try { await run(calls); } finally { globalThis.fetch = original; }
}

test("Approved target behind 170 manual jobs is found and concurrent workers submit it once", async () => {
  const target = await queued("target", true);
  await simulatedSubmission(async calls => {
    const outputs = await Promise.all([
      processAutomaticCreativeContinuations({ jobId: target.id, limit: 1 }),
      processAutomaticCreativeContinuations({ jobId: target.id, limit: 1 }),
    ]);
    assert.equal(calls.length, 1);
    assert.equal(outputs.flat().filter(row => row.jobId === target.id && row.status === "submitted").length, 1);
    assert.equal((await target.get()).get("status"), "submitted");
  });
});

test("Worker tick filters before applying its limit and never auto-starts a manual job", async () => {
  const manual = await queued("manual", false), target = await queued("periodic", true);
  await simulatedSubmission(async calls => {
    assert.deepEqual(await processAutomaticCreativeContinuations({ jobId: manual.id, limit: 1 }), []);
    const result = await processAutomaticCreativeContinuations({ limit: 1 });
    assert.equal(calls.length, 1);
    assert.equal(result[0]?.jobId, target.id);
    assert.equal((await manual.get()).get("status"), "queued");
    assert.equal((await target.get()).get("status"), "submitted");
  });
});

after(async () => { await adminDb.terminate(); });
