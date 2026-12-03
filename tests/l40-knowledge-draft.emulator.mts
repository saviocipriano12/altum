import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { Timestamp, Transaction } from "firebase-admin/firestore";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/tenant/[tenantId]/mcp/drafts/[draftId]/apply/route");
const { tokenHash } = await import("../lib/server/mcp/oauth");

const tenantId = "l40_" + randomUUID(), uid = tenantId + "_owner";
const origin = "http://127.0.0.1:48233";
const member = adminDb.collection("tenant_users").doc(tenantId + "_" + uid);
const entitlement = adminDb.collection("tenant_entitlements").doc(tenantId);
let sessionToken: string;

before(async () => {
  const email = uid + "@qa.invalid", password = "OnlyFictitiousL40!";
  await adminAuth.createUser({ uid, email, password });
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ name: "Fictitious knowledge tenant", billingStatus: "active" }),
    adminDb.collection("users").doc(uid).set({ role: "client_owner", tenantId, status: "active", email }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, mcp: { enabled: true, writeMode: "supervised" } }),
    member.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    entitlement.set({ tenantId, mode: "custom", modules: { ai: true } }),
  ]);
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  sessionToken = (await login.json()).idToken;
});

async function fixture(proposedChange: Record<string, unknown> = {}, status = "approved_pending_apply") {
  const ref = adminDb.collection("mcp_action_drafts").doc("l40_" + randomUUID());
  await ref.create({ tenantId, type: "upsert_kb_document", status, userId: uid, source: "mcp",
    proposedChange: { content: "Fictitious policy " + ref.id, inventoryQuantity: 0, ...proposedChange } });
  return ref;
}

function apply(draftId: string, token = sessionToken) {
  return POST(new Request(origin + "/apply", { method: "POST", headers: { authorization: "Bearer " + token } }),
    { params: Promise.resolve({ tenantId, draftId }) });
}

const documents = () => adminDb.collection("kb_docs").where("tenantId", "==", tenantId).get();
const audits = (draftId: string) => adminDb.collection("audit_logs").where("draftId", "==", draftId).get();

for (const failingWrite of ["kb_docs", "mcp_action_drafts", "audit_logs"]) {
  test(`A failure in ${failingWrite} leaves all three writes unchanged and retryable`, async () => {
    const ref = await fixture(), before = await ref.get(), beforeDocuments = (await documents()).size;
    const method = failingWrite === "mcp_action_drafts" ? "update" : "create";
    const original = Transaction.prototype[method] as (target: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData) => FirebaseFirestore.Transaction;
    let injected = false;
    const hook = mock.method(Transaction.prototype, method, function (this: FirebaseFirestore.Transaction,
      target: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData) {
      if (target.parent.id === failingWrite) {
        injected = true;
        throw new Error("fictitious write failure at " + failingWrite);
      }
      return original.call(this, target, data);
    });
    try {
      assert.equal((await apply(ref.id)).status, 500);
      assert.equal(injected, true);
    } finally {
      hook.mock.restore();
    }
    assert.deepEqual((await ref.get()).data(), before.data());
    assert.equal((await documents()).size, beforeDocuments);
    assert.equal((await audits(ref.id)).size, 0);
    const retry = await apply(ref.id);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).replayed, false);
    assert.equal((await audits(ref.id)).size, 1);
  });
}

test("concurrent application and a later replay share one knowledge document and one audit", async () => {
  const ref = await fixture();
  const beforeDocuments = (await documents()).size;
  const responses = await Promise.all([apply(ref.id), apply(ref.id)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const rows = await Promise.all(responses.map(response => response.json()));
  assert.equal(rows[0].documentId, rows[1].documentId);
  assert.deepEqual(rows.map(row => row.replayed).sort(), [false, true]);
  const receipt = (await ref.get()).get("knowledgeMutation");
  assert.deepEqual(receipt, { protocol: 1, documentId: rows[0].documentId });
  assert.equal((await documents()).size, beforeDocuments + 1);
  assert.equal((await audits(ref.id)).size, 1);
  const knowledge = adminDb.collection("kb_docs").doc(receipt.documentId);
  assert.equal((await knowledge.get()).get("inventoryQuantity"), 0);
  const retry = await apply(ref.id);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).documentId, receipt.documentId);
  assert.equal((await audits(ref.id)).size, 1);
});

