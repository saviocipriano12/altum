import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {appointmentConditionReply, appointmentConflictReply, appointmentRequestHourQuestion} from "../lib/appointment-request";

test("AI booking reviews unsafe requests and sends one confirmation for a reserved slot", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const project = "demo-altum-qa-lab";
  Object.assign(process.env, {FIREBASE_PROJECT_ID: project, NEXT_PUBLIC_FIREBASE_PROJECT_ID: project, GCLOUD_PROJECT: project,
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: "",
    OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ALTUM_CRM_SEMANTIC_ENABLED: "0", APP_URL: "http://127.0.0.1:48240",
    GOOGLE_CALENDAR_CLIENT_ID: "qa", GOOGLE_CALENDAR_CLIENT_SECRET: "qa", SECRET_ENCRYPTION_KEY: "ab".repeat(32)});

  const {adminDb, adminAuth} = await import("../app/lib/server/firebase-admin");
  const {encryptSecret} = await import("../app/lib/server/secret-crypto");
  const {enqueueIncomingMessageJob, processAiJobNow} = await import("../lib/server/ai/queue");
  const {aiConversationTextIdentity} = await import("../lib/server/ai/text-delivery");
  const {applyCommercialAgentSla} = await import("../lib/server/commercial-agent-sla");
  const {resolveCommercialAgentDeadlines} = await import("../lib/commercial-agent-action");
  const {getChatStateDocId} = await import("../lib/server/chat-state-identity");
  const {assertAppointmentNoticeAuthority, AppointmentNoticeChanged} = await import("../lib/server/crm/appointment-notice");
  const {GET: listAppointments} = await import("../app/api/tenant/[tenantId]/appointments/route");
  const {POST: updateCalendar} = await import("../app/api/tenant/[tenantId]/google-calendar/route");
  const tenantId = "qa_ai_booking_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_seller", channelId = tenantId + "_channel", calendarId = "comercial@qa.invalid";
  const secondOwner = tenantId + "_second_seller";
  const email = uid + "@qa.invalid", password = randomUUID() + "Aa!1";
  const connection = adminDb.collection("tenant_google_calendar_connections").doc(tenantId);
  const appointments = adminDb.collection("appointments");
  const timeZone = "America/Sao_Paulo";
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const spoken = day.slice(8, 10) + "/" + day.slice(5, 7);
  const startAt = day + "T15:00:00.000Z", endAt = day + "T16:00:00.000Z", siteEndAt = day + "T17:00:00.000Z";
  let range = {start: startAt, end: endAt};
  let provider: "free" | "busy" | "unavailable" | "withdrawn" = "free";
  let calendarChecks = 0;
  const delivered: {phone: string; text: string; status: string; start: unknown}[] = [];
  const phones = new Map<string, string>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    if (target.origin === "http://127.0.0.1:9099") return originalFetch(url, options);
    if (target.href === "https://oauth2.googleapis.com/token") return Response.json({access_token: "qa-token"});
    if (target.href === "https://www.googleapis.com/calendar/v3/freeBusy") {
      calendarChecks++;
      assert.deepEqual(JSON.parse(String(options?.body)), {timeMin: range.start, timeMax: range.end, items: [{id: calendarId}]});
      if (provider === "unavailable") return Response.json({error: "temporary"}, {status: 503});
      if (provider === "withdrawn") await connection.update({aiBookingKey: null});
      return Response.json({calendars: {[calendarId]: {busy: provider === "busy" ? [range] : []}}});
    }
    if (target.origin !== "https://graph.facebook.com" || !target.pathname.endsWith("/qa-ai-booking/messages")) {
      throw new Error("Unexpected transport in synthetic test: " + target.hostname);
    }
    const payload = JSON.parse(String(options?.body));
    assert.equal(payload.type, "text");
    const leadId = phones.get(payload.to);
    assert.ok(leadId);
    const record = await appointments.where("tenantId", "==", tenantId).where("leadId", "==", leadId).get();
    assert.equal(record.size, 1);
    const booked = record.docs[0];
    if (booked.get("status") === "confirmed") {
      const outbox = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId)
        .where("chatId", "==", booked.get("sourceChatId")).where("aiSourceMessageId", "==", booked.get("aiConfirmation.sourceMessageId")).get();
      assert.equal(outbox.size, 1);
      const queued = outbox.docs[0].data();
      assert.ok(queued.providerAttemptStartedAt);
      assert.deepEqual(queued.appointmentNoticeProof, booked.get("aiConfirmation.proof"));
      await assertAppointmentNoticeAuthority(queued);
      await assert.rejects(assertAppointmentNoticeAuthority({...queued, text: "Outra confirmação."}), AppointmentNoticeChanged);
      await booked.ref.update({status: "canceled"});
      await assert.rejects(assertAppointmentNoticeAuthority(queued), AppointmentNoticeChanged);
      await booked.ref.update({status: "confirmed"});
    }
    delivered.push({phone: payload.to, text: payload.text.body, status: booked.get("status"), start: booked.get("startAt")});
    return Response.json({messages: [{id: "wamid.qa-ai-booking-" + delivered.length}]});
  };

  try {
    await adminAuth.createUser({uid, email, password, emailVerified: true, displayName: "Vendedora de teste"});
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({tenantId, status: "active", billingStatus: "active"}),
      adminDb.collection("users").doc(uid).set({tenantId, uid, role: "client_owner", status: "active", name: "Vendedora de teste"}),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({tenantId, userId: uid, role: "client_owner", status: "active"}),
      adminDb.collection("users").doc(secondOwner).set({tenantId, uid: secondOwner, role: "client_owner", status: "active", name: "Segunda vendedora de teste"}),
      adminDb.collection("tenant_users").doc(tenantId + "_" + secondOwner).set({tenantId, userId: secondOwner, role: "client_owner", status: "active"}),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({tenantId, mode: "custom", modules: {ai: true, inbox: true, crm: true, whatsapp: true}, limits: {}}),
      adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, timezone: timeZone, businessHours: "Seg-Dom 09:00-18:00", ai: {
        enabled: true, assistantRole: "sdr", agentName: "Lia", businessSummary: "Empresa fictícia de software de atendimento.",
        objective: "Ajudar o comprador e preparar demonstrações para a equipe.",
        commercialBrain: {idealCustomer: "Empresas com atendimento comercial por WhatsApp."},
        mandatoryQuestions: ["Como sua equipe atende hoje?"], handoffNotifyEnabled: false, voiceReplyEnabled: false,
        operatingProfile: {autonomyMode: "hybrid", responseStyle: "concise", monthlyUsageCap: 0, monthlyBudgetUsd: 0},
      }}),
      adminDb.collection("tenant_channels").doc(channelId).set({tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active", channelScope: "shared",
        phoneNumberId: "qa-ai-booking", accessToken: "synthetic-only"}),
      connection.set({tenantId, revision: "qa-policy-1", calendar: {id: calendarId, name: "Agenda Comercial"}, refreshToken: encryptSecret("qa-refresh")}),
    ]);
    const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
      method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email, password, returnSecureToken: true}),
    });
    assert.ok(login.ok);
    const {idToken} = await login.json();
    const headers = {authorization: "Bearer " + idToken, "content-type": "application/json"};
    const params = Promise.resolve({tenantId});

    async function enableBooking() {
      const response = await updateCalendar(new Request("http://127.0.0.1:48240/settings", {
        method: "POST", headers, body: JSON.stringify({action: "ai-booking", enabled: true}),
      }), {params});
      assert.equal(response.status, 200, await response.text());
      assert.equal(typeof (await connection.get()).get("aiBookingKey"), "string");
    }

    async function requestAppointment(name: string, index: number, hour: number, expected: "confirmed" | "draft", expectedChecks: number,
      ownerId = uid, text = `Quero agendar uma reunião dia ${spoken} às ${hour}h.`) {
      const phone = "551100000010" + index;
      const lead = adminDb.collection("leads").doc(tenantId + "_" + name + "_lead");
      const chat = adminDb.collection("chats").doc(tenantId + "_" + name + "_chat");
      const source = adminDb.collection("messages").doc(chat.id + "_request");
      const createdAt = new Date();
      phones.set(phone, lead.id);
      await Promise.all([
        lead.set({tenantId, nome: "Marina de Teste", ownerId, pipelineStage: "captado"}),
        chat.set({tenantId, channelId, channel: "whatsapp", leadId: lead.id, contactName: "Marina", contactPhone: phone, lastClientMessageAt: createdAt, status: "open"}),
        adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chat.id)).set({tenantId, chatId: chat.id, aiEnabled: true}),
        source.set({tenantId, leadId: lead.id, chatId: chat.id, sender: "client", type: "text", text, createdAt}),
      ]);
      const beforeChecks = calendarChecks, beforeDelivery = delivered.length;
      const job = await enqueueIncomingMessageJob({tenantId, chatId: chat.id, messageId: source.id, dedupeKey: source.id, debounceMs: 0});
      await processAiJobNow(job.jobId);
      const jobData = (await adminDb.collection("jobs").doc(job.jobId).get()).data();
      assert.equal(delivered.length, beforeDelivery + 1, JSON.stringify({name, jobStatus: jobData?.status, reason: jobData?.decisionReason || jobData?.reason}));
      assert.equal(calendarChecks - beforeChecks, expectedChecks);
      const delivery = delivered.at(-1)!;
      assert.equal(delivery.phone, phone);
      assert.equal(delivery.status, expected);
      assert.equal(delivery.start, expected === "confirmed" ? startAt : null);
      if (expected === "confirmed") assert.match(delivery.text, /ficou confirmada.*12:00/);
      else assert.doesNotMatch(delivery.text, /ficou confirmada/);
      if (["google_busy", "already_reserved", "shared_calendar_reserved"].includes(name)) {
        assert.equal(delivery.text, appointmentConflictReply);
      }
      if (["disabled", "outside_hours", "google_down", "opt_out_in_flight"].includes(name)) {
        assert.doesNotMatch(delivery.text, /horário estava ocupado/);
      }
      if (name === "conditional") assert.equal(delivery.text, appointmentConditionReply);
      await processAiJobNow(job.jobId);
      assert.equal(delivered.length, beforeDelivery + 1);
      const matching = await appointments.where("tenantId", "==", tenantId).where("leadId", "==", lead.id).get();
      assert.equal(matching.size, 1);
      console.log(name + ": " + delivery.status);
      return matching.docs[0];
    }

    await requestAppointment("disabled", 1, 12, "draft", 0);
    await enableBooking();
    await requestAppointment("outside_hours", 2, 19, "draft", 0);
    await requestAppointment("conditional", 0, 12, "draft", 0, uid,
      `Quero agendar uma reunião dia ${spoken} às 12h se meu sócio puder.`);
    provider = "busy";
    await requestAppointment("google_busy", 3, 12, "draft", 1);
    provider = "unavailable";
    await requestAppointment("google_down", 4, 12, "draft", 1);
    provider = "withdrawn";
    await requestAppointment("opt_out_in_flight", 5, 12, "draft", 1);
    await enableBooking();
    provider = "free";
    const confirmed = await requestAppointment("available", 6, 12, "confirmed", 1);
    await requestAppointment("already_reserved", 7, 12, "draft", 0);
    await requestAppointment("shared_calendar_reserved", 8, 12, "draft", 1, secondOwner);

    const agenda = await listAppointments(new Request("http://127.0.0.1/agenda?appointmentId=" + confirmed.id, {headers}), {params});
    assert.equal(agenda.status, 200);
    const item = (await agenda.json()).items[0];
    assert.equal(item.confirmedByAi, true);
    assert.equal(item.aiConfirmation, undefined);
    assert.equal(item.aiBookingCalendarKey, undefined);
    assert.equal(item.endAt, endAt);
    const review = await adminDb.collection("commercial_agent_actions").doc(confirmed.get("reviewActionId")).get();
    assert.equal(review.get("status"), "approved");

    async function continueConversation(name: string, time: number, copiedPrompt = false, channel = "site_chat",
      afterOccupiedSlot?: { initialHour: number; nextStart: string; nextEnd: string }, splitDay?: "valid" | "edited") {
      const chat = adminDb.collection("chats").doc(tenantId + "_site_chat_" + name);
      const lead = adminDb.collection("leads").doc(tenantId + "_site_lead_" + name);
      const whatsapp = channel === "whatsapp";
      const phone = "5511000000109";
      if (whatsapp) phones.set(phone, lead.id);
      await Promise.all([
        lead.set({tenantId, nome: "Comprador do site", ownerId: uid, pipelineStage: "captado"}),
        chat.set({tenantId, channel, leadId: lead.id, contactName: "Comprador", status: "open", ...(whatsapp ? {channelId, contactPhone: phone} : {})}),
      ]);
      async function turn(suffix: string, text: string, createdAt: Date) {
        const message = adminDb.collection("messages").doc(chat.id + "_" + suffix);
        await Promise.all([
          chat.update({lastClientMessageAt: whatsapp ? new Date() : createdAt}),
          message.set({tenantId, leadId: lead.id, chatId: chat.id, sender: "client", type: "text", channel, text, createdAt}),
        ]);
        const job = await enqueueIncomingMessageJob({tenantId, chatId: chat.id, messageId: message.id, dedupeKey: message.id, debounceMs: 0});
        await processAiJobNow(job.jobId);
        const identity = aiConversationTextIdentity({tenantId, chatId: chat.id, sourceMessageId: message.id, slot: "primary"});
        const reply = await adminDb.collection("messages").doc(identity.messageId).get();
        const result = (await adminDb.collection("jobs").doc(job.jobId).get()).data();
        const outbox = (await adminDb.collection("chat_outbound_jobs").doc(identity.jobId).get()).data();
        assert.equal(reply.get("deliveryStatus"), "sent", JSON.stringify({name, suffix, status: result?.status,
          reason: result?.lastReasonCode, error: result?.lastError, outbound: outbox?.errorCode}));
        return {message, job, reply, outboxId: identity.jobId};
      }
      const agedAt = Date.now() - 49 * 3600_000;
      const beforeChecks = calendarChecks, beforeWhatsApp = delivered.length;
      const first = await turn("request", afterOccupiedSlot
        ? `Quero agendar uma reunião dia ${spoken} às ${afterOccupiedSlot.initialHour}h.`
        : "Quero agendar uma reunião.", new Date(agedAt));
      if (afterOccupiedSlot) {
        assert.equal(first.reply.get("text"), appointmentConflictReply);
        provider = "free";
        range = {start: afterOccupiedSlot.nextStart, end: afterOccupiedSlot.nextEnd};
      } else {
        assert.match(first.reply.get("text"), /Qual dia e horário funcionam melhor/);
      }
      assert.equal(calendarChecks, beforeChecks + Number(Boolean(afterOccupiedSlot)));
      const request = appointments.where("tenantId", "==", tenantId).where("leadId", "==", lead.id);
      const draft = (await request.get()).docs[0];
      assert.equal(draft.get("status"), "draft");
      const originalReview = adminDb.collection("commercial_agent_actions").doc(draft.get("reviewActionId"));
      const priorReplyAt = new Date(agedAt + 10_000);
      await Promise.all([
        first.reply.ref.update({createdAt: priorReplyAt}),
        adminDb.collection("chat_outbound_jobs").doc(first.outboxId).update({completedAt: priorReplyAt}),
      ]);
      const legacyLog = whatsapp ? adminDb.collection("ai_logs").doc(
        `${tenantId}_${chat.id}_${first.message.id}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 220)) : null;
      if (legacyLog) await legacyLog.set({tenantId, chatId: chat.id, messageId: first.message.id, handlerCompletionVersion: 1});
      if (!copiedPrompt) {
        await originalReview.update({createdAt: new Date(agedAt), ...resolveCommercialAgentDeadlines("review_appointment", new Date(agedAt))});
        assert.equal((await applyCommercialAgentSla(await originalReview.get(), Date.now()))?.state, "expired");
        assert.equal((await draft.ref.get()).get("cancelReason"), "ai_suggestion_expired");
      }
      if (copiedPrompt) await adminDb.collection("messages").doc(chat.id + "_human_copy").set({tenantId, chatId: chat.id,
        leadId: lead.id, type: "text", sender: "agent", senderId: uid, text: first.reply.get("text"),
        deliveryStatus: "sent", createdAt: new Date(agedAt + 20_000)});
      if (whatsapp) {
        const batch = adminDb.batch();
        for (let index = 0; index < 29; index++) {
          batch.set(adminDb.collection("messages").doc(chat.id + "_internal_" + index), {
            tenantId, chatId: chat.id, leadId: lead.id, sender: "system", type: "text",
            text: "Registro interno da recuperação do canal", createdAt: new Date(agedAt + 30_000 + index),
          });
        }
        batch.set(adminDb.collection("messages").doc(chat.id + "_failed"), {
          tenantId, chatId: chat.id, leadId: lead.id, sender: "agent", type: "text",
          text: "Qual é o seu orçamento?", deliveryStatus: "failed", createdAt: new Date(agedAt + 60_000),
        });
        await batch.commit();
      }
      const dateTurn = splitDay ? await turn("date_only", `Pode ser dia ${spoken}.`, new Date(agedAt + 90_000)) : null;
      if (dateTurn) {
        assert.equal(dateTurn.reply.get("text"), appointmentRequestHourQuestion);
        const partial = await draft.ref.get();
        assert.equal(partial.get("status"), "draft");
        assert.equal(partial.get("customerAppointmentDay.date"), day);
        assert.equal(partial.get("startAt"), null);
        assert.equal(calendarChecks, beforeChecks);
        await Promise.all([
          dateTurn.reply.ref.update({createdAt: new Date(agedAt + 100_000)}),
          adminDb.collection("chat_outbound_jobs").doc(dateTurn.outboxId).update({completedAt: new Date(agedAt + 100_000)}),
        ]);
        if (splitDay === "edited") await dateTurn.message.update({text: "Vou precisar de outro dia."});
      }
      const second = await turn("preference", splitDay ? `Pode confirmar às ${time}h?` : afterOccupiedSlot
        ? `Quero marcar uma reunião dia ${spoken} às ${time}h.`
        : `Pode ser dia ${spoken} às ${time}h.`, new Date());
      if (legacyLog) {
        assert.equal(legacyLog.id, `${tenantId}_${chat.id}_${second.message.id}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 220));
        assert.equal((await legacyLog.get()).get("messageId"), first.message.id);
      }
      const rows = await request.get();
      assert.equal(rows.size, 1);
      assert.equal(rows.docs[0].id, draft.id);
      assert.equal(rows.docs[0].get("sourceMessageId"), first.message.id);
      assert.equal(rows.docs[0].get("customerAppointmentPreference.sourceMessageId"), splitDay === "edited" ? undefined : second.message.id);
      assert.equal(calendarChecks, beforeChecks + Number(Boolean(afterOccupiedSlot)) + (copiedPrompt || splitDay === "edited" ? 0 : 1));
      assert.equal(delivered.length, beforeWhatsApp + (whatsapp ? 2 : 0));
      if (splitDay === "edited") {
        assert.equal(rows.docs[0].get("status"), "draft");
        assert.match(second.reply.get("text"), /Qual dia ou horário funciona melhor/);
      } else if (copiedPrompt) {
        assert.equal(rows.docs[0].get("status"), "draft");
        assert.match(second.reply.get("text"), /A equipe vai conferir/);
      } else {
        assert.equal(rows.docs[0].get("status"), "confirmed");
        assert.equal(rows.docs[0].get("startAt"), range.start);
        if (dateTurn) assert.equal(rows.docs[0].get("customerRequestUpdate.daySourceMessageId"), dateTurn.message.id);
        const renewedReview = adminDb.collection("commercial_agent_actions").doc(rows.docs[0].get("reviewActionId"));
        assert.notEqual(renewedReview.id, originalReview.id);
        assert.equal((await renewedReview.get()).get("status"), "approved");
        assert.match(second.reply.get("text"), new RegExp("ficou confirmada.*" + time + ":00"));
      }
      await processAiJobNow(second.job.jobId);
      const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId)
        .where("chatId", "==", chat.id).where("sender", "==", "agent").get();
      assert.equal(messages.size, copiedPrompt || whatsapp || splitDay ? 3 : 2);
      console.log(name + ": " + rows.docs[0].get("status"));
      if (name !== "site_resumed_after_49_hours") return;

      const booking = rows.docs[0];
      const checksBeforeRecall = calendarChecks;
      const old = new Date(Date.now() - 49 * 3600_000);
      await second.reply.ref.update({createdAt: old});
      const history = adminDb.batch();
      for (let index = 0; index < 32; index++) {
        history.set(adminDb.collection("messages").doc(chat.id + "_older_topic_" + index), {
          tenantId, leadId: lead.id, chatId: chat.id, sender: index % 2 === 0 ? "client" : "agent",
          type: "text", text: index % 2 === 0 ? "Obrigada pelo material." : "Posso ajudar com alguma dúvida.",
          ...(index % 2 ? {deliveryStatus: "sent"} : {}),
          createdAt: new Date(old.getTime() + 1000 + index * 1000),
        });
      }
      await history.commit();
      const late = await turn("late_recall", "Oi, pode me lembrar para quando ficou marcada a nossa reunião?", new Date());
      assert.match(late.reply.get("text"), /Seu compromisso está confirmado.*13:00.*14:00/);
      const notice = (await adminDb.collection("chat_outbound_jobs").doc(late.outboxId).get()).data()!;
      assert.equal(notice.appointmentNoticeProof.kind, "status");
      assert.equal(notice.appointmentNoticeProof.appointmentId, booking.id);
      await assertAppointmentNoticeAuthority(notice);
      await assert.rejects(assertAppointmentNoticeAuthority({...notice, text: "Uma data diferente."}), AppointmentNoticeChanged);
      await processAiJobNow(late.job.jobId);
      assert.equal(calendarChecks, checksBeforeRecall);
      assert.equal((await booking.ref.get()).updateTime!.isEqual(booking.updateTime!), true);

      const other = appointments.doc(booking.id + "_ambiguous");
      await other.set({...booking.data(), startAt, endAt});
      await assert.rejects(assertAppointmentNoticeAuthority(notice), AppointmentNoticeChanged);
      const ambiguous = await turn("ambiguous_recall", "Qual o horário da reunião?", new Date());
      assert.equal(ambiguous.reply.get("text"), "Não consegui confirmar o horário do compromisso nesta conversa.");
      await other.delete();
      await booking.ref.update({status: "canceled"});
      await assert.rejects(assertAppointmentNoticeAuthority(notice), AppointmentNoticeChanged);
      const canceled = await turn("canceled_recall", "Nossa reunião ainda está marcada?", new Date());
      assert.equal(canceled.reply.get("text"), "Seu compromisso consta como cancelado na Agenda.");
      assert.equal((await request.get()).size, 1);
      assert.equal(calendarChecks, checksBeforeRecall);
      console.log("checked the Agenda after 49 hours and 32 turns; ambiguous or canceled slots did not repeat old times");
    }
    range = {start: endAt, end: siteEndAt};
    await continueConversation("site_resumed_after_49_hours", 13);
    await continueConversation("copied_human_prompt", 14, true);
    range = {start: siteEndAt, end: day + "T18:00:00.000Z"};
    await continueConversation("whatsapp_resumed_after_49_hours", 14, false, "whatsapp");
    range = {start: day + "T14:00:00.000Z", end: startAt};
    provider = "busy";
    await continueConversation("alt_after_google_busy_and_49_hours", 15, false, "site_chat",
      {initialHour: 11, nextStart: day + "T18:00:00.000Z", nextEnd: day + "T19:00:00.000Z"});
    range = {start: day + "T19:00:00.000Z", end: day + "T20:00:00.000Z"};
    await continueConversation("split_preference_after_49_hours", 16, false, "site_chat", undefined, "valid");
    await continueConversation("split_preference_with_edited_date", 17, false, "site_chat", undefined, "edited");
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
