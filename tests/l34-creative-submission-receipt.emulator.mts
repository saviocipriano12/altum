import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { processAutomaticCreativeContinuations, processCreativeMediaJobs } = await import("../lib/server/agent-os/creative-job-worker");

async function fixture() {
  const id = "l34_" + randomUUID(), tenantId = id + "_tenant", providerJobId = id + "_remote";
  const job = adminDb.collection("creative_jobs").doc(id);
  const connection = { tenantId, scope: "tenant", status: "healthy", providerId: "fal",
    baseUrl: "https://queue.fal.run", capabilities: ["GENERATE_IMAGE"], credential: "fixture-only" };
  const statusUrl = `https://queue.fal.run/fal-ai/flux/requests/${providerJobId}/status`;
  await Promise.all([
    adminDb.collection("creative_projects").doc(id).set({ tenantId }),
    adminDb.collection("tool_connections").doc(id).set(connection),
    adminDb.collection("tool_connections").doc(id + "_fallback").set(connection),
    job.set({ tenantId, projectId: id, outputId: id, connectionId: id, providerId: "fal",
      fallbackConnectionIds: [id + "_fallback"], capability: "GENERATE_IMAGE",
      format: "image", status: "queued", autoStart: true, prompt: "Fictitious render" }),
  ]);
  return { id, job, providerJobId, statusUrl };
}

for (const outcome of ["timeout", "rejection"] as const) {
  test(`Worker distinguishes ${outcome} from a known provider acknowledgment`, async () => {
    const f = await fixture(), originalFetch = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = async (input, init) => {
      assert.equal(new URL(String(input)).origin, "https://queue.fal.run");
      assert.equal(init?.method, "POST");
      const pending = await f.job.get();
      assert.equal(pending.get("status"), "needs_reconciliation");
      assert.equal(pending.get("submissionState"), "in_flight");
      if (++posts === 1) {
        if (outcome === "timeout") throw new DOMException("lost acknowledgment", "TimeoutError");
        return Response.json({ error: "quota unavailable" }, { status: 429 });
      }
      return Response.json({ request_id: f.providerJobId, status_url: f.statusUrl }, { status: 202 });
    };
    try {
      assert.equal((await f.job.get()).get("status"), "queued");
      await processAutomaticCreativeContinuations({ jobId: f.id });
      const after = await f.job.get();
      await processAutomaticCreativeContinuations({ jobId: f.id });
      if (outcome === "timeout") {
        assert.equal(posts, 1);
        assert.equal(after.get("status"), "needs_reconciliation");
        assert.equal(after.get("submissionState"), "in_flight");
        assert.equal(after.get("providerJobId"), undefined);
      } else {
        assert.equal(posts, 2);
        assert.equal(after.get("status"), "submitted");
        assert.equal(after.get("submissionState"), "accepted");
        assert.equal(after.get("providerJobId"), f.providerJobId);
        assert.equal(after.get("connectionId"), f.id + "_fallback");
      }
      assert.deepEqual((await f.job.get()).data(), after.data());
    } finally {
      globalThis.fetch = originalFetch;
      await f.job.delete();
    }
  });
}

for (const path of ["automatic", "authenticated"] as const) {
  test(`The ${path} path retains the receipt after a local failure and recovers without another POST`, async () => {
    const f = await fixture(), originalFetch = globalThis.fetch;
    const originalTransaction = adminDb.runTransaction;
    let posts = 0, polls = 0, transactionsAfterPost = 0;
    let execute = () => processAutomaticCreativeContinuations({ jobId: f.id }) as Promise<unknown>;
    if (path === "authenticated") {
      assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
      const { POST } = await import("../app/api/admin/agent-os/creative-jobs/[jobId]/execute/route");
      const uid = f.id, email = uid + "@qa.invalid", password = "OnlyFictitiousL34!";
      await adminAuth.createUser({ uid, email, password });
      await adminDb.collection("users").doc(uid).set({ uid, email, name: "Fictitious admin", role: "agency_admin", status: "active" });
      const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      assert.equal(login.status, 200);
      const { idToken } = await login.json();
      execute = () => POST(new Request("http://127.0.0.1/execute", {
        method: "POST", headers: { authorization: "Bearer " + idToken, "content-type": "application/json" }, body: "{}",
      }), { params: Promise.resolve({ jobId: f.id }) });
    }
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "127.0.0.1") return originalFetch(input, init);
      if (init?.method === "POST") {
        assert.equal(url.origin, "https://queue.fal.run");
        posts++;
        return Response.json({ request_id: f.providerJobId, status_url: f.statusUrl }, { status: 202 });
      }
      assert.equal(url.href, f.statusUrl);
      polls++;
      return Response.json({ status: "COMPLETED", request_id: f.providerJobId, image: { url: "https://fictitious.invalid/recovered.png" } });
    };
    adminDb.runTransaction = async <T,>(
      update: (tx: FirebaseFirestore.Transaction) => Promise<T>,
      options?: FirebaseFirestore.ReadWriteTransactionOptions | FirebaseFirestore.ReadOnlyTransactionOptions,
    ): Promise<T> => {
      if (posts && ++transactionsAfterPost === 2) {
        assert.equal((await f.job.get()).get("providerJobId"), f.providerJobId);
        throw new Error("fictitious failure writing connection health");
      }
      return originalTransaction.bind(adminDb)<T>(update, options);
    };
    try {
      const response = await execute();
      if (response instanceof Response) assert.equal(response.status, 500);
      assert(transactionsAfterPost >= 3);
      const retained = await f.job.get();
      assert.equal(retained.get("status"), "submitted");
      assert.equal(retained.get("submissionState"), "accepted");
      assert.equal(retained.get("providerJobId"), f.providerJobId);
      assert.equal(retained.get("providerStatusUrl"), f.statusUrl);
      const retry = await execute();
      if (retry instanceof Response) assert.equal(retry.status, 409);
      await f.job.update({ nextPollAt: new Date(0) });
      const recovered = await processCreativeMediaJobs();
      assert.equal(recovered.results.find(result => result.jobId === f.id)?.status, "completed");
      assert.equal((await f.job.get()).get("status"), "completed");
      assert.equal((await adminDb.collection("creative_assets").doc(f.id).get()).get("sourceUrl"), "https://fictitious.invalid/recovered.png");
      assert.equal(posts, 1);
      assert.equal(polls, 1);
    } finally {
      adminDb.runTransaction = originalTransaction;
      globalThis.fetch = originalFetch;
      await f.job.delete();
    }
  });
}

after(async () => { await adminDb.terminate(); });
