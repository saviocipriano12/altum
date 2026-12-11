import { createHash } from "node:crypto";
import { requestsNewAppointment } from "@/lib/appointment-request";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { catalogMediaPayloadHash, getCommercialAction, proposeCommercialAction, renderCommercialHandoffCustomerText } from "./action-store";
import { getCommercialCaseContext } from "./case-context";
import { recoverCaseHistory } from "./case-history";
import { canProcessAfterAgentReturn } from "./case-event-execution";
import { getCommercialCase, getCommercialHandoffPacket, type CaseOwner } from "./case-store";
import { selectCatalogStockDecision, validateCommercialDecision, type CommercialDecisionCandidate } from "./decision-contract";
import { getCommercialDecision, markCommercialDecision, saveCommercialDecision,
  type StoredCommercialDecision } from "./decision-store";
import { selectCommercialDecision } from "./decision-model";
import { getActiveOperatingPlan } from "./operating-plan";
import { createCommercialSpecialistTask } from "./specialist-tasks";
import { catalogOptionReplyMatches, catalogSizeInquiry, confirmsSingleCatalogVariant, currentCatalogVariantSelection,
  recordCatalogProductSelection, recordCatalogVariantSelection } from "./catalog-selection";
import { proposeVerifiedCatalogMediaAction } from "./catalog-media-action";
import { getRelationshipHistory } from "./relationship-history";
import { recordOfferNextStepSelection, recordOfferSelection } from "./offer-selection";
import { findOfferMediaProof } from "./offer-media-proof";
import { catalogFollowupDecision } from "./catalog-additional-media";
import { requiresCatalogTextProof } from "./catalog-text-source";
import { findOrderStatus, parseOrderStatusRequest, renderOrderStatus, shopifyOrderStatusEnabled } from "./order-status";
import { appointmentStatusEnabled, findAppointmentChangeTarget, findAppointmentStatus, parseAppointmentChangeRequest,
  parseAppointmentStatusRequest, parseContextualAppointmentChange, parseContextualAppointmentDetail, renderAppointmentStatus } from "./appointment-status";

type ModelSelector = (input: Parameters<typeof selectCommercialDecision>[0]) =>
  Promise<{ candidate: CommercialDecisionCandidate; model: string }>;

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function resultId(record: StoredCommercialDecision): string {
  return `decision-${digest(record.sourceId)}`;
}

const staleOfferNextStepErrors = ["offer_next_step_unavailable", "stale_offer_next_step", "offer_next_step_evidence_invalid",
  "offer_next_step_intervening_message", "offer_next_step_conflict", "offer_next_step_mismatch"];

