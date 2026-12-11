import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const projectId = process.env.FIREBASE_AUTH_EMULATOR_HOST
  ? process.env.FIREBASE_PROJECT_ID || "demo-altum-commercial-os"
  : "demo-altum-commercial-os";
assert.match(projectId, /^demo-/);
const firestoreEmulatorHost = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
assert.match(firestoreEmulatorHost, /^127\.0\.0\.1:\d{1,5}$/);
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: firestoreEmulatorHost,
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1" });
const storageEmulated = process.env.FIREBASE_STORAGE_EMULATOR_HOST === "127.0.0.1:9199";
if (storageEmulated) process.env.STORAGE_EMULATOR_HOST = "http://127.0.0.1:9199";
const { adminDb, adminStorage, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET: getCommercialOperation, POST: postCommercialOperation } = await import("../app/api/tenant/[tenantId]/commercial-operations/route.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase, getCurrentCommercialHandoffPacket } = await import("../lib/server/commercial-os/case-store.ts");
const { GET: getHandoff } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/commercial-handoff/route.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { createCommercialSpecialistTask } = await import("../lib/server/commercial-os/specialist-tasks.ts");
const { runPendingOfferTask } = await import("../lib/server/commercial-os/offer-specialist.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const { validateCommercialDecision } = await import("../lib/server/commercial-os/decision-contract.ts");
const { proposeCommercialAction, claimCommercialAction, getCommercialAction, verifyCommercialDispatch } =
  await import("../lib/server/commercial-os/action-store.ts");
const { coordinateCommercialCase } = await import("../lib/server/commercial-os/coordinator.ts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { executeCommercialMediaAction } = await import("../lib/server/commercial-os/media-executor.ts");
const { runCommercialCaseCycle } = await import("../lib/server/commercial-os/case-cycle.ts");
const { persistWhatsappStatusEvents } = await import("../lib/server/whatsapp-delivery-status.ts");
const { runPendingOfferFulfillmentTask } =
  await import("../lib/server/commercial-os/offer-fulfillment-specialist.ts");
const { offerFulfillmentReviewRef, offerFulfillmentReviewRevision, offerFulfillmentNoticeJobId,
  checkOfferFulfillmentAppointment, reviewOfferFulfillment } =
  await import("../lib/server/commercial-os/offer-fulfillment-review.ts");
const { runOfferFulfillmentNoticeJob } =
  await import("../lib/server/commercial-os/offer-fulfillment-notice-job.ts");
const { commitAppointmentChange } = await import("../lib/server/crm/appointment-mutation.ts");
const { fulfillmentNoticeJobId } = await import("../lib/server/commercial-os/offer-fulfillment-confirmation.ts");
const { approveProposalDelivery, proposalDeliveryRevision } =
  await import("../lib/server/commercial-os/proposal-delivery-review.ts");
const { runProposalDeliveryJob, finalizeProposalDelivery } =
  await import("../lib/server/commercial-os/proposal-delivery-job.ts");
const { routeActiveProposalResponse } =
  await import("../lib/server/commercial-os/proposal-response-specialist.ts");
const { reviewProposalResponse } =
  await import("../lib/server/commercial-os/proposal-response-review.ts");
const { decideProposalOutcome, getProposalAcceptanceReceipt, getProposalOutcomeContext, runProposalOutcomePass } =
  await import("../lib/server/commercial-os/proposal-outcome-review.ts");
const { decideProposalNegotiation } =
  await import("../lib/server/commercial-os/proposal-negotiation-review.ts");
const { assertTenantAccess } = await import("../lib/server/tenant.ts");
const { upsertContactProfile } = await import("../lib/server/contact-profile.ts");
const { parseAppointmentStatusRequest, parseAppointmentChangeRequest, parseContextualAppointmentChange } =
  await import("../lib/server/commercial-os/appointment-status.ts");
const { commitProposalMutation } = await import("../lib/server/crm/proposal-mutation.ts");
const { decideProposalQuestion, runProposalQuestionJob } =
  await import("../lib/server/commercial-os/proposal-question-job.ts");
const { getCommercialOperationInbox } = await import("../lib/server/commercial-os/operation-inbox.ts");

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `offers-${suffix}`, serviceId = `service-${suffix}`, propertyId = `property-${suffix}`;
const productId = `product-${suffix}`;
const owner = { kind: "agent" as const, id: "reception" }, phone = "5531999999999";
const sellerId = `seller-${suffix}`, channelId = `channel-${suffix}`;
const caseIds: string[] = [];

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
    "commercial_os_activation_heads_v1", "commercial_provider_dispatch_fences_v1",
    "commercial_os_fulfillment_reviews_v1", "commercial_os_fulfillment_notice_jobs_v1",
    "commercial_os_proposal_delivery_approvals_v1", "commercial_os_proposal_delivery_jobs_v1",
    "commercial_os_proposal_responses_v1", "commercial_os_proposal_outcome_reviews_v1",
    "commercial_os_proposal_negotiation_reviews_v1", "commercial_os_proposal_question_reviews_v1",
    "commercial_os_proposal_question_jobs_v1",
    "appointments", "orcamentos", "leads", "contacts", "contact_identity_aliases", "audit_logs", "financeiro", "jobs"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  for (const caseId of caseIds) {
    await adminDb.collection("chats").doc(caseId).delete();
  }
  const tenantMessages = await adminDb.collection("messages").where("tenantId", "==", tenantId).get();
  await Promise.all(tenantMessages.docs.map((row) => row.ref.delete()));
  await Promise.all([adminDb.collection("kb_docs").doc(serviceId).delete(),
    adminDb.collection("kb_docs").doc(propertyId).delete(),
    adminDb.collection("kb_docs").doc(productId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    adminDb.collection("tenant_users").doc(`${tenantId}_${sellerId}`).delete(),
    adminDb.collection("users").doc(sellerId).delete(),
    adminDb.collection("tenant_channels").doc(channelId).delete()]);
  await adminDb.terminate();
});

async function setup(caseId: string, text: string) {
  const messageId = `message-${caseId}`, sourceId = `incoming-${caseId}`, taskId = `task-${caseId}`;
  caseIds.push(caseId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId, contactPhone: phone });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId, kind: "customer_message",
    referenceId: messageId });
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`,
    expectedVersion: 1, to: owner, reason: "Atendimento" });
  await createCommercialSpecialistTask({ tenantId, caseId, taskId, sourceId, roleId: "offers",
    request: "Buscar somente ofertas autorizadas", requestedBy: owner, expectedVersion: 2,
    planVersionId: "v1", planRevision: 1, taskKind: "offer_search" });
  return { tenantId, caseId, taskId };
}

test("products, services and properties use the same source-checked offer specialist", async (t) => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    timezone: "America/Sao_Paulo",
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${sellerId}`).set({ tenantId,
    userId: sellerId, role: "client_agent", status: "active",
    capabilities: ["respond_inbox", "edit_leads", "manage_commercial"],
    capabilitiesConfigured: true });
  await adminDb.collection("users").doc(sellerId).set({ name: "Vendedor teste", status: "active" });
  await adminDb.collection("tenant_channels").doc(channelId).set({ tenantId,
    provider: "evolution", status: "active", channelScope: "shared" });
  await adminDb.collection("kb_docs").doc(serviceId).set({ tenantId, type: "catalog", useInAi: true,
    kind: "servico", productName: "Gestão de tráfego", content: "Gestão mensal de campanhas.",
    description: "Gestão mensal de campanhas.", priceFrom: 1200, priceTo: 1800, currency: "BRL",
    availability: "active", targetProfile: "Empresas que querem captar clientes" });
  await adminDb.collection("kb_docs").doc(propertyId).set({ tenantId, type: "catalog", useInAi: true,
    kind: "imovel", productName: "Apartamento Centro", content: "Apartamento com dois quartos no Centro.",
    description: "Apartamento com dois quartos no Centro.", priceFrom: 350000, priceTo: 350000,
    currency: "BRL", availability: "active", targetProfile: "Famílias" });
  await adminDb.collection("kb_docs").doc(productId).set({ tenantId, type: "catalog", useInAi: true,
    kind: "produto", productName: "Camisa Atlético Mineiro", content: "Camisa preta e branca tamanho M.",
    sku: "CAM-GALO-M", tags: ["Galo", "Atlético-MG", "Galo"], priceFrom: 189.90, currency: "BRL",
    availability: "active", checkoutUrl: "https://loja.example/produtos/camisa-atletico-m" });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Commercial coverage",
    businessType: "multi_vertical", entryAssignment: { roleId: "reception", assignee: owner }, offerSources: [
      { documentId: serviceId, allowedNextSteps: ["checkout", "proposal"] },
      { documentId: propertyId, allowedNextSteps: ["appointment", "human_handoff"] },
      { documentId: productId, allowedNextSteps: ["checkout", "human_handoff"] }], roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "execute" } },
      { roleId: "offers", assignees: [{ kind: "agent", id: "offer-agent" }],
        actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "scheduling", assignees: [{ kind: "agent", id: "calendar-agent" }],
        actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "proposal", assignees: [{ kind: "agent", id: "proposal-agent" }],
        actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "sales", assignees: [{ kind: "human", id: sellerId }],
        actions: { send_text: "execute", send_media: "deny" } },
    ] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);

  const serviceCase = await setup(`service-${suffix}`, "Quero saber mais sobre tráfego pago");
  const serviceResult = await runPendingOfferTask(serviceCase, { db: adminDb,
    select: async ({ request, offers }) => {
      assert.match(request, /tráfego pago/);
      assert.deepEqual(offers.map((item) => item.documentId), [serviceId, propertyId, productId]);
      return [serviceId];
    } });
  assert.equal(serviceResult.evidence.source, "tenant_offer_directory");
  const serviceContext = await getCommercialCaseContext({ tenantId, caseId: serviceCase.caseId }, adminDb);
  const activePlan = (await import("../lib/server/commercial-os/operating-plan.ts"))
    .getActiveOperatingPlan({ tenantId }, adminDb);
  const serviceDecision = validateCommercialDecision({ candidate: { outcome: "present_offer_candidates",
    fieldId: "", roleId: "", request: "", reason: "" }, context: serviceContext,
  plan: (await activePlan)!.plan, roleId: "reception" });
  assert.equal(serviceDecision.outcome, "present_offer_candidates");
  if (serviceDecision.outcome !== "present_offer_candidates") return;
  assert.match(serviceDecision.text, /Gestão de tráfego/);
  const actionId = `service-action-${suffix}`;
  await proposeCommercialAction({ tenantId, caseId: serviceCase.caseId, actionId,
    expectedVersion: serviceContext.version, kind: "send_text", targetId: phone, text: serviceDecision.text,
    requestedBy: owner, roleId: "reception", offerProof: { source: "tenant_offer_directory",
      taskId: serviceDecision.taskId, checkedAt: serviceDecision.checkedAt,
      offerIds: serviceDecision.offerIds, sourceHashes: serviceDecision.sourceHashes } }, adminDb);
  await adminDb.collection("kb_docs").doc(serviceId).update({ priceFrom: 999 });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId: serviceCase.caseId, actionId }, adminDb),
    /stale_offer_source/);
  await adminDb.collection("kb_docs").doc(serviceId).update({ priceFrom: 1200 });

  const propertyCase = await setup(`property-${suffix}`, "Quero visitar um apartamento no Centro");
  const propertyResult = await runPendingOfferTask(propertyCase, { db: adminDb,
    select: async () => [propertyId] });
  assert.equal(propertyResult.evidence.source, "tenant_offer_directory");
  if (propertyResult.evidence.source !== "tenant_offer_directory") return;
  assert.equal(propertyResult.evidence.matches[0].kind, "imovel");
  assert.equal(propertyResult.evidence.matches[0].name, "Apartamento Centro");

  const retailCase = await setup(`retail-${suffix}`, "Tem a camiseta do galo no M? CAM-GALO-M");
  const retailResult = await runPendingOfferTask(retailCase, { db: adminDb,
    select: async ({ request, offers }) => {
      assert.match(request, /galo no M/);
      const product = offers.find((item) => item.sku === "CAM-GALO-M");
      assert.ok(product);
      assert.deepEqual(product.tags, ["Galo", "Atlético-MG"]);
      return [product.documentId];
    } });
  assert.equal(retailResult.evidence.source, "tenant_offer_directory");
  if (retailResult.evidence.source !== "tenant_offer_directory") return;
  assert.equal(retailResult.evidence.matches[0].documentId, productId);
  assert.equal(retailResult.evidence.matches[0].priceFrom, 189.90);
  assert.equal(retailResult.evidence.matches[0].checkoutUrl, "https://loja.example/produtos/camisa-atletico-m");

  const obsoleteSearch = await setup(`obsolete-search-${suffix}`, "Tem camisas oficiais?");
  const staleResult = await runPendingOfferTask(obsoleteSearch, { db: adminDb, select: async () => {
    await adminDb.collection("kb_docs").doc(productId).update({ tags: ["Galo", "Camisa oficial"] });
    return [];
  } });
  assert.deepEqual(staleResult.evidence, { source: "offer_blocked", status: "needs_attention",
    reasonCode: "source_changed" });

  await adminDb.collection("kb_docs").doc(serviceId).update({ checkoutUrl: "https://empresa.example/contratar" });
  // The specialist result predates the checkout URL, so a new source-checked task is required.
  const journey = await setup(`journey-${suffix}`, "Quero contratar gestão de tráfego");
  await runPendingOfferTask(journey, { db: adminDb, select: async () => [serviceId] });
  let providerCalls = 0;
  const send = async (caseId: string, actionId: string) => executeCommercialTextAction({ tenantId, caseId, actionId }, {
    resolveChannel: async () => ({ id: channelId, tenantId, source: "tenant_channel" as const,
      provider: "evolution" as const, phoneNumberId: "phone-1", accessToken: "test" }),
    sendText: async () => ({ provider: "evolution", externalMessageId: `external-${++providerCalls}`, payload: {} }),
  });
  const choose = (outcome: string) => async () => ({ candidate: { outcome, fieldId: "", roleId: "",
    request: "", reason: outcome === "wait" ? "Aguardando confirmação da oferta solicitada" : "", socialIntent: "" } as never,
  model: "test-selector" });
  const verifiedChoiceDoesNotNeedModel = async (): Promise<never> =>
    assert.fail("An explicit choice from the verified offer must not depend on the model");
  const candidates = await coordinateCommercialCase({ tenantId, caseId: journey.caseId, roleId: "reception" },
    choose("present_offer_candidates"));
  assert.equal(candidates.decision.outcome, "present_offer_candidates");
  await send(journey.caseId, candidates.application.resultId);

  const addInbound = async (caseId: string, sourceId: string, text: string) => {
    const messageId = `message-${sourceId}`;
    await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
      sender: "client", text });
    await adminDb.collection("chats").doc(caseId).update({ lastClientMessageAt: new Date() });
    await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId,
      kind: "customer_message", referenceId: messageId });
  };
  await addInbound(journey.caseId, `offer-choice-${suffix}`, "1");
  const continuations = await coordinateCommercialCase({ tenantId, caseId: journey.caseId, roleId: "reception" },
    choose("present_offer_next_steps"));
  assert.equal(continuations.decision.outcome, "present_offer_next_steps");
  if (continuations.decision.outcome !== "present_offer_next_steps") return;
  assert.deepEqual(continuations.decision.nextSteps, ["checkout", "proposal"]);
  await send(journey.caseId, continuations.application.resultId);

  await addInbound(journey.caseId, `next-step-${suffix}`, "1");
  const checkout = await coordinateCommercialCase({ tenantId, caseId: journey.caseId, roleId: "reception" },
    choose("present_offer_checkout"));
  assert.equal(checkout.decision.outcome, "present_offer_checkout");
  if (checkout.decision.outcome !== "present_offer_checkout") return;
  assert.equal(checkout.decision.checkoutUrl, "https://empresa.example/contratar");
  const sentCheckout = await send(journey.caseId, checkout.application.resultId);
  assert.equal(sentCheckout.status, "accepted");
  assert.equal(providerCalls, 3);

  const ambiguousJourney = await setup(`ambiguous-choice-${suffix}`, "Quero saber sobre o imóvel no Centro");
  await runPendingOfferTask(ambiguousJourney, { db: adminDb, select: async () => [propertyId] });
  const ambiguousTarget = { tenantId, caseId: ambiguousJourney.caseId, roleId: "reception" };
  const ambiguousOffer = await coordinateCommercialCase(ambiguousTarget, choose("present_offer_candidates"));
  await send(ambiguousJourney.caseId, ambiguousOffer.application.resultId);
  await addInbound(ambiguousJourney.caseId, `refused-property-${suffix}`, "Não quero o Apartamento Centro. Tem no bairro São Pedro?");
  assert.equal((await coordinateCommercialCase(ambiguousTarget, choose("wait"))).decision.outcome, "wait");
  assert.deepEqual((await getCommercialCaseContext(ambiguousTarget, adminDb)).offerSelections, []);

  const appointmentJourney = await setup(`appointment-${suffix}`, "Quero visitar o apartamento no Centro");
  const appointmentLeadId = `appointment-lead-${suffix}`;
  await adminDb.collection("leads").doc(appointmentLeadId).set({ tenantId, nome: "Cliente visita", telefone: phone,
    ownerId: sellerId, assignedTo: sellerId, ownerUserId: sellerId, owner: "Vendedor teste" });
  const contactId = await upsertContactProfile({ tenantId, phone, channel: "whatsapp", name: "Cliente visita" });
  assert.ok(contactId);
  await adminDb.collection("chats").doc(appointmentJourney.caseId).update({ leadId: appointmentLeadId, contactId });
  await runPendingOfferTask(appointmentJourney, { db: adminDb, select: async () => [propertyId] });
  const propertyCandidates = await coordinateCommercialCase({ tenantId, caseId: appointmentJourney.caseId,
    roleId: "reception" }, choose("present_offer_candidates"));
  await send(appointmentJourney.caseId, propertyCandidates.application.resultId);
  await addInbound(appointmentJourney.caseId, `property-choice-${suffix}`, "Prefiro o apartamento Centro, por favor.");
  const propertyContinuations = await coordinateCommercialCase({ tenantId, caseId: appointmentJourney.caseId,
    roleId: "reception" }, verifiedChoiceDoesNotNeedModel);
  await send(appointmentJourney.caseId, propertyContinuations.application.resultId);
  const appointmentRequest = "Quero agendar uma visita amanhã às 14h.";
  await addInbound(appointmentJourney.caseId, `appointment-choice-${suffix}`, appointmentRequest);
  const appointment = await coordinateCommercialCase({ tenantId, caseId: appointmentJourney.caseId,
    roleId: "reception" }, verifiedChoiceDoesNotNeedModel);
  assert.equal(appointment.decision.outcome, "request_specialist");
  if (appointment.decision.outcome !== "request_specialist") return;
  assert.equal(appointment.decision.taskKind, "offer_appointment");
  assert.equal(appointment.decision.roleId, "scheduling");
  const fulfillment = await runPendingOfferFulfillmentTask({ tenantId, caseId: appointmentJourney.caseId,
    taskId: appointment.application.resultId }, adminDb);
  assert.equal(fulfillment.evidence.source, "offer_fulfillment_draft");
  assert.equal(fulfillment.evidence.status, "awaiting_human_confirmation");
  assert.equal(fulfillment.evidence.offerName, "Apartamento Centro");
  assert.equal(fulfillment.evidence.customerRequest, appointmentRequest);
  const appointmentTask = (await adminDb.collection("commercial_cases_v1")
    .where("tenantId", "==", tenantId).where("caseId", "==", appointmentJourney.caseId).limit(1).get())
    .docs[0]?.ref.collection("tasks");
  const appointmentTasks = await appointmentTask?.where("taskKind", "==", "offer_appointment").get();
  assert.equal(appointmentTasks?.size, 1);
  assert.equal(appointmentTasks?.docs[0].data().selectionSourceId, `appointment-choice-${suffix}`);
  await assert.rejects(() => coordinateCommercialCase({ tenantId, caseId: appointmentJourney.caseId,
    roleId: "reception" }, choose("handoff")), /decision_offer_fulfillment_notice_required/);
  const handoff = await coordinateCommercialCase({ tenantId, caseId: appointmentJourney.caseId,
    roleId: "reception" }, choose("present_offer_fulfillment_handoff"));
  assert.equal(handoff.decision.outcome, "present_offer_fulfillment_handoff");
  const sentNotice = await send(appointmentJourney.caseId, handoff.application.resultId);
  assert.equal(sentNotice.status, "accepted");
  const handedCase = (await adminDb.collection("commercial_cases_v1")
    .where("tenantId", "==", tenantId).where("caseId", "==", appointmentJourney.caseId).limit(1).get()).docs[0].data();
  assert.deepEqual(handedCase.owner, { kind: "human", id: sellerId });
  const handedContext = await getCommercialCaseContext({ tenantId, caseId: appointmentJourney.caseId }, adminDb);
  assert.equal(handedContext.events.at(-2)?.kind, "assistant_message");
  assert.match(handedContext.events.at(-2)?.message?.text || "", /confirmar os horários/);
  assert.equal(handedContext.events.at(-1)?.kind, "owner_transferred");
  assert.equal(providerCalls, 7);

  const appointmentReviewRef = offerFulfillmentReviewRef(adminDb, { tenantId,
    caseId: appointmentJourney.caseId, taskId: appointment.application.resultId });
  const appointmentReview = await appointmentReviewRef.get();
  assert.equal(appointmentReview.data()?.status, "pending");
  const pendingWork = await getCommercialOperationInbox({ tenantId }, adminDb);
  const pendingVisit = pendingWork.items.find((item) => item.kind === "fulfillment" && item.taskId === appointment.application.resultId);
  assert.equal(pendingVisit?.offerName, "Apartamento Centro");
  assert.ok(pendingVisit?.detail.includes(appointmentRequest));
  assert.equal(appointmentReview.data()?.leadId, appointmentLeadId);
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const startAt = day + "T14:00:00.000Z", endAt = day + "T15:00:00.000Z";
  const address = "Rua da Bahia, 101, Centro", meetingUrl = "https://meet.example.com/call/centro";
  const pendingAppointment = { tenantId, caseId: appointmentJourney.caseId,
    taskId: appointment.application.resultId, expectedRevision: offerFulfillmentReviewRevision(appointmentReview),
    reviewerId: sellerId,
    confirmation: { kind: "appointment" as const, startAt: day + "T11:00", endAt: day + "T12:00",
      timeZone: "America/Sao_Paulo", location: address, meetingUrl, notes: "Annotation private to the team." } };
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const calendarVersion = (await settings.get()).get("crmCalendarMutationVersion");
  const conflictRef = adminDb.collection("appointments").doc(`conflict-${suffix}`);
  await conflictRef.set({ tenantId, leadId: appointmentLeadId, ownerUserId: sellerId,
    status: "scheduled", startAt, endAt });
  assert.deepEqual(await checkOfferFulfillmentAppointment(pendingAppointment), { available: false });
  await assert.rejects(() => checkOfferFulfillmentAppointment({ ...pendingAppointment,
    confirmation: { ...pendingAppointment.confirmation, timeZone: "America/Manaus" } }), /appointment_time_zone_changed/);
  await conflictRef.delete();
  assert.deepEqual(await checkOfferFulfillmentAppointment(pendingAppointment), { available: true });
  assert.equal((await settings.get()).get("crmCalendarMutationVersion"), calendarVersion);
  assert.equal(offerFulfillmentReviewRevision(await appointmentReviewRef.get()), pendingAppointment.expectedRevision);
  await t.test("the authenticated Inbox checks the appointment using company-local time", {
    skip: process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099",
  }, async () => {
    const email = `${sellerId}@qa.invalid`, password = "OfferCalendarQa2026!";
    const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
    await adminAuth.createUser({ uid: sellerId, email, password });
    await entitlements.set({ tenantId, mode: "custom", modules: { inbox: true, crm: true }, limits: {} });
    try {
      const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      assert.equal(login.status, 200);
      const { idToken } = await login.json();
      const operationRequest = (token?: string) => new Request("http://127.0.0.1/commercial-operations", {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ ...pendingAppointment, operation: "check_fulfillment_appointment" }),
      });
      assert.equal((await postCommercialOperation(operationRequest(), { params: Promise.resolve({ tenantId }) })).status, 401);
      const checked = await postCommercialOperation(operationRequest(idToken), { params: Promise.resolve({ tenantId }) });
      const checkedPayload = await checked.json();
      assert.equal(checked.status, 200, JSON.stringify(checkedPayload));
      assert.deepEqual(checkedPayload, { ok: true, available: true });
    } finally {
      await Promise.all([adminAuth.deleteUser(sellerId), entitlements.delete()]);
    }
  });
  // Another reservation can win after the read-only check. Confirmation must always check again.
  await conflictRef.set({ tenantId, leadId: appointmentLeadId, ownerUserId: sellerId,
    status: "scheduled", startAt, endAt });
  await assert.rejects(() => reviewOfferFulfillment({ ...pendingAppointment,
    reviewerName: "Vendedor teste", decision: "confirm", reason: "Horário conferido." }, adminDb),
  (error: unknown) => Boolean(error && typeof error === "object" && "code" in error &&
    error.code === "appointment_conflict"));
  await conflictRef.delete();
  const appointmentApplied = await reviewOfferFulfillment({ ...pendingAppointment, reviewerName: "Vendedor teste", decision: "confirm",
    reason: "Horário confirmado com a agenda da equipe." }, adminDb);
  assert.equal(appointmentApplied.status, "applied");
  const appointmentId = String(appointmentApplied.application?.appointmentId || "");
  const savedAppointment = (await adminDb.collection("appointments").doc(appointmentId).get()).data();
  assert.equal(savedAppointment?.source, "commercial_os");
  assert.equal(savedAppointment?.leadId, appointmentLeadId);
  assert.equal(savedAppointment?.commercialOfferId, propertyId);
  assert.equal(savedAppointment?.startAt, startAt);
  assert.equal(savedAppointment?.endAt, endAt);
  const appointmentNoticeJobId = offerFulfillmentNoticeJobId({ tenantId,
    caseId: appointmentJourney.caseId, taskId: appointment.application.resultId });
  const appointmentNoticeRef = adminDb.collection("commercial_os_fulfillment_notice_jobs_v1")
    .doc(appointmentNoticeJobId);
  const appointmentNotice = (await appointmentNoticeRef.get()).data();
  assert.equal(appointmentNotice?.status, "pending");
  assert.match(appointmentNotice?.text || "", /ficou agendado/);
  assert.match(appointmentNotice?.text || "", /das 11:00 às 12:00/);
  assert.doesNotMatch(appointmentNotice?.text || "", /proposta.*enviada/i);
  const appointmentContextAfterReview = await getCommercialCaseContext({ tenantId,
    caseId: appointmentJourney.caseId }, adminDb);
  const appointmentCaseAfterReview = (await adminDb.collection("commercial_cases_v1")
    .where("tenantId", "==", tenantId).where("caseId", "==", appointmentJourney.caseId).limit(1).get())
    .docs[0].data();
  assert.equal(appointmentCaseAfterReview.workflow.state, "executing");
  const changedStartAt = new Date(Date.parse(startAt) + 7_200_000).toISOString();
  await adminDb.collection("appointments").doc(appointmentId).update({ startAt: changedStartAt });
  await assert.rejects(() => proposeCommercialAction({ tenantId, caseId: appointmentJourney.caseId,
    actionId: `stale-appointment-confirmation-${suffix}`,
    expectedVersion: appointmentContextAfterReview.version, kind: "send_text", targetId: phone,
    text: String(appointmentNotice?.text || ""), requestedBy: { kind: "human", id: sellerId },
    roleId: "sales", offerFulfillmentConfirmationProof: appointmentNotice?.proof }, adminDb),
  /stale_offer_fulfillment_confirmation_proof/);
  await adminDb.collection("appointments").doc(appointmentId).update({ startAt });
  const appointmentCalls = providerCalls;
  const sentAppointmentConfirmation = await runOfferFulfillmentNoticeJob({ jobId: appointmentNoticeJobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(sentAppointmentConfirmation.status, "completed");
  assert.equal(providerCalls, appointmentCalls + 1);
  assert.equal((await appointmentNoticeRef.get()).data()?.status, "completed");
  const replayedAppointmentConfirmation = await runOfferFulfillmentNoticeJob({ jobId: appointmentNoticeJobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(replayedAppointmentConfirmation.status, "completed");
  assert.equal(providerCalls, appointmentCalls + 1);

  await t.test("Agenda reschedules and cancels the same appointment without sending a stale time", async () => {
    const caseId = appointmentJourney.caseId, taskId = appointment.application.resultId;
    const appointmentRef = adminDb.collection("appointments").doc(appointmentId);
    const noticeRef = (version: number) => adminDb.collection("commercial_os_fulfillment_notice_jobs_v1")
      .doc(fulfillmentNoticeJobId(tenantId, caseId, taskId, version));
    const change = async (patch: Record<string, unknown>) => commitAppointmentChange({
      tenantId, appointmentId, userId: sellerId, userName: "Vendedor teste",
      expected: await appointmentRef.get(), patch, detail: "Alterado pela Agenda",
    });
    const slot = (hour: number) => {
      const start = new Date(startAt);
      start.setUTCHours(hour);
      return { startAt: start.toISOString(), endAt: new Date(start.getTime() + 60 * 60_000).toISOString() };
    };
    const outdated = await change(slot(16));
    const current = await change(slot(17));
    const callsBefore = providerCalls;
    assert.equal((await runOfferFulfillmentNoticeJob({ jobId: noticeRef(outdated.version).id })).status, "superseded");
    assert.equal(providerCalls, callsBefore);
    assert.equal((await appointmentRef.get()).get("commercialAppointmentScheduleVersion"), current.version);
    const latest = (await noticeRef(current.version).get()).data();
    assert.equal(latest?.status, "pending");
    assert.match(latest?.text || "", /foi remarcado.*das 14:00 às 15:00/);
    const sent = await runOfferFulfillmentNoticeJob({ jobId: noticeRef(current.version).id },
      { db: adminDb, execute: (target) => send(target.caseId, target.actionId) });
    assert.equal(sent.status, "completed");
    await runOfferFulfillmentNoticeJob({ jobId: noticeRef(current.version).id },
      { db: adminDb, execute: async () => assert.fail("The same revision cannot send again") });
    assert.equal(providerCalls, callsBefore + 1);

    const racing = await change(slot(18));
    let canceledVersion = 0, channelReads = 0;
    const stale = await runOfferFulfillmentNoticeJob({ jobId: noticeRef(racing.version).id }, {
      db: adminDb, execute: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => {
          if (++channelReads === 2) canceledVersion = (await change({ status: "canceled" })).version;
          return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
            phoneNumberId: "phone-1", accessToken: "test" };
        },
        sendText: async () => assert.fail("A canceled appointment cannot send its previous time"),
      }),
    });
    assert.equal(channelReads, 2);
    assert.equal(stale.status, "superseded");
    assert.equal((await appointmentRef.get()).get("status"), "canceled");
    assert.match((await noticeRef(canceledVersion).get()).get("text"), /cancelou o seu agendamento/);
    const canceled = await runOfferFulfillmentNoticeJob({ jobId: noticeRef(canceledVersion).id },
      { db: adminDb, execute: (target) => send(target.caseId, target.actionId) });
    assert.equal(canceled.status, "completed");
    assert.equal(providerCalls, callsBefore + 2);
    const context = await getCommercialCaseContext({ tenantId, caseId }, adminDb);
    const changes = context.events.filter((event) => event.referenceId === appointmentId && event.appointmentChange);
    assert.deepEqual(changes.map((event) => event.appointmentChange?.status), ["scheduled", "scheduled", "scheduled", "canceled"]);
    const updatedLead = await adminDb.collection("leads").doc(appointmentLeadId).collection("events")
      .doc(`appointment_${appointmentId}_${canceledVersion}`).get();
    assert.ok(updatedLead.exists);
  });

  await t.test("the assistant reads the current Agenda entry after the seller returns the case", async () => {
    const caseId = appointmentJourney.caseId, target = { tenantId, caseId, roleId: "reception" };
    const appointmentRef = adminDb.collection("appointments").doc(appointmentId);
    await commitAppointmentChange({ tenantId, appointmentId, userId: sellerId, userName: "Vendedor teste",
      expected: await appointmentRef.get(), patch: { status: "scheduled" }, detail: "Visita retomada" });
    const context = await getCommercialCaseContext({ tenantId, caseId }, adminDb);
    await transferCommercialCase({ tenantId, caseId, transferId: "return-appointment-to-assistant",
      expectedVersion: context.version, to: owner, reason: "Atendimento devolvido",
      expectedPlan: { versionId: "v1", revision: 1 },
      returnFromHuman: { chatId: caseId, membership: await assertTenantAccess(sellerId, tenantId) } });
    await adminDb.collection("appointments").doc("unrelated-" + suffix).set({ tenantId,
      leadId: appointmentLeadId, commercialCaseId: "another-case", status: "scheduled" });
    const ask = async (source: string, text: string) => {
      await addInbound(caseId, source + "-" + suffix, text);
      return coordinateCommercialCase(target, verifiedChoiceDoesNotNeedModel);
    };
    assert.equal(parseAppointmentStatusRequest("Quero cancelar minha visita"), null);
    assert.equal(parseAppointmentStatusRequest("Quero agendar uma visita"), null);
    const otherAppointment = adminDb.collection("appointments").doc("other-appointment-" + suffix);
    await otherAppointment.set({ tenantId, leadId: appointmentLeadId, commercialCaseId: caseId, status: "scheduled" });
    const status = await ask("current-slot", "Ficou pra quando mesmo?");
    assert.equal(status.decision.outcome, "present_appointment_status");
    if (status.decision.outcome !== "present_appointment_status") return;
    assert.equal(status.decision.appointmentStatusProof.appointmentId, appointmentId);
    assert.match(status.decision.appointmentStatusProof.scheduleAnchorSourceId || "", /^message:/);
    assert.match(status.decision.text, /Apartamento Centro.*das 15:00 às 16:00/);
    assert.doesNotMatch(status.decision.text, /cancelado|14:00/);
    assert.equal((await send(caseId, status.application.resultId)).status, "accepted");

    const directions = await ask("appointment-address", "E qual é o endereço?");
    assert.equal(directions.decision.outcome, "present_appointment_status");
    if (directions.decision.outcome !== "present_appointment_status") return;
    assert.equal(directions.decision.appointmentStatusProof.appointmentId, appointmentId);
    assert.match(directions.decision.text, /Rua da Bahia, 101, Centro/);
    assert.doesNotMatch(directions.decision.text, /Annotation private|https:\/\//);
    assert.match(directions.decision.appointmentStatusProof.detail?.anchorSourceId || "", /^message:/);
    assert.equal((await send(caseId, directions.application.resultId)).status, "accepted");
    await otherAppointment.delete();

    const link = await ask("meeting-link", "Cadê o link da reunião?");
    assert.equal(link.decision.outcome, "present_appointment_status");
    if (link.decision.outcome !== "present_appointment_status") return;
    assert.equal(link.decision.appointmentStatusProof.detail?.value, meetingUrl);
    assert.match(link.decision.text, /https:\/\/meet\.example\.com\/call\/centro/);
    assert.doesNotMatch(link.decision.text, /Rua da Bahia|Annotation private/);
    assert.equal((await send(caseId, link.application.resultId)).status, "accepted");

    const obsoleteSlot = await ask("obsolete-contextual-slot", "Pra quando ficou mesmo?");
    assert.equal(obsoleteSlot.decision.outcome, "present_appointment_status");
    let slotChannelReads = 0;
    const blockedSlot = await executeCommercialTextAction({ tenantId, caseId, actionId: obsoleteSlot.application.resultId }, {
      resolveChannel: async () => {
        if (++slotChannelReads === 2) await appointmentRef.update({ startAt, endAt });
        return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => assert.fail("An outdated contextual time must never reach the provider"),
    });
    assert.equal(slotChannelReads, 2);
    assert.equal(blockedSlot.status, "failed_preflight");

    const previousLink = await ask("obsolete-meeting-link", "Pode enviar o link da reunião?");
    assert.equal(previousLink.decision.outcome, "present_appointment_status");
    let linkChannelReads = 0;
    const blockedLink = await executeCommercialTextAction({ tenantId, caseId, actionId: previousLink.application.resultId }, {
      resolveChannel: async () => {
        if (++linkChannelReads === 2) await appointmentRef.update({ meetingUrl: "https://meet.example.com/new-address" });
        return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => assert.fail("The old meeting link must never reach the provider"),
    });
    assert.equal(linkChannelReads, 2);
    assert.equal(blockedLink.status, "failed_preflight");

    const currentLink = await ask("new-meeting-link", "Qual é o link da minha reunião?");
    assert.equal(currentLink.decision.outcome, "present_appointment_status");
    if (currentLink.decision.outcome !== "present_appointment_status") return;
    assert.equal(currentLink.decision.appointmentStatusProof.detail?.value, "https://meet.example.com/new-address");
    await addInbound(caseId, "unanchored-link-" + suffix, "Manda o link");
    let usedNormalRouting = false;
    await coordinateCommercialCase(target, async () => {
      usedNormalRouting = true;
      return choose("wait")();
    });
    assert.equal(usedNormalRouting, true);

    await appointmentRef.update({ meetingUrl: "http://intranet.invalid/private" });
    const unavailable = await ask("unavailable-link", "Pode mandar o link da reunião?");
    assert.equal(unavailable.decision.outcome, "handoff");

    const old = await ask("old-slot", "Qual o horário da minha visita?");
    assert.equal(old.decision.outcome, "present_appointment_status");
    let channelReads = 0;
    const stale = await executeCommercialTextAction({ tenantId, caseId, actionId: old.application.resultId }, {
      resolveChannel: async () => {
        if (++channelReads === 2) await appointmentRef.update({ status: "canceled" });
        return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => assert.fail("An obsolete appointment reply must never reach the provider"),
    });
    assert.equal(channelReads, 2);
    assert.equal(stale.status, "failed_preflight");
    const canceled = await ask("canceled-slot", "A visita do Apartamento Centro foi cancelada?");
    assert.equal(canceled.decision.outcome, "present_appointment_status");
    if (canceled.decision.outcome !== "present_appointment_status") return;
    assert.equal(canceled.decision.appointmentStatusProof.slot, null);
    assert.match(canceled.decision.text, /Apartamento Centro está cancelado/);
    assert.doesNotMatch(canceled.decision.text, /15:00|16:00/);
    assert.equal((await send(caseId, canceled.application.resultId)).status, "accepted");
    const canceledFollowUp = await ask("status-after-cancel", "Ficou pra quando mesmo?");
    assert.equal(canceledFollowUp.decision.outcome, "present_appointment_status");
    if (canceledFollowUp.decision.outcome !== "present_appointment_status") return;
    assert.match(canceledFollowUp.decision.text, /está cancelado/);
    assert.equal(canceledFollowUp.decision.appointmentStatusProof.slot, null);
    assert.equal((await send(caseId, canceledFollowUp.application.resultId)).status, "accepted");
    const canceledLink = await ask("link-after-cancel", "Qual o link da reunião?");
    assert.equal(canceledLink.decision.outcome, "present_appointment_status");
    if (canceledLink.decision.outcome !== "present_appointment_status") return;
    assert.match(canceledLink.decision.text, /está cancelado/);
    assert.doesNotMatch(canceledLink.decision.text, /https?:\/\//);

    await adminDb.collection("appointments").doc("ambiguous-" + suffix).set({ tenantId,
      leadId: appointmentLeadId, commercialCaseId: caseId, status: "scheduled" });
    const ambiguous = await ask("ambiguous-slot", "Quando é minha visita?");
    assert.equal(ambiguous.decision.outcome, "handoff");
  });

  await t.test("appointment change requests reach the team with the exact Agenda entry only when proven", async (subtest) => {
    const caseId = appointmentJourney.caseId, target = { tenantId, caseId, roleId: "reception" };
    const appointmentRef = adminDb.collection("appointments").doc(appointmentId);
    const ambiguous = adminDb.collection("appointments").doc("ambiguous-" + suffix);
    await ambiguous.delete();
    await appointmentRef.update({ status: "scheduled" });
    const before = await appointmentRef.get();
    assert.deepEqual(parseAppointmentChangeRequest("Oi, dá para remarcar a visita do Apartamento Centro para amanhã às 16h?"),
      { kind: "reschedule", offerName: "apartamento centro" });
    assert.equal(parseAppointmentChangeRequest("Não quero cancelar a minha visita."), null);
    assert.equal(parseAppointmentChangeRequest("Pode cancelar meu pedido?"), null);
    assert.deepEqual(parseContextualAppointmentChange("E pode cancelar então?"), { kind: "cancel" });
    assert.equal(parseContextualAppointmentChange("Não precisa cancelar."), null);
    const ask = async (source: string, text: string) => {
      await addInbound(caseId, source + "-" + suffix, text);
      return coordinateCommercialCase(target, verifiedChoiceDoesNotNeedModel);
    };
    await addInbound(caseId, "unanchored-cancellation-" + suffix, "Pode cancelar?");
    const unanchored = await coordinateCommercialCase(target, choose("wait"));
    assert.equal(unanchored.decision.outcome, "wait");
    const appointmentStatus = await ask("slot-before-contextual-change", "Quando é minha visita?");
    assert.equal(appointmentStatus.decision.outcome, "present_appointment_status");
    assert.equal((await send(caseId, appointmentStatus.application.resultId)).status, "accepted");
    await ambiguous.set({ tenantId, leadId: appointmentLeadId, commercialCaseId: caseId, status: "scheduled" });
    const reschedule = "Pode remarcar pra sexta às 16h?";
    const shift = await ask("request-reschedule", reschedule);
    assert.equal(shift.decision.outcome, "handoff");
    const shiftAction = await getCommercialAction({ ...target, actionId: shift.application.resultId });
    assert.equal(shiftAction?.genericHandoffProof?.appointmentRequest, "reschedule");
    assert.match(shiftAction?.text || "", /encaminhar seu pedido de remarcação para a equipe/);
    assert.equal(await getCurrentCommercialHandoffPacket(target), null);
    assert.equal((await send(caseId, shift.application.resultId)).status, "accepted");
    const packet = await getCurrentCommercialHandoffPacket(target);
    assert.equal(packet?.to.id, sellerId);
    assert.equal(packet?.latestCustomerRequest?.text, reschedule);
    assert.equal(packet?.appointmentRequest?.target?.id, appointmentId);
    assert.ok(before.updateTime?.isEqual((await appointmentRef.get()).updateTime!));

    await subtest.test("the Inbox reveals the linked Agenda entry only to an authorized viewer", {
      skip: process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099",
    }, async () => {
      const email = sellerId + "@qa.invalid", password = "OfferCalendarQa2026!";
      const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
      await adminAuth.createUser({ uid: sellerId, email, password });
      await entitlements.set({ tenantId, mode: "custom", modules: { inbox: true, crm: true }, limits: {} });
      try {
        const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        assert.equal(login.status, 200);
        const { idToken } = await login.json();
        const read = () => getHandoff(new Request("http://127.0.0.1/commercial-handoff", {
          headers: { Authorization: "Bearer " + idToken },
        }), { params: Promise.resolve({ tenantId, chatId: caseId }) });
        const authorized = await read();
        const view = await authorized.json();
        assert.equal(authorized.status, 200, JSON.stringify(view));
        assert.deepEqual(view.handoff.appointmentRequest, { kind: "reschedule",
          appointment: { id: appointmentId, leadId: appointmentLeadId, title: before.get("title") } });
        assert.equal(view.handoff.customerUpdate, null);
        const reply = adminDb.collection("messages").doc();
        await reply.create({ tenantId, chatId: caseId, leadId: appointmentLeadId, sender: "client", type: "text",
          text: "Podemos manter o horário que já estava combinado." });
        await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `message:${reply.id}`,
          kind: "customer_message", referenceId: reply.id });
        const updated = await (await read()).json();
        assert.equal(updated.handoff.customerUpdate.source.messageId, reply.id);
        assert.equal(updated.handoff.customerUpdate.text, "Podemos manter o horário que já estava combinado.");
        assert.equal(updated.handoff.latestCustomerRequest.text, reschedule);
        await reply.update({ deleted: true });
        assert.equal((await (await read()).json()).handoff.customerUpdate, null);
        await appointmentRef.update({ ownerUserId: "unrelated-owner" });
        const restricted = await read();
        assert.equal(restricted.status, 200);
        assert.deepEqual((await restricted.json()).handoff.appointmentRequest, { kind: "reschedule", appointment: null });
      } finally {
        await Promise.all([adminAuth.deleteUser(sellerId), entitlements.delete(), appointmentRef.update({ ownerUserId: sellerId })]);
      }
    });

    const context = await getCommercialCaseContext(target);
    await transferCommercialCase({ tenantId, caseId, transferId: "return-after-reschedule-request",
      expectedVersion: context.version, to: owner, reason: "Atendimento devolvido", expectedPlan: { versionId: "v1", revision: 1 },
      returnFromHuman: { chatId: caseId, membership: await assertTenantAccess(sellerId, tenantId) } });
    const cancel = await ask("request-ambiguous-cancel", "Pode cancelar a minha visita?");
    assert.equal(cancel.decision.outcome, "handoff");
    const cancelAction = await getCommercialAction({ ...target, actionId: cancel.application.resultId });
    assert.equal(cancelAction?.genericHandoffProof?.appointmentRequest, "cancel");
    assert.match(cancelAction?.text || "", /encaminhar seu pedido de cancelamento/);
    assert.equal((await send(caseId, cancel.application.resultId)).status, "accepted");
    assert.deepEqual((await getCurrentCommercialHandoffPacket(target))?.appointmentRequest, { kind: "cancel", target: null });
    assert.equal((await appointmentRef.get()).get("status"), "scheduled");
  });

  const proposalJourney = await setup(`proposal-${suffix}`, "Quero uma proposta de gestão de tráfego");
  const proposalLeadId = `proposal-lead-${suffix}`;
  await adminDb.collection("leads").doc(proposalLeadId).set({ tenantId, nome: "Cliente proposta",
    empresa: "Empresa teste", ownerId: sellerId, assignedTo: sellerId, ownerUserId: sellerId,
    owner: "Vendedor teste" });
  await adminDb.collection("chats").doc(proposalJourney.caseId).update({ leadId: proposalLeadId });
  await runPendingOfferTask(proposalJourney, { db: adminDb, select: async () => [serviceId] });
  const proposalCandidates = await coordinateCommercialCase({ tenantId, caseId: proposalJourney.caseId,
    roleId: "reception" }, choose("present_offer_candidates"));
  await send(proposalJourney.caseId, proposalCandidates.application.resultId);
  await addInbound(proposalJourney.caseId, `proposal-offer-choice-${suffix}`, "Quero Gestão de Tráfego");
  const proposalSteps = await coordinateCommercialCase({ tenantId, caseId: proposalJourney.caseId,
    roleId: "reception" }, verifiedChoiceDoesNotNeedModel);
  await send(proposalJourney.caseId, proposalSteps.application.resultId);
  await addInbound(proposalJourney.caseId, `proposal-step-choice-${suffix}`, "Pode me mandar uma proposta?");
  const proposalTask = await coordinateCommercialCase({ tenantId, caseId: proposalJourney.caseId,
    roleId: "reception" }, verifiedChoiceDoesNotNeedModel);
  assert.equal(proposalTask.decision.outcome, "request_specialist");
  if (proposalTask.decision.outcome !== "request_specialist") return;
  assert.equal(proposalTask.decision.taskKind, "offer_proposal");
  const proposalFulfillment = await runPendingOfferFulfillmentTask({ tenantId,
    caseId: proposalJourney.caseId, taskId: proposalTask.application.resultId }, adminDb);
  assert.equal(proposalFulfillment.evidence.fulfillmentKind, "proposal");
  assert.equal(proposalFulfillment.evidence.customerRequest, "Pode me mandar uma proposta?");
  const proposalNotice = await coordinateCommercialCase({ tenantId, caseId: proposalJourney.caseId,
    roleId: "reception" }, choose("present_offer_fulfillment_handoff"));
  await send(proposalJourney.caseId, proposalNotice.application.resultId);
  const proposalReviewRef = offerFulfillmentReviewRef(adminDb, { tenantId,
    caseId: proposalJourney.caseId, taskId: proposalTask.application.resultId });
  const proposalReview = await proposalReviewRef.get();
  await assert.rejects(() => reviewOfferFulfillment({ tenantId, caseId: proposalJourney.caseId,
    taskId: proposalTask.application.resultId, expectedRevision: offerFulfillmentReviewRevision(proposalReview),
    reviewerId: sellerId, reviewerName: "Vendedor teste", decision: "confirm",
    reason: "Valor revisado.", confirmation: { kind: "proposal", totalValue: 2_500,
      summary: "Gestão mensal de campanhas." } }, adminDb), /fulfillment_proposal_value_out_of_source_range/);
  const proposalTimeZone = "Etc/GMT+12", expiredTimeZone = "Pacific/Kiritimati";
  const proposalValidUntil = new Intl.DateTimeFormat("sv-SE", { timeZone: proposalTimeZone,
    year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  await settings.update({ timezone: proposalTimeZone });
  const proposalApplied = await reviewOfferFulfillment({ tenantId, caseId: proposalJourney.caseId,
    taskId: proposalTask.application.resultId, expectedRevision: offerFulfillmentReviewRevision(proposalReview),
    reviewerId: sellerId, reviewerName: "Vendedor teste", decision: "confirm",
    reason: "Escopo e valor conferidos.", confirmation: { kind: "proposal", totalValue: 1_500,
      validUntil: proposalValidUntil, summary: "Gestão mensal de campanhas." } }, adminDb);
  assert.equal(proposalApplied.status, "applied");
  const proposalId = String(proposalApplied.application?.proposalId || "");
  const savedProposal = (await adminDb.collection("orcamentos").doc(proposalId).get()).data();
  assert.equal(savedProposal?.source, "commercial_os");
  assert.equal(savedProposal?.status, "Rascunho");
  assert.equal(savedProposal?.valorTotal, 1_500);
  assert.equal(savedProposal?.commercialOfferId, serviceId);
  const proposalNoticeJobId = offerFulfillmentNoticeJobId({ tenantId,
    caseId: proposalJourney.caseId, taskId: proposalTask.application.resultId });
  const proposalNoticeRef = adminDb.collection("commercial_os_fulfillment_notice_jobs_v1")
    .doc(proposalNoticeJobId);
  const proposalNoticeJob = (await proposalNoticeRef.get()).data();
  assert.equal(proposalNoticeJob?.status, "pending");
  assert.match(proposalNoticeJob?.text || "", /rascunho da proposta/i);
  assert.match(proposalNoticeJob?.text || "", /antes do envio final/i);
  assert.doesNotMatch(proposalNoticeJob?.text || "", /proposta (foi )?enviada/i);
  const proposalContextAfterReview = await getCommercialCaseContext({ tenantId,
    caseId: proposalJourney.caseId }, adminDb);
  await adminDb.collection("orcamentos").doc(proposalId).update({ status: "Enviada" });
  await assert.rejects(() => proposeCommercialAction({ tenantId, caseId: proposalJourney.caseId,
    actionId: `stale-proposal-confirmation-${suffix}`,
    expectedVersion: proposalContextAfterReview.version, kind: "send_text", targetId: phone,
    text: String(proposalNoticeJob?.text || ""), requestedBy: { kind: "human", id: sellerId },
    roleId: "sales", offerFulfillmentConfirmationProof: proposalNoticeJob?.proof }, adminDb),
  /stale_offer_fulfillment_confirmation_proof/);
  await adminDb.collection("orcamentos").doc(proposalId).update({ status: "Rascunho" });
  const proposalCalls = providerCalls;
  const sentProposalConfirmation = await runOfferFulfillmentNoticeJob({ jobId: proposalNoticeJobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(sentProposalConfirmation.status, "completed");
  assert.equal(providerCalls, proposalCalls + 1);
  assert.equal((await proposalNoticeRef.get()).data()?.status, "completed");
  const replayedProposalConfirmation = await runOfferFulfillmentNoticeJob({ jobId: proposalNoticeJobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(replayedProposalConfirmation.status, "completed");
  assert.equal(providerCalls, proposalCalls + 1);
  const proposalBeforeApproval = await adminDb.collection("orcamentos").doc(proposalId).get();
  await adminDb.collection("orcamentos").doc(proposalId).update({ resumo: "Conteúdo alterado sem revisão." });
  await assert.rejects(() => approveProposalDelivery({ tenantId, proposalId,
    expectedRevision: proposalDeliveryRevision(proposalBeforeApproval), reviewerId: sellerId,
    reviewerName: "Vendedor teste" }, adminDb), /stale_proposal_delivery_review/);
  await adminDb.collection("orcamentos").doc(proposalId).update({ resumo: "Gestão mensal de campanhas." });
  const approvalTarget = adminDb.collection("orcamentos").doc(proposalId);
  await approvalTarget.update({ validade: "2000-01-01" });
  const expiredDraft = await approvalTarget.get();
  await assert.rejects(() => approveProposalDelivery({ tenantId, proposalId,
    expectedRevision: proposalDeliveryRevision(expiredDraft), reviewerId: sellerId,
    reviewerName: "Vendedor teste" }, adminDb), /proposal_validity_expired/);
  await approvalTarget.update({ validade: proposalValidUntil });
  const proposalReady = await approvalTarget.get();
  const deliveryApproval = await approveProposalDelivery({ tenantId, proposalId,
    expectedRevision: proposalDeliveryRevision(proposalReady), reviewerId: sellerId,
    reviewerName: "Vendedor teste" }, adminDb);
  assert.equal(deliveryApproval.status, "approved");
  const deliveryJobRef = adminDb.collection("commercial_os_proposal_delivery_jobs_v1")
    .doc(deliveryApproval.jobId);
  const deliveryJob = (await deliveryJobRef.get()).data();
  assert.equal(deliveryJob?.status, "pending");
  assert.match(deliveryJob?.text || "", /Gestão mensal de campanhas/);
  assert.match(deliveryJob?.text || "", /R\$\s*1\.500,00/);
  assert.doesNotMatch(deliveryJob?.text || "", /rascunho/i);
  const deliveryCalls = providerCalls;
  const deliveredProposal = await runProposalDeliveryJob({ jobId: deliveryApproval.jobId }, {
    db: adminDb,
    execute: async (target) => {
      let channelReads = 0;
      const execution = await executeCommercialTextAction(target, {
        resolveChannel: async () => {
          if (++channelReads === 2) {
            const action = await getCommercialAction(target, adminDb);
            assert.equal(action?.status, "dispatching");
            assert.ok(action?.activationCertificateId);
            const claimed = { ...action, dispatchCertificateId: action.activationCertificateId };
            await settings.update({ timezone: expiredTimeZone });
            await assert.rejects(() => verifyCommercialDispatch(claimed, target.caseId, Date.now(), adminDb),
              /proposal_validity_expired/);
            await settings.update({ timezone: proposalTimeZone });
            const proposalRef = adminDb.collection("orcamentos").doc(proposalId);
            await proposalRef.update({ valorTotal: 1_375 });
            await assert.rejects(() => verifyCommercialDispatch(claimed, target.caseId, Date.now(), adminDb),
              /stale_proposal_delivery_proof/);
            await proposalRef.update({ valorTotal: 1_500 });
          }
          return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
            phoneNumberId: "phone-1", accessToken: "test" };
        },
        sendText: async (_channel, message) => {
          assert.match(message.text, /R\$\s*1\.500,00/);
          assert.doesNotMatch(message.text, /1\.375/);
          return { provider: "evolution", externalMessageId: "external-" + ++providerCalls, payload: {} };
        },
      });
      assert.equal(channelReads, 2);
      return execution;
    },
  });
  assert.equal(deliveredProposal.status, "completed");
  assert.equal(providerCalls, deliveryCalls + 1);
  const finalProposal = (await adminDb.collection("orcamentos").doc(proposalId).get()).data();
  assert.equal(finalProposal?.status, "Enviado");
  assert.equal(finalProposal?.commercialDelivery?.state, "sent");
  assert.ok(finalProposal?.commercialDelivery?.providerReference);
  const replayedDelivery = await runProposalDeliveryJob({ jobId: deliveryApproval.jobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(replayedDelivery.status, "completed");
  assert.equal(providerCalls, deliveryCalls + 1);
  const proposalTarget = { tenantId, caseId: proposalJourney.caseId };
  await addInbound(proposalJourney.caseId, `proposal-accept-delayed-${suffix}`, "Aceito a proposta.");
  await assert.rejects(() => routeActiveProposalResponse(proposalTarget, { db: adminDb,
    select: async ({ customerMessage }) => {
      assert.equal(customerMessage, "Aceito a proposta.");
      await addInbound(proposalJourney.caseId, `proposal-accept-review-${suffix}`, "Aceito a proposta como foi enviada.");
      return { classification: "accept", model: "delayed-test" };
    },
  }), /proposal_response_context_changed/);
  const afterDelayedResponse = (await adminDb.collection("orcamentos").doc(proposalId).get()).data();
  assert.equal(afterDelayedResponse?.commercialDelivery?.customerResponse, undefined);
  const beforeReturn = await getCommercialCaseContext(proposalTarget, adminDb);
  await transferCommercialCase({ ...proposalTarget, transferId: "return-proposal-to-agent", to: owner,
    expectedVersion: beforeReturn.version, reason: "Revisar nova resposta à proposta." }, adminDb);
  await addInbound(proposalJourney.caseId, "acceptance-before-correction-" + suffix, "Aceito a proposta como foi enviada.");
  const waitingAcceptance = await routeActiveProposalResponse(proposalTarget, { db: adminDb,
    select: async () => ({ classification: "accept", model: "old-acceptance-test" }),
  });
  assert.ok(waitingAcceptance.responseId);
  const waitingSnapshot = await adminDb.collection("commercial_os_proposal_responses_v1")
    .doc(waitingAcceptance.responseId).get();
  assert.equal(waitingSnapshot.get("transferStatus"), "completed");
  assert.deepEqual((await getCommercialCaseContext(proposalTarget, adminDb)).owner, { kind: "human", id: sellerId });
  await addInbound(proposalJourney.caseId, `proposal-negotiation-${suffix}`,
    "Gostei, mas consegue melhorar o valor?");
  await assert.rejects(() => reviewProposalResponse({ tenantId, responseId: waitingSnapshot.id,
    reviewId: "stale-acceptance", expectedRevision: proposalDeliveryRevision(waitingSnapshot), reviewerId: sellerId,
    reviewerName: "Vendedor teste", classification: "accept", reason: "Confirmação antiga." }, adminDb),
  /stale_proposal_response_source/);
  assert.equal((await adminDb.collection("commercial_os_proposal_outcome_reviews_v1")
    .where("tenantId", "==", tenantId).get()).empty, true);
  let proposalResponseSelections = 0;
  const routedResponse = await routeActiveProposalResponse({ tenantId, caseId: proposalJourney.caseId }, {
    db: adminDb, select: async ({ proposal, proposalMessage, customerMessage }) => {
      proposalResponseSelections++;
      assert.equal(proposal.totalValue, 1_500);
      assert.match(proposalMessage, /Gestão mensal de campanhas/);
      assert.equal(customerMessage, "Gostei, mas consegue melhorar o valor?");
      return { classification: "negotiate" as const, model: "test-proposal-response" };
    },
  });
  assert.equal(routedResponse.status, "needs_review");
  assert.equal(routedResponse.classification, "negotiate");
  assert.deepEqual(routedResponse.assignedTo, { kind: "human", id: sellerId });
  assert.equal(proposalResponseSelections, 1);
  const responseRecord = (await adminDb.collection("commercial_os_proposal_responses_v1")
    .doc(routedResponse.responseId).get()).data();
  assert.equal(responseRecord?.customerMessage, "Gostei, mas consegue melhorar o valor?");
  assert.equal(responseRecord?.proposalId, proposalId);
  assert.equal(responseRecord?.isInterpretation, true);
  assert.equal(responseRecord?.transferStatus, "not_needed_current_human");
  const proposalAfterResponse = (await adminDb.collection("orcamentos").doc(proposalId).get()).data();
  assert.equal(proposalAfterResponse?.status, "Enviado");
  assert.equal(proposalAfterResponse?.commercialDelivery?.customerResponse?.classification, "negotiate");
  assert.equal(proposalAfterResponse?.commercialDelivery?.customerResponse?.isInterpretation, true);
  assert.equal(proposalAfterResponse?.approved, undefined);
  const replayedResponse = await routeActiveProposalResponse({ tenantId, caseId: proposalJourney.caseId }, {
    db: adminDb, select: async () => { proposalResponseSelections++;
      return { classification: "accept" as const, model: "must-not-run" }; },
  });
  assert.equal(replayedResponse.status, "needs_review");
  assert.equal(replayedResponse.duplicate, true);
  assert.equal(proposalResponseSelections, 1);
  assert.equal(providerCalls, deliveryCalls + 1);
  const responseBeforeReview = await adminDb.collection("commercial_os_proposal_responses_v1")
    .doc(routedResponse.responseId).get();
  const responseReview = await reviewProposalResponse({ tenantId,
    responseId: routedResponse.responseId, reviewId: `response-review-${suffix}`,
    expectedRevision: `${responseBeforeReview.updateTime!.seconds}:${responseBeforeReview.updateTime!.nanoseconds}`,
    reviewerId: sellerId, reviewerName: "Vendedor teste", classification: "negotiate",
    reason: "Cliente pediu uma condição diferente; vou responder pessoalmente." }, adminDb);
  assert.equal(responseReview.status, "reviewed");
  assert.equal(responseReview.proposalStatus, "Enviado");
  const reviewedResponse = (await adminDb.collection("commercial_os_proposal_responses_v1")
    .doc(routedResponse.responseId).get()).data();
  assert.equal(reviewedResponse?.status, "reviewed");
  assert.equal(reviewedResponse?.humanReview?.commercialOutcomeNotApplied, true);
  assert.equal((await adminDb.collection("orcamentos").doc(proposalId).get()).data()?.status, "Enviado");
  assert.ok(responseReview.negotiationReviewId);
  const negotiationRef = adminDb.collection("commercial_os_proposal_negotiation_reviews_v1")
    .doc(String(responseReview.negotiationReviewId));
  const negotiationBeforeDecision = await negotiationRef.get();
  assert.equal(negotiationBeforeDecision.data()?.status, "pending");
  const counterproposal = await decideProposalNegotiation({ tenantId,
    negotiationReviewId: String(responseReview.negotiationReviewId),
    expectedRevision: `${negotiationBeforeDecision.updateTime!.seconds}:${negotiationBeforeDecision.updateTime!.nanoseconds}`,
    decisionId: `counterproposal-${suffix}`, decision: "create_draft",
    reason: "Condição revisada e autorizada pelo responsável comercial.", totalValue: 1_400,
    validUntil: proposalValidUntil, summary: "Gestão mensal de campanhas com condição comercial revisada.",
    actorId: sellerId, actorName: "Vendedor teste" }, adminDb);
  assert.equal(counterproposal.status, "draft_created");
  const counterproposalId = String(counterproposal.proposalId);
  const counterproposalDraft = await adminDb.collection("orcamentos").doc(counterproposalId).get();
  assert.equal(counterproposalDraft.data()?.status, "Rascunho");
  assert.equal(counterproposalDraft.data()?.valorTotal, 1_400);
  assert.equal(counterproposalDraft.data()?.commercialRevision?.baseProposalId, proposalId);
  assert.equal((await adminDb.collection("orcamentos").doc(proposalId).get()).data()?.status, "Enviado");
  const counterproposalContentHash = String(counterproposalDraft.data()?.commercialRevision?.draftContentHash);
  await negotiationRef.update({ draftContentHash: "0".repeat(64) });
  await assert.rejects(() => approveProposalDelivery({ tenantId, proposalId: counterproposalId,
    expectedRevision: proposalDeliveryRevision(counterproposalDraft), reviewerId: sellerId,
    reviewerName: "Vendedor teste" }, adminDb), /stale_proposal_delivery_source/);
  await negotiationRef.update({ draftContentHash: counterproposalContentHash });
  const counterproposalAfterIntegrityCheck = await adminDb.collection("orcamentos").doc(counterproposalId).get();
  const counterApproval = await approveProposalDelivery({ tenantId, proposalId: counterproposalId,
    expectedRevision: proposalDeliveryRevision(counterproposalAfterIntegrityCheck), reviewerId: sellerId,
    reviewerName: "Vendedor teste" }, adminDb);
  assert.equal(counterApproval.status, "approved");
  const counterDeliveryCalls = providerCalls;
  const counterDelivery = await runProposalDeliveryJob({ jobId: counterApproval.jobId },
    { db: adminDb, execute: async (target) => send(target.caseId, target.actionId) });
  assert.equal(counterDelivery.status, "completed");
  assert.equal(providerCalls, counterDeliveryCalls + 1);
  assert.equal((await adminDb.collection("orcamentos").doc(counterproposalId).get()).data()?.status, "Enviado");
  const originalAfterCounterproposal = (await adminDb.collection("orcamentos").doc(proposalId).get()).data();
  assert.equal(originalAfterCounterproposal?.status, "Enviado");
  assert.equal(originalAfterCounterproposal?.commercialNegotiation?.status, "counterproposal_sent");
  assert.equal(originalAfterCounterproposal?.commercialNegotiation?.supersededByProposalId, counterproposalId);
  assert.equal((await negotiationRef.get()).data()?.status, "counterproposal_sent");
  const sellerMembership = await assertTenantAccess(sellerId, tenantId);
  await assert.rejects(() => commitProposalMutation({ tenantId, budgetId: proposalId,
    membership: sellerMembership, actorId: sellerId, actorName: "Vendedor teste",
    body: { status: "Aprovado" } }), /versionamento/);
  const reviewQuestion = async (key: string, question: string, topic: "other" | "value" | "validity") => {
    await addInbound(proposalJourney.caseId, `${key}-${suffix}`, question);
    const routed = await routeActiveProposalResponse({ tenantId, caseId: proposalJourney.caseId }, {
      db: adminDb, select: async () => ({ classification: "question", questionTopics: [topic], model: "test" }),
    });
    assert.ok(routed.responseId);
    const classified = await adminDb.collection("commercial_os_proposal_responses_v1").doc(routed.responseId).get();
    const result = await reviewProposalResponse({ tenantId, responseId: routed.responseId,
      reviewId: `review-${key}-${suffix}`, expectedRevision: proposalDeliveryRevision(classified),
      reviewerId: sellerId, reviewerName: "Vendedor teste", classification: "question",
      reason: "Pergunta conferida com a proposta vigente." }, adminDb);
    assert.ok(result.questionReviewId);
    const ref = adminDb.collection("commercial_os_proposal_question_reviews_v1").doc(result.questionReviewId);
    const questionReview = await ref.get();
    return { ref, questionReview, decision: { tenantId, answerReviewId: ref.id, actorId: sellerId,
      expectedRevision: proposalDeliveryRevision(questionReview), decisionId: `decision-${key}-${suffix}` } };
  };
  const queued = await reviewQuestion("price-before-expiration", "Qual é o valor?", "value");
  await decideProposalQuestion({ ...queued.decision, decision: "send" }, adminDb);
  let pendingChannelReads = 0;
  await runProposalQuestionJob(queued.ref.id, { db: adminDb,
    execute: (target) => executeCommercialTextAction(target, {
      resolveChannel: async () => {
        if (++pendingChannelReads === 2) await settings.update({ timezone: expiredTimeZone });
        return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => assert.fail("A queued price answer must not send after the proposal expires"),
    }) });
  assert.equal(pendingChannelReads, 2);
  assert.equal((await queued.ref.get()).get("status"), "needs_attention");

  const expiredPrice = await reviewQuestion("expired-price", "Quanto custa a proposta?", "value");
  assert.equal(expiredPrice.questionReview.get("status"), "needs_human_answer");
  assert.equal(expiredPrice.questionReview.get("answerText"), null);
  const expiry = await reviewQuestion("expired-validity", "A proposta ainda vale?", "validity");
  assert.match(expiry.questionReview.get("answerText"), /validade desta versão terminou/);
  assert.equal(expiry.questionReview.get("proof.validityExpired"), true);
  await decideProposalQuestion({ ...expiry.decision, decision: "send" }, adminDb);
  await runProposalQuestionJob(expiry.ref.id, { db: adminDb, execute: (target) => send(target.caseId, target.actionId) });
  assert.equal((await expiry.ref.get()).get("status"), "answered");

  await addInbound(proposalJourney.caseId, "expired-acceptance-" + suffix, "Aceito a contraproposta.");
  const lateResponse = await routeActiveProposalResponse(proposalTarget, { db: adminDb,
    select: async () => ({ classification: "accept", model: "late-acceptance-test" }) });
  assert.ok(lateResponse.responseId);
  const lateResponseSnap = await adminDb.collection("commercial_os_proposal_responses_v1").doc(lateResponse.responseId).get();
  const lateReview = await reviewProposalResponse({ tenantId, responseId: lateResponse.responseId,
    reviewId: "late-acceptance-review-" + suffix, expectedRevision: proposalDeliveryRevision(lateResponseSnap),
    reviewerId: sellerId, reviewerName: "Vendedor teste", classification: "accept",
    reason: "Aceite recebido pela operação." }, adminDb);
  assert.ok(lateReview.outcomeReviewId);
  const lateOutcomeRef = adminDb.collection("commercial_os_proposal_outcome_reviews_v1").doc(lateReview.outcomeReviewId);
  const lateOutcomeSnap = await lateOutcomeRef.get();
  await assert.rejects(() => getProposalOutcomeContext({ tenantId, outcomeReviewId: lateOutcomeRef.id,
    expectedRevision: proposalDeliveryRevision(lateOutcomeSnap), actorId: sellerId }, adminDb), /aceite foi recebido depois da validade/);
  await assert.rejects(() => decideProposalOutcome({ tenantId, outcomeReviewId: lateOutcomeRef.id,
    expectedRevision: proposalDeliveryRevision(lateOutcomeSnap), decisionId: "late-confirm-" + suffix, decision: "confirm",
    reason: "Conferir o momento em que o cliente aceitou.", actorId: sellerId, actorName: "Vendedor teste",
    membership: sellerMembership }, adminDb), /aceite foi recebido depois da validade/);
  assert.equal((await lateOutcomeRef.get()).get("status"), "needs_attention");
  assert.equal((await adminDb.collection("orcamentos").doc(counterproposalId).get()).get("status"), "Enviado");
  assert.equal((await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
    .where("orcamentoId", "==", counterproposalId).get()).size, 0);
  await settings.update({ timezone: proposalTimeZone });

  const unsupported = await reviewQuestion("installments", "Posso parcelar em três vezes?", "other");
  assert.equal(unsupported.questionReview.data()?.status, "needs_human_answer");
  assert.equal(unsupported.questionReview.data()?.answerText, null);
  await assert.rejects(() => decideProposalQuestion({ ...unsupported.decision, decision: "send" }, adminDb),
    /stale_proposal_question_review/);
  await decideProposalQuestion({ ...unsupported.decision, decision: "resolve" }, adminDb);
  const withdrawnQuestion = await reviewQuestion("withdrawn-price", "Qual era o valor mesmo?", "value");
  const withdrawnSource = withdrawnQuestion.questionReview.get("proof.customerMessageId");
  assert.equal(withdrawnQuestion.questionReview.get("proposalId"), counterproposalId);
  await decideProposalQuestion({ ...withdrawnQuestion.decision, decision: "send" }, adminDb);
  const callsBeforeWithdrawal = providerCalls;
  let withdrawalChannelReads = 0;
  await runProposalQuestionJob(withdrawnQuestion.ref.id, { db: adminDb,
    execute: (target) => executeCommercialTextAction(target, {
      resolveChannel: async () => {
        if (++withdrawalChannelReads === 2) {
          await adminDb.collection("messages").doc(withdrawnSource).update({ contentUnavailable: true });
        }
        return { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" };
      },
      sendText: async () => assert.fail("A withdrawn proposal question has no reply to dispatch"),
    }) });
  assert.equal(withdrawalChannelReads, 2);
  assert.equal((await withdrawnQuestion.ref.get()).get("status"), "needs_attention");
  assert.equal((await adminDb.collection("commercial_os_proposal_question_jobs_v1").doc(withdrawnQuestion.ref.id).get())
    .get("status"), "needs_attention");
  assert.equal(providerCalls, callsBeforeWithdrawal);

  const staleQuestion = await reviewQuestion("stale-price", "Qual é o valor?", "value");
  const currentQuestion = await reviewQuestion("current-price", "Você confirma o valor final?", "value");
  const handledQuestion = await routeActiveProposalResponse({ tenantId, caseId: proposalJourney.caseId }, {
    db: adminDb, select: async () => assert.fail("A replay must not reclassify a reviewed response"),
  });
  assert.equal(handledQuestion.status, "handled");
  await assert.rejects(() => decideProposalQuestion({ ...staleQuestion.decision, decision: "send" }, adminDb),
    /stale_proposal_question_review/);
  const inbox = await getCommercialOperationInbox({ tenantId }, adminDb);
  assert.match(inbox.items.find((item) => item.answerReviewId === currentQuestion.ref.id)?.proposedAnswer || "",
    /R\$\s*1\.400,00/);
  const questionCalls = providerCalls;
  await decideProposalQuestion({ ...currentQuestion.decision, decision: "send" }, adminDb);
  assert.equal(providerCalls, questionCalls);
  const executeAnswer = (target: Parameters<typeof executeCommercialTextAction>[0]) =>
    send(target.caseId, target.actionId);
  await runProposalQuestionJob(currentQuestion.ref.id, { db: adminDb, execute: executeAnswer });
  const answered = (await currentQuestion.ref.get()).data();
  assert.equal(answered?.status, "answered");
  assert.match((await adminDb.collection("messages").doc(answered?.messageId).get()).data()?.text,
    /R\$\s*1\.400,00/);
  await runProposalQuestionJob(currentQuestion.ref.id, { db: adminDb, execute: executeAnswer });
  assert.equal(providerCalls, questionCalls + 1);
  await addInbound(proposalJourney.caseId, `proposal-accept-${suffix}`,
    "Aceito a proposta como foi enviada.");
  const acceptedResponse = await routeActiveProposalResponse({ tenantId, caseId: proposalJourney.caseId }, {
    db: adminDb, select: async ({ proposal, customerMessage }) => {
      assert.equal(proposal.totalValue, 1_400);
      assert.equal(customerMessage, "Aceito a proposta como foi enviada.");
      return { classification: "accept" as const, model: "test-proposal-acceptance" };
    },
  });
  assert.equal(acceptedResponse.status, "needs_review");
  assert.equal(acceptedResponse.classification, "accept");
  const activeProposalCase = (await adminDb.collection("commercial_cases_v1")
    .where("tenantId", "==", tenantId).where("caseId", "==", proposalJourney.caseId).limit(1).get()).docs[0].data();
  assert.equal(activeProposalCase.activeProposal?.responseId, acceptedResponse.responseId);
  await finalizeProposalDelivery({ tenantId, caseId: proposalJourney.caseId, actionId: counterDelivery.actionId }, adminDb);
  const caseAfterReplay = (await adminDb.collection("commercial_cases_v1")
    .where("tenantId", "==", tenantId).where("caseId", "==", proposalJourney.caseId).limit(1).get()).docs[0].data();
  assert.equal(caseAfterReplay.activeProposal?.responseId, acceptedResponse.responseId);
  const acceptanceBeforeReview = await adminDb.collection("commercial_os_proposal_responses_v1")
    .doc(acceptedResponse.responseId).get();
  const acceptanceReview = await reviewProposalResponse({ tenantId,
    responseId: acceptedResponse.responseId, reviewId: `acceptance-review-${suffix}`,
    expectedRevision: `${acceptanceBeforeReview.updateTime!.seconds}:${acceptanceBeforeReview.updateTime!.nanoseconds}`,
    reviewerId: sellerId, reviewerName: "Vendedor teste", classification: "accept",
    reason: "A mensagem confirma claramente o aceite da proposta enviada." }, adminDb);
  assert.equal(acceptanceReview.status, "reviewed");
  assert.ok(acceptanceReview.outcomeReviewId);
  assert.equal((await adminDb.collection("orcamentos").doc(counterproposalId).get()).data()?.status, "Enviado");
  assert.equal((await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
    .where("orcamentoId", "==", counterproposalId).get()).size, 0);
  const outcomeRef = adminDb.collection("commercial_os_proposal_outcome_reviews_v1")
    .doc(String(acceptanceReview.outcomeReviewId));
  const outcomeBeforeDecision = await outcomeRef.get();
  assert.equal(outcomeBeforeDecision.data()?.status, "pending");
  const contextInput = { tenantId, outcomeReviewId: outcomeRef.id,
    expectedRevision: proposalDeliveryRevision(outcomeBeforeDecision), actorId: sellerId };
  const evidence = await getProposalOutcomeContext(contextInput, adminDb);
  assert.equal(evidence.message, "Aceito a proposta como foi enviada.");
  assert.equal(evidence.proposal.totalValue, 1_400);
  const sourceLink = new URL(evidence.href!, "http://127.0.0.1");
  assert.equal(sourceLink.searchParams.get("tenantId"), tenantId);
  assert.equal(sourceLink.searchParams.get("messageId"), `message-proposal-accept-${suffix}`);
  assert.match(sourceLink.searchParams.get("messageGeneration") || "", /^\d{12}:\d{9}$/);
  await assert.rejects(getProposalOutcomeContext({ ...contextInput, actorId: "unrelated-operator" }, adminDb));
  const reviewedBudget = adminDb.collection("orcamentos").doc(counterproposalId);
  await reviewedBudget.update({ valorTotal: 1_350 });
  await assert.rejects(getProposalOutcomeContext(contextInput, adminDb), /condições da proposta mudaram/);
  await reviewedBudget.update({ valorTotal: 1_400 });
  const acceptanceMessage = adminDb.collection("messages").doc(`message-proposal-accept-${suffix}`);
  await acceptanceMessage.update({ deleted: true });
  await assert.rejects(getProposalOutcomeContext(contextInput, adminDb), /mensagem usada na decisão/);
  await acceptanceMessage.update({ deleted: false });
  await t.test("authenticated final review includes evidence without approving or recording payment", {
    skip: process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099",
  }, async () => {
    const email = `${sellerId}@qa.invalid`, password = randomUUID();
    const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
    await adminAuth.createUser({ uid: sellerId, email, password });
    await entitlements.set({ tenantId, mode: "custom", modules: { inbox: true, crm: true }, limits: {} });
    try {
      const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      assert.equal(login.status, 200);
      const { idToken } = await login.json();
      const url = new URL("http://127.0.0.1/commercial-operations");
      url.searchParams.set("outcomeReviewId", outcomeRef.id);
      url.searchParams.set("outcomeRevision", contextInput.expectedRevision);
      const context = { params: Promise.resolve({ tenantId }) };
      assert.equal((await getCommercialOperation(new Request(url), context)).status, 401);
      const signedIn = () => getCommercialOperation(new Request(url, { headers: { Authorization: `Bearer ${idToken}` } }), context);
      const result = await signedIn();
      assert.equal(result.status, 200);
      const payload = await result.json();
      assert.equal(payload.outcomeContext?.message, evidence.message);
      assert.deepEqual(payload.outcomeContext?.proposal, evidence.proposal);
      assert.equal((await reviewedBudget.get()).get("status"), "Enviado");
      assert.equal((await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
        .where("orcamentoId", "==", counterproposalId).get()).size, 0);
      url.searchParams.set("outcomeRevision", "0:0");
      const stale = await (await signedIn()).json();
      assert.equal(stale.outcomeContext, undefined);
      assert.match(stale.outcomeError, /decisão mudou/);
    } finally {
      await Promise.all([adminAuth.deleteUser(sellerId), entitlements.delete()]);
    }
  });
  const outcomeDecisionId = `outcome-decision-${suffix}`;
  const receiptInput = { tenantId, actorId: sellerId, outcomeReviewId: outcomeRef.id, decisionId: outcomeDecisionId };
  assert.deepEqual(await getProposalAcceptanceReceipt(receiptInput, adminDb), { status: "waiting" });
  await assert.rejects(() => decideProposalOutcome({ tenantId,
    outcomeReviewId: String(acceptanceReview.outcomeReviewId),
    expectedRevision: `${outcomeBeforeDecision.updateTime!.seconds}:${outcomeBeforeDecision.updateTime!.nanoseconds}`,
    decisionId: outcomeDecisionId, decision: "confirm",
    reason: "Aceite conferido na conversa; registrar resultado comercial.", actorId: sellerId,
    actorName: "Vendedor teste", membership: sellerMembership }, adminDb,
  { apply: async () => {
    const budgetRef = adminDb.collection("orcamentos").doc(counterproposalId);
    const version = (await budgetRef.get()).get("revision") || 0;
    await budgetRef.update({ valorTotal: 1_350 });
    await assert.rejects(() => commitProposalMutation({ tenantId, budgetId: counterproposalId,
      membership: sellerMembership, actorId: sellerId, actorName: "Vendedor teste",
      body: { status: "Aprovado", expectedRevision: version }, commercialOutcomeReviewId: outcomeRef.id }),
    /condições da proposta mudaram/);
    await budgetRef.update({ valorTotal: 1_400 });
    throw new Error("simulated_worker_interruption");
  } }), /simulated_worker_interruption/);
  assert.equal((await outcomeRef.get()).data()?.status, "approved_for_apply");
  assert.equal((await adminDb.collection("orcamentos").doc(counterproposalId).get()).data()?.status, "Enviado");
  assert.deepEqual(await getProposalAcceptanceReceipt(receiptInput, adminDb), { status: "processing" });
  const recovery = await runProposalOutcomePass({ tenantId }, { db: adminDb });
  assert.equal(recovery.attempted, 1);
  assert.equal(recovery.results[0]?.error, undefined);
  const appliedOutcome = recovery.results[0]?.result;
  assert.equal(appliedOutcome.status, "applied");
  assert.equal(appliedOutcome.targetStatus, "Aprovado");
  assert.equal((await adminDb.collection("orcamentos").doc(counterproposalId).get()).data()?.status, "Aprovado");
  assert.equal((await outcomeRef.get()).data()?.status, "applied");
  const financeAfterOutcome = await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
    .where("orcamentoId", "==", counterproposalId).get();
  assert.equal(financeAfterOutcome.size, 1);
  assert.equal(financeAfterOutcome.docs[0].data().status, "pendente");
  assert.equal(financeAfterOutcome.docs[0].data().valor, 1_400);
  assert.deepEqual(await getProposalAcceptanceReceipt(receiptInput, adminDb), {
    status: "registered", proposalId: counterproposalId, leadId: evidence.leadId,
  });
  assert.equal(await getProposalAcceptanceReceipt({ ...receiptInput, decisionId: "a-different-attempt" }, adminDb), null);
  await t.test("an authenticated receipt read recovers the stored acceptance without another POST", {
    skip: process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099",
  }, async () => {
    const email = `${sellerId}@qa.invalid`, password = randomUUID();
    const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
    await adminAuth.createUser({ uid: sellerId, email, password });
    await entitlements.set({ tenantId, mode: "custom", modules: { inbox: true, crm: true }, limits: {} });
    try {
      const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      assert.equal(login.status, 200);
      const { idToken } = await login.json();
      const query = new URLSearchParams({ outcomeReviewId: outcomeRef.id, receiptDecisionId: outcomeDecisionId });
      const read = () => getCommercialOperation(new Request(`http://127.0.0.1/commercial-operations?${query}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      }), { params: Promise.resolve({ tenantId }) });
      const result = await read();
      assert.equal(result.status, 200);
      assert.deepEqual((await result.json()).receipt, { status: "registered", proposalId: counterproposalId, leadId: evidence.leadId });
      query.set("receiptDecisionId", "another-attempt");
      assert.equal((await (await read()).json()).receipt, null);
      assert.equal((await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
        .where("orcamentoId", "==", counterproposalId).get()).size, 1);
    } finally {
      await Promise.all([adminAuth.deleteUser(sellerId), entitlements.delete()]);
    }
  });
  const replayedOutcome = await decideProposalOutcome({ tenantId,
    outcomeReviewId: String(acceptanceReview.outcomeReviewId),
    expectedRevision: `${outcomeBeforeDecision.updateTime!.seconds}:${outcomeBeforeDecision.updateTime!.nanoseconds}`,
    decisionId: outcomeDecisionId, decision: "confirm",
    reason: "Aceite conferido na conversa; registrar resultado comercial.", actorId: sellerId,
    actorName: "Vendedor teste", membership: sellerMembership }, adminDb);
  assert.equal(replayedOutcome.status, "applied");
  assert.equal((await adminDb.collection("financeiro").where("tenantId", "==", tenantId)
    .where("orcamentoId", "==", counterproposalId).get()).size, 1);
  const replayedProposal = await reviewOfferFulfillment({ tenantId, caseId: proposalJourney.caseId,
    taskId: proposalTask.application.resultId, expectedRevision: offerFulfillmentReviewRevision(proposalReview),
    reviewerId: sellerId, reviewerName: "Vendedor teste", decision: "confirm",
    reason: "Escopo e valor conferidos.", confirmation: { kind: "proposal", totalValue: 1_500,
      validUntil: proposalValidUntil, summary: "Gestão mensal de campanhas." } }, adminDb);
  assert.equal(replayedProposal.status, "duplicate");
  assert.equal((await adminDb.collection("orcamentos").where("tenantId", "==", tenantId)
    .where("commercialTaskId", "==", proposalTask.application.resultId).get()).size, 2);
  assert.equal(providerCalls, 26);

  await t.test("the selected internal offer sends its own bytes and a replacement cannot reach WhatsApp",
    { skip: !storageEmulated }, async () => {
      const bucket = adminStorage.bucket(`${projectId}.appspot.com`);
      const objectPath = `kb-media/${tenantId}/2026-12-02/${randomUUID()}.png`;
      const file = bucket.file(objectPath), token = randomUUID();
      const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6iAAAAAASUVORK5CYII=", "base64");
      const upload = { resumable: false, metadata: { contentType: "image/png",
        metadata: { tenantId, purpose: "kb_media", firebaseStorageDownloadTokens: token } } };
      await file.save(photo, upload);
      try {
        const photoUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
        await adminDb.collection("kb_docs").doc(productId).update({ mediaItems: [
          { mediaType: "image", mediaUrl: photoUrl, mediaStoragePath: objectPath, usage: "auto" },
        ] });
        const storeCase = async (name: string) => {
          const target = { tenantId, caseId: `${name}-${suffix}`, roleId: "reception" };
          const request = await setup(target.caseId, "Quero a camisa do Galo");
          await runPendingOfferTask(request, { select: async () => [productId] });
          const options = await coordinateCommercialCase(target, choose("present_offer_candidates"));
          await send(target.caseId, options.application.resultId);
          await addInbound(target.caseId, `choice-${target.caseId}`, "1");
          const picked = await coordinateCommercialCase(target, choose("present_offer_next_steps"));
          await send(target.caseId, picked.application.resultId);
          await addInbound(target.caseId, `photo-${target.caseId}`, "Pode me mandar a foto dessa camisa?");
          return target;
        };
        let mediaCalls = 0;
        const sendPhoto = (target: Parameters<typeof executeCommercialMediaAction>[0]) => executeCommercialMediaAction(target, {
          resolveChannel: async () => ({ id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
            phoneNumberId: "phone-1", accessToken: "test" }),
          sendMedia: async (_channel, payload) => {
            mediaCalls += 1;
            assert.equal(payload.to, phone);
            assert.equal(payload.mediaType, "image");
            assert.equal(payload.mediaUrl, undefined);
            assert.deepEqual(payload.buffer, photo);
            return { provider: "evolution", externalMessageId: `internal-photo-${suffix}`, payload: {} };
          },
        });
        const first = await storeCase("photo-purchase");
        const result = await runCommercialCaseCycle(first, { sendMedia: sendPhoto,
          selectModel: async () => assert.fail("A proven photo does not need a model to choose an asset") });
        assert.equal(result.status, "action_processed");
        if (result.status !== "action_processed") return;
        assert.equal(result.sendStatus, "accepted");
        const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).get();
        const sent = messages.docs.find((doc) => doc.get("commercialActionId") === result.actionId);
        assert.equal(sent?.get("commercialOfferId"), productId);
        assert.equal(sent?.get("mediaUrl"), photoUrl);
        assert.equal(mediaCalls, 1);
        await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
          messageId: `internal-photo-${suffix}`, status: "delivered", timestampMs: Date.now(),
          recipientId: phone, errorCode: "", errorMessage: "",
        }] });
        assert.equal((await getCommercialAction({ ...first, actionId: result.actionId }))?.status, "delivered");
        await assert.rejects(() => sendPhoto({ ...first, actionId: result.actionId }), /media_action_not_ready/);
        assert.equal(mediaCalls, 1);

        await addInbound(first.caseId, `other-team-${suffix}`, "Manda a foto da camisa do Flamengo");
        const other = await coordinateCommercialCase(first, choose("wait"));
        assert.equal(other.decision.outcome, "wait");

        const second = await storeCase("photo-replaced");
        const prepared = await coordinateCommercialCase(second, choose("wait"));
        assert.equal(prepared.decision.outcome, "present_offer_media");
        await file.save(Buffer.concat([photo, Buffer.from([1])]), upload);
        assert.deepEqual(await sendPhoto({ ...second, actionId: prepared.application.resultId }), { status: "failed_preflight" });
        assert.equal(mediaCalls, 1);
      } finally {
        await file.delete({ ignoreNotFound: true });
      }
    });
});
