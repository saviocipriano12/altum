import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { StoredCommercialDecision } from "./decision-store";
import type { CatalogEvidence } from "./catalog-specialist";
import type { CatalogAlternativesEvidence } from "./catalog-alternatives-specialist";

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: string, field: string): string {
  const result = value.trim();
  if (!result || result.length > 240 || result.includes("/")) throw new Error(`invalid_${field}`);
  return result;
}

export type CatalogProductSelection = {
  tenantId: string; caseId: string; customerSourceId: string; offerSourceId: string;
  actionId: string; connectionId: string; productId: string; productName: string;
  sourceCheckedAt: string; variantsComplete: boolean;
  requestedSize?: string;
  variants: Array<{ variantId: string; title: string; options: Array<{ name: string; value: string }> }>;
  choiceNumber: number; caseVersion: number; status: "product_selected_variant_unconfirmed";
  createdAt: unknown;
};

export type CatalogVariantSelection = {
  tenantId: string; caseId: string; customerSourceId: string; offerSourceId: string;
  productSelectionSourceId: string; actionId: string; connectionId: string;
  productId: string; variantId: string; variantTitle: string; choiceNumber: number;
  caseVersion: number; status: "variant_selected_media_unverified"; createdAt: unknown;
  requestedSizeConfirmed?: true;
  optionReplyConfirmed?: true;
};

export function currentCatalogVariantSelection(context: {
  catalogSelections: CatalogProductSelection[]; catalogVariantSelections: CatalogVariantSelection[];
}) {
  const variant = context.catalogVariantSelections.at(-1);
  const product = context.catalogSelections.at(-1);
  if (variant && product && product.caseVersion > variant.caseVersion) return undefined;
  return variant;
}

const contextualLinkRequest = "(?:voce )?(?:pode |consegue )?(?:me )?(?:manda(?:r)?|envia(?:r)?|passa(?:r)?|da(?:r)?)" +
  " (?:o |um )?(?:link|checkout)(?: (?:de compra|dessa|desse|dela|dele))?(?: (?:pra|para) mim)?";
const contextualBuyRequest = "(?:(?:quero|queria|vou|gostaria de|posso) (?:comprar|levar|fechar|finalizar)" +
  "(?: (?:essa|esse|esta|este|isso|a compra|o pedido))?|vou querer (?:essa|esse|esta|este)" +
  "|(?:como|onde) (?:eu )?(?:compro|finalizo|fecho)(?: (?:isso|a compra|o pedido))?)";
const contextualPurchasePattern = new RegExp(
  `^(?:sim )?(?:${contextualLinkRequest}|${contextualBuyRequest}(?: (?:e )?${contextualLinkRequest})?)(?: por favor)?$`, "u");

/** A link may use the active variant only if the entire request refers back to the conversation. */
export function isContextualCatalogPurchase(value: string): boolean {
  const text = value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR")
    .replace(/[,.!?]+/g, " ").replace(/\s+/g, " ").trim();
  return contextualPurchasePattern.test(text);
}

function choiceNumber(text: string, count: number): number | null {
  const match = text.trim().match(/^(?:op(?:ç|c)(?:ã|a)o\s+)?([1-6])\s*[.!]?$/iu);
  const number = match ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(number) && number >= 1 && number <= count ? number : null;
}

export function catalogSizeInquiry(text: string): string | null {
  const normalized = optionText(text).replace(/[.!?]+$/u, "").trim()
    .replace(/^e /u, "").replace(/^(?:essa camisa|esse modelo|ela|ele) /u, "");
  const match = /^(?:(?:voces? )?(?:tem|teria|teriam) (?:o )?(?:no )?(?:tamanho )?|(?:no |o )?tamanho |no )(pp|p|m|g|gg|xgg|xg|xs|s|l|xl|xxl|[2-6](?:xl|gg)|\d{1,3})(?: (?:ainda )?(?:em estoque|disponivel))?$/u.exec(normalized);
  if (/^(?:pp|p|m|g|gg|xgg|xg|xs|s|l|xl|xxl|[2-6](?:xl|gg))$/u.test(normalized)) return normalized;
  return match?.[1] ?? null;
}

