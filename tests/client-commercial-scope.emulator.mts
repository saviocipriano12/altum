import assert from "node:assert/strict";
import test, { after, before } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "",
  CRM_ACTIVITY_CURSOR_KEY: "ca".repeat(32),
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET: getAppointments } = await import("../app/api/tenant/[tenantId]/appointments/route.ts");
const { GET: getFollowUps } = await import("../app/api/tenant/[tenantId]/follow-ups/route.ts");
const { GET: getLead } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/route.ts");
const { GET: getBudget } = await import("../app/api/tenant/[tenantId]/budgets/[budgetId]/route.ts");
const { GET: getFinance } = await import("../app/api/tenant/[tenantId]/finance/route.ts");
const { GET: getReviews, POST: prepareReview } = await import("../app/api/tenant/[tenantId]/commercial-agent/actions/route.ts");
const { PATCH: decideReview } = await import("../app/api/tenant/[tenantId]/commercial-agent/actions/[actionId]/route.ts");
const tenantId = `qa_commercial_link_${Date.now()}`;
const userId = `${tenantId}_agent`;
const peerId = `${tenantId}_peer`;
const ownLead = `${tenantId}_own_lead`;
const secondLead = `${tenantId}_second_lead`;
const peerLead = `${tenantId}_private_lead`;
const foreignLead = `${tenantId}_outside_lead`;
const refs: FirebaseFirestore.DocumentReference[] = [];
const appointmentId = (leadId: string) => `${leadId}_appointment`;
const taskId = (leadId: string) => `${leadId}_task`;
const budgetId = (leadId: string) => `${leadId}_proposal`;
const financeId = (leadId: string) => `${leadId}_receivable`;
const exactReview = tenantId + "_review_exact";
const oldReview = tenantId + "_review_older";
const pendingReviews = Array.from({length: 26}, (_, index) => tenantId + "_work_pending_" + String(index).padStart(3, "0"));
const contestedReview = tenantId + "_review_contested";
const wrongLeadReview = tenantId + "_review_crossed";
const itemIds = (body: { items: Array<{ id: string }> }) => body.items.map(({ id }) => id);
let token = "";
let peerToken = "";
const password = "TestFixtureOnly2026!";

async function signIn(email: string) {
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).idToken as string;
}

