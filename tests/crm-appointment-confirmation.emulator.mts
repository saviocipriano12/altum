import test, {before, after, mock} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
Object.assign(process.env, {FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8181" ? "127.0.0.1:8181" : "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: ""});
const {adminDb, adminAuth} = await import("../app/lib/server/firebase-admin.ts");
const {commitAppointmentChange: change, createManualAppointment: create, AppointmentChangeError} = await import("../lib/server/crm/appointment-mutation.ts");
const {runAppointmentEffectsPass} = await import("../lib/server/crm/appointment-effects.ts");
const {POST: createRoute} = await import("../app/api/tenant/[tenantId]/appointments/route.ts");
const {GET: openReview, PATCH: patch} = await import("../app/api/tenant/[tenantId]/appointments/[appointmentId]/route.ts");
const {PATCH: reviewRoute} = await import("../app/api/tenant/[tenantId]/commercial-agent/actions/[actionId]/route.ts");
const {GET: prepareNoticeRoute} = await import("../app/api/tenant/[tenantId]/appointments/[appointmentId]/confirmation-draft/route.ts");
const {POST: sendTextRoute} = await import("../app/api/tenant/[tenantId]/chats/[chatId]/send/route.ts");
const {GET: messageHistory} = await import("../app/api/tenant/[tenantId]/chats/[chatId]/messages/route.ts");
const {queueTenantChatText, processChatOutboundJobs, reprocessTenantChatOutboundJob} = await import("../lib/server/chat-outbound.ts");
const tenantId = `qa_appointment_confirm_${Date.now()}`, uid = `${tenantId}_owner`; let sequence = 0, token = "";
const startAt = "2026-11-20T14:00:00.000Z", endAt = "2026-11-20T15:00:00.000Z";
const originalFetch = globalThis.fetch; let externalAttempts = 0;
const simulatedNumberId = `${tenantId}_notice_number`;
const simulatedWhatsAppTexts: string[] = [];
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.origin === "https://graph.facebook.com" && url.pathname.endsWith(`/${simulatedNumberId}/messages`)) {
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.to, "5531999999910");
    assert.equal(payload.type, "text");
    simulatedWhatsAppTexts.push(payload.text.body);
    return Promise.resolve(Response.json({messages: [{id: "wamid.cyprian-meeting-notice-qa"}]}));
  }
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) {externalAttempts++; throw new Error("External transport prohibited in appointment QA");}
  return originalFetch(input, init);
};
before(async () => {
  await adminAuth.createUser({uid, email: `${uid}@qa.invalid`, password: "AppointmentQa2026!"});
  await adminDb.collection("users").doc(uid).set({tenantId, role: "client_owner", status: "active"});
  await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({tenantId, userId: uid, role: "client_owner", status: "active"});
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({tenantId, mode: "custom", modules: {crm: true, inbox: true, whatsapp: true}, limits: {}});
  const res = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email: `${uid}@qa.invalid`, password: "AppointmentQa2026!", returnSecureToken: true})});
  assert.equal(res.status, 200); token = (await res.json()).idToken;
});
after(async () => {
  mock.restoreAll();
  globalThis.fetch = originalFetch;
  for (const name of ["users", "tenant_users", "tenant_entitlements", "tenant_settings", "tenant_channels", "leads", "chats", "messages", "appointments", "commercial_agent_actions", "audit_logs", "ai_learning_outcomes", "ai_tenant_learning_daily", "ai_learning_signals", "ai_tenant_learning_signal_daily", "ai_tenant_learning_recommendations", "lead_conversion_trails", "chat_outbound_jobs", "chat_outbound_locks", "chat_state", "jobs", "ai_learning_events"]) {
    for (const doc of (await adminDb.collection(name).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  }
  await adminAuth.deleteUser(uid); await adminDb.terminate();
  assert.equal(externalAttempts, 0);
});
async function fixture() {
  const id = `${tenantId}_${++sequence}`, lead = adminDb.collection("leads").doc(`${id}_lead`), appointment = adminDb.collection("appointments").doc(`${id}_appointment`), review = adminDb.collection("commercial_agent_actions").doc(`${id}_review`);
  await lead.set({tenantId, ownerId: uid});
  await appointment.set({tenantId, leadId: lead.id, ownerUserId: uid, title: "Reunião a definir", status: "draft", startAt: null, endAt: null, version: 1});
  await review.set({tenantId, leadId: lead.id, type: "review_appointment", status: "pending_approval", referenceId: appointment.id, referenceCollection: "appointments", createdAt: new Date(), expiresAt: new Date(Date.now() + 3600000)});
  const expected = await appointment.get();
  const input = {tenantId, appointmentId: appointment.id, userId: uid, userName: "Gestor fictício", expected, patch: {status: "scheduled", startAt, endAt}, detail: "Horário escolhido pelo vendedor"};
  return {lead, appointment, review, input};
}
function request(body: unknown) {return new Request("http://localhost/appointment", {method: "PATCH", headers: {authorization: `Bearer ${token}`, "content-type": "application/json"}, body: JSON.stringify(body)});}

async function customerRequestFixture() {
  const f = await fixture();
  const chat = adminDb.collection("chats").doc(`${f.lead.id}_chat`);
  const source = adminDb.collection("messages").doc(`${chat.id}_source`);
  const initialTime = Date.parse("2026-12-08T13:00:00Z");
  await chat.set({tenantId, leadId: f.lead.id, contactPhone: "5531999999910", channel: "whatsapp"});
  await source.set({tenantId, chatId: chat.id, leadId: f.lead.id, sender: "client", type: "text",
    text: "Quero marcar uma reunião quinta às 15h", createdAt: new Date(initialTime)});
  const snapshot = await source.get();
  await f.appointment.update({requestedByCustomer: true, sourceLeadGeneration: (await f.lead.get()).createTime,
    sourceChatId: chat.id, sourceMessageId: source.id,
    sourceMessageGeneration: `${String(snapshot.createTime!.seconds).padStart(12, "0")}:${String(snapshot.createTime!.nanoseconds).padStart(9, "0")}`,
    sourceMessageRevision: `${snapshot.updateTime!.seconds}:${snapshot.updateTime!.nanoseconds}`});
  const add = async (id: string, minutes: number, text: string, fields: FirebaseFirestore.DocumentData = {}) => {
    const ref = adminDb.collection("messages").doc(`${chat.id}_${id}`);
    await ref.set({tenantId, chatId: chat.id, leadId: f.lead.id, sender: "client", type: "text", text,
      createdAt: new Date(initialTime + minutes * 60_000), ...fields});
    return ref;
  };
  return {...f, chat, source, add, context: {params: Promise.resolve({tenantId, appointmentId: f.appointment.id})}};
}

function createAppointmentRequest(leadId: string, day: string) {
  return new Request("http://localhost/appointments", {method: "POST", headers: {
    authorization: `Bearer ${token}`, "content-type": "application/json",
  }, body: JSON.stringify({title: "Reserva com atualização em segundo plano", leadId, requestId: leadId,
    startAt: day + "T14:00:00.000Z", endAt: day + "T15:00:00.000Z"})});
}

async function jobsForAppointment(appointmentId: string) {
  const list = await adminDb.collection("jobs").where("type", "==", "crm_appointment_effects")
    .where("tenantId", "==", tenantId).where("appointmentId", "==", appointmentId).get();
  return list.docs;
}

test("a saved reservation returns success and durably resumes CRM updates after a worker failure", async () => {
  const {lead} = await fixture();
  const context = {params: Promise.resolve({tenantId})};
  const newRequest = () => createAppointmentRequest(lead.id, "2027-05-06");
  const created = await createRoute(newRequest(), context);
  assert.equal(created.status, 200);
  const {id: appointmentId} = await created.json();
  const appointment = adminDb.collection("appointments").doc(appointmentId);
  assert.equal((await appointment.get()).get("status"), "scheduled");
  const [job] = await jobsForAppointment(appointmentId);
  assert.equal(job.get("status"), "ready");
  assert.equal((await lead.collection("documents").doc("commercial_dossier").get()).exists, false);

  const {Transaction} = await import("firebase-admin/firestore");
  const original = Transaction.prototype.create;
  const hook = mock.method(Transaction.prototype, "create", function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if (args[0].path.includes("/events/commercial_dossier_")) throw new Error("QA_APPOINTMENT_DOSSIER_TEMPORARY_FAILURE");
    return original.apply(this, args);
  });
  try {
    assert.deepEqual(await runAppointmentEffectsPass(3, tenantId), {scanned: 1, completed: 0, failed: 1});
  } finally {hook.mock.restore();}
  const delayed = await job.ref.get();
  assert.equal(delayed.get("status"), "ready");
  assert.equal(delayed.get("attempts"), 1);
  assert.deepEqual(delayed.get("completedEffects"), ["outcome", "conversion"]);
  assert.ok(delayed.get("executeAfter").toMillis() > Date.now());
  assert.equal((await appointment.get()).get("status"), "scheduled");
  assert.deepEqual(await runAppointmentEffectsPass(3, tenantId), {scanned: 0, completed: 0, failed: 0});

  await job.ref.update({status: "processing", claimToken: "expired-qa-lease", leaseUntil: new Date(0)});
  const results = await Promise.all([runAppointmentEffectsPass(3, tenantId), runAppointmentEffectsPass(3, tenantId)]);
  assert.equal(results.reduce((total, pass) => total + pass.completed, 0), 1);
  const done = await job.ref.get();
  assert.equal(done.get("status"), "done");
  assert.deepEqual(done.get("completedEffects"), ["outcome", "conversion", "dossier"]);
  assert.equal((await lead.collection("documents").doc("commercial_dossier").get()).get("appointmentId"), appointmentId);
  const outcomes = await adminDb.collection("ai_learning_outcomes").where("tenantId", "==", tenantId)
    .where("referenceId", "==", appointmentId).get();
  assert.equal(outcomes.size, 1);
  const replay = await createRoute(newRequest(), context);
  assert.deepEqual(await replay.json(), {ok: true, tenantId, id: appointmentId, deduped: true});
  assert.equal((await jobsForAppointment(appointmentId)).length, 1);
});

test("a delayed appointment update preserves recorded outcomes and avoids publishing a canceled slot in the dossier", async () => {
  const {lead} = await fixture();
  const learning = adminDb.collection("ai_learning_events").doc(lead.id + "_recorded_activity");
  await learning.set({tenantId, leadId: lead.id, createdAt: new Date(Date.now() - 60_000),
    latestOutcomeValue: "newer_status", latestOutcomeOccurredAt: new Date(Date.now() + 60_000)});
  const created = await createRoute(createAppointmentRequest(lead.id, "2027-05-07"), {params: Promise.resolve({tenantId})});
  assert.equal(created.status, 200);
  const {id: appointmentId} = await created.json();
  const canceled = await patch(request({status: "canceled"}), {params: Promise.resolve({tenantId, appointmentId})});
  assert.equal(canceled.status, 200);
  assert.deepEqual(await runAppointmentEffectsPass(3, tenantId), {scanned: 2, completed: 2, failed: 0});
  assert.ok((await jobsForAppointment(appointmentId)).every(job => job.get("status") === "done"));
  assert.equal((await lead.collection("documents").doc("commercial_dossier").get()).exists, false);
  const outcomes = await adminDb.collection("ai_learning_outcomes").where("tenantId", "==", tenantId)
    .where("referenceId", "==", appointmentId).get();
  assert.deepEqual(outcomes.docs.map(row => row.get("value")).sort(), ["canceled", "scheduled"]);
  assert.equal((await learning.get()).get("latestOutcomeValue"), "newer_status");
});

test("commercial approval commits the slot and recovers feedback through the same job", async () => {
  const f = await fixture();
  const response = await reviewRoute(request({decision: "approved", note: "Horário conferido",
    startAt: "2027-05-08T14:00:00.000Z", endAt: "2027-05-08T15:00:00.000Z"}),
    {params: Promise.resolve({tenantId, actionId: f.review.id})});
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await f.appointment.get()).get("status"), "scheduled");
  assert.equal((await f.review.get()).get("status"), "approved");
  const [job] = await jobsForAppointment(f.appointment.id);
  assert.equal(job.get("status"), "ready");
  assert.equal(job.get("review.note"), undefined);
  assert.deepEqual(await runAppointmentEffectsPass(3, tenantId), {scanned: 1, completed: 1, failed: 0});
  assert.deepEqual((await job.ref.get()).get("completedEffects"), ["outcome", "conversion", "review"]);
  const referenceKey = createHash("sha256").update(`${tenantId}\u0000${f.review.id}`).digest("hex").slice(0, 40);
  const feedback = await adminDb.collection("ai_learning_signals").where("tenantId", "==", tenantId).where("referenceKey", "==", referenceKey).get();
  assert.equal(feedback.size, 1);
});

