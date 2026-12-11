import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.ok(!process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
assert.ok(!process.env.FIREBASE_CLIENT_EMAIL && !process.env.FIREBASE_PRIVATE_KEY);

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { GET, POST } = await import("../app/api/tenant/[tenantId]/kb-docs/route");
const { PATCH } = await import("../app/api/tenant/[tenantId]/kb-docs/[docId]/route");

test("knowledge publication handles text and files with safe replay and concurrent edits", async (t) => {
  const tenantId = "knowledge_" + randomUUID();
  const uid = randomUUID();
  const email = uid + "@demo.invalid";
  const password = randomUUID() + "A1!";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const member = adminDb.collection("tenant_users").doc(tenantId + "_" + uid);
  const entitlement = adminDb.collection("tenant_entitlements").doc(tenantId);
  const catalog = adminDb.collection("kb_docs").doc(tenantId + "_catalog");
  const documents = adminDb.collection("kb_docs").where("tenantId", "==", tenantId);
  const receipts = adminDb.collection("jobs").where("tenantId", "==", tenantId);

  await adminAuth.createUser({ uid, email, password, emailVerified: true });
  t.after(async () => {
    const [sources, publications] = await Promise.all([documents.get(), receipts.get()]);
    await Promise.all([tenant, user, member, entitlement, ...sources.docs.map(doc => doc.ref),
      ...publications.docs.map(doc => doc.ref)].map(ref => ref.delete()));
    await adminAuth.deleteUser(uid);
  });
  await Promise.all([
    tenant.set({ name: "Demo knowledge", status: "active", billingStatus: "active" }),
    user.set({ email, status: "active", role: "client_owner", defaultTenantId: tenantId }),
    member.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    entitlement.set({ tenantId, mode: "custom", modules: { ai: true, commerce: false } }),
    catalog.set({ tenantId, type: "catalog", content: "Produto de teste" }),
  ]);
  const signIn = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(signIn.status, 200);
  const { idToken } = await signIn.json();
  const base = `http://127.0.0.1:48238/api/tenant/${tenantId}/kb-docs`;
  const read = (knowledge = true) => GET(new Request(base + (knowledge ? "?view=knowledge" : ""), {
    headers: { Authorization: `Bearer ${idToken}` },
  }), { params: Promise.resolve({ tenantId }) });
  const write = (content: string, requestId: string, edit?: { docId: string; expectedRevision: string }, file?: unknown) => {
    const req = new Request(base + (edit ? `/${edit.docId}` : "") + "?view=knowledge", {
      method: edit ? "PATCH" : "POST",
      headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json", "Idempotency-Key": requestId },
      body: JSON.stringify({ type: "faq", content, tags: ["faq"], expectedRevision: edit?.expectedRevision, file }),
    });
    return edit ? PATCH(req, { params: Promise.resolve({ tenantId, docId: edit.docId }) }) : POST(req, { params: Promise.resolve({ tenantId }) });
  };

  assert.equal((await read(false)).status, 403);
  const empty = await read();
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).items, []);

  const original = "Título e resposta de teste. ".repeat(50).trim();
  const creationKey = randomUUID();
  const attempts = await Promise.all([write(original, creationKey), write(original, creationKey)]);
  assert.deepEqual(attempts.map(attempt => attempt.status), [200, 200]);
  const results = await Promise.all(attempts.map(attempt => attempt.json()));
  assert.deepEqual(results.map(result => result.replayed).sort(), [false, true]);
  const docId = results[0].kbDocId;
  assert.equal(results[1].kbDocId, docId);
  assert.equal((await receipts.get()).size, 1);
  assert.equal((await documents.get()).size, 2);
  const { items: [published] } = await (await read()).json();
  assert.equal(published.content, original);
  for (const { item } of results) {
    assert.equal(item.id, docId);
    assert.equal(item.content, original);
    assert.equal(item.editRevision, published.editRevision);
  }

  const differentContent = await write("Outra resposta", creationKey);
  assert.equal(differentContent.status, 409);
  assert.equal((await differentContent.json()).code, "knowledge_request_conflict");

  const source = adminDb.collection("kb_docs").doc(docId);
  await source.update({ mediaTitle: "Manual", useInAi: false });
  const stale = await write("Tentativa antiga", randomUUID(), { docId, expectedRevision: published.editRevision });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "knowledge_revision_conflict");
  assert.equal((await source.get()).get("content"), original);

  const { items: [current] } = await (await read()).json();
  const edit = { docId, expectedRevision: current.editRevision };
  const key = randomUUID();
  const update = await write("Versão revisada", key, edit);
  assert.equal(update.status, 200);
  assert.equal((await update.json()).kbDocId, docId);
  assert.equal((await (await write("Versão revisada", key, edit)).json()).replayed, true);
  const saved = await source.get();
  assert.equal(saved.get("content"), "Versão revisada");
  assert.equal(saved.get("mediaTitle"), "Manual");
  assert.equal(saved.get("useInAi"), false);

  const importedText = "Condições de atendimento descritas no manual. ".repeat(55).trim();
  const file = { name: "Manual.pdf", format: "pdf", digest: "b".repeat(64) };
  assert.equal((await write(importedText, randomUUID())).status, 400);
  const doubleImport = await Promise.all([write(importedText, randomUUID(), undefined, file),
    write(importedText, randomUUID(), undefined, { ...file, name: "Outro nome.pdf" })]);
  assert.deepEqual(doubleImport.map(result => result.status).sort(), [200, 409]);
  const duplicate = await doubleImport.find(result => result.status === 409)!.json();
  assert.equal(duplicate.code, "knowledge_file_already_published");

  const { items } = await (await read()).json();
  const imported = items.find((item: { file?: typeof file }) => item.file?.digest === file.digest);
  assert.equal(imported.content, importedText);
  assert.equal((await documents.get()).size, 3);

  const fileRef = adminDb.collection("kb_docs").doc(imported.id);
  const nextFile = { name: "Manual novo.docx", format: "docx", digest: "c".repeat(64) };
  const rejected = await write("X".repeat(8001), randomUUID(), { docId: imported.id, expectedRevision: imported.editRevision }, nextFile);
  assert.equal(rejected.status, 400);
  assert.equal((await fileRef.get()).get("content"), importedText);
  assert.equal((await fileRef.get()).get("knowledgeFile.digest"), file.digest);

  const replace = await write("Novo manual importado", randomUUID(), { docId: imported.id, expectedRevision: imported.editRevision }, nextFile);
  assert.equal(replace.status, 200);
  const { item } = await replace.json();
  assert.equal(item.id, imported.id);
  assert.equal(item.content, "Novo manual importado");
  assert.deepEqual(item.file, nextFile);
  assert.notEqual(item.editRevision, imported.editRevision);
  assert.deepEqual((await fileRef.get()).get("knowledgeFile"), nextFile);
  assert.equal((await write(importedText, randomUUID(), undefined, file)).status, 200);
});
