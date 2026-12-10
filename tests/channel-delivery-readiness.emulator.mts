import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET: channels } = await import("../app/api/tenant/[tenantId]/channels/route.ts");
const { GET: readiness } = await import("../app/api/tenant/[tenantId]/readiness/route.ts");
const { POST: embeddedSignup } = await import("../app/api/integrations/whatsapp/embedded-signup/route.ts");

test("Channels and Onboarding agree on which WhatsApp connections can receive and send", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = `delivery_readiness_${suffix}`;
  const uid = `owner_${suffix}`;
  const email = `${uid}@qa.invalid`;
  const password = `${randomUUID()}Qa!27`;
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const channel = adminDb.collection("tenant_channels").doc(`${tenantId}_whatsapp`);
  const environmentKeys = ["META_APP_ID", "META_APP_SECRET", "META_VERIFY_TOKEN", "META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID", "META_PHONE_ID", "META_WA_TOKEN"] as const;
  const previous = new Map(environmentKeys.map(key => [key, process.env[key]]));
  for (const key of environmentKeys) delete process.env[key];
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.allSettled([tenant.delete(), user.delete(), membership.delete(), channel.delete(), adminAuth.deleteUser(uid)]);
    await adminDb.terminate();
  });

  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, "127.0.0.1", "Readiness must not contact a live provider");
    return localFetch(input, options);
  });
  await Promise.all([
    adminAuth.createUser({ uid, email, password, emailVerified: true }),
    tenant.set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
    user.set({ tenantId, role: "client_owner", status: "active" }),
    membership.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    channel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", displayName: "WhatsApp de teste",
      status: "active", connectionStatus: "ready", phoneNumberId: "123456789", accessToken: "fictitious-meta-credential" }),
  ]);
  const auth = await localFetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(auth.status, 200);
  const { idToken } = await auth.json() as { idToken: string };
  const headers = { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
  const context = { params: Promise.resolve({ tenantId }) };
  async function check(expected: { connection: string; incoming: boolean; outgoing: boolean; operational: boolean; guidance: RegExp }) {
    const list = await channels(new Request(`http://127.0.0.1/api/tenant/${tenantId}/channels?view=inbox`, { headers }), context);
    assert.equal(list.status, 200);
    const { items } = await list.json();
    assert.equal(items.length, 1, "an existing tenant channel keeps its identity when disconnected");
    const entry = items.find((item: { id: string }) => item.id === channel.id);
    assert.ok(entry);
    assert.equal(entry.connectionStatus, expected.connection);
    assert.equal(entry.inboundReady, expected.incoming);
    assert.equal(entry.outboundReady, expected.outgoing);
    assert.doesNotMatch(JSON.stringify(entry), /fictitious-meta-credential|fictitious-verify-token|fictitious-app-secret/);

    const response = await readiness(new Request(`http://127.0.0.1/api/tenant/${tenantId}/readiness`, { headers }), context);
    assert.equal(response.status, 200);
    const result = await response.json();
    const criterion = result.checklist.find((item: { id: string }) => item.id === "channel_connected");
    assert.equal(criterion.blocking, !expected.operational);
    assert.equal(result.summary.operationalChannels, Number(expected.operational));
    assert.match(criterion.evidence, expected.guidance);
  }

  await check({ connection: "ready", incoming: false, outgoing: true, operational: false, guidance: /Confira a entrada/ });
  await channel.update({ verifyToken: "fictitious-verify-token", appSecret: "fictitious-app-secret", connectionStatus: "webhook_pending" });
  await check({ connection: "webhook_pending", incoming: false, outgoing: true, operational: false, guidance: /Confira a entrada/ });
  await channel.update({ connectionStatus: "ready" });
  await check({ connection: "ready", incoming: true, outgoing: true, operational: true, guidance: /canal com entrada e envio configurados/ });
  await channel.update({ distributionEnabled: false });
  await check({ connection: "ready", incoming: true, outgoing: true, operational: false, guidance: /distribuição de conversas/ });
  process.env.META_PHONE_ID = "unrelated-agency-phone";
  process.env.META_WA_TOKEN = "fictitious-agency-credential";
  await channel.update({ connectionStatus: "offline", distributionEnabled: true });
  await check({ connection: "offline", incoming: false, outgoing: false, operational: false, guidance: /Revise a conexão/ });

  const configRequest = () => new Request("http://127.0.0.1/api/integrations/whatsapp/embedded-signup", {
    method: "POST", headers, body: JSON.stringify({ tenantId, action: "config" }),
  });
  const unavailable = await embeddedSignup(configRequest());
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, "official_whatsapp_unavailable");
  process.env.META_APP_ID = "test-app-id";
  process.env.META_APP_SECRET = "test-server-app-secret";
  process.env.META_VERIFY_TOKEN = "test-server-verify-token";
  process.env.META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID = "test-signup-id";
  const available = await embeddedSignup(configRequest());
  assert.equal(available.status, 200);
  const config = await available.json();
  assert.equal(config.configId, "test-signup-id");
  assert.doesNotMatch(JSON.stringify(config), /test-server-/);
});
