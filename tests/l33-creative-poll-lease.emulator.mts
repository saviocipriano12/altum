import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminAuth, adminDb, adminStorage } = await import("../app/lib/server/firebase-admin");
const { processCreativeMediaJobs } = await import("../lib/server/agent-os/creative-job-worker");
const { claimCreativePoll, commitCreativePoll } = await import("../lib/server/agent-os/creative-poll-lease");

async function fixture() {
  const id = "l33_" + randomUUID(), tenantId = id + "_tenant", providerJobId = id + "_remote";
  const job = adminDb.collection("creative_jobs").doc(id);
  await Promise.all([
    adminDb.collection("agent_missions").doc(id).set({ tenantId, createdBy: "fixture-admin", conversationId: id + "_chat" }),
    adminDb.collection("creative_projects").doc(id).set({ tenantId, missionId: id }),
    adminDb.collection("tool_connections").doc(id).set({ tenantId, scope: "tenant", status: "healthy", providerId: "fal",
      baseUrl: "https://queue.fal.run", capabilities: ["GENERATE_IMAGE"], credential: "fixture-only" }),
    job.set({ tenantId, projectId: id, outputId: id, connectionId: id, providerId: "fal", capability: "GENERATE_IMAGE",
      format: "image", status: "submitted", providerJobId,
      providerStatusUrl: `https://queue.fal.run/fal-ai/flux/requests/${providerJobId}/status` }),
  ]);
  return { id, job, tenantId, providerJobId };
}

function barrier() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  return { enter, entered, hold, release };
}

async function waitFor(pending: Promise<void>, work: Promise<unknown>) {
  const timeout = AbortSignal.timeout(30_000);
  await Promise.race([pending, work.then(() => { throw new Error("worker ended before race barrier"); }),
    new Promise((_, reject) => timeout.addEventListener("abort", () => reject(new Error("race barrier timed out")), { once: true }))]);
}

async function resultState(id: string) {
  const [job, asset, notes, audits] = await Promise.all([
    adminDb.collection("creative_jobs").doc(id).get(),
    adminDb.collection("creative_assets").doc(id).get(),
    adminDb.collection("agent_command_messages").where("creativeJobId", "==", id).get(),
    adminDb.collection("audit_logs").where("creativeJobId", "==", id).get(),
  ]);
  return { job: job.data(), asset: asset.data(), notes: notes.size, audits: audits.size };
}

for (const delayed of ["pending", "failed"] as const) {
  test("A superseded " + delayed + " poll cannot reopen the result completed by its successor", async () => {
    const f = await fixture(), firstResponse = barrier(), originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://queue.fal.run");
      assert(url.pathname.includes(f.providerJobId));
      if (++calls === 1) {
        firstResponse.enter();
        await firstResponse.hold;
        return delayed === "failed" ? Response.json({}, { status: 502 })
          : Response.json({ status: "IN_PROGRESS", request_id: f.providerJobId });
      }
      return Response.json({ status: "COMPLETED", request_id: f.providerJobId, image: { url: "https://fictitious.invalid/winner.png" } });
    };
    const first = processCreativeMediaJobs({ limit: 1 });
    try {
      await waitFor(firstResponse.entered, first);
      assert.equal(await claimCreativePoll(f.job), null);
      await f.job.update({ pollLockUntil: new Date(0) });
      const second = await processCreativeMediaJobs({ limit: 1 });
      assert.equal(second.results[0]?.status, "completed");
      const beforeOld = await resultState(f.id);
      firstResponse.release();
      assert.equal((await first).processed, 0);
      assert.deepEqual(await resultState(f.id), beforeOld);
      assert.equal(beforeOld.job?.status, "completed");
      assert.equal(beforeOld.asset?.sourceUrl, "https://fictitious.invalid/winner.png");
      assert.equal(beforeOld.notes, 1);
      assert.equal(beforeOld.audits, 1);
      assert.equal(calls, 2);
    } finally {
      firstResponse.release();
      await first.catch(() => undefined);
      globalThis.fetch = originalFetch;
    }
  });
}

