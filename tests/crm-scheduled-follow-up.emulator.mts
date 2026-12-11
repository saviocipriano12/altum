import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";

test("authenticated follow-ups wait for silence, deliver once and stop for a new reply or cancellation", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d{1,5}$/);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  Object.assign(process.env, {FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
    FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_PRIVATE_KEY: "", FIREBASE_CLIENT_EMAIL: "", GOOGLE_APPLICATION_CREDENTIALS: ""});
  const {adminDb, adminAuth} = await import("../app/lib/server/firebase-admin");
  const {GET, POST, DELETE} = await import("../app/api/tenant/[tenantId]/chats/[chatId]/scheduled-follow-up/route");
  const {runScheduledCommercialFollowUpPass} = await import("../lib/server/crm/scheduled-follow-up");
  const tenantId = "qa_follow_up_" + randomUUID().replaceAll("-", "");
  const uid = tenantId + "_owner", email = uid + "@qa.invalid", password = randomUUID() + "Aa!1";
  const channelId = tenantId + "_channel", phone = "5511000000102", templateId = "qa-return-template";
  const templateText = "Oi! Se ainda fizer sentido, podemos retomar seu atendimento por aqui.";
  const sent: unknown[] = [];
  let inboundOnTemplateRead: FirebaseFirestore.DocumentReference | null = null;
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
        cancel: (id: string) => DELETE(new Request("http://localhost/scheduled?id=" + id, {headers, method: "DELETE"}), params)};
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

    const pending = await fixture("24 horas");
    const [site, replay] = await Promise.all([schedule(pending), schedule(pending)]);
    assert.equal(replay.id, site.id);
    assert.equal(await outgoingCount(pending.chat.id), 0);
    assert.equal((await pending.chat.get()).get("lastAgentMessageAt").toMillis(), pending.agentAt.getTime());
    await pending.message.update({deliveryStatus: "read"});
    const later = await fixture("48 horas");
    const future = await schedule(later, 48);
    assert.equal(Date.parse(future.dueAt), later.agentAt.getTime() + 48 * 3_600_000);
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

    const denied = await fixture("Sem aceite", true, false);
    assert.equal((await denied.post(24)).status, 409);
    const whatsapp = await fixture("Canal oficial", true, true, 49);
    const listed = await whatsapp.get();
    assert.equal(((await listed.json()).templates)[0]?.id, templateId);
    const approved = await schedule(whatsapp, 48);
    assert.equal((await runScheduledCommercialFollowUpPass()).sent, 1);
    assert.equal((await job(approved.id).get()).get("status"), "sent");
    assert.equal(sent.length, 1);

    const race = await fixture("Resposta antes do provedor", true);
    const guarded = await schedule(race);
    inboundOnTemplateRead = race.chat;
    assert.equal((await runScheduledCommercialFollowUpPass()).cancelled, 1);
    assert.equal((await job(guarded.id).get()).get("status"), "cancelled");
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
  } finally {
    globalThis.fetch = originalFetch;
    for (const collection of await adminDb.listCollections()) {
      for (const row of (await collection.where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
    }
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await adminDb.terminate();
  }
});
