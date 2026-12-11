import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import webpush from "web-push";

const keys = webpush.generateVAPIDKeys();
Object.assign(process.env, {
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  WEB_PUSH_PUBLIC_KEY: keys.publicKey, WEB_PUSH_PRIVATE_KEY: keys.privateKey, WEB_PUSH_SUBJECT: "mailto:push@qa.invalid",
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/client-portal/push/test/route.ts");
const { GET: getSubscriptionStatus, POST: saveSubscription } = await import("../app/api/client-portal/push/subscription/route.ts");
const { upsertPortalPushSubscription } = await import("../app/lib/server/client-portal-push.ts");

test("browser push tests select only the current member's subscription and preserve the account-wide test", async (t) => {
  const id = randomUUID();
  const tenantId = `qa_push_${id}`;
  const otherTenantId = `${tenantId}_other`;
  const uid = `owner_${id}`;
  const otherUid = `peer_${id}`;
  const email = `${uid}@qa.invalid`;
  const password = `${randomUUID()}!aA`;
  const collection = adminDb.collection("client_portal_push_subscriptions");
  const endpoints = { current: "https://push.qa.invalid/current", otherDevice: "https://push.qa.invalid/another", peer: "https://push.qa.invalid/peer" };
  const delivered: string[] = [];
  let simulateRenewal: (() => Promise<void>) | undefined;
  t.mock.method(webpush, "sendNotification", async (subscription: webpush.PushSubscription, payload: string) => {
    delivered.push(subscription.endpoint);
    assert.equal(JSON.parse(payload).title, "Teste de alerta da Cyprian");
    if (simulateRenewal) {
      await simulateRenewal();
      throw Object.assign(new Error("Inscrição antiga expirada no teste"), { statusCode: 410 });
    }
    return { statusCode: 201 };
  });

  const memberRefs = [tenantId, otherTenantId].map(tenant => adminDb.collection("tenant_users").doc(`${tenant}_${uid}`));
  const companyRefs = [tenantId, otherTenantId].map(tenant => adminDb.collection("tenants").doc(tenant));
  const profile = adminDb.collection("users").doc(uid);
  const subscribe = (tenantId: string, uid: string, endpoint: string) => upsertPortalPushSubscription({ tenantId, uid,
    subscription: { endpoint, keys: { p256dh: "synthetic", auth: "synthetic" } } });

  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      profile.set({ uid, email, role: "client_owner", status: "active" }),
      ...companyRefs.map(ref => ref.set({ status: "active", billingStatus: "active" })),
      ...memberRefs.map((ref, index) => ref.set({ userId: uid, tenantId: companyRefs[index].id, role: "client_owner", status: "active" })),
    ]);
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    const [otherDevice, peer, foreign] = await Promise.all([
      subscribe(tenantId, uid, endpoints.otherDevice),
      subscribe(tenantId, otherUid, endpoints.peer), subscribe(otherTenantId, uid, endpoints.current),
    ]);
    const subscriptionUrl = `http://localhost/api/client-portal/push/subscription?tenantId=${tenantId}`;
    const headers = { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
    const status = (browserSubscriptionId: string) => getSubscriptionStatus(new Request(
      `${subscriptionUrl}&${new URLSearchParams({ browserSubscriptionId })}`, { headers },
    ));
    const before = await status("");
    assert.equal(before.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(await before.json(), { enabled: true, publicKey: keys.publicKey, browserRegistered: false });
    const saved = await saveSubscription(new Request(subscriptionUrl, { method: "POST", headers,
      body: JSON.stringify({ subscription: { endpoint: endpoints.current, keys: { p256dh: "synthetic", auth: "synthetic" } } }) }));
    assert.equal(saved.status, 200);
    const current = { id: (await saved.json()).subscriptionId as string };
    assert.equal((await (await status(current.id)).json()).browserRegistered, true);
    assert.equal((await (await status(foreign.id)).json()).browserRegistered, false);
    assert.deepEqual(delivered, []);

    const request = (tenant: string, ids: string[] = [], useToken = true) => POST(new Request(
      `http://localhost/api/client-portal/push/test?${new URLSearchParams([["tenantId", tenant], ...ids.map(value => ["browserSubscriptionId", value])])}`,
      { method: "POST", headers: useToken ? { Authorization: `Bearer ${idToken}` } : {} },
    ));
    assert.equal((await request(tenantId, [current.id], false)).status, 401);
    for (const ids of [[""], ["invalid"], [current.id, otherDevice.id]]) assert.equal((await request(tenantId, ids)).status, 400);
    for (const target of [peer.id, foreign.id]) assert.equal((await request(tenantId, [target])).status, 404);
    assert.deepEqual(delivered, []);

    const targeted = await request(tenantId, [current.id]);
    assert.equal(targeted.status, 200);
    assert.equal(targeted.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual((await targeted.json()).result, { sent: 1, failed: 0, pruned: 0 });
    assert.deepEqual(delivered, [endpoints.current]);
    const limited = await request(tenantId, [otherDevice.id]);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("Retry-After")) > 0);
    assert.deepEqual(delivered, [endpoints.current]);

    const clearQuota = async () => {
      const rows = await adminDb.collection("client_portal_push_test_rate").where("tenantId", "==", tenantId).get();
      await Promise.all(rows.docs.map(row => row.ref.delete()));
    };
    await clearQuota();
    delivered.length = 0;
    const untargeted = await request(tenantId);
    assert.equal(untargeted.status, 200);
    assert.deepEqual((await untargeted.json()).result, { sent: 2, failed: 0, pruned: 0 });
    assert.deepEqual(delivered.sort(), [endpoints.otherDevice, endpoints.current]);

    await clearQuota();
    simulateRenewal = async () => { await subscribe(tenantId, otherUid, endpoints.current); };
    const expired = await request(tenantId, [current.id]);
    assert.equal(expired.status, 200);
    assert.deepEqual((await expired.json()).result, { sent: 0, failed: 1, pruned: 0 });
    const renewed = await collection.doc(current.id).get();
    assert.equal(renewed.get("uid"), otherUid);
    assert.equal(renewed.get("enabled"), true);
    assert.equal((await request(tenantId, [current.id])).status, 404);
  } finally {
    await Promise.all([profile, ...memberRefs, ...companyRefs].map(ref => ref.delete()));
    for (const name of ["client_portal_push_subscriptions", "client_portal_push_test_rate"]) {
      const rows = await adminDb.collection(name).where("tenantId", "in", [tenantId, otherTenantId]).get();
      await Promise.all(rows.docs.map(row => row.ref.delete()));
    }
    await adminAuth.deleteUser(uid);
    await adminDb.terminate();
  }
});
