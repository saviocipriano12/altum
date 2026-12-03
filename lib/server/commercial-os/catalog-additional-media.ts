import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseContextEvent, CommercialCaseContext } from "./case-context";
import { catalogHandoffRole, validateCommercialDecision, type ValidatedCommercialDecision } from "./decision-contract";
import type { OperatingPlanVersion } from "./operating-plan";
import { catalogSizeInquiry, currentCatalogVariantSelection, isContextualCatalogPurchase } from "./catalog-selection";
import { commercialDecisionRef, type StoredCommercialDecision } from "./decision-store";

function normalizeRequest(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[,.!?]+/g, " ").replace(/\s+/g, " ").trim();
}

function asksForMorePhotos(text: string) {
  return /^(?:(?:voce )?(?:(?:pode |consegue )?(?:me )?(?:mandar?|enviar?|mostrar?)|tem|teria) |(?:queria|quero) ver )?(?:mais(?: uma)?|(?:as )?outras?|alguma outra|todas as) (?:fotos?|imagens?)(?: (?:de(?:le|la)|dessa (?:versao|variante|camisa)|desse (?:produto|modelo)))?(?: por favor)?$/u.test(text);
}

function asksForPhoto(text: string) {
  return /^(?:(?:voce )?(?:(?:pode |consegue )?(?:me )?(?:mandar?|enviar?|mostrar?)|tem|teria) |(?:queria|quero) ver )(?:uma |a |as )?(?:fotos?|imagem|imagens)(?: (?:de(?:le|la)|dessa (?:versao|variante|camisa)|desse (?:produto|modelo)))?(?: por favor)?$/u.test(text);
}

function asksForPrice(text: string) {
  return /^(?:quanto (?:custa|sai|fica)|qual (?:e )?o (?:preco|valor)|(?:e )?o (?:preco|valor))(?: (?:de(?:le|la)|d?essa (?:versao|variante|camisa)|d?esse (?:produto|modelo)))?(?: por favor)?$/u.test(text);
}

function asksForPickup(text: string) {
  return /^(?:e )?(?:(?:eu )?(?:posso|consigo|queria|quero) (?:retirar|buscar)|(?:da (?:pra|para)|tem como|e possivel) (?:retirar|buscar)|(?:tem|fazem|oferecem) retirada)(?: (?:essa|esta) (?:camisa|peca)| (?:esse|este) (?:produto|modelo))?(?: na loja(?: fisica)?| no local| em maos)?(?: por favor)?$/u.test(text);
}

type VariantSelection = CommercialCaseContext["catalogVariantSelections"][number];

function keepsVariantSubject(record: StoredCommercialDecision, event: CaseContextEvent, selection: VariantSelection) {
  const { decision } = record;
  if (event.kind === "customer_message") {
    return decision.outcome === "social_reply" && decision.socialIntent === "thanks" ||
      (decision.outcome === "request_purchase_link" || decision.outcome === "request_catalog_alternatives" ||
        decision.outcome === "request_specialist" &&
        (decision.taskKind === "catalog_variant_photo" || decision.taskKind === "catalog_more_variant_media")) &&
      decision.selectionSourceId === selection.customerSourceId;
  }
  const result = event.specialistResult;
  if ((result?.source !== "shopify_purchase_link" && result?.source !== "shopify_variant_alternatives" &&
      result?.source !== "shopify_variant_media") || result.connectionId !== selection.connectionId ||
      result.productId !== selection.productId || result.selectionSourceId !== selection.customerSourceId) return false;
  if (result.source === "shopify_variant_alternatives") {
    // A menu of other variants makes a follow-up ambiguous until the customer chooses one.
    return result.excludedVariantId === selection.variantId && decision.outcome === "present_catalog_stock_status";
  }
  return result.variantId === selection.variantId &&
    (result.source === "shopify_purchase_link"
      ? decision.outcome === "present_purchase_link" || decision.outcome === "present_purchase_unavailable" ||
        decision.outcome === "request_catalog_alternatives" && decision.selectionSourceId === selection.customerSourceId
      : decision.outcome === "present_catalog_media_exhausted" ||
        decision.outcome === "present_catalog_media" && decision.taskId === event.referenceId &&
        decision.productId === selection.productId && decision.variantId === selection.variantId);
}