test("appointment effects stop after the linked lead is deleted and recreated", async () => {
  const {lead} = await fixture();
  const created = await createRoute(createAppointmentRequest(lead.id, "2027-05-09"), {params: Promise.resolve({tenantId})});
  assert.equal(created.status, 200);
  const {id: appointmentId} = await created.json();
  await lead.delete();
  await lead.set({tenantId, ownerId: uid, nome: "Outro cliente com identificador reaproveitado"});
  const [job] = await jobsForAppointment(appointmentId);
  assert.deepEqual(await runAppointmentEffectsPass(3, tenantId), {scanned: 1, completed: 0, failed: 0});
  assert.equal((await job.ref.get()).get("status"), "canceled");
  assert.equal((await lead.collection("documents").doc("commercial_dossier").get()).exists, false);
  assert.equal((await adminDb.collection("ai_learning_outcomes").where("tenantId", "==", tenantId)
    .where("referenceId", "==", appointmentId).get()).size, 0);
});

test("the seller can review an exact day or a split date and time before saving the appointment", async () => {
  const f = await customerRequestFixture();
  const timeZone = "America/Sao_Paulo";
  const writtenDay = await f.add("day", 5, "Pode ser dia 14/12.");
  const revisionOf = (message: FirebaseFirestore.DocumentSnapshot) =>
    `${message.updateTime!.seconds}:${message.updateTime!.nanoseconds}`;
  const dateSource = await writtenDay.get();
  await f.appointment.update({
    customerAppointmentDay: {date: "2026-12-14", timeZone},
    customerRequestUpdate: {kind: "preference", text: dateSource.get("text"), messageId: dateSource.id,
      messageRevision: revisionOf(dateSource), occurredAt: dateSource.get("createdAt")},
  });
  const get = () => openReview(new Request("http://localhost/appointment", {
    headers: {authorization: `Bearer ${token}`},
  }), f.context);
  const getDetails = async () => {
    const response = await get();
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return response.json();
  };
  const sourceId = (href: string) => new URL(href, "http://localhost").searchParams.get("messageId");
  const dayOnly = await getDetails();
  assert.equal(dayOnly.appointmentId, f.appointment.id);
  assert.equal(dayOnly.expectedRevision, revisionOf(await f.appointment.get()));
  assert.equal(dayOnly.scheduling.state, "day");
  assert.equal(sourceId(dayOnly.scheduling.dayHref), writtenDay.id);
  assert.equal(dayOnly.customerReview.messages.at(-1).text, "Pode ser dia 14/12.");

  const hour = await f.add("hour", 7, "Pode confirmar às 15h?");
  const timeSource = await hour.get();
  const chosen = {startAt: "2026-12-14T18:00:00.000Z", endAt: "2026-12-14T19:00:00.000Z"};
  await f.appointment.update({
    customerAppointmentPreference: {...chosen, timeZone, sourceMessageId: hour.id, checkedAt: new Date().toISOString(), conflict: false},
    customerRequestUpdate: {kind: "preference", text: timeSource.get("text"), messageId: timeSource.id,
      messageRevision: revisionOf(timeSource), occurredAt: timeSource.get("createdAt"),
      daySourceMessageId: writtenDay.id, daySourceRevision: revisionOf(dateSource)},
  });
  const split = await getDetails();
  assert.equal(split.scheduling.state, "time");
  assert.equal(sourceId(split.scheduling.dayHref), writtenDay.id);
  assert.equal(sourceId(split.scheduling.timeHref), hour.id);
  assert.deepEqual(split.customerReview.scheduling, split.scheduling);
  assert.equal((await f.appointment.get()).get("startAt"), null);

  await writtenDay.update({text: "O dia 14 não dá mais."});
  const outdated = await getDetails();
  assert.deepEqual(outdated.scheduling, {state: "outdated"});
  assert.match(outdated.customerReview.messages[0].text, /não dá mais/);
  const response = await patch(request({...chosen, status: "scheduled",
    reviewedCustomerRevision: split.customerReview.revision}), f.context);
  assert.equal(response.status, 409);
  assert.deepEqual((await response.json()).customerReview.scheduling, {state: "outdated"});
  assert.equal((await f.appointment.get()).get("status"), "draft");

  const unauthorized = await openReview(new Request("http://localhost/appointment"), f.context);
  assert.equal(unauthorized.status, 401);
});

