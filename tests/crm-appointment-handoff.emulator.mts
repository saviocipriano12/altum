import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("a booked meeting change reaches the Inbox with the original appointment and one handoff task", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const project = "demo-altum-qa-lab";
  Object.assign(process.env, { FIREBASE_PROJECT_ID: project, NEXT_PUBLIC_FIREBASE_PROJECT_ID: project, GCLOUD_PROJECT: project,
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: "",
    OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
  const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const { GET: getQueue } = await import("../app/api/tenant/[tenantId]/handoffs/route.ts");
  const { GET: getPassage } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/commercial-handoff/route.ts");
  const tenantId = "qa_meeting_handoff_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_owner";
  const email = uid + "@qa.invalid", password = randomUUID() + "Aa!";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    if (target.hostname === "127.0.0.1") return originalFetch(input, init);
    throw new Error("An appointment handoff test cannot contact " + target.hostname);
  };
  const tenant = adminDb.collection("tenants").doc(tenantId);

  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      tenant.set({ tenantId, status: "active", billingStatus: "active" }),
      adminDb.collection("users").doc(uid).set({ tenantId, uid, role: "client_owner", status: "active", name: "Operadora de teste" }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { ai: true, inbox: true, crm: true } }),
      adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, timezone: "America/Sao_Paulo", ai: {
        enabled: true, assistantRole: "sdr", voiceReplyEnabled: false, handoffNotifyEnabled: false, preferredProviders: ["altum_rules"],
        businessSummary: "Empresa fictícia de atendimento.", objective: "Organizar as reuniões da equipe.",
        operatingProfile: { autonomyMode: "hybrid", preferredProviders: ["altum_rules"] },
      } }),
    ]);
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    const get = new Request("http://127.0.0.1/handoff", { headers: { authorization: "Bearer " + idToken } });
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const startAt = day + "T18:00:00.000Z", endAt = day + "T19:00:00.000Z";

    async function handoff(kind: "reschedule" | "cancel", text: string, ambiguous = false) {
      const chatId = tenantId + "_" + kind + (ambiguous ? "_ambiguous" : "");
      const leadId = chatId + "_lead";
      const lead = adminDb.collection("leads").doc(leadId);
      const chat = adminDb.collection("chats").doc(chatId);
      const sameLeadElsewhere = adminDb.collection("appointments").doc(chatId + "_elsewhere");
      const appointment = adminDb.collection("appointments").doc(chatId + "_appointment");
      const source = adminDb.collection("messages").doc(chatId + "_request");
      const now = new Date();
      await Promise.all([
        lead.set({ tenantId, nome: "Cliente fictício", ownerId: uid, pipelineStage: "captado" }),
        chat.set({ tenantId, channel: "site_chat", leadId, contactName: "Cliente fictício", assignedTo: uid,
          status: "open", lastClientMessageAt: now, lastMessageTime: now }),
      ]);
      const record = { tenantId, leadId, status: "confirmed", title: "Demonstração da Cyprian",
        ownerUserId: uid, sourceLeadGeneration: (await lead.get()).createTime, startAt, endAt };
      await Promise.all([
        appointment.set({ ...record, sourceChatId: chatId }),
        sameLeadElsewhere.set({ ...record, sourceChatId: chatId + "_another_conversation" }),
        ...(ambiguous ? [adminDb.collection("appointments").doc(chatId + "_second_appointment").set({ ...record, sourceChatId: chatId })] : []),
      ]);
      await source.set({ tenantId, leadId, chatId, sender: "client", type: "text", channel: "site_chat", text, createdAt: now });
      const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId, messageId: source.id, dedupeKey: source.id, debounceMs: 0 });
      await processAiJobNow(jobId);
      await processAiJobNow(jobId);
      const response = await getPassage(get, { params: Promise.resolve({ tenantId, chatId }) });
      assert.equal(response.status, 200);
      const result = await response.json();
      const namedAction = kind === "reschedule" ? "remarcação" : "cancelamento";
      const replies = await adminDb.collection("messages").where("tenantId", "==", tenantId)
        .where("chatId", "==", chatId).where("sender", "==", "agent").get();
      assert.equal(replies.size, 1);
      assert.equal(replies.docs[0].get("text"), "Seu pedido de " + namedAction + " foi registrado para a equipe. Aguarde a confirmação por aqui.");
      assert.equal(replies.docs[0].get("deliveryStatus"), "sent");
      const tasks = await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("sourceChatId", "==", chatId).get();
      const changes = tasks.docs.filter(row => row.get("type") === "handoff");
      assert.equal(changes.length, 1);
      assert.equal(changes[0].get("title"), "Revisar pedido de " + namedAction);
      assert.equal(result.inboxHandoff.text, text);
      assert.equal(result.inboxHandoff.source.messageId, source.id);
      assert.equal(result.inboxHandoff.appointmentRequest.kind, kind);
      if (ambiguous) {
        assert.equal(result.inboxHandoff.appointmentRequest.appointment, null);
      } else {
        assert.equal(result.inboxHandoff.appointmentRequest.appointment.id, appointment.id);
        assert.equal(result.inboxHandoff.appointmentRequest.appointment.statusLabel, "Confirmado");
        assert.match(result.inboxHandoff.appointmentRequest.appointment.schedule, /15:00.*16:00/);
      }
      assert.equal((await appointment.get()).get("startAt"), startAt);
      assert.equal((await appointment.get()).get("status"), "confirmed");
      const queue = await getQueue(get, { params: Promise.resolve({ tenantId }) });
      assert.equal(queue.status, 200);
      const matching = (await queue.json()).items.find((item: { chatId: string }) => item.chatId === chatId);
      assert.equal(matching.reason, kind === "reschedule" ? "Cliente pediu para remarcar um compromisso." : "Cliente pediu para cancelar um compromisso.");
      return { chatId, source, appointment };
    }

    const first = await handoff("reschedule", "Quero remarcar a nossa reunião para amanhã às 12h.");
    const params = { params: Promise.resolve({ tenantId, chatId: first.chatId }) };
    const revisedStart = day + "T19:00:00.000Z", revisedEnd = day + "T20:00:00.000Z";
    await first.appointment.update({ startAt: revisedStart, endAt: revisedEnd });
    const current = await (await getPassage(get, params)).json();
    assert.match(current.inboxHandoff.appointmentRequest.appointment.schedule, /16:00.*17:00/);
    assert.equal(current.inboxHandoff.customerUpdate, null);
    const reply = adminDb.collection("messages").doc(first.chatId + "_returned");
    const leadId = first.chatId + "_lead";
    const requestedAt = (await first.source.get()).get("createdAt").toMillis();
    const returnedAt = new Date(requestedAt + 49 * 3_600_000);
    const afterReturn = new Date(returnedAt.getTime() + 3_600_000);
    const followUp = { tenantId, chatId: first.chatId, leadId, sender: "client", type: "text", channel: "site_chat" };
    await Promise.all([
      reply.create({ ...followUp, text: "Pode manter a reunião no novo horário.", createdAt: returnedAt }),
      reply.parent.doc(first.chatId + "_other_lead").create({ ...followUp, leadId: "other-opportunity", text: "Outro negócio", createdAt: afterReturn }),
      reply.parent.doc(first.chatId + "_other_chat").create({ ...followUp, chatId: "another-conversation", text: "Outra conversa", createdAt: afterReturn }),
      reply.parent.doc(first.chatId + "_history").create({ ...followUp, recoveredForHistory: true, text: "Importada do histórico", createdAt: afterReturn }),
      reply.parent.doc(first.chatId + "_private").create({ ...followUp, internal: true, text: "Interna", createdAt: afterReturn }),
    ]);
    const afterReply = (await (await getPassage(get, params)).json()).inboxHandoff;
    assert.equal(afterReply.customerUpdate.text, "Pode manter a reunião no novo horário.");
    assert.equal(afterReply.customerUpdate.source.messageId, reply.id);
    assert.equal(afterReply.source.messageId, first.source.id);
    assert.equal(afterReply.appointmentRequest.appointment.id, first.appointment.id);
    await reply.update({ text: "Pode manter a reunião e incluir a Ana." });
    const edited = (await (await getPassage(get, params)).json()).inboxHandoff.customerUpdate;
    assert.equal(edited.text, "Pode manter a reunião e incluir a Ana.");
    assert.notEqual(edited.source.revision, afterReply.customerUpdate.source.revision);
    await reply.update({ deletedAt: new Date() });
    assert.equal((await (await getPassage(get, params)).json()).inboxHandoff.customerUpdate, null);
    await first.source.update({ text: "Essa mensagem foi corrigida." });
    assert.equal((await (await getPassage(get, params)).json()).inboxHandoff.appointmentRequest, null);
    await handoff("cancel", "Pode cancelar a nossa reunião?", true);
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