/** One model selection for each customer event, persisted before any effect. */
export async function selectNextCommercialWork(input: {
  tenantId: string; caseId: string; roleId: string;
}, selectModel: ModelSelector = selectCommercialDecision) {
  const [initialContext, activePlan] = await Promise.all([
    getCommercialCaseContext({ tenantId: input.tenantId, caseId: input.caseId }),
    getActiveOperatingPlan({ tenantId: input.tenantId }),
  ]);
  let context = initialContext;
  if (!activePlan) throw new Error("commercial_plan_not_active");
  const latest = [...context.events].reverse().find((event) => canProcessAfterAgentReturn(context, event) &&
    (event.message !== null || event.kind === "specialist_result"));
  if (!latest || (latest.kind !== "customer_message" && latest.kind !== "specialist_result")) {
    throw new Error("decision_no_unanswered_work");
  }
  const existing = await getCommercialDecision({ tenantId: input.tenantId, caseId: input.caseId, sourceId: latest.sourceId });
  if (existing) {
    if (existing.roleId !== input.roleId) throw new Error("decision_role_conflict");
    return existing;
  }
  const customerText = latest.message?.text || "";
  const canReply = latest.kind === "customer_message" && !latest.requiresHumanReview &&
    activePlan.plan.roles.some((role) => role.roleId === input.roleId && role.actions.send_text !== "deny" &&
      role.assignees.some((person) => person.kind === "agent" && context.owner?.kind === "agent" && person.id === context.owner.id));
  const appointmentAvailable = canReply && appointmentStatusEnabled(activePlan.plan);
  const explicitChange = appointmentAvailable ? parseAppointmentChangeRequest(customerText) : null;
  const previousMessage = context.events.findLast(event => event.version < latest.version && event.message && canProcessAfterAgentReturn(context, event));
  const newMeetingRequest = appointmentAvailable && !explicitChange &&
    requestsNewAppointment(customerText, previousMessage?.kind === "assistant_message" ? previousMessage.message?.text : null);
  const orderRequest = canReply && !explicitChange && !newMeetingRequest && shopifyOrderStatusEnabled(activePlan.plan) && parseOrderStatusRequest(customerText);
  const explicitInquiry = appointmentAvailable && !explicitChange && !newMeetingRequest && !orderRequest ? parseAppointmentStatusRequest(customerText) : null;
  const contextualChange = appointmentAvailable && !explicitChange && !newMeetingRequest && !orderRequest && !explicitInquiry
    ? parseContextualAppointmentChange(customerText) : null;
  const contextualInquiry = appointmentAvailable && !explicitChange && !newMeetingRequest && !orderRequest && !explicitInquiry && !contextualChange
    ? parseContextualAppointmentDetail(customerText) : null;
  const shouldLookUp = !!(orderRequest || explicitInquiry || contextualInquiry || contextualChange);
  const statusChatId = shouldLookUp ? (await getCommercialCase(input))?.primaryChatId : null;
  const scope = statusChatId ? { ...input, chatId: statusChatId, caseVersion: context.version, triggerSourceId: latest.sourceId } : null;
  const contextualTarget = scope && contextualChange ? await findAppointmentChangeTarget({ ...scope, kind: contextualChange.kind }) : null;
  const appointmentRequest = explicitChange ?? (contextualTarget ? contextualChange : null);
  const order = scope && orderRequest ? await findOrderStatus(scope) : null;
  const agenda = scope && (explicitInquiry || contextualInquiry) ? await findAppointmentStatus(scope) : null;
  const appointment = agenda?.proof;
  const schedulingRequest = !!(explicitInquiry || agenda || appointmentRequest || newMeetingRequest);
  const saveStatusDecision = async (owner: CaseOwner) => {
    const roles = schedulingRequest ? ["scheduling", "relationship", "sales"] : ["relationship", "sales"];
    const humanRole = roles.map((roleId) => activePlan.plan.roles.find((role) =>
      role.roleId === roleId && role.assignees.some((person) => person.kind === "human"))).find(Boolean)
      ?? activePlan.plan.roles.find((role) => role.assignees.some((person) => person.kind === "human"));
    const reason = appointmentRequest
      ? appointmentRequest.kind === "cancel" ? "O cliente pediu o cancelamento de um compromisso." : "O cliente pediu a remarcação de um compromisso."
      : newMeetingRequest ? "O cliente pediu uma reunião. Confira a mensagem de origem e valide a disponibilidade antes de confirmar."
      : (agenda?.request.detail ?? explicitInquiry?.detail) ? "O cliente pediu o endereço ou link de um compromisso. A equipe precisa conferir o dado na Agenda antes de responder."
      : schedulingRequest ? "O cliente perguntou pelo compromisso e a Altum precisa de ajuda para confirmar qual agendamento está vinculado a esta conversa."
      : "O cliente pediu o status do pedido e a Altum não conseguiu confirmar um pedido vinculado à conversa.";
    const decision = order
      ? { outcome: "present_order_status" as const, text: renderOrderStatus(order), orderStatusProof: order,
        sourceId: latest.sourceId, caseVersion: context.version }
      : appointment ? { outcome: "present_appointment_status" as const, text: renderAppointmentStatus(appointment), appointmentStatusProof: appointment,
        sourceId: latest.sourceId, caseVersion: context.version }
      : validateCommercialDecision({ context, plan: activePlan.plan, roleId: input.roleId,
        candidate: { outcome: humanRole ? "handoff" : "wait", fieldId: "", roleId: humanRole?.roleId || "",
          request: "", reason } });
    const saved = await saveCommercialDecision({ ...input, owner,
      decision: appointmentRequest && decision.outcome === "handoff" ? { ...decision, appointmentRequest: appointmentRequest.kind } : decision,
      planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision,
      model: schedulingRequest ? "verified_agenda_appointment" : "verified_shopify_order" });
    return saved.record;
  };
  if (!newMeetingRequest && (orderRequest || schedulingRequest) && context.owner?.kind === "agent") {
    return saveStatusDecision(context.owner);
  }
  const askedStock = latest.kind === "customer_message" && catalogSizeInquiry(customerText);
  const agreesToVariant = confirmsSingleCatalogVariant(customerText);
  const product = context.catalogSelections.at(-1);
  const selectedVariant = currentCatalogVariantSelection(context);
  const alternativeAnchor = selectedVariant || product;
  const alternatives = alternativeAnchor && context.events.findLast((event) =>
    event.version < latest.version && event.specialistResult?.source === "shopify_variant_alternatives" &&
    event.specialistResult.selectionSourceId === alternativeAnchor.customerSourceId)?.specialistResult;
  const namesOption = latest.kind === "customer_message" && (
    catalogOptionReplyMatches(product?.variants || [], customerText).length > 0 ||
    alternatives?.source === "shopify_variant_alternatives" &&
      catalogOptionReplyMatches(alternatives.alternatives, customerText).length > 0);
  const catalogReply = askedStock || agreesToVariant || namesOption ||
    /^\s*(?:op(?:ç|c)(?:ã|a)o\s+)?[1-6]\s*[.!]?\s*$/iu.test(customerText);
  if (latest.kind === "customer_message" && !latest.requiresHumanReview && customerText.trim()) {
    const earlierMessages = context.events.filter((event) => event.version < latest.version && event.message !== null);
    const previousMessage = earlierMessages.at(-1);
    if (previousMessage?.kind === "assistant_message" && canProcessAfterAgentReturn(context, previousMessage) &&
        !context.events.some((event) => event.kind === "owner_transferred" &&
          event.version > previousMessage.version && event.version < latest.version)) {
      const menuSource = context.events.find((event) => event.version < previousMessage.version &&
        previousMessage.referenceId === digest(input.tenantId, input.caseId, `decision-${digest(event.sourceId)}`, "outbound") &&
        (event.kind === "customer_message" || event.kind === "specialist_result" &&
          ["catalog", "offers"].includes(event.specialistRoleId || "")));
      if (menuSource) {
        const offer = await getCommercialDecision({ tenantId: input.tenantId, caseId: input.caseId,
          sourceId: menuSource.sourceId });
        if (offer?.status === "applied" &&
            previousMessage.referenceId === digest(input.tenantId, input.caseId, offer.resultId || "", "outbound")) {
          const { decision } = offer;
          const selectionInput = { tenantId: input.tenantId, caseId: input.caseId,
            offerSourceId: menuSource.sourceId, customerSourceId: latest.sourceId };
          try {
            let selected = true;
            if (decision.outcome === "present_offer_next_steps") {
              await recordOfferNextStepSelection(newMeetingRequest ? { ...selectionInput, expectedNextStep: "appointment" } : selectionInput);
            } else if (newMeetingRequest) {
              selected = false;
            } else if (decision.outcome === "present_offer_candidates") {
              await recordOfferSelection(selectionInput);
            } else if (catalogReply && !agreesToVariant && (decision.outcome === "present_catalog_alternatives" ||
                decision.outcome === "present_catalog_variants" && (askedStock || namesOption || decision.variantIds.length <= 6))) {
              await recordCatalogVariantSelection(selectionInput);
            } else if (catalogReply && !askedStock && !namesOption && decision.outcome === "present_catalog_candidates" &&
                (!agreesToVariant || decision.productIds.length === 1 && decision.variantOffers?.length === 1)) {
              await recordCatalogProductSelection(selectionInput);
            } else selected = false;
            if (selected) context = await getCommercialCaseContext({ tenantId: input.tenantId, caseId: input.caseId });
          } catch (error) {
            if (!(error instanceof Error) || !["offer_choice_needs_clarification", "offer_next_step_needs_clarification",
              ...((askedStock || namesOption) ? ["catalog_variant_choice_needs_clarification"] : []),
              ...(newMeetingRequest ? staleOfferNextStepErrors : [])].includes(error.message)) throw error;
          }
        }
      }
    }
  }
  const owner = context.owner;
  if (owner?.kind === "agent" && latest.kind === "customer_message" && !latest.requiresHumanReview) {
    const selection = context.offerSelections?.at(-1);
    const step = context.offerNextStepSelections?.at(-1);
    const plan = activePlan.plan;
    const role = plan.roles.find((item) => item.roleId === input.roleId && item.assignees.some((assignee) =>
      assignee.kind === "agent" && assignee.id === owner.id));
    const stepOffer = step?.customerSourceId === latest.sourceId && (!newMeetingRequest || step.nextStep === "appointment")
      ? context.offerSelections?.find((item) => item.customerSourceId === step.offerSelectionSourceId) : undefined;
    let candidate: CommercialDecisionCandidate["outcome"] | undefined;
    if (role && role.actions.send_text !== "deny") {
      if (!newMeetingRequest && selection?.customerSourceId === latest.sourceId &&
          plan.offerSources?.some((source) => source.documentId === selection.offer.documentId && source.allowedNextSteps?.length)) {
        candidate = "present_offer_next_steps";
      } else if (step && stepOffer && plan.offerSources?.some((source) =>
        source.documentId === stepOffer.offer.documentId && source.allowedNextSteps?.includes(step.nextStep))) {
        if (step.nextStep === "checkout") candidate = "present_offer_checkout";
        if (step.nextStep === "human_handoff" && plan.roles.some((item) => item.assignees.some((assignee) => assignee.kind === "human"))) {
          candidate = "handoff";
        }
        const specialistRole = step.nextStep === "appointment" ? "scheduling" : step.nextStep === "proposal" ? "proposal" : null;
        if (specialistRole && plan.roles.some((item) => item.roleId === specialistRole && item.assignees.length)) {
          candidate = "request_specialist";
        }
      }
    }
    if (candidate) {
      const decision = validateCommercialDecision({ context, plan, roleId: input.roleId, candidate: { outcome: candidate } });
      const { record } = await saveCommercialDecision({ ...input, owner, decision,
        planVersionId: plan.versionId, planRevision: activePlan.revision, model: "verified_offer_choice" });
      return record;
    }
  }
  if (newMeetingRequest && context.owner?.kind === "agent") {
    return saveStatusDecision(context.owner);
  }
  if (owner?.kind === "agent") {
    const stockDecision = selectCatalogStockDecision({ context, latest, plan: activePlan.plan, roleId: input.roleId });
    if (stockDecision) {
      const saved = await saveCommercialDecision({ ...input, owner, decision: stockDecision,
        planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision, model: "shopify_live_stock" });
      return saved.record;
    }
  }
  const catalogFollowup = await catalogFollowupDecision(context, latest, activePlan.plan, input.roleId);
  if (owner?.kind === "agent" && catalogFollowup) {
    const saved = await saveCommercialDecision({ ...input, owner, decision: catalogFollowup,
      planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision, model: "shopify_catalog_followup" });
    return saved.record;
  }
  const mediaRole = activePlan.plan.roles.find((role) => role.roleId === input.roleId &&
    role.actions.send_media !== "deny" && role.assignees.some((person) => person.kind === "agent" &&
      owner?.kind === "agent" && person.id === owner.id));
  if (owner?.kind === "agent" && mediaRole) {
    const photo = await findOfferMediaProof(context, latest);
    if (photo && activePlan.plan.offerSources?.some((source) => source.documentId === photo.offerId)) {
      const saved = await saveCommercialDecision({ ...input, owner,
        decision: { outcome: "present_offer_media", photo, sourceId: latest.sourceId, caseVersion: context.version },
        planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision, model: "verified_offer_photo" });
      return saved.record;
    }
  }
  const currentCase = await getCommercialCase(input);
  const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
  const relationshipHistory = chatId ? await getRelationshipHistory({ tenantId: input.tenantId, caseId: input.caseId, chatId })
    : { canonicalContactId: null, relatedCases: [], incomplete: false };
  const recoveredHistory = await recoverCaseHistory(context, chatId, latest, relationshipHistory);
  if (recoveredHistory) context = { ...context, recoveredHistory };
  if (canReply && owner?.kind === "agent" && recoveredHistory?.agreementDetail) {
    const detail = recoveredHistory.agreementDetail;
    const entry = recoveredHistory.entries[0];
    const decision = entry
      ? validateCommercialDecision({ context, plan: activePlan.plan, roleId: input.roleId,
        candidate: { outcome: "present_case_history", fieldId: entry.sourceId } })
      : { outcome: "clarify" as const, promptId: "prior_agreement",
        text: detail === "price" ? "Qual produto ou serviço você quer que eu confira o valor combinado?"
          : detail === "location" ? "De qual combinado você quer que eu confira o local?"
            : "De qual combinado você quer que eu confira a data ou o horário?",
        sourceId: latest.sourceId, caseVersion: context.version };
    const saved = await saveCommercialDecision({ ...input, owner, decision,
      planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision, model: "verified_agreement_history" });
    return saved.record;
  }
  const selected = await selectModel({ context, relationshipHistory, plan: activePlan.plan, roleId: input.roleId });
  const decision = validateCommercialDecision({ candidate: selected.candidate, context,
    plan: activePlan.plan, roleId: input.roleId });
  const saved = await saveCommercialDecision({ ...input, owner: context.owner!, decision,
    planVersionId: activePlan.plan.versionId, planRevision: activePlan.revision, model: selected.model });
  return saved.record;
}