/** Resume only across recorded turns that keep referring to the confirmed variant. */
async function hasCurrentVariantSubject(context: CommercialCaseContext, latest: CaseContextEvent,
  selection: VariantSelection, db: Firestore, requirePhoto: boolean) {
  const firstVersion = Math.max(selection.caseVersion, context.agentReturnVersion ?? 0);
  const recent = context.events.filter((event) => event.version > firstVersion && event.version < latest.version);
  const photoIndex = recent.findLastIndex((event) => event.kind === "assistant_message" && event.message?.type === "image");
  const photoEvent = recent[photoIndex];
  if (photoEvent?.lateProjection) return false;
  if (!photoEvent && (requirePhoto || selection.caseVersion <= (context.agentReturnVersion ?? 0) ||
      !context.events.some((event) => event.kind === "system_event" && event.version === selection.caseVersion &&
        event.referenceId === selection.customerSourceId && event.sourceId === `catalog-variant-selection:${selection.customerSourceId}`))) {
    return false;
  }
  const turns = recent.slice(photoIndex + 1).filter((event) => event.kind !== "system_event");
  if (turns.some((event) => event.requiresHumanReview || event.lateProjection ||
      !["customer_message", "assistant_message", "specialist_result"].includes(event.kind))) return false;
  const decisions = turns.filter((event) => event.kind !== "assistant_message");
  const refs = decisions.map(({ sourceId }) =>
    commercialDecisionRef({ tenantId: context.tenantId, caseId: context.caseId, sourceId }, db));
  if (photoEvent) refs.push(db.collection("messages").doc(photoEvent.referenceId));
  const records = refs.length ? await db.getAll(...refs) : [];
  if (photoEvent) {
    const photo = records.pop()?.data();
    if (photo?.tenantId !== context.tenantId || photo.commercialCaseId !== context.caseId || photo.source !== "commercial_os" ||
        !["sent", "delivered", "read"].includes(photo.deliveryStatus) || !photo.metaMessageId ||
        photo.catalogProductId !== selection.productId || photo.catalogVariantId !== selection.variantId) return false;
  }
  const replies = new Map<string, { text: string; afterVersion: number }>();
  for (const [index, event] of decisions.entries()) {
    const record = records[index].data() as StoredCommercialDecision | undefined;
    if (record?.tenantId !== context.tenantId || record.caseId !== context.caseId || record.sourceId !== event.sourceId ||
        record.status !== "applied" || !keepsVariantSubject(record, event, selection)) return false;
    if ("text" in record.decision && record.resultId) {
      const messageId = createHash("sha256").update(JSON.stringify([context.tenantId, context.caseId, record.resultId, "outbound"])).digest("hex");
      replies.set(messageId, { text: record.decision.text, afterVersion: event.version });
    }
  }
  return turns.every((event) => {
    if (event.kind !== "assistant_message") return true;
    const reply = replies.get(event.referenceId);
    return reply && reply.afterVersion < event.version && event.message?.text === reply.text &&
      ["sent", "delivered", "read"].includes(event.message.deliveryStatus || "");
  });
}

