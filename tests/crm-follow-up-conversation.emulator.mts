import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST, GET: GET_TASKS } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/tasks/route");
const { GET } = await import("../app/api/tenant/[tenantId]/follow-ups/route");

test("a manual return preserves the exact source, warns about an unanswered reply and respects current conversation access", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = "qa_follow_up_" + suffix, userId = "qa_seller_" + suffix, leadId = tenantId + "_lead";
  const originId = tenantId + "_origin", otherChatId = tenantId + "_other", wrongLeadChat = tenantId + "_moved";
  const channelId = tenantId + "_channel";
  const leadRef = adminDb.collection("leads").doc(leadId);
  const origin = adminDb.collection("chats").doc(originId);
  const channel = adminDb.collection("tenant_channels").doc(channelId);
  const seeded: FirebaseFirestore.DocumentReference[] = [];
  let token = "";
  function request(path: string, body?: Record<string, unknown>) {
    return new Request("http://127.0.0.1/" + path, {
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
  }
  async function seed(collection: string, id: string, data: FirebaseFirestore.DocumentData) {
    const ref = adminDb.collection(collection).doc(id);
    seeded.push(ref);
    await ref.set(data);
  }
  const params = { params: Promise.resolve({ tenantId, leadId }) };
  const values = { title: "Retornar proposta", type: "follow_up", priority: "medium", dueAt: new Date(Date.now() + 3_600_000).toISOString() };

  try {
    const email = userId + "@demo.invalid", password = randomUUID() + "Aa!";
    await adminAuth.createUser({ uid: userId, email, password, emailVerified: true });
    await Promise.all([
      seed("users", userId, { tenantId, role: "client_agent", status: "active", name: "Vendedor de teste" }),
      seed("tenant_users", tenantId + "_" + userId, { tenantId, userId, role: "client_agent", status: "active", capabilities: ["edit_leads"] }),
      seed("tenant_entitlements", tenantId, { tenantId, mode: "custom", modules: { crm: true, inbox: true, automation: false } }),
      seed("leads", leadId, { tenantId, ownerId: userId, nome: "Cliente fictício" }),
      seed("tenant_channels", channelId, { tenantId, channelScope: "shared" }),
      seed("chats", originId, { tenantId, leadId, channelId, assignedTo: userId, lastClientMessageAt: new Date(Date.now() - 60_000) }),
      seed("chats", otherChatId, { tenantId, leadId, channelId, assignedTo: userId }),
      seed("chats", wrongLeadChat, { tenantId, leadId: "another-lead", channelId, assignedTo: userId }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(session.status, 200);
    token = (await session.json()).idToken;

    const automation = await GET(request("follow-ups"), { params: Promise.resolve({ tenantId }) });
    assert.equal(automation.status, 403);
    const wrong = await POST(request("tasks", { ...values, sourceChatId: wrongLeadChat, requestId: "wrong-chat" }), params);
    assert.equal(wrong.status, 409);
    const linked = { ...values, sourceChatId: originId, requestId: "named-return" };
    const created = await POST(request("tasks", linked), params);
    assert.equal(created.status, 200);
    const { taskId } = await created.json();
    const taskRef = adminDb.collection("lead_tasks").doc(taskId);
    seeded.push(taskRef, leadRef.collection("events").doc("task_created_" + taskId));
    const task = await taskRef.get();
    assert.equal(task.get("sourceChatId"), originId);

    const replay = await POST(request("tasks", linked), params);
    assert.equal((await replay.json()).taskId, taskId);
    const otherOrigin = await POST(request("tasks", { ...linked, sourceChatId: otherChatId }), params);
    assert.equal(otherOrigin.status, 409);
    const read = async (filter: Record<string, string> = {}) => {
      const result = await GET(request("follow-ups?" + new URLSearchParams({ view: "agenda", taskId, ...filter })), { params: Promise.resolve({ tenantId }) });
      assert.equal(result.status, 200);
      return (await result.json()).items;
    };
    const createdAt = task.get("createdAt").toMillis();
    const reply = new Date(createdAt + 100);
    await adminDb.collection("chats").doc(otherChatId).update({ lastClientMessageAt: reply });
    assert.deepEqual((await read())[0].conversationContext, { chatId: originId, latestReplyAt: null });
    await origin.update({ lastClientMessageAt: reply });
    assert.deepEqual((await read())[0].conversationContext, { chatId: originId, latestReplyAt: reply.toISOString() });
    assert.deepEqual(await read({ leadId: "a-different-customer" }), []);
    await origin.update({ lastAgentMessageAt: new Date(createdAt + 120) });
    assert.equal((await read())[0].conversationContext.latestReplyAt, null);

    await channel.update({ channelScope: "personal", ownerUserId: "another-seller" });
    const revoked = (await read())[0];
    assert.equal(revoked.hasConversationOrigin, true);
    assert.equal(revoked.conversationContext, null);
    assert.ok(!JSON.stringify(revoked).includes(originId));
    const collectionResult = await GET_TASKS(request("tasks"), params);
    assert.ok(!(await collectionResult.text()).includes(originId));
    const unauthorized = await POST(request("tasks", { ...linked, requestId: "new-after-transfer" }), params);
    assert.equal(unauthorized.status, 403);
    assert.equal((await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).get()).size, 1);
  } finally {
    await Promise.allSettled([...seeded.reverse().map(ref => ref.delete()), adminAuth.deleteUser(userId)]);
    await adminDb.terminate();
  }
});