before(async () => {
  const email = `${userId}@qa.invalid`;
  const peerEmail = `${peerId}@qa.invalid`;
  await adminAuth.createUser({ uid: userId, email, password });
  await adminAuth.createUser({ uid: peerId, email: peerEmail, password });
  const batch = adminDb.batch();
  function write(collection: string, id: string, data: FirebaseFirestore.DocumentData) {
    const ref = adminDb.collection(collection).doc(id);
    refs.push(ref);
    batch.set(ref, data);
  }
  write("users", userId, { tenantId, role: "client_agent", status: "active" });
  write("tenant_users", `${tenantId}_${userId}`, { tenantId, userId, role: "client_agent", status: "active",
    capabilities: ["edit_leads", "manage_commercial"] });
  write("users", peerId, {tenantId, role: "client_admin", status: "active"});
  write("tenant_users", `${tenantId}_${peerId}`, {tenantId, userId: peerId, role: "client_admin", status: "active"});
  write("tenant_entitlements", tenantId, { tenantId, mode: "custom", modules: { crm: true, automation: false } });
  for (const leadId of [ownLead, secondLead, peerLead, foreignLead]) {
    const scope = leadId === foreignLead ? `${tenantId}_different` : tenantId;
    const ownerId = leadId === peerLead ? peerId : userId;
    write("leads", leadId, { tenantId: scope, ownerId, nome: "Contato de teste", email: "private@qa.invalid", pipelineStage: "captado" });
    write("appointments", appointmentId(leadId), { tenantId: scope, ownerId, leadId, startAt: "2027-01-15T13:00:00.000Z" });
    write("lead_tasks", taskId(leadId), { tenantId: scope, ownerId, leadId, title: "Retorno de teste", status: "pending" });
    write("orcamentos", budgetId(leadId), { tenantId: scope, leadId, titulo: "Proposta de teste", status: "Aprovado", valorTotal: 1400 });
    write("financeiro", financeId(leadId), { tenantId: scope, ownerId, leadId, orcamentoId: budgetId(leadId), tipo: "Receita", status: "pendente", valor: 1400 });
  }
  write("financeiro", tenantId + "_incorrect_link", { tenantId, leadId: secondLead, orcamentoId: budgetId(ownLead), valor: 50 });
  write("financeiro", tenantId + "_malformed", { tenantId, ownerId: userId, leadId: false, valor: 50 });
  write("financeiro", `asaas_subscription_${tenantId}`, { tenantId, ownerId: userId, contractAutoBilling: true, valor: 50 });
  const review = { tenantId, type: "review_charge", leadId: ownLead, status: "approved",
    payload: { budgetId: budgetId(ownLead) }, amount: 1400, updatedAt: new Date("2026-12-10T11:00:00Z") };
  for (let index = 0; index < 205; index++) {
    write("commercial_agent_actions", tenantId + "_000_" + index, {
      ...review, leadId: secondLead, payload: { budgetId: budgetId(secondLead) },
    });
  }
  write("commercial_agent_actions", exactReview, review);
  write("commercial_agent_actions", oldReview, { ...review, status: "rejected", updatedAt: new Date("2026-12-09T11:00:00Z") });
  write("commercial_agent_actions", tenantId + "_review_wrong_lead", { ...review, leadId: secondLead });
  write("commercial_agent_actions", tenantId + "_review_wrong_type", { ...review, type: "review_proposal" });
  write("commercial_agent_actions", tenantId + "_review_wrong_tenant", { ...review, tenantId: tenantId + "_different" });
  const pending = {tenantId, type: "review_charge", leadId: secondLead, status: "pending_approval",
    referenceCollection: "orcamentos", referenceId: budgetId(secondLead), amount: 1400};
  for (let index = 0; index < 75; index++) write("commercial_agent_actions", tenantId + "_hidden_" + index, {...pending, leadId: peerLead});
  for (const id of pendingReviews) write("commercial_agent_actions", id, pending);
  write("commercial_agent_actions", tenantId + "_work_expired", {...pending, expiresAt: new Date(Date.now() - 60_000)});
  write("commercial_agent_actions", tenantId + "_work_foreign", {...pending, tenantId: tenantId + "_different"});
  write("commercial_agent_actions", contestedReview, pending);
  write("commercial_agent_actions", wrongLeadReview, {...pending, referenceId: budgetId(ownLead)});
  await batch.commit();
  [token, peerToken] = await Promise.all([signIn(email), signIn(peerEmail)]);
});

after(async () => {
  const batch = adminDb.batch();
  for (const ref of refs) batch.delete(ref);
  await batch.commit();
  await adminAuth.deleteUser(userId);
  await adminAuth.deleteUser(peerId);
  await adminDb.terminate();
});

function request(params: Record<string, string> = {}, bearer = token) {
  return new Request(`http://127.0.0.1/qa?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${bearer}` } });
}

const context = { params: Promise.resolve({ tenantId }) };

test("appointment deep links return only the selected appointment in an accessible opportunity", async () => {
  const exact = await getAppointments(request({ appointmentId: appointmentId(ownLead), leadId: ownLead }), context);
  assert.equal(exact.status, 200);
  assert.deepEqual(itemIds(await exact.json()), [appointmentId(ownLead)]);
  for (const params of [
    { appointmentId: appointmentId(ownLead), leadId: secondLead },
    { appointmentId: appointmentId(peerLead), leadId: peerLead },
    { appointmentId: appointmentId(foreignLead), leadId: foreignLead },
  ]) {
    const response = await getAppointments(request(params), context);
    assert.equal(response.status, 200);
    assert.deepEqual(itemIds(await response.json()), []);
  }
  const scoped = await getAppointments(request({ leadId: secondLead }), context);
  assert.deepEqual(itemIds(await scoped.json()), [appointmentId(secondLead)]);
});

test("manual returns work with the CRM entitlement and retain the assignment check", async () => {
  assert.equal((await getFollowUps(request(), context)).status, 403);
  for (const [leadId, ids] of [[ownLead, [taskId(ownLead)]], [peerLead, []], [foreignLead, []]] as const) {
    const response = await getFollowUps(request({ leadId, view: "agenda" }), context);
    assert.equal(response.status, 200);
    assert.deepEqual(itemIds(await response.json()), ids);
  }
});

