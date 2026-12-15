import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import { GET, DELETE as deleteLead } from "@/app/api/tenant/[tenantId]/leads/[leadId]/route";
import { GET as getFieldHistory, PATCH as correctField } from "@/app/api/tenant/[tenantId]/leads/[leadId]/conversation-field/route";
import { POST as bulkDelete } from "@/app/api/tenant/[tenantId]/leads/bulk-delete/route";
import { GET as getInboxChat } from "@/app/api/tenant/[tenantId]/chats/[chatId]/route";
import { GET as readInboxHandoff, POST as returnInboxToAi } from "@/app/api/tenant/[tenantId]/chats/[chatId]/commercial-handoff/route";
import { DELETE as purgeFromTrash, POST as restoreFromTrash } from "@/app/api/tenant/[tenantId]/trash/route";
import { GET as getConversationOpportunities, POST as changeConversationOpportunity } from "@/app/api/tenant/[tenantId]/chats/[chatId]/commercial-opportunity/route";
import { PATCH as selectConversationContextRoute } from "@/app/api/tenant/[tenantId]/chats/[chatId]/commercial-context/route";
import { getUnambiguousConversationLead } from "@/lib/server/crm/conversation-commercial-context";
import { commercialCrmGeneration, readCommercialCrmFields } from "@/lib/server/commercial-os/crm-fields";
import { getConversationCaseRoute, recordRoutedCommercialEvent, switchActiveCommercialCase } from "@/lib/server/commercial-os/case-routing";
import { commercialProviderDispatchFenceRef } from "@/lib/server/commercial-os/provider-dispatch-fence";
import { commercialCaseWorkRef } from "@/lib/server/commercial-os/case-work-queue";
import { runCommercialCaseCycle } from "@/lib/server/commercial-os/case-cycle";
import { executeCommercialTextAction } from "@/lib/server/commercial-os/text-executor";
import { observePersistedInboundMessage } from "@/lib/server/commercial-os/shadow-ingest";
import { getCommercialCase, getCommercialHandoffPacket, transferCommercialCase } from "@/lib/server/commercial-os/case-store";
import { claimCommercialAction, proposeCommercialAction } from "@/lib/server/commercial-os/action-store";
import { extractCurrentIntakeMemory } from "@/lib/server/commercial-os/intake-memory";
import { getCommercialCaseContext } from "@/lib/server/commercial-os/case-context";
import { buildCommercialHandoffPacket } from "@/lib/server/commercial-os/handoff-packet";
import { createCaseCommitment, transitionCaseCommitment } from "@/lib/server/commercial-os/case-commitments";
import { createOperatingPlanVersion, activateOperatingPlanVersion } from "@/lib/server/commercial-os/operating-plan";
import { seedCommercialOsExecutionCertificate } from "./helpers/commercial-os-certification.mts";
import { deleteTenantLead, restoreTenantTrash } from "@/lib/server/tenant-data-deletion";
import { InboundOpportunityUnlinked, isInboundOpportunityUnlinked, mergeInboundChatPreservingLead,
  requireInboundOpportunityIntake } from "@/lib/server/messaging/inbound-chat-lead";
import { recordInboundLead } from "@/lib/server/lead-intake";
import { whatsappChatIdentityId } from "@/lib/server/whatsapp-chat-identity";
import { CANONICAL_INBOUND_EVENT_VERSION } from "@/lib/server/messaging/inbound-event";
import { FieldValue, Transaction } from "firebase-admin/firestore";

const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST);
const suffix = randomUUID().slice(0, 12), uid = `crm-fields-${suffix}`;
const tenants: string[] = [];
const previous = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
let token = "";

before(async () => {
  if (!enabled) return;
  assert.match(process.env.FIREBASE_PROJECT_ID!, /^demo-/);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST!, /^127\.0\.0\.1:\d+$/);
  assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST!, /^127\.0\.0\.1:\d+$/);
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  const email = `${uid}@qa.invalid`, password = "CrmLocalOnly2026!";
  await Promise.all([adminAuth.createUser({ uid, email, password }),
    adminDb.collection("users").doc(uid).set({ uid, role: "client_admin", status: "active" })]);
  const result = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(result.status, 200);
  token = (await result.json()).idToken;
});

after(async () => {
  if (!enabled) return;
  if (previous === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous;
  for (const tenantId of tenants) {
    for (const name of ["contacts", "leads", "chats", "chat_state", "messages", "jobs", "deletion_audits", "deletion_certificates", "tenant_channels", "tenant_users", "tenant_entitlements", "tenant_settings", "tenant_trash",
      "commercial_cases_v1", "commercial_source_claims_v1", "commercial_conversation_routes_v1",
      "commercial_operating_plan_heads_v1", "commercial_os_activations_v1", "commercial_os_case_work_v1", "commercial_provider_dispatch_fences_v1",
      "commercial_provider_message_bindings_v1"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", tenantId).get();
      await Promise.all(rows.docs.map((row) => adminDb.recursiveDelete(row.ref)));
    }
  }
  await Promise.all([adminDb.collection("users").doc(uid).delete(), adminAuth.deleteUser(uid)]);
  await adminDb.terminate();
});

async function company(segment: string, label: string, question: string) {
  const tenantId = `crm-fields-${segment}-${suffix}`;
  tenants.push(tenantId);
  await Promise.all([
    adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, role: "client_admin", status: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, ai: true } }),
  ]);
  await createOperatingPlanVersion({ tenantId, versionId: "setup", businessType: segment, name: "Plano QA",
    ...(segment === "switch" ? { entryAssignment: { roleId: "sales", assignee: { kind: "agent", id: "sales" } } as const } : {}),
    roles: [{ roleId: "sales", assignees: [{ kind: "agent", id: "sales" }], actions: { send_text: "execute", send_media: "deny" } }],
    intakeFields: [{ fieldId: "primary", label, question, required: true }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "setup", expectedRevision: 0, activationId: "setup" });
  await seedCommercialOsExecutionCertificate(tenantId);
  return tenantId;
}