test("a delayed preference change requires explicit review and a newer response invalidates that review", async () => {
  const f = await customerRequestFixture();
  await f.add("late_history", -60, "Pode reservar terça", {createdBy: "history_import"});
  await f.add("agent", 30, "Vou confirmar com a equipe", {sender: "agent"});
  await f.add("other_opportunity", 1440, "Outro assunto", {leadId: "different_lead"});
  const changed = await f.add("changed", 2940, "Quinta não consigo mais. Pode ser sexta às 10h?");
  const proposed = {status: "scheduled", startAt: "2026-12-11T13:00:00.000Z", endAt: "2026-12-11T14:00:00.000Z"};
  const older = await patch(request(proposed), f.context);
  assert.equal(older.status, 409);
  const first = await older.json();
  assert.equal(first.code, "appointment_customer_review_required");
  assert.deepEqual(first.customerReview.messages, [{id: changed.id, text: "Quinta não consigo mais. Pode ser sexta às 10h?"}]);
  assert.equal(first.customerReview.messageCount, 1);
  assert.equal(new URL(first.customerReview.conversationHref, "http://localhost").searchParams.get("chatId"), f.chat.id);
  assert.equal((await f.appointment.get()).get("status"), "draft");
  assert.equal((await f.review.get()).get("status"), "pending_approval");

  const alternate = await reviewRoute(request({decision: "approved", startAt: proposed.startAt, endAt: proposed.endAt}),
    {params: Promise.resolve({tenantId, actionId: f.review.id})});
  assert.equal(alternate.status, 409);
  assert.match((await alternate.json()).error, /Agenda/);

  const canceled = await f.add("canceled", 2950, "Pode cancelar o pedido. Decidi adiar a reunião.");
  const stale = await patch(request({...proposed, reviewedCustomerRevision: first.customerReview.revision}), f.context);
  assert.equal(stale.status, 409);
  const second = (await stale.json()).customerReview;
  assert.notEqual(second.revision, first.customerReview.revision);
  assert.deepEqual(second.messages.map(({id}: {id: string}) => id), [changed.id, canceled.id]);
  assert.equal((await f.appointment.get()).get("status"), "draft");
  assert.equal((await f.lead.collection("events").get()).size, 0);

  const discard = await patch(request({status: "canceled"}), f.context);
  assert.equal(discard.status, 200);
  assert.equal((await f.review.get()).get("status"), "rejected");
});

test("the current customer review can be acknowledged and the reviewed slot saved exactly once", async () => {
  const f = await customerRequestFixture();
  await f.add("new_preference", 2800, "Sexta às 15h fica melhor");
  const proposed = {status: "scheduled", startAt: "2026-12-11T18:00:00.000Z", endAt: "2026-12-11T19:00:00.000Z"};
  const conflict = await patch(request(proposed), f.context);
  assert.equal(conflict.status, 409);
  const reviewed = (await conflict.json()).customerReview.revision;
  const approved = {...proposed, reviewedCustomerRevision: reviewed};
  assert.equal((await patch(request(approved), f.context)).status, 200);
  assert.equal((await patch(request(approved), f.context)).status, 200);
  assert.equal((await f.appointment.get()).get("startAt"), proposed.startAt);
  assert.equal((await f.review.get()).get("status"), "approved");
  assert.equal((await f.lead.collection("events").get()).size, 1);
});

