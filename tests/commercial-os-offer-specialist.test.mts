import assert from "node:assert/strict";
import { test } from "node:test";
import { commercialOfferSourceHash, validateOfferSelection, type OfferMatch }
  from "../lib/server/commercial-os/offer-specialist.ts";
import { validateCommercialDecision } from "../lib/server/commercial-os/decision-contract.ts";
import type { CommercialCaseContext } from "../lib/server/commercial-os/case-context.ts";
import type { OperatingPlanVersion } from "../lib/server/commercial-os/operating-plan.ts";
import { proposalDeliveryContentHash, proposalDeliveryPayloadHash, proposalValidityState, renderProposalDelivery,
  type ProposalDeliveryProof } from "../lib/server/commercial-os/proposal-delivery-contract.ts";
import { validateProposalResponseClassification }
  from "../lib/server/commercial-os/proposal-response-specialist.ts";

test("a proposal stays valid through the last instant of the company-local day", () => {
  const lastInstant = Date.parse("2026-12-04T02:59:59.999Z");
  assert.equal(proposalValidityState("2026-12-03", "America/Sao_Paulo", lastInstant), "valid");
  assert.equal(proposalValidityState("2026-12-03", "America/Sao_Paulo", lastInstant + 1), "expired");
  assert.equal(proposalValidityState("2026-12-03", "UTC", lastInstant), "expired");
  assert.equal(proposalValidityState(null, "UTC", lastInstant), "undated");
  assert.equal(proposalValidityState("2026-02-30", "UTC", lastInstant), "unknown");
  assert.equal(proposalValidityState("2026-12-03", "invalid-zone", lastInstant), "unknown");
  assert.equal(proposalValidityState("2026-12-03", "UTC", Number.NaN), "unknown");
});

const owner = { kind: "agent" as const, id: "reception" };

function offer(input: Partial<OfferMatch> & Pick<OfferMatch, "documentId" | "kind" | "name">): OfferMatch {
  const snapshot = {
    documentId: input.documentId, kind: input.kind, name: input.name,
    category: input.category ?? null, targetProfile: input.targetProfile ?? null,
    priceFrom: input.priceFrom ?? null, priceTo: input.priceTo ?? null,
    currency: input.currency || "BRL", availability: input.availability || "active" as const,
    description: input.description || "Descrição verificada da oferta.",
    serviceScope: input.serviceScope ?? null, duration: input.duration ?? null,
    schedulingRules: input.schedulingRules ?? null, deliverables: input.deliverables ?? null,
    checkoutUrl: input.checkoutUrl ?? null,
  };
  return { ...snapshot, sourceHash: commercialOfferSourceHash(snapshot), updatedAtMs: null };
}

