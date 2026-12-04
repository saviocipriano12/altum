import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import sharp from "sharp";
import { GET, PATCH } from "../app/api/client-portal/profile/route";
import { GET as me } from "../app/api/client-portal/me/route";
import { POST as syncEmail } from "../app/api/client-portal/profile/email/route";
import { adminAuth, adminDb } from "../app/lib/server/firebase-admin";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

test("a member edits their own profile, while conflicts, invalid files and cross-company access preserve it", async () => {
  const id = randomUUID();
  const tenantId = `profile_${id}`;
  const otherTenantId = `profile_other_${id}`;
  const uid = `profile_a_${id}`;
  const otherUid = `profile_b_${id}`;
  const password = "Local-Profile-Only!87";
  const tenants = [tenantId, otherTenantId].map((tenant) => adminDb.collection("tenants").doc(tenant));
  const users = [uid, otherUid].map((user) => adminDb.collection("users").doc(user));
  const profiles = [uid, otherUid].map((user) => adminDb.collection("client_personal_profiles").doc(user));
  const memberships = [
    adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`),
    adminDb.collection("tenant_users").doc(`${otherTenantId}_${otherUid}`),
  ];
  const legacy = adminDb.collection("client_portal_users").doc(uid);
  const records = [...tenants, ...users, ...profiles, ...memberships, legacy];

  async function signInAt(email: string) {
    const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return String((await response.json()).idToken);
  }
  async function signIn(userId: string, name: string) {
    const email = `${userId}@profile.invalid`;
    await adminAuth.createUser({ uid: userId, email, password, displayName: name, emailVerified: true });
    return signInAt(email);
  }
  function request(token: string, tenant = tenantId, body?: FormData, route = "profile") {
    return new Request(`http://127.0.0.1/api/client-portal/${route}?tenantId=${encodeURIComponent(tenant)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      ...(body ? { method: "PATCH", body } : {}),
    });
  }
  function edit(revision: number, name: string, operation: string, bytes?: Uint8Array) {
    const payload = new FormData();
    payload.set("revision", String(revision));
    payload.set("name", name);
    payload.set("photoOperation", operation);
    if (bytes) {
      const image = new Uint8Array(bytes).buffer;
      payload.set("photo", new Blob([image], { type: "image/jpeg" }), "test.jpg");
    }
    return payload;
  }

  try {
    const [token, otherToken] = await Promise.all([signIn(uid, "Antes"), signIn(otherUid, "Outra pessoa")]);
    await Promise.all([
      ...tenants.map((ref) => ref.set({ status: "active", name: "Empresa de teste", billingStatus: "active" })),
      ...users.map((ref) => ref.set({ status: "active", role: "client_viewer", name: ref.id === uid ? "Antes" : "Outra pessoa" })),
      memberships[0].set({ userId: uid, tenantId, status: "active", role: "client_viewer", name: "Antes" }),
      memberships[1].set({ userId: otherUid, tenantId: otherTenantId, status: "active", role: "client_viewer", name: "Outra pessoa" }),
      legacy.set({ status: "active", name: "Antes", tenantId }),
    ]);

    assert.equal((await GET(request(""))).status, 401);
    assert.equal((await PATCH(request(otherToken, tenantId, edit(0, "Intruso", "keep")))).status, 403);
    assert.equal((await PATCH(request(token, tenantId, edit(0, "Nome", "replace", new Uint8Array([1, 2, 3]))))).status, 400);
    assert.deepEqual(await (await GET(request(token))).json(), { name: "Antes", revision: 0, avatar: null });

    const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    const response = await PATCH(request(token, tenantId, edit(0, "  Ana  Vitória ", "replace", photo)));
    assert.equal(response.status, 200, await response.clone().text());
    const updated = await response.json();
    assert.equal(updated.name, "Ana Vitória");
    assert.equal(updated.revision, 1);
    assert.match(updated.avatar, /^data:image\/webp;base64,/);
    const normalizedPhoto = await sharp(Buffer.from(updated.avatar.split(",")[1], "base64")).metadata();
    assert.equal(normalizedPhoto.width, 320);
    assert.equal(normalizedPhoto.height, 320);
    assert.equal((await users[0].get()).get("name"), updated.name);
    assert.equal((await memberships[0].get()).get("name"), updated.name);
    assert.equal((await legacy.get()).get("name"), updated.name);
    assert.equal((await (await me(request(token, tenantId, undefined, "me"))).json()).portalUser.name, updated.name);
    assert.deepEqual(await (await GET(request(token))).json(), updated);
    assert.equal((await users[1].get()).get("name"), "Outra pessoa");
    assert.equal((await PATCH(request(token, tenantId, edit(0, "Nome obsoleto", "remove")))).status, 409);
    assert.deepEqual(await (await PATCH(request(token, tenantId, edit(0, updated.name, "replace", photo)))).json(), updated);

    const removed = await PATCH(request(token, tenantId, edit(1, updated.name, "remove")));
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { name: updated.name, revision: 2, avatar: null });

    const changedAddress = `new-${id}@profile.invalid`;
    await adminAuth.updateUser(uid, { email: changedAddress, emailVerified: false });
    assert.equal((await syncEmail(request(await signInAt(changedAddress)))).status, 409);
    assert.notEqual((await users[0].get()).get("email"), changedAddress);
    await adminAuth.updateUser(uid, { emailVerified: true });
    const verifiedToken = await signInAt(changedAddress);
    const synced = await syncEmail(request(verifiedToken));
    assert.equal(synced.status, 200, await synced.clone().text());
    assert.equal((await users[0].get()).get("email"), changedAddress);
    assert.equal((await memberships[0].get()).get("email"), changedAddress);
    assert.equal((await legacy.get()).get("email"), changedAddress);
    assert.equal((await (await me(request(verifiedToken, tenantId, undefined, "me"))).json()).portalUser.email, changedAddress);
  } finally {
    await Promise.allSettled([
      ...records.map((ref) => ref.delete()),
      adminAuth.deleteUser(uid),
      adminAuth.deleteUser(otherUid),
    ]);
  }
});