async function opportunity(tenantId: string, name: string) {
  const ref = adminDb.collection("leads").doc(`${tenantId}-${name}`);
  await ref.set({ tenantId, ownerId: uid, nome: "Cliente QA", telefone: "5531999999901", contactId: `${tenantId}-same-contact`,
    recordKind: "opportunity", opportunityTitle: name, customFields: { preserve: "Manual" } });
  return ref;
}

async function message(tenantId: string, chatId: string, text: string, timing?: { providerOccurredAtMs: number }) {
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId, sender: "client", text, ...(timing ? { ...timing,
    inboundCanonicalVersion: CANONICAL_INBOUND_EVENT_VERSION, receivedAt: FieldValue.serverTimestamp() } : {}) });
  return recordRoutedCommercialEvent({ tenantId, chatId, sourceId: `message:${source.id}`, kind: "customer_message",
    referenceId: source.id });
}

async function fieldsFor(tenantId: string, lead: FirebaseFirestore.DocumentReference) {
  return (await readCommercialCrmFields(tenantId, lead.id, commercialCrmGeneration(await lead.get())))
    .flatMap(({ fields }) => fields);
}

const scenarios = [
  { segment: "retail", label: "Tamanho", question: "Qual tamanho você quer?", first: "G", correction: "M" },
  { segment: "real_estate", label: "Bairro", question: "Em qual bairro você procura?", first: "Centro", correction: "Savassi" },
  { segment: "services", label: "Serviço de interesse", question: "Qual serviço você procura?", first: "consultoria", correction: "tráfego pago" },
];

test("configured retail, real-estate and service fields appear in the authenticated CRM after a customer correction", { skip: !enabled }, async () => {
  for (const fixture of scenarios) {
    const { segment, label, question, first, correction } = fixture;
    const tenantId = await company(segment, label, question);
    const lead = await opportunity(tenantId, "first"), other = await opportunity(tenantId, "second");
    const chat = adminDb.collection("chats").doc(`${lead.id}-chat`);
    await chat.set({ tenantId, leadId: lead.id, channel: "whatsapp", contactPhone: "5531999999901" });
    await message(tenantId, chat.id, `Quero ${first}`);
    const extract = (quote: string) => extractCurrentIntakeMemory({ tenantId, caseId: chat.id }, async () => ({
      model: "fixture", candidates: [{ fieldId: "primary", quote }],
    }));
    assert.equal((await extract(first)).count, 1);
    assert.equal((await fieldsFor(tenantId, lead))[0]?.value, first);
    const next = await message(tenantId, chat.id, `Na verdade, prefiro ${correction}`);
    assert.equal((await extract(correction)).count, 1);
    assert.equal((await extract(correction)).count, 0);
    assert.deepEqual(await fieldsFor(tenantId, other), []);
    const response = await GET(new Request("http://localhost/lead", { headers: { authorization: `Bearer ${token}` } }),
      { params: Promise.resolve({ tenantId, leadId: lead.id }) });
    assert.equal(response.status, 200);
    const detail = await response.json();
    assert.deepEqual(detail.commercialCaseFields[0].fields, [{ key: "primary", label, value: correction, source: "customer", revision: 2 }]);
    const stored = (await lead.collection("commercial_case_fields_v1").limit(1).get()).docs[0];
    const [proof] = Object.values(stored.get("fields")) as Array<{ evidenceSourceId: string }>;
    assert.equal(proof?.evidenceSourceId, next.event.sourceId);
    assert.equal((await lead.get()).get("customFields.preserve"), "Manual");
  }
});

