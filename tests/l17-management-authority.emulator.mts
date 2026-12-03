import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFile, appendFile } from "node:fs/promises";
import { initializeTestEnvironment, assertFails } from "@firebase/rules-unit-testing";
import { getDoc, setDoc, doc } from "firebase/firestore";
import { fictitiousShopifyCallback } from "./helpers/shopify-callback-fixture.mts";
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
process.env.SHOPIFY_CLIENT_SECRET = "FICTITIOUS_MANAGEMENT_SHOPIFY";
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { GET: list } = await import("../app/api/tenant/[tenantId]/ecommerce/connections/route");
const { PATCH: patch, DELETE: disconnect } = await import("../app/api/tenant/[tenantId]/ecommerce/connections/[connectionId]/route");
const { verifyEcommerceWebhookSecret } = await import("../lib/server/ecommerce");
const { createHmac } = await import("node:crypto");
const run = Date.now().toString(36), tenantId = "l17_management_" + run, tokens = new Map<string, string>(), created: string[] = [];
for (const [name, role] of [["owner", "client_owner"], ["viewer", "client_viewer"]] as const) {
  const uid = tenantId + "_" + name, email = uid + "@example.invalid", password = "Fictitious-password-only-739!";
  await adminAuth.createUser({ uid, email, password, disabled: false }); created.push(uid);
  await adminDb.collection("users").doc(uid).set({ tenantId, role, status: "active", email, name: "Fictitious " + name });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, role, status: "active" });
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fictitious-demo-key", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const result = await response.json(); assert.equal(response.status, 200); assert.equal(result.localId, uid); assert.equal(typeof result.idToken, "string"); tokens.set(name, result.idToken);
}
await adminDb.collection("tenants").doc(tenantId).set({ status: "active", platformPlan: "operacao" });
await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", entitlementSource: "admin_fixture", modules: { commerce: true, inbox: true, crm: true } });
const rules = await initializeTestEnvironment({ projectId: "demo-altum-qa-lab", firestore: { host: "127.0.0.1", port: 8080, rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8") } });
let sequence = 0;
async function fixture(name: string) {
  const connectionId = `${tenantId}_${name}`, storeId = `fictitious-management-${++sequence}.myshopify.com`, input = { tenantId, connectionId, storeId };
  const ref = adminDb.collection("ecommerce_connections").doc(connectionId);
  await ref.set({ tenantId, provider: "shopify", status: "active", syncMode: "api", storeId, storeUrl: "https://" + storeId, displayName: "Fictitious store", webhookSecret: "FICTITIOUS_CONNECTION_ONLY" });
  const uri = await fictitiousShopifyCallback(input, "products/create"); return { ...input, ref, uri };
}
function request(method: string, connectionId: string, role = "owner", body?: Record<string, unknown>, targetTenant = tenantId) {
  return new Request(`https://altum-fixture.invalid/api/tenant/${targetTenant}/ecommerce/connections/${connectionId}`, { method,
    headers: { authorization: "Bearer " + tokens.get(role), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
function params(connectionId: string, targetTenant = tenantId) { return { params: Promise.resolve({ tenantId: targetTenant, connectionId }) }; }
async function validCallback(f: Awaited<ReturnType<typeof fixture>>) {
  const raw = JSON.stringify({ id: "fictitious-product", title: "Fictitious" });
  return verifyEcommerceWebhookSecret((await f.ref.get()).data()!, new Request(f.uri, { method: "POST", body: raw, headers: {
    "x-shopify-topic": "products/create", "x-shopify-shop-domain": f.storeId, "x-shopify-hmac-sha256": createHmac("sha256", process.env.SHOPIFY_CLIENT_SECRET!).update(raw).digest("base64") } }), "shopify", raw);
}
async function evidence(name: string, fn: (detail: Record<string, unknown>) => Promise<void>) {
  const detail: Record<string, unknown> = {}; let error: string | null = null;
  try { await fn(detail); } catch (e) { error = String(e); throw e; }
  finally { await appendFile(process.env.L01_EVIDENCE! + "/lab/l17-management.jsonl", JSON.stringify({ run, name, detail, error, pass: !error, authTokensOrSecretsRecorded: false }) + "\n"); }
}
test("L17 authenticated management list excludes private callback credentials for owner and viewer", () => evidence("public-projection", async d => {
  const f = await fixture("projection"); const results = [];
  for (const role of ["owner", "viewer"]) {
    const response = await list(request("GET", "", role), { params: Promise.resolve({ tenantId }) }), body = await response.json();
    assert.equal(response.status, 200); const item = body.connections.find((row: { id: string }) => row.id === f.connectionId); assert(item);
    assert.equal(item.shopifyWebhookBinding, undefined); assert.equal(item.apiCredentials, undefined);
    assert(!JSON.stringify(body).includes("tokenCipher")); assert(!JSON.stringify(body).includes(new URL(f.uri).searchParams.get("origin")!));
    results.push({ role, status: response.status, privateBindingExcluded: true });
  }
  Object.assign(d, { connectionId: f.connectionId, results });
}));
test("L17 harmless authorized metadata edit preserves callback identity and authority", () => evidence("metadata-edit", async d => {
  const f = await fixture("metadata"), before = (await f.ref.get()).data()!;
  const response = await patch(request("PATCH", f.connectionId, "owner", { displayName: "Renamed fictitious store", notes: "Local fixture note" }), params(f.connectionId));
  const after = (await f.ref.get()).data()!; Object.assign(d, { status: response.status, displayName: after.displayName, bindingUnchanged: JSON.stringify(after.shopifyWebhookBinding) === JSON.stringify(before.shopifyWebhookBinding) });
  assert.equal(response.status, 200); assert.equal(after.displayName, "Renamed fictitious store"); assert.deepEqual(after.shopifyWebhookBinding, before.shopifyWebhookBinding); assert.equal(await validCallback(f), true);
}));
test("L17 viewer and foreign tenant operations are denied without changing the connection", () => evidence("negative-management", async d => {
  const f = await fixture("denied"), before = await f.ref.get(), responses = [];
  responses.push(await patch(request("PATCH", f.connectionId, "viewer", { displayName: "Forbidden" }), params(f.connectionId)));
  responses.push(await disconnect(request("DELETE", f.connectionId, "viewer"), params(f.connectionId)));
  responses.push(await patch(request("PATCH", f.connectionId, "owner", { displayName: "Foreign" }, tenantId + "_other"), params(f.connectionId, tenantId + "_other")));
  Object.assign(d, { statuses: responses.map(r => r.status), unchanged: (await f.ref.get()).updateTime!.isEqual(before.updateTime!) });
  assert(responses.every(r => r.status === 403)); assert.ok((await f.ref.get()).updateTime!.isEqual(before.updateTime!));
}));
test("L17 explicit authorized credential rotation invalidates the previous private callback", () => evidence("rotate-callback", async d => {
  const f = await fixture("rotate"), before = (await f.ref.get()).data()!;
  const response = await patch(request("PATCH", f.connectionId, "owner", { rotateWebhookSecret: true }), params(f.connectionId)), body = await response.json(), after = (await f.ref.get()).data()!;
  Object.assign(d, { status: response.status, secretReturnedOnlyToAuthorizedOwner: typeof body.webhookSecret === "string", generationChanged: after.authorizationVersion !== before.authorizationVersion, bindingRemoved: !after.shopifyWebhookBinding });
  assert.equal(response.status, 200); assert.equal(typeof body.webhookSecret, "string"); assert.notEqual(after.webhookSecret, before.webhookSecret); assert.equal(after.shopifyWebhookBinding, undefined); assert.equal(await validCallback(f), false);
}));
test("L17 explicit authorized disconnect revokes binding without deleting historical business records", () => evidence("disconnect", async d => {
  const f = await fixture("disconnect"), order = adminDb.collection("ecommerce_orders").doc(f.connectionId + "_historical");
  await order.set({ tenantId, connectionId: f.connectionId, provider: "shopify", externalOrderId: "fictitious-historical", paymentStatus: "paid" }); const before = await order.get();
  const response = await disconnect(request("DELETE", f.connectionId), params(f.connectionId)), after = (await f.ref.get()).data()!;
  Object.assign(d, { status: response.status, connectionStatus: after.connectionStatus, bindingRemoved: !after.shopifyWebhookBinding, historicalUnchanged: (await order.get()).updateTime!.isEqual(before.updateTime!) });
  assert.equal(response.status, 200); assert.equal(after.status, "paused"); assert.equal(after.shopifyWebhookBinding, undefined); assert.equal(await validCallback(f), false); assert.ok((await order.get()).updateTime!.isEqual(before.updateTime!));
}));
test("L17 Firestore SDK cannot read or alter private binding even with a valid owner profile", () => evidence("sdk-private-binding", async d => {
  const f = await fixture("sdk"), before = await f.ref.get(), roles = [tenantId + "_owner", tenantId + "_viewer", "fictitious-foreign-identity"];
  for (const uid of roles) { const db = rules.authenticatedContext(uid).firestore(); await assertFails(getDoc(doc(db, "ecommerce_connections", f.connectionId))); await assertFails(setDoc(doc(db, "ecommerce_connections", f.connectionId), { status: "active", shopifyWebhookBinding: { version: 1 } }, { merge: true })); }
  await assertFails(getDoc(doc(rules.unauthenticatedContext().firestore(), "ecommerce_connections", f.connectionId)));
  Object.assign(d, { identitiesDenied: roles.length, anonymousDenied: true, privateRecordUnchanged: (await f.ref.get()).updateTime!.isEqual(before.updateTime!) }); assert.ok((await f.ref.get()).updateTime!.isEqual(before.updateTime!));
}));
after(async () => { await rules.cleanup(); for (const uid of created) await adminAuth.deleteUser(uid); await adminDb.terminate(); });