test("the compact client lookup respects the tenant and assignment and omits unnecessary details", async () => {
  const compact = (leadId: string) => getLead(request({ view: "compact" }), { params: Promise.resolve({ tenantId, leadId }) });
  const response = await compact(ownLead);
  assert.equal(response.status, 200);
  const { lead } = await response.json();
  assert.equal(lead.id, ownLead);
  assert.equal(lead.pipelineStage, "captado");
  assert.equal(Object.hasOwn(lead, "email"), false);
  assert.equal((await compact(peerLead)).status, 403);
  const denied = await compact(foreignLead);
  assert.equal(denied.status, 403);
  assert.equal(Object.hasOwn(await denied.json(), "lead"), false);
});

test("the CRM profile reads only its four latest AI signals and skips the unused handoff transcript", async t => {
  const batch = adminDb.batch();
  function seed(collection: string, id: string, data: FirebaseFirestore.DocumentData) {
    const ref = adminDb.collection(collection).doc(id);
    refs.push(ref);
    batch.set(ref, { tenantId, ...data });
  }
  const chatId = `${ownLead}_profile_chat`;
  seed("chats", chatId, { leadId: ownLead, lastMessage: "Pedido de demonstração", lastMessageTime: new Date() });
  seed("messages", `${chatId}_in`, { chatId, leadId: ownLead, sender: "client", text: "Posso ver uma demonstração?", createdAt: new Date() });
  const now = Date.now();
  for (let i = 0; i < 65; i++) {
    seed("ai_logs", `${tenantId}_00_unrelated_${i}`, { leadId: secondLead, decision: "skip", createdAt: new Date(now + i) });
  }
  for (let i = 0; i < 6; i++) {
    seed("ai_logs", `${tenantId}_99_target_${i}`, {
      leadId: ownLead, decision: "respond", nextAction: i === 5 ? "confirmar_demonstracao" : "avaliar_proposta",
      createdAt: new Date(now - 60_000 + i),
    });
  }
  seed("ai_logs", `${tenantId}_foreign_signal`, { tenantId: `${tenantId}_different`, leadId: ownLead, decision: "handoff", createdAt: new Date(now + 60_000) });
  await batch.commit();

  const primarySignals = adminDb.collection("ai_logs").where("tenantId", "==", tenantId).where("leadId", "==", ownLead)
    .orderBy("createdAt", "desc").limit(4);
  const prototype = Object.getPrototypeOf(primarySignals) as { get(this: FirebaseFirestore.Query): Promise<FirebaseFirestore.QuerySnapshot> };
  const originalGet = prototype.get;
  const counts: Record<string, number> = {};
  let missingIndex = false;
  t.mock.method(prototype, "get", async function (this: FirebaseFirestore.Query) {
    if (missingIndex && this.isEqual(primarySignals)) throw new Error("The query requires an index.");
    const snapshot = await originalGet.call(this);
    const collection = snapshot.docs[0]?.ref.parent.id;
    if (collection) counts[collection] = (counts[collection] || 0) + snapshot.size;
    return snapshot;
  });

  const lookup = (id: string, view?: string) => getLead(request(view ? { view } : {}), { params: Promise.resolve({ tenantId, leadId: id }) });
  const response = await lookup(ownLead, "profile");
  assert.equal(response.status, 200);
  const profile = await response.json();
  assert.equal(profile.qualification.aiSignal.nextAction, "confirmar_demonstracao");
  assert.equal(profile.relatedChats[0].id, chatId);
  assert.equal(profile.tasks[0].id, taskId(ownLead));
  assert.equal(profile.appointments[0].id, appointmentId(ownLead));
  assert.equal(profile.handoff, undefined);
  assert.equal(profile.schedulingAdapter, undefined);
  assert.equal(counts.ai_logs, 4);
  assert.equal(counts.messages, undefined);
  assert.equal((await lookup(peerLead, "profile")).status, 403);
  assert.equal((await lookup(foreignLead, "profile")).status, 403);

  const complete = await lookup(ownLead);
  assert.equal(complete.status, 200);
  const legacy = await complete.json();
  // The score is recomputed at the time of each request, including its timestamp.
  assert.deepEqual({ ...legacy.qualification, updatedAt: profile.qualification.updatedAt }, profile.qualification);
  assert.equal(legacy.handoff.transcript[0].text, "Posso ver uma demonstração?");
  assert.equal(legacy.schedulingAdapter.provider, "google_calendar");
  assert.equal(counts.messages, 1);

  missingIndex = true;
  counts.ai_logs = 0;
  const contingency = await lookup(ownLead, "profile");
  assert.equal(contingency.status, 200);
  assert.equal((await contingency.json()).qualification.aiSignal.nextAction, "confirmar_demonstracao");
  assert.equal(counts.ai_logs, 6);
});