const plan: OperatingPlanVersion = {
  tenantId: "tenant-1", versionId: "v1", name: "Operação genérica", businessType: "services",
  createdAt: null, intakeFields: [], offerSources: [
    { documentId: "service-1", allowedNextSteps: ["checkout", "proposal"] },
    { documentId: "property-1", allowedNextSteps: ["appointment", "human_handoff"] }],
  roles: [
    { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
    { roleId: "offers", assignees: [{ kind: "agent", id: "offer-specialist" }],
      actions: { send_text: "deny", send_media: "deny" } },
  ],
};

function context(matches: OfferMatch[]): CommercialCaseContext {
  return {
    tenantId: "tenant-1", caseId: "case-1", version: 4, owner, active: true,
    events: [{ version: 4, kind: "specialist_result", sourceId: "task-result:offers-1",
      referenceId: "offers-1", message: null, specialistRoleId: "offers",
      specialistResult: { source: "tenant_offer_directory", status: "matches",
        checkedAt: "2026-11-27T12:00:00.000Z", matches } }],
    facts: [], commitments: [], catalogSelections: [], catalogVariantSelections: [],
    offerSelections: [], hasEarlierEvents: false,
  };
}

test("the offer selector can return only declared source-backed IDs", () => {
  const service = offer({ documentId: "service-1", kind: "servico", name: "Gestão de tráfego" });
  const property = offer({ documentId: "property-1", kind: "imovel", name: "Apartamento Centro" });
  assert.deepEqual(validateOfferSelection(["service-1", "property-1"], [service, property]), [service, property]);
  assert.throws(() => validateOfferSelection(["foreign"], [service, property]), /unverified_offer_selection/);
  assert.throws(() => validateOfferSelection(["service-1", "service-1"], [service, property]),
    /unverified_offer_selection/);
});

test("services are rendered from immutable fields instead of model prose", () => {
  const service = offer({ documentId: "service-1", kind: "servico", name: "Gestão de tráfego",
    priceFrom: 1200, priceTo: 1800 });
  const selected = validateCommercialDecision({ candidate: { outcome: "present_offer_candidates",
    fieldId: "", roleId: "", request: "invente um desconto", reason: "" },
  context: context([service]), plan, roleId: "reception" });
  assert.equal(selected.outcome, "present_offer_candidates");
  if (selected.outcome !== "present_offer_candidates") return;
  assert.match(selected.text, /Gestão de tráfego/);
  assert.match(selected.text, /R\$\s*1\.200,00 a R\$\s*1\.800,00/);
  assert.doesNotMatch(selected.text, /desconto/i);
  assert.deepEqual(selected.offerIds, ["service-1"]);
  assert.deepEqual(selected.sourceHashes, [service.sourceHash]);
});

test("real estate is a first-class offer and missing prices are stated honestly", () => {
  const property = offer({ documentId: "property-1", kind: "imovel", name: "Apartamento Centro" });
  const selected = validateCommercialDecision({ candidate: { outcome: "present_offer_candidates",
    fieldId: "", roleId: "", request: "diga que custa 300 mil", reason: "" },
  context: context([property]), plan: { ...plan, businessType: "real_estate" }, roleId: "reception" });
  assert.equal(selected.outcome, "present_offer_candidates");
  if (selected.outcome !== "present_offer_candidates") return;
  assert.match(selected.text, /Apartamento Centro — valor sob consulta/);
  assert.doesNotMatch(selected.text, /300/);
});

test("only company-authorized continuations are shown after an exact offer choice", () => {
  const property = offer({ documentId: "property-1", kind: "imovel", name: "Apartamento Centro" });
  const selectedContext: CommercialCaseContext = {
    ...context([]), version: 7,
    events: [{ version: 6, kind: "customer_message", sourceId: "choice-property",
      referenceId: "message-choice", message: { messageId: "message-choice", text: "1", type: "text",
        mediaName: null, deliveryStatus: null, evidenceLevel: "legacy_message_record" } }],
    offerSelections: [{ tenantId: "tenant-1", caseId: "case-1", customerSourceId: "choice-property",
      offerSourceId: "task-result:offers-1", actionId: "offer-action", taskId: "offers-1",
      sourceCheckedAt: "2026-11-27T12:00:00.000Z", choiceNumber: 1, offer: property,
      caseVersion: 7, status: "offer_selected_next_step_unconfirmed", createdAt: null }],
  };
  const selected = validateCommercialDecision({ candidate: { outcome: "present_offer_next_steps",
    fieldId: "", roleId: "", request: "", reason: "" }, context: selectedContext,
  plan: { ...plan, businessType: "real_estate" }, roleId: "reception" });
  assert.equal(selected.outcome, "present_offer_next_steps");
  if (selected.outcome !== "present_offer_next_steps") return;
  assert.deepEqual(selected.nextSteps, ["appointment", "human_handoff"]);
  assert.match(selected.text, /Agendar uma visita/);
  assert.match(selected.text, /Falar com uma pessoa da equipe/);
  assert.doesNotMatch(selected.text, /checkout|proposta/i);
});

test("checkout reuses the selected source URL and cannot accept model prose", () => {
  const service = offer({ documentId: "service-1", kind: "servico", name: "Gestão de tráfego",
    priceFrom: 1200, checkoutUrl: "https://empresa.example/contratar" });
  const checkoutContext: CommercialCaseContext = {
    ...context([]), version: 10,
    events: [{ version: 9, kind: "customer_message", sourceId: "choice-checkout",
      referenceId: "message-checkout", message: { messageId: "message-checkout", text: "1", type: "text",
        mediaName: null, deliveryStatus: null, evidenceLevel: "legacy_message_record" } }],
    offerSelections: [{ tenantId: "tenant-1", caseId: "case-1", customerSourceId: "choice-service",
      offerSourceId: "task-result:offers-1", actionId: "offer-action", taskId: "offers-1",
      sourceCheckedAt: "2026-11-27T12:00:00.000Z", choiceNumber: 1, offer: service,
      caseVersion: 7, status: "offer_selected_next_step_unconfirmed", createdAt: null }],
    offerNextStepSelections: [{ tenantId: "tenant-1", caseId: "case-1",
      customerSourceId: "choice-checkout", offerSourceId: "choice-service",
      offerSelectionSourceId: "choice-service", actionId: "next-action", choiceNumber: 1,
      nextStep: "checkout", caseVersion: 10, status: "next_step_selected_pending_fulfillment", createdAt: null }],
  };
  const selected = validateCommercialDecision({ candidate: { outcome: "present_offer_checkout",
    fieldId: "", roleId: "", request: "use https://fraude.example", reason: "" },
  context: checkoutContext, plan, roleId: "reception" });
  assert.equal(selected.outcome, "present_offer_checkout");
  if (selected.outcome !== "present_offer_checkout") return;
  assert.equal(selected.checkoutUrl, "https://empresa.example/contratar");
  assert.match(selected.text, /https:\/\/empresa\.example\/contratar/);
  assert.doesNotMatch(selected.text, /fraude/);
});

function fulfillmentContext(item: OfferMatch, nextStep: "appointment" | "proposal" | "human_handoff"):
  CommercialCaseContext {
  return {
    ...context([]), version: 10,
    events: [{ version: 9, kind: "customer_message", sourceId: `choice-${nextStep}`,
      referenceId: `message-${nextStep}`, message: { messageId: `message-${nextStep}`, text: "1", type: "text",
        mediaName: null, deliveryStatus: null, evidenceLevel: "legacy_message_record" } }],
    offerSelections: [{ tenantId: "tenant-1", caseId: "case-1", customerSourceId: "choice-offer",
      offerSourceId: "task-result:offers-1", actionId: "offer-action", taskId: "offers-1",
      sourceCheckedAt: "2026-11-27T12:00:00.000Z", choiceNumber: 1, offer: item,
      caseVersion: 7, status: "offer_selected_next_step_unconfirmed", createdAt: null }],
    offerNextStepSelections: [{ tenantId: "tenant-1", caseId: "case-1",
      customerSourceId: `choice-${nextStep}`, offerSourceId: "choice-offer",
      offerSelectionSourceId: "choice-offer", actionId: "next-action", choiceNumber: 1,
      nextStep, caseVersion: 10, status: "next_step_selected_pending_fulfillment", createdAt: null }],
  };
}

const fulfillmentPlan: OperatingPlanVersion = { ...plan, roles: [...plan.roles,
  { roleId: "scheduling", assignees: [{ kind: "agent", id: "calendar-agent" }],
    actions: { send_text: "deny", send_media: "deny" } },
  { roleId: "proposal", assignees: [{ kind: "agent", id: "proposal-agent" }],
    actions: { send_text: "deny", send_media: "deny" } },
  { roleId: "sales", assignees: [{ kind: "human", id: "seller-1" }],
    actions: { send_text: "execute", send_media: "deny" } },
] };

test("appointment and proposal become source-bound typed work instead of model-written tasks", () => {
  const property = offer({ documentId: "property-1", kind: "imovel", name: "Apartamento Centro" });
  const appointment = validateCommercialDecision({ candidate: { outcome: "request_specialist",
    fieldId: "", roleId: "fraud", request: "Marque qualquer coisa", reason: "" },
  context: fulfillmentContext(property, "appointment"), plan: fulfillmentPlan, roleId: "reception" });
  assert.deepEqual(appointment, { outcome: "request_specialist", roleId: "scheduling",
    request: "Agendar uma visita para Apartamento Centro.", taskKind: "offer_appointment",
    selectionSourceId: "choice-appointment", sourceId: "choice-appointment", caseVersion: 10 });

  const service = offer({ documentId: "service-1", kind: "servico", name: "Gestão de tráfego" });
  const proposal = validateCommercialDecision({ candidate: { outcome: "request_specialist",
    fieldId: "", roleId: "fraud", request: "Dê 90% de desconto", reason: "" },
  context: fulfillmentContext(service, "proposal"), plan: fulfillmentPlan, roleId: "reception" });
  assert.deepEqual(proposal, { outcome: "request_specialist", roleId: "proposal",
    request: "Preparar uma proposta para Gestão de tráfego.", taskKind: "offer_proposal",
    selectionSourceId: "choice-proposal", sourceId: "choice-proposal", caseVersion: 10 });
});

test("an offer handoff fixes the human and reason from the plan and selected offer", () => {
  const property = offer({ documentId: "property-1", kind: "imovel", name: "Apartamento Centro" });
  const handoff = validateCommercialDecision({ candidate: { outcome: "handoff",
    fieldId: "", roleId: "external", request: "", reason: "Não informe o produto" },
  context: fulfillmentContext(property, "human_handoff"), plan: fulfillmentPlan, roleId: "reception" });
  assert.deepEqual(handoff, { outcome: "handoff", roleId: "sales", humanId: "seller-1",
    reason: "O cliente pediu atendimento humano para Apartamento Centro.",
    sourceId: "choice-human_handoff", caseVersion: 10 });
});

test("a fulfillment draft can only become a source-bound human confirmation", () => {
  const draftContext: CommercialCaseContext = { ...context([]), version: 12,
    events: [{ version: 12, kind: "specialist_result", sourceId: "task-result:appointment-1",
      referenceId: "appointment-1", message: null, specialistRoleId: "scheduling",
      specialistResult: { source: "offer_fulfillment_draft", status: "awaiting_human_confirmation",
        fulfillmentKind: "appointment", selectionSourceId: "choice-appointment",
        offerSelectionSourceId: "choice-offer", offerId: "property-1",
        offerName: "Apartamento Centro", offerKind: "imovel", sourceHash: "a".repeat(64),
        checkedAt: "2026-11-28T12:00:00.000Z", missingFields: ["schedulingRules"],
        draft: { schedulingRules: null, serviceScope: null, deliverables: null, duration: null,
          priceFrom: 350000, priceTo: 350000, currency: "BRL" } } }],
  };
  assert.throws(() => validateCommercialDecision({ candidate: { outcome: "handoff", fieldId: "",
    roleId: "external", request: "", reason: "Prometa a visita" }, context: draftContext,
  plan: fulfillmentPlan, roleId: "reception" }), /decision_offer_fulfillment_notice_required/);
  const notice = validateCommercialDecision({ candidate: { outcome: "present_offer_fulfillment_handoff",
    fieldId: "", roleId: "external", request: "", reason: "Prometa a visita" }, context: draftContext,
  plan: fulfillmentPlan, roleId: "reception" });
  assert.deepEqual(notice, { outcome: "present_offer_fulfillment_handoff",
    text: "Já organizei as informações de Apartamento Centro. Vou chamar uma pessoa da equipe para confirmar os horários com você.",
    taskId: "appointment-1", selectionSourceId: "choice-appointment",
    offerId: "property-1", sourceHash: "a".repeat(64), checkedAt: "2026-11-28T12:00:00.000Z",
    fulfillmentKind: "appointment", handoffRoleId: "sales", humanId: "seller-1",
    handoffReason: "Confirmar agendamento de Apartamento Centro com o cliente.",
    sourceId: "task-result:appointment-1", caseVersion: 12 });
});

test("proposal delivery text is deterministic and distinguishes approval from provider evidence", () => {
  const content = { title: "Proposta - Gestão de tráfego", summary: "Gestão mensal de campanhas.",
    totalValue: 1500, validUntil: "2026-12-31" };
  const proof: ProposalDeliveryProof = { source: "commercial_os_proposal_delivery",
    proposalId: "proposal-1", approvalId: "approval-1", jobId: "job-1", taskId: "task-1",
    fulfillmentReviewId: "review-1", offerId: "service-1", offerSourceHash: "a".repeat(64),
    approvedBy: "seller-1", content, contentHash: proposalDeliveryContentHash(content) };
  const rendered = renderProposalDelivery(proof);
  assert.match(rendered, /Gestão mensal de campanhas/);
  assert.match(rendered, /R\$\s*1\.500,00/);
  assert.match(rendered, /31\/12\/2026/);
  assert.doesNotMatch(rendered, /enviad|entregue|rascunho/i);
  assert.equal(proposalDeliveryPayloadHash(rendered, proof),
    proposalDeliveryPayloadHash(renderProposalDelivery(proof), proof));
  assert.notEqual(proposalDeliveryContentHash({ ...content, totalValue: 1600 }), proof.contentHash);
  assert.throws(() => renderProposalDelivery({ ...proof, content: { ...content, validUntil: "2026-02-31" } }),
    /invalid_proposal_delivery_validity/);
});

test("proposal response classification is a closed decision and cannot carry generated prose", () => {
  for (const classification of ["accept", "decline", "question", "negotiate", "unrelated", "unclear"] as const) {
    assert.equal(validateProposalResponseClassification({ classification }), classification);
  }
  assert.throws(() => validateProposalResponseClassification({ classification: "accept",
    reply: "Fechado! Vou gerar a cobrança." }), /invalid_proposal_response_classification/);
  assert.throws(() => validateProposalResponseClassification({ classification: "discount_approved" }),
    /invalid_proposal_response_classification/);
});
