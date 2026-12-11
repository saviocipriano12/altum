import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";

test("AI booking reviews unsafe requests and sends one confirmation for a reserved slot", async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const project = "demo-altum-qa-lab";
  Object.assign(process.env, {FIREBASE_PROJECT_ID: project, NEXT_PUBLIC_FIREBASE_PROJECT_ID: project, GCLOUD_PROJECT: project,
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: "",
    OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ALTUM_CRM_SEMANTIC_ENABLED: "0", APP_URL: "http://127.0.0.1:48240",
    GOOGLE_CALENDAR_CLIENT_ID: "qa", GOOGLE_CALENDAR_CLIENT_SECRET: "qa", SECRET_ENCRYPTION_KEY: "ab".repeat(32)});

  const {adminDb, adminAuth} = await import("../app/lib/server/firebase-admin");
  const {encryptSecret} = await import("../app/lib/server/secret-crypto");
  const {enqueueIncomingMessageJob, processAiJobNow} = await import("../lib/server/ai/queue");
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
        .where("chatId", "==", booked.get("sourceChatId")).get();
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

    async function requestAppointment(name: string, index: number, hour: number, expected: "confirmed" | "draft", expectedChecks: number, ownerId = uid) {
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
        source.set({tenantId, leadId: lead.id, chatId: chat.id, sender: "client", type: "text", text: `Quero agendar uma reunião dia ${spoken} às ${hour}h.`, createdAt}),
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

    range = {start: endAt, end: siteEndAt};
    const siteChat = adminDb.collection("chats").doc(tenantId + "_site_chat");
    const siteLead = adminDb.collection("leads").doc(tenantId + "_site_lead");
    const siteMessage = adminDb.collection("messages").doc(siteChat.id + "_request");
    const createdAt = new Date();
    await Promise.all([
      siteLead.set({tenantId, nome: "Comprador do site", ownerId: uid, pipelineStage: "captado"}),
      siteChat.set({tenantId, channel: "site_chat", leadId: siteLead.id, contactName: "Comprador", lastClientMessageAt: createdAt, status: "open"}),
      siteMessage.set({tenantId, leadId: siteLead.id, chatId: siteChat.id, sender: "client", type: "text", channel: "site_chat",
        text: `Quero agendar uma reunião dia ${spoken} às 13h.`, createdAt}),
    ]);
    const siteJob = await enqueueIncomingMessageJob({tenantId, chatId: siteChat.id, messageId: siteMessage.id, dedupeKey: siteMessage.id, debounceMs: 0});
    const checkCount = calendarChecks, deliveryCount = delivered.length;
    await processAiJobNow(siteJob.jobId);
    const siteMeeting = await appointments.where("tenantId", "==", tenantId).where("leadId", "==", siteLead.id).get();
    assert.equal(calendarChecks, checkCount + 1);
    assert.equal(delivered.length, deliveryCount);
    assert.equal(siteMeeting.size, 1);
    assert.equal(siteMeeting.docs[0].get("status"), "confirmed");
    assert.equal(siteMeeting.docs[0].get("startAt"), endAt);
    await processAiJobNow(siteJob.jobId);
    const siteReplies = await adminDb.collection("messages").where("tenantId", "==", tenantId)
      .where("chatId", "==", siteChat.id).where("sender", "==", "agent").get();
    assert.equal(siteReplies.size, 1);
    assert.match(siteReplies.docs[0].get("text"), /ficou confirmada.*13:00/);
    console.log("site_chat: confirmed");
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
