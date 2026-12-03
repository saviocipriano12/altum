import assert from "node:assert/strict";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";

export async function seedOutboundActor(db: Firestore, auth: Auth, tenantId: string) {
  assert.match(process.env.FIREBASE_PROJECT_ID || "", /^demo-/);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const actor = { id: tenantId + "_operator", name: "Atendente QA" };
  await auth.createUser({ uid: actor.id });
  const tenant = db.collection("tenants").doc(tenantId);
  const user = db.collection("users").doc(actor.id);
  const membership = db.collection("tenant_users").doc(tenantId + "_" + actor.id);
  const entitlements = db.collection("tenant_entitlements").doc(tenantId);
  const access = { tenantId, role: "client_owner", status: "active" };
  await db.batch().set(tenant, { status: "active", billingStatus: "active", accessStatus: "active" })
    .set(user, { ...access, uid: actor.id, name: actor.name })
    .set(membership, { ...access, userId: actor.id })
    .set(entitlements, { tenantId, mode: "custom", modules: { inbox: true }, limits: {} }).commit();
  return { actor, async cleanup() {
    await db.batch().delete(tenant).delete(user).delete(membership).delete(entitlements).commit();
    await auth.deleteUser(actor.id);
  } };
}
