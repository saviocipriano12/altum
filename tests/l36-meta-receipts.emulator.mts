import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const secret = "fictitious-l36-meta-only";
process.env.META_APP_SECRET = secret;
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/webhooks/meta/route");
const originalFetch = globalThis.fetch;
let providerReads = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === "127.0.0.1") return originalFetch(input, init);
  assert.equal(url.hostname, "graph.facebook.com");
  assert.equal(init?.method || "GET", "GET");
  providerReads += 1;
  return Response.json({ id: "fictitious-contact", name: "Fictitious" });
};

async function fixture(appSecret?: string) {
  const tenantId = "l36_" + randomUUID(), account = tenantId + "_ig", channel = tenantId + "_channel";
  await adminDb.collection("tenant_channels").doc(channel).set({ tenantId, type: "instagram", status: "active",
    externalAccountId: account, pageId: tenantId + "_page", accessToken: "fictitious-meta-only",
    ...(appSecret ? { metadata: { appSecret } } : {}) });
  await adminDb.collection("social_automations").doc(tenantId).set({ tenantId, enabled: false, dmAutoReply: false });
  return { tenantId, account, channel };
}

async function send(body: unknown, key: string | null = secret) {
  const raw = JSON.stringify(body);
  const headers = new Headers({ "content-type": "application/json" });
  if (key) headers.set("x-hub-signature-256", "sha256=" + createHmac("sha256", key).update(raw).digest("hex"));
  const result = await POST(new Request("http://127.0.0.1/api/webhooks/meta", { method: "POST", headers, body: raw }));
  return { status: result.status, body: await result.json() };
}

function supported(account: string) {
  return { object: "instagram", entry: [{ id: account, messaging: [{
    sender: { id: "l36-fictitious-customer" }, recipient: { id: account }, timestamp: Date.now(),
    message: { mid: "l36_" + randomUUID(), text: "Fictitious message" },
  }] }] };
}
function unsupported(...accounts: string[]) {
  return { object: "instagram", entry: accounts.map(id => ({ id, changes: [{ field: "presence", value: { item: "online" } }] })) };
}

async function records(tenantId: string, collections: string[]): Promise<Record<string, FirebaseFirestore.DocumentData[]>> {
  const values = await Promise.all(collections.map(async name => {
    const query = await adminDb.collection(name).where("tenantId", "==", tenantId).get();
    return [name, query.docs.map(row => ({ id: row.id, ...row.data() }))] as const;
  }));
  return Object.fromEntries(values);
}
async function evidence(name: string, values: unknown) {
  await appendFile(process.env.L01_EVIDENCE + "/lab/l36-meta.jsonl", JSON.stringify({ name, values }) + "\n");
}

for (const terminal of ["processed_out_of_order", "processed_opt_out"]) {
  test("Signed replay preserves terminal receipt " + terminal, async () => {
    const f = await fixture(), body = supported(f.account);
    const admitted = await send(body);
    assert.equal(admitted.status, 200);
    const receipts = await adminDb.collection("meta_webhook_events").where("tenantId", "==", f.tenantId).get();
    assert.equal(receipts.size, 1);
    await receipts.docs[0].ref.update({ status: terminal });
    const collectionNames = ["meta_webhook_events", "messages", "jobs", "chats", "social_automation_logs", "leads"];
    const before = await records(f.tenantId, collectionNames), reads = providerReads;
    const response = await send(body), after = await records(f.tenantId, collectionNames);
    await evidence(terminal, { admitted, before, response, after, readsBefore: reads, readsAfter: providerReads });
    assert.equal(before.messages.length, 1);
    assert.equal(response.status, 200);
    assert.deepEqual(after, before);
    assert.equal(providerReads, reads);
  });
}

test("Unsigned and incorrectly signed Meta events create no tenant diagnostics or messages", async () => {
  const f = await fixture(), known = supported(f.account), unknown = unsupported(f.account);
  const collections = ["social_automation_logs", "ai_internal_notifications", "meta_webhook_events", "messages"];
  const before = await records(f.tenantId, collections);
  const responses = await Promise.all([send(known, null), send(known, "incorrect"), send(unknown, null), send(unknown, "incorrect")]);
  const after = await records(f.tenantId, collections);
  await evidence("unauthenticated", { before, responses, after });
  assert(responses.every(response => response.status === 401));
  assert.deepEqual(after, before);
});

test("Signed unsupported diagnostics are isolated by entry and idempotent under replay", async () => {
  const a = await fixture(), b = await fixture();
  const body = unsupported(a.account, b.account);
  const responses = await Promise.all([send(body), send(body)]);
  const collections = ["social_automation_logs", "ai_internal_notifications", "messages"];
  const rows = await Promise.all([a, b].map(f => records(f.tenantId, collections)));
  await evidence("signed-diagnostics", { responses, rows });
  assert(responses.every(response => response.status === 200));
  for (const row of rows) {
    assert.equal(row.social_automation_logs.length, 1);
    assert.equal(row.ai_internal_notifications.length, 1);
    assert.equal(row.ai_internal_notifications[0].occurrences, 1);
    assert.equal(row.messages.length, 0);
  }
});

test("Mixed unsupported entries cannot apply one account secret to a different account", async () => {
  const a = await fixture(secret), b = await fixture("fictitious-other-app-secret");
  delete process.env.META_APP_SECRET;
  try {
    const response = await send(unsupported(a.account, b.account));
    const rows = await Promise.all([a,b].map(f => records(f.tenantId, ["social_automation_logs", "ai_internal_notifications"])));
    await evidence("mixed-secret", { response, rows });
    assert.equal(response.status, 401);
    assert(rows.every(row => row.social_automation_logs.length === 0 && row.ai_internal_notifications.length === 0));
  } finally { process.env.META_APP_SECRET = secret; }
});

after(async () => {
  globalThis.fetch = originalFetch;
  await adminDb.terminate();
});
