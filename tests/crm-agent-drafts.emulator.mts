import test, {after, mock} from "node:test";
import assert from "node:assert/strict";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
assert.match(firestoreHost, /^127\.0\.0\.1:\d{1,5}$/);
Object.assign(process.env, {FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: firestoreHost, FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: ""});
const {adminDb} = await import("../app/lib/server/firebase-admin.ts");
const {createConversationCommercialDraft: create, prepareCustomerAppointmentRequest, findPendingCustomerAppointment, changePendingCustomerAppointment} = await import("../lib/server/crm/agent-commercial-draft.ts");
const {recordCommercialAgentAction: review} = await import("../lib/server/commercial-agent-actions.ts");
const {getUnambiguousConversationLead: target} = await import("../lib/server/crm/conversation-commercial-context.ts");
const {AgentCommercialContextChanged} = await import("../lib/server/crm/agent-commercial-task.ts");
const {applyCommercialAgentSla} = await import("../lib/server/commercial-agent-sla.ts");
const tenantId = `qa_agent_drafts_${Date.now()}`; let sequence = 0;
after(async () => {
  mock.restoreAll();
  for (const name of ["leads", "chats", "messages", "orcamentos", "appointments", "commercial_agent_actions", "ai_learning_outcomes", "ai_tenant_learning_daily", "lead_tasks", "tenant_settings"]) {
    for (const doc of (await adminDb.collection(name).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  }
  await adminDb.terminate();
});
async function fixture(kind: "proposal" | "appointment" = "proposal") {
  const id = `${tenantId}_${++sequence}`, lead = adminDb.collection("leads").doc(`${id}_lead`), chat = adminDb.collection("chats").doc(`${id}_chat`), message = adminDb.collection("messages").doc(`${id}_message`);
  await lead.set({tenantId, nome: "Cliente atual", ownerId: "seller_a", owner: "Vendedor A"}); await chat.set({tenantId, leadId: lead.id, channel: "whatsapp"});
  await message.set({tenantId, chatId: chat.id, leadId: lead.id, text: "Quero avaliar a proposta"});
  const t = await target({tenantId, chatId: chat.id}); assert.ok(t.ok);
  const fence = {tenantId, chatId: chat.id, leadId: lead.id, leadGeneration: t.generation, chatGeneration: t.chatGeneration, contactId: t.contactId, contactGeneration: t.contactGeneration, messageId: message.id, messageVersion: (await message.get()).updateTime!};
  const input = {tenantId, leadId: lead.id, conversationFence: fence, kind, title: "Instalação para escritório", summary: "Cliente quer avaliar instalação",
    ...(kind === "appointment" ? {slot: {startAt: "2026-11-10T14:00:00.000Z", endAt: "2026-11-10T15:00:00.000Z"}} : {})};
  const rows = (collection: string) => adminDb.collection(collection).where("tenantId", "==", tenantId).where("leadId", "==", lead.id).get();
  return {lead, chat, message, input, rows, collection: kind === "proposal" ? "orcamentos" : "appointments"};
}
test("draft, human review, neutral outcome and audit share one commit with current ownership", async () => {
  for (const kind of ["proposal", "appointment"] as const) {
    const f = await fixture(kind); await f.lead.update({ownerId: "seller_b", owner: "Vendedor B"});
    const id = await create(f.input), draft = (await f.rows(f.collection)).docs[0].data(), action = (await f.rows("commercial_agent_actions")).docs[0].data(), outcome = (await f.rows("ai_learning_outcomes")).docs[0].data();
    assert.equal(draft.leadName, "Cliente atual"); assert.equal(draft.sourceMessageId, f.message.id);
    assert.equal(action.referenceId, id); assert.equal(action.status, "pending_approval");
    assert.deepEqual(outcome.signalTargets, []); assert.equal(outcome.signalStatus, "done");
    assert.equal((await f.lead.collection("events").get()).size, 1);
    if (kind === "proposal") {assert.equal(draft.status, "Rascunho"); assert.equal(draft.valorTotal, null); assert.equal(draft.ownerId, "seller_b");}
    else {assert.equal(draft.status, "draft"); assert.equal(draft.ownerUserId, "seller_b"); assert.equal(draft.requiresCustomerConfirmation, true);}
  }
});
test("concurrent retries create a single draft, review and neutral counter occurrence", async () => {
  const f = await fixture(), ids = await Promise.all([create(f.input), create(f.input), create(f.input)]);
  assert.equal(new Set(ids).size, 1);
  for (const collection of [f.collection, "commercial_agent_actions", "ai_learning_outcomes"]) assert.equal((await f.rows(collection)).size, 1);
  assert.equal((await f.lead.collection("events").get()).size, 1);
});
test("human draft edits and review decisions survive a later retry", async () => {
  const f = await fixture(); await create(f.input);
  const draft = (await f.rows(f.collection)).docs[0], action = (await f.rows("commercial_agent_actions")).docs[0];
  await draft.ref.update({titulo: "Proposta corrigida pelo vendedor", status: "Enviada", valorTotal: 2500});
  await action.ref.update({status: "approved", title: "Revisão humana concluída"});
  const before = await draft.ref.get(); await create({...f.input, title: "Título antigo da IA"});
  assert.ok((await draft.ref.get()).updateTime!.isEqual(before.updateTime!)); assert.equal((await action.ref.get()).data()?.status, "approved");
});
test("changed source or recreated lead creates no draft, review, outcome or audit", async () => {
  for (const change of ["message", "lead"]) {
    const f = await fixture();
    if (change === "message") await f.message.update({text: "Não quero uma proposta"});
    else {const row = (await f.lead.get()).data()!; await f.lead.delete(); await f.lead.set(row);}
    await assert.rejects(create(f.input), AgentCommercialContextChanged);
    for (const collection of [f.collection, "commercial_agent_actions", "ai_learning_outcomes"]) assert.equal((await f.rows(collection)).size, 0);
    assert.equal((await f.lead.collection("events").get()).size, 0);
  }
});
test("review write failure rolls back draft, neutral outcome and audit", async () => {
  const f = await fixture(), {Transaction} = await import("firebase-admin/firestore"), original = Transaction.prototype.create;
  const hook = mock.method(Transaction.prototype, "create", function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if (args[0].path.startsWith("commercial_agent_actions/agent_review_")) throw new Error("QA_DRAFT_REVIEW_FAILURE");
    return original.apply(this, args);
  });
  try {await assert.rejects(create(f.input), /QA_DRAFT_REVIEW_FAILURE/);} finally {hook.mock.restore();}
  for (const collection of [f.collection, "commercial_agent_actions", "ai_learning_outcomes"]) assert.equal((await f.rows(collection)).size, 0);
  assert.equal((await f.lead.collection("events").get()).size, 0);
});
test("standalone review validates source and reference, then preserves a human decision", async () => {
  const f = await fixture(); const id = await create(f.input);
  const input = {tenantId, leadId: f.lead.id, chatId: f.chat.id, conversationFence: f.input.conversationFence,
    type: "review_proposal" as const, title: "Revisar proposta", referenceCollection: f.collection, referenceId: id, dedupeKey: `proposal:${id}`};
  const first = await review(input), ref = adminDb.collection("commercial_agent_actions").doc(first.id);
  await ref.update({status: "rejected", detail: "Decisão humana"}); const before = await ref.get();
  assert.equal((await review(input)).status, "rejected"); assert.ok((await ref.get()).updateTime!.isEqual(before.updateTime!));
  await f.message.update({text: "Outro contexto"}); await assert.rejects(review(input), AgentCommercialContextChanged);
});
test("review cannot adopt another lead's draft or an unsupported reference collection", async () => {
  const f = await fixture(), other = await fixture(); const id = await create(other.input);
  const input = {tenantId, leadId: f.lead.id, chatId: f.chat.id, conversationFence: f.input.conversationFence,
    type: "review_proposal" as const, title: "Revisar proposta", referenceCollection: f.collection, referenceId: id, dedupeKey: `proposal:${id}`};
  await assert.rejects(review(input), AgentCommercialContextChanged);
  await assert.rejects(review({...input, referenceCollection: "users"}), /REFERENCE_INVALID/);
  assert.equal((await f.rows("commercial_agent_actions")).size, 0);
});
test("retry never restores a draft or review removed after its original acceptance", async () => {
  const f = await fixture(); await create(f.input);
  const draft = (await f.rows(f.collection)).docs[0], action = (await f.rows("commercial_agent_actions")).docs[0];
  await action.ref.delete();
  await assert.rejects(review({tenantId, leadId: f.lead.id, chatId: f.chat.id, conversationFence: f.input.conversationFence,
    type: "review_proposal", title: "Revisar", referenceCollection: f.collection, referenceId: draft.id, dedupeKey: `proposal:${draft.id}`}), /REMOVED_AFTER_ACCEPTANCE/);
  assert.equal((await f.rows("commercial_agent_actions")).size, 0);
  await draft.ref.delete(); await assert.rejects(create(f.input), AgentCommercialContextChanged);
  assert.equal((await f.rows(f.collection)).size, 0);
});
test("an AI appointment without a provided range stays undated until human scheduling", async () => {
  const f = await fixture("appointment"), {slot, ...input} = f.input; void slot;
  await create(input); const draft = (await f.rows(f.collection)).docs[0].data();
  assert.equal(draft.startAt, null); assert.equal(draft.endAt, null); assert.equal(draft.status, "draft");
  assert.equal(draft.slotSource, null); assert.equal(draft.requiresCustomerConfirmation, true);
});

async function pendingCustomerRequest() {
  const f = await fixture("appointment");
  await adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, ai: {enabled: true}});
  const initialTime = Date.now() - 80 * 3600_000;
  const summary = "Quero agendar uma reunião na quinta às 15h";
  await f.message.update({sender: "client", type: "text", text: summary, createdAt: new Date(initialTime)});
  const {slot, ...input} = f.input; void slot;
  const id = await create({...input, summary, requestedByCustomer: true,
    conversationFence: {...input.conversationFence, messageVersion: (await f.message.get()).updateTime!}});
  const messageAfter = async (hours: number, text: string) => {
    const message = await adminDb.collection("messages").add({tenantId, leadId: f.lead.id, chatId: f.chat.id, sender: "client", type: "text",
      text, createdAt: new Date(initialTime + hours * 3600_000)});
    return {...input.conversationFence, messageId: message.id, messageVersion: (await message.get()).updateTime!};
  };
  return {f, id, summary, messageAfter, appointment: adminDb.collection("appointments").doc(id)};
}

