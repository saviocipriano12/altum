import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("a seller reviews a dated callback from the inbox and explicitly accepts a later time change", async () => {
  const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
  assert.match(authEmulator || "", /^127\.0\.0\.1:\d+$/);
  Object.assign(process.env, {
    FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  });
  const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
  const { GET, POST } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/callback-review/route");
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue");
  const { getConversationTurnDocId } = await import("../lib/server/ai/turn-coordinator");
  const { getChatStateDocId } = await import("../lib/server/chat-state-identity");
  const tenantId = "qa_callback_" + randomUUID().replaceAll("-", "");
  const chatId = tenantId + "_chat", leadId = tenantId + "_lead", uid = tenantId + "_owner";
  const email = uid + "@qa.invalid", password = randomUUID() + "Aa!1";
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const opportunity = adminDb.collection("leads").doc(leadId);
  const chat = adminDb.collection("chats").doc(chatId);
  const messages = adminDb.collection("messages");
  const state = adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chatId));
  const turn = adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, chatId));
  const currentTasks = () => adminDb.collection("lead_tasks").where("tenantId", "==", tenantId)
    .where("leadId", "==", leadId).where("reasonCode", "==", "customer_requested_callback").get();
  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true, displayName: "Vendedora QA" });
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" }),
      adminDb.collection("users").doc(uid).set({ tenantId, uid, role: "client_owner", status: "active" }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, ai: true } }),
      settings.set({ tenantId, timezone: "America/Porto_Velho", ai: {
        enabled: true, assistantRole: "sales", provider: "altum_rules", preferredProviders: ["altum_rules"],
        businessSummary: "Empresa fictícia de atendimento comercial", objective: "Orientar o cliente na contratação.",
        handoffNotifyEnabled: false, voiceReplyEnabled: false, autonomyMode: "hybrid",
        operatingProfile: { autonomyMode: "hybrid", preferredProviders: ["altum_rules"] },
      } }),
      opportunity.set({ tenantId, nome: "Contato fictício", status: "novo", assignedTo: uid }),
      chat.set({ tenantId, leadId, channel: "site_chat", status: "open", lastClientMessageAt: new Date(), assignedTo: uid }),
      state.set({ tenantId, chatId, aiEnabled: true }),
    ]);
    const login = await fetch(`http://${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    const headers = { authorization: "Bearer " + idToken, "content-type": "application/json" };
    const url = "http://localhost/inbox/callback-review", scope = { params: Promise.resolve({ tenantId, chatId }) };
    assert.equal((await GET(new Request(url), scope)).status, 401);
    async function read() {
      const response = await GET(new Request(url, { headers }), scope);
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).review;
    }
    const submit = (id: string, choice: "confirm" | "dismiss", expectedTaskRevision: string | null) => POST(new Request(url, {
      method: "POST", headers, body: JSON.stringify({ id, choice, expectedTaskRevision }),
    }), scope);
    async function buyer(id: string, text: string) {
      const messageId = chatId + "_" + id;
      await messages.doc(messageId).set({ tenantId, chatId, leadId, sender: "client", text, channel: "site_chat", type: "text", createdAt: new Date() });
      const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId, messageId, dedupeKey: messageId, debounceMs: 0 });
      assert.equal((await processAiJobNow(jobId))?.ok, true);
      return messageId;
    }
    assert.equal(await read(), null);
    const firstId = await buyer("first", "Estou em uma reunião. Pode me chamar amanhã às 15h30?");
    const first = await read();
    assert.equal(first.source.messageId, firstId);
    assert.match(first.source.generation, /^\d{12}:\d{9}$/);
    assert.match(first.dueAt, /T19:30:00\.000Z$/);
    assert.equal((await currentTasks()).size, 0);
    const concurrent = await Promise.all([submit(first.id, "confirm", null), submit(first.id, "confirm", null)]);
    assert.ok(concurrent.every(response => response.status === 200));
    const task = (await currentTasks()).docs[0];
    assert.equal((await concurrent[0].json()).taskId, task.id);
    assert.equal((await concurrent[1].json()).taskId, task.id);
    assert.equal(task.get("dueAt").toDate().toISOString(), first.dueAt);
    assert.equal(await read(), null);

    await settings.update({ "ai.autonomyMode": "autonomous", "ai.operatingProfile.autonomyMode": "autonomous" });
    const secondId = await buyer("second", "Me liga amanhã às 16h30. Hoje não consigo falar.");
    const second = await read();
    assert.equal(second.source.messageId, secondId);
    assert.match(second.dueAt, /T20:30:00\.000Z$/);
    assert.equal(second.existingTask.dueAt, first.dueAt);
    const thankYouId = chatId + "_obrigado";
    await messages.doc(thankYouId).set({ tenantId, chatId, leadId, sender: "client", text: "Obrigado.", type: "text", createdAt: new Date() });
    await turn.update({ latestMessageId: thankYouId });
    assert.equal((await read()).id, second.id, "An acknowledgement keeps the callback available");
    await task.ref.update({ title: "Retorno do vendedor" });
    assert.equal((await submit(second.id, "confirm", second.existingTask.revision)).status, 409);
    const updated = await read();
    assert.equal((await submit(updated.id, "confirm", updated.existingTask.revision)).status, 200);
    const after = await currentTasks();
    assert.equal(after.size, 1);
    assert.equal(after.docs[0].id, task.id);
    assert.equal(after.docs[0].get("title"), "Retorno do vendedor");
    assert.equal(after.docs[0].get("dueAt").toDate().toISOString(), second.dueAt);
    assert.equal(after.docs[0].get("callbackMessageId"), secondId);
    assert.equal((await adminDb.collection("appointments").where("tenantId", "==", tenantId).get()).size, 0);

    await buyer("third", "Pode me ligar amanhã às 17h30?");
    const third = await read();
    assert.equal((await submit(third.id, "dismiss", third.existingTask.revision)).status, 200);
    assert.equal(await read(), null);
    assert.equal((await task.ref.get()).get("dueAt").toDate().toISOString(), second.dueAt);
    await buyer("fourth", "Pode me ligar amanhã às 18h30?");
    const fourth = await read();
    const cancelled = chatId + "_cancelled";
    await messages.doc(cancelled).set({ tenantId, chatId, leadId, sender: "client", text: "Não precisa me ligar.", type: "text", createdAt: new Date() });
    await turn.update({ latestMessageId: cancelled });
    assert.equal(await read(), null);
    assert.equal((await submit(fourth.id, "confirm", fourth.existingTask.revision)).status, 409);
    const finalAcknowledgement = chatId + "_obrigado_apos_cancelamento";
    await messages.doc(finalAcknowledgement).set({ tenantId, chatId, leadId, sender: "client", text: "Obrigado.", type: "text", createdAt: new Date() });
    await turn.update({ latestMessageId: finalAcknowledgement });
    assert.equal(await read(), null, "A newer acknowledgement cannot revive a cancelled request");

    await buyer("fifth", "Pode me ligar amanhã às 19h30?");
    const fifth = await read();
    const mixed = chatId + "_mixed_callback";
    await messages.doc(mixed).set({ tenantId, chatId, leadId, sender: "client", type: "text", createdAt: new Date(),
      text: "Pode me ligar amanhã às 20h30? Quanto custa a implantação?" });
    await turn.update({ latestMessageId: mixed });
    assert.equal(await read(), null, "A timing change with another question invalidates the former review");
    assert.equal((await submit(fifth.id, "confirm", fifth.existingTask.revision)).status, 409);
    assert.equal((await task.ref.get()).get("dueAt").toDate().toISOString(), second.dueAt);
  } finally {
    await adminAuth.deleteUser(uid);
    await adminDb.terminate();
  }
});
