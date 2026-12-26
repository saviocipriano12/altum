import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir } from "node:fs/promises";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { pauseForAiHandoff, deliverAiHandoffAcknowledgement, deliverAiHandoffAlert, HandoffAlertPendingError, HandoffPauseConflictError } = await import("../lib/server/ai/handoff-delivery.ts");
const { deliverAiConversationText } = await import("../lib/server/ai/text-delivery.ts");
const { processChatOutboundJobs, queueTenantHandoffAcknowledgement } = await import("../lib/server/chat-outbound.ts");
const { getChatStateDocId } = await import("../lib/server/ai/agent.ts");
const { getConversationTurnDocId } = await import("../lib/server/ai/turn-coordinator.ts");
const tenantId = `qa_handoff_${Date.now()}`, whatsappChannelId = `${tenantId}_whatsapp`;
const originalFetch = globalThis.fetch;
let alerts = 0, acknowledgements = 0, loseAlert = false, loseAck = false, omitAckId = false;
globalThis.fetch = async (url, options) => {
  const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
  if (["127.0.0.1", "localhost"].includes(target.hostname)) return originalFetch(url, options);
  assert.equal(target.hostname, "graph.facebook.com");
  const payload = JSON.parse(String(options?.body));
  if (target.pathname.endsWith("/qa-handoff-number/messages")) {
    assert.equal(payload.type, "text");
    if (payload.to === "5511000000071" || payload.to === "5511000000072") {
      const working = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("status", "==", "processing").get();
      const job = working.docs.find(row => row.data().kind === "handoff_alert" && row.data().recipientPhone === payload.to);
      assert.ok(job?.data().providerAttemptStartedAt); assert.equal(job.data().messageId, null);
      alerts++; if (loseAlert && payload.to === "5511000000071") throw new Error("simulated lost internal alert acknowledgement");
    } else { assert.equal(payload.to, "5511000000070"); acknowledgements++; if (loseAck) throw new Error("simulated lost lead acknowledgement"); }
    return Response.json({ messages: omitAckId && payload.to === "5511000000070" ? [] : [{ id: `wamid.qa-handoff-${alerts}-${acknowledgements}` }] });
  }
  assert.match(target.pathname, /\/me\/messages$/); assert.equal(payload.recipient.id, "qa-lead-recipient");
  acknowledgements++; if (loseAck) throw new Error("simulated lost social handoff acknowledgement");
  return Response.json({ message_id: `mid.qa-handoff-${acknowledgements}` });
};
await adminDb.collection("tenant_channels").doc(whatsappChannelId).set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active", phoneNumberId: "qa-handoff-number", accessToken: "qa-only" });
async function fixture(name: string, channel: "whatsapp" | "instagram" | "messenger" | "site_chat" = "whatsapp") {
  const chatId = `${tenantId}_${name}`, channelId = channel === "whatsapp" ? whatsappChannelId : `${tenantId}_${channel}`;
  if (["instagram", "messenger"].includes(channel)) await adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: channel, status: "active", accessToken: `qa-${channel}`, externalAccountId: `qa-account-${channel}` });
  await adminDb.collection("chats").doc(chatId).set({ tenantId, channel, channelId, channelExternalAccountId: `qa-account-${channel}`,
    contactExternalId: "qa-lead-recipient", contactPhone: "5511000000070", lastClientMessageAt: new Date(), lastMessage: "Original", assignedTo: "qa-human-owner" });
  const stateRef = adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chatId));
  await stateRef.set({ tenantId, chatId, aiEnabled: true, humanOwnerUserId: null });
  await adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, chatId)).set({ tenantId, chatId, latestMessageId: "qa-source-001" });
  return { tenantId, chatId, sourceMessageId: "qa-source-001", text: "Registrei seu pedido para atendimento humano.", agentName: "Assistente QA", stateRef };
}
const pending = /entrega ainda nao foi confirmada/;
after(async () => {
  globalThis.fetch = originalFetch;
  for (const collection of ["messages", "chats", "chat_state", "chat_outbound_jobs", "chat_outbound_locks", "tenant_channels", "ai_conversation_turns", "ai_conversation_turns_v2", "crm_observation_jobs"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get(); await Promise.all(rows.docs.map(row => row.ref.delete()));
  }
  await adminDb.terminate();
});
test("one scoped acknowledgement is permitted under its own handoff pause, without unpausing or duplicating the system notice", async () => {
  const input = await fixture("owned"); const authorization = await pauseForAiHandoff(input); assert.ok(authorization);
  assert.deepEqual(await pauseForAiHandoff(input), authorization);
  const before = acknowledgements;
  const first = await deliverAiHandoffAcknowledgement({ ...input, authorization });
  assert.equal((await deliverAiHandoffAcknowledgement({ ...input, authorization })).messageId, first.messageId); assert.equal(acknowledgements, before + 1);
  const state = (await input.stateRef.get()).data()!; assert.equal(state.aiEnabled, false); assert.equal(state.humanOwnerUserId, "qa-human-owner");
  assert.equal(state.handoffPauseToken, authorization.token); assert.equal(state.pausedUntil.toMillis(), authorization.pausedUntilMs);
  const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get();
  assert.equal(messages.size, 2); assert.equal(messages.docs.filter(row => row.data().sender === "system").length, 1);
  assert.equal((await adminDb.collection("chats").doc(input.chatId).get()).data()?.lastMessage, input.text);
  await assert.rejects(deliverAiConversationText({ ...input, slot: "primary", text: "Resposta normal bloqueada" }), pending);
  await assert.rejects(deliverAiConversationText({ ...input, slot: "primary", handoffAckAuthorization: authorization }), /restrita/);
});

test("a verified customer audio requesting a callback creates one internal CRM task at the local time", async () => {
  const input = await fixture("customer_callback", "site_chat");
  const leadId = input.chatId + "_lead";
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const { inboundSourceProof } = await import("../lib/server/ai/inbound-enrichment-source.ts");
  const previousSettings = await adminDb.collection("tenant_settings").doc(tenantId).get();
  try {
    await Promise.all([
      adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" }),
      adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { ai: true, crm: true, inbox: true } }),
      previousSettings.ref.set({ tenantId, timezone: "America/Porto_Velho", ai: {
        enabled: true, assistantRole: "sales", provider: "altum_rules", preferredProviders: ["altum_rules"],
        businessSummary: "Empresa fictícia de atendimento comercial", objective: "Orientar o cliente na contratação.",
        handoffNotifyEnabled: false, voiceReplyEnabled: false, autonomyMode: "autonomous",
        operatingProfile: { autonomyMode: "autonomous", preferredProviders: ["altum_rules"] },
      } }),
      adminDb.collection("leads").doc(leadId).set({ tenantId, nome: "Contato fictício", status: "novo" }),
      adminDb.collection("chats").doc(input.chatId).update({ leadId }),
    ]);
    const receivedAt = Date.now();
    const companyTomorrow = new Date(receivedAt + 20 * 3_600_000).toISOString().slice(0, 10);
    const expected = new Date(companyTomorrow + "T19:30:00.000Z");
    const inbound = adminDb.collection("messages").doc(input.chatId + "_source");
    const transcript = "Pode me chamar amanhã às 15h30?";
    await inbound.set({ tenantId, leadId, chatId: input.chatId, sender: "client", text: "[Áudio recebido]",
      type: "audio", channel: "site_chat", createdAt: new Date(receivedAt) });
    const source = await inbound.get();
    await inbound.update({ aiNormalizedText: transcript, aiMultimodalSummary: "Audio transcrito: " + transcript,
      aiMediaWriteToken: source.id + "_fixture", aiMediaSourceProof: inboundSourceProof(source.data()!, source.createTime!) });
    const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId: input.chatId, messageId: inbound.id, dedupeKey: inbound.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(jobId))?.ok, true);
    const tasks = adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId);
    const saved = await tasks.get();
    const replies = await adminDb.collection("messages").where("tenantId", "==", tenantId)
      .where("chatId", "==", input.chatId).where("sender", "==", "agent").get();
    assert.equal(replies.size, 1);
    assert.match(replies.docs[0].get("text"), /horário que você pediu/);
    assert.equal(saved.size, 1, saved.docs.map((doc) => doc.get("reasonCode")).join(", "));
    assert.equal(saved.docs[0].get("type"), "follow_up");
    assert.equal(saved.docs[0].get("reasonCode"), "customer_requested_callback");
    assert.equal(saved.docs[0].get("sourceMessageId"), inbound.id);
    assert.equal(saved.docs[0].get("dueAt").toDate().toISOString(), expected.toISOString());
    await processAiJobNow(jobId);
    assert.equal((await tasks.get()).size, 1);
    assert.equal((await input.stateRef.get()).get("aiEnabled"), true);
  } finally {
    if (previousSettings.exists) await previousSettings.ref.set(previousSettings.data()!);
    else await previousSettings.ref.delete();
  }
});
test("human takeover/resume, changed owner/deadline or newer source revoke an acknowledgement queued behind another operation", async () => {
  for (const mode of ["takeover", "resume", "owner", "deadline", "source"] as const) {
    const input = await fixture(mode), authorization = await pauseForAiHandoff(input); assert.ok(authorization); const before = acknowledgements;
    const predecessorId = `${input.chatId}_predecessor`;
    await adminDb.collection("chat_outbound_jobs").doc(predecessorId).set({ tenantId, chatId: input.chatId, status: "ready" });
    await adminDb.collection("chats").doc(input.chatId).update({ outboundTailJobId: predecessorId });
    await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorization }), pending);
    const rows = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get();
    const ack = rows.docs.find(row => row.id !== predecessorId)!;
    if (mode === "takeover") await input.stateRef.update({ updatedBy: "qa-human", pauseReason: "human_takeover" });
    if (mode === "resume") await input.stateRef.update({ updatedBy: "qa-human", aiEnabled: true, pausedUntil: null, pauseReason: null });
    if (mode === "owner") await input.stateRef.update({ humanOwnerUserId: "qa-other-human" });
    if (mode === "deadline") await input.stateRef.update({ pausedUntil: new Date(authorization.pausedUntilMs + 60000) });
    if (mode === "source") await adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, input.chatId)).update({ latestMessageId: "qa-source-newer" });
    assert.equal(await pauseForAiHandoff(input), null, mode);
    await adminDb.collection("chat_outbound_jobs").doc(predecessorId).update({ status: "completed" });
    assert.equal((await processChatOutboundJobs({ jobId: ack.id })).results[0]?.status, "dead_letter"); assert.equal(acknowledgements, before);
  }
});
test("preexisting manual pause is never replaced to force a handoff acknowledgement", async () => {
  const input = await fixture("manual"); await input.stateRef.update({ aiEnabled: false, pauseReason: "manual_pause", updatedBy: "qa-human", pausedUntil: new Date(Date.now() + 60000) });
  const before = (await input.stateRef.get()).data(); assert.equal(await pauseForAiHandoff(input), null); assert.deepEqual((await input.stateRef.get()).data(), before);
  await assert.rejects(queueTenantHandoffAcknowledgement(input), HandoffPauseConflictError);
  assert.deepEqual((await input.stateRef.get()).data(), before);
});
test("production handoff accepts pause, message and task atomically and concurrent callers reuse the winning authorization", async () => {
  const input = await fixture("atomic"), before = acknowledgements;
  const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => deliverAiHandoffAcknowledgement({ ...input, authorizePause: true })));
  assert.ok(attempts.some(row => row.status === "fulfilled"));
  for (const row of attempts) if (row.status === "rejected") assert.match(String(row.reason?.message), pending);
  const sent = await deliverAiHandoffAcknowledgement({ ...input, authorizePause: true }); assert.equal(acknowledgements, before + 1);
  const job = (await adminDb.collection("chat_outbound_jobs").doc(sent.jobId).get()).data()!, state = (await input.stateRef.get()).data()!;
  assert.equal(state.aiEnabled, false); assert.deepEqual(state.handoffAckAuthorization, job.handoffAckAuthorization);
  assert.equal(state.handoffPauseToken, job.handoffAckAuthorization.token);
  await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorizePause: true, text: "Changed" }), /outro conteudo/);
});
test("an uncommitted handoff batch leaves neither a paused assistant nor a phantom acknowledgement", async () => {
  const input = await fixture("atomic_failure"), original = adminDb.batch.bind(adminDb);
  const hook = mock.method(adminDb, "batch", () => { const batch = original(); batch.commit = async () => { throw new Error("simulated uncommitted handoff batch"); }; return batch; });
  try { await assert.rejects(queueTenantHandoffAcknowledgement(input), /uncommitted/); } finally { hook.mock.restore(); }
  assert.equal((await input.stateRef.get()).data()?.aiEnabled, true);
  assert.equal((await input.stateRef.get()).data()?.handoffPauseToken, undefined);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get()).size, 0);
  assert.equal((await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get()).size, 0);
  await deliverAiHandoffAcknowledgement({ ...input, authorizePause: true });
});
test("human pause racing the atomic commit invalidates the whole acknowledgement and preserves manual control", async () => {
  const input = await fixture("atomic_manual_race"), original = adminDb.batch.bind(adminDb); let intervened = false; const failures: number[] = [];
  const hook = mock.method(adminDb, "batch", () => {
    const batch = original(), commit = batch.commit.bind(batch);
    batch.commit = async () => {
      if (!intervened) { intervened = true; await input.stateRef.update({ aiEnabled: false, pauseReason: "manual_pause", updatedBy: "qa-human" }); }
      try { return await commit(); } catch (error) { failures.push(Number((error as { code?: number }).code)); throw error; }
    }; return batch;
  });
  try { await assert.rejects(queueTenantHandoffAcknowledgement(input), HandoffPauseConflictError); } finally { hook.mock.restore(); }
  assert.ok(failures.includes(9), "the actual Firestore version precondition must reject the batch");
  assert.equal((await input.stateRef.get()).data()?.updatedBy, "qa-human");
  assert.equal((await input.stateRef.get()).data()?.handoffPauseToken, undefined);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get()).size, 0);
});
test("Instagram, Messenger and site handoff confirmations retain the existing channel and a single message", async () => {
  for (const channel of ["instagram", "messenger", "site_chat"] as const) {
    const input = await fixture(channel, channel), authorization = await pauseForAiHandoff(input); assert.ok(authorization);
    const before = acknowledgements, first = await deliverAiHandoffAcknowledgement({ ...input, authorization });
    await deliverAiHandoffAcknowledgement({ ...input, authorization }); assert.equal(acknowledgements, before + (channel === "site_chat" ? 0 : 1));
    assert.equal((await adminDb.collection("messages").doc(first.messageId).get()).data()?.channel, channel);
  }
});
test("responsible alerts are durable and independent, never creating lead messages, CRM observations or a customer outbound dependency", async () => {
  const input = await fixture("alerts"); const before = alerts;
  const request = { ...input, text: "Resumo interno QA", channelId: whatsappChannelId, phoneNumberId: "qa-handoff-number", recipientPhone: "5511000000071" };
  const first = await deliverAiHandoffAlert(request); assert.equal((await deliverAiHandoffAlert(request)).jobId, first.jobId); assert.equal(alerts, before + 1);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get()).size, 0);
  assert.equal((await adminDb.collection("crm_observation_jobs").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get()).size, 0);
  const chat = (await adminDb.collection("chats").doc(input.chatId).get()).data()!; assert.equal(chat.lastMessage, "Original"); assert.equal(chat.outboundTailJobId, undefined); assert.equal(chat.outboundSequence, undefined);
  assert.equal((await input.stateRef.get()).data()?.aiEnabled, true);
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(first.jobId).get()).data()?.messageId, null);
});
test("uncertain alert does not resend or block the customer acknowledgement; other recipients remain independent", async () => {
  const input = await fixture("unknown_alert"), before = alerts;
  const request = { ...input, text: "Resumo interno QA", channelId: whatsappChannelId, phoneNumberId: "qa-handoff-number", recipientPhone: "5511000000071" };
  loseAlert = true;
  try {
    await assert.rejects(deliverAiHandoffAlert(request), HandoffAlertPendingError); await assert.rejects(deliverAiHandoffAlert(request), HandoffAlertPendingError);
    assert.equal(alerts, before + 1); await deliverAiHandoffAlert({ ...request, recipientPhone: "5511000000072" }); assert.equal(alerts, before + 2);
    const authorization = await pauseForAiHandoff(input); assert.ok(authorization);
    await deliverAiHandoffAcknowledgement({ ...input, authorization });
    const jobs = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get();
    assert.equal(jobs.docs.filter(row => row.data().status === "reconciliation_required").length, 1);
    assert.equal(jobs.docs.filter(row => row.data().status === "completed").length, 2);
  } finally { loseAlert = false; }
});
test("lost customer acknowledgement never creates another message or a false completed system notice", async () => {
  const input = await fixture("unknown_ack"), authorization = await pauseForAiHandoff(input), before = acknowledgements; assert.ok(authorization); loseAck = true;
  try {
    await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorization }), pending); await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorization }), pending);
    assert.equal(acknowledgements, before + 1);
    const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).get();
    assert.equal(messages.size, 1); assert.equal(messages.docs[0].data().status, "pending_confirmation");
  } finally { loseAck = false; }
});
test("success without customer message ID is not a completed acknowledgement and cannot be resent", async () => {
  const input = await fixture("missing_id"), before = acknowledgements; omitAckId = true;
  try {
    await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorizePause: true }), pending);
    await assert.rejects(deliverAiHandoffAcknowledgement({ ...input, authorizePause: true }), pending);
    assert.equal(acknowledgements, before + 1);
  } finally { omitAckId = false; }
});