test("a delayed correction updates the only pending draft, and explicit withdrawal closes it once", async () => {
  const {f, id, summary, messageAfter, appointment} = await pendingCustomerRequest();
  const text = "Pode ser sexta às 10h?";
  const correction = await messageAfter(49, text);
  assert.equal(await findPendingCustomerAppointment(correction), id);
  await Promise.all([changePendingCustomerAppointment(correction, id, "preference", text),
    changePendingCustomerAppointment(correction, id, "preference", text)]);
  const updated = await appointment.get();
  assert.equal(updated.get("notes"), summary);
  assert.equal(updated.get("customerRequestUpdate.text"), text);
  assert.equal(updated.get("customerRequestUpdate.messageId"), correction.messageId);
  assert.equal(updated.get("version"), 2);
  assert.equal(updated.get("startAt"), null);
  const review = (await f.rows("commercial_agent_actions")).docs[0].ref;
  assert.equal((await review.get()).get("detail"), text);

  const cancelText = "Pode cancelar a reunião";
  const withdraw = await messageAfter(75, cancelText);
  await changePendingCustomerAppointment(withdraw, id, "cancel", cancelText);
  assert.equal(await findPendingCustomerAppointment(withdraw), id);
  await changePendingCustomerAppointment(withdraw, id, "cancel", cancelText);
  const canceled = await appointment.get();
  assert.equal(canceled.get("status"), "canceled");
  assert.equal(canceled.get("startAt"), null);
  assert.equal(canceled.get("version"), 3);
  assert.equal((await review.get()).get("status"), "rejected");
  assert.equal((await f.lead.collection("events").get()).size, 3);
  await assert.rejects(changePendingCustomerAppointment(correction, id, "preference", text), AgentCommercialContextChanged);
});

