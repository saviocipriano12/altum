import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8181" ? "127.0.0.1:8181" : "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET } = await import("../app/api/tenant/[tenantId]/notifications/route.ts");
const { GET: listChats } = await import("../app/api/tenant/[tenantId]/chats/route.ts");
const { GET: metricsSummary } = await import("../app/api/tenant/[tenantId]/metrics-summary/route.ts");
const { GET: readinessSnapshot } = await import("../app/api/tenant/[tenantId]/readiness/route.ts");

test("conversation alerts open an exact authorized chat or the queue for several waiting customers", async () => {
  const suffix = randomUUID();
  const tenantId = "qa_notification_" + suffix;
  const userId = "qa_agent_" + suffix;
  const mailbox = userId + "@qa.invalid";
  const password = randomUUID() + "Aa!";
  const firstId = tenantId + "_first";
  const secondId = tenantId + "_second";
  const staleId = tenantId + "_personal";
  const repliedId = tenantId + "_replied";
  const groupId = tenantId + "_group";
  const movedChannel = tenantId + "_moved_channel";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const member = adminDb.collection("tenant_users").doc(tenantId + "_" + userId);
  const user = adminDb.collection("users").doc(userId);
  const channel = adminDb.collection("tenant_channels").doc(movedChannel);
  const adChannel = adminDb.collection("tenant_channels").doc(tenantId + "_ads");
  const chats = adminDb.collection("chats");
  const now = new Date();
  const waiting = { tenantId, channel: "site_chat", status: "open", assignedTo: userId, lastClientMessageAt: now, lastMessageTime: now };
  const expired = new Date(now.getTime() - 1000);

  try {
    await adminAuth.createUser({ uid: userId, email: mailbox, password, emailVerified: true });
    const batch = adminDb.batch();
    batch.set(tenant, { name: "Equipe fictícia", status: "active", billingStatus: "active" });
    batch.set(member, { tenantId, userId, role: "client_agent", status: "active" });
    batch.set(user, { tenantId, role: "client_agent", status: "active" });
    batch.set(channel, { tenantId, type: "whatsapp", channelScope: "personal", ownerUserId: "teammate", status: "active",
      connectionStatus: "webhook_pending", outboundReady: true });
    batch.set(adChannel, { tenantId, type: "meta_ads", status: "active", connectionStatus: "ready" });
    batch.set(chats.doc(firstId), waiting);
    batch.set(chats.doc(staleId), { ...waiting, channel: "whatsapp", channelId: movedChannel, channelOwnerUserId: userId });
    batch.set(chats.doc(repliedId), { ...waiting, status: "pending", slaDueAt: expired, lastAgentMessageAt: now });
    batch.set(chats.doc(groupId), { ...waiting, isGroup: true, slaDueAt: expired });
    await batch.commit();
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: mailbox, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json()).idToken;
    const request = (path: string) => new Request("http://localhost/" + path, { headers: { Authorization: "Bearer " + token } });
    const context = () => ({ params: Promise.resolve({ tenantId }) });
    const read = async () => {
      const response = await GET(request("notifications"), context());
      assert.equal(response.status, 200);
      const { items } = await response.json() as { items: { category: string; href: string; title: string }[] };
      return items.filter(item => item.category === "conversation");
    };
    const single = await read();
    assert.equal(single.length, 1);
    assert.equal(single[0].title, "Conversa aguardando resposta");
    const destination = new URL(single[0].href, "http://localhost");
    assert.equal(destination.searchParams.get("tenantId"), tenantId);
    assert.equal(destination.searchParams.get("chatId"), firstId);

    await chats.doc(secondId).set(waiting);
    const aggregate = await read();
    assert.equal(aggregate[0].title, "2 conversas aguardando resposta");
    const aggregateQuery = new URL(aggregate[0].href, "http://localhost").searchParams;
    assert.equal(aggregateQuery.get("chatId"), null);
    assert.equal(aggregateQuery.get("queue"), "awaiting_reply");
    assert.equal(aggregateQuery.get("useSavedFilters"), "0");

    await chats.doc(firstId).update({ slaDueAt: expired });
    const overdue = await read();
    assert.equal(overdue[0].title, "Conversa esperando além do prazo");
    assert.equal(new URL(overdue[0].href, "http://localhost").searchParams.get("chatId"), firstId);
    for (const [queue, expected] of [["sla_breached", [firstId]], ["awaiting_reply", [firstId, secondId]]] as const) {
      const response = await listChats(request("chats?queue=" + queue), context());
      assert.equal(response.status, 200);
      const { items } = await response.json() as { items: { id: string }[] };
      assert.deepEqual(items.map(item => item.id).sort(), [...expected].sort());
    }
    const metrics = await metricsSummary(request("metrics-summary"), context());
    assert.equal(metrics.status, 200);
    const { operations } = await metrics.json();
    assert.equal(operations.awaitingReply, 2);
    assert.equal(operations.overdueChats, 1);

    assert.equal((await readinessSnapshot(request("readiness"), context())).status, 403);
    await member.update({ capabilities: ["manage_settings"] });
    const readiness = await readinessSnapshot(request("readiness"), context());
    assert.equal(readiness.status, 200);
    const { summary, blockers } = await readiness.json();
    assert.equal(summary.operationalChannels, 0);
    assert.ok(blockers.some((item: { id: string }) => item.id === "channel_connected"));

    await channel.update({
      provider: "meta_whatsapp", connectionStatus: "ready", phoneNumberId: "123456",
      accessToken: "fictitious-notification-token", verifyToken: "fictitious-notification-verify", appSecret: "fictitious-notification-secret",
    });
    const available = await readinessSnapshot(request("readiness"), context());
    assert.equal(available.status, 200);
    const ready = await available.json();
    assert.equal(ready.summary.operationalChannels, 1);
    assert.ok(ready.blockers.every((item: { id: string }) => item.id !== "channel_connected"));
    await member.set({ tenantId, userId, role: "client_agent", status: "active" });
    await chats.doc(secondId).update({ status: "resolved" });
    await chats.doc(firstId).update({ status: "resolved" });
    assert.deepEqual(await read(), []);
  } finally {
    await Promise.all([tenant.delete(), member.delete(), user.delete(), channel.delete(), adChannel.delete(),
      ...[firstId, secondId, staleId, repliedId, groupId].map(id => chats.doc(id).delete())]);
    await adminAuth.deleteUser(userId).catch((error: { code?: string }) => {
      if (error.code !== "auth/user-not-found") throw error;
    });
    await adminDb.terminate();
  }
});