test("original incoming handoff finishes its frozen plan without direct resend or commercial mutation", async () => {
  const input = await fixture("worker_boundary", "site_chat"), sourceMessageId = input.chatId + "_source", leadId = input.chatId + "_lead";
  const { allTenantModules } = await import("../lib/tenant-entitlements.ts");
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  await adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: allTenantModules(true), limits: {} });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true, businessSummary: "Loja ficticia", handoffNotifyEnabled: false, operatingProfile: { autonomyMode: "autonomous", preferredProviders: ["altum_rules"] } } });
  await adminDb.collection("users").doc("qa-human-owner").set({ status: "active", role: "client_owner", name: "Fictitious owner" });
  await adminDb.collection("tenant_users").doc(tenantId + "_qa-human-owner").set({ tenantId, userId: "qa-human-owner", status: "active", role: "client_owner" });
  await adminDb.collection("leads").doc(leadId).set({ tenantId, nome: "Fictitious lead", status: "novo", assignedTo: "qa-human-owner" });
  await adminDb.collection("chats").doc(input.chatId).update({ leadId });
  await adminDb.collection("messages").doc(sourceMessageId).set({ tenantId, chatId: input.chatId, leadId, sender: "client", text: "Quero falar com uma pessoa, por favor.", type: "text", channel: "site_chat", createdAt: new Date() });
  await adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, input.chatId)).update({ latestMessageId: sourceMessageId });
  const before = { state: (await input.stateRef.get()).data(), acknowledgements, alerts };
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: input.chatId, messageId: sourceMessageId, dedupeKey: sourceMessageId, debounceMs: 0 });
  await processAiJobNow(queued.jobId);
  const root = (await adminDb.collection("jobs").doc(queued.jobId).get()).data();
  const tails = await adminDb.collection("jobs").where("tenantId", "==", tenantId).where("messageId", "==", sourceMessageId).where("type", "==", "ai_handler_continuation").get();
  const state = (await input.stateRef.get()).data();
  const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).where("sender", "==", "agent").get();
  assert.equal(root?.status, "done"); assert.equal(tails.size, 1); assert.equal(tails.docs[0].data().status, "done");
  assert.equal(state?.aiEnabled, false); assert.equal(messages.size, 1);
  assert.equal(acknowledgements, before.acknowledgements, "site handoff never calls an external customer provider"); assert.equal(alerts, before.alerts);
  const finalTail = tails.docs[0].data();
  for (const item of Object.values(finalTail.effects) as Array<{ status: string; effect: { kind: string } }>) assert.equal(item.status, ["automation", "runtime", "memory"].includes(item.effect.kind) ? "cancelled" : "done");
  await processAiJobNow(queued.jobId);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId).where("sender", "==", "agent").get()).size, 1);
  if (process.env.L01_EVIDENCE) await mkdir(process.env.L01_EVIDENCE + "/lab", { recursive: true });
  if (process.env.L01_EVIDENCE) await appendFile(process.env.L01_EVIDENCE + "/lab/related-handoff-contract.jsonl", JSON.stringify({ before, after: { root, tail: finalTail, state, messages: messages.docs.map(doc => ({ id: doc.id, ...doc.data() })) }, replayMessageCount: 1, realProviderCalls: 0 }) + "\n");
});

