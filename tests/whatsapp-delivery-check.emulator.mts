import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import type { WorkStore } from "next/dist/server/app-render/work-async-storage.external.js";
import type { RequestStore } from "next/dist/server/app-render/work-unit-async-storage.external.js";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  COMMERCIAL_OS_SHADOW_ENABLED: "0" });
Object.assign(globalThis, { AsyncLocalStorage });

const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET, POST } = await import("../app/api/tenant/[tenantId]/channels/[channelId]/delivery-check/route.ts");
const { GET: readiness } = await import("../app/api/tenant/[tenantId]/readiness/route.ts");
const { POST: webhook } = await import("../app/api/webhooks/whatsapp/route.ts");
const { queueTenantChatText, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");

test("a signed incoming code and a delivered human reply verify the same WhatsApp connection", async t => {
  const tenantId = "qa_roundtrip_" + randomUUID().replaceAll("-", ""), uid = tenantId + "_owner";
  const channelId = tenantId + "_whatsapp", phoneNumberId = String(Date.now()), sender = "12025550181";
  const email = uid + "@qa.invalid", password = randomUUID() + "Aa!1", appSecret = "test-only-" + randomUUID();
  const providerMessageId = "wamid.qa-roundtrip-" + randomUUID();
  const channel = adminDb.collection("tenant_channels").doc(channelId);
  const originalFetch = globalThis.fetch;
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === "http://127.0.0.1:9099") return originalFetch(input, init);
    assert.equal(url.hostname, "graph.facebook.com");
    if (url.pathname.endsWith("/" + phoneNumberId + "/messages")) {
      assert.equal(JSON.parse(String(init?.body)).to, sender);
      sends++;
      return Response.json({ messages: [{ id: providerMessageId }] });
    }
    return Response.json({});
  });
  t.after(async () => {
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid);
  });
  await adminAuth.createUser({ uid, email, password, emailVerified: true, displayName: "Operadora de teste" });
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" }),
    adminDb.collection("users").doc(uid).set({ tenantId, role: "client_owner", status: "active" }),
    adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: false } }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { whatsapp: true, inbox: true, crm: true } }),
    channel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", channelScope: "shared", status: "active",
      connectionStatus: "ready", phoneNumberId, accessToken: "fake-provider-token", verifyToken: "fake-verify", appSecret }),
  ]);
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const headers = { authorization: "Bearer " + idToken, "content-type": "application/json" };
  const scope = { params: Promise.resolve({ tenantId, channelId }) };
  const checkUrl = "http://localhost/channels/delivery-check";
  async function progress(action?: "start" | "check") {
    const result = action
      ? await POST(new Request(checkUrl, { headers, method: "POST", body: JSON.stringify({ action }) }), scope)
      : await GET(new Request(checkUrl, { headers }), scope);
    assert.equal(result.status, 200, await result.clone().text());
    return result.json();
  }
  async function accept(value: Record<string, unknown>) {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "qa-meta-account",
      changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId }, ...value } }] }] });
    const signature = createHmac("sha256", appSecret).update(body).digest("hex");
    const request = new Request("http://localhost/api/webhooks/whatsapp", {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + signature }, body,
    });
    const response = await workAsyncStorage.run({ afterContext: { after() {} } } as WorkStore, () =>
      workUnitAsyncStorage.run({ type: "request", phase: "action" } as RequestStore, () => webhook(request)));
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  assert.equal((await GET(new Request(checkUrl), scope)).status, 401);
  assert.equal((await progress()).stage, "not_started");
  const [test, replay] = await Promise.all([progress("start"), progress("start")]);
  assert.match(test.code, /^CYPR-[A-F0-9]{10}$/);
  assert.equal(replay.code, test.code);
  assert.equal((await progress("check")).stage, "waiting_inbound");
  const incoming = await accept({ contacts: [{ wa_id: sender, profile: { name: "Contato fictício" } }],
    messages: [{ id: "wamid.qa-roundtrip-in-" + randomUUID(), from: sender,
      timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: test.code } }] });
  assert.equal(incoming.status, "ok", JSON.stringify(incoming));
  const chatId = incoming.chatId;
  const received = await progress("check");
  assert.equal(received.stage, "waiting_reply");
  assert.equal(received.chatId, chatId);
  assert.equal(sends, 0, "Checking a connection must not send messages");

  const outbound = await queueTenantChatText({
    tenantId, chatId, actor: { id: uid, name: "Operadora de teste" }, text: received.responseText, clientRequestId: "qa-roundtrip-" + randomUUID(),
  });
  assert.equal((await processChatOutboundJobs({ jobId: outbound.jobId, limit: 1 })).results[0]?.status, "sent");
  assert.equal(sends, 1);
  assert.equal((await progress("check")).stage, "waiting_delivery");
  await accept({ statuses: [{ id: providerMessageId, status: "delivered", recipient_id: sender, timestamp: String(Math.floor(Date.now() / 1000)) }] });
  const verified = await progress("check");
  assert.equal(verified.stage, "verified");
  assert.ok(verified.verifiedAt);
  assert.equal((await progress("check")).verifiedAt, verified.verifiedAt);
  const tenantScope = { params: Promise.resolve({ tenantId }) };
  const overview = await readiness(new Request("http://localhost/readiness", { headers }), tenantScope);
  assert.equal(overview.status, 200);
  assert.deepEqual((await overview.json()).whatsappDeliveryTest, { channelId, verifiedAt: verified.verifiedAt });

  await channel.update({ accessToken: "fake-reconnected-token" });
  const changed = await progress();
  assert.equal(changed.stage, "not_started");
  assert.equal(changed.verifiedAt, null);
  const repeat = await readiness(new Request("http://localhost/readiness", { headers }), tenantScope);
  assert.equal(repeat.status, 200);
  assert.deepEqual((await repeat.json()).whatsappDeliveryTest, { channelId, verifiedAt: null });
  assert.equal(sends, 1);
});