export async function catalogFollowupDecision(context: CommercialCaseContext, latest: CaseContextEvent,
  plan: OperatingPlanVersion, roleId: string, db: Firestore = adminDb): Promise<ValidatedCommercialDecision | null> {
  const selection = currentCatalogVariantSelection(context);
  if (!context.active || latest.requiresHumanReview) return null;
  const role = plan.roles.find((item) => item.roleId === roleId && item.assignees.some((assignee) =>
    assignee.kind === "agent" && context.owner?.kind === "agent" && assignee.id === context.owner.id));
  if (!role) return null;
  const common = { sourceId: latest.sourceId, caseVersion: context.version };
  const evidence = latest.specialistResult;
  if (latest.kind === "specialist_result" && evidence?.source === "shopify_live" && evidence.requestedSize &&
      evidence.searchState === "candidates" && role.actions.send_text !== "deny") {
    return validateCommercialDecision({ context, plan, roleId, candidate: { outcome: "present_catalog_candidates" } });
  }
  if (latest.kind === "specialist_result" && evidence?.source === "shopify_purchase_link" &&
      evidence.purchaseState === "ready" && role.actions.send_text !== "deny") {
    return validateCommercialDecision({ context, plan, roleId, candidate: { outcome: "present_purchase_link" } });
  }
  if (latest.kind === "customer_message") {
    const product = context.catalogSelections.at(-1);
    if (!selection && product?.customerSourceId === latest.sourceId && product.requestedSize &&
        product.variantsComplete && product.variants.length > 0 && role.actions.send_text !== "deny") {
      return validateCommercialDecision({ context, plan, roleId, candidate: { outcome: "present_catalog_variants" } });
    }
    const request = normalizeRequest(latest.message?.text || "");
    const buying = role.actions.send_text !== "deny" && isContextualCatalogPurchase(request);
    const morePhotos = asksForMorePhotos(request);
    const photos = selection && role.actions.send_media !== "deny" && (morePhotos || asksForPhoto(request));
    const price = selection && role.actions.send_text !== "deny" && asksForPrice(request);
    const requestedSize = selection && role.actions.send_text !== "deny" && catalogSizeInquiry(latest.message?.text || "");
    const pickup = selection && role.actions.send_text !== "deny" && asksForPickup(request);
    if (!buying && !photos && !price && !requestedSize && !pickup) return null;
    if (!pickup && !plan.roles.some((item) => item.roleId === "catalog" && item.assignees[0]?.kind === "agent")) return null;
    if (!selection || !await hasCurrentVariantSubject(context, latest, selection, db, Boolean(price))) {
      const text = buying ? "Qual produto e qual versão você quer comprar?"
        : pickup ? "De qual produto você quer verificar a retirada?"
        : photos ? `De qual produto você quer ver ${morePhotos ? "mais fotos" : "uma foto"}?`
          : requestedSize ? `De qual produto você quer conferir o tamanho ${requestedSize.toUpperCase()}?`
            : "De qual produto você quer saber o preço?";
      const lastReply = context.events.findLast((event) => event.version < latest.version && event.kind === "assistant_message");
      if (role.actions.send_text === "deny" || lastReply?.message?.text === text) return null;
      return { outcome: "clarify", promptId: "catalog_subject", text, ...common };
    }
    if (pickup) {
      const handoffRole = catalogHandoffRole(plan);
      const productName = product?.customerSourceId === selection.productSelectionSourceId &&
        product.connectionId === selection.connectionId && product.productId === selection.productId ? product.productName : "";
      const item = productName ? `${productName.slice(0, 140)} (${selection.variantTitle.slice(0, 80)})` : "o produto selecionado";
      const reason = `O cliente perguntou se pode retirar ${item}. Confirme a disponibilidade e as condições de retirada com a loja.`;
      return validateCommercialDecision({ context, plan, roleId, candidate: handoffRole
        ? { outcome: "handoff", roleId: handoffRole.roleId, reason }
        : { outcome: "wait", reason } });
    }
    if (buying) return validateCommercialDecision({ context, plan, roleId, candidate: { outcome: "request_purchase_link" },
      purchaseSubject: { customerSourceId: latest.sourceId, selectionSourceId: selection.customerSourceId } });
    if (requestedSize) return { outcome: "request_catalog_alternatives", roleId: "catalog", requestedSize,
      selectionSourceId: selection.customerSourceId, request: "Conferir na Shopify o tamanho solicitado para o produto da conversa.", ...common };
    if (price) return { outcome: "request_catalog_alternatives", roleId: "catalog",
      selectionSourceId: selection.customerSourceId, request: "Conferir o preço e o estoque da variante mostrada na Shopify.", ...common };
    return { outcome: "request_specialist", roleId: "catalog",
      taskKind: morePhotos ? "catalog_more_variant_media" : "catalog_variant_photo",
      selectionSourceId: selection.customerSourceId,
      request: morePhotos ? "Consultar outras fotos da variante mostrada." : "Consultar uma foto da variante confirmada.", ...common };
  }
  if (!selection || role.actions.send_media === "deny") return null;
  if (latest.kind === "specialist_result" && latest.specialistRoleId === "catalog" &&
      evidence?.source === "shopify_variant_media" && evidence.requestedPhoto &&
      evidence.selectionSourceId === selection.customerSourceId && evidence.connectionId === selection.connectionId &&
      evidence.productId === selection.productId && evidence.variantId === selection.variantId) {
    if (evidence.mediaState === "images") return validateCommercialDecision({
      context, plan, roleId, candidate: { outcome: "present_catalog_media" },
    });
    if (evidence.mediaState === "no_images" && role.actions.send_text !== "deny") {
      return { outcome: "present_catalog_media_exhausted", text: "Consultei a Shopify e não encontrei uma foto confirmada para essa versão.", ...common };
    }
  }
  if (latest.kind !== "specialist_result" || latest.specialistRoleId !== "catalog" ||
      evidence?.source !== "shopify_variant_media" || !evidence.additionalPhotos ||
      !evidence.variantFound || !evidence.mediaComplete || evidence.selectionSourceId !== selection.customerSourceId ||
      evidence.connectionId !== selection.connectionId || evidence.productId !== selection.productId ||
      evidence.variantId !== selection.variantId) return null;
  const caseKey = createHash("sha256").update(JSON.stringify([context.tenantId, context.caseId])).digest("hex");
  const actions = await db.collection("commercial_cases_v1").doc(caseKey).collection("actions")
    .where("catalogMediaProof.productId", "==", selection.productId).limit(501).get();
  if (actions.size > 500) return null;
  const alreadySent = new Set(actions.docs.flatMap((row) => {
    const action = row.data(), photo = action.catalogMediaProof;
    return action.tenantId === context.tenantId && action.caseId === context.caseId &&
      ["dispatching", "accepted", "delivered", "uncertain"].includes(action.status) && photo?.source === "shopify_variant_media" &&
      photo.connectionId === selection.connectionId && photo.productId === selection.productId
      ? [photo.mediaId, photo.mediaUrl] : [];
  }));
  const [image, ...remaining] = evidence.images
    .filter(({ mediaId, url }) => !alreadySent.has(mediaId) && !alreadySent.has(url)).slice(0, 10);
  if (image) return { outcome: "present_catalog_media", taskId: latest.referenceId, mediaId: image.mediaId,
    productId: selection.productId, variantId: selection.variantId,
    ...(role.actions.send_media === "execute" && remaining.length &&
      /\b(?:fotos|imagens)\b/iu.test(context.events.findLast((event) => event.kind === "customer_message")?.message?.text || "")
      ? { remainingMediaIds: remaining.map(({ mediaId }) => mediaId) } : {}), ...common };
  if (role.actions.send_text === "deny") return null;
  return { outcome: "present_catalog_media_exhausted",
    text: "Consultei a Shopify e não achei outra foto confirmada para essa versão.", ...common };
}
