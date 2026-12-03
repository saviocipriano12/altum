import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
const { adminAuth, adminDb, adminStorage } = await import("../app/lib/server/firebase-admin");
const { processAutomaticCreativeContinuations } = await import("../lib/server/agent-os/creative-job-worker");
const { POST: execute } = await import("../app/api/admin/agent-os/creative-jobs/[jobId]/execute/route");
const { GET: results } = await import("../app/api/admin/agent-os/results/route");
const { GET: download } = await import("../app/api/admin/agent-os/creative-assets/[assetId]/download/route");
const originalFetch = globalThis.fetch, originalBucket = adminStorage.bucket;
const uploads = new Map<string, string>(), downloads: string[] = [];
let auth: string;

before(async () => {
  const uid = "l35_" + randomUUID(), email = uid + "@qa.invalid", password = "FixtureOnlyL35!";
  await adminAuth.createUser({ uid, email, password });
  await adminDb.collection("users").doc(uid).set({ uid, email, name: "Fictitious admin", role: "agency_admin", status: "active" });
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fictitious-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  auth = "Bearer " + (await response.json()).idToken;
  adminStorage.bucket = ((bucketName: string) => {
    assert(bucketName.startsWith("demo-altum-"));
    return { file(path: string) {
      return {
        async save(data: Buffer, options: { metadata: { contentType: string } }) {
          assert.equal(data.byteLength, 1100);
          uploads.set(path, options.metadata.contentType);
        },
        async exists() { return [uploads.has(path)]; },
        async getSignedUrl(options: { responseDisposition: string }) {
          downloads.push(options.responseDisposition);
          return ["http://127.0.0.1:48233/storage-demo/" + encodeURIComponent(path)];
        },
      };
    } };
  }) as unknown as typeof adminStorage.bucket;
});

for (const mode of ["auto", "manual"] as const) {
  for (const type of ["image", "video"] as const) {
    test(mode + " " + type + " preserves persisted type, preflight, Results and download", async () => {
      const id = "l35_" + randomUUID(), tenantId = id + "_tenant", mime = type === "image" ? "image/jpeg" : "video/webm";
      const extension = type === "image" ? "jpg" : "webm";
      const connection = adminDb.collection("tool_connections").doc(id);
      const job = adminDb.collection("creative_jobs").doc(id);
      const capability = type === "image" ? "GENERATE_IMAGE" : "GENERATE_VIDEO";
      await Promise.all([
        connection.set({ tenantId, scope: "tenant", status: "healthy", providerId: "fal", baseUrl: "https://queue.fal.run",
          credential: "fictitious-l35-only", capabilities: [capability] }),
        job.set({ tenantId, projectId: "", outputId: id, capability, format: type, providerId: "fal", connectionId: connection.id,
          prompt: "Fictitious media", status: "queued", autoStart: mode === "auto" }),
      ]);
      const source = `https://fixtures.fal.media/${id}`;
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "127.0.0.1") return originalFetch(input, init);
        if (url.origin === "https://queue.fal.run") {
          assert.equal(init?.method, "POST");
          return Response.json({ [type]: { url: source } });
        }
        assert.equal(url.href, source);
        return new Response(new Uint8Array(1100), { headers: { "content-type": mime } });
      };
      try {
        if (mode === "auto") {
          const run = await processAutomaticCreativeContinuations({ jobId: job.id });
          assert.equal(run[0]?.status, "completed");
        } else {
          const response = await execute(new Request("http://127.0.0.1/execute", {
            method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: "{}",
          }), { params: Promise.resolve({ jobId: job.id }) });
          assert.equal(response.status, 200);
          assert.equal((await response.json()).status, "completed");
        }
        const asset = (await adminDb.collection("creative_assets").doc(job.id).get()).data()!;
        const path = `agent-media/${tenantId}/${job.id}.${extension}`;
        assert.equal(asset.type, type);
        assert.equal(asset.contentType, mime);
        assert.equal(asset.storagePath, path);
        assert.equal(uploads.get(path), mime);
        assert.equal(asset.qualityPreflight.checks.find((check: { id: string }) => check.id === "format").status, "passed");
        const list = await results(new Request("http://127.0.0.1/results", { headers: { authorization: auth } }));
        assert.equal(list.status, 200);
        const item = (await list.json()).items.find((row: { id: string }) => row.id === job.id);
        assert.equal(item.type, type);
        const file = await download(new Request("http://127.0.0.1" + item.deliveryUrl, { headers: { authorization: auth } }),
          { params: Promise.resolve({ assetId: job.id }) });
        assert.equal(file.status, 307);
        assert(downloads.at(-1)?.includes(`resultado-${job.id}.${extension}`));
        assert(file.headers.get("location")?.startsWith("http://127.0.0.1:48233/storage-demo/"));
      } finally { globalThis.fetch = originalFetch; }
    });
  }
}

after(async () => {
  adminStorage.bucket = originalBucket;
  await adminDb.terminate();
});