const explicitSizePattern = /(?<![\p{L}\p{N}])(?:(?:no |na |de |em )?(?:tamanhos?|size|numeracao|tam\.?)|no)\s*:?\s+([2-6](?:gg|xl)|\d{1,3}|pp|xgg|xg|gg|xxl|xl|xs|p|m|g|s|l)(?![\p{L}\p{N}/-])/gu;
const sizeOptionName = /^(?:tamanho|size|numeração|numeracao)$/iu;

export function explicitCatalogSize(text: string): string | null {
  const normalized = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().slice(0, 6000);
  const sizes = [...normalized.matchAll(explicitSizePattern)];
  if (!sizes.length || new Set(sizes.map((size) => size[1])).size !== 1 ||
      /\b(?:nao|ou|entre|menos|exceto|tambem)\b/u.test(normalized)) return null;
  return sizes[0][1];
}

export function catalogVariantsInSize<T extends { options: Array<{ name: string; value: string }> }>(
  variants: T[], size: string,
): T[] {
  return variants.filter(({ options }) => options.some(({ name, value }) =>
    sizeOptionName.test(name.trim()) &&
    value.normalize("NFKC").trim().toLowerCase() === size));
}

type VariantOptions = { variantId: string; options: Array<{ name: string; value: string }> };

function optionText(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").replace(/\s+/g, " ").trim();
}

function colorText(text: string) {
  return optionText(text).replace(/\b(pret|branc|vermelh|amarel|rox|dourad|pratead)[oa]\b/gu, "$1o");
}

/** A short reply can name an offered option and optionally narrow it to a stated size. */
export function catalogOptionReplyMatches<T extends VariantOptions>(variants: T[], text: string): T[] {
  if (!text || text.length > 100) return [];
  const normalized = optionText(text);
  if (/\b(?:nao|ou|entre|exceto)\b/u.test(normalized)) return [];
  const size = explicitCatalogSize(text);
  const qualified = size ? catalogVariantsInSize(variants, size) : variants;
  const option = (size ? normalized.replace(explicitSizePattern, " ") : normalized)
    .trim().replace(/[!?.,]+$/u, "").trim()
    .replace(/(?:[, ]+)por favor$/u, "").trim()
    .replace(/^(?:eu )?(?:(?:quero|prefiro|escolho|pode ser|fico com) )?/u, "")
    .replace(/^(?:a |o )?(?:(?:na |da |de )?cor )?/u, "").trim();
  if (!option) return [];
  return qualified.filter(({ options }) => {
    const sizes = size ? [] : options.filter(({ name }) => sizeOptionName.test(name.trim()));
    return options.some(({ name, value }) => {
      if (sizeOptionName.test(name.trim())) return false;
      const normalize = /^(?:cor|color|colour)$/iu.test(name.trim()) ? colorText : optionText;
      const reply = normalize(option), label = normalize(value);
      return reply === label || sizes.some(({ value: sizeValue }) => {
        const sizeLabel = optionText(sizeValue);
        return reply === `${label} ${sizeLabel}` || reply === `${sizeLabel} ${label}`;
      });
    });
  });
}

export function selectionNeedsCatalogStockCheck(selection: CatalogVariantSelection, text: string): boolean {
  return Boolean(selection.requestedSizeConfirmed || selection.optionReplyConfirmed || catalogSizeInquiry(text));
}

export function uniqueCatalogVariantInSize<T extends { variantId: string; options: Array<{ name: string; value: string }> }>(
  product: { variantsComplete: boolean; variants: T[] }, size: string,
): T | undefined {
  if (!product.variantsComplete || new Set(product.variants.map(({ variantId }) => variantId)).size !== product.variants.length) {
    return undefined;
  }
  const matches = catalogVariantsInSize(product.variants, size);
  return matches.length === 1 ? matches[0] : undefined;
}