test("proposal and finance links load only the selected records in the current seller scope", async () => {
  const proposal = await getBudget(request(), { params: Promise.resolve({ tenantId, budgetId: budgetId(ownLead) }) });
  assert.equal(proposal.status, 200);
  assert.equal((await proposal.json()).item.id, budgetId(ownLead));
  const ledger = await getFinance(request({ budgetId: budgetId(ownLead) }), context);
  assert.equal(ledger.status, 200);
  assert.deepEqual(itemIds(await ledger.json()), [financeId(ownLead)]);
  const exact = await getFinance(request({ recordId: financeId(ownLead) }), context);
  assert.equal(exact.status, 200);
  assert.deepEqual(itemIds(await exact.json()), [financeId(ownLead)]);
  for (const recordId of [financeId(foreignLead), tenantId + "_malformed", `asaas_subscription_${tenantId}`]) {
    const response = await getFinance(request({ recordId }), context);
    assert.equal(response.status, 200);
    assert.deepEqual(itemIds(await response.json()), []);
  }
  assert.equal((await getFinance(request({ recordId: financeId(peerLead) }), context)).status, 403);
  assert.equal((await getFinance(request({ budgetId: budgetId(peerLead) }), context)).status, 403);
  assert.equal((await getFinance(request({ budgetId: budgetId(ownLead), recordId: financeId(ownLead) }), context)).status, 400);
});

test("proposal charge reviews reach records beyond the general queue and verify the exact tenant and lead", async () => {
  const general = await getReviews(request(), context);
  assert.equal(general.status, 200);
  const generalIds = itemIds(await general.json());
  assert.equal(generalIds.length, 200);
  assert.ok(!generalIds.includes(exactReview));
  const exact = await getReviews(request({ budgetId: budgetId(ownLead) }), context);
  assert.equal(exact.status, 200);
  assert.equal(exact.headers.get("cache-control"), "no-store");
  assert.deepEqual(itemIds(await exact.json()), [exactReview, oldReview]);
  const approved = await getReviews(request({ budgetId: budgetId(ownLead), status: "approved" }), context);
  assert.deepEqual(itemIds(await approved.json()), [exactReview]);
  assert.equal((await getReviews(request({ budgetId: budgetId(peerLead) }), context)).status, 403);
  assert.equal((await getReviews(request({ budgetId: budgetId(foreignLead) }), context)).status, 404);
  assert.equal((await getReviews(request({ budgetId: "invalid/id" }), context)).status, 400);

  const duplicated = request({ budgetId: budgetId(ownLead) });
  assert.equal((await getReviews(new Request(duplicated.url + "&budgetId=other", duplicated), context)).status, 400);
  assert.equal((await getReviews(new Request(duplicated.url), context)).status, 401);

  const mismatch = new Request("http://127.0.0.1/qa", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ leadId: secondLead, budgetId: budgetId(ownLead), amount: 1400 }),
  });
  assert.equal((await prepareReview(mismatch, context)).status, 404);
});

test("the pending queue traverses restricted windows and more than one visible page without counting history", async () => {
  const response = await getReviews(request({view: "review_queue"}), context);
  assert.equal(response.status, 200);
  const first = await response.json();
  assert.deepEqual(first.items, []);
  assert.ok(first.nextCursor);
  assert.ok(!first.nextCursor.includes("_hidden_"));
  assert.equal((await getReviews(request({view: "review_queue", cursor: first.nextCursor}, peerToken), context)).status, 400);
  assert.equal((await getReviews(request({view: "review_queue", cursor: first.nextCursor + "!"}), context)).status, 400);
  assert.equal((await getReviews(request({view: "review_queue", budgetId: budgetId(ownLead)}), context)).status, 400);

  const rest = await getReviews(request({view: "review_queue", cursor: first.nextCursor}), context);
  assert.equal(rest.status, 200);
  const second = await rest.json();
  assert.equal(second.items.length, 24);
  assert.ok(second.nextCursor);
  const tail = await getReviews(request({view: "review_queue", cursor: second.nextCursor}), context);
  assert.equal(tail.status, 200);
  const third = await tail.json();
  assert.equal(third.nextCursor, null);
  assert.deepEqual([...itemIds(second), ...itemIds(third)], [contestedReview, wrongLeadReview, ...pendingReviews]);
});

