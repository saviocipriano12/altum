import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET } = await import("../app/api/tenant/[tenantId]/notifications/route.ts");

test("conversation alerts open an exact authorized chat or the queue for several waiting customers", async () => {
  const suffix = randomUUID();
  const tenantId = "qa_notification_" + suffix;
  const userId = "qa_agent_" + suffix;
  const mailbox = userId + "@qa.invalid";
  const password = randomUUID() + "Aa!";
  const firstId = tenantId + "_first";
  const secondId = tenantId + "_second";
  const staleId = tenantId + "_personal";
  const movedChannel = tenantId + "_moved_channel";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const member = adminDb.collection("tenant_users").doc(tenantId + "_" + userId);
  const user = adminDb.collection("users").doc(userId);
  const channel = adminDb.collection("tenant_channels").doc(movedChannel);
  const chats = adminDb.collection("chats");
  const waiting = { tenantId, channel: "site_chat", status: "open", assignedTo: userId, lastClientMessageAt: new Date() };

  try {
    await adminAuth.createUser({ uid: userId, email: mailbox, password, emailVerified: true });
    const batch = adminDb.batch();
    batch.set(tenant, { name: "Equipe fictícia", status: "active", billingStatus: "active" });
    batch.set(member, { tenantId, userId, role: "client_agent", status: "active" });
    batch.set(user, { tenantId, role: "client_agent", status: "active" });
    batch.set(channel, { tenantId, type: "whatsapp", channelScope: "personal", ownerUserId: "teammate", status: "active" });
    batch.set(chats.doc(firstId), waiting);
    batch.set(chats.doc(staleId), { ...waiting, channel: "whatsapp", channelId: movedChannel, channelOwnerUserId: userId });
    await batch.commit();
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: mailbox, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json()).idToken;
    const read = async () => {
      const response = await GET(new Request("http://localhost/notifications", { headers: { Authorization: "Bearer " + token } }),
        { params: Promise.resolve({ tenantId }) });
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
    assert.equal(new URL(aggregate[0].href, "http://localhost").searchParams.get("chatId"), null);
    await chats.doc(secondId).update({ status: "resolved" });
    await chats.doc(firstId).update({ status: "resolved" });
    assert.deepEqual(await read(), []);
  } finally {
    await Promise.all([tenant.delete(), member.delete(), user.delete(), channel.delete(),
      ...[firstId, secondId, staleId].map(id => chats.doc(id).delete())]);
    await adminAuth.deleteUser(userId).catch((error: { code?: string }) => {
      if (error.code !== "auth/user-not-found") throw error;
    });
    await adminDb.terminate();
  }
});