export function confirmsSingleCatalogVariant(text: string): boolean {
  return /^sim[.!]?$/iu.test(text.trim());
}

/** Confirms the delivered product and any exact variant that was included in its offer. */
export async function recordCatalogProductSelection(input: {
  tenantId: string; caseId: string; offerSourceId: string; customerSourceId: string;
}, db: Firestore = adminDb): Promise<{ status: "selected" | "duplicate"; selection: CatalogProductSelection }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const offerSourceId = id(input.offerSourceId, "offer_source_id");
  const customerSourceId = id(input.customerSourceId, "customer_source_id");
  if (offerSourceId === customerSourceId) throw new Error("catalog_choice_source_conflict");
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const offerEventRef = caseRef.collection("events").doc(hash(offerSourceId));
  const customerEventRef = caseRef.collection("events").doc(hash(customerSourceId));
  const decisionRef = caseRef.collection("decisions").doc(hash(offerSourceId));
  const selectionRef = caseRef.collection("catalog_selections").doc(hash(customerSourceId));
  const selectionEventRef = caseRef.collection("events").doc(hash(`catalog-selection:${customerSourceId}`));
  const variantRef = caseRef.collection("catalog_variant_selections").doc(hash(customerSourceId));
  const variantEventRef = caseRef.collection("events").doc(hash(`catalog-variant-selection:${customerSourceId}`));
  return db.runTransaction(async (tx) => {
    const [caseSnap, offerEventSnap, customerEventSnap, decisionSnap, existingSnap, selectionEventSnap] = await Promise.all([
      tx.get(caseRef), tx.get(offerEventRef), tx.get(customerEventRef), tx.get(decisionRef),
      tx.get(selectionRef), tx.get(selectionEventRef),
    ]);
    const state = caseSnap.data(), offerEvent = offerEventSnap.data(), customerEvent = customerEventSnap.data();
    const decision = decisionSnap.data() as StoredCommercialDecision | undefined;
    if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        offerEvent?.tenantId !== tenantId || offerEvent.caseId !== caseId ||
        offerEvent.sourceId !== offerSourceId || offerEvent.kind !== "specialist_result" ||
        customerEvent?.tenantId !== tenantId || customerEvent.caseId !== caseId ||
        customerEvent.sourceId !== customerSourceId || customerEvent.kind !== "customer_message" ||
        decision?.tenantId !== tenantId || decision.caseId !== caseId || decision.sourceId !== offerSourceId ||
        decision.status !== "applied" || decision.decision.outcome !== "present_catalog_candidates" ||
        !decision.resultId) throw new Error("catalog_choice_offer_unavailable");
    if (existingSnap.exists) {
      const previous = existingSnap.data() as CatalogProductSelection;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId ||
          previous.customerSourceId !== customerSourceId || previous.offerSourceId !== offerSourceId) {
        throw new Error("catalog_choice_conflict");
      }
      return { status: "duplicate" as const, selection: previous };
    }
    if (selectionEventSnap.exists || state.version !== customerEvent.version ||
        offerEvent.version >= customerEvent.version) throw new Error("stale_catalog_choice");
    const actionId = decision.resultId;
    const outboundMessageId = hash(tenantId, caseId, actionId, "outbound");
    const [taskSnap, actionSnap, outboundEventSnap, outboundMessageSnap, customerMessageSnap] = await Promise.all([
      tx.get(caseRef.collection("tasks").doc(hash(offerEvent.referenceId))),
      tx.get(caseRef.collection("actions").doc(hash(actionId))),
      tx.get(caseRef.collection("events").doc(hash(`message:${outboundMessageId}`))),
      tx.get(db.collection("messages").doc(outboundMessageId)),
      tx.get(db.collection("messages").doc(customerEvent.referenceId)),
    ]);
    const task = taskSnap.data(), action = actionSnap.data();
    const outboundEvent = outboundEventSnap.data(), outboundMessage = outboundMessageSnap.data();
    const customerMessage = customerMessageSnap.data();
    const evidence = task?.result as CatalogEvidence | undefined;
    if (task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== offerEvent.referenceId ||
        task.status !== "completed" || evidence?.source !== "shopify_live" ||
        evidence.searchState !== "candidates" || !evidence.productsComplete ||
        action?.tenantId !== tenantId || action.caseId !== caseId || action.actionId !== actionId ||
        action.kind !== "send_text" || !["accepted", "delivered"].includes(action.status) ||
        action.text !== ("text" in decision.decision ? decision.decision.text : "") ||
        outboundEvent?.kind !== "assistant_message" || outboundEvent.referenceId !== outboundMessageId ||
        outboundEvent.tenantId !== tenantId || outboundEvent.caseId !== caseId ||
        outboundEvent.version <= offerEvent.version || outboundEvent.version >= customerEvent.version ||
        outboundMessage?.tenantId !== tenantId || outboundMessage.commercialActionId !== actionId ||
        outboundMessage.text !== action.text || outboundMessage.aiGenerated !== true ||
        customerMessage?.tenantId !== tenantId || customerMessage.sender !== "client" ||
        customerMessage.chatId !== outboundMessage.chatId ||
        customerMessage.chatId !== state.primaryChatId) throw new Error("catalog_choice_evidence_invalid");
    const between = await tx.get(caseRef.collection("events")
      .where("version", ">", outboundEvent.version).where("version", "<", customerEvent.version).limit(81));
    if (between.size > 80 || between.docs.some((row) =>
      ["customer_message", "human_message", "assistant_message", "automation_message", "owner_transferred"].includes(row.data().kind))) {
      throw new Error("catalog_choice_intervening_message");
    }
    const { productIds, variantOffers } = decision.decision;
    const customerText = String(customerMessage.text || "");
    const number = productIds.length === 1 && variantOffers?.length === 1 && confirmsSingleCatalogVariant(customerText)
      ? 1 : choiceNumber(customerText, productIds.length);
    if (!number) throw new Error("catalog_choice_needs_clarification");
    const productId = productIds[number - 1];
    const product = evidence.candidates.find((item) => item.productId === productId &&
      item.status.toLowerCase() === "active");
    if (!product || new Set(productIds).size !== productIds.length) throw new Error("catalog_choice_product_mismatch");
    const offeredVariant = variantOffers?.find((entry) => entry.productId === productId);
    const requestedSize = evidence.requestedSize;
    const variant = offeredVariant && requestedSize ? uniqueCatalogVariantInSize(product, requestedSize) : undefined;
    if (offeredVariant && variant?.variantId !== offeredVariant.variantId) throw new Error("catalog_choice_variant_mismatch");
    const version = state.version + 1, now = FieldValue.serverTimestamp();
    const selection: CatalogProductSelection = { tenantId, caseId, customerSourceId, offerSourceId,
      actionId, connectionId: evidence.connectionId, productId, productName: product.name,
      sourceCheckedAt: evidence.checkedAt, variantsComplete: product.variantsComplete, ...(requestedSize ? { requestedSize } : {}),
      variants: product.variants.map((variant) => ({ variantId: variant.variantId,
        title: variant.title, options: variant.options })),
      choiceNumber: number, caseVersion: version, status: "product_selected_variant_unconfirmed", createdAt: now };
    tx.update(caseRef, { version: variant ? version + 1 : version, updatedAt: now });
    tx.create(selectionRef, selection);
    tx.create(selectionEventRef, { tenantId, caseId, sourceId: `catalog-selection:${customerSourceId}`,
      kind: "system_event", referenceId: customerSourceId, version, createdAt: now });
    if (variant) {
      const variantSelection: CatalogVariantSelection = { tenantId, caseId, customerSourceId, offerSourceId, actionId,
        productSelectionSourceId: customerSourceId, connectionId: evidence.connectionId, productId,
        variantId: variant.variantId, variantTitle: variant.title, choiceNumber: number, caseVersion: version + 1,
        status: "variant_selected_media_unverified", requestedSizeConfirmed: true, createdAt: now };
      tx.create(variantRef, variantSelection);
      tx.create(variantEventRef, { tenantId, caseId, sourceId: `catalog-variant-selection:${customerSourceId}`,
        kind: "system_event", referenceId: customerSourceId, version: version + 1, createdAt: now });
    }
    return { status: "selected" as const, selection };
  });
}