test("a customer reply after a reservation must be reviewed before confirming the same slot", async () => {
  const f = await customerRequestFixture();
  const slot = {startAt: "2026-12-17T13:00:00.000Z", endAt: "2026-12-17T14:00:00.000Z"};
  assert.equal((await patch(request({status: "scheduled", ...slot}), f.context)).status, 200);
  const text = "Quinta não consigo mais. Pode ser sexta às 10h?";
  const reply = await f.add("after_reservation", 1440, text);
  const rejected = await patch(request({status: "confirmed"}), f.context);
  assert.equal(rejected.status, 409);
  const first = (await rejected.json()).customerReview;
  assert.deepEqual(first.messages, [{id: reply.id, text}]);
  assert.equal((await f.appointment.get()).get("status"), "scheduled");
  assert.equal((await f.appointment.get()).get("startAt"), slot.startAt);

  await f.add("clarified", 1460, "Consegui ajustar. Mantemos quinta às 10h.");
  const newer = await patch(request({status: "confirmed", reviewedCustomerRevision: first.revision}), f.context);
  assert.equal(newer.status, 409);
  const second = (await newer.json()).customerReview;
  assert.equal(second.messageCount, 2);
  assert.notEqual(second.revision, first.revision);
  const approved = {status: "confirmed", reviewedCustomerRevision: second.revision};
  assert.equal((await patch(request(approved), f.context)).status, 200);
  assert.equal((await patch(request(approved), f.context)).status, 200);
  assert.equal((await f.appointment.get()).get("status"), "confirmed");
  assert.equal((await f.appointment.get()).get("startAt"), slot.startAt);
  assert.equal((await f.lead.collection("events").get()).size, 2);
});

test("confirming an unchanged reservation reuses the review already completed when assigning its slot", async () => {
  const f = await customerRequestFixture();
  await f.add("preference", 1500, "Pode ser sexta às 10h.");
  const scheduled = {status: "scheduled", startAt: "2026-12-18T13:00:00.000Z", endAt: "2026-12-18T14:00:00.000Z"};
  const response = await patch(request(scheduled), f.context);
  assert.equal(response.status, 409);
  const {customerReview} = await response.json();
  assert.equal((await patch(request({...scheduled, reviewedCustomerRevision: customerReview.revision}), f.context)).status, 200);
  assert.equal((await patch(request({status: "confirmed"}), f.context)).status, 200);
  assert.equal((await f.appointment.get()).get("status"), "confirmed");
});

test("appointment approval verifies the original request and keeps the no-change path available", async () => {
  const fresh = await customerRequestFixture();
  await fresh.add("old_import", -240, "Histórico antigo");
  await fresh.add("history_recovery", 10, "Cópia de histórico", {recoveredForHistory: true});
  const proposed = {status: "scheduled", startAt: "2026-12-14T13:00:00.000Z", endAt: "2026-12-14T14:00:00.000Z"};
  assert.equal((await patch(request(proposed), fresh.context)).status, 200);

  const edited = await customerRequestFixture();
  await edited.source.update({text: "Ainda não quero marcar"});
  const rejected = await patch(request(proposed), edited.context);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, "appointment_customer_request_unavailable");
  assert.equal((await edited.review.get()).get("status"), "pending_approval");
});

test("a withdrawn customer request cannot be reopened by an old appointment action", async () => {
  const f = await customerRequestFixture();
  await f.appointment.update({status: "canceled", canceledByCustomer: true});
  const result = await patch(request({status: "scheduled", startAt, endAt}), f.context);
  assert.equal(result.status, 409);
  assert.equal((await result.json()).code, "appointment_customer_request_withdrawn");
  const restore = await patch(request({status: "draft"}), f.context);
  assert.equal(restore.status, 409);
  assert.equal((await f.appointment.get()).get("startAt"), null);
});

test("a prepared meeting notice is checked at enqueue and immediately before delivery", async () => {
  const f = await customerRequestFixture();
  await f.chat.update({channel: "site_chat"});
  const date = Date.now() + 5 * 86_400_000;
  const slot = {startAt: new Date(date).toISOString(), endAt: new Date(date + 3600_000).toISOString()};
  await adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, timezone: "America/Sao_Paulo"}, {merge: true});
  assert.equal((await patch(request({status: "confirmed", ...slot}), f.context)).status, 200);
  const headers = {authorization: `Bearer ${token}`, "content-type": "application/json"};
  const chatContext = {params: Promise.resolve({tenantId, chatId: f.chat.id})};
  const prepare = (revision?: string) => prepareNoticeRoute(new Request(`http://localhost/notice?chatId=${f.chat.id}${revision ? `&reviewedCustomerRevision=${revision}` : ""}`, {headers}), f.context);
  const drafted = await prepare();
  assert.equal(drafted.status, 200);
  const first = await drafted.json();
  assert.equal(first.proof.appointmentId, f.appointment.id);
  const queue = (draft: string, proof: typeof first.proof, id: string) => queueTenantChatText({tenantId, chatId: f.chat.id,
    text: draft, actor: {id: uid, name: "Vendedora de teste"}, appointmentNoticeProof: proof, clientRequestId: id});
  const pending = await queue(first.draft, first.proof, "meeting-notice-in-queue");
  await f.add("change_notice", 1440, "Pode ajustar a reunião para segunda?");

  const stale = await sendTextRoute(new Request("http://localhost/messages", {method: "POST", headers,
    body: JSON.stringify({text: first.draft, appointmentNoticeProof: first.proof, clientRequestId: "old-meeting-notice-stale"})}), chatContext);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "APPOINTMENT_NOTICE_CHANGED");
  assert.equal((await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).get()).size, 1);

  await processChatOutboundJobs({jobId: pending.jobId, limit: 1});
  const blocked = await adminDb.collection("chat_outbound_jobs").doc(pending.jobId).get();
  assert.equal(blocked.get("status"), "dead_letter");
  assert.equal(blocked.get("errorCode"), "APPOINTMENT_NOTICE_CHANGED");
  assert.equal(blocked.get("providerAttemptStartedAt"), undefined);
  await assert.rejects(reprocessTenantChatOutboundJob({tenantId, jobId: pending.jobId, actorId: uid}), /A reunião ou as mensagens mudaram/);
  const history = await messageHistory(new Request(`http://localhost/messages?pending=${pending.clientRequestId}`, {headers}), chatContext);
  const historyData = await history.json();
  assert.deepEqual(historyData.receipt?.appointmentNoticeProof, first.proof);
  assert.equal(historyData.items.find((item: {id: string}) => item.id === pending.messageId)?.deliveryErrorCode, "APPOINTMENT_NOTICE_CHANGED");

  const review = await prepare();
  assert.equal(review.status, 409);
  await f.add("kept_reservation", 1460, "Resolvido. Posso no horário original.");
  const latest = await prepare((await review.json()).customerReview.revision);
  assert.equal(latest.status, 409);
  const latestReview = (await latest.json()).customerReview;
  assert.equal(latestReview.messages.at(-1)?.text, "Resolvido. Posso no horário original.");
  const prepared = await prepare(latestReview.revision);
  assert.equal(prepared.status, 200);
  const updated = await prepared.json();
  assert.notEqual(updated.proof.revision, first.proof.revision);
  const revised = await queue(updated.draft, updated.proof, "updated-meeting-notice-send");
  assert.equal((await queue(updated.draft, updated.proof, "updated-meeting-notice-send")).jobId, revised.jobId);
  await processChatOutboundJobs({jobId: revised.jobId, limit: 1});
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(revised.jobId).get()).get("status"), "completed");
  assert.equal((await adminDb.collection("messages").doc(revised.messageId).get()).get("deliveryStatus"), "sent");
});