test("a lost response after commit is recovered by retry without a duplicate", async () => {
  const ref = await fixture(), beforeDocuments = (await documents()).size;
  const original = adminDb.runTransaction;
  let lost = false;
  adminDb.runTransaction = async <T,>(update: (tx: FirebaseFirestore.Transaction) => Promise<T>,
    options?: FirebaseFirestore.ReadWriteTransactionOptions | FirebaseFirestore.ReadOnlyTransactionOptions): Promise<T> => {
    const result = await original.bind(adminDb)<T>(update, options);
    if (!lost && result && typeof result === "object" && "documentId" in result) {
      lost = true;
      throw new Error("fictitious lost response after commit");
    }
    return result;
  };
  try {
    assert.equal((await apply(ref.id)).status, 500);
    assert(lost);
  } finally {
    adminDb.runTransaction = original;
  }
  const receipt = (await ref.get()).get("knowledgeMutation");
  const response = await apply(ref.id);
  assert.equal(response.status, 200);
  const replay = await response.json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.documentId, receipt.documentId);
  assert.equal((await documents()).size, beforeDocuments + 1);
  assert.equal((await audits(ref.id)).size, 1);
});

test("cross-tenant target and a legacy unresolved application leave the database unchanged", async () => {
  const foreign = adminDb.collection("kb_docs").doc("l40_foreign_" + randomUUID());
  await foreign.create({ tenantId: tenantId + "_foreign", content: "Foreign fixture" });
  const ref = await fixture({ documentId: foreign.id });
  const legacy = await fixture({}, "applying");
  assert.equal((await apply(ref.id)).status, 404);
  assert.equal((await apply(legacy.id)).status, 409);
  assert.equal((await foreign.get()).get("content"), "Foreign fixture");
  assert.equal((await ref.get()).get("status"), "approved_pending_apply");
  assert.equal((await legacy.get()).get("status"), "applying");
  assert.equal((await audits(ref.id)).size, 0);
  assert.equal((await audits(legacy.id)).size, 0);
});

test("an authorized update changes the existing document and preserves its other fields", async () => {
  const doc = adminDb.collection("kb_docs").doc("l40_existing_" + randomUUID());
  await doc.create({ tenantId, content: "Fictitious prior value", createdBy: "fixture", internalLabel: "Preserve" });
  const ref = await fixture({ documentId: doc.id, content: "Updated fixture" });
  const count = (await documents()).size;
  const response = await apply(ref.id);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).documentId, doc.id);
  const updated = await doc.get();
  assert.equal(updated.get("content"), "Updated fixture");
  assert.equal(updated.get("createdBy"), "fixture");
  assert.equal(updated.get("internalLabel"), "Preserve");
  assert.equal((await documents()).size, count);
});

test("apply and replay enforce current module, membership, capability and OAuth scopes", async () => {
  const ref = await fixture();
  const raw = "mcp_at_fictitious_" + randomUUID(), token = adminDb.collection("mcp_oauth_tokens").doc(tokenHash(raw));
  await token.create({ tenantId, userId: uid, clientId: "l40-local", scopes: ["context:read"],
    audience: origin + "/api/mcp/remote", expiresAt: Timestamp.fromMillis(Date.now() + 3_600_000) });
  assert.equal((await apply(ref.id, raw)).status, 403);
  await token.update({ scopes: ["context:read", "knowledge:write"] });
  await member.update({ capabilities: [] });
  assert.equal((await apply(ref.id)).status, 403);
  await member.update({ capabilities: ["manage_ai"], status: "blocked" });
  assert.equal((await apply(ref.id)).status, 403);
  await member.update({ status: "active" });
  await entitlement.update({ modules: { ai: false } });
  assert.equal((await apply(ref.id)).status, 403);
  assert.equal((await ref.get()).get("status"), "approved_pending_apply");
  assert.equal((await audits(ref.id)).size, 0);
  await entitlement.update({ modules: { ai: true } });
  const allowed = await apply(ref.id, raw);
  assert.equal(allowed.status, 200, await allowed.clone().text());
  await token.update({ scopes: ["context:read"] });
  assert.equal((await apply(ref.id, raw)).status, 403);
  assert.equal((await audits(ref.id)).size, 1);
});

after(async () => { await adminDb.terminate(); });
