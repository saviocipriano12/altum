import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { WhatsAppChannelConfig } from "../app/lib/server/whatsapp-channel.ts";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { pairEvolutionSession } = await import("../lib/server/messaging/evolution-pairing.ts");
const refs = new Map<string, FirebaseFirestore.DocumentReference>();

async function seed(sessionId: string, overrides: { gateway?: string; explicit?: boolean; id?: string; alias?: string } = {}) {
  const id = overrides.id || `qa-channel-${randomUUID()}`;
  const gatewayEndpoint = overrides.gateway || "https://gateway-one.qa.invalid";
  const channel: WhatsAppChannelConfig = {
    id, tenantId: `qa-tenant-${randomUUID()}`, source: "tenant_channel", provider: "evolution",
    gatewayEndpoint, accessToken: "qa-only-never-sent", phoneNumberId: id,
    sessionId: overrides.explicit === false ? undefined : sessionId,
  };
  const data = {
    tenantId: channel.tenantId, type: "whatsapp", provider: channel.provider, status: "active",
    connectionStatus: "auth_pending", metadata: {
      gatewayEndpoint,
      ...(channel.sessionId ? { [overrides.alias || "sessionId"]: channel.sessionId } : {}),
    },
  };
  const ref = adminDb.collection("tenant_channels").doc(id);
  refs.set(id, ref);
  await ref.set(data);
  return { channel, ref, data };
}

const paired = async () => ({ result: "connected", channelUpdate: { connectionStatus: "ready" } });

test("a legacy alias owns its session even when gateway URLs differ only in spelling", async () => {
  const name = `qa-${randomUUID()}`;
  const legacy = await seed(name, { gateway: "https://GATEWAY-ONE.qa.invalid:443/", alias: "instanceId" });
  const duplicate = await seed(name);
  await assert.rejects(() => pairEvolutionSession(duplicate.channel, async () => assert.fail("Duplicate reached pairing")),
    { code: "EVOLUTION_INSTANCE_ALREADY_BOUND" });
  assert.equal((await legacy.ref.get()).get("connectionStatus"), "auth_pending");
  assert.equal((await duplicate.ref.get()).get("connectionStatus"), "auth_pending");
});

test("the default channel-derived instance name counts as an existing assignment", async () => {
  const name = `qa-${randomUUID()}`;
  await seed(name, { id: name, explicit: false });
  const duplicate = await seed(name);
  await assert.rejects(() => pairEvolutionSession(duplicate.channel, async () => assert.fail("Duplicate reached pairing")),
    { code: "EVOLUTION_INSTANCE_ALREADY_BOUND" });
});

test("the same name can be paired independently on different gateways", async () => {
  const name = `qa-${randomUUID()}`;
  const first = await seed(name);
  const second = await seed(name, { gateway: "https://gateway-two.qa.invalid" });
  assert.deepEqual(await Promise.all([pairEvolutionSession(first.channel, paired), pairEvolutionSession(second.channel, paired)]),
    ["connected", "connected"]);
});

test("concurrent QR requests run only one provider operation and permit a retry after failure", async () => {
  const { channel, ref } = await seed(`qa-${randomUUID()}`);
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const first = pairEvolutionSession(channel, async () => {
    entered.resolve();
    await finish.promise;
    throw new Error("simulated connection error");
  });
  const firstFailed = assert.rejects(first, /simulated connection error/);
  try {
    await Promise.race([entered.promise, first]);
    await assert.rejects(() => pairEvolutionSession(channel, async () => assert.fail("Second QR request reached pairing")),
      { code: "EVOLUTION_PAIRING_IN_PROGRESS" });
  } finally { finish.resolve(); }
  await firstFailed;
  assert.equal(await pairEvolutionSession(channel, paired), "connected");
  assert.equal((await ref.get()).get("connectionStatus"), "ready");
});