test("a buyer can accept the assistant's sales handoff after 49 hours and the customer acknowledgement follows the recorded task", async t => {
  const input = await fixture("contracting_return", "site_chat");
  const leadId = input.chatId + "_lead";
  const { CLOSING_TEAM_HANDOFF_OFFER } = await import("../lib/server/ai/published-offer.ts");
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const originalKey = process.env.OPENAI_API_KEY;
  const fetchWithoutModel = globalThis.fetch;
  let modelCalls = 0;
  process.env.OPENAI_API_KEY = "fixture-local-only";
  t.after(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) !== "https://api.openai.com/v1/chat/completions") return fetchWithoutModel(url, options);
    modelCalls++;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      decision: "respond", confidence: 0.95, reason: "Cliente quer contratar",
      responseText: "Peça para falar com alguém da equipe para confirmar as condições.",
    }) } }] });
  });
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { ai: true, crm: true, inbox: true } }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: {
      enabled: true, assistantRole: "sales", provider: "openai", preferredProviders: ["openai"],
      businessSummary: "Empresa fictícia de atendimento comercial", objective: "Orientar o cliente na contratação.",
      handoffNotifyEnabled: false, voiceReplyEnabled: false, autonomyMode: "hybrid",
    } }),
    adminDb.collection("users").doc("qa-human-owner").set({ status: "active", role: "client_owner", name: "Fictitious owner" }),
    adminDb.collection("tenant_users").doc(tenantId + "_qa-human-owner").set({ tenantId, userId: "qa-human-owner", status: "active", role: "client_owner" }),
    adminDb.collection("leads").doc(leadId).set({ tenantId, nome: "Contato fictício", status: "novo", assignedTo: "qa-human-owner" }),
    adminDb.collection("chats").doc(input.chatId).update({ leadId }),
  ]);
  const messages = adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", input.chatId);
  const now = Date.now();
  const old = now - 49 * 60 * 60 * 1000;
  const handoffTasks = adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId).where("type", "==", "handoff");
  async function buyerTurn(suffix: string, text: string, createdAt: number) {
    const messageId = input.chatId + "_" + suffix;
    await adminDb.collection("messages").doc(messageId).set({
      tenantId, chatId: input.chatId, leadId, sender: "client", text, channel: "site_chat", type: "text", createdAt: new Date(createdAt),
    });
    const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId: input.chatId, messageId, dedupeKey: messageId, debounceMs: 0 });
    assert.equal((await processAiJobNow(jobId))?.ok, true);
    return jobId;
  }
  await buyerTurn("intent", "Gostei e quero contratar. Qual é o próximo passo?", old);
  const offer = await messages.where("sender", "==", "agent").get();
  assert.equal(modelCalls, 1);
  assert.equal(offer.size, 1);
  assert.equal(offer.docs[0].get("text"), CLOSING_TEAM_HANDOFF_OFFER);
  assert.equal((await handoffTasks.get()).size, 0);
  assert.equal((await input.stateRef.get()).get("aiEnabled"), true);
  await offer.docs[0].ref.update({ createdAt: new Date(old + 1000) });

  const jobId = await buyerTurn("return", "Sim, pode chamar.", now);
  const state = (await input.stateRef.get()).data()!;
  const tasks = await handoffTasks.get();
  assert.equal(modelCalls, 1);
  assert.equal(state.aiEnabled, false);
  assert.equal(state.humanOwnerUserId, "qa-human-owner");
  assert.equal(tasks.size, 1);
  const replies = (await messages.where("sender", "==", "agent").get()).docs;
  assert.equal(replies.length, 2);
  assert.ok(replies.some(reply => /pedido foi registrado para a equipe/.test(reply.get("text"))));
  await processAiJobNow(jobId);
  assert.equal((await handoffTasks.get()).size, 1);
  assert.equal((await messages.where("sender", "==", "agent").get()).size, 2);
});
