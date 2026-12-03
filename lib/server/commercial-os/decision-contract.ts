import type { CaseContextEvent, CommercialCaseContext } from "./case-context";
import { canProcessAfterAgentReturn } from "./case-event-execution";
import type { OperatingPlanVersion } from "./operating-plan";
import { checkActionAuthority } from "./operating-plan";
import { isDynamicKnowledgeClaim, renderKnowledgeReply } from "./knowledge-specialist";
import { renderOfferFulfillmentNotice } from "./offer-fulfillment-specialist";
import { asksAboutConversationHistory, renderCaseHistoryReply, type CaseHistoryReplyProof } from "./case-history";
import type { OrderStatusProof } from "./order-status";
import type { AppointmentChangeKind, AppointmentStatusProof } from "./appointment-status";
import type { OfferMediaProof } from "./offer-media-proof";
import type { CatalogAlternativesEvidence } from "./catalog-alternatives-specialist";
import { catalogTextProof, type CatalogTextProof } from "./catalog-text-source";
import { catalogVariantsInSize, currentCatalogVariantSelection, isContextualCatalogPurchase,
  selectionNeedsCatalogStockCheck, uniqueCatalogVariantInSize } from "./catalog-selection";

export type CommercialDecisionCandidate = {
  outcome: "social_reply" | "clarify" | "confirm_facts" | "ask_field" | "present_offer_candidates" | "present_offer_next_steps" | "present_offer_checkout" | "present_offer_fulfillment_handoff" | "present_catalog_candidates" | "present_catalog_variants" | "present_catalog_media" | "request_purchase_link" | "present_purchase_link" | "present_purchase_unavailable" | "request_catalog_alternatives" | "present_catalog_alternatives" | "present_no_catalog_alternatives" | "present_catalog_alternatives_incomplete" | "present_knowledge" | "present_case_history" | "request_specialist" | "handoff" | "wait";
  fieldId: string;
  roleId: string;
  request: string;
  reason: string;
  socialIntent?: string;
};

export type ValidatedCommercialDecision = (
  | { outcome: "present_order_status"; text: string; orderStatusProof: OrderStatusProof; sourceId: string; caseVersion: number }
  | { outcome: "present_appointment_status"; text: string; appointmentStatusProof: AppointmentStatusProof; sourceId: string; caseVersion: number }
  | { outcome: "present_offer_media"; photo: OfferMediaProof; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_media_exhausted"; text: string; sourceId: string; caseVersion: number }
  | { outcome: "present_case_history"; text: string; historyProof: CaseHistoryReplyProof;
      sourceId: string; caseVersion: number }
  | { outcome: "social_reply"; socialIntent: "greeting" | "thanks" | "goodbye";
      text: string; sourceId: string; caseVersion: number }
  | { outcome: "clarify"; promptId: string; text: string; sourceId: string; caseVersion: number }
  | { outcome: "confirm_facts"; promptId: string; text: string;
      facts: Array<{ key: string; value: string; evidenceSourceId: string; mode: "stated" | "human_correction" }>;
      sourceId: string; caseVersion: number }
  | { outcome: "ask_field"; fieldId: string; text: string; sourceId: string; caseVersion: number }
  | { outcome: "present_offer_candidates"; text: string; taskId: string; checkedAt: string;
      offerIds: string[]; sourceHashes: string[]; sourceId: string; caseVersion: number }
  | { outcome: "present_offer_next_steps"; text: string; offerSelectionSourceId: string;
      nextSteps: Array<"checkout" | "appointment" | "proposal" | "human_handoff">;
      sourceId: string; caseVersion: number }
  | { outcome: "present_offer_checkout"; text: string; taskId: string; offerId: string;
      sourceHash: string; checkedAt: string; checkoutUrl: string; sourceId: string; caseVersion: number }
  | { outcome: "present_offer_fulfillment_handoff"; text: string; taskId: string;
      selectionSourceId: string; offerId: string; sourceHash: string; checkedAt: string;
      fulfillmentKind: "appointment" | "proposal"; handoffRoleId: string; humanId: string;
      handoffReason: string; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_candidates"; text: string; productIds: string[];
      variantOffers?: Array<{ productId: string; variantId: string }>; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_variants"; text: string; productSelectionSourceId: string;
      variantIds: string[]; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_media"; taskId: string; mediaId: string; productId: string;
      variantId: string; remainingMediaIds?: string[]; sourceId: string; caseVersion: number }
  | { outcome: "request_purchase_link"; roleId: "catalog"; request: string;
      selectionSourceId: string; sourceId: string; caseVersion: number }
  | { outcome: "present_purchase_link"; text: string; taskId: string; purchaseUrl: string;
      selectionSourceId: string; connectionId: string; productId: string; variantId: string;
      purchaseState: "ready"; availability: "in_stock" | "backorder_possible";
      checkedAt: string; sourceId: string; caseVersion: number }
  | { outcome: "present_purchase_unavailable"; text: string; taskId: string; purchaseUrl: null;
      selectionSourceId: string; connectionId: string; productId: string; variantId: string;
      purchaseState: "unavailable"; availability: "out_of_stock";
      checkedAt: string; sourceId: string; caseVersion: number }
  | { outcome: "request_catalog_alternatives"; roleId: "catalog"; request: string;
      selectionSourceId: string; requestedSize?: string; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_stock_status"; text: string; sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_alternatives"; text: string; taskId: string;
      selectionSourceId: string; productId: string; excludedVariantId: string | null;
      variantIds: string[]; sourceId: string; caseVersion: number }
  | { outcome: "present_no_catalog_alternatives"; alternativesState: "none"; text: string; taskId: string;
      selectionSourceId: string; connectionId: string; productId: string; excludedVariantId: string | null;
      checkedAt: string; handoffRoleId: string; humanId: string; handoffReason: string;
      sourceId: string; caseVersion: number }
  | { outcome: "present_catalog_alternatives_incomplete"; alternativesState: "incomplete"; text: string; taskId: string;
      selectionSourceId: string; connectionId: string; productId: string; excludedVariantId: string | null;
      checkedAt: string; handoffRoleId: string; humanId: string; handoffReason: string;
      sourceId: string; caseVersion: number }
  | { outcome: "present_knowledge"; text: string; taskId: string; documentId: string;
      excerpt: string; contentHash: string; sourceId: string; caseVersion: number }
  | { outcome: "request_specialist"; roleId: string; request: string;
      taskKind?: "offer_appointment" | "offer_proposal" | "catalog_variant_photo" | "catalog_more_variant_media"; selectionSourceId?: string;
      sourceId: string; caseVersion: number }
  | { outcome: "handoff"; roleId: string; humanId: string; reason: string; sourceId: string; caseVersion: number;
      appointmentRequest?: AppointmentChangeKind }
  | { outcome: "wait"; reason: string; sourceId: string; caseVersion: number }
) & { catalogTextProof?: CatalogTextProof };

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function catalogLabel(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\r\n]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 90);
}