export async function getCatalogProductSelections(input: { tenantId: string; caseId: string },
  db: Firestore = adminDb): Promise<CatalogProductSelection[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const rows = await db.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("catalog_selections").limit(101).get();
  if (rows.size > 100) throw new Error("catalog_selection_limit_exceeded");
  return rows.docs.map((row) => {
    const selection = row.data();
    if (selection.tenantId !== tenantId || selection.caseId !== caseId) throw new Error("catalog_selection_scope_conflict");
    return selection as CatalogProductSelection;
  }).sort((a, b) => a.caseVersion - b.caseVersion);
}

/** A second, separate customer reply confirms the variant represented by a delivered offer. */
export async function recordCatalogVariantSelection(input: {
  tenantId: string; caseId: string; offerSourceId: string; customerSourceId: string;
}, db: Firestore = adminDb): Promise<{ status: "selected" | "duplicate"; selection: CatalogVariantSelection }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const offerSourceId = id(input.offerSourceId, "offer_source_id");
  const customerSourceId = id(input.customerSourceId, "customer_source_id");
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const decisionRef = caseRef.collection("decisions").doc(hash(offerSourceId));
  const offerEventRef = caseRef.collection("events").doc(hash(offerSourceId));
  const customerEventRef = caseRef.collection("events").doc(hash(customerSourceId));
  const selectionRef = caseRef.collection("catalog_variant_selections").doc(hash(customerSourceId));
  const selectionEventRef = caseRef.collection("events").doc(hash(`catalog-variant-selection:${customerSourceId}`));
  return db.runTransaction(async (tx) => {
    const [caseSnap, decisionSnap, offerEventSnap, customerEventSnap, existingSnap, selectionEventSnap] = await Promise.all([
      tx.get(caseRef), tx.get(decisionRef), tx.get(offerEventRef), tx.get(customerEventRef),
      tx.get(selectionRef), tx.get(selectionEventRef),
    ]);
    const state = caseSnap.data(), decision = decisionSnap.data() as StoredCommercialDecision | undefined;
    const offerEvent = offerEventSnap.data(), customerEvent = customerEventSnap.data();
    const alternativesOffer = decision?.decision.outcome === "present_catalog_alternatives";
    if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        decision?.tenantId !== tenantId || decision.caseId !== caseId || decision.sourceId !== offerSourceId ||
        decision.status !== "applied" ||
        !["present_catalog_variants", "present_catalog_alternatives"].includes(decision.decision.outcome) ||
        !decision.resultId || offerEvent?.tenantId !== tenantId || offerEvent.caseId !== caseId ||
        offerEvent.kind !== (alternativesOffer ? "specialist_result" : "customer_message") ||
        offerEvent.sourceId !== offerSourceId ||
        customerEvent?.tenantId !== tenantId || customerEvent.caseId !== caseId ||
        customerEvent.kind !== "customer_message" || customerEvent.sourceId !== customerSourceId) {
      throw new Error("catalog_variant_offer_unavailable");
    }
    if (existingSnap.exists) {
      const previous = existingSnap.data() as CatalogVariantSelection;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId ||
          previous.customerSourceId !== customerSourceId || previous.offerSourceId !== offerSourceId) {
        throw new Error("catalog_variant_choice_conflict");
      }
      return { status: "duplicate" as const, selection: previous };
    }
    if (state.version !== customerEvent.version || selectionEventSnap.exists ||
        offerEvent.version >= customerEvent.version) throw new Error("stale_catalog_variant_choice");
    const actionId = decision.resultId;
    const outboundMessageId = hash(tenantId, caseId, actionId, "outbound");
    const alternativesDecision = decision.decision.outcome === "present_catalog_alternatives" ? decision.decision : null;
    const sizeOnlyOffer = alternativesDecision?.excludedVariantId === null;
    const priorVariantSelectionSnap = alternativesDecision && !sizeOnlyOffer
      ? await tx.get(caseRef.collection("catalog_variant_selections").doc(hash(alternativesDecision.selectionSourceId))) : null;
    const priorVariantSelection = priorVariantSelectionSnap?.data() as CatalogVariantSelection | undefined;
    const productSelectionSourceId = alternativesDecision
      ? sizeOnlyOffer ? alternativesDecision.selectionSourceId : String(priorVariantSelection?.productSelectionSourceId || "")
      : decision.decision.outcome === "present_catalog_variants" ? decision.decision.productSelectionSourceId : "";
    const [productSelectionSnap, actionSnap, outboundEventSnap, outboundMessageSnap, customerMessageSnap,
      alternativesTaskSnap] = await Promise.all([
      tx.get(caseRef.collection("catalog_selections").doc(hash(productSelectionSourceId))),
      tx.get(caseRef.collection("actions").doc(hash(actionId))),
      tx.get(caseRef.collection("events").doc(hash(`message:${outboundMessageId}`))),
      tx.get(db.collection("messages").doc(outboundMessageId)),
      tx.get(db.collection("messages").doc(customerEvent.referenceId)),
      alternativesOffer && decision.decision.outcome === "present_catalog_alternatives"
        ? tx.get(caseRef.collection("tasks").doc(hash(decision.decision.taskId))) : Promise.resolve(null),
    ]);
    const productSelection = productSelectionSnap.data() as CatalogProductSelection | undefined;
    const action = actionSnap.data(), outboundEvent = outboundEventSnap.data();
    const outboundMessage = outboundMessageSnap.data(), customerMessage = customerMessageSnap.data();
    const alternativesEvidence = alternativesTaskSnap?.data()?.result as CatalogAlternativesEvidence | undefined;
    if (productSelection?.tenantId !== tenantId || productSelection.caseId !== caseId ||
        productSelection.customerSourceId !== productSelectionSourceId ||
        (!alternativesOffer && productSelection.caseVersion <= offerEvent.version) ||
        action?.tenantId !== tenantId || action.caseId !== caseId || action.actionId !== actionId ||
        action.kind !== "send_text" || !["accepted", "delivered"].includes(action.status) ||
        action.text !== ("text" in decision.decision ? decision.decision.text : "") ||
        outboundEvent?.tenantId !== tenantId || outboundEvent.caseId !== caseId ||
        outboundEvent.kind !== "assistant_message" || outboundEvent.referenceId !== outboundMessageId ||
        outboundEvent.version <= productSelection.caseVersion || outboundEvent.version >= customerEvent.version ||
        outboundMessage?.tenantId !== tenantId || outboundMessage.aiGenerated !== true ||
        outboundMessage.commercialActionId !== actionId || outboundMessage.text !== action.text ||
        customerMessage?.tenantId !== tenantId || customerMessage.sender !== "client" ||
        customerMessage.chatId !== outboundMessage.chatId || customerMessage.chatId !== state.primaryChatId) {
      throw new Error("catalog_variant_choice_evidence_invalid");
    }
    const alternativesSelection = sizeOnlyOffer ? productSelection : priorVariantSelection;
    if (alternativesDecision && (
        alternativesSelection?.tenantId !== tenantId || alternativesSelection.caseId !== caseId ||
        alternativesSelection.customerSourceId !== alternativesDecision.selectionSourceId ||
        alternativesSelection.caseVersion >= offerEvent.version ||
        alternativesEvidence?.source !== "shopify_variant_alternatives" ||
        alternativesEvidence.alternativesState !== "available" ||
        alternativesEvidence.selectionSourceId !== alternativesSelection.customerSourceId ||
        alternativesEvidence.connectionId !== alternativesSelection.connectionId ||
        alternativesEvidence.productId !== alternativesSelection.productId ||
        alternativesEvidence.productId !== alternativesDecision.productId ||
        alternativesEvidence.excludedVariantId !== alternativesDecision.excludedVariantId ||
        (sizeOnlyOffer ? !productSelection.requestedSize || productSelection.requestedSize !== alternativesEvidence.requestedSize
          : priorVariantSelection?.variantId !== alternativesEvidence.excludedVariantId))) {
      throw new Error("catalog_variant_choice_evidence_invalid");
    }
    const between = await tx.get(caseRef.collection("events")
      .where("version", ">", outboundEvent.version).where("version", "<", customerEvent.version).limit(81));
    if (between.size > 80 || between.docs.some((row) =>
      ["customer_message", "human_message", "assistant_message", "automation_message", "owner_transferred"].includes(row.data().kind))) {
      throw new Error("catalog_variant_choice_intervening_message");
    }
    const variantIds = decision.decision.outcome === "present_catalog_variants" ||
      decision.decision.outcome === "present_catalog_alternatives" ? decision.decision.variantIds : [];
    const variants = alternativesOffer ? alternativesEvidence?.alternatives ?? [] : productSelection.variants;
    const customerText = String(customerMessage.text || "");
    const size = catalogSizeInquiry(customerText);
    const offeredVariants = variants.filter(({ variantId }) => variantIds.includes(variantId));
    const optionMatches = size ? [] : catalogOptionReplyMatches(offeredVariants, customerText);
    const matched = size ? catalogVariantsInSize(offeredVariants, size) : optionMatches;
    let number = variantIds.length <= 6 ? choiceNumber(customerText, variantIds.length) : null;
    if (size || optionMatches.length) number = matched.length === 1 ? variantIds.indexOf(matched[0].variantId) + 1 : null;
    if (!number) throw new Error("catalog_variant_choice_needs_clarification");
    const variantId = variantIds[number - 1];
    const variant = alternativesOffer
      ? alternativesEvidence?.alternatives.find((item) => item.variantId === variantId)
      : productSelection.variants.find((item) => item.variantId === variantId);
    if (!variant || new Set(variantIds).size !== variantIds.length) {
      throw new Error("catalog_variant_choice_mismatch");
    }
    const version = state.version + 1, now = FieldValue.serverTimestamp();
    const selection: CatalogVariantSelection = { tenantId, caseId, customerSourceId, offerSourceId,
      productSelectionSourceId, actionId,
      connectionId: alternativesOffer ? alternativesEvidence!.connectionId : productSelection.connectionId,
      productId: alternativesOffer ? alternativesEvidence!.productId : productSelection.productId,
      variantId, variantTitle: variant.title,
      choiceNumber: number, caseVersion: version, status: "variant_selected_media_unverified", createdAt: now,
      ...(optionMatches.length === 1 ? { optionReplyConfirmed: true } : {}),
      ...(alternativesEvidence?.requestedSize ? { requestedSizeConfirmed: true } : {}) };
    tx.update(caseRef, { version, updatedAt: now });
    tx.create(selectionRef, selection);
    tx.create(selectionEventRef, { tenantId, caseId, sourceId: `catalog-variant-selection:${customerSourceId}`,
      kind: "system_event", referenceId: customerSourceId, version, createdAt: now });
    return { status: "selected" as const, selection };
  });
}

export async function getCatalogVariantSelections(input: { tenantId: string; caseId: string },
  db: Firestore = adminDb): Promise<CatalogVariantSelection[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const rows = await db.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("catalog_variant_selections").limit(101).get();
  if (rows.size > 100) throw new Error("catalog_variant_selection_limit_exceeded");
  return rows.docs.map((row) => {
    const selection = row.data();
    if (selection.tenantId !== tenantId || selection.caseId !== caseId) throw new Error("catalog_variant_selection_scope_conflict");
    return selection as CatalogVariantSelection;
  }).sort((a, b) => a.caseVersion - b.caseVersion);
}
