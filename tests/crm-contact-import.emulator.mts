import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/tenant/[tenantId]/leads/import/route.ts");

test("CSV import ties all errors to their source lines and keeps international permission on the same number", async context => {
  const tenantId = "qa_import_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_owner", email = uid + "@qa.invalid", password = randomUUID() + "Qa!9";
  context.after(async () => {
    for (const collection of await adminDb.listCollections()) {
      const matches = await collection.where("tenantId", "==", tenantId).get();
      for (const doc of matches.docs) await adminDb.recursiveDelete(doc.ref);
    }
    await adminAuth.deleteUser(uid);
  });
  await adminAuth.createUser({ uid, email, password, emailVerified: true });
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" }),
    adminDb.collection("users").doc(uid).set({ tenantId, role: "client_owner", status: "active" }),
    adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true } }),
  ]);
  const auth = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(auth.status, 200);
  const { idToken } = await auth.json();
  const scope = { params: Promise.resolve({ tenantId }) };
  const leads = adminDb.collection("leads").where("tenantId", "==", tenantId);
  const phoneNumber = "12025550184";

  async function send(csvContent: string) {
    const response = await POST(new Request("http://127.0.0.1/contacts/import", { method: "POST",
      headers: { authorization: "Bearer " + idToken, "content-type": "application/json" }, body: JSON.stringify({ csvContent }) }), scope);
    return { status: response.status, body: await response.json() };
  }

  const malformed = await send('nome;telefone\n"Contato;+12025550184');
  assert.equal(malformed.status, 400);
  assert.match(malformed.body.error, /linha 2/);
  assert.equal((await leads.get()).size, 0);

  const file = ['\uFEFF', 'nome;telefone;observacoes;consent_whatsapp', 'Contato fictício;+' + phoneNumber + ';"Linha 1\nLinha 2";sim',
    ...Array.from({ length: 181 }, () => ';;sem identificação;')].join("\n");
  const output = await send(file);
  assert.equal(output.status, 200, JSON.stringify(output.body));
  assert.equal(output.body.summary.created, 1);
  assert.equal(output.body.summary.skipped, 181);
  assert.equal(output.body.rows.length, 180);
  assert.equal(output.body.issues.length, 181);
  assert.equal(output.body.issues[0].row, 5);
  assert.equal(output.body.issues[180].row, 185);

  const [contact] = (await leads.get()).docs;
  assert.equal(contact.get("telefone"), phoneNumber);
  assert.equal(contact.get("whatsappCampaignConsent.allowed"), true);
  assert.equal(contact.get("whatsappCampaignConsent.phone"), phoneNumber);
  const blocked = await send('nome;telefone;consent_whatsapp\nContato fictício;+' + phoneNumber + ';não');
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.summary.whatsAppOptOutsRecorded, 1);
  assert.equal((await contact.ref.get()).get("whatsappCampaignConsent.allowed"), false);
});
