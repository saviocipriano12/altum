import assert from "node:assert/strict";
import {createHash, randomUUID} from "node:crypto";
import test from "node:test";
import type {ScheduledFollowUpAgendaPage} from "../lib/scheduled-follow-up-agenda";

test("authenticated follow-ups wait for silence, deliver once and stop for a new reply or cancellation", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  Object.assign(process.env, {FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: ""});
  const {adminDb, adminAuth} = await import("../app/lib/server/firebase-admin");
  const {FieldValue} = await import("firebase-admin/firestore");
  const {GET, POST, DELETE} = await import("../app/api/tenant/[tenantId]/chats/[chatId]/scheduled-follow-up/route");
  const {GET: LIST} = await import("../app/api/tenant/[tenantId]/scheduled-follow-ups/route");
  const {observationSnapshotVersion} = await import("../lib/server/crm/observation-receipt-identity");
  const {runScheduledCommercialFollowUpPass} = await import("../lib/server/crm/scheduled-follow-up");
  const {projectInboundChat} = await import("../lib/server/messaging/inbound-chat-projection");
  const tenantId = "qa_follow_up_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_owner", email = uid + "@qa.invalid", password = randomUUID() + "Aa!1";
  const users = [uid];
  const channelId = tenantId + "_channel", phone = "5511000000102", templateId = "qa-return-template";
  const templateText = "Oi! Se ainda fizer sentido, podemos retomar seu atendimento por aqui.";
  const sent: unknown[] = [];
  let inboundOnTemplateRead: FirebaseFirestore.DocumentReference | null = null;
  let changeChannelOnTemplateRead: (() => Promise<unknown>) | null = null;
  let templateStatus = "APPROVED";
  let loseSendReceipt = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === "http://127.0.0.1:9099") return originalFetch(input, init);
    if (url.origin !== "https://graph.facebook.com") throw new Error("Unexpected simulated transport: " + url.hostname);
    if (url.pathname.endsWith("/qa-scheduled-waba/message_templates")) {
      if (inboundOnTemplateRead) {
        const chat = inboundOnTemplateRead;
        inboundOnTemplateRead = null;
        await chat.update({lastClientMessageAt: new Date()});
      }
      if (changeChannelOnTemplateRead) {
        const update = changeChannelOnTemplateRead;
        changeChannelOnTemplateRead = null;
        await update();
      }
      return Response.json({data: [{id: templateId, name: "retomar_atendimento", language: "pt_BR", status: templateStatus, category: "UTILITY",
        components: [{type: "BODY", text: templateText}]}]});
    }
    if (!url.pathname.endsWith("/qa-scheduled-phone/messages")) throw new Error("Unexpected simulated WhatsApp endpoint");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.to, phone);
    assert.equal(body.type, "template");
    assert.equal(body.template.name, "retomar_atendimento");
    sent.push(body);
    if (loseSendReceipt) throw new Error("qa: provider accepted but its reply was lost");
    return Response.json({messages: [{id: "wamid.qa-scheduled-" + sent.length}]});
  };
  try {
    await adminAuth.createUser({uid, email, password, emailVerified: true, displayName: "Vendedora de ensaio"});
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({tenantId, status: "active", billingStatus: "active"}),
      adminDb.collection("users").doc(uid).set({tenantId, uid, role: "client_owner", status: "active", name: "Vendedora de ensaio"}),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({tenantId, userId: uid, role: "client_owner", status: "active"}),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({tenantId, mode: "custom", modules: {crm: true, inbox: true, whatsapp: true, ai: true}}),
      adminDb.collection("tenant_channels").doc(channelId).set({tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
        phoneNumberId: "qa-scheduled-phone", wabaId: "qa-scheduled-waba", accessToken: "qa-only", channelScope: "shared"}),
    ]);
    const signIn = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
      method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email, password, returnSecureToken: true}),
    });
    assert.ok(signIn.ok);
    const {idToken} = await signIn.json();
    const headers = {authorization: "Bearer " + idToken, "content-type": "application/json"};

    async function fixture(name: string, whatsapp = false, permission = true, hoursAgo = 25) {
      const lead = adminDb.collection("leads").doc(tenantId + "_lead_" + name);
      const chat = adminDb.collection("chats").doc(tenantId + "_chat_" + name);
      const message = adminDb.collection("messages").doc(chat.id + "_outbound");
      const agentAt = new Date(Date.now() - hoursAgo * 3_600_000);
      const inboundAt = new Date(agentAt.getTime() - 60_000);
      const channel = whatsapp ? "whatsapp" : "site_chat";
      await Promise.all([
        lead.set({tenantId, ownerId: uid, nome: name, ...(whatsapp ? {telefone: phone,
          whatsappCampaignConsent: {allowed: permission, phone}} : {})}),
        chat.set({tenantId, leadId: lead.id, channel, status: "open", lastAgentMessageAt: agentAt, lastClientMessageAt: inboundAt,
          lastInboundOccurredAtMs: inboundAt.getTime(), lastAgentMessageId: message.id,
          ...(whatsapp ? {channelId, contactPhone: phone, channelPhoneNumberId: "qa-scheduled-phone"} : {})}),
        message.set({tenantId, chatId: chat.id, sender: "agent", type: "text", text: "Enviei a proposta da demonstração.",
          createdAt: agentAt, deliveryStatus: "sent", channel}),
      ]);
      const params = {params: Promise.resolve({tenantId, chatId: chat.id})};
      return {chat, lead, message, agentAt,
        get: () => GET(new Request("http://localhost/scheduled", {headers}), params),
        post: (hours: number) => POST(new Request("http://localhost/scheduled", {headers, method: "POST",
          body: JSON.stringify({hours, ...(whatsapp ? {templateId} : {text: "Conseguiu avaliar a proposta?"})})}), params),
        cancel: (id: string, revision?: string) => DELETE(new Request("http://localhost/scheduled?" +
          new URLSearchParams({id, ...(revision ? {revision} : {})}), {headers, method: "DELETE"}), params)};
    }
    async function schedule(f: Awaited<ReturnType<typeof fixture>>, hours = 24) {
      const response = await f.post(hours);
      const payload = await response.json();
      assert.equal(response.status, 200, JSON.stringify(payload));
      return payload.schedule;
    }
    function job(id: string) {return adminDb.collection("jobs").doc(id);}
    async function outgoingCount(chatId: string) {
      const snap = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", chatId).get();
      return snap.size;
    }
    async function list(query = "", requestHeaders: HeadersInit = headers, company = tenantId) {
      const response = await LIST(new Request("http://localhost/list?" + query, {headers: requestHeaders}),
        {params: Promise.resolve({tenantId: company})});
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      return {status: response.status, data: await response.json() as ScheduledFollowUpAgendaPage};
    }

    const pending = await fixture("24 horas");
    const [site, replay] = await Promise.all([schedule(pending), schedule(pending)]);
    assert.equal(replay.id, site.id);
    assert.equal(await outgoingCount(pending.chat.id), 0);
    assert.equal((await pending.chat.get()).get("lastAgentMessageAt").toMillis(), pending.agentAt.getTime());
    await pending.message.update({deliveryStatus: "read"});
    const later = await fixture("48 horas");
    const future = await schedule(later, 48);
    assert.equal(Date.parse(future.dueAt), later.agentAt.getTime() + 48 * 3_600_000);
    const open = await list();
    assert.equal(open.status, 200, JSON.stringify(open.data));
    assert.deepEqual(open.data.items.map(item => item.id), [site.id, future.id]);
    assert.deepEqual(open.data.items[0], {
      id: site.id, revision: site.revision, chatId: pending.chat.id, customerName: "24 horas", channel: "site_chat",
      status: "scheduled", dueAt: site.dueAt, reason: null, canCancel: true,
    });
    const passes = await Promise.all([runScheduledCommercialFollowUpPass(), runScheduledCommercialFollowUpPass()]);
    assert.equal(passes.reduce((total, pass) => total + pass.sent, 0), 1);
    assert.equal((await job(site.id).get()).get("status"), "sent");
    assert.equal((await job(future.id).get()).get("status"), "scheduled");
    assert.equal(await outgoingCount(pending.chat.id), 1);
    assert.equal((await runScheduledCommercialFollowUpPass()).sent, 0);
    assert.equal(await outgoingCount(pending.chat.id), 1);

    const cancelled = await fixture("Cancelado");
    const abandoned = await schedule(cancelled);
    assert.equal((await cancelled.cancel(abandoned.id)).status, 200);
    assert.equal((await job(abandoned.id).get()).get("status"), "cancelled");
    assert.equal(await outgoingCount(cancelled.chat.id), 0);

    const answered = await fixture("Cliente respondeu");
    const stale = await schedule(answered);
    await answered.chat.update({lastClientMessageAt: new Date()});
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    assert.equal((await job(stale.id).get()).get("status"), "cancelled");
    assert.equal(await outgoingCount(answered.chat.id), 0);

    const anotherChannel = await fixture("Resposta em outra conversa");
    const otherSchedule = await schedule(anotherChannel);
    await adminDb.collection("chats").doc(anotherChannel.chat.id + "_other").set({tenantId, leadId: anotherChannel.lead.id,
      channel: "site_chat", status: "open", lastClientMessageAt: new Date()});
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    assert.equal((await job(otherSchedule.id).get()).get("status"), "cancelled");
    assert.equal(await outgoingCount(anotherChannel.chat.id), 0);

    const earlyReply = await fixture("Cliente voltou antes do prazo", false, true, 2);
    const earlySchedule = await schedule(earlyReply, 48);
    const instagram = adminDb.collection("chats").doc(earlyReply.chat.id + "_instagram");
    await instagram.set({tenantId, leadId: earlyReply.lead.id, channel: "instagram", channelId, status: "open"});
    const projectReply = (occurredAtMs: number) => projectInboundChat({
      tenantId, chatId: instagram.id, channel: "instagram", channelId, text: "Podemos retomar a proposta?",
      incomingOccurredAtMs: occurredAtMs,
    }, () => ({lastClientMessageAt: new Date(occurredAtMs)}));
    await projectReply(earlyReply.agentAt.getTime() - 10_000);
    assert.equal((await job(earlySchedule.id).get()).get("status"), "scheduled");
    const receivedAt = Date.now();
    assert.ok(receivedAt < Date.parse(earlySchedule.dueAt));
    await projectReply(receivedAt);
    const cancelledByReply = await job(earlySchedule.id).get();
    assert.equal(cancelledByReply.get("status"), "cancelled");
    assert.match(cancelledByReply.get("endReason"), /O cliente respondeu/);
    await projectReply(receivedAt);
    assert.ok(cancelledByReply.updateTime!.isEqual((await job(earlySchedule.id).get()).updateTime!));
    const historyEntry = (await list("view=history")).data.items.find(item => item.id === earlySchedule.id);
    assert.equal(historyEntry?.status, "cancelled");
    assert.match(historyEntry?.reason || "", /O cliente respondeu/);
    assert.equal(await outgoingCount(earlyReply.chat.id), 0);

    const oldChannel = await fixture("Resposta da equipe em outra conversa");
    const oldSchedule = await schedule(oldChannel);
    await adminDb.collection("chats").doc(oldChannel.chat.id + "_other").set({
      tenantId, leadId: oldChannel.lead.id, channel: "site_chat", status: "open", lastAgentMessageAt: new Date(),
    });
    const outdatedPreview = await (await oldChannel.get()).json();
    assert.equal(outdatedPreview.channel, null);
    assert.match(outdatedPreview.reason, /mensagem mais recente/);
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1, "Newer team reply should replace the outdated plan");
    assert.match((await job(oldSchedule.id).get()).get("endReason"), /mensagem mais recente/);
    assert.equal(await outgoingCount(oldChannel.chat.id), 0);

    const duplicateSite = await fixture("Mesmo cliente pelo site", false, true, 2);
    const duplicateWhatsapp = await fixture("Mesmo cliente pelo WhatsApp", true, true, 2);
    const sharedInboundAt = new Date(duplicateSite.agentAt.getTime() - 60_000);
    await duplicateSite.lead.update({telefone: phone, whatsappCampaignConsent: {allowed: true, phone}});
    await duplicateWhatsapp.chat.update({
      leadId: duplicateSite.lead.id, lastAgentMessageAt: duplicateSite.agentAt,
      lastClientMessageAt: sharedInboundAt, lastInboundOccurredAtMs: sharedInboundAt.getTime(),
    });
    const duplicateSaves = await Promise.all([duplicateSite.post(24), duplicateWhatsapp.post(24)]);
    assert.deepEqual(duplicateSaves.map(response => response.status).sort(), [200, 409]);
    const conflict = duplicateSaves.find(response => response.status === 409)!;
    assert.match((await conflict.json()).error, /Já existe um retorno programado para esta oportunidade/);
    const savedIndex = duplicateSaves.findIndex(response => response.status === 200);
    const winningSchedule = (await duplicateSaves[savedIndex].json()).schedule;
    const winner = [duplicateSite, duplicateWhatsapp][savedIndex];
    const duplicatePreview = await (await [duplicateSite, duplicateWhatsapp][1 - savedIndex].get()).json();
    assert.equal(duplicatePreview.channel, null);
    assert.match(duplicatePreview.reason, /Já existe um retorno programado para esta oportunidade/);
    assert.equal((await winner.cancel(winningSchedule.id, winningSchedule.revision)).status, 200);

    const denied = await fixture("Sem aceite", true, false);
    assert.equal((await denied.post(24)).status, 409);

    const channel = adminDb.collection("tenant_channels").doc(channelId);
    const disconnected = await fixture("Desconectado depois de programar", true);
    const disconnectedSchedule = await schedule(disconnected);
    await channel.update({status: "inactive", connectionStatus: "disconnected"});
    const disconnectedRead = await disconnected.get();
    assert.equal(disconnectedRead.status, 200);
    const disconnectedData = await disconnectedRead.json();
    assert.equal(disconnectedData.schedule.id, disconnectedSchedule.id);
    assert.equal(disconnectedData.schedule.canCancelBeforeDelivery, true);
    assert.equal(disconnectedData.connectionRequired, true);
    assert.equal(disconnectedData.channel, null);
    assert.match(disconnectedData.reason, /canal está desconectado/);
    const disconnectedAgenda = await list();
    const disconnectedEntry = disconnectedAgenda.data.items.find(item => item.id === disconnectedSchedule.id);
    assert.equal(disconnectedEntry?.canCancel, true);
    assert.equal(disconnectedEntry?.reason, "O WhatsApp está desconectado.");
    assert.equal((await disconnected.post(24)).status, 409);
    assert.equal((await disconnected.cancel(disconnectedSchedule.id, disconnectedSchedule.revision)).status, 200);
    await channel.update({status: "active", connectionStatus: "ready"});
    assert.equal((await runScheduledCommercialFollowUpPass()).sent, 0);
    assert.equal((await job(disconnectedSchedule.id).get()).get("status"), "cancelled");
    assert.equal(await outgoingCount(disconnected.chat.id), 0);

    const credentialsRevoked = await fixture("Credencial expirada antes da entrega", true);
    const guardedConnection = await schedule(credentialsRevoked);
    changeChannelOnTemplateRead = () => channel.update({connectionStatus: "reauth_required"});
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    const stoppedBeforeProvider = await job(guardedConnection.id).get();
    assert.equal(stoppedBeforeProvider.get("status"), "cancelled");
    assert.match(stoppedBeforeProvider.get("endReason"), /canal está desconectado/);
    assert.equal((await channel.get()).get("status"), "active");
    assert.equal((await channel.get()).get("connectionStatus"), "reauth_required");
    assert.equal((await credentialsRevoked.post(24)).status, 409);
    assert.equal(sent.length, 0);
    await channel.update({connectionStatus: "ready"});

    async function replaceSameChannel() {
      const before = await channel.get();
      await channel.delete();
      await channel.set(before.data()!);
      assert.notEqual(observationSnapshotVersion((await channel.get()).createTime), observationSnapshotVersion(before.createTime));
    }
    const whileProgramming = await fixture("Canal trocado durante a programação", true);
    changeChannelOnTemplateRead = replaceSameChannel;
    const rejected = await whileProgramming.post(24);
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json()).error, /conexão do WhatsApp mudou/);
    assert.equal((await whileProgramming.chat.get()).get("commercialFollowUpId"), undefined);

    const replaced = await fixture("Canal cadastrado de novo", true);
    const legacyReplaced = await fixture("Retorno antigo no canal recriado", true);
    const oldChannelJob = await schedule(replaced);
    const legacyJob = await schedule(legacyReplaced);
    await job(legacyJob.id).update({channelGeneration: FieldValue.delete()});
    const generationBeforeReplacement = (await job(oldChannelJob.id).get()).get("channelGeneration");
    assert.equal(generationBeforeReplacement, observationSnapshotVersion((await channel.get()).createTime));
    await replaceSameChannel();
    const replacedData = await (await replaced.get()).json();
    assert.equal(replacedData.schedule.id, oldChannelJob.id);
    assert.equal(replacedData.schedule.canCancelBeforeDelivery, true);
    assert.match(replacedData.reason, /conexão do WhatsApp mudou/);
    assert.equal((await replaced.post(24)).status, 409, "A replay cannot authorize the replaced channel");
    const replacedAgenda = (await list()).data.items;
    for (const id of [oldChannelJob.id, legacyJob.id]) {
      assert.match(replacedAgenda.find(item => item.id === id)?.reason ?? "", /conexão do WhatsApp mudou/);
    }
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 2);
    for (const fixtureCase of [replaced, legacyReplaced]) assert.equal(await outgoingCount(fixtureCase.chat.id), 0);
    assert.equal((await job(oldChannelJob.id).get()).get("status"), "cancelled");
    assert.equal((await job(legacyJob.id).get()).get("status"), "cancelled");
    const renewed = await schedule(replaced, 48);
    assert.equal(renewed.id, oldChannelJob.id);
    assert.notEqual(renewed.revision, oldChannelJob.revision);
    assert.equal((await job(renewed.id).get()).get("channelGeneration"), observationSnapshotVersion((await channel.get()).createTime));
    assert.equal((await replaced.cancel(renewed.id, renewed.revision)).status, 200);

    const replacedInFlight = await fixture("Canal recriado depois de enfileirar", true);
    const inFlight = await schedule(replacedInFlight);
    changeChannelOnTemplateRead = replaceSameChannel;
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    const stoppedBeforeDelivery = await job(inFlight.id).get();
    assert.equal(stoppedBeforeDelivery.get("status"), "cancelled");
    assert.match(stoppedBeforeDelivery.get("endReason"), /conexão do WhatsApp mudou/);
    const stoppedOutbound = await adminDb.collection("chat_outbound_jobs").doc(stoppedBeforeDelivery.get("outboundJobId")).get();
    assert.equal(stoppedOutbound.get("status"), "dead_letter");
    assert.equal(stoppedOutbound.get("providerAttemptStartedAt"), undefined);
    assert.equal(sent.length, 0);

    const whatsapp = await fixture("Canal oficial", true, true, 49);
    const listed = await whatsapp.get();
    assert.equal(((await listed.json()).templates)[0]?.id, templateId);
    const approved = await schedule(whatsapp, 48);
    await job(approved.id).update({channelGeneration: FieldValue.delete()});
    await channel.update({accessToken: "qa-only-rotated-token"});
    assert.equal((await runScheduledCommercialFollowUpPass()).sent, 1);
    assert.equal((await job(approved.id).get()).get("status"), "sent");
    assert.equal(sent.length, 1);

    const race = await fixture("Resposta antes do provedor", true);
    const guarded = await schedule(race);
    inboundOnTemplateRead = race.chat;
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    assert.equal((await job(guarded.id).get()).get("status"), "cancelled");
    assert.equal(sent.length, 1);

    const crossChannelRace = await fixture("Equipe escreveu pelo site antes da entrega no WhatsApp", true);
    const staleWhatsApp = await schedule(crossChannelRace);
    changeChannelOnTemplateRead = () => adminDb.collection("chats").doc(crossChannelRace.chat.id + "_site").set({
      tenantId, leadId: crossChannelRace.lead.id, channel: "site_chat", status: "open", lastAgentMessageAt: new Date(),
    });
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    const staleReceipt = await job(staleWhatsApp.id).get();
    assert.match(staleReceipt.get("endReason"), /mensagem mais recente/);
    const staleOutbound = await adminDb.collection("chat_outbound_jobs").doc(staleReceipt.get("outboundJobId")).get();
    assert.equal(staleOutbound.get("providerAttemptStartedAt"), undefined);
    assert.equal(sent.length, 1);

    const revoked = await fixture("Modelo revogado", true);
    const invalid = await schedule(revoked);
    templateStatus = "REJECTED";
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    assert.equal((await job(invalid.id).get()).get("status"), "cancelled");
    assert.equal(sent.length, 1);

    templateStatus = "APPROVED";
    const uncertain = await fixture("Resposta do provedor perdida", true);
    const receiptPending = await schedule(uncertain);
    loseSendReceipt = true;
    assert.equal((await runScheduledCommercialFollowUpPass()).attention, 1);
    assert.equal((await job(receiptPending.id).get()).get("status"), "attention");
    await runScheduledCommercialFollowUpPass();
    assert.equal(await outgoingCount(uncertain.chat.id), 1);
    assert.equal(sent.length, 2);

    const attention = await list();
    assert.deepEqual(attention.data.items.map(item => [item.id, item.status, item.canCancel]), [
      [receiptPending.id, "attention", false],
      [future.id, "scheduled", true],
    ]);
    const history = await list("view=history");
    assert.equal(history.status, 200, JSON.stringify(history.data));
    assert.deepEqual(new Set(history.data.items.filter(item => item.status === "sent").map(item => item.id)), new Set([site.id, approved.id]));
    assert.equal(history.data.items.find(item => item.id === abandoned.id)?.reason, "Cancelado pela equipe.");
    assert.ok(history.data.items.every(item => !item.canCancel));
    const replacement = await schedule(cancelled, 48);
    assert.equal(replacement.id, abandoned.id);
    assert.notEqual(replacement.revision, abandoned.revision);
    assert.equal((await cancelled.cancel(abandoned.id, abandoned.revision)).status, 409);
    assert.equal((await job(replacement.id).get()).get("status"), "scheduled");
    assert.equal((await cancelled.cancel(replacement.id, replacement.revision)).status, 200);
    assert.equal((await list("", {})).status, 401);
    assert.equal((await list("view=something")).status, 400);
    assert.equal((await list("cursor=invalid")).status, 400);
    assert.equal((await list("", headers, tenantId + "_second")).status, 403);

    // During reconciliation, a durable provider receipt is stronger than the
    // previous scheduler projection. A receipt for another message is ignored.
    const receiptRow = await job(receiptPending.id).get();
    const receipt = adminDb.collection("chat_outbound_jobs").doc(receiptRow.get("outboundJobId"));
    await receipt.update({status: "completed", messageId: "wrong-message"});
    assert.equal((await list()).data.items[0].status, "attention");
    await receipt.update({messageId: receiptRow.get("outboundMessageId")});
    assert.equal((await list()).data.items.some(item => item.id === receiptPending.id), false);
    assert.equal((await list("view=history")).data.items.find(item => item.id === receiptPending.id)?.status, "sent");
    assert.equal((await (await uncertain.get()).json()).schedule.status, "sent");

    async function member(role: "client_agent" | "client_viewer") {
      const userId = tenantId + "_" + role;
      const memberEmail = userId + "@qa.invalid";
      users.push(userId);
      await adminAuth.createUser({uid: userId, email: memberEmail, password, emailVerified: true});
      await Promise.all([
        adminDb.collection("users").doc(userId).set({tenantId, uid: userId, role, status: "active"}),
        adminDb.collection("tenant_users").doc(tenantId + "_" + userId).set({tenantId, userId, role, status: "active"}),
      ]);
      const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({email: memberEmail, password, returnSecureToken: true}),
      });
      assert.ok(response.ok);
      return {userId, headers: {authorization: "Bearer " + (await response.json()).idToken}};
    }
    const seller = await member("client_agent");
    const viewer = await member("client_viewer");
    await later.chat.update({ownerId: seller.userId});
    assert.equal((await list("", seller.headers)).data.items.length, 0, "The chat owner still needs lead access");
    const inaccessibleMessage = await GET(new Request("http://localhost/scheduled", {headers: seller.headers}),
      {params: Promise.resolve({tenantId, chatId: later.chat.id})});
    assert.equal(inaccessibleMessage.status, 403);
    const deleteAs = (requestHeaders: HeadersInit) => DELETE(
      new Request("http://localhost/scheduled?id=" + future.id, {headers: requestHeaders, method: "DELETE"}),
      {params: Promise.resolve({tenantId, chatId: later.chat.id})},
    );
    assert.equal((await deleteAs(seller.headers)).status, 403);
    await later.lead.update({ownerId: seller.userId});
    assert.equal((await list("", seller.headers)).data.items[0]?.canCancel, true);
    assert.equal((await list("", viewer.headers)).data.items.length, 0);
    await Promise.all([later.lead.update({ownerId: viewer.userId}), later.chat.update({ownerId: viewer.userId})]);
    const viewOnly = await list("", viewer.headers);
    assert.equal(viewOnly.status, 200);
    assert.equal(viewOnly.data.items[0]?.id, future.id);
    assert.equal(viewOnly.data.items[0]?.canCancel, false);
    assert.equal((await deleteAs(viewer.headers)).status, 403);
    await Promise.all([later.lead.update({ownerId: seller.userId}), later.chat.update({ownerId: seller.userId})]);

    await Promise.all([
      uncertain.lead.update({ownerId: seller.userId}),
      uncertain.chat.update({ownerId: seller.userId, channelScope: "shared"}),
      adminDb.collection("tenant_channels").doc(channelId).update({channelScope: "personal", ownerUserId: uid}),
    ]);
    assert.deepEqual((await list("", seller.headers)).data.items.map(item => item.id), [future.id]);
    await channel.update({status: "inactive", connectionStatus: "disconnected"});
    const privateConversation = {params: Promise.resolve({tenantId, chatId: uncertain.chat.id})};
    assert.equal((await GET(new Request("http://localhost/scheduled", {headers: seller.headers}), privateConversation)).status, 403);
    assert.equal((await DELETE(new Request("http://localhost/scheduled?id=" + receiptPending.id,
      {method: "DELETE", headers: seller.headers}), privateConversation)).status, 403);
    await channel.update({status: "active", connectionStatus: "ready"});

    const cancelledDoc = await job(abandoned.id).get();
    const batch = adminDb.batch();
    // All 26 earlier slots share one timestamp, exercising the document-ID
    // tie break even when the first page has no accessible results.
    for (let i = 0; i < 26; i++) {
      const id = createHash("sha256").update(tenantId + "/page/" + i).digest("hex");
      batch.set(job(id), {...cancelledDoc.data(), status: "scheduled", requestedFor: new Date(1000), endReason: null});
    }
    await batch.commit();
    const pageOne = await list("", seller.headers);
    assert.equal(pageOne.status, 200, JSON.stringify(pageOne.data));
    assert.deepEqual(pageOne.data.items, []);
    const cursor = pageOne.data.nextCursor;
    assert.ok(cursor);
    assert.match(cursor, /^[a-f0-9]{64}$/);
    // Status changes must not invalidate the saved pagination boundary.
    await job(cursor).update({status: "cancelled"});
    const pageTwo = await list("cursor=" + cursor, seller.headers);
    assert.equal(pageTwo.status, 200, JSON.stringify(pageTwo.data));
    assert.deepEqual(pageTwo.data.items.map(item => item.id), [future.id]);
    assert.equal(pageTwo.data.nextCursor, null);
    assert.equal((await deleteAs(seller.headers)).status, 200);
    assert.equal((await deleteAs(seller.headers)).status, 200);
    assert.equal((await list("view=history", seller.headers)).data.items.find(item => item.id === future.id)?.status, "cancelled");
    assert.equal(await outgoingCount(later.chat.id), 0);

    // Reusing a chat ID must not transfer its scheduled-message history.
    const formerChat = (await later.chat.get()).data();
    const originalGeneration = observationSnapshotVersion((await later.chat.get()).createTime);
    await later.chat.delete();
    await later.chat.set(formerChat!);
    assert.notEqual(observationSnapshotVersion((await later.chat.get()).createTime), originalGeneration);
    assert.equal((await list("view=history", seller.headers)).data.items.some(item => item.id === future.id), false);
    assert.equal((await deleteAs(seller.headers)).status, 409);
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await Promise.all(users.map(userId => adminAuth.deleteUser(userId).catch(() => undefined)));
    await adminDb.terminate();
  }
});