test("CRM corrections update case memory, retain provenance and resist stale or unauthorized changes", { skip: !enabled }, async () => {
  const tenantId = await company("review", "Tamanho", "Qual tamanho você quer?");
  const lead = await opportunity(tenantId, "first"), other = await opportunity(tenantId, "second");
  const chat = adminDb.collection("chats").doc(`${lead.id}-chat`);
  const phone = "5531999999901";
  await chat.set({ tenantId, leadId: lead.id, channel: "whatsapp", channelId: "channel-1", contactPhone: phone });
  const first = await message(tenantId, chat.id, "Quero tamanho G");
  const extract = (quote: string) => extractCurrentIntakeMemory({ tenantId, caseId: chat.id }, async () => ({
    model: "fixture", candidates: [{ fieldId: "primary", quote }],
  }));
  await extract("G");
  const target = { tenantId, caseId: chat.id };
  const owner = { kind: "agent", id: "sales" } as const;
  const assigned = await transferCommercialCase({ ...target, expectedVersion: (await getCommercialCase(target))!.version,
    to: owner, transferId: "assign-for-review", reason: "Atendimento pela Altum" });
  const priorAction = { ...target, actionId: "about-old-size" };
  await proposeCommercialAction({ ...priorAction, expectedVersion: assigned.caseVersion, requestedBy: owner,
    roleId: "sales", kind: "send_text", targetId: phone, text: "Você quer o tamanho G, certo?" });
  const current = (await fieldsFor(tenantId, lead))[0]!;
  const url = `http://localhost/conversation-field?caseId=${encodeURIComponent(chat.id)}&key=primary`;
  const headers = { authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const context = { params: Promise.resolve({ tenantId, leadId: lead.id }) };
  const review = (body: { value: string; expectedRevision: number; requestId: string }, leadId = lead.id) =>
    correctField(new Request(url, { method: "PATCH", headers, body: JSON.stringify(body) }),
      { params: Promise.resolve({ tenantId, leadId }) });
  const edit = { value: "M", expectedRevision: current.revision, requestId: randomUUID() };
  assert.equal((await review(edit, other.id)).status, 404);
  assert.equal((await correctField(new Request(url, { method: "PATCH", body: JSON.stringify(edit) }), context)).status, 401);
  const fenceRef = commercialProviderDispatchFenceRef({ tenantId, chatId: chat.id });
  await fenceRef.set({ tenantId, chatId: chat.id, status: "dispatching", expiresAtMs: Date.now() + 60_000 });
  assert.equal((await review(edit)).status, 409);
  await fenceRef.delete();
  const parallelEdit = { ...edit, requestId: randomUUID() };
  const raced = await Promise.all([review(edit), review(parallelEdit)]);
  assert.deepEqual(raced.map((res) => res.status).sort(), [200, 409]);
  const applied = raced[0].ok ? edit : parallelEdit;
  assert.equal((await review(applied)).status, 200);
  assert.equal((await review({ ...applied, value: "GG" })).status, 409);
  await assert.rejects(() => claimCommercialAction(priorAction), /stale_action_authority/);
  const corrected = (await getCommercialCaseContext({ tenantId, caseId: chat.id }));
  assert.equal(corrected.facts[0]?.actorId, uid);
  assert.equal(corrected.facts[0]?.value, "M");
  assert.equal(corrected.events.at(-1)?.sourceId, corrected.facts[0]?.evidenceSourceId);
  assert.equal(corrected.events.at(-1)?.message, null);
  assert.equal(corrected.events[0]?.sourceId, first.event.sourceId);
  assert.deepEqual((await fieldsFor(tenantId, lead))[0], { key: "primary", label: "Tamanho", value: "M", source: "team", revision: 2 });
  await message(tenantId, chat.id, "Tamanho GG");
  assert.equal((await extract("GG")).count, 0);
  const clear = { value: "", expectedRevision: 2, requestId: randomUUID() };
  assert.equal((await review(clear)).status, 200);
  assert.equal((await review(clear)).status, 200);
  await message(tenantId, chat.id, "Tamanho antigo GG", { providerOccurredAtMs: Date.now() - 10 * 60_000 });
  assert.equal((await extract("GG")).count, 0);
  await message(tenantId, chat.id, "Continuando nossa conversa");
  const resumed = await getCommercialCaseContext({ tenantId, caseId: chat.id, limit: 1 });
  assert.equal(resumed.hasEarlierEvents, true);
  assert.equal(resumed.facts[0]?.value, "");
  assert.equal(resumed.facts[0]?.mode, "human_correction");
  assert.equal((await fieldsFor(tenantId, lead))[0]?.value, "");
  assert.deepEqual(await fieldsFor(tenantId, other), []);
  const membershipRef = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  await membershipRef.update({ role: "client_viewer" });
  assert.equal((await review({ value: "P", expectedRevision: 3, requestId: randomUUID() })).status, 403);
  const history = await getFieldHistory(new Request(url, { headers }), context);
  assert.equal(history.status, 200);
  const revisions = (await history.json()).revisions;
  assert.deepEqual(revisions.map(({ revision, value, source }: { revision: number; value: string; source: string }) => [revision, value, source]),
    [[3, "", "team"], [2, "M", "team"], [1, "G", "customer"]]);
  assert.ok(revisions[0].actorName);
  assert.equal(revisions[2].actorName, null);
  assert.equal((await extractCurrentIntakeMemory({ tenantId, caseId: chat.id }, async () => ({ model: "fixture", candidates: [] }))).count, 0);
  await message(tenantId, chat.id, "Escolhi tamanho PP");
  assert.equal((await extract("PP")).count, 1);
  assert.deepEqual((await fieldsFor(tenantId, lead))[0], { key: "primary", label: "Tamanho", value: "PP", source: "customer", revision: 4 });
  await lead.update({ ownerId: "another-user" });
  assert.equal((await getFieldHistory(new Request(url, { headers }), context)).status, 403);
});

test("the authenticated handoff shows corrected facts and active commitments, without serving removed quotes", { skip: !enabled }, async () => {
  const tenantId = await company("handoff", "Tamanho", "Qual tamanho você quer?");
  const lead = await opportunity(tenantId, "first");
  const chat = adminDb.collection("chats").doc(lead.id + "-chat");
  const channel = adminDb.collection("tenant_channels").doc(lead.id + "-channel");
  await channel.set({ tenantId, type: "whatsapp", status: "active", provider: "evolution", channelScope: "shared" });
  await chat.set({ tenantId, leadId: lead.id, channel: "whatsapp", channelId: channel.id, contactPhone: "5531999999901" });
  const original = await message(tenantId, chat.id, "Quero tamanho G");
  const target = { tenantId, caseId: chat.id, transferId: "team-review" };
  const agent = { kind: "agent", id: "sales" } as const;
  const human = { kind: "human", id: uid } as const;
  await extractCurrentIntakeMemory(target, async () => ({ model: "fixture", candidates: [{ fieldId: "primary", quote: "G" }] }));
  await transferCommercialCase({ ...target, transferId: "assign-agent", expectedVersion: (await getCommercialCase(target))!.version,
    to: agent, reason: "Atendimento inicial" });
  const context = await getCommercialCaseContext(target);
  const reason = "Conferir o pedido: Quero tamanho G";
  const packet = buildCommercialHandoffPacket({ context, triggerSourceId: original.event.sourceId,
    transferId: target.transferId, to: human, reason });
  await transferCommercialCase({ ...target, expectedVersion: context.version, to: human, reason,
    handoffPacket: packet, expectedPlan: { versionId: "setup", revision: 1 } });

  const headers = { authorization: "Bearer " + token, "Content-Type": "application/json" };
  const requestHandoff = () => readInboxHandoff(new Request("http://localhost/handoff", { headers }),
    { params: Promise.resolve({ tenantId, chatId: chat.id }) });
  const readHandoff = async () => {
    const result = await requestHandoff();
    assert.equal(result.status, 200);
    return (await result.json()).handoff;
  };
  const initial = await readHandoff();
  assert.deepEqual(initial.facts.map(({ label, value }: { label: string; value: string }) => [label, value]), [["Tamanho", "G"]]);
  assert.equal(initial.latestCustomerRequest.text, "Quero tamanho G");

  const correction = await correctField(new Request("http://localhost/conversation-field?caseId=" +
    encodeURIComponent(chat.id) + "&key=primary", { method: "PATCH", headers,
    body: JSON.stringify({ value: "M", expectedRevision: 1, requestId: randomUUID() }) }),
  { params: Promise.resolve({ tenantId, leadId: lead.id }) });
  assert.equal(correction.status, 200);

  const promise = adminDb.collection("messages").doc();
  await promise.set({ tenantId, chatId: chat.id, sender: "agent", text: "Vou confirmar a retirada." });
  const promiseEvent = await recordRoutedCommercialEvent({ tenantId, chatId: chat.id, sourceId: "message:" + promise.id,
    kind: "human_message", referenceId: promise.id });
  const commitmentId = "pickup-followup";
  await createCaseCommitment({ ...target, commitmentId, title: "Confirmar retirada", dueAtMs: Date.now() + 45_000,
    createdBy: human, assignedTo: human, promiseSourceId: promiseEvent.event.sourceId,
    expectedCaseVersion: (await getCommercialCase(target))!.version });
  const updated = await readHandoff();
  assert.deepEqual(updated.facts.map(({ label, value }: { label: string; value: string }) => [label, value]), [["Tamanho", "M"]]);
  assert.deepEqual(updated.openCommitments.map(({ title }: { title: string }) => title), ["Confirmar retirada"]);

  const cancellation = await message(tenantId, chat.id, "Já retirei, pode cancelar o retorno.");
  await transitionCaseCommitment({ ...target, commitmentId, transitionId: "cancel-pickup-followup", to: "canceled",
    expectedCaseVersion: (await getCommercialCase(target))!.version, evidence: { kind: "message", sourceId: cancellation.event.sourceId } });
  await adminDb.collection("messages").doc(original.event.referenceId).update({ contentUnavailable: true });
  const redacted = await readHandoff();
  assert.equal(redacted.latestCustomerRequest, null);
  assert.deepEqual(redacted.recentMessages, []);
  assert.deepEqual(redacted.openCommitments, []);
  assert.equal(redacted.reason, "Confira o atendimento na conversa.");
  assert.equal(redacted.facts[0]?.value, "M");

  const snapshot = await getCommercialHandoffPacket(target);
  assert.equal(snapshot?.facts[0]?.value, "G");
  assert.equal(snapshot?.latestCustomerRequest?.text, "Quero tamanho G");

  // Inbox-only viewers may see the handoff, but not facts protected by CRM access.
  await adminDb.collection("tenant_entitlements").doc(tenantId).update({ "modules.crm": false });
  assert.deepEqual((await readHandoff()).facts, []);
  await channel.update({ tenantId: "another-tenant" });
  assert.equal((await requestHandoff()).status, 403);
});

test("moving a chat across opportunities holds automation until a separate case and protects old CRM facts", { skip: !enabled }, async () => {
  const tenantId = await company("parallel", "Produto", "Qual produto você procura?");
  const first = await opportunity(tenantId, "first"), second = await opportunity(tenantId, "second");
  const chat = adminDb.collection("chats").doc(`${first.id}-chat`);
  await chat.set({ tenantId, leadId: first.id, channel: "whatsapp" });
  await message(tenantId, chat.id, "Quero camisa");
  const extract = (caseId: string, quote: string) => extractCurrentIntakeMemory({ tenantId, caseId }, async () => ({
    model: "fixture", candidates: [{ fieldId: "primary", quote }],
  }));
  await extract(chat.id, "camisa");
  await chat.update({ leadId: second.id });
  const routed = await message(tenantId, chat.id, "Essa oportunidade agora é de boné");
  assert.equal(routed.requiresHumanReview, true);
  assert.equal((await extractCurrentIntakeMemory({ tenantId, caseId: chat.id }, async () => assert.fail("unassigned request"))).status, "skipped");
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");
  assert.deepEqual(await fieldsFor(tenantId, second), []);

  const secondCase = `${chat.id}-second`;
  await switchActiveCommercialCase({ tenantId, chatId: chat.id, switchId: "separate", toCaseId: secondCase,
    expectedRouteVersion: 1, reason: "Segunda negociação" });
  await message(tenantId, chat.id, "Na segunda negociação eu quero boné");
  await extract(secondCase, "boné");
  assert.equal((await fieldsFor(tenantId, second))[0]?.value, "boné");
  assert.equal((await getCommercialCaseContext({ tenantId, caseId: chat.id })).facts[0]?.value, "camisa");
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");

  const recreated = (await first.get()).data()!;
  const deleted = await deleteTenantLead({ tenantId, leadId: first.id });
  assert.equal((await first.collection("commercial_case_fields_v1").get()).empty, true);
  assert.ok(deleted.trashId);
  await restoreTenantTrash({ tenantId, trashId: deleted.trashId });
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");
  await first.delete();
  await first.create(recreated);
  assert.deepEqual(await fieldsFor(tenantId, first), []);
});

test("an authenticated operator can switch and revisit opportunities without leaking work or delayed messages", { skip: !enabled }, async () => {
  const tenantId = await company("switch", "Produto", "Qual produto você procura?");
  const first = await opportunity(tenantId, "Camisa"), second = await opportunity(tenantId, "Boné");
  const unrelated = await opportunity(tenantId, "Outro cliente");
  const chat = adminDb.collection("chats").doc(`${first.id}-chat`);
  await Promise.all([
    chat.set({ tenantId, leadId: first.id, channel: "whatsapp", assignedTo: uid, status: "open" }),
    adminDb.collection("contacts").doc(`${tenantId}-same-contact`).set({ tenantId, leadIds: [first.id, second.id] }),
    adminDb.collection("contacts").doc(`${tenantId}-other-contact`).set({ tenantId, leadIds: [unrelated.id] }),
    unrelated.update({ contactId: `${tenantId}-other-contact`, telefone: "5531999999904" }),
  ]);
  await message(tenantId, chat.id, "Quero camisa");
  const extract = (caseId: string, quote: string) => extractCurrentIntakeMemory({ tenantId, caseId }, async () => ({
    model: "fixture", candidates: [{ fieldId: "primary", quote }],
  }));
  await extract(chat.id, "camisa");
  const human = adminDb.collection("messages").doc();
  await human.set({ tenantId, chatId: chat.id, sender: "agent", senderId: uid, text: "Vou atender você." });
  const context = { params: Promise.resolve({ tenantId, chatId: chat.id }) };
  const headers = { authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const removeFirst = () => deleteLead(new Request("http://localhost/lead", { method: "DELETE", headers }),
    { params: Promise.resolve({ tenantId, leadId: first.id }) });
  const blockedRemoval = await removeFirst();
  assert.equal(blockedRemoval.status, 409);
  assert.match((await blockedRemoval.json()).error, /vincule outra oportunidade/);
  const blockedBulk = await bulkDelete(new Request("http://localhost/leads/bulk-delete", { method: "POST", headers,
    body: JSON.stringify({ ids: [unrelated.id, second.id, first.id] }) }), { params: Promise.resolve({ tenantId }) });
  assert.equal(blockedBulk.status, 409);
  assert.ok((await unrelated.get()).exists && (await first.get()).exists && (await second.get()).exists);
  assert.ok((await adminDb.collection("tenant_trash").where("tenantId", "==", tenantId).get()).empty);
  const endpoint = "http://localhost/commercial-opportunity";
  const list = () => getConversationOpportunities(new Request(endpoint, { headers }), context);
  const switchTo = (body: object, auth = true) => changeConversationOpportunity(new Request(endpoint, {
    method: "POST", headers: auth ? headers : { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), context);
  assert.equal((await list()).status, 409);
  await recordRoutedCommercialEvent({ tenantId, chatId: chat.id, sourceId: `message:${human.id}`,
    kind: "human_message", referenceId: human.id, humanTakeover: true });

  const initial = await list();
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get("cache-control"), "no-store");
  const { current, options } = await initial.json();
  assert.deepEqual(options, [{ id: second.id, title: "Boné" }]);
  assert.equal(current.expectedLeadId, first.id);
  assert.equal(current.ownerUserId, uid);
  const request = { ...current, switchId: "choose-cap", targetLeadId: second.id };
  assert.equal((await switchTo(request, false)).status, 401);
  assert.equal((await switchTo({ ...request, targetLeadId: unrelated.id })).status, 409);
  assert.equal((await switchTo({ ...request, expectedCaseVersion: current.expectedCaseVersion - 1 })).status, 409);
  const fence = commercialProviderDispatchFenceRef({ tenantId, chatId: chat.id });
  await fence.set({ tenantId, chatId: chat.id, status: "dispatching", expiresAtMs: Date.now() + 60_000 });
  const paused = await switchTo(request);
  assert.equal(paused.status, 409);
  assert.equal((await paused.json()).code, "opportunity_send_in_progress");
  await fence.delete();

  const originalCreate = Transaction.prototype.create;
  const failedSelection = mock.method(Transaction.prototype, "create", function (this: Transaction, ref: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.WithFieldValue<FirebaseFirestore.DocumentData>) {
    if (ref.parent.id === "commercial_context_events") throw new Error("QA_MANAGED_SELECTION_FAILURE");
    return originalCreate.call(this, ref, data);
  });
  try {
    assert.equal((await switchTo({ ...request, switchId: "selection-proof-failure" })).status, 500);
    assert.equal((await chat.get()).get("leadId"), first.id);
    assert.equal((await getConversationCaseRoute({ tenantId, chatId: chat.id }))?.version, current.expectedRouteVersion);
  } finally { failedSelection.mock.restore(); }

  const late = adminDb.collection("messages").doc();
  await late.set({ tenantId, chatId: chat.id, sender: "client", text: "Na verdade, camisa M." });
  const firstOpportunityTime = Date.now() - 5000;
  const requests = await Promise.all([switchTo(request), switchTo({ ...request, switchId: "competing" })]);
  assert.deepEqual(requests.map(result => result.status).sort(), [200, 409]);
  const entered = await getConversationCaseRoute({ tenantId, chatId: chat.id });
  assert.ok(entered && entered.activeCaseId !== chat.id);
  const confirmedRequest = requests[0].ok ? request : { ...request, switchId: "competing" };
  const repeated = await switchTo(confirmedRequest);
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).status, "duplicate");
  assert.deepEqual((await getCommercialCase({ tenantId, caseId: entered.activeCaseId }))?.owner, { kind: "human", id: uid });
  assert.equal((await chat.get()).get("leadId"), second.id);
  const answeringTarget = await getUnambiguousConversationLead({ tenantId, chatId: chat.id });
  assert.ok(answeringTarget.ok, "The real Inbox switch must also select the target for conversation intelligence");
  assert.equal(answeringTarget.leadId, second.id);
  assert.ok(answeringTarget.selectionId);
  assert.equal((await chat.collection("commercial_context_events").get()).size, 1);
  const selectedChat = await chat.get();
  const bypass = await selectConversationContextRoute(new Request(endpoint, { method: "PATCH", headers,
    body: JSON.stringify({ revision: `${selectedChat.updateTime!.seconds}:${selectedChat.updateTime!.nanoseconds}`,
      requestId: "bypass-live-case", mode: "opportunity", leadId: first.id }) }), context);
  assert.equal(bypass.status, 409);
  assert.equal((await bypass.json()).code, "managed_context_required");
  assert.equal((await chat.get()).get("leadId"), second.id);
  for (const staleLink of [first.id, null]) {
    await mergeInboundChatPreservingLead({ chatRef: chat, tenantId, observedLeadId: staleLink,
      discoveredLeadId: first.id, patch: { lastMessage: "Mensagem do webhook" } });
    assert.equal((await chat.get()).get("leadId"), second.id);
  }
  assert.equal((await chat.get()).get("lastMessage"), "Mensagem do webhook");
  const providerLate = adminDb.collection("messages").doc();
  await providerLate.set({ tenantId, chatId: chat.id, sender: "client", text: "Tenho outra dúvida da camisa.",
    receivedAt: FieldValue.serverTimestamp(), inboundCanonicalVersion: 1, providerOccurredAtMs: firstOpportunityTime });
  const delayedAtProvider = await recordRoutedCommercialEvent({ tenantId, chatId: chat.id,
    sourceId: `message:${providerLate.id}`, kind: "customer_message", referenceId: providerLate.id, queueWork: true });
  assert.equal(delayedAtProvider.caseId, chat.id);
  assert.equal(delayedAtProvider.requiresHumanReview, true);
  const newMessage = await message(tenantId, chat.id, "Na nova negociação eu quero boné.");
  assert.equal(newMessage.caseId, entered.activeCaseId);
  assert.equal((await extract(entered.activeCaseId, "boné")).count, 1);

  const ownedByChat = adminDb.collection("jobs").doc(`${chat.id}-history`);
  await ownedByChat.set({ tenantId, leadId: first.id, chatId: chat.id, status: "completed", receipt: "message-delivered" });
  const formerOpportunity = await removeFirst();
  assert.equal(formerOpportunity.status, 200);
  const archived = await formerOpportunity.json();
  assert.equal(archived.chats, 0);
  assert.equal((await first.get()).exists, false);
  assert.equal((await chat.get()).get("leadId"), second.id);
  assert.ok((await late.get()).exists && (await human.get()).exists);
  assert.equal((await ownedByChat.get()).get("receipt"), "message-delivered");
  assert.ok((await adminDb.collection("tenant_trash").where("parentTrashId", "==", archived.trashId).get()).empty);
  assert.deepEqual((await (await list()).json()).options, []);
  const recovered = await restoreFromTrash(new Request("http://localhost/trash", { method: "POST", headers,
    body: JSON.stringify({ trashId: archived.trashId }) }), { params: Promise.resolve({ tenantId }) });
  assert.equal(recovered.status, 200);
  assert.equal((await chat.get()).get("leadId"), second.id);
  assert.equal((await getConversationCaseRoute({ tenantId, chatId: chat.id }))?.activeCaseId, entered.activeCaseId);

  const afterSwitch = await list();
  assert.equal(afterSwitch.status, 200);
  const back = await afterSwitch.json();
  assert.deepEqual(back.options, [{ id: first.id, title: "Camisa" }]);
  assert.equal((await switchTo({ ...back.current, switchId: "choose-shirt", targetLeadId: first.id })).status, 200);
  const restored = await getConversationCaseRoute({ tenantId, chatId: chat.id });
  assert.equal(restored?.activeCaseId, chat.id);
  const activeBeforeLate = await getCommercialCase({ tenantId, caseId: chat.id });
  const lateInput = { tenantId, chatId: chat.id, sourceId: `message:${late.id}`, kind: "customer_message" as const,
    referenceId: late.id, queueWork: true };
  const quarantined = await recordRoutedCommercialEvent(lateInput);
  assert.equal(quarantined.caseId, chat.id);
  assert.equal(quarantined.requiresHumanReview, true);
  assert.equal((await recordRoutedCommercialEvent(lateInput)).status, "duplicate");
  assert.equal((await getCommercialCase({ tenantId, caseId: chat.id }))?.version, activeBeforeLate?.version);
  assert.equal((await adminDb.collection("commercial_os_case_work_v1").where("tenantId", "==", tenantId).get()).size, 0);
  assert.ok(!(await getCommercialCaseContext({ tenantId, caseId: chat.id })).events.some(event => event.referenceId === late.id));
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");
  assert.equal((await fieldsFor(tenantId, second))[0]?.value, "boné");
  assert.equal((await chat.get()).get("assignedTo"), uid);

  const removeSecond = await deleteLead(new Request("http://localhost/lead", { method: "DELETE", headers }),
    { params: Promise.resolve({ tenantId, leadId: second.id }) });
  assert.equal(removeSecond.status, 200);
  const secondArchive = await removeSecond.json();
  const purged = await purgeFromTrash(new Request("http://localhost/trash", { method: "DELETE", headers,
    body: JSON.stringify({ trashId: secondArchive.trashId }) }), { params: Promise.resolve({ tenantId }) });
  assert.equal(purged.status, 200);
  assert.equal((await purged.json()).storageObjectCount, 0);
  assert.equal((await chat.get()).get("leadId"), first.id);
  assert.ok((await late.get()).exists && (await human.get()).exists);
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");
  // Existing history still protects the last active record after its alternate was purged.
  assert.equal((await removeFirst()).status, 409);

  const channelId = `${tenantId}-channel`, phone = "5531999999901";
  await Promise.all([
    chat.update({ channelId, contactPhone: phone }),
    adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp" }),
  ]);
  const keepConversation = { ...(await (await list()).json()).current, switchId: "keep-inbox", targetLeadId: null };
  assert.equal((await switchTo(keepConversation)).status, 200);
  assert.equal((await (await switchTo(keepConversation)).json()).status, "duplicate");
  assert.equal((await chat.get()).get("leadId"), null);
  assert.equal((await chat.get()).get("opportunityUnlinked"), true);
  assert.equal((await chat.get()).get("assignedTo"), uid);
  const neutral = await getConversationCaseRoute({ tenantId, chatId: chat.id });
  assert.ok(neutral && neutral.activeCaseId !== chat.id);
  const archiveLast = await removeFirst();
  assert.equal(archiveLast.status, 200);
  assert.equal((await first.get()).exists, false);
  assert.equal((await getInboxChat(new Request("http://localhost/chat", { headers }), context)).status, 200);
  assert.equal((await (await getInboxChat(new Request("http://localhost/chat", { headers }), context)).json()).lead, null);
  assert.ok((await late.get()).exists && (await human.get()).exists);
  assert.deepEqual((await (await list()).json()).options, []);

  const scope = { tenantId, channel: "whatsapp" as const, channelId, contact: phone,
    identityId: whatsappChatIdentityId({ tenantId, channelId, phone }) };
  assert.equal(await isInboundOpportunityUnlinked(scope), true);
  await assert.rejects(() => recordInboundLead({ tenantId, sourceType: "whatsapp_inbound", sourceLabel: "WhatsApp de teste", channel: "whatsapp", nome: "Cliente QA", telefone: phone },
    requireInboundOpportunityIntake(scope)), InboundOpportunityUnlinked);
  await mergeInboundChatPreservingLead({ chatRef: chat, tenantId, observedLeadId: null, discoveredLeadId: first.id, patch: { lastMessage: "Mensagem nova" } });
  assert.equal((await chat.get()).get("leadId"), null);
  const fresh = adminDb.collection("messages").doc();
  await fresh.create({ tenantId, chatId: chat.id, sender: "client", text: "Tenho um pedido diferente." });
  const kept = await recordRoutedCommercialEvent({ tenantId, chatId: chat.id, sourceId: `message:${fresh.id}`,
    kind: "customer_message", referenceId: fresh.id, queueWork: true });
  assert.equal(kept.caseId, neutral.activeCaseId);
  assert.equal(kept.requiresHumanReview, true);
  assert.ok((await adminDb.collection("commercial_os_case_work_v1").where("tenantId", "==", tenantId).get()).empty);
  const unlinkedVersions = (await (await list()).json()).current;
  const prematureReturn = await returnInboxToAi(new Request("http://localhost/commercial-handoff", { method: "POST", headers,
    body: JSON.stringify({ caseId: neutral.activeCaseId, transferId: "premature-return", expectedVersion: unlinkedVersions.expectedCaseVersion }) }), context);
  assert.equal(prematureReturn.status, 409);
  assert.match((await prematureReturn.json()).error, /Vincule uma oportunidade/);
  assert.equal((await switchTo({ ...unlinkedVersions, switchId: "wrong-customer", targetLeadId: unrelated.id })).status, 409);
  const createNew = { ...unlinkedVersions, switchId: "new-deal", targetLeadId: null, createTitle: "Pedido novo" };
  assert.equal((await (await switchTo(createNew)).json()).status, "created");
  assert.equal((await (await switchTo(createNew)).json()).status, "duplicate");
  const newChoices = await (await list()).json();
  assert.equal(newChoices.options.length, 1);
  assert.equal(newChoices.options[0].title, "Pedido novo");
  assert.equal((await switchTo({ ...newChoices.current, switchId: "attach-new", targetLeadId: newChoices.options[0].id })).status, 200);
  assert.equal((await chat.get()).get("leadId"), newChoices.options[0].id);
  assert.equal((await chat.get()).get("opportunityUnlinked"), undefined);
  const oldArchive = await archiveLast.json();
  const restoreOld = await restoreFromTrash(new Request("http://localhost/trash", { method: "POST", headers,
    body: JSON.stringify({ trashId: oldArchive.trashId }) }), { params: Promise.resolve({ tenantId }) });
  assert.equal(restoreOld.status, 200);
  assert.equal((await chat.get()).get("leadId"), newChoices.options[0].id);
  assert.equal((await fieldsFor(tenantId, first))[0]?.value, "camisa");

  const active = await getConversationCaseRoute({ tenantId, chatId: chat.id });
  assert.ok(active?.lastOpportunitySwitchAt);
  const target = { tenantId, caseId: active.activeCaseId, roleId: "sales" };
  const currentLeadId = newChoices.options[0].id;
  const humanReply = adminDb.collection("messages").doc();
  await humanReply.set({ tenantId, chatId: chat.id, sender: "agent", senderId: uid,
    text: "Vou ajudar você com o pedido novo.", deliveryStatus: "sent" });
  await recordRoutedCommercialEvent({ tenantId, chatId: chat.id, kind: "human_message",
    referenceId: humanReply.id, sourceId: `message:${humanReply.id}` });
  const returnVersion = (await getCommercialCase(target))!.version;
  const returnRequest = { caseId: target.caseId, expectedVersion: returnVersion, transferId: "return-new-opportunity" };
  const returnToAgent = () => returnInboxToAi(new Request("http://localhost/commercial-handoff", { method: "POST", headers,
    body: JSON.stringify(returnRequest) }), context);

  await chat.update({ leadId: first.id });
  const mismatched = await returnToAgent();
  assert.equal(mismatched.status, 409);
  assert.match((await mismatched.json()).error, /vínculo com a oportunidade mudou/);
  assert.deepEqual((await getCommercialCase(target))?.owner, { kind: "human", id: uid });
  await chat.update({ leadId: currentLeadId });

  const beforeReturnMs = active.lastOpportunitySwitchAt.toMillis() + 1;
  // Leave one whole provider second between the switch and the release.
  await delay(Math.max(0, beforeReturnMs + 1_050 - Date.now()));
  const returned = await returnToAgent();
  assert.equal(returned.status, 200, await returned.clone().text());
  assert.equal((await returned.json()).status, "transferred");
  const replay = await returnToAgent();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).status, "duplicate");
  assert.equal((await chat.get()).get("assignedTo"), null);
  assert.equal((await adminDb.collection("leads").doc(currentLeadId).get()).get("ownerId"), uid);
  assert.deepEqual((await getCommercialCase(target))?.owner, { kind: "agent", id: "sales" });
  assert.equal((await runCommercialCaseCycle(target, { selectModel: async () => assert.fail("the return must await a customer turn") })).status, "idle");

  async function delayedDelivery(text: string) {
    const source = adminDb.collection("messages").doc();
    await source.set({ tenantId, chatId: chat.id, sender: "client", text, type: "text",
      inboundCanonicalVersion: CANONICAL_INBOUND_EVENT_VERSION, providerOccurredAtMs: beforeReturnMs,
      createdAt: new Date(beforeReturnMs), receivedAt: FieldValue.serverTimestamp() });
    return source;
  }
  const delayedBefore = await delayedDelivery("Uma mensagem enviada enquanto a equipe atendia.");
  const observe = (messageId: string) => observePersistedInboundMessage({ tenantId, chatId: chat.id, messageId });
  assert.equal(await observe(delayedBefore.id), "created");
  assert.equal(await observe(delayedBefore.id), "duplicate");
  assert.equal((await commercialCaseWorkRef(target).get()).exists, false);
  assert.equal((await runCommercialCaseCycle(target, { selectModel: async () => assert.fail("a late message must stay in review") })).status, "idle");

  const next = adminDb.collection("messages").doc();
  await next.set({ tenantId, chatId: chat.id, sender: "client", text: "Podemos seguir com o pedido novo?", type: "text",
    createdAt: FieldValue.serverTimestamp() });
  await chat.update({ lastClientMessageAt: FieldValue.serverTimestamp() });
  assert.deepEqual(await observe(next.id), { status: "queued", caseId: target.caseId });
  const versionWithWork = (await getCommercialCase(target))?.version;
  const delayedAfter = await delayedDelivery("Outra mensagem antiga entregue depois da pergunta nova.");
  assert.equal(await observe(delayedAfter.id), "created");
  assert.equal((await getCommercialCase(target))?.version, versionWithWork);
  assert.equal((await commercialCaseWorkRef(target).get()).get("latestSourceId"), `message:${next.id}`);

  const delivered: string[] = [];
  const result = await runCommercialCaseCycle(target, {
    extractMemory: async () => ({ status: "skipped", count: 0 }),
    selectModel: async ({ context }) => {
      assert.equal(context.caseId, target.caseId);
      const texts = context.events.flatMap(event => event.message ? [event.message.text] : []);
      assert.deepEqual(texts, ["Vou ajudar você com o pedido novo.", "Podemos seguir com o pedido novo?"]);
      return { model: "fixture", candidate: { outcome: "ask_field", fieldId: "primary", roleId: "", request: "", reason: "" } };
    },
    sendText: (action) => executeCommercialTextAction(action, {
      resolveChannel: async () => ({ id: channelId, tenantId, source: "tenant_channel",
        provider: "evolution", phoneNumberId: "fixture", accessToken: "test" }),
      sendText: async (_channel, outgoing) => {
        delivered.push(outgoing.text);
        assert.equal(outgoing.to, phone);
        return { provider: "evolution", externalMessageId: `switch-return-${suffix}`, payload: {} };
      },
    }),
  });
  assert.equal(result.status, "action_processed");
  assert.equal(result.sendStatus, "accepted");
  assert.deepEqual(delivered, ["Qual produto você procura?"]);
  assert.equal((await getCommercialCaseContext(target)).events.at(-1)?.message?.text, delivered[0]);
  assert.equal((await runCommercialCaseCycle(target, { selectModel: async () => assert.fail("the fresh turn already received an answer") })).status, "idle");
});