function variantReplyInstruction(variants: Array<{ options: Array<{ name: string }> }>, includeSize = true) {
  const hasColors = variants.some(({ options }) => options.some(({ name }) => /^(?:cor|color|colour)$/iu.test(name.trim())));
  return hasColors
    ? `Pode responder com o número ou dizer a cor${includeSize ? " e o tamanho" : ""}.`
    : "Pode responder com o número.";
}

function renderOfferPrice(input: { priceFrom: number | null; priceTo: number | null; currency: string }): string {
  if (input.priceFrom === null && input.priceTo === null) return "valor sob consulta";
  const currency = /^[A-Z]{3}$/.test(input.currency) ? input.currency : "BRL";
  const format = (value: number) => new Intl.NumberFormat("pt-BR", {
    style: "currency", currency, maximumFractionDigits: 2,
  }).format(value);
  if (input.priceFrom !== null && input.priceTo !== null && input.priceFrom !== input.priceTo) {
    return `${format(input.priceFrom)} a ${format(input.priceTo)}`;
  }
  return format(input.priceFrom ?? input.priceTo ?? 0);
}

function renderFact(value: unknown): string | null {
  if (typeof value === "string") {
    const clean = value.replace(/[\p{Cc}\p{Cf}\r\n]+/gu, " ").replace(/\s+/g, " ").trim();
    return clean && clean.length <= 120 ? clean : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "sim" : "não";
  return null;
}

function socialIntentFromCustomerText(value: string): "greeting" | "thanks" | "goodbye" | null {
  const normalized = value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (/^(?:oi|ola|oie|opa|e ai|eai|bom dia|boa tarde|boa noite|hello|hey)(?: tudo bem)?$/.test(normalized)) {
    return "greeting";
  }
  if (/^(?:obrigad[oa]|muito obrigad[oa]|valeu|agradeco|gratidao)(?: viu)?$/.test(normalized)) {
    return "thanks";
  }
  if (/^(?:tchau|ate mais|ate logo|falou|flw|fui|nos vemos)$/.test(normalized)) return "goodbye";
  return null;
}

function isAffirmativeContinuation(value: string): boolean {
  const normalized = value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  return /^(?:sim|quero|pode|pode sim|pode procurar|sim pode procurar|procura|procure|por favor|sim por favor|quero sim|vamos|vamos sim)$/.test(normalized) ||
    /^(?:(?:voce )?tem|teria|quais sao os|me mostra|mostra|pode procurar|quero ver) (?:algum |um )?(?:outros? tamanhos?|outras? variantes?)(?: disponive(?:l|is))?$/.test(normalized);
}

function soldOutCatalogResult(event: CaseContextEvent, selection: CommercialCaseContext["catalogVariantSelections"][number]) {
  const result = event.specialistResult;
  return event.kind === "specialist_result" && event.specialistRoleId === "catalog" && !event.requiresHumanReview &&
    result?.source === "shopify_purchase_link" && result.purchaseState === "unavailable" &&
    result.availability === "out_of_stock" && result.purchaseUrl === null &&
    result.selectionSourceId === selection.customerSourceId && result.connectionId === selection.connectionId &&
    result.productId === selection.productId && result.variantId === selection.variantId &&
    Number.isFinite(Date.parse(result.checkedAt)) ? result : null;
}

export function catalogHandoffRole(plan: OperatingPlanVersion) {
  const withHuman = plan.roles.filter((role) => role.assignees.some((assignee) => assignee.kind === "human"));
  return withHuman.find((role) => role.roleId === "sales") || withHuman[0];
}

function catalogAlternativesOutcome(result: CatalogAlternativesEvidence, plan: OperatingPlanVersion) {
  if (result.requestedVariant?.availability === "in_stock" ||
      result.requestedVariant?.availability === "backorder_possible") return "present_catalog_stock_status";
  if (result.alternativesState === "available") return "present_catalog_alternatives";
  if (!catalogHandoffRole(plan)) return "present_catalog_stock_status";
  return result.alternativesState === "none" ? "present_no_catalog_alternatives" : "present_catalog_alternatives_incomplete";
}

function currentCatalogSizeRequest(context: CommercialCaseContext, sourceId: string) {
  const product = context.catalogSelections.at(-1);
  return product?.customerSourceId === sourceId && product.requestedSize && product.variantsComplete &&
    !catalogVariantsInSize(product.variants, product.requestedSize).length &&
    !currentCatalogVariantSelection(context) ? product : undefined;
}

export function selectCatalogStockDecision(input: {
  latest: CaseContextEvent; context: CommercialCaseContext; plan: OperatingPlanVersion; roleId: string;
}): ValidatedCommercialDecision | null {
  const { latest, context, plan } = input;
  const selection = currentCatalogVariantSelection(context);
  if (latest.requiresHumanReview) return null;
  if (latest.kind === "customer_message" && (
      (selection?.customerSourceId === latest.sourceId && selectionNeedsCatalogStockCheck(selection, latest.message?.text || "")) ||
      (currentCatalogSizeRequest(context, latest.sourceId) && plan.roles.some((role) => role.roleId === "catalog" &&
        role.assignees[0]?.kind === "agent")))) {
    return validateCommercialDecision({ ...input, candidate: { outcome: "request_catalog_alternatives" } });
  }
  if (latest.kind !== "specialist_result" || latest.specialistRoleId !== "catalog") return null;
  const result = latest.specialistResult;
  if (result?.source === "shopify_variant_alternatives") {
    return validateCommercialDecision({ ...input, candidate: { outcome: catalogAlternativesOutcome(result, plan) } });
  }
  if (!selection || !soldOutCatalogResult(latest, selection)) return null;
  const hasCatalogAgent = plan.roles.some((role) => role.roleId === "catalog" &&
    role.assignees[0]?.kind === "agent");
  return validateCommercialDecision({ ...input, candidate: {
    outcome: hasCatalogAgent ? "request_catalog_alternatives" : "present_purchase_unavailable",
  } });
}

/** Validate work against the active plan and the current case before creating any effect. */
export function validateCommercialDecision(input: {
  candidate: unknown; context: CommercialCaseContext; plan: OperatingPlanVersion; roleId: string;
  purchaseSubject?: { customerSourceId: string; selectionSourceId: string };
}): ValidatedCommercialDecision {
  const { context, plan, roleId } = input;
  if (!context.active || context.owner?.kind !== "agent" ||
      !plan.roles.some((role) => role.roleId === roleId &&
        role.assignees.some((assignee) => assignee.kind === "agent" && assignee.id === context.owner?.id))) {
    throw new Error("decision_agent_not_responsible");
  }
  const latestWork = [...context.events].reverse().find((event) => canProcessAfterAgentReturn(context, event) &&
    (event.message !== null || event.kind === "specialist_result"));
  if (!latestWork || (latestWork.kind !== "customer_message" && latestWork.kind !== "specialist_result")) {
    throw new Error("decision_no_unanswered_work");
  }
  const sourceId = latestWork.sourceId;
  const candidate = input.candidate as Partial<CommercialDecisionCandidate> | null;
  const outcome = clean(candidate?.outcome, 40);
  if (!candidate || !["present_catalog_stock_status", "social_reply", "clarify", "confirm_facts", "ask_field", "present_offer_candidates", "present_offer_next_steps", "present_offer_checkout", "present_offer_fulfillment_handoff", "present_catalog_candidates", "present_catalog_variants", "present_catalog_media", "request_purchase_link", "present_purchase_link", "present_purchase_unavailable", "request_catalog_alternatives", "present_catalog_alternatives", "present_no_catalog_alternatives", "present_catalog_alternatives_incomplete", "present_knowledge", "present_case_history", "request_specialist", "handoff", "wait"].includes(outcome)) {
    throw new Error("invalid_decision_outcome");
  }
  const common = { sourceId, caseVersion: context.version };
  if (outcome === "present_case_history") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const history = context.recoveredHistory;
    const entry = history?.entries.find((item) => item.sourceId === clean(candidate.fieldId, 240));
    if (latestWork.kind !== "customer_message" || latestWork.requiresHumanReview ||
        !asksAboutConversationHistory(latestWork.message?.text || "") || history?.triggerSourceId !== sourceId ||
        !entry || (!entry.related && entry.version >= latestWork.version)) throw new Error("decision_case_history_unavailable");
    return { outcome: "present_case_history", text: renderCaseHistoryReply(entry.quote, Boolean(entry.related)),
      historyProof: { triggerSourceId: sourceId, sourceId: entry.sourceId, messageId: entry.messageId, quote: entry.quote,
        ...(entry.related ? { related: entry.related } : {}),
        ...(history.agreementDetail ? { agreementDetail: history.agreementDetail } : {}) }, ...common };
  }
  if (outcome === "social_reply") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const actual = latestWork.kind === "customer_message"
      ? socialIntentFromCustomerText(latestWork.message?.text || "") : null;
    const selected = clean(candidate.socialIntent, 30);
    if (!actual || selected !== actual) throw new Error("decision_social_reply_unavailable");
    const text = actual === "greeting" ? "Oi! Que bom falar com você. Como posso ajudar?"
      : actual === "thanks" ? "Por nada! Se precisar de mais alguma coisa, estou por aqui."
        : "Combinado! Até mais. Quando precisar, é só chamar.";
    return { outcome: "social_reply", socialIntent: actual, text, ...common };
  }
  if (outcome === "clarify") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const promptId = clean(candidate.fieldId, 80);
    const prompt = plan.clarificationPrompts?.find((item) => item.promptId === promptId);
    if (latestWork.kind !== "customer_message" || !prompt) {
      throw new Error("decision_clarification_unavailable");
    }
    if (context.events.slice(-8).some((event) => event.kind === "assistant_message" &&
        event.message?.text.trim() === prompt.question)) {
      throw new Error("decision_clarification_repeated");
    }
    return { outcome: "clarify", promptId, text: prompt.question, ...common };
  }
  if (outcome === "confirm_facts") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const promptId = clean(candidate.fieldId, 80);
    const prompt = plan.confirmationPrompts?.find((item) => item.promptId === promptId);
    if (latestWork.kind !== "customer_message" || !prompt) {
      throw new Error("decision_confirmation_unavailable");
    }
    const facts = prompt.factIds.map((key) => {
      const fact = context.facts.find((item) => item.key === key);
      const value = renderFact(fact?.value);
      if (!fact || !value || (fact.mode !== "stated" && fact.mode !== "human_correction")) {
        throw new Error("decision_confirmation_fact_unavailable");
      }
      const mode: "stated" | "human_correction" = fact.mode;
      return { key, value, evidenceSourceId: fact.evidenceSourceId, mode };
    });
    const values = new Map(facts.map((fact) => [fact.key, fact.value]));
    const text = prompt.template.replace(/\{\{fact:([a-z][a-z0-9_.-]{0,79})\}\}/g,
      (_placeholder, key: string) => values.get(key) || "");
    if (!text || text.length > 600 || context.events.slice(-8).some((event) =>
      event.kind === "assistant_message" && event.message?.text.trim() === text)) {
      throw new Error("decision_confirmation_repeated");
    }
    return { outcome: "confirm_facts", promptId, text, facts, ...common };
  }
  if (outcome === "present_catalog_candidates") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "catalog" ||
        result?.source !== "shopify_live" || result.searchState !== "candidates" || !result.productsComplete) {
      throw new Error("decision_catalog_candidates_unavailable");
    }
    const products = result.candidates.filter((item) => item.status.toLowerCase() === "active")
      .map((item) => {
        const variant = result.requestedSize ? uniqueCatalogVariantInSize(item, result.requestedSize) : undefined;
        return { id: item.productId, name: catalogLabel(item.name), variantId: variant?.variantId,
          variantTitle: catalogLabel(variant?.title || ""), availability: variant?.availability };
      }).filter((item) => item.name).slice(0, 6);
    if (!products.length || new Set(products.map((item) => item.id)).size !== products.length) {
      throw new Error("decision_catalog_candidates_unavailable");
    }
    const variantOffers = products.flatMap((item) => item.variantTitle && item.variantId
      ? [{ productId: item.id, variantId: item.variantId }] : []);
    const availabilityLabel = { in_stock: "em estoque", out_of_stock: "sem estoque",
      backorder_possible: "sob encomenda", unknown: null } as const;
    const lines = products.map((item, index) =>
      `${index + 1}. ${item.name}${item.variantTitle ? ` — ${item.variantTitle}` : ""}${item.availability && availabilityLabel[item.availability]
        ? ` (${availabilityLabel[item.availability]})` : ""}`);
    const stock = products[0].availability && availabilityLabel[products[0].availability];
    const text = products.length === 1 && variantOffers.length === 1
      ? `Encontrei ${products[0].name} na versão ${products[0].variantTitle}.${stock ? ` Na consulta à loja, ela estava ${stock}.` : ""} É essa? Pode responder sim.`
      : `Encontrei estas opções no catálogo:\n${lines.join("\n")}\nQual delas você quer ver? Pode responder com o número.`;
    const proof = catalogTextProof(latestWork.referenceId, result);
    return { outcome: "present_catalog_candidates", text, productIds: products.map((item) => item.id),
      ...(proof ? { catalogTextProof: proof } : {}),
      ...(variantOffers.length ? { variantOffers } : {}), ...common };
  }
  if (outcome === "present_offer_candidates") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "offers" ||
        result?.source !== "tenant_offer_directory" || result.status !== "matches" ||
        result.matches.length < 1 || result.matches.length > 6 || !Number.isFinite(Date.parse(result.checkedAt))) {
      throw new Error("decision_offer_candidates_unavailable");
    }
    if (new Set(result.matches.map((item) => item.documentId)).size !== result.matches.length ||
        result.matches.some((item) => !catalogLabel(item.name) || !/^[a-f0-9]{64}$/.test(item.sourceHash))) {
      throw new Error("decision_offer_candidates_unavailable");
    }
    const lines = result.matches.map((item, index) =>
      `${index + 1}. ${catalogLabel(item.name)} — ${renderOfferPrice(item)}`);
    const text = `Encontrei estas opções na oferta da empresa:\n${lines.join("\n")}\nQual delas faz mais sentido para você? Pode dizer o nome ou o número.`;
    return { outcome: "present_offer_candidates", text, taskId: latestWork.referenceId,
      checkedAt: result.checkedAt, offerIds: result.matches.map((item) => item.documentId),
      sourceHashes: result.matches.map((item) => item.sourceHash), ...common };
  }
  if (outcome === "present_offer_next_steps") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const selection = context.offerSelections?.at(-1);
    if (latestWork.kind !== "customer_message" || !selection ||
        selection.customerSourceId !== latestWork.sourceId) throw new Error("decision_offer_next_steps_unavailable");
    const source = plan.offerSources?.find((item) => item.documentId === selection.offer.documentId);
    const nextSteps = source?.allowedNextSteps || [];
    if (!nextSteps.length || new Set(nextSteps).size !== nextSteps.length ||
        nextSteps.some((step) => !["checkout", "appointment", "proposal", "human_handoff"].includes(step)) ||
        nextSteps.includes("checkout") && !selection.offer.checkoutUrl) {
      throw new Error("decision_offer_next_steps_unavailable");
    }
    const label = (step: typeof nextSteps[number]) => step === "checkout" ? "Finalizar pelo link oficial"
      : step === "appointment" ? selection.offer.kind === "imovel" ? "Agendar uma visita" : "Agendar uma conversa"
        : step === "proposal" ? "Receber uma proposta" : "Falar com uma pessoa da equipe";
    const text = `Ótimo, você escolheu ${catalogLabel(selection.offer.name)}. Como prefere continuar?\n${nextSteps
      .map((step, index) => `${index + 1}. ${label(step)}`).join("\n")}\nPode me dizer o que prefere ou responder com o número.`;
    return { outcome: "present_offer_next_steps", text,
      offerSelectionSourceId: selection.customerSourceId, nextSteps, ...common };
  }
  if (outcome === "present_offer_checkout") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const nextStep = context.offerNextStepSelections?.at(-1);
    const selection = context.offerSelections?.find((item) =>
      item.customerSourceId === nextStep?.offerSelectionSourceId);
    if (latestWork.kind !== "customer_message" || !nextStep || nextStep.customerSourceId !== latestWork.sourceId ||
        nextStep.nextStep !== "checkout" || !selection?.offer.checkoutUrl ||
        !plan.offerSources?.some((source) => source.documentId === selection.offer.documentId &&
          source.allowedNextSteps?.includes("checkout"))) {
      throw new Error("decision_offer_checkout_unavailable");
    }
    let checkoutUrl: string;
    try {
      const url = new URL(selection.offer.checkoutUrl);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error();
      checkoutUrl = url.href;
    } catch { throw new Error("decision_offer_checkout_unavailable"); }
    const text = `Você pode continuar com ${catalogLabel(selection.offer.name)} pelo link oficial: ${checkoutUrl}`;
    return { outcome: "present_offer_checkout", text, taskId: selection.taskId,
      offerId: selection.offer.documentId, sourceHash: selection.offer.sourceHash,
      checkedAt: selection.sourceCheckedAt, checkoutUrl, ...common };
  }
  if (outcome === "present_offer_fulfillment_handoff") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    if (latestWork.kind !== "specialist_result" || result?.source !== "offer_fulfillment_draft" ||
        result.status !== "awaiting_human_confirmation" ||
        !["scheduling", "proposal"].includes(latestWork.specialistRoleId || "")) {
      throw new Error("decision_offer_fulfillment_handoff_unavailable");
    }
    const handoffRole = plan.roles.find((role) => role.assignees.some((assignee) => assignee.kind === "human"));
    const human = handoffRole?.assignees.find((assignee) => assignee.kind === "human");
    if (!handoffRole || !human) throw new Error("decision_offer_fulfillment_handoff_unavailable");
    const text = renderOfferFulfillmentNotice(result);
    const handoffReason = `Confirmar ${result.fulfillmentKind === "appointment" ? "agendamento" : "proposta"} de ${catalogLabel(result.offerName)} com o cliente.`;
    return { outcome: "present_offer_fulfillment_handoff", text,
      taskId: latestWork.referenceId, selectionSourceId: result.selectionSourceId,
      offerId: result.offerId, sourceHash: result.sourceHash, checkedAt: result.checkedAt,
      fulfillmentKind: result.fulfillmentKind, handoffRoleId: handoffRole.roleId,
      humanId: human.id, handoffReason, ...common };
  }
  if (outcome === "present_catalog_variants") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const selection = context.catalogSelections.at(-1);
    if (latestWork.kind !== "customer_message" || !selection ||
        selection.customerSourceId !== latestWork.sourceId || !selection.variantsComplete ||
        selection.variants.length < 1 || selection.variants.length > 50 ||
        new Set(selection.variants.map((item) => item.variantId)).size !== selection.variants.length) {
      throw new Error("decision_catalog_variants_unavailable");
    }
    const matching = selection.requestedSize ? catalogVariantsInSize(selection.variants, selection.requestedSize) : [];
    const variants = selection.requestedSize
      ? (matching.length ? matching : selection.variants).slice(0, 6) : selection.variants;
    const labels = variants.map((item) => catalogLabel(item.title));
    if (labels.some((label) => !label)) throw new Error("decision_catalog_variants_unavailable");
    const product = catalogLabel(selection.productName);
    const requested = selection.requestedSize ? `Você pediu o tamanho ${selection.requestedSize.toUpperCase()}. ` : "";
    const replyInstruction = variantReplyInstruction(variants, matching.length === 0);
    const text = labels.length > 6
      ? `Qual tamanho você procura para ${product}? Se quiser uma cor ou versão específica, me diga também.`
      : `${requested}Para ${product}, encontrei estas versões:\n${labels.map((label, index) =>
        `${index + 1}. ${label}`).join("\n")}\nQual delas você quer? ${replyInstruction}`;
    return { outcome: "present_catalog_variants", text, productSelectionSourceId: selection.customerSourceId,
      variantIds: variants.map((item) => item.variantId), ...common };
  }
  if (outcome === "present_catalog_media") {
    checkActionAuthority(plan, roleId, context.owner, "send_media");
    const result = latestWork.specialistResult;
    const selection = currentCatalogVariantSelection(context);
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "catalog" ||
        result?.source !== "shopify_variant_media" || result.additionalPhotos || result.mediaState !== "images" ||
        !result.mediaComplete || !result.variantFound || result.images.length < 1 ||
        !selection || selection.customerSourceId !== result.selectionSourceId ||
        selection.connectionId !== result.connectionId ||
        selection.productId !== result.productId || selection.variantId !== result.variantId) {
      throw new Error("decision_catalog_media_unavailable");
    }
    return { outcome: "present_catalog_media", taskId: latestWork.referenceId,
      mediaId: result.images[0].mediaId, productId: result.productId,
      variantId: result.variantId, ...common };
  }
  if (outcome === "request_purchase_link") {
    const selection = currentCatalogVariantSelection(context);
    const catalogRole = plan.roles.find((role) => role.roleId === "catalog" && role.assignees[0]?.kind === "agent");
    if (latestWork.kind !== "customer_message" || latestWork.requiresHumanReview ||
        !isContextualCatalogPurchase(latestWork.message?.text || "") || !selection || !catalogRole ||
        input.purchaseSubject?.customerSourceId !== sourceId ||
        input.purchaseSubject.selectionSourceId !== selection.customerSourceId) throw new Error("decision_purchase_request_unavailable");
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    return { outcome: "request_purchase_link", roleId: "catalog",
      request: "Verificar a variante selecionada e preparar o link oficial de compra.",
      selectionSourceId: selection.customerSourceId, ...common };
  }
  if (outcome === "present_purchase_link") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    const selection = currentCatalogVariantSelection(context);
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "catalog" ||
        result?.source !== "shopify_purchase_link" || result.purchaseState !== "ready" ||
        !["in_stock", "backorder_possible"].includes(result.availability) ||
        !result.purchaseUrl || !selection || result.selectionSourceId !== selection.customerSourceId ||
        result.connectionId !== selection.connectionId || result.productId !== selection.productId ||
        result.variantId !== selection.variantId || !Number.isFinite(Date.parse(result.checkedAt))) {
      throw new Error("decision_purchase_link_unavailable");
    }
    let purchaseUrl: string;
    try {
      const url = new URL(result.purchaseUrl);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error();
      purchaseUrl = url.href;
    } catch { throw new Error("decision_purchase_link_unavailable"); }
    const product = catalogLabel(result.productName), variant = catalogLabel(result.variantTitle);
    if (!product || !variant) throw new Error("decision_purchase_link_unavailable");
    const text = `Você pode continuar a compra de ${product} — ${variant} pelo link oficial da loja: ${purchaseUrl}`;
    const availability: "in_stock" | "backorder_possible" = result.availability === "in_stock"
      ? "in_stock" : "backorder_possible";
    const proof = catalogTextProof(latestWork.referenceId, result);
    return { outcome: "present_purchase_link", text, taskId: latestWork.referenceId,
      purchaseUrl, selectionSourceId: result.selectionSourceId, connectionId: result.connectionId,
      productId: result.productId, variantId: result.variantId,
      purchaseState: "ready", availability,
      checkedAt: result.checkedAt, ...(proof ? { catalogTextProof: proof } : {}), ...common };
  }
  if (outcome === "present_purchase_unavailable") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const selection = currentCatalogVariantSelection(context);
    const result = selection && soldOutCatalogResult(latestWork, selection);
    if (!result) throw new Error("decision_purchase_unavailable_unavailable");
    const product = catalogLabel(result.productName), variant = catalogLabel(result.variantTitle);
    if (!product || !variant) throw new Error("decision_purchase_unavailable_unavailable");
    const text = `A opção ${product} — ${variant} está sem estoque no momento. Quer que eu procure outra variante disponível?`;
    const proof = catalogTextProof(latestWork.referenceId, result);
    return { outcome: "present_purchase_unavailable", text, taskId: latestWork.referenceId,
      purchaseUrl: null, selectionSourceId: result.selectionSourceId, connectionId: result.connectionId,
      productId: result.productId, variantId: result.variantId,
      purchaseState: "unavailable", availability: "out_of_stock",
      checkedAt: result.checkedAt, ...(proof ? { catalogTextProof: proof } : {}), ...common };
  }
  if (outcome === "request_catalog_alternatives") {
    const selection = currentCatalogVariantSelection(context);
    const catalogRole = plan.roles.find((role) => role.roleId === "catalog" &&
      role.assignees[0]?.kind === "agent");
    if (!catalogRole) throw new Error("decision_catalog_alternatives_request_unavailable");
    const product = latestWork.kind === "customer_message" && !latestWork.requiresHumanReview
      ? currentCatalogSizeRequest(context, sourceId) : undefined;
    if (product) {
      checkActionAuthority(plan, roleId, context.owner, "send_text");
      return { outcome: "request_catalog_alternatives", roleId: "catalog",
        request: "Conferir na Shopify o tamanho solicitado e as alternativas do produto escolhido.",
        selectionSourceId: product.customerSourceId, ...common };
    }
    if (!selection) throw new Error("decision_catalog_alternatives_request_unavailable");
    const request = { outcome: "request_catalog_alternatives" as const, roleId: "catalog" as const,
      request: "Consultar novamente o produto e listar somente outras variantes compráveis.",
      selectionSourceId: selection.customerSourceId, ...common };
    if (soldOutCatalogResult(latestWork, selection)) return request;
    if (latestWork.kind === "customer_message" && !latestWork.requiresHumanReview &&
        selection.customerSourceId === sourceId &&
        selectionNeedsCatalogStockCheck(selection, latestWork.message?.text || "")) {
      return { ...request, request: "Conferir na Shopify o estoque do tamanho solicitado e as alternativas do mesmo produto." };
    }
    if (latestWork.kind !== "customer_message" || !isAffirmativeContinuation(latestWork.message?.text || "")) {
      throw new Error("decision_catalog_alternatives_request_unavailable");
    }
    const previousConversationEvent = [...context.events].reverse().find((event) => event.version < latestWork.version &&
      ["customer_message", "human_message", "assistant_message", "automation_message"].includes(event.kind));
    if (previousConversationEvent?.kind !== "assistant_message") {
      throw new Error("decision_catalog_alternatives_request_unavailable");
    }
    const unavailableEvent = context.events.findLast((event) => event.version < previousConversationEvent.version &&
      canProcessAfterAgentReturn(context, event) && soldOutCatalogResult(event, selection));
    const unavailableResult = unavailableEvent && soldOutCatalogResult(unavailableEvent, selection);
    if (!unavailableResult) throw new Error("decision_catalog_alternatives_request_unavailable");
    const expectedText = `A opção ${catalogLabel(unavailableResult.productName)} — ${catalogLabel(unavailableResult.variantTitle)} está sem estoque no momento. Quer que eu procure outra variante disponível?`;
    if (previousConversationEvent.message?.text.trim() !== expectedText) {
      throw new Error("decision_catalog_alternatives_request_unavailable");
    }
    return request;
  }
  if (outcome === "present_catalog_alternatives" || outcome === "present_no_catalog_alternatives" ||
      outcome === "present_catalog_alternatives_incomplete" || outcome === "present_catalog_stock_status") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    const productScoped = result?.source === "shopify_variant_alternatives" && result.excludedVariantId === null;
    const variant = currentCatalogVariantSelection(context);
    const selection = productScoped ? currentCatalogSizeRequest(context, result.selectionSourceId) : variant;
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "catalog" ||
        latestWork.requiresHumanReview || result?.source !== "shopify_variant_alternatives" || !selection ||
        result.selectionSourceId !== selection.customerSourceId || result.connectionId !== selection.connectionId ||
        result.productId !== selection.productId ||
        (productScoped ? !result.requestedSize || !("requestedSize" in selection) ||
          result.requestedSize !== selection.requestedSize : !variant || result.excludedVariantId !== variant.variantId) ||
        !Number.isFinite(Date.parse(result.checkedAt))) {
      throw new Error("decision_catalog_alternatives_unavailable");
    }
    const product = catalogLabel(result.productName);
    if (!product || catalogAlternativesOutcome(result, plan) !== outcome) {
      throw new Error("decision_catalog_alternatives_unavailable");
    }
    const proof = catalogTextProof(latestWork.referenceId, result);
    const catalogCommon = { ...common, ...(proof ? { catalogTextProof: proof } : {}) };
    const variantLabel = result.requestedVariant && catalogLabel(result.requestedVariant.title);
    const requestedOption = variantLabel ? `${product} — ${variantLabel}` : "";
    const price = result.requestedVariant?.price;
    const verifiedPrice = price && /^\d{1,12}(?:\.\d{1,2})?$/.test(price) && /^[A-Z]{3}$/.test(result.currency)
      ? " O preço cadastrado é " + renderOfferPrice({ priceFrom: Number(price), priceTo: null, currency: result.currency }) + "."
      : "";
    const size = result.requestedSize?.toUpperCase();
    const soldOut = size && result.sizeState === "not_listed" ? `O tamanho ${size} não aparece para esse modelo na loja. `
      : size && result.sizeState === "out_of_stock" ? `O tamanho ${size} está sem estoque neste modelo. `
      : size && result.sizeState === "unknown" ? `Ainda não consegui confirmar o tamanho ${size}. `
      : requestedOption && result.requestedVariant?.availability === "out_of_stock"
        ? `A opção ${requestedOption} está sem estoque.${verifiedPrice} ` : "";
    if (outcome === "present_catalog_stock_status") {
      const availability = result.requestedVariant?.availability;
      if (availability === "in_stock" || availability === "backorder_possible") {
        if (!requestedOption) throw new Error("decision_catalog_alternatives_unavailable");
        const status = availability === "in_stock" ? "em estoque agora" : "disponível sob encomenda";
        const nextStep = plan.roles.find((role) => role.roleId === roleId)?.actions.send_media === "deny"
          ? "Se quiser comprar, me peça o link." : "Se quiser, posso te mandar uma foto ou o link de compra.";
        return { outcome, text: `Conferi na loja e ${requestedOption} está ${status}.${verifiedPrice} ${nextStep}`, ...catalogCommon };
      }
      const text = result.alternativesState === "none"
        ? `${soldOut}Consultei ${product} e não encontrei outra opção disponível agora.`
        : `${soldOut}Não consegui confirmar outras opções de ${product} agora.`;
      return { outcome, text, ...catalogCommon };
    }
    if (outcome === "present_no_catalog_alternatives" || outcome === "present_catalog_alternatives_incomplete") {
      const alternativesState = outcome === "present_no_catalog_alternatives" ? "none" : "incomplete";
      if (result.alternativesState !== alternativesState || result.alternatives.length) {
        throw new Error("decision_catalog_alternatives_unavailable");
      }
      const handoffRole = catalogHandoffRole(plan);
      const human = handoffRole?.assignees.find((assignee) => assignee.kind === "human");
      if (!handoffRole || !human) throw new Error("decision_catalog_alternatives_handoff_unavailable");
      const handoffReason = alternativesState === "none"
        ? `Nenhuma outra variante comprável de ${product} foi encontrada na consulta atual do catálogo.`
        : `A consulta atual do catálogo não trouxe dados completos para confirmar alternativas de ${product}.`;
      const text = alternativesState === "none"
        ? `${soldOut}Consultei ${product} novamente, mas não encontrei outra variante comprável agora. Vou chamar uma pessoa da equipe para ajudar você com uma alternativa.`
        : `Não consegui confirmar com segurança todas as opções de ${product} agora. Vou chamar uma pessoa da equipe para verificar uma alternativa para você.`;
      const handoff = { text,
        taskId: latestWork.referenceId, selectionSourceId: result.selectionSourceId,
        connectionId: result.connectionId, productId: result.productId,
        excludedVariantId: result.excludedVariantId, checkedAt: result.checkedAt,
        handoffRoleId: handoffRole.roleId, humanId: human.id, handoffReason, ...catalogCommon };
      return alternativesState === "none"
        ? { outcome: "present_no_catalog_alternatives", alternativesState, ...handoff }
        : { outcome: "present_catalog_alternatives_incomplete", alternativesState, ...handoff };
    }
    if (result.alternativesState !== "available" || result.alternatives.length < 1 ||
        result.alternatives.length > 6 || new Set(result.alternatives.map((item) => item.variantId)).size !== result.alternatives.length ||
        (!result.requestedSize && result.alternatives.some((item) => item.variantId === result.excludedVariantId))) {
      throw new Error("decision_catalog_alternatives_unavailable");
    }
    const lines = result.alternatives.map((item, index) => {
      const label = catalogLabel(item.title);
      if (!label) throw new Error("decision_catalog_alternatives_unavailable");
      const price = item.price ? ` — ${result.currency || "BRL"} ${item.price}` : "";
      const availability = item.availability === "in_stock" ? "em estoque" : "sob encomenda";
      return `${index + 1}. ${label}${price} (${availability})`;
    });
    const introduction = size && result.sizeState === "listed"
      ? `Conferi na loja e encontrei estas opções de ${product} no tamanho ${size}`
      : `${soldOut}Encontrei estas outras opções de ${product}`;
    const text = `${introduction}:\n${lines.join("\n")}\nQual delas você prefere? ${variantReplyInstruction(result.alternatives)}`;
    return { outcome, text, taskId: latestWork.referenceId,
      selectionSourceId: result.selectionSourceId, productId: result.productId,
      excludedVariantId: result.excludedVariantId,
      variantIds: result.alternatives.map((item) => item.variantId), ...catalogCommon };
  }
  if (outcome === "present_knowledge") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const result = latestWork.specialistResult;
    const documentId = clean(candidate.fieldId, 240);
    if (latestWork.kind !== "specialist_result" || latestWork.specialistRoleId !== "knowledge" ||
        result?.source !== "tenant_knowledge" || result.status !== "matches" || !documentId) {
      throw new Error("decision_knowledge_unavailable");
    }
    const match = result.matches.find((item) => item.documentId === documentId);
    if (!match || !["faq", "policy"].includes(match.type) || !match.excerpt ||
        !/^[a-f0-9]{64}$/.test(match.contentHash) ||
        isDynamicKnowledgeClaim(match.excerpt)) {
      throw new Error("decision_knowledge_unavailable");
    }
    return { outcome: "present_knowledge", taskId: latestWork.referenceId,
      documentId, excerpt: match.excerpt, contentHash: match.contentHash,
      text: renderKnowledgeReply(match.excerpt), ...common };
  }
  if (outcome === "ask_field") {
    checkActionAuthority(plan, roleId, context.owner, "send_text");
    const fieldId = clean(candidate.fieldId, 80);
    const field = plan.intakeFields?.find((item) => item.fieldId === fieldId);
    if (!field) throw new Error("decision_field_not_in_plan");
    if (context.facts.some((fact) => fact.key === fieldId && fact.value !== null && fact.value !== "")) {
      throw new Error("decision_field_already_known");
    }
    return { outcome: "ask_field", fieldId, text: field.question, ...common };
  }
  if (outcome === "request_specialist") {
    const nextStep = context.offerNextStepSelections?.at(-1);
    const offerSelection = context.offerSelections?.find((item) =>
      item.customerSourceId === nextStep?.offerSelectionSourceId);
    if (latestWork.kind === "customer_message" && nextStep?.customerSourceId === latestWork.sourceId) {
      if (!offerSelection || !["appointment", "proposal"].includes(nextStep.nextStep) ||
          !plan.offerSources?.some((source) => source.documentId === offerSelection.offer.documentId &&
            source.allowedNextSteps?.includes(nextStep.nextStep))) {
        throw new Error("decision_offer_fulfillment_unavailable");
      }
      const roleId = nextStep.nextStep === "appointment" ? "scheduling" : "proposal";
      const role = plan.roles.find((item) => item.roleId === roleId && item.assignees.length > 0);
      if (!role) throw new Error("decision_offer_fulfillment_unavailable");
      const offerName = catalogLabel(offerSelection.offer.name);
      const request = nextStep.nextStep === "appointment"
        ? `${offerSelection.offer.kind === "imovel" ? "Agendar uma visita" : "Agendar uma conversa"} para ${offerName}.`
        : `Preparar uma proposta para ${offerName}.`;
      return { outcome: "request_specialist", roleId, request,
        taskKind: nextStep.nextStep === "appointment" ? "offer_appointment" : "offer_proposal",
        selectionSourceId: nextStep.customerSourceId, ...common };
    }
    const askedRoleId = clean(candidate.roleId, 80), request = clean(candidate.request, 500);
    const shopifyForRetail = plan.businessType === "retail" && plan.roles.some((item) =>
      item.roleId === "catalog" && item.assignees[0]?.kind === "agent");
    const requestedRoleId = shopifyForRetail && askedRoleId === "offers" ? "catalog" : askedRoleId;
    const role = plan.roles.find((item) => item.roleId === requestedRoleId);
    if (!role || !role.assignees.length || !request) throw new Error("decision_specialist_unavailable");
    // A result is the answer to this turn's specialist request. Repeating the
    // same request without new customer input would produce an unbounded loop.
    if (latestWork.kind === "specialist_result" && latestWork.specialistRoleId === requestedRoleId) {
      throw new Error("decision_specialist_already_answered");
    }
    return { outcome: "request_specialist", roleId: requestedRoleId, request, ...common };
  }
  if (outcome === "handoff") {
    if (latestWork.kind === "specialist_result" &&
        latestWork.specialistResult?.source === "offer_fulfillment_draft") {
      throw new Error("decision_offer_fulfillment_notice_required");
    }
    const nextStep = context.offerNextStepSelections?.at(-1);
    const offerSelection = context.offerSelections?.find((item) =>
      item.customerSourceId === nextStep?.offerSelectionSourceId);
    if (latestWork.kind === "customer_message" && nextStep?.customerSourceId === latestWork.sourceId) {
      if (nextStep.nextStep !== "human_handoff" || !offerSelection ||
          !plan.offerSources?.some((source) => source.documentId === offerSelection.offer.documentId &&
            source.allowedNextSteps?.includes("human_handoff"))) {
        throw new Error("decision_offer_handoff_unavailable");
      }
      const handoffRole = plan.roles.find((role) => role.assignees.some((assignee) => assignee.kind === "human"));
      const human = handoffRole?.assignees.find((assignee) => assignee.kind === "human");
      if (!handoffRole || !human) throw new Error("decision_offer_handoff_unavailable");
      return { outcome: "handoff", roleId: handoffRole.roleId, humanId: human.id,
        reason: `O cliente pediu atendimento humano para ${catalogLabel(offerSelection.offer.name)}.`, ...common };
    }
    const requestedRoleId = clean(candidate.roleId, 80), reason = clean(candidate.reason, 500);
    const role = plan.roles.find((item) => item.roleId === requestedRoleId);
    const human = role?.assignees.find((assignee) => assignee.kind === "human");
    if (!human || !reason) throw new Error("decision_handoff_unavailable");
    return { outcome: "handoff", roleId: requestedRoleId, humanId: human.id, reason, ...common };
  }
  const reason = clean(candidate.reason, 500);
  if (!reason) throw new Error("decision_wait_needs_reason");
  return { outcome: "wait", reason, ...common };
}
