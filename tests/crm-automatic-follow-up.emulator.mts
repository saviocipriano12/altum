import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("a configured assistant resumes a quiet opportunity once and rechecks authorization before delivery", async t => {
  const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
  assert.match(authEmulator || "", /^127\.0\.0\.1:\d+$/);
  const authOrigin = `http://${authEmulator}`;
  Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
  const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
  const { GET, POST } = await import("../app/api/tenant/[tenantId]/automatic-follow-up/route");
  const { deliverAiConversationText } = await import("../lib/server/ai/text-delivery");
  const { inboundSourceProof } = await import("../lib/server/ai/inbound-enrichment-source");
  const { getConversationTurnDocId } = await import("../lib/server/ai/turn-coordinator");
  const { getChatStateDocId } = await import("../lib/server/chat-state-identity");
  const { runAutomaticFollowUpCandidatePass } = await import("../lib/server/crm/automatic-follow-up-worker");
  const { runScheduledCommercialFollowUpPass } = await import("../lib/server/crm/scheduled-follow-up");
  const { observeConversationCommercialState } = await import("../lib/server/crm/conversation-intelligence");
  const tenantId = "qa_auto_return_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_owner", channelId = tenantId + "_wa";
  const email = uid + "@qa.invalid", password = randomUUID() + "Aa!1";
  const phone = "5511000000181", templateId = "qa-auto-return-template";
  const siteText = "Ainda posso ajudar com a proposta?";
  const originalFetch = globalThis.fetch;
  const requests: Array<Record<string, unknown>> = [];
  let onNextTemplateLookup: (() => Promise<void>) | undefined;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === authOrigin) return originalFetch(input, init);
    assert.equal(url.origin, "https://graph.facebook.com");
    if (url.pathname.endsWith("/qa-auto-return-waba/message_templates")) {
      const onLookup = onNextTemplateLookup;
      onNextTemplateLookup = undefined;
      await onLookup?.();
      return Response.json({ data: [{ id: templateId, name: "retomar_proposta", language: "pt_BR", status: "APPROVED",
        category: "UTILITY", components: [{ type: "BODY", text: "Podemos retomar a proposta que você pediu?" }] }] });
    }
    assert.ok(url.pathname.endsWith("/qa-auto-return-phone/messages"));
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.to, phone);
    requests.push(payload);
    return Response.json({ messages: [{ id: "wamid.qa-auto-return-" + requests.length }] });
  };
  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true, displayName: "Responsável de demonstração" });
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" }),
      adminDb.collection("users").doc(uid).set({ tenantId, uid, role: "client_owner", status: "active" }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, ai: true, whatsapp: true } }),
      adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true } }),
      adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: [
        {id: "captado", label: "Entrada"}, {id: "proposta", label: "Proposta"}, {id: "concluido", label: "Concluído", isTerminal: true},
      ] }),
      adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "meta_whatsapp",
        status: "active", connectionStatus: "ready", channelScope: "shared", phoneNumberId: "qa-auto-return-phone",
        wabaId: "qa-auto-return-waba", accessToken: "synthetic-only" }),
    ]);
    const login = await fetch(`${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local`, {
      method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    const headers = { authorization: "Bearer " + idToken, "content-type": "application/json" };
    const scope = { params: Promise.resolve({ tenantId }) };
    const policyUrl = "http://localhost/automatic-follow-up";
    assert.equal((await GET(new Request(policyUrl), scope)).status, 401);
    let revision: string | null = null;
    async function save(enabled: boolean, hours = 24) {
      const response = await POST(new Request(policyUrl, { method: "POST", headers,
        body: JSON.stringify({ expectedRevision: revision, enabled, hours, stageId: "proposta", siteText, channelId, templateId }) }), scope);
      assert.equal(response.status, 200, await response.clone().text());
      revision = (await response.json()).policy.revision;
    }
    assert.equal((await (await GET(new Request(policyUrl, { headers }), scope)).json()).policy.enabled, false);
    assert.equal((await (await GET(new Request(policyUrl + "?channelId=" + channelId, { headers }), scope)).json()).templates[0].id, templateId);

    const jobs = adminDb.collection("jobs");
    const candidates = () => jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_automatic_follow_up_candidate").get();
    async function deliver(name: string, whatsapp = false, inboundText = "Eu gostaria da proposta.", audioTranscript?: string | null) {
      const chat = adminDb.collection("chats").doc(tenantId + "_" + name);
      const lead = adminDb.collection("leads").doc(chat.id + "_lead");
      const inbound = adminDb.collection("messages").doc(chat.id + "_inbound");
      const turn = adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, chat.id));
      const state = adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chat.id));
      const channel = whatsapp ? "whatsapp" : "site_chat", lastClientMessageAt = new Date(Date.now() - 5_000);
      await Promise.all([
        lead.set({ tenantId, nome: "Contato de teste", pipelineStage: "proposta", ...(whatsapp ? { telefone: phone,
          whatsappCampaignConsent: { allowed: true, phone } } : {}) }),
        chat.set({ tenantId, leadId: lead.id, channel, status: "open", lastClientMessageAt,
          ...(whatsapp ? { channelId, contactPhone: phone, channelPhoneNumberId: "qa-auto-return-phone" } : {}) }),
        inbound.set({ tenantId, chatId: chat.id, leadId: lead.id, sender: "client", channel,
          type: audioTranscript !== undefined ? "audio" : "text", text: inboundText, createdAt: lastClientMessageAt }),
        turn.set({ tenantId, chatId: chat.id, latestMessageId: inbound.id }),
        state.set({ tenantId, chatId: chat.id, aiEnabled: true }),
      ]);
      if (audioTranscript) {
        const source = await inbound.get();
        await inbound.update({
          aiNormalizedText: audioTranscript,
          aiMultimodalSummary: "Audio transcrito: " + audioTranscript,
          aiMediaWriteToken: source.id + "_fixture",
          aiMediaSourceProof: inboundSourceProof(source.data()!, source.createTime!),
        });
      }
      const output = await deliverAiConversationText({ tenantId, chatId: chat.id, sourceMessageId: inbound.id,
        slot: "primary", text: "Segue a proposta conversada.", agentName: "Assistente QA" });
      assert.ok(output.messageId);
      return { chat, lead, turn, state, inbound };
    }
    await deliver("sem_configuracao");
    assert.equal((await candidates()).size, 0);
    await save(true);
    await deliver("pedido_de_tempo", false, "Entendi, mas vou pensar. Eu te aviso.");
    await deliver("vai_consultar_socia", true, "Vou falar com a minha sócia e te aviso.");
    await deliver("pediu_prazo_para_decidir", false, "Me dá até sexta pra avaliar?");
    await deliver("pedido_de_tempo_por_audio", false, "[Áudio recebido]", "Vou pensar.");
    await deliver("horario_solicitado", false, "Pode me ligar amanhã às 15h30?");
    await deliver("horario_com_contexto", false, "Estou em uma reunião. Pode me ligar amanhã às 15h30?");
    await deliver("horario_e_pergunta", true, "Pode me ligar amanhã às 15h30? Quanto custa a implantação?");
    await deliver("horario_solicitado_em_audio", false, "[Áudio recebido]", "Me liga amanhã às 15h30.");
    await deliver("despedida", false, "Recebi, obrigada pelo atendimento!");
    await deliver("recusou_proposta", true, "Obrigada. Não tenho mais interesse na proposta.");
    await deliver("vai_retomar_por_conta_propria", false, "Eu entro em contato se precisar.");
    await deliver("recusou_novo_contato", true, "Por favor, não precisa me chamar de novo.");
    await deliver("audio_sem_transcricao", false, "[Áudio recebido]", null);
    await deliver("recusa_em_audio", true, "[Áudio recebido]", "Obrigado. Não quero seguir com a proposta.");
    assert.equal((await candidates()).size, 0);
    const site = await deliver("retorno_site", false, "Obrigada! Pode me enviar a proposta?");
    const wa = await deliver("retorno_whatsapp", true, "[Áudio recebido]", "Gostaria de receber a proposta por aqui.");
    const answered = await deliver("respondeu_antes_do_prazo");
    const paused = await deliver("passou_para_equipe");
    assert.equal((await candidates()).size, 4);
    const results = await Promise.all([runAutomaticFollowUpCandidatePass(5), runAutomaticFollowUpCandidatePass(5)]);
    assert.equal(results.reduce((sum, row) => sum + row.scheduled, 0), 4);
    assert.equal((await runAutomaticFollowUpCandidatePass(5)).scheduled, 0);
    const scheduled = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up").get()).docs;
    assert.equal(scheduled.length, 4);
    for (const job of scheduled) {
      assert.equal(job.get("status"), "scheduled");
      assert.equal(job.get("requestedFor").toMillis(), job.get("sourceAt") + 24 * 3_600_000);
    }
    const unchanged = revision;
    await save(true);
    assert.equal(revision, unchanged, "Saving the same policy must preserve active returns");
    assert.equal((await runScheduledCommercialFollowUpPass(5)).sent, 0);
    await answered.turn.update({ latestMessageId: "customer-answered-during-wait" });
    await answered.chat.update({ lastClientMessageAt: new Date() });
    await paused.state.update({ aiEnabled: false, humanOwnerUserId: uid });

    t.mock.timers.enable({ apis: ["Date"], now: Math.max(...scheduled.map(row => row.get("executeAfter").toMillis())) + 1000 });
    try {
      const processed = await runScheduledCommercialFollowUpPass(5);
      assert.equal(processed.sent, 2);
      assert.equal(processed.cancelled, 2);
      assert.equal((await runScheduledCommercialFollowUpPass(5)).sent, 0);
    } finally {
      t.mock.timers.reset();
    }
    assert.equal((await scheduled.find(job => job.get("chatId") === site.chat.id)!.ref.get()).get("status"), "sent");
    assert.equal((await scheduled.find(job => job.get("chatId") === wa.chat.id)!.ref.get()).get("status"), "sent");
    assert.equal(requests.filter(body => body.type === "template").length, 1);
    assert.equal((requests.find(body => body.type === "template")?.template as { name?: string })?.name, "retomar_proposta");

    await save(true, 48);
    await deliver("pedido_de_tempo_do_whatsapp", true, "Pode me dar um tempo para pensar?");
    assert.equal((await candidates()).size, 4);
    const later = await deliver("retorno_confirmado_apos_dois_dias");
    const edited = await deliver("pausa_informada_por_edicao");
    const callback = await deliver("horario_atualizado_por_edicao");
    const declined = await deliver("recusa_informada_por_edicao");
    const staleAudio = await deliver("audio_alterado_apos_a_transcricao", true, "[Áudio recebido]", "Gostaria de receber a proposta.");
    assert.equal((await runAutomaticFollowUpCandidatePass(5)).scheduled, 5);
    const [laterJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", later.chat.id).get()).docs;
    const [editedJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", edited.chat.id).get()).docs;
    const [callbackJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", callback.chat.id).get()).docs;
    const [declinedJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", declined.chat.id).get()).docs;
    const [staleAudioJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", staleAudio.chat.id).get()).docs;
    await edited.inbound.update({text: "Preciso alinhar com o financeiro antes de decidir."});
    await callback.inbound.update({text: "Pode me ligar amanhã às 15h30? Quanto custa a implantação?"});
    await declined.inbound.update({text: "Já fechei com outro fornecedor, obrigada."});
    await staleAudio.inbound.update({mediaUrl: "https://fixture.invalid/replaced-audio.ogg"});
    t.mock.timers.enable({ apis: ["Date"], now: laterJob.get("sourceAt") + 24 * 3_600_000 + 1000 });
    try {
      assert.equal((await runScheduledCommercialFollowUpPass(5)).sent, 0);
      t.mock.timers.setTime(Math.max(...[laterJob, editedJob, callbackJob, declinedJob, staleAudioJob].map(row => row.get("executeAfter").toMillis())) + 1000);
      const processed = await runScheduledCommercialFollowUpPass(5);
      assert.equal(processed.sent, 1);
      assert.equal(processed.cancelled, 4);
      assert.equal((await editedJob.ref.get()).get("status"), "cancelled");
      assert.match((await editedJob.ref.get()).get("endReason"), /pediu tempo para decidir/);
      assert.match((await callbackJob.ref.get()).get("endReason"), /retorno em outro horário/);
      assert.match((await declinedJob.ref.get()).get("endReason"), /encerrou a conversa|recusou a proposta/);
      assert.match((await staleAudioJob.ref.get()).get("endReason"), /áudio.*sem transcrição confirmada/);
    } finally {
      t.mock.timers.reset();
    }
    const disabled = await deliver("desativado_antes_da_entrega");
    assert.equal((await runAutomaticFollowUpCandidatePass(5)).scheduled, 1);
    const [longer] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", disabled.chat.id).get()).docs;
    assert.equal(longer.get("requestedFor").toMillis(), longer.get("sourceAt") + 48 * 3_600_000);
    await save(false);
    t.mock.timers.enable({ apis: ["Date"], now: longer.get("executeAfter").toMillis() + 1000 });
    try {
      assert.equal((await runScheduledCommercialFollowUpPass(5)).cancelled, 1);
    } finally {
      t.mock.timers.reset();
    }
    assert.equal((await longer.ref.get()).get("status"), "cancelled");
    assert.equal(requests.filter(body => body.type === "template").length, 1);

    await save(true);
    const booked = await deliver("reuniao_marcada");
    const requested = await deliver("pedido_na_agenda");
    const historical = await deliver("historico_de_reuniao");
    const completedDuringWait = await deliver("reuniao_concluida_durante_a_espera");
    const whileQueued = await deliver("reuniao_durante_a_fila", true);
    async function appointment(fixture: Awaited<ReturnType<typeof deliver>>, data: FirebaseFirestore.DocumentData) {
      await adminDb.collection("appointments").add({ tenantId, leadId: fixture.lead.id, ...data });
    }
    async function book(fixture: Awaited<ReturnType<typeof deliver>>) {
      const startAt = new Date(Date.now() + 72 * 3_600_000);
      await appointment(fixture, { status: "confirmed", startAt: startAt.toISOString(),
        endAt: new Date(startAt.getTime() + 3_600_000).toISOString() });
    }
    await book(booked);
    await appointment(requested, { status: "draft", requestedByCustomer: true, sourceChatId: requested.chat.id,
      sourceMessageId: "original-meeting-request", customerRequestUpdate: { messageId: requested.inbound.id },
      sourceLeadGeneration: (await requested.lead.get()).createTime! });
    await appointment(historical, { status: "completed", endAt: new Date(Date.now() - 3_600_000) });
    await appointment(historical, { status: "canceled", startAt: new Date(Date.now() + 72 * 3_600_000) });
    assert.deepEqual(await runAutomaticFollowUpCandidatePass(5), { scheduled: 3, skipped: 2, pending: 0 });
    const candidateRows = (await candidates()).docs;
    assert.match(candidateRows.find(row => row.get("chatId") === booked.chat.id)?.get("reason"), /já tem uma reunião na Agenda/);
    assert.match(candidateRows.find(row => row.get("chatId") === requested.chat.id)?.get("reason"), /pediu uma reunião nesta conversa/);

    const meetingSchedules = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("status", "==", "scheduled").get()).docs;
    const lateBooking = meetingSchedules.find(row => row.get("chatId") === whileQueued.chat.id)!;
    const historicalBooking = meetingSchedules.find(row => row.get("chatId") === historical.chat.id)!;
    const completedBooking = meetingSchedules.find(row => row.get("chatId") === completedDuringWait.chat.id)!;
    assert.ok(lateBooking && historicalBooking && completedBooking);
    await appointment(completedDuringWait, { status: "completed", completedAt: new Date(completedBooking.get("sourceAt") + 10_000) });
    let bookedDuringTemplateCheck = false;
    onNextTemplateLookup = async () => {
      assert.equal((await lateBooking.ref.get()).get("status"), "queued");
      await book(whileQueued);
      bookedDuringTemplateCheck = true;
    };
    t.mock.timers.enable({ apis: ["Date"], now: Math.max(...meetingSchedules.map(row => row.get("executeAfter").toMillis())) + 1000 });
    try {
      assert.deepEqual(await runScheduledCommercialFollowUpPass(5), { sent: 1, cancelled: 2, pending: 0, attention: 0 });
      assert.ok(bookedDuringTemplateCheck);
      assert.equal((await historicalBooking.ref.get()).get("status"), "sent");
      const completedMeetingReturn = await completedBooking.ref.get();
      assert.equal(completedMeetingReturn.get("status"), "cancelled");
      assert.match(completedMeetingReturn.get("endReason"), /houve uma reunião nesta oportunidade/);
      const cancelled = await lateBooking.ref.get();
      assert.equal(cancelled.get("status"), "cancelled");
      assert.match(cancelled.get("endReason"), /já tem uma reunião na Agenda/);
      const receipt = await adminDb.collection("chat_outbound_jobs").doc(cancelled.get("outboundJobId")).get();
      assert.equal(receipt.get("status"), "dead_letter");
      assert.equal(receipt.get("errorCode"), "FOLLOW_UP_CONTEXT_CHANGED");
      assert.equal(receipt.get("providerAttemptStartedAt"), undefined);
      assert.equal(requests.filter(body => body.type === "template").length, 1);
    } finally {
      t.mock.timers.reset();
    }
    // A later factual question does not withdraw an earlier request for time.
    async function recordEarlierPause(fixture: Awaited<ReturnType<typeof deliver>>) {
      const source = adminDb.collection("messages").doc(fixture.chat.id + "_earlier_pause");
      await source.set({ tenantId, chatId: fixture.chat.id, leadId: fixture.lead.id, sender: "client", type: "text",
        text: "Vou pensar. Eu te aviso quando decidir.", createdAt: new Date(Date.now() - 10_000) });
      assert.equal((await observeConversationCommercialState({ tenantId, chatId: fixture.chat.id, messageId: source.id })).observed, true);
      assert.equal((await fixture.lead.get()).get("aiBuyerIntent.kind"), "decision_pause");
    }
    const pausedBeforeSchedule = await deliver("pausa_anterior_a_pergunta", false, "O histórico fica salvo?");
    await recordEarlierPause(pausedBeforeSchedule);
    assert.deepEqual(await runAutomaticFollowUpCandidatePass(5), { scheduled: 0, skipped: 1, pending: 0 });
    const pausedAfterSchedule = await deliver("pausa_anterior_validada_apos_agendamento", false, "Posso usar no computador?");
    assert.equal((await runAutomaticFollowUpCandidatePass(5)).scheduled, 1);
    const [pausedJob] = (await jobs.where("tenantId", "==", tenantId).where("type", "==", "commercial_scheduled_follow_up")
      .where("chatId", "==", pausedAfterSchedule.chat.id).get()).docs;
    await recordEarlierPause(pausedAfterSchedule);
    t.mock.timers.enable({ apis: ["Date"], now: pausedJob.get("executeAfter").toMillis() + 1000 });
    try {
      assert.equal((await runScheduledCommercialFollowUpPass(5)).sent, 0);
      assert.equal((await pausedJob.ref.get()).get("status"), "cancelled");
      assert.match((await pausedJob.ref.get()).get("endReason"), /cliente pediu tempo/i);
    } finally { t.mock.timers.reset(); }
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid).catch(() => null);
    await adminDb.terminate();
  }
});