test("An in-flight stale upload cannot overwrite the selected successor file", async () => {
  const f = await fixture(), upload = barrier(), originalFetch = globalThis.fetch, originalBucket = adminStorage.bucket;
  let polls = 0, uploads = 0;
  const files = new Map<string, number>();
  adminStorage.bucket = ((bucketName: string) => {
    assert(bucketName.startsWith("demo-altum-"));
    return { file: (path: string) => ({
      async save(bytes: Buffer) {
        if (++uploads === 1) {
          upload.enter();
          await upload.hold;
        }
        files.set(path, bytes[0]);
      },
    }) };
  }) as unknown as typeof adminStorage.bucket;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.origin === "https://queue.fal.run") {
      return Response.json({ status: "COMPLETED", request_id: f.providerJobId, image: { url: `https://fixtures.fal.media/${++polls}` } });
    }
    assert.equal(url.origin, "https://fixtures.fal.media");
    return new Response(new Uint8Array(1100).fill(url.pathname === "/1" ? 1 : 2), { headers: { "content-type": "image/png" } });
  };
  const old = processCreativeMediaJobs({ limit: 1 });
  try {
    await waitFor(upload.entered, old);
    const predecessor = (await f.job.get()).get("pollLockToken");
    await f.job.update({ pollLockUntil: new Date(0) });
    assert.equal((await processCreativeMediaJobs({ limit: 1 })).results[0]?.status, "completed");
    const published = await resultState(f.id);
    upload.release();
    assert.equal((await old).processed, 0);
    assert.deepEqual(await resultState(f.id), published);
    assert.equal(published.asset?.sourceUrl, "https://fixtures.fal.media/2");
    assert.equal(files.get(published.asset?.storagePath), 2);
    assert.equal(files.get(`agent-media/${f.tenantId}/${f.id}_${predecessor}.png`), 1);
    assert.equal(published.notes, 1);
    assert.equal(published.audits, 1);
  } finally {
    upload.release();
    await old.catch(() => undefined);
    adminStorage.bucket = originalBucket;
    globalThis.fetch = originalFetch;
  }
});

test("A poll past expiry cannot commit even before a successor acquires the job", async () => {
  const f = await fixture(), lease = await claimCreativePoll(f.job);
  assert(lease);
  await f.job.update({ pollLockUntil: new Date(0) });
  assert.equal(await commitCreativePoll(f.job, lease.token, tx => {
    tx.update(f.job, { status: "completed" });
  }), false);
  assert.equal((await f.job.get()).get("status"), "submitted");
  await f.job.update({ nextPollAt: new Date(Date.now() + 600_000) });
});

test("Authenticated manual refresh shares the worker lease and only the successor publishes", async () => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const { POST } = await import("../app/api/admin/agent-os/creative-jobs/[jobId]/execute/route");
  const uid = "l33_" + randomUUID(), email = uid + "@qa.invalid", password = "OnlyFictitiousL33!";
  await adminAuth.createUser({ uid, email, password });
  await adminDb.collection("users").doc(uid).set({ uid, email, name: "Fictitious admin", role: "agency_admin", status: "active" });
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const f = await fixture(), held = barrier(), originalFetch = globalThis.fetch;
  const refresh = () => POST(new Request("http://127.0.0.1/execute", {
    method: "POST", headers: { authorization: "Bearer " + idToken, "content-type": "application/json" }, body: '{"action":"refresh"}',
  }), { params: Promise.resolve({ jobId: f.id }) });
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    assert.equal(url.origin, "https://queue.fal.run");
    assert(url.pathname.includes(f.providerJobId));
    if (++calls === 1) {
      held.enter();
      await held.hold;
      return Response.json({ status: "IN_PROGRESS", request_id: f.providerJobId });
    }
    return Response.json({ status: "COMPLETED", request_id: f.providerJobId, image: { url: "https://fictitious.invalid/manual-winner.png" } });
  };
  const worker = processCreativeMediaJobs();
  try {
    await waitFor(held.entered, worker);
    assert.equal((await refresh()).status, 409);
    assert.equal(calls, 1);
    await f.job.update({ pollLockUntil: new Date(0) });
    const winner = await refresh();
    assert.equal(winner.status, 200);
    assert.equal((await winner.json()).status, "completed");
    const before = await resultState(f.id);
    held.release();
    await worker;
    assert.deepEqual(await resultState(f.id), before);
    assert.equal(before.notes, 1);
    assert.equal(before.asset?.sourceUrl, "https://fictitious.invalid/manual-winner.png");
    assert.equal(calls, 2);
  } finally {
    held.release();
    await worker.catch(() => undefined);
    globalThis.fetch = originalFetch;
  }
});

after(async () => { await adminDb.terminate(); });