test("the simulated WhatsApp receives only the updated meeting notice after rescheduling", async () => {
  const f = await customerRequestFixture();
  const channelId = `${f.chat.id}_channel`;
  await Promise.all([
    f.chat.update({channelId, channelPhoneNumberId: simulatedNumberId, lastClientMessageAt: new Date()}),
    adminDb.collection("tenant_settings").doc(tenantId).set({tenantId, timezone: "America/Sao_Paulo"}, {merge: true}),
    adminDb.collection("tenant_channels").doc(channelId).set({tenantId, type: "whatsapp", provider: "meta_whatsapp",
      status: "active", channelScope: "shared", phoneNumberId: simulatedNumberId, accessToken: "qa-simulated-only"}),
  ]);
  // The other cases share this seller and include fixed reservations through December 18.
  const meetingDay = new Date(Math.max(Date.now(), Date.parse("2026-12-18T00:00:00Z")) + 7 * 86_400_000);
  meetingDay.setUTCHours(13, 0, 0, 0);
  const slot = (hours: number) => ({startAt: new Date(meetingDay.getTime() + hours * 3600_000).toISOString(),
    endAt: new Date(meetingDay.getTime() + (hours + 1) * 3600_000).toISOString()});
  const booked = await patch(request({status: "confirmed", ...slot(0)}), f.context);
  assert.equal(booked.status, 200, await booked.text());
  const headers = {authorization: `Bearer ${token}`};
  const prepare = () => prepareNoticeRoute(new Request(`http://localhost/notice?chatId=${f.chat.id}`, {headers}), f.context);
  const firstResponse = await prepare();
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json();
  const queue = ({draft, proof}: typeof first, clientRequestId: string) => queueTenantChatText({tenantId, chatId: f.chat.id,
    text: draft, appointmentNoticeProof: proof, clientRequestId, actor: {id: uid, name: "Vendedora de teste"}});
  const stale = await queue(first, "whatsapp-meeting-notice-original");
  assert.equal((await patch(request(slot(1)), f.context)).status, 200);
  await processChatOutboundJobs({jobId: stale.jobId, limit: 1});
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(stale.jobId).get()).get("errorCode"), "APPOINTMENT_NOTICE_CHANGED");
  assert.deepEqual(simulatedWhatsAppTexts, []);

  const currentResponse = await prepare();
  assert.equal(currentResponse.status, 200);
  const current = await currentResponse.json();
  const updated = await queue(current, "whatsapp-meeting-notice-updated");
  await processChatOutboundJobs({jobId: updated.jobId, limit: 1});
  await processChatOutboundJobs({jobId: updated.jobId, limit: 1});
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(updated.jobId).get()).get("status"), "completed");
  assert.deepEqual(simulatedWhatsAppTexts, [current.draft]);
  assert.equal(current.noticeKind, "reschedule");
  assert.match(current.draft, /foi remarcada.*às 11:00/);

  const previousTime = await queue(current, "meeting-notice-awaiting-provider");
  const canceled = await patch(request({status: "canceled"}), f.context);
  assert.equal(canceled.status, 200);
  assert.equal((await canceled.json()).customerNoticeKind, "cancellation");
  assert.equal((await f.appointment.get()).get("startAt"), slot(1).startAt);
  await processChatOutboundJobs({jobId: previousTime.jobId, limit: 1});
  const suppressed = await adminDb.collection("chat_outbound_jobs").doc(previousTime.jobId).get();
  assert.equal(suppressed.get("errorCode"), "APPOINTMENT_NOTICE_CHANGED");
  assert.equal(suppressed.get("providerAttemptStartedAt"), undefined);
  assert.deepEqual(simulatedWhatsAppTexts, [current.draft]);

  const canceledResponse = await prepare();
  assert.equal(canceledResponse.status, 200);
  const cancellation = await canceledResponse.json();
  assert.equal(cancellation.noticeKind, "cancellation");
  assert.match(cancellation.draft, /às 11:00.*foi cancelada/);
  assert.doesNotMatch(cancellation.draft, /Link da reunião|Local:/);
  const cancellationJob = await queue(cancellation, "meeting-notice-canceled");
  await processChatOutboundJobs({jobId: cancellationJob.jobId, limit: 1});
  await processChatOutboundJobs({jobId: cancellationJob.jobId, limit: 1});
  assert.deepEqual(simulatedWhatsAppTexts, [current.draft, cancellation.draft]);
});