test("a late QR result cannot mark a replacement channel as connected", async () => {
  const { channel, ref, data } = await seed(`qa-${randomUUID()}`);
  await assert.rejects(() => pairEvolutionSession(channel, async () => {
    await ref.delete();
    await ref.create(data);
    return paired();
  }), { code: "EVOLUTION_SESSION_CHANGED" });
  assert.equal((await ref.get()).get("connectionStatus"), "auth_pending");
  assert.equal(await pairEvolutionSession(channel, paired), "connected");
});

test("the authenticated route protects session ownership and reports connection loss and recovery", async (context) => {
  const name = `qa-${randomUUID()}`;
  const { channel, ref } = await seed(name);
  const duplicate = await seed(name);
  const { tenantId, id: channelId } = channel;
  const uid = `${tenantId}-owner`;
  const email = `${uid}@qa.invalid`;
  const password = "FictitiousLocalOnly2026!";
  const identity = { uid, email, clientId: tenantId, role: "client_owner", status: "active" };
  const fixtures = [
    ["tenants", tenantId, { ...identity, billingStatus: "active", accessStatus: "active" }],
    ["users", uid, identity],
    ["client_portal_users", uid, identity],
    ["tenant_users", `${tenantId}_${uid}`, { ...identity, userId: uid, isDefault: true }],
    ["tenant_entitlements", tenantId, { version: 1, mode: "custom", modules: { whatsapp: true } }],
  ] as const;
  context.after(async () => {
    await Promise.all(fixtures.map(([collection, id]) => adminDb.collection(collection).doc(id).delete()));
    await adminAuth.deleteUser(uid);
  });
  await adminAuth.createUser({ uid, email, password, emailVerified: true });
  await Promise.all(fixtures.map(([collection, id, data]) => adminDb.collection(collection).doc(id).set({ tenantId, ...data })));
  await ref.update({ accessToken: channel.accessToken });
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const { GET } = await import("../app/api/tenant/[tenantId]/channels/[channelId]/whatsapp-session/route.ts");
  const paths: string[] = [];
  let providerWebhook: Record<string, unknown> | undefined;
  let onGateway: () => Promise<void> = async () => {};
  const originalFetch = globalThis.fetch;
  context.mock.method(globalThis, "fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return originalFetch(input, init);
    assert.equal(url.origin, channel.gatewayEndpoint);
    paths.push(url.pathname);
    await onGateway();
    if (url.pathname.startsWith("/webhook/set/")) {
      assert.equal(init?.method, "POST");
      providerWebhook = JSON.parse(String(init?.body)).webhook;
      return Response.json(providerWebhook);
    }
    if (url.pathname.startsWith("/webhook/find/")) return Response.json(providerWebhook ?? {});
    return Response.json({ instance: { state: "open" } });
  });
  const checkSession = (action: "qr" | "status") => GET(new Request(`http://127.0.0.1:3199/api/tenant/${tenantId}/channels/${channelId}/whatsapp-session?action=${action}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  }), { params: Promise.resolve({ tenantId, channelId }) });
  const conflict = await checkSession("qr");
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "EVOLUTION_INSTANCE_ALREADY_BOUND");
  assert.deepEqual(paths, []);
  await duplicate.ref.update({ "metadata.sessionId": name + "-other" });
  const retried = await checkSession("qr");
  assert.equal(retried.status, 200, await retried.clone().text());
  assert.equal((await retried.json()).status, "connected");
  assert.deepEqual(paths, [`/instance/connectionState/${name}`, `/webhook/set/${name}`, `/webhook/find/${name}`, `/instance/connect/${name}`]);
  assert.equal((await ref.get()).get("connectionStatus"), "ready");

  const { admitEvolutionWebhook } = await import("../lib/server/messaging/evolution-webhook-binding.ts");
  assert.ok(providerWebhook);
  assert.equal(providerWebhook.enabled, true);
  assert.equal(new URL(String(providerWebhook.url)).pathname, "/api/webhooks/whatsapp");
  assert.equal(providerWebhook.byEvents, false);
  assert.equal(providerWebhook.base64, false);
  assert.ok(Array.isArray(providerWebhook.events) && providerWebhook.events.includes("MESSAGES_UPSERT") &&
    providerWebhook.events.includes("MESSAGES_UPDATE"));
  const callbackHeaders = new Headers(providerWebhook.headers as HeadersInit);
  assert.equal(callbackHeaders.get("x-altum-whatsapp-channel-id"), channelId);
  const authHeader = callbackHeaders.get("authorization");
  assert.ok(authHeader);
  assert.notEqual(authHeader, `Bearer ${channel.accessToken}`);
  assert.deepEqual(await admitEvolutionWebhook(channel, { instance: name }, authHeader), { ok: true });

  const lastSync = (await ref.get()).get("lastSyncAt");
  onGateway = async () => { throw new Error("simulated internal endpoint with a fictitious credential"); };
  const unreachable = await checkSession("status");
  assert.equal(unreachable.status, 503);
  const unavailable = await unreachable.json();
  assert.equal(unavailable.status, "unavailable");
  assert(!JSON.stringify(unavailable).includes("fictitious credential"));
  const status = await ref.get();
  assert.equal(status.get("connectionStatus"), "degraded");
  assert.equal(status.get("evolutionSessionProof"), undefined);
  assert(status.get("lastHealthCheckAt"));
  assert(status.get("lastSyncAt").isEqual(lastSync));

  const { GET: listChannels } = await import("../app/api/tenant/[tenantId]/channels/route.ts");
  const listed = await listChannels(new Request(`http://127.0.0.1:3199/api/tenant/${tenantId}/channels`, {
    headers: { Authorization: `Bearer ${idToken}` },
  }), { params: Promise.resolve({ tenantId }) });
  assert.equal(listed.status, 200);
  const listedChannel = (await listed.json()).items.find((item: { id: string }) => item.id === channelId);
  assert.equal(listedChannel.connectionStatus, "degraded");
  assert.equal(listedChannel.inboundReady, false);
  assert.equal(listedChannel.outboundReady, false);
  assert.equal(listedChannel.routingReady, false);

  onGateway = async () => {};
  assert.equal((await checkSession("status")).status, 200);
  const connected = await ref.get();
  assert.equal(connected.get("connectionStatus"), "ready");
  assert.ok(connected.get("evolutionSessionProof.verifiedAt"));
  assert.match(connected.get("evolutionSessionProof.fingerprint"), /^[a-f0-9]{64}$/);
  onGateway = async () => {
    await ref.update({ connectionStatus: "ready", lastError: "", lastHealthCheckAt: new Date(1) });
    throw new Error("late timeout after the channel was refreshed");
  };
  const stale = await checkSession("status");
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "WHATSAPP_SESSION_CHANGED");
  assert.equal((await ref.get()).get("lastHealthCheckAt").toMillis(), 1);
  assert.equal((await ref.get()).get("connectionStatus"), "ready");

  const { runTenantIntegrationHealthCheck } = await import("../lib/server/integrations/health.ts");
  onGateway = async () => {
    await ref.update({ connectionStatus: "ready", lastError: "", lastHealthCheckAt: new Date(2) });
    throw new Error("late timeout in the overall channel check");
  };
  const health = await runTenantIntegrationHealthCheck({ tenantId });
  assert.match(health.items.find(item => item.channelId === channelId)?.reason ?? "", /mudou durante a consulta/);
  assert.equal((await ref.get()).get("lastHealthCheckAt").toMillis(), 2);
  assert.equal((await ref.get()).get("connectionStatus"), "ready");
});

after(async () => {
  for (const [id, ref] of refs) {
    const bindings = await adminDb.collection("evolution_session_bindings").where("channelId", "==", id).get();
    await Promise.all([ref.delete(), ...bindings.docs.map((doc) => doc.ref.delete())]);
  }
  await adminDb.terminate();
});