test("opposing decisions save a single matching charge approval, timeline event and feedback", async () => {
  const decide = (actionId: string, decision: string, bearer: string) => decideReview(new Request("http://127.0.0.1/qa", {
    method: "PATCH",
    headers: {authorization: `Bearer ${bearer}`, "content-type": "application/json"},
    body: JSON.stringify({decision}),
  }), {params: Promise.resolve({tenantId, actionId})});
  assert.equal((await decide(wrongLeadReview, "approved", token)).status, 404);
  assert.equal((await adminDb.collection("commercial_agent_actions").doc(wrongLeadReview).get()).get("status"), "pending_approval");
  assert.equal((await adminDb.collection("orcamentos").doc(budgetId(ownLead)).get()).get("chargeApprovalStatus"), undefined);

  const proposed = await Promise.all([decide(contestedReview, "approved", token), decide(contestedReview, "rejected", peerToken)]);
  assert.deepEqual(proposed.map(result => result.status).sort(), [200, 409]);
  const winner = await proposed.find(result => result.ok)!.json();
  const approval = await adminDb.collection("commercial_agent_actions").doc(contestedReview).get();
  const budget = await adminDb.collection("orcamentos").doc(budgetId(secondLead)).get();
  assert.equal(approval.get("status"), winner.status);
  assert.equal(budget.get("chargeApprovalStatus"), winner.status);
  assert.equal(budget.get("chargeApprovalStatusBy"), approval.get("reviewedBy"));
  const events = await adminDb.collection("leads").doc(secondLead).collection("events").where("actionId", "==", contestedReview).get();
  const signals = await adminDb.collection("ai_learning_signals").where("tenantId", "==", tenantId).get();
  const summaries = await adminDb.collection("ai_tenant_learning_signal_daily").where("tenantId", "==", tenantId).get();
  refs.push(...[...events.docs, ...signals.docs, ...summaries.docs].map(doc => doc.ref), adminDb.collection("ai_tenant_learning_recommendations").doc(tenantId));
  assert.equal(events.size, 1);
  assert.equal(events.docs[0].get("type"), "commercial_agent_action_" + winner.status);
  assert.equal(signals.size, 1);
  assert.equal(signals.docs[0].get("direction"), winner.status === "approved" ? "positive" : "negative");
});

test("Finance navigates the active issuance queue and can present the newly prepared charge first", async () => {
  const scoped = {view: "charge_queue", leadId: secondLead, chargeId: pendingReviews.at(-1)!};
  const first = await getReviews(request(scoped), context);
  assert.equal(first.status, 200);
  const page = await first.json();
  assert.equal(itemIds(page)[0], pendingReviews.at(-1));
  assert.ok(page.nextCursor);
  const seen = new Set(itemIds(page));
  let cursor: string | null = page.nextCursor;
  for (let count = 0; cursor && count < 12; count++) {
    const next = await getReviews(request({...scoped, cursor}), context);
    assert.equal(next.status, 200);
    const result = await next.json();
    for (const id of itemIds(result)) seen.add(id);
    cursor = result.nextCursor;
  }
  assert.equal(cursor, null);
  for (const id of pendingReviews) assert.ok(seen.has(id));
  assert.ok(![...seen].some(id => /_hidden_|_work_foreign|_work_expired/.test(id)));
  const privateFocus = await getReviews(request({view: "charge_queue", chargeId: tenantId + "_hidden_0"}), context);
  assert.ok(!itemIds(await privateFocus.json()).includes(tenantId + "_hidden_0"));
  assert.equal((await getReviews(request({view: "charge_queue", leadId: peerLead}), context)).status, 403);
  assert.equal((await getReviews(request({...scoped, chargeId: pendingReviews[0], cursor: page.nextCursor}), context)).status, 400);
});