test("discarding an unbooked suggestion does not offer a cancellation message", async () => {
  const f = await customerRequestFixture();
  const canceled = await patch(request({status: "canceled"}), f.context);
  assert.equal(canceled.status, 200);
  assert.equal((await canceled.json()).customerNoticeKind, null);
  const headers = {authorization: `Bearer ${token}`};
  const notice = await prepareNoticeRoute(new Request(`http://localhost/notice?chatId=${f.chat.id}`, {headers}), f.context);
  assert.equal(notice.status, 409);
});
test("both real approval routes refuse an undated AI draft without approving its review", async () => {
  const f = await fixture();
  const first = await patch(request({status: "scheduled"}), {params: Promise.resolve({tenantId, appointmentId: f.appointment.id})});
  const second = await reviewRoute(request({decision: "approved"}), {params: Promise.resolve({tenantId, actionId: f.review.id})});
  assert.equal(first.status, 400); assert.equal(second.status, 400);
  assert.equal((await f.appointment.get()).data()?.status, "draft"); assert.equal((await f.review.get()).data()?.status, "pending_approval");
});
test("chosen range, review decision and appointment history commit together", async () => {
  const f = await fixture(); await change(f.input);
  assert.equal((await f.appointment.get()).data()?.version, 2); assert.equal((await f.appointment.get()).data()?.startAt, startAt);
  assert.equal((await f.review.get()).data()?.status, "approved"); assert.equal((await f.lead.collection("events").get()).size, 1);
});
test("direct confirmation of a draft with a real time also completes the pending review", async () => {
  const f = await fixture();
  const range = { startAt: "2026-11-20T15:00:00.000Z", endAt: "2026-11-20T16:00:00.000Z" };
  const response = await patch(request({status: "confirmed", ...range}),
    {params: Promise.resolve({tenantId, appointmentId: f.appointment.id})});
  assert.equal(response.status, 200);
  assert.equal((await f.appointment.get()).get("status"), "confirmed");
  assert.equal((await f.review.get()).get("status"), "approved");
});
test("stale revision, deleted appointment and revoked access produce no change", async () => {
  for (const scenario of ["revision", "delete", "access"] as const) {
    const f = await fixture();
    if (scenario === "revision") await f.appointment.update({title: "Alteração humana"});
    if (scenario === "delete") await f.appointment.delete();
    if (scenario === "access") await adminDb.collection("users").doc(uid).update({status: "blocked"});
    const expectedCode = {revision: "appointment_version_conflict", delete: "appointment_not_found", access: "user_blocked"}[scenario];
    try {await assert.rejects(change(f.input), (error: unknown) => error instanceof Error && (error as {code?: string}).code === expectedCode);} finally {if (scenario === "access") await adminDb.collection("users").doc(uid).update({status: "active"});}
    assert.equal((await f.review.get()).data()?.status, "pending_approval"); assert.equal((await f.lead.collection("events").get()).size, 0);
    if (scenario === "delete") assert.equal((await f.appointment.get()).exists, false);
  }
});
test("concurrent confirmations for the same seller and range accept only one", async () => {
  const a = await fixture(), b = await fixture();
  const date = {startAt: "2026-11-21T14:00:00.000Z", endAt: "2026-11-21T15:00:00.000Z"};
  const results = await Promise.allSettled([change({...a.input, patch: {status: "scheduled", ...date}}), change({...b.input, patch: {status: "scheduled", ...date}})]);
  assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
  const failure = results.find(item => item.status === "rejected"); assert.ok(failure?.status === "rejected" && failure.reason instanceof AppointmentChangeError && failure.reason.code === "appointment_conflict");
});

test("canceling through the appointment API frees its time and a replay does not repeat the history event", async () => {
  const f = await fixture();
  const competing = await fixture();
  const range = { startAt: "2027-01-19T17:00:00.000Z", endAt: "2027-01-19T18:00:00.000Z" };
  await change({ ...f.input, patch: { status: "scheduled", ...range } });
  const scheduled = await f.appointment.get();
  const cancel = {
    status: "canceled",
    expectedVersion: scheduled.get("version"),
    expectedRevision: `${scheduled.updateTime!.seconds}:${scheduled.updateTime!.nanoseconds}`,
  };
  const context = { params: Promise.resolve({ tenantId, appointmentId: f.appointment.id }) };

  await assert.rejects(change({ ...competing.input, patch: { status: "scheduled", ...range } }),
    (error) => error instanceof AppointmentChangeError && error.code === "appointment_conflict");
  const result = await patch(request(cancel), context);
  assert.equal(result.status, 200);
  assert.equal((await f.appointment.get()).get("status"), "canceled");
  assert.equal((await f.appointment.get()).get("startAt"), range.startAt);
  await change({ ...competing.input, patch: { status: "scheduled", ...range } });

  const replay = await patch(request(cancel), context);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).unchanged, true);
  assert.equal((await f.lead.collection("events").get()).size, 2);
});