test("a newer reply, a booked slot or paused responses prevent automatic changes", async () => {
  for (const scenario of ["superseded", "booked", "paused"]) {
    const {id, messageAfter, appointment} = await pendingCustomerRequest();
    const text = "Pode cancelar a reunião";
    const withdraw = await messageAfter(49, text);
    if (scenario === "superseded") await messageAfter(50, "Pode confirmar a reunião");
    if (scenario === "booked") await appointment.update({status: "confirmed", startAt: "2026-12-18T13:00:00Z", endAt: "2026-12-18T14:00:00Z"});
    if (scenario === "paused") await adminDb.collection("tenant_settings").doc(tenantId).update({"ai.responsePaused": true});
    try { await assert.rejects(changePendingCustomerAppointment(withdraw, id, "cancel", text), AgentCommercialContextChanged); }
    finally { if (scenario === "paused") await adminDb.collection("tenant_settings").doc(tenantId).update({"ai.responsePaused": false}); }
    assert.equal((await appointment.get()).get("customerRequestUpdate"), undefined);
  }
});

test("a new preference reopens a timed-out draft with a fresh review and preserves the old decision history", async () => {
  const {f, id, messageAfter, appointment} = await pendingCustomerRequest();
  const original = (await f.rows("commercial_agent_actions")).docs[0];
  assert.equal((await applyCommercialAgentSla(original, original.get("expiresAt").toMillis() + 1))?.state, "expired");
  const text = "Prefiro sexta às 15h";
  const correction = await messageAfter(49, text);
  assert.equal(await findPendingCustomerAppointment(correction), id);
  await changePendingCustomerAppointment(correction, id, "preference", text);
  const reopened = await appointment.get();
  assert.equal(reopened.get("status"), "draft");
  assert.equal(reopened.get("startAt"), null);
  assert.equal(reopened.get("cancelReason"), undefined);
  assert.equal((await original.ref.get()).get("status"), "expired");
  const current = await adminDb.collection("commercial_agent_actions").doc(reopened.get("reviewActionId")).get();
  assert.equal(current.get("status"), "pending_approval");
  assert.equal(current.get("sourceMessageId"), correction.messageId);
  assert.equal((await f.rows("appointments")).size, 1);
  assert.equal((await f.rows("commercial_agent_actions")).size, 2);

  assert.equal((await applyCommercialAgentSla(current, current.get("expiresAt").toMillis() + 1))?.state, "expired");
  const cancelText = "Pode cancelar a reunião";
  const withdrawal = await messageAfter(75, cancelText);
  assert.equal(await findPendingCustomerAppointment(withdrawal), id);
  await changePendingCustomerAppointment(withdrawal, id, "cancel", cancelText);
  const withdrawn = await appointment.get();
  assert.equal(withdrawn.get("cancelReason"), "customer_request_withdrawn");
  assert.equal(withdrawn.get("canceledByCustomer"), true);
  assert.equal((await current.ref.get()).get("status"), "expired");
  assert.equal((await f.rows("commercial_agent_actions")).size, 2);
});