/** Applies a stored choice with fresh authority checks. Sending is a separate, gated operation. */
export async function applyCommercialDecision(input: { tenantId: string; caseId: string; sourceId: string;
  expectedActivationCertificateId?: string }) {
  const record = await getCommercialDecision(input);
  if (!record) throw new Error("commercial_decision_not_found");
  if (record.status === "applied") return { status: "duplicate" as const, resultId: record.resultId || "" };
  if (record.status === "stale") throw new Error("stale_commercial_decision");
  const effectId = resultId(record);
  const decision = record.decision;
  if (decision.outcome === "wait") {
    await markCommercialDecision({ ...input, status: "applied", resultId: effectId, markBlocked: true });
    return { status: "applied" as const, resultId: effectId };
  }
  const caseRef = adminDb.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  if (decision.outcome === "social_reply" || decision.outcome === "clarify" ||
      decision.outcome === "confirm_facts" || decision.outcome === "ask_field" ||
      decision.outcome === "present_offer_candidates" || decision.outcome === "present_offer_next_steps" ||
      decision.outcome === "present_offer_checkout" || decision.outcome === "present_offer_fulfillment_handoff" ||
      decision.outcome === "present_catalog_candidates" ||
      decision.outcome === "present_catalog_variants" || decision.outcome === "present_catalog_media" ||
      decision.outcome === "present_offer_media" || decision.outcome === "present_catalog_media_exhausted" ||
      decision.outcome === "present_purchase_link" || decision.outcome === "present_purchase_unavailable" ||
      decision.outcome === "present_catalog_stock_status" ||
      decision.outcome === "present_catalog_alternatives" ||
      decision.outcome === "present_no_catalog_alternatives" ||
      decision.outcome === "present_catalog_alternatives_incomplete" ||
      decision.outcome === "present_knowledge" || decision.outcome === "present_case_history" ||
      decision.outcome === "present_order_status" || decision.outcome === "present_appointment_status") {
    const prior = await getCommercialAction({ tenantId: input.tenantId, caseId: input.caseId, actionId: effectId });
    if (prior) {
      const media = decision.outcome === "present_catalog_media" || decision.outcome === "present_offer_media";
      if (prior.kind !== (media ? "send_media" : "send_text") ||
          JSON.stringify(prior.catalogTextProof || null) !== JSON.stringify(decision.catalogTextProof || null) ||
          (decision.outcome === "present_catalog_media" ?
            prior.catalogMediaProof?.source !== "shopify_variant_media" || prior.catalogMediaProof.taskId !== decision.taskId ||
            prior.catalogMediaProof?.mediaId !== decision.mediaId ||
            prior.catalogMediaProof?.productId !== decision.productId ||
            prior.catalogMediaProof?.variantId !== decision.variantId ||
            JSON.stringify(prior.catalogMediaProof.series?.remainingMediaIds) !== JSON.stringify(decision.remainingMediaIds) ||
            prior.catalogMediaProof.series?.afterActionId !== undefined : decision.outcome === "present_offer_media" ?
              prior.catalogMediaProof?.source !== "tenant_offer_media" ||
              catalogMediaPayloadHash(prior.catalogMediaProof) !== catalogMediaPayloadHash(decision.photo) :
              prior.text !== decision.text) ||
          (decision.outcome === "present_knowledge" && (prior.knowledgeProof?.taskId !== decision.taskId ||
            prior.knowledgeProof?.documentId !== decision.documentId ||
            prior.knowledgeProof?.excerpt !== decision.excerpt ||
            prior.knowledgeProof?.contentHash !== decision.contentHash)) ||
          (decision.outcome === "present_order_status" && JSON.stringify(prior.orderStatusProof) !== JSON.stringify(decision.orderStatusProof)) ||
          (decision.outcome === "present_appointment_status" && JSON.stringify(prior.appointmentStatusProof) !== JSON.stringify(decision.appointmentStatusProof)) ||
          (decision.outcome === "present_case_history" && JSON.stringify(prior.caseHistoryProof) !== JSON.stringify(decision.historyProof)) ||
          (decision.outcome === "present_offer_candidates" &&
            (prior.offerProof?.taskId !== decision.taskId ||
            prior.offerProof?.checkedAt !== decision.checkedAt ||
            JSON.stringify(prior.offerProof?.offerIds || []) !== JSON.stringify(decision.offerIds) ||
            JSON.stringify(prior.offerProof?.sourceHashes || []) !== JSON.stringify(decision.sourceHashes))) ||
          (decision.outcome === "present_offer_checkout" &&
            (prior.offerProof?.taskId !== decision.taskId ||
            prior.offerProof?.checkedAt !== decision.checkedAt ||
            JSON.stringify(prior.offerProof?.offerIds || []) !== JSON.stringify([decision.offerId]) ||
            JSON.stringify(prior.offerProof?.sourceHashes || []) !== JSON.stringify([decision.sourceHash]) ||
            prior.text !== decision.text)) ||
          (decision.outcome === "present_offer_fulfillment_handoff" &&
            (prior.offerFulfillmentHandoffProof?.fulfillmentKind !== decision.fulfillmentKind ||
            prior.offerFulfillmentHandoffProof?.taskId !== decision.taskId ||
            prior.offerFulfillmentHandoffProof?.selectionSourceId !== decision.selectionSourceId ||
            prior.offerFulfillmentHandoffProof?.offerId !== decision.offerId ||
            prior.offerFulfillmentHandoffProof?.sourceHash !== decision.sourceHash ||
            prior.offerFulfillmentHandoffProof?.checkedAt !== decision.checkedAt ||
            prior.offerFulfillmentHandoffProof?.triggerSourceId !== decision.sourceId ||
            prior.offerFulfillmentHandoffProof?.transferId !== `handoff-${effectId}` ||
            prior.offerFulfillmentHandoffProof?.roleId !== decision.handoffRoleId ||
            prior.offerFulfillmentHandoffProof?.humanId !== decision.humanId ||
            prior.offerFulfillmentHandoffProof?.reason !== decision.handoffReason)) ||
          ((decision.outcome === "present_purchase_link" || decision.outcome === "present_purchase_unavailable") &&
            (prior.purchaseLinkProof?.taskId !== decision.taskId ||
            prior.purchaseLinkProof?.selectionSourceId !== decision.selectionSourceId ||
            prior.purchaseLinkProof?.connectionId !== decision.connectionId ||
            prior.purchaseLinkProof?.productId !== decision.productId ||
            prior.purchaseLinkProof?.variantId !== decision.variantId ||
            prior.purchaseLinkProof?.purchaseState !== decision.purchaseState ||
            prior.purchaseLinkProof?.availability !== decision.availability ||
            prior.purchaseLinkProof?.purchaseUrl !== decision.purchaseUrl ||
            prior.purchaseLinkProof?.checkedAt !== decision.checkedAt)) ||
          ((decision.outcome === "present_no_catalog_alternatives" ||
            decision.outcome === "present_catalog_alternatives_incomplete") &&
            (prior.catalogNoAlternativeHandoffProof?.alternativesState !== decision.alternativesState ||
            prior.catalogNoAlternativeHandoffProof?.taskId !== decision.taskId ||
            prior.catalogNoAlternativeHandoffProof?.selectionSourceId !== decision.selectionSourceId ||
            prior.catalogNoAlternativeHandoffProof?.connectionId !== decision.connectionId ||
            prior.catalogNoAlternativeHandoffProof?.productId !== decision.productId ||
            prior.catalogNoAlternativeHandoffProof?.excludedVariantId !== decision.excludedVariantId ||
            prior.catalogNoAlternativeHandoffProof?.checkedAt !== decision.checkedAt ||
            prior.catalogNoAlternativeHandoffProof?.triggerSourceId !== decision.sourceId ||
            prior.catalogNoAlternativeHandoffProof?.transferId !== `handoff-${effectId}` ||
            prior.catalogNoAlternativeHandoffProof?.roleId !== decision.handoffRoleId ||
            prior.catalogNoAlternativeHandoffProof?.humanId !== decision.humanId ||
            prior.catalogNoAlternativeHandoffProof?.reason !== decision.handoffReason)) ||
          prior.requestedBy.kind !== record.owner.kind ||
          prior.requestedBy.id !== record.owner.id || prior.roleId !== record.roleId ||
          prior.planVersionId !== record.planVersionId || prior.planRevision !== record.planRevision ||
          prior.caseVersion !== record.caseVersion + 1) throw new Error("decision_effect_conflict");
      await markCommercialDecision({ ...input, status: "applied", resultId: effectId });
      return { status: "applied" as const, resultId: effectId };
    }
  } else if (decision.outcome === "handoff") {
    const action = await getCommercialAction({ tenantId: input.tenantId, caseId: input.caseId, actionId: effectId });
    if (action) {
      const proof = action.genericHandoffProof;
      if (action.kind !== "send_text" || !action.text ||
          proof?.transferId !== `handoff-${effectId}` || proof.triggerSourceId !== record.sourceId ||
          proof.humanId !== decision.humanId || proof.roleId !== decision.roleId || proof.reason !== decision.reason ||
          proof.appointmentRequest !== decision.appointmentRequest ||
          action.requestedBy.kind !== record.owner.kind || action.requestedBy.id !== record.owner.id ||
          action.roleId !== record.roleId || action.planVersionId !== record.planVersionId ||
          action.planRevision !== record.planRevision || action.caseVersion !== record.caseVersion + 1) {
        throw new Error("decision_effect_conflict");
      }
      await markCommercialDecision({ ...input, status: "applied", resultId: effectId });
      return { status: "applied" as const, resultId: effectId };
    }
    // Recover decisions that already completed a transfer on an earlier release.
    const prior = (await caseRef.collection("events").doc(digest(`transfer:${effectId}`)).get()).data();
    if (prior) {
      if (prior.tenantId !== input.tenantId || prior.caseId !== input.caseId ||
          prior.to?.kind !== "human" || prior.to?.id !== decision.humanId || prior.reason !== decision.reason ||
          prior.version !== record.caseVersion + 1) {
        throw new Error("decision_effect_conflict");
      }
      const packet = await getCommercialHandoffPacket({ tenantId: input.tenantId,
        caseId: input.caseId, transferId: effectId });
      if (!packet || packet.triggerSourceId !== record.sourceId || packet.caseVersion !== record.caseVersion ||
          packet.to.kind !== "human" || packet.to.id !== decision.humanId) {
        throw new Error("decision_effect_conflict");
      }
      await markCommercialDecision({ ...input, status: "applied", resultId: effectId });
      return { status: "applied" as const, resultId: effectId };
    }
  } else {
    const prior = (await caseRef.collection("tasks").doc(digest(effectId)).get()).data();
    if (prior) {
      if (prior.tenantId !== input.tenantId || prior.caseId !== input.caseId ||
          prior.roleId !== decision.roleId || prior.request !== decision.request ||
          String(prior.selectionSourceId || "") !==
          String((decision.outcome === "request_purchase_link" || decision.outcome === "request_catalog_alternatives")
            ? decision.selectionSourceId : decision.outcome === "request_specialist"
              ? decision.selectionSourceId || "" : "") ||
          (prior.taskKind || "generic") !==
            (decision.outcome === "request_purchase_link" ? "catalog_purchase_link" :
              decision.outcome === "request_catalog_alternatives" ? "catalog_variant_alternatives" :
                decision.outcome === "request_specialist" ?
                  decision.taskKind || (decision.roleId === "offers" ? "offer_search" : "generic") : "generic") ||
          prior.caseVersion !== record.caseVersion + 1 || prior.planVersionId !== record.planVersionId ||
          prior.planRevision !== record.planRevision) throw new Error("decision_effect_conflict");
      await markCommercialDecision({ ...input, status: "applied", resultId: effectId });
      return { status: "applied" as const, resultId: effectId };
    }
  }
  const currentPlan = await getActiveOperatingPlan({ tenantId: input.tenantId });
  if (currentPlan?.plan.versionId !== record.planVersionId || currentPlan.revision !== record.planRevision) {
    await markCommercialDecision({ ...input, status: "stale" });
    throw new Error("stale_decision_plan");
  }
  try {
    if (decision.outcome === "social_reply" || decision.outcome === "clarify" ||
        decision.outcome === "confirm_facts" || decision.outcome === "ask_field" ||
        decision.outcome === "present_offer_candidates" || decision.outcome === "present_offer_next_steps" ||
        decision.outcome === "present_offer_checkout" || decision.outcome === "present_offer_fulfillment_handoff" ||
        decision.outcome === "present_catalog_candidates" || decision.outcome === "present_catalog_media_exhausted" ||
        decision.outcome === "present_catalog_variants" || decision.outcome === "present_purchase_link" ||
        decision.outcome === "present_purchase_unavailable" ||
        decision.outcome === "present_catalog_stock_status" ||
        decision.outcome === "present_catalog_alternatives" ||
        decision.outcome === "present_no_catalog_alternatives" ||
        decision.outcome === "present_catalog_alternatives_incomplete" ||
        decision.outcome === "present_knowledge" || decision.outcome === "present_case_history" ||
        decision.outcome === "present_order_status" || decision.outcome === "present_appointment_status") {
      const currentCase = await getCommercialCase(input);
      const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
      const chat = chatId ? (await adminDb.collection("chats").doc(chatId).get()).data() : null;
      const phone = String(chat?.contactPhone || "").replace(/\D/g, "");
      if (requiresCatalogTextProof(decision.outcome) && !decision.catalogTextProof) {
        throw new Error("catalog_text_proof_required");
      }
      await proposeCommercialAction({ tenantId: input.tenantId, caseId: input.caseId,
        actionId: effectId, expectedVersion: record.caseVersion, kind: "send_text", targetId: phone,
        expectedActivationCertificateId: input.expectedActivationCertificateId,
        text: decision.text, requestedBy: record.owner, roleId: record.roleId,
        ...(decision.catalogTextProof ? { catalogTextProof: decision.catalogTextProof } : {}),
        ...(decision.outcome === "present_knowledge" ? { knowledgeProof: {
          taskId: decision.taskId, documentId: decision.documentId,
          excerpt: decision.excerpt, contentHash: decision.contentHash } } : {}),
        ...(decision.outcome === "present_order_status" ? { orderStatusProof: decision.orderStatusProof } : {}),
        ...(decision.outcome === "present_appointment_status" ? { appointmentStatusProof: decision.appointmentStatusProof } : {}),
        ...(decision.outcome === "present_case_history" ? { caseHistoryProof: decision.historyProof } : {}),
        ...(decision.outcome === "present_offer_candidates" ? { offerProof: {
          source: "tenant_offer_directory" as const, taskId: decision.taskId,
          checkedAt: decision.checkedAt, offerIds: decision.offerIds,
          sourceHashes: decision.sourceHashes,
        } } : {}),
        ...(decision.outcome === "present_offer_checkout" ? { offerProof: {
          source: "tenant_offer_directory" as const, taskId: decision.taskId,
          checkedAt: decision.checkedAt, offerIds: [decision.offerId],
          sourceHashes: [decision.sourceHash],
        } } : {}),
        ...(decision.outcome === "present_offer_fulfillment_handoff" ? {
          offerFulfillmentHandoffProof: {
            source: "offer_fulfillment_draft" as const,
            fulfillmentKind: decision.fulfillmentKind, taskId: decision.taskId,
            selectionSourceId: decision.selectionSourceId, offerId: decision.offerId,
            sourceHash: decision.sourceHash, checkedAt: decision.checkedAt,
            triggerSourceId: decision.sourceId, transferId: `handoff-${effectId}`,
            roleId: decision.handoffRoleId, humanId: decision.humanId,
            reason: decision.handoffReason,
          },
        } : {}),
        ...((decision.outcome === "present_purchase_link" || decision.outcome === "present_purchase_unavailable") ? { purchaseLinkProof: {
          source: "shopify_purchase_link" as const, taskId: decision.taskId,
          selectionSourceId: decision.selectionSourceId, connectionId: decision.connectionId,
          productId: decision.productId, variantId: decision.variantId,
          purchaseState: decision.purchaseState, availability: decision.availability,
          purchaseUrl: decision.purchaseUrl, checkedAt: decision.checkedAt } } : {}),
        ...((decision.outcome === "present_no_catalog_alternatives" ||
          decision.outcome === "present_catalog_alternatives_incomplete") ? {
          catalogNoAlternativeHandoffProof: {
            source: "shopify_variant_alternatives" as const,
            alternativesState: decision.alternativesState, taskId: decision.taskId,
            selectionSourceId: decision.selectionSourceId, connectionId: decision.connectionId,
            productId: decision.productId, excludedVariantId: decision.excludedVariantId,
            checkedAt: decision.checkedAt, triggerSourceId: decision.sourceId,
            transferId: `handoff-${effectId}`, roleId: decision.handoffRoleId,
            humanId: decision.humanId, reason: decision.handoffReason,
          },
        } : {}) });
    } else if (decision.outcome === "present_catalog_media" || decision.outcome === "present_offer_media") {
      const currentCase = await getCommercialCase(input);
      const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
      const chat = chatId ? (await adminDb.collection("chats").doc(chatId).get()).data() : null;
      const phone = String(chat?.contactPhone || "").replace(/\D/g, "");
      const target = { tenantId: input.tenantId, caseId: input.caseId, actionId: effectId,
        expectedActivationCertificateId: input.expectedActivationCertificateId,
        expectedVersion: record.caseVersion, targetId: phone, requestedBy: record.owner,
        roleId: record.roleId };
      if (decision.outcome === "present_offer_media") {
        await proposeCommercialAction({ ...target, kind: "send_media", catalogMediaProof: decision.photo,
          payloadHash: catalogMediaPayloadHash(decision.photo) });
      } else {
        await proposeVerifiedCatalogMediaAction({ ...target, taskId: decision.taskId, mediaId: decision.mediaId,
          productId: decision.productId, variantId: decision.variantId,
          ...(decision.remainingMediaIds?.length ? { series: { remainingMediaIds: decision.remainingMediaIds } } : {}) });
      }
    } else if (decision.outcome === "handoff") {
      const currentCase = await getCommercialCase(input);
      const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
      const [chatSnapshot, settings] = await Promise.all([
        chatId ? adminDb.collection("chats").doc(chatId).get() : null,
        adminDb.collection("tenant_settings").doc(input.tenantId).get(),
      ]);
      const chat = chatSnapshot?.data();
      await proposeCommercialAction({ tenantId: input.tenantId, caseId: input.caseId, actionId: effectId,
        expectedVersion: record.caseVersion, expectedActivationCertificateId: input.expectedActivationCertificateId,
        kind: "send_text", targetId: String(chat?.contactPhone || "").replace(/\D/g, ""),
        text: renderCommercialHandoffCustomerText(chat?.contactName, settings.get("website"), decision.appointmentRequest),
        requestedBy: record.owner, roleId: record.roleId,
        genericHandoffProof: { triggerSourceId: record.sourceId, transferId: `handoff-${effectId}`,
          roleId: decision.roleId, humanId: decision.humanId, reason: decision.reason,
          ...(decision.appointmentRequest ? { appointmentRequest: decision.appointmentRequest } : {}) } });
    } else {
      await createCommercialSpecialistTask({ tenantId: input.tenantId, caseId: input.caseId,
        taskId: effectId, sourceId: record.sourceId, roleId: decision.roleId, request: decision.request,
        requestedBy: record.owner, expectedVersion: record.caseVersion,
        planVersionId: record.planVersionId, planRevision: record.planRevision,
        ...(decision.outcome === "request_purchase_link" ? {
          taskKind: "catalog_purchase_link" as const,
          selectionSourceId: decision.selectionSourceId,
        } : decision.outcome === "request_catalog_alternatives" ? {
          taskKind: "catalog_variant_alternatives" as const,
          selectionSourceId: decision.selectionSourceId,
          requestedSize: decision.requestedSize,
        } : decision.outcome === "request_specialist" && decision.roleId === "offers" ? {
          taskKind: "offer_search" as const,
        } : decision.outcome === "request_specialist" && decision.taskKind ? {
          taskKind: decision.taskKind,
          selectionSourceId: decision.selectionSourceId,
        } : {}) });
    }
    await markCommercialDecision({ ...input, status: "applied", resultId: effectId });
    return { status: "applied" as const, resultId: effectId };
  } catch (error) {
    if (error instanceof Error && /^(stale_case_version|stale_specialist_task|stale_action_authority|stale_case_history_reply|stale_order_status_reply|stale_appointment_status_reply|stale_media_asset_proof)$/.test(error.message)) {
      await markCommercialDecision({ ...input, status: "stale" });
    }
    throw error;
  }
}

export async function coordinateCommercialCase(input: { tenantId: string; caseId: string; roleId: string;
  expectedActivationCertificateId?: string },
  selectModel: ModelSelector = selectCommercialDecision) {
  const record = await selectNextCommercialWork(input, selectModel);
  return { decision: record.decision, application: await applyCommercialDecision({ tenantId: input.tenantId,
    caseId: input.caseId, sourceId: record.sourceId,
    expectedActivationCertificateId: input.expectedActivationCertificateId }) };
}