test("a confirmed appointment keeps its status after rescheduling, with overlap and replay checked by the route", async () => {
  const f = await fixture(), other = await fixture();
  const oldRange = { startAt: "2027-01-03T14:00:00.000Z", endAt: "2027-01-03T15:00:00.000Z" };
  const occupied = { startAt: "2027-01-04T14:00:00.000Z", endAt: "2027-01-04T15:00:00.000Z" };
  const available = { startAt: "2027-01-05T14:00:00.000Z", endAt: "2027-01-05T15:00:00.000Z" };
  await f.appointment.update({ status: "confirmed", ...oldRange });
  await other.appointment.update({ status: "scheduled", ...occupied });
  const before = await f.appointment.get();
  const revision = { expectedVersion: 1, expectedRevision: `${before.updateTime!.seconds}:${before.updateTime!.nanoseconds}` };
  const context = { params: Promise.resolve({ tenantId, appointmentId: f.appointment.id }) };
  const overlapping = await patch(request({ ...revision, ...occupied }), context);
  assert.equal(overlapping.status, 409);
  assert.equal((await overlapping.json()).code, "appointment_conflict");
  assert.ok((await f.appointment.get()).updateTime!.isEqual(before.updateTime!));
  const saved = await patch(request({ ...revision, ...available }), context);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).appointmentId, f.appointment.id);
  const replay = await patch(request({ ...revision, ...available }), context);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).unchanged, true);
  const thirdRange = { startAt: "2027-01-06T14:00:00.000Z", endAt: "2027-01-06T15:00:00.000Z" };
  const stale = await patch(request({ ...revision, ...thirdRange }), context);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "appointment_version_conflict");
  const after = await f.appointment.get();
  assert.equal(after.get("status"), "confirmed");
  assert.equal(after.get("startAt"), available.startAt);
  assert.equal(after.get("endAt"), available.endAt);
  assert.equal(after.get("ownerUserId"), uid);
  assert.equal((await f.lead.collection("events").get()).size, 1);
});
test("audit failure rolls back the appointment and its linked review", async () => {
  const f = await fixture(), {Transaction} = await import("firebase-admin/firestore"), original = Transaction.prototype.create;
  const hook = mock.method(Transaction.prototype, "create", function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if (args[0].path.includes("/events/appointment_")) throw new Error("QA_APPOINTMENT_AUDIT_FAILURE");
    return original.apply(this, args);
  });
  try {await assert.rejects(change({...f.input, patch: {status: "scheduled", startAt: "2026-11-22T14:00:00Z", endAt: "2026-11-22T15:00:00Z"}}), /QA_APPOINTMENT_AUDIT_FAILURE/);} finally {hook.mock.restore();}
  assert.equal((await f.appointment.get()).data()?.status, "draft"); assert.equal((await f.review.get()).data()?.status, "pending_approval");
});
test("an old pending AI review cannot reopen a completed appointment", async () => {
  const f = await fixture(); await f.appointment.update({status: "completed", startAt, endAt});
  await assert.rejects(change({...f.input, expected: await f.appointment.get(), review: {snapshot: await f.review.get(), decision: "approved"}}),
    (error: unknown) => error instanceof AppointmentChangeError && error.code === "appointment_review_state_changed");
  assert.equal((await f.appointment.get()).data()?.status, "completed"); assert.equal((await f.review.get()).data()?.status, "pending_approval");
});
test("conflicts beyond the former first 500 appointments are still checked", async () => {
  const f = await fixture(), conflict = adminDb.collection("appointments").doc(`${tenantId}_zz_conflict`);
  for (let offset = 0; offset < 501; offset += 250) {
    const batch = adminDb.batch();
    for (let index = offset; index < Math.min(offset + 250, 501); index++) batch.set(adminDb.collection("appointments").doc(`${tenantId}_bulk_${String(index).padStart(4, "0")}`), {
      tenantId, leadId: "another_lead", ownerUserId: "another_seller", status: "scheduled", startAt: "2026-11-24T14:00:00Z", endAt: "2026-11-24T15:00:00Z",
    });
    await batch.commit();
  }
  await conflict.set({tenantId, leadId: "another_lead", ownerUserId: uid, status: "scheduled", startAt: "2026-11-24T14:00:00Z", endAt: "2026-11-24T15:00:00Z"});
  const ordered = await adminDb.collection("appointments").where("tenantId", "==", tenantId).get();
  assert.ok(ordered.docs.findIndex(row => row.id === conflict.id) >= 500);
  await assert.rejects(change({...f.input, patch: {status: "scheduled", startAt: "2026-11-24T14:00:00Z", endAt: "2026-11-24T15:00:00Z"}}),
    (error: unknown) => error instanceof AppointmentChangeError && error.code === "appointment_conflict");
  assert.equal((await f.review.get()).data()?.status, "pending_approval");
});
test("invalid calendar dates and dates without timezone are rejected by the real appointment API", async () => {
  const f = await fixture();
  for (const value of ["2026-02-30T14:00:00Z", "2026-11-20T14:00", "not-a-date"]) {
    const result = await patch(request({status: "scheduled", startAt: value, endAt}), {params: Promise.resolve({tenantId, appointmentId: f.appointment.id})});
    assert.equal(result.status, 400);
  }
  assert.equal((await f.appointment.get()).data()?.status, "draft");
});
test("a manager demoted before commit cannot clear the appointment owner", async () => {
  const f = await fixture(), user = adminDb.collection("users").doc(uid), member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  await user.update({role: "client_agent"}); await member.set({tenantId, userId: uid, role: "client_agent", status: "active", capabilities: ["edit_leads"]});
  try {
    await assert.rejects(change({...f.input, patch: {ownerUserId: null}}), (error: unknown) => error instanceof AppointmentChangeError && error.code === "appointment_transfer_denied");
  } finally {
    await user.update({role: "client_owner"}); await member.set({tenantId, userId: uid, role: "client_owner", status: "active"});
  }
  assert.equal((await f.appointment.get()).data()?.ownerUserId, uid);
});
function creation(f: Awaited<ReturnType<typeof fixture>>, day: string): Parameters<typeof create>[0] {
  return {tenantId, userId: uid, userName: "Gestor fictício", leadId: f.lead.id, requestId: `${f.appointment.id}_create`,
    data: {title: "Novo compromisso", type: "reuniao", status: "scheduled", startAt: `${day}T14:00:00.000Z`, endAt: `${day}T15:00:00.000Z`, location: null, meetingUrl: null, notes: null}};
}

const closedReservation = () => Object.assign(new Error("3 INVALID_ARGUMENT: Transaction is invalid or closed."), {code: 3});
type AppointmentTransaction = (tx: FirebaseFirestore.Transaction) => Promise<unknown>;

test("a closed booking attempt is retried with a fresh transaction and saves one appointment and receipt", async () => {
  const f = await fixture(), input = creation(f, "2027-04-10");
  const run = adminDb.runTransaction.bind(adminDb);
  let attempts = 0;
  const hook = mock.method(adminDb, "runTransaction", (write: AppointmentTransaction) => {
    if (++attempts !== 1) return run(write);
    return run(async tx => {
      await write(tx);
      throw closedReservation();
    });
  });
  let booked;
  try {
    booked = await create(input);
    assert.equal(attempts, 2);
  } finally {hook.mock.restore();}
  const saved = await adminDb.collection("appointments").doc(booked.appointmentId).get();
  assert.equal(saved.get("status"), "scheduled");
  assert.equal(saved.get("startAt"), input.data.startAt);
  assert.equal((await f.lead.collection("events").get()).size, 1);
  assert.deepEqual(await create(input), {...booked, deduped: true});
});

test("the retry returns the real conflict if another request takes the slot after a closed attempt", async () => {
  const contender = await fixture(), winner = await fixture(), available = creation(winner, "2027-04-11");
  const run = adminDb.runTransaction.bind(adminDb);
  let attempts = 0;
  const hook = mock.method(adminDb, "runTransaction", async (write: AppointmentTransaction) => {
    if (++attempts !== 1) return run(write);
    const closed = closedReservation();
    await assert.rejects(run(async tx => {
      await write(tx);
      throw closed;
    }), error => error === closed);
    await create(available);
    throw closed;
  });
  try {
    const response = await patch(request({status: "scheduled", startAt: available.data.startAt, endAt: available.data.endAt}),
      {params: Promise.resolve({tenantId, appointmentId: contender.appointment.id})});
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "appointment_conflict");
    assert.equal(attempts, 3);
  } finally {hook.mock.restore();}
  assert.equal((await contender.appointment.get()).get("status"), "draft");
  assert.equal((await contender.review.get()).get("status"), "pending_approval");
  assert.equal((await contender.lead.collection("events").get()).size, 0);
  assert.equal((await winner.lead.collection("events").get()).size, 1);
});

test("a persistently closed transaction reports temporary unavailability without claiming a conflict", async () => {
  const f = await fixture(), next = creation(f, "2027-04-12");
  const context = {params: Promise.resolve({tenantId, appointmentId: f.appointment.id})};
  let attempts = 0;
  const hook = mock.method(adminDb, "runTransaction", async () => {
    attempts++;
    throw closedReservation();
  });
  try {
    const response = await patch(request({status: "scheduled", startAt: next.data.startAt, endAt: next.data.endAt}), context);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "appointment_calendar_unavailable");
    assert.equal(attempts, 2);
  } finally {hook.mock.restore();}
  assert.equal((await f.appointment.get()).get("status"), "draft");
  assert.equal((await f.review.get()).get("status"), "pending_approval");
});