test("checks the requested slot against the assigned seller and keeps it out of reserved dates", async () => {
  const f = await fixture("appointment");
  const now = Date.now();
  const toDate = (days: number) => {
    const date = new Date(now + days * 86_400_000);
    date.setUTCHours(15, 0, 0, 0);
    return {day: date.toISOString().slice(0, 10), at: date.toISOString()};
  };
  const busy = toDate(2), free = toDate(3);
  await adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, timezone: "America/Sao_Paulo", ai: {enabled: true}});
  await adminDb.collection("appointments").add({tenantId, ownerUserId: "seller_a", status: "confirmed", startAt: busy.at});
  await adminDb.collection("appointments").add({tenantId, ownerUserId: "different_seller", status: "confirmed", startAt: free.at});
  const first = "Quero agendar uma reunião no dia " + busy.day + " às 12h";
  await f.message.update({sender: "client", type: "text", text: first, createdAt: new Date(now - 60000)});
  const fence = {...f.input.conversationFence, messageVersion: (await f.message.get()).updateTime!};
  const input = {tenantId, leadId: f.lead.id, conversationFence: fence, title: "Pedido de reunião", summary: first};
  const result = await prepareCustomerAppointmentRequest(input);
  assert.deepEqual(result.customerAppointmentPreference, {
    startAt: busy.at, endAt: busy.day + "T16:00:00.000Z", timeZone: "America/Sao_Paulo", sourceMessageId: f.message.id,
    conflict: true, checkedAt: result.customerAppointmentPreference!.checkedAt,
  });
  assert.deepEqual(await prepareCustomerAppointmentRequest(input), result);
  const draft = adminDb.collection("appointments").doc(result.id);
  assert.equal((await draft.get()).get("startAt"), null);
  assert.equal((await draft.get()).get("status"), "draft");

  async function reply(text: string, occurredAt: number) {
    const message = await adminDb.collection("messages").add({tenantId, leadId: f.lead.id, chatId: f.chat.id, sender: "client", type: "text",
      text, createdAt: new Date(occurredAt)});
    return {...fence, messageId: message.id, messageVersion: (await message.get()).updateTime!};
  }

  const second = "Prefiro dia " + free.day + " às 12h";
  const changed = await reply(second, now);
  const {preference: confirmedPreference} = await changePendingCustomerAppointment(changed, result.id, "preference", second);
  assert.equal(confirmedPreference?.conflict, false);
  const updated = await draft.get();
  assert.equal(updated.get("customerAppointmentPreference.startAt"), free.at);
  assert.equal(updated.get("customerAppointmentPreference.sourceMessageId"), changed.messageId);
  assert.equal(updated.get("startAt"), null);
  const third = "Pode remarcar a reunião?";
  const ask = await reply(third, now + 2000);
  assert.equal((await changePendingCustomerAppointment(ask, result.id, "ask_preference", third)).preference, null);
  assert.equal((await draft.get()).get("customerAppointmentPreference"), undefined);
});
