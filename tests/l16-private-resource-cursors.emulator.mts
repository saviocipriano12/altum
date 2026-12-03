import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFile, appendFile } from "node:fs/promises";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { getDoc, getDocs, setDoc, updateDoc, deleteDoc, doc, collection, query, where } from "firebase/firestore";
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin");
const run = Date.now().toString(36), tenantId = "l16_private_" + run, other = tenantId + "_other";
for (const id of [tenantId, other]) await adminDb.collection("tenants").doc(id).set({ status: "active", name: "Fictitious cursor Rules control" });
const roles = [
  { name: "owner", uid: tenantId + "_owner", role: "client_owner", tenant: tenantId },
  { name: "viewer", uid: tenantId + "_viewer", role: "client_viewer", tenant: tenantId },
  { name: "agency", uid: tenantId + "_agency", role: "admin", tenant: tenantId },
  { name: "foreign", uid: tenantId + "_foreign", role: "client_owner", tenant: other },
];
for (const r of roles) {
  await adminDb.collection("users").doc(r.uid).set({ role: r.role, tenantId: r.tenant, status: "active" });
  await adminDb.collection("tenant_users").doc(r.tenant + "_" + r.uid).set({ tenantId: r.tenant, userId: r.uid, role: r.role, status: "active" });
}
const env = await initializeTestEnvironment({ projectId: "demo-altum-qa-lab",
  firestore: { host: "127.0.0.1", port: 8080, rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8") } });
// Firestore emulator authenticated Rules contexts, not real Auth login or API
// authentication coverage. Positive permitted reads establish valid identities.
test("L16 cursor SDK positive controls accept owner, viewer, agency and foreign membership in their permitted tenants", async () => {
  const outcomes = [];
  for (const r of roles) { const snap = await getDoc(doc(env.authenticatedContext(r.uid).firestore(), "tenants", r.tenant)); assert(snap.exists()); outcomes.push({ role: r.name, permittedTenantRead: true }); }
  await appendFile(process.env.L01_EVIDENCE! + "/lab/l16-private-cursors.jsonl", JSON.stringify({ run, name: "positive-identities", outcomes, authentication: "Emulator Rules authenticatedContext only; no actual Auth sign-in claim" }) + "\n");
});
for (const store of ["commerce_resource_state_internal", "stripe_resource_sync"]) for (const role of [...roles, { name: "anonymous", uid: "", role: "", tenant: "" }]) {
  test("L16 cursor SDK " + role.name + " cannot read, list, create, change or delete " + store, async () => {
    const id = tenantId + "_" + store + "_" + role.name, ref = adminDb.collection(store).doc(id);
    await ref.set({ tenantId, protocolVersion: 1, status: "observed", resourceId: "fictitious-only", currentToken: "FICTITIOUS_PRIVATE_CURSOR_SENTINEL" });
    const before = await ref.get(), db = role.uid ? env.authenticatedContext(role.uid).firestore() : env.unauthenticatedContext().firestore(), errors: string[] = [];
    const denied = async (fn: () => Promise<unknown>) => assert.rejects(fn, (error: unknown) => {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      errors.push(code); return code === "permission-denied";
    });
    await denied(() => getDoc(doc(db, store, id)));
    await denied(() => getDocs(query(collection(db, store), where("tenantId", "==", tenantId))));
    await denied(() => updateDoc(doc(db, store, id), { status: "processing" }));
    await denied(() => deleteDoc(doc(db, store, id)));
    await denied(() => setDoc(doc(db, store, id + "_new"), { tenantId, status: "observed" }));
    const after = await ref.get(), created = await adminDb.collection(store).doc(id + "_new").get();
    assert.ok(before.updateTime!.isEqual(after.updateTime!)); assert.deepEqual(after.data(), before.data()); assert.equal(created.exists, false);
    await appendFile(process.env.L01_EVIDENCE! + "/lab/l16-private-cursors.jsonl",
      JSON.stringify({ run, store, role: role.name, errors, deniedOperations: 5, beforeAfterUnchanged: true, creationAbsent: true, noSecretsRecorded: true }) + "\n");
  });
}

for (const role of [...roles, { name: "anonymous", uid: "", role: "", tenant: "" }]) {
  test("L16 Asaas cursor SDK " + role.name + " cannot mutate ordering authority in jobs", async () => {
    const id = tenantId + "_asaas_cursor_" + role.name, ref = adminDb.collection("jobs").doc(id);
    await ref.set({ tenantId, type: "asaas_subscription_state_cursor", protocolVersion: 1, status: "observed", resourceId: "fictitious-subscription" });
    const before = await ref.get(), db = role.uid ? env.authenticatedContext(role.uid).firestore() : env.unauthenticatedContext().firestore();
    for (const action of [() => updateDoc(doc(db, "jobs", id), { status: "observed", fact: { state: "paid" } }), () => deleteDoc(doc(db, "jobs", id)), () => setDoc(doc(db, "jobs", id + "_new"), { tenantId, type: "asaas_platform_payment_cursor", status: "observed" })]) {
      await assert.rejects(action, (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "permission-denied"));
    }
    const after = await ref.get(); assert.ok(before.updateTime!.isEqual(after.updateTime!)); assert.deepEqual(after.data(), before.data()); assert.equal((await adminDb.collection("jobs").doc(id + "_new").get()).exists, false);
    await appendFile(process.env.L01_EVIDENCE! + "/lab/l16-private-cursors.jsonl", JSON.stringify({ run, store: "jobs", role: role.name, deniedMutations: 3, beforeAfterUnchanged: true, scope: "Existing jobs read policy retained; only client mutation of Asaas authority tested" }) + "\n");
  });
}

after(async () => { await env.cleanup(); await adminDb.terminate(); });