test("concurrent creation and confirmation share the same calendar reservation", async () => {
  const a = await fixture(), b = await fixture(), input = creation(a, "2026-12-01");
  const results = await Promise.allSettled([create(input), change({...b.input, patch: {status: "scheduled", startAt: input.data.startAt, endAt: input.data.endAt}})]);
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1);
  const failure = results.find(row => row.status === "rejected");
  assert.equal(failure?.reason?.code, "appointment_conflict", failure?.reason?.message);
  const reservations = await adminDb.collection("appointments").where("tenantId", "==", tenantId)
    .where("ownerUserId", "==", uid).where("startAt", "==", input.data.startAt).get();
  assert.equal(reservations.size, 1);
  assert.equal(reservations.docs[0].get("status"), "scheduled");
});
test("two concurrent manual creates cannot book the same seller and range", async () => {
  const a = await fixture(), b = await fixture();
  const results = await Promise.allSettled([create(creation(a, "2026-12-02")), create(creation(b, "2026-12-02"))]);
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1);
  const failure = results.find(row => row.status === "rejected"); assert.ok(failure?.status === "rejected" && failure.reason.code === "appointment_conflict");
});
test("manual request replay preserves later edits and never restores a removed appointment", async () => {
  const f = await fixture(), input = creation(f, "2026-12-03"), first = await create(input);
  const ref = adminDb.collection("appointments").doc(first.appointmentId);
  await ref.update({title: "Edição humana", status: "canceled"}); const before = await ref.get();
  const second = await create(input); assert.equal(second.appointmentId, first.appointmentId); assert.equal(second.deduped, true);
  assert.ok((await ref.get()).updateTime!.isEqual(before.updateTime!));
  await assert.rejects(create({...input, data: {...input.data, title: "Pedido diferente"}}), (error: unknown) => error instanceof AppointmentChangeError && error.code === "appointment_request_conflict");
  await ref.delete(); await assert.rejects(create(input), (error: unknown) => error instanceof AppointmentChangeError && error.code === "appointment_request_removed");
  assert.equal((await ref.get()).exists, false);
});
test("creation audit failure rolls back the appointment, reservation and client history", async () => {
  const f = await fixture(), input = creation(f, "2026-12-04"), {Transaction} = await import("firebase-admin/firestore"), original = Transaction.prototype.create;
  const before = await adminDb.collection("tenant_settings").doc(tenantId).get();
  const hook = mock.method(Transaction.prototype, "create", function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if (args[0].path.startsWith("audit_logs/appointment_created_")) throw new Error("QA_APPOINTMENT_CREATE_AUDIT_FAILURE");
    return original.apply(this, args);
  });
  try {await assert.rejects(create(input), /QA_APPOINTMENT_CREATE_AUDIT_FAILURE/);} finally {hook.mock.restore();}
  const rows = await adminDb.collection("appointments").where("tenantId", "==", tenantId).where("leadId", "==", f.lead.id).get();
  assert.equal(rows.size, 1); assert.equal((await f.lead.collection("events").get()).size, 0);
  assert.ok((await adminDb.collection("tenant_settings").doc(tenantId).get()).updateTime!.isEqual(before.updateTime!));
});
test("real POST request replay returns the same appointment without repeating creation", async () => {
  const f = await fixture(), input = creation(f, "2026-12-05");
  const body = {...input.data, leadId: f.lead.id, requestId: input.requestId};
  const call = () => createRoute(new Request("http://localhost/appointments", {method: "POST", headers: {authorization: `Bearer ${token}`, "content-type": "application/json"}, body: JSON.stringify(body)}), {params: Promise.resolve({tenantId})});
  const a = await call(); assert.equal(a.status, 200); const first = await a.json();
  const b = await call(); assert.equal(b.status, 200); const second = await b.json();
  assert.equal(second.id, first.id); assert.equal(second.deduped, true);
});

test("the real creation API saves the selected owner and duration and checks access to the customer", async () => {
  const f = await fixture();
  const assigneeId = `${tenantId}_agenda_seller`;
  const user = adminDb.collection("users").doc(uid);
  const member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  await adminDb.collection("users").doc(assigneeId).set({
    tenantId, role: "client_agent", status: "active", name: "Responsável da Agenda",
  });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${assigneeId}`).set({
    tenantId, userId: assigneeId, role: "client_agent", status: "active",
  });
  const input = creation(f, "2027-01-20");
  const endAt = "2027-01-20T14:30:00.000Z";
  const body = { ...input.data, endAt, leadId: f.lead.id, ownerUserId: assigneeId, requestId: input.requestId };
  const call = (values: object) => createRoute(new Request("http://localhost/appointments", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(values),
  }), { params: Promise.resolve({ tenantId }) });

  const denied = await call(body);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "commercial_record_access_denied");
  await f.lead.update({ ownerId: assigneeId });
  const saved = await call(body);
  assert.equal(saved.status, 200);
  const { id } = await saved.json();
  const stored = await adminDb.collection("appointments").doc(id).get();
  assert.equal(stored.get("ownerUserId"), assigneeId);
  assert.equal(stored.get("ownerName"), "Responsável da Agenda");
  assert.equal(stored.get("startAt"), input.data.startAt);
  assert.equal(stored.get("endAt"), endAt);

  await user.update({ role: "client_agent" });
  await member.set({ tenantId, userId: uid, role: "client_agent", status: "active", capabilities: ["edit_leads"] });
  try {
    const limited = await call({ ...body, leadId: null, requestId: `${input.requestId}_limited` });
    assert.equal(limited.status, 403);
    assert.equal((await limited.json()).code, "appointment_owner_denied");
  } finally {
    await user.update({ role: "client_owner" });
    await member.set({ tenantId, userId: uid, role: "client_owner", status: "active" });
  }
});

test("manual creation rejects a replaced parent and revoked actor without creating records", async () => {
  for (const scenario of ["parent", "actor"] as const) {
    const f = await fixture(), input = {...creation(f, "2026-12-06"), expectedLead: await f.lead.get()};
    const user = adminDb.collection("users").doc(uid);
    if (scenario === "parent") {await f.lead.delete(); await f.lead.set({tenantId, ownerId: uid});}
    else await user.update({status: "blocked"});
    try {
      await assert.rejects(create(input), (error: unknown) => error instanceof Error &&
        (error as {code?: string}).code === (scenario === "parent" ? "appointment_lead_changed" : "user_blocked"));
    } finally {if (scenario === "actor") await user.update({status: "active"});}
    assert.equal((await adminDb.collection("appointments").where("tenantId", "==", tenantId).where("leadId", "==", f.lead.id).get()).size, 1);
    assert.equal((await f.lead.collection("events").get()).size, 0);
  }
});
