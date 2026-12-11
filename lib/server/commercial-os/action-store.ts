import { createHash } from "node:crypto";
import { FieldValue, type Firestore, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { shouldApplyWhatsAppDelivery, whatsappDeliveryPatch, whatsappDeliveryStateRef,
  whatsAppEventFromState } from "@/lib/server/whatsapp-delivery-status";
import { getCommercialCase, readCommercialHandoffRecipient, transferCommercialCase, type CaseOwner, type CommercialCase } from "./case-store";
import { checkActionAuthority, operatingPlanRefs, type ActionAuthority,
  type OperatingPlanVersion } from "./operating-plan";
import { knowledgeContentHash, renderKnowledgeReply } from "./knowledge-specialist";
import { readKnowledgeFileMetadata } from "@/lib/knowledge-file";
import { commercialProviderMessageBindingRef } from "./provider-message-binding";
import { commercialProviderDispatchFenceRef } from "./provider-dispatch-fence";
import { commercialWorkflowPatch } from "./case-workflow";
import { actionMatchesCommercialOsActivation, commercialOsActivationRefs,
  isCertifiedCommercialOsExecution } from "./activation-readiness";
import { getCommercialCaseContext } from "./case-context";
import { verifyCaseHistoryReply, type CaseHistoryReplyProof } from "./case-history";
import { verifyOrderStatusReply, orderStatusPayloadHash, type OrderStatusProof } from "./order-status";
import { verifyAppointmentStatusReply, appointmentStatusPayloadHash, findAppointmentChangeTarget,
  type AppointmentChangeKind, type AppointmentStatusProof } from "./appointment-status";
import { buildCommercialHandoffPacket } from "./handoff-packet";
import { isVisibleCommercialMessage } from "./handoff-evidence";
import { prepareCommercialRepair, resolveCommercialRepair } from "./repair-queue";
import { commercialDecisionRef } from "./decision-store";
import { verifiedOfferDocument } from "./offer-specialist";
import { verifyOfferMediaSource, type OfferMediaProof } from "./offer-media-proof";
import { renderOfferFulfillmentNotice } from "./offer-fulfillment-specialist";
import { fulfillmentNoticeJobId, offerFulfillmentConfirmationDigest, offerFulfillmentConfirmationPayloadHash,
  renderOfferFulfillmentConfirmation, type OfferFulfillmentConfirmationProof }
  from "./offer-fulfillment-confirmation";
import { proposalDeliveryContentHash, proposalDeliveryPayloadHash, proposalValidityState, renderProposalDelivery,
  type ProposalDeliveryProof } from "./proposal-delivery-contract";
import { matchesProposalQuestionValidity, proposalQuestionAnswerPayloadHash, renderProposalQuestionAnswer,
  type ProposalQuestionAnswerProof } from "./proposal-question-contract";
import { catalogPhotoWorkSource, nextCatalogPhotoActionId, type CatalogPhotoSeries } from "./catalog-photo-series";
import { catalogMediaSelectionSourceId } from "./catalog-media-specialist";
import { matchesShopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import { bindCatalogTextProof, rejectUnverifiedCatalogDecision, verifyCatalogTextProof, type CatalogTextProof } from "./catalog-text-source";

export type ActionStatus = "proposed" | "dispatching" | "accepted" | "delivered" | "rejected" | "uncertain" | "failed";
export type ActionReceiptStatus = Exclude<ActionStatus, "proposed" | "dispatching">;
export type CatalogMediaActionProof = OfferMediaProof | {
  source: "shopify_variant_media"; taskId: string; selectionSourceId: string;
  connectionId: string; connectionLease?: string; productId: string; variantId: string; mediaId: string;
  mediaUrl: string; checkedAt: string; series?: CatalogPhotoSeries;
};
export type KnowledgeActionProof = { taskId: string; documentId: string; excerpt: string; contentHash: string };
export type OfferActionProof = { source: "tenant_offer_directory"; taskId: string; checkedAt: string;
  offerIds: string[]; sourceHashes: string[] };
export type PurchaseLinkActionProof = {
  source: "shopify_purchase_link"; taskId: string; selectionSourceId: string;
  connectionId: string; productId: string; variantId: string;
  purchaseState: "ready" | "unavailable";
  availability: "in_stock" | "backorder_possible" | "out_of_stock";
  purchaseUrl: string | null; checkedAt: string;
};
export type CatalogNoAlternativeHandoffProof = {
  source: "shopify_variant_alternatives";
  alternativesState: "none" | "incomplete";
  taskId: string; selectionSourceId: string; connectionId: string;
  productId: string; excludedVariantId: string | null; checkedAt: string;
  triggerSourceId: string; transferId: string; roleId: string; humanId: string; reason: string;
};
export type OfferFulfillmentHandoffProof = {
  source: "offer_fulfillment_draft";
  fulfillmentKind: "appointment" | "proposal";
  taskId: string; selectionSourceId: string; offerId: string; sourceHash: string; checkedAt: string;
  triggerSourceId: string; transferId: string; roleId: string; humanId: string; reason: string;
};
export type GenericHandoffProof = {
  triggerSourceId: string; transferId: string; roleId: string; humanId: string; reason: string;
  appointmentRequest?: AppointmentChangeKind;
};

export function renderCommercialHandoffCustomerText(contactName: unknown, companyWebsite: unknown,
  appointmentRequest?: AppointmentChangeKind): string {
  const firstName = typeof contactName === "string" ? contactName.trim().split(/\s+/)[0] : "";
  const greeting = /^[\p{L}][\p{L}\p{M}'’-]{1,29}$/u.test(firstName) && !/^(cliente|contato|whatsapp)$/iu.test(firstName)
    ? `${firstName}, vou` : "Vou";
  if (appointmentRequest) {
    const change = appointmentRequest === "cancel" ? "cancelamento" : "remarcação";
    return `${greeting} encaminhar seu pedido de ${change} para a equipe. A confirmação vem por aqui.`;
  }
  const notice = `${greeting} chamar uma pessoa da equipe para continuar seu atendimento por aqui.`;
  const website = typeof companyWebsite === "string" ? companyWebsite.trim() : "";
  if (!website || /\s/.test(website)) return notice;
  try {
    const url = new URL(website.includes("://") ? website : `https://${website}`);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) &&
        !/\.(localhost|local|internal|lan|home|test|invalid)$/i.test(url.hostname)) {
      return `${notice} Enquanto isso, você pode dar uma olhada no nosso site: ${url.origin}`;
    }
  } catch {
    // The profile may exist without a usable public website.
  }
  return notice;
}

function genericHandoffPayloadHash(text: string, proof: GenericHandoffProof) {
  return hash(text, "customer_handoff_notice", proof.triggerSourceId, proof.transferId, proof.roleId, proof.humanId, proof.reason,
    ...(proof.appointmentRequest ? [proof.appointmentRequest] : []));
}

export function catalogMediaPayloadHash(proof: CatalogMediaActionProof): string {
  if (proof.source === "tenant_offer_media") {
    return hash(proof.source, proof.offerId, proof.offerHash, proof.selectionSourceId, proof.triggerSourceId,
      proof.mediaId, proof.bucket, proof.objectPath, proof.generation, proof.mediaUrl, proof.checkedAt);
  }
  return hash(proof.source, proof.taskId, proof.selectionSourceId, proof.connectionId,
    proof.productId, proof.variantId, proof.mediaId, proof.mediaUrl, proof.checkedAt,
    ...(proof.connectionLease ? [proof.connectionLease] : []),
    ...(proof.series ? [JSON.stringify(proof.series.remainingMediaIds), proof.series.afterActionId ?? ""] : []));
}

export function purchaseLinkPayloadHash(text: string, proof: PurchaseLinkActionProof): string {
  return hash(text, proof.source, proof.taskId, proof.selectionSourceId, proof.connectionId,
    proof.productId, proof.variantId, proof.purchaseState, proof.availability,
    proof.purchaseUrl || "", proof.checkedAt);
}

export function catalogNoAlternativePayloadHash(text: string,
  proof: CatalogNoAlternativeHandoffProof): string {
  return hash(text, proof.source, proof.alternativesState, proof.taskId, proof.selectionSourceId, proof.connectionId,
    proof.productId, proof.excludedVariantId ?? "", proof.checkedAt, proof.triggerSourceId,
    proof.transferId, proof.roleId, proof.humanId, proof.reason);
}

export function offerFulfillmentHandoffPayloadHash(text: string,
  proof: OfferFulfillmentHandoffProof): string {
  return hash(text, proof.source, proof.fulfillmentKind, proof.taskId, proof.selectionSourceId,
    proof.offerId, proof.sourceHash, proof.checkedAt, proof.triggerSourceId,
    proof.transferId, proof.roleId, proof.humanId, proof.reason);
}

export function offerPayloadHash(text: string, proof: OfferActionProof): string {
  return hash(text, proof.source, proof.taskId, proof.checkedAt, ...proof.offerIds, ...proof.sourceHashes);
}

export type CommercialAction = {
  commercialActionSchema: 1;
  tenantId: string;
  caseId: string;
  actionId: string;
  kind: "send_text" | "send_media";
  targetId: string;
  targetBindingHash: string;
  payloadHash: string;
  text?: string;
  catalogMediaProof?: CatalogMediaActionProof;
  knowledgeProof?: KnowledgeActionProof;
  caseHistoryProof?: CaseHistoryReplyProof;
  orderStatusProof?: OrderStatusProof;
  appointmentStatusProof?: AppointmentStatusProof;
  offerProof?: OfferActionProof;
  purchaseLinkProof?: PurchaseLinkActionProof;
  catalogTextProof?: CatalogTextProof;
  catalogNoAlternativeHandoffProof?: CatalogNoAlternativeHandoffProof;
  offerFulfillmentHandoffProof?: OfferFulfillmentHandoffProof;
  genericHandoffProof?: GenericHandoffProof;
  offerFulfillmentConfirmationProof?: OfferFulfillmentConfirmationProof;
  proposalDeliveryProof?: ProposalDeliveryProof;
  proposalQuestionAnswerProof?: ProposalQuestionAnswerProof;
  requestedBy: CaseOwner;
  roleId: string;
  authority: ActionAuthority;
  approvalStatus?: "approved" | "rejected";
  approvalDecisionId?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  planVersionId: string;
  planRevision: number;
  activationCertificateId?: string;
  providerChannelId?: string;
  providerPhoneNumberId?: string;
  providerReference?: string;
  lastReceiptId?: string;
  chatId?: string;
  commitmentId?: string;
  caseVersion: number;
  status: ActionStatus;
  createdAt: unknown;
  updatedAt: unknown;
};

function id(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${field}`);
  return normalized;
}

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function caseHistoryPayloadHash(text: string, proof: CaseHistoryReplyProof) {
  return hash(text, proof.triggerSourceId, proof.sourceId, proof.messageId, proof.quote,
    ...(proof.related ? [proof.related.caseId, proof.related.chatId, proof.related.channel, proof.related.authority] : []),
    ...(proof.agreementDetail ? [proof.agreementDetail] : []));
}

function refs(db: Firestore, tenantId: string, caseId: string, actionId: string) {
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  return { caseRef, actionRef: caseRef.collection("actions").doc(hash(actionId)) };
}

function scopedCase(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, caseId: string): CommercialCase {
  if (!data) throw new Error("case_not_found");
  if (data.tenantId !== tenantId || data.caseId !== caseId) throw new Error("case_scope_conflict");
  return data as CommercialCase;
}

function scopedAction(data: FirebaseFirestore.DocumentData | undefined, tenantId: string, caseId: string, actionId: string): CommercialAction {
  if (!data) throw new Error("action_not_found");
  if (data.tenantId !== tenantId || data.caseId !== caseId || data.actionId !== actionId) throw new Error("action_scope_conflict");
  return data as CommercialAction;
}

function sameOwner(left: CaseOwner | null, right: CaseOwner): boolean {
  return left?.kind === right.kind && left.id === right.id;
}

export async function getCommercialAction(input: { tenantId: string; caseId: string; actionId: string },
  db: Firestore = adminDb): Promise<CommercialAction | null> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const actionId = id(input.actionId, "action_id");
  const { actionRef } = refs(db, tenantId, caseId, actionId);
  const data = (await actionRef.get()).data();
  return data ? scopedAction(data, tenantId, caseId, actionId) : null;
}

function verifiedWhatsAppTarget(caseData: FirebaseFirestore.DocumentData | undefined,
  chatData: FirebaseFirestore.DocumentData | undefined, tenantId: string, targetId: string): string {
  if (!caseData?.primaryChatId || chatData?.tenantId !== tenantId || chatData?.channel !== "whatsapp" ||
      !chatData?.channelId || !/^\d{10,15}$/.test(targetId) ||
      String(chatData.contactPhone || "").replace(/\D/g, "") !== targetId) {
    throw new Error("unverified_action_destination");
  }
  return hash(tenantId, caseData.primaryChatId, targetId, String(chatData.channelId),
    String(chatData.channelPhoneNumberId || ""));
}

async function verifyCatalogMediaAsset(tx: FirebaseFirestore.Transaction, db: Firestore,
  caseRef: FirebaseFirestore.DocumentReference, action: CommercialAction, nowMs: number) {
  const { tenantId, caseId } = action;
  const proof = action.catalogMediaProof;
  if (!proof || catalogMediaPayloadHash(proof) !== action.payloadHash) throw new Error("media_action_requires_verified_asset");
  const checkedAtMs = Date.parse(proof.checkedAt);
  if (!Number.isFinite(checkedAtMs) || checkedAtMs > nowMs + 30_000 ||
      !/^https:\/\/[^\s]+$/i.test(proof.mediaUrl)) throw new Error("stale_media_asset_proof");
  if (proof.source === "tenant_offer_media") {
    return verifyOfferMediaSource(tx, db, caseRef, { tenantId, caseId, proof });
  }
  if (nowMs - checkedAtMs > 5 * 60_000) throw new Error("stale_media_asset_proof");
  const [taskDoc, selectionDoc, connectionDoc] = await tx.getAll(
    caseRef.collection("tasks").doc(hash(proof.taskId)),
    caseRef.collection("catalog_variant_selections").doc(hash(proof.selectionSourceId)),
    db.collection("ecommerce_connections").doc(proof.connectionId),
  );
  const task = taskDoc.data(), evidence = task?.result, selection = selectionDoc.data(), connection = connectionDoc.data();
  const additionalPhotos = task?.taskKind === "catalog_more_variant_media";
  const requestedPhoto = task?.taskKind === "catalog_variant_photo";
  if (task?.tenantId !== tenantId || task.caseId !== caseId || task.status !== "completed" ||
      task.taskId !== proof.taskId || catalogMediaSelectionSourceId(task) !== proof.selectionSourceId ||
      evidence?.source !== "shopify_variant_media" || evidence.mediaState !== "images" ||
      additionalPhotos !== (evidence.additionalPhotos === true) ||
      requestedPhoto !== (evidence.requestedPhoto === true) ||
      !evidence.mediaComplete || !evidence.variantFound ||
      evidence.connectionId !== proof.connectionId || evidence.connectionLease !== proof.connectionLease ||
      evidence.productId !== proof.productId ||
      evidence.variantId !== proof.variantId || evidence.checkedAt !== proof.checkedAt ||
      !evidence.images?.some((item: { mediaId: string; url: string }) => item.mediaId === proof.mediaId && item.url === proof.mediaUrl) ||
      selection?.tenantId !== tenantId || selection.caseId !== caseId ||
      selection.customerSourceId !== proof.selectionSourceId || selection.connectionId !== proof.connectionId ||
      selection.productId !== proof.productId || selection.variantId !== proof.variantId ||
      !matchesShopifyConnectionLease(proof.connectionId, tenantId, connection, proof.connectionLease)) {
    throw new Error("stale_media_asset_proof");
  }
  if (!proof.series) return;
  const { remainingMediaIds, afterActionId } = proof.series;
  const seriesIds = [proof.mediaId, ...remainingMediaIds];
  if (!additionalPhotos || action.authority !== "execute" || seriesIds.length > 10 ||
      new Set(seriesIds).size !== seriesIds.length ||
      seriesIds.some((mediaId) => !evidence.images.some((item: { mediaId: string }) => item.mediaId === mediaId))) {
    throw new Error("invalid_catalog_photo_series");
  }
  if (!afterActionId) {
    if (!remainingMediaIds.length || task.completedCaseVersion !== action.caseVersion - 1) {
      throw new Error("invalid_catalog_photo_series");
    }
    return;
  }
  const messageId = hash(tenantId, caseId, afterActionId, "outbound");
  const [previousDoc, eventDoc] = await tx.getAll(
    caseRef.collection("actions").doc(hash(afterActionId)),
    caseRef.collection("events").doc(hash("message:" + messageId)),
  );
  const previous = scopedAction(previousDoc.data(), tenantId, caseId, afterActionId);
  const previousProof = previous.catalogMediaProof, event = eventDoc.data();
  if (previousProof?.source !== "shopify_variant_media" || !previousProof.series ||
      previousProof.taskId !== proof.taskId || previousProof.selectionSourceId !== proof.selectionSourceId ||
      previousProof.checkedAt !== proof.checkedAt || previousProof.connectionLease !== proof.connectionLease ||
      previous.kind !== "send_media" ||
      !["accepted", "delivered"].includes(previous.status) || !previous.providerReference ||
      JSON.stringify(previousProof.series.remainingMediaIds) !== JSON.stringify(seriesIds) ||
      action.actionId !== nextCatalogPhotoActionId(afterActionId, proof.mediaId) ||
      !sameOwner(previous.requestedBy, action.requestedBy) || previous.roleId !== action.roleId ||
      previous.targetBindingHash !== action.targetBindingHash || previous.planVersionId !== action.planVersionId ||
      previous.planRevision !== action.planRevision || previous.activationCertificateId !== action.activationCertificateId ||
      event?.tenantId !== tenantId || event.caseId !== caseId || event.kind !== "assistant_message" ||
      event.referenceId !== messageId || event.version !== previous.caseVersion + 1 ||
      action.caseVersion !== event.version + 1) {
    throw new Error("stale_catalog_photo_series");
  }
}

async function verifyCatalogTextAction(tx: FirebaseFirestore.Transaction, db: Firestore,
  caseRef: FirebaseFirestore.DocumentReference, action: CommercialAction, nowMs: number) {
  const { tenantId, caseId, actionId, catalogTextProof, purchaseLinkProof, catalogNoAlternativeHandoffProof } = action;
  if (!catalogTextProof) {
    if (purchaseLinkProof || catalogNoAlternativeHandoffProof) throw new Error("catalog_text_proof_required");
    return;
  }
  if (action.kind !== "send_text") throw new Error("invalid_catalog_text_proof");
  const proofError = purchaseLinkProof ? "stale_purchase_link_proof"
    : catalogNoAlternativeHandoffProof ? "stale_catalog_handoff_proof" : "stale_catalog_text_proof";
  const result = await verifyCatalogTextProof(tx, db, caseRef, {
    tenantId, caseId, actionId, version: action.caseVersion - 1, proof: catalogTextProof, nowMs,
  }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "stale_catalog_text_proof") throw new Error(proofError);
    throw error;
  });
  const documented = purchaseLinkProof ?? catalogNoAlternativeHandoffProof;
  if (documented && (documented.taskId !== catalogTextProof.taskId || documented.source !== result.source ||
      documented.connectionId !== result.connectionId || documented.checkedAt !== result.checkedAt ||
      documented.selectionSourceId !== result.selectionSourceId ||
      documented.productId !== result.productId)) throw new Error(proofError);
  if (purchaseLinkProof && (result.source !== "shopify_purchase_link" ||
      result.variantId !== purchaseLinkProof.variantId || result.purchaseState !== purchaseLinkProof.purchaseState ||
      result.availability !== purchaseLinkProof.availability || result.purchaseUrl !== purchaseLinkProof.purchaseUrl ||
      purchaseLinkProof.purchaseState === "ready" && (!result.purchaseUrl || !action.text?.includes(result.purchaseUrl)))) {
    throw new Error(proofError);
  }
  if (catalogNoAlternativeHandoffProof && (result.source !== "shopify_variant_alternatives" ||
      result.alternativesState !== catalogNoAlternativeHandoffProof.alternativesState || result.alternatives.length !== 0 ||
      result.excludedVariantId !== catalogNoAlternativeHandoffProof.excludedVariantId ||
      catalogNoAlternativeHandoffProof.triggerSourceId !== `task-result:${catalogTextProof.taskId}`)) {
    throw new Error(proofError);
  }
}

/** Revalidate the reservation after resolving the channel and before calling the provider. */
export async function verifyCommercialDispatch(action: CommercialAction & { dispatchCertificateId: string },
  chatId: string, nowMs: number, db: Firestore = adminDb) {
  const { tenantId, caseId, actionId } = action;
  const { caseRef, actionRef } = refs(db, tenantId, caseId, actionId);
  await db.runTransaction(async (tx) => {
    const [caseDoc, actionDoc, chatDoc, fenceDoc, settingsDoc, planDoc, activationDoc] = await tx.getAll(
      caseRef, actionRef, db.collection("chats").doc(chatId), commercialProviderDispatchFenceRef({ tenantId, chatId }, db),
      db.collection("tenant_settings").doc(tenantId), operatingPlanRefs(db, tenantId).headRef,
      commercialOsActivationRefs(db, tenantId).headRef,
    );
    const caseData = caseDoc.data(), state = scopedCase(caseData, tenantId, caseId);
    const stored = scopedAction(actionDoc.data(), tenantId, caseId, actionId);
    const fence = fenceDoc.data(), activation = activationDoc.data();
    if (!isCertifiedCommercialOsExecution({ settings: settingsDoc.data(), planHead: planDoc.data(), activation }) ||
        activation?.tenantId !== tenantId || activation.certificateId !== action.dispatchCertificateId ||
        activation.planVersionId !== action.planVersionId || activation.planRevision !== action.planRevision ||
        !actionMatchesCommercialOsActivation(action, activation)) {
      throw new Error("stale_action_activation");
    }
    if (caseData?.primaryChatId !== chatId || caseData.routeActive === false || state.version !== action.caseVersion ||
        !sameOwner(state.owner, action.requestedBy) || stored.status !== "dispatching" || stored.kind !== action.kind ||
        stored.payloadHash !== action.payloadHash || stored.caseVersion !== action.caseVersion || stored.text !== action.text ||
        stored.targetId !== action.targetId || stored.targetBindingHash !== action.targetBindingHash ||
        fence?.tenantId !== tenantId || fence.caseId !== caseId || fence.chatId !== chatId || fence.actionId !== actionId ||
        fence.status !== "dispatching" || !Number.isSafeInteger(fence.expiresAtMs) || fence.expiresAtMs <= nowMs) {
      throw new Error("stale_action_authority");
    }
    if (verifiedWhatsAppTarget(caseData, chatDoc.data(), tenantId, action.targetId) !== action.targetBindingHash) {
      throw new Error("stale_action_destination");
    }
    if (action.kind === "send_media") await verifyCatalogMediaAsset(tx, db, caseRef, action, nowMs);
    await verifyCatalogTextAction(tx, db, caseRef, action, nowMs);
    await verifyProposalTextSources(tx, db, action, nowMs);
    if (action.offerFulfillmentConfirmationProof) await validateOfferFulfillmentConfirmationProof(tx, db, {
      tenantId, caseId, chat: chatDoc, requestedBy: action.requestedBy, text: action.text as string,
      proof: action.offerFulfillmentConfirmationProof,
    });
    if (action.orderStatusProof) await verifyOrderStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, proof: action.orderStatusProof, text: action.text });
    if (action.appointmentStatusProof) await verifyAppointmentStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, proof: action.appointmentStatusProof, text: action.text });
    if (action.caseHistoryProof) await verifyCaseHistoryReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, agentReturnVersion: state.agentReturn?.caseVersion,
      proof: action.caseHistoryProof, text: action.text });
  }, { readOnly: true });
}

async function verifyGenericHandoff(tx: FirebaseFirestore.Transaction, db: Firestore, input: {
  tenantId: string; caseId: string; actionId: string; caseVersion: number; text?: string; roleId: string;
  requestedBy: CaseOwner; plan: OperatingPlanVersion; planRevision: number; proof: GenericHandoffProof;
  chat: FirebaseFirestore.DocumentData; companyWebsite?: unknown;
}) {
  const { tenantId, caseId, proof, plan } = input;
  const sourceId = id(proof.triggerSourceId, "trigger_source_id");
  const humanId = id(proof.humanId, "handoff_human_id");
  const stored = (await tx.get(commercialDecisionRef({ tenantId, caseId, sourceId }, db))).data();
  if (input.text !== renderCommercialHandoffCustomerText(input.chat.contactName, input.companyWebsite, proof.appointmentRequest) ||
      input.actionId !== `decision-${hash(sourceId)}` ||
      proof.transferId !== `handoff-${input.actionId}` || input.requestedBy.kind !== "agent" ||
      !stored || stored.tenantId !== tenantId || stored.caseId !== caseId || stored.sourceId !== sourceId ||
      !["selected", "applied"].includes(stored.status) || stored.caseVersion !== input.caseVersion ||
      stored.planVersionId !== plan.versionId || stored.planRevision !== input.planRevision ||
      stored.roleId !== input.roleId || !sameOwner(stored.owner, input.requestedBy) ||
      stored.decision?.outcome !== "handoff" || stored.decision.humanId !== humanId ||
      stored.decision.roleId !== proof.roleId || stored.decision.reason !== proof.reason ||
      stored.decision.appointmentRequest !== proof.appointmentRequest ||
      !plan.roles.some((role) => role.roleId === proof.roleId &&
        role.assignees.some((person) => person.kind === "human" && person.id === humanId))) {
    throw new Error("stale_generic_handoff_proof");
  }
  if (input.chat.isGroup === true || (input.chat.assignedTo || input.chat.ownerId) &&
      (input.chat.assignedTo || input.chat.ownerId) !== humanId) throw new Error("handoff_conversation_conflict");
  await readCommercialHandoffRecipient(tx, db, tenantId, humanId, input.chat);
}

async function validateOfferFulfillmentConfirmationProof(tx: FirebaseFirestore.Transaction, db: Firestore,
  input: { tenantId: string; caseId: string; requestedBy: CaseOwner; text: string;
    chat: FirebaseFirestore.DocumentSnapshot; proof: OfferFulfillmentConfirmationProof }) {
  const { tenantId, caseId, requestedBy, text, proof } = input;
  const change = proof.appointmentChange;
  if (requestedBy.kind !== "human" || proof.source !== "offer_fulfillment_application" ||
      proof.fulfillmentKind !== proof.application.kind || !/^[a-f0-9]{64}$/.test(proof.sourceHash) ||
      (change && (proof.application.kind !== "appointment" || !["rescheduled", "canceled"].includes(change.kind) ||
        !Number.isSafeInteger(change.version) || change.version < 2 ||
        !/^\d{10,15}$/.test(change.destination?.phone || "") ||
        change.destination.phone !== String(input.chat.get("contactPhone") || "").replace(/\D/g, "") ||
        change.destination.channelId !== input.chat.get("channelId"))) ||
      !/^[a-f0-9]{64}$/.test(proof.applicationHash) || text !== renderOfferFulfillmentConfirmation(proof)) {
    throw new Error("invalid_offer_fulfillment_confirmation_proof");
  }
  id(proof.taskId, "task_id"); id(proof.reviewId, "review_id"); id(proof.offerId, "offer_id");
  id(proof.applicationRecordId, "application_record_id");
  const reviewRef = db.collection("commercial_os_fulfillment_reviews_v1").doc(proof.reviewId);
  const taskRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId))
    .collection("tasks").doc(hash(proof.taskId));
  const applicationRef = db.collection(proof.fulfillmentKind === "appointment" ? "appointments" : "orcamentos")
    .doc(proof.applicationRecordId);
  const [reviewSnap, taskSnap, offerSnap, applicationSnap] = await Promise.all([
    tx.get(reviewRef), tx.get(taskRef), tx.get(db.collection("kb_docs").doc(proof.offerId)),
    tx.get(applicationRef),
  ]);
  const review = reviewSnap.data(), task = taskSnap.data(), application = applicationSnap.data();
  const offer = offerSnap.exists && verifiedOfferDocument(offerSnap.id, offerSnap.data()!, tenantId);
  const expectedRecordId = proof.fulfillmentKind === "appointment"
    ? review?.application?.appointmentId : review?.application?.proposalId;
  if (review?.tenantId !== tenantId || review.caseId !== caseId || review.taskId !== proof.taskId ||
      review.reviewId !== proof.reviewId || review.status !== "applied" ||
      (!change && review.reviewedBy !== requestedBy.id) || review.fulfillmentKind !== proof.fulfillmentKind ||
      review.chatId !== input.chat.id || input.chat.get("tenantId") !== tenantId ||
      !review.leadId || input.chat.get("leadId") !== review.leadId || application?.leadId !== review.leadId ||
      review.offerId !== proof.offerId || review.offerName !== proof.offerName ||
      review.sourceHash !== proof.sourceHash || expectedRecordId !== proof.applicationRecordId ||
      task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== proof.taskId ||
      task.status !== "completed" || task.fulfillmentReviewStatus !== "applied" ||
      task.fulfillmentNoticeJobId !== `fulfillment_notice_${hash(tenantId, caseId, proof.taskId)}` ||
      !offer || offer.sourceHash !== proof.sourceHash || application?.tenantId !== tenantId ||
      application.source !== "commercial_os" || application.commercialOsReviewId !== proof.reviewId ||
      application.commercialCaseId !== caseId || application.commercialTaskId !== proof.taskId ||
      application.commercialOfferId !== proof.offerId ||
      application.commercialOfferSourceHash !== proof.sourceHash) {
    throw new Error("stale_offer_fulfillment_confirmation_proof");
  }
  let applicationHash: string;
  if (proof.application.kind === "appointment") {
    const lead = await tx.get(db.collection("leads").doc(id(review.leadId, "lead_id")));
    if (lead.get("tenantId") !== tenantId || lead.get("deletedAt") || lead.get("archivedAt") || !lead.createTime ||
        !application.sourceLeadGeneration?.isEqual?.(lead.createTime) || !reviewSnap.createTime ||
        !application.commercialOsReviewGeneration?.isEqual?.(reviewSnap.createTime)) {
      throw new Error("stale_offer_fulfillment_confirmation_proof");
    }
    if (change?.version !== application.commercialAppointmentScheduleVersion) {
      throw new Error("appointment_notice_superseded");
    }
    const status = change?.kind === "canceled" ? "canceled" : "scheduled";
    if (application.startAt !== proof.application.startAt || application.endAt !== proof.application.endAt ||
        (application.status === "confirmed" ? "scheduled" : application.status) !== status ||
        (!change && (review.application?.startAt !== proof.application.startAt ||
          review.application?.endAt !== proof.application.endAt))) {
      throw new Error("stale_offer_fulfillment_confirmation_proof");
    }
    if (change) {
      const jobRef = db.collection("commercial_os_fulfillment_notice_jobs_v1")
        .doc(fulfillmentNoticeJobId(tenantId, caseId, proof.taskId, change.version));
      const job = (await tx.get(jobRef)).data();
      if (job?.jobId !== jobRef.id || job.tenantId !== tenantId || job.caseId !== caseId ||
          job.taskId !== proof.taskId || job.reviewId !== proof.reviewId || job.chatId !== input.chat.id ||
          job.leadId !== review.leadId || job.reviewerId !== requestedBy.id || !job.proof ||
          !["processing", "awaiting_approval"].includes(job.status) ||
          offerFulfillmentConfirmationPayloadHash(job.text, job.proof) !== offerFulfillmentConfirmationPayloadHash(text, proof)) {
        throw new Error("stale_offer_fulfillment_confirmation_proof");
      }
      await assertTransactionalTenantAuthority(tx, { tenantId, userId: requestedBy.id,
        capability: "respond_inbox", module: "inbox" });
      applicationHash = offerFulfillmentConfirmationDigest("appointment_change", tenantId, applicationSnap.id,
        change.kind, change.version, application.startAt, application.endAt, proof.application.timeZone);
    } else {
      applicationHash = offerFulfillmentConfirmationDigest("appointment", tenantId, applicationSnap.id,
        application.startAt, application.endAt, status, application.title, application.source,
        application.commercialOsReviewId, application.commercialCaseId, application.commercialTaskId,
        application.commercialOfferId, application.commercialOfferSourceHash);
    }
  } else {
    const totalValue = Number(application.valorTotal);
    const validUntil = typeof application.validade === "string" && application.validade ? application.validade : null;
    const summaryHash = offerFulfillmentConfirmationDigest(String(application.resumo || ""));
    if (application.status !== "Rascunho" || totalValue !== proof.application.totalValue ||
        validUntil !== proof.application.validUntil || summaryHash !== proof.application.summaryHash ||
        review.application?.proposalStatus !== "Rascunho" ||
        Number(review.application?.totalValue) !== proof.application.totalValue ||
        (review.application?.validUntil || null) !== proof.application.validUntil) {
      throw new Error("stale_offer_fulfillment_confirmation_proof");
    }
    applicationHash = offerFulfillmentConfirmationDigest("proposal", tenantId, applicationSnap.id,
      application.status, totalValue, validUntil, summaryHash, application.source,
      application.commercialOsReviewId, application.commercialCaseId, application.commercialTaskId,
      application.commercialOfferId, application.commercialOfferSourceHash);
  }
  if (applicationHash !== proof.applicationHash) {
    throw new Error("stale_offer_fulfillment_confirmation_proof");
  }
}

async function validateProposalDeliveryProof(tx: FirebaseFirestore.Transaction, db: Firestore,
  input: { tenantId: string; caseId: string; requestedBy: CaseOwner; text: string;
    proof: ProposalDeliveryProof }) {
  const { tenantId, caseId, requestedBy, text, proof } = input;
  if (requestedBy.kind !== "human" || proof.source !== "commercial_os_proposal_delivery" ||
      requestedBy.id !== proof.approvedBy || !/^[a-f0-9]{64}$/.test(proof.offerSourceHash) ||
      !/^[a-f0-9]{64}$/.test(proof.contentHash) ||
      proposalDeliveryContentHash(proof.content) !== proof.contentHash ||
      text !== renderProposalDelivery(proof)) throw new Error("invalid_proposal_delivery_proof");
  id(proof.proposalId, "proposal_id"); id(proof.approvalId, "proposal_delivery_approval_id");
  id(proof.jobId, "proposal_delivery_job_id"); id(proof.taskId, "task_id");
  id(proof.fulfillmentReviewId, "fulfillment_review_id"); id(proof.offerId, "offer_id");
  if (proof.revision) {
    if (proof.revision.kind !== "counterproposal") throw new Error("invalid_proposal_delivery_proof");
    id(proof.revision.negotiationReviewId, "negotiation_review_id");
    id(proof.revision.baseProposalId, "base_proposal_id"); id(proof.revision.responseId, "response_id");
  }
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const [proposalSnap, approvalSnap, jobSnap, reviewSnap, taskSnap, caseSnap, negotiationSnap, baseProposalSnap,
    negotiationResponseSnap] = await Promise.all([
    tx.get(db.collection("orcamentos").doc(proof.proposalId)),
    tx.get(db.collection("commercial_os_proposal_delivery_approvals_v1").doc(proof.approvalId)),
    tx.get(db.collection("commercial_os_proposal_delivery_jobs_v1").doc(proof.jobId)),
    tx.get(db.collection("commercial_os_fulfillment_reviews_v1").doc(proof.fulfillmentReviewId)),
    tx.get(caseRef.collection("tasks").doc(hash(proof.taskId))),
    proof.revision ? tx.get(caseRef) : Promise.resolve(null),
    proof.revision ? tx.get(db.collection("commercial_os_proposal_negotiation_reviews_v1")
      .doc(proof.revision.negotiationReviewId)) : Promise.resolve(null),
    proof.revision ? tx.get(db.collection("orcamentos").doc(proof.revision.baseProposalId)) : Promise.resolve(null),
    proof.revision ? tx.get(db.collection("commercial_os_proposal_responses_v1")
      .doc(proof.revision.responseId)) : Promise.resolve(null),
  ]);
  const proposal = proposalSnap.data(), approval = approvalSnap.data(), job = jobSnap.data();
  const review = reviewSnap.data(), task = taskSnap.data(), delivery = proposal?.commercialDelivery;
  const negotiation = negotiationSnap?.data(), baseProposal = baseProposalSnap?.data();
  const negotiationResponse = negotiationResponseSnap?.data();
  const activeProposal = caseSnap?.data()?.activeProposal;
  const revisionValid = !proof.revision ? review?.application?.proposalId === proof.proposalId :
    proposal?.commercialRevision?.schema === 1 && proposal.commercialRevision.kind === "counterproposal" &&
    proposal.commercialRevision.negotiationReviewId === proof.revision.negotiationReviewId &&
    proposal.commercialRevision.baseProposalId === proof.revision.baseProposalId &&
    proposal.commercialRevision.responseId === proof.revision.responseId &&
    proposal.commercialRevision.draftContentHash === proof.contentHash &&
    (review?.application?.proposalId === proof.revision.baseProposalId ||
      baseProposal?.commercialRevision?.kind === "counterproposal") &&
    negotiation?.tenantId === tenantId && negotiation.status === "draft_created" &&
    negotiation.caseId === caseId &&
    negotiation.draftProposalId === proof.proposalId && negotiation.proposalId === proof.revision.baseProposalId &&
    negotiation.responseId === proof.revision.responseId && negotiation.draftContentHash === proof.contentHash &&
    baseProposal?.tenantId === tenantId && baseProposal.status === "Enviado" &&
    baseProposal.commercialCaseId === caseId && baseProposal.commercialOsReviewId === proof.fulfillmentReviewId &&
    baseProposal.commercialTaskId === proof.taskId &&
    baseProposal.commercialDelivery?.contentHash === negotiation.proposalContentHash &&
    activeProposal?.proposalId === proof.revision.baseProposalId &&
    activeProposal?.responseId === proof.revision.responseId &&
    negotiationResponse?.tenantId === tenantId && negotiationResponse.caseId === caseId &&
    negotiationResponse.proposalId === proof.revision.baseProposalId && negotiationResponse.status === "reviewed" &&
    negotiationResponse.humanReview?.classification === "negotiate";
  const currentContent = { title: String(proposal?.titulo || "").trim().slice(0, 180),
    summary: String(proposal?.resumo || "").trim().slice(0, 4000),
    totalValue: Number(proposal?.valorTotal),
    validUntil: typeof proposal?.validade === "string" && proposal.validade.trim()
      ? proposal.validade.trim().slice(0, 10) : null };
  if (proposal?.tenantId !== tenantId || proposal.source !== "commercial_os" ||
      proposal.commercialCaseId !== caseId || proposal.commercialTaskId !== proof.taskId ||
      proposal.commercialOsReviewId !== proof.fulfillmentReviewId ||
      proposal.commercialOfferId !== proof.offerId ||
      proposal.commercialOfferSourceHash !== proof.offerSourceHash || proposal.status !== "Rascunho" ||
      !["approved_for_delivery", "sending"].includes(delivery?.state) ||
      delivery.approvalId !== proof.approvalId || delivery.jobId !== proof.jobId ||
      delivery.contentHash !== proof.contentHash || proposalDeliveryContentHash(currentContent) !== proof.contentHash ||
      JSON.stringify(currentContent) !== JSON.stringify(proof.content) ||
      approval?.commercialProposalDeliveryApprovalSchema !== 1 || approval.tenantId !== tenantId ||
      approval.proposalId !== proof.proposalId || approval.approvalId !== proof.approvalId ||
      approval.jobId !== proof.jobId || approval.caseId !== caseId || approval.reviewerId !== proof.approvedBy ||
      approval.status !== "approved" || approval.contentHash !== proof.contentHash ||
      JSON.stringify(approval.proof) !== JSON.stringify(proof) || approval.deliveryText !== text ||
      job?.commercialProposalDeliveryJobSchema !== 1 || job.tenantId !== tenantId ||
      job.proposalId !== proof.proposalId || job.approvalId !== proof.approvalId || job.jobId !== proof.jobId ||
      job.caseId !== caseId || job.taskId !== proof.taskId || job.reviewerId !== proof.approvedBy ||
      !["processing", "awaiting_approval"].includes(job.status) ||
      JSON.stringify(job.proof) !== JSON.stringify(proof) || job.text !== text ||
      review?.tenantId !== tenantId || review.caseId !== caseId || review.taskId !== proof.taskId ||
      review.reviewId !== proof.fulfillmentReviewId || review.status !== "applied" || !revisionValid ||
      review.offerId !== proof.offerId ||
      review.sourceHash !== proof.offerSourceHash || task?.tenantId !== tenantId ||
      task.caseId !== caseId || task.taskId !== proof.taskId || task.fulfillmentReviewStatus !== "applied") {
    throw new Error("stale_proposal_delivery_proof");
  }
  await assertTransactionalTenantAuthority(tx, { tenantId, userId: requestedBy.id,
    capability: "manage_commercial", module: "crm" });
}

async function validateProposalQuestionAnswerProof(tx: FirebaseFirestore.Transaction, db: Firestore,
  input: { tenantId: string; caseId: string; requestedBy: CaseOwner; text: string;
    proof: ProposalQuestionAnswerProof }) {
  const { tenantId, caseId, requestedBy, text, proof } = input;
  if (requestedBy.kind !== "human" || requestedBy.id !== proof.approvedBy ||
      proof.source !== "commercial_os_proposal_answer" || text !== renderProposalQuestionAnswer(proof) ||
      !/^[a-f0-9]{64}$/.test(proof.proposalContentHash)) {
    throw new Error("invalid_proposal_question_answer_proof");
  }
  id(proof.answerReviewId, "proposal_question_review_id"); id(proof.responseId, "response_id");
  id(proof.proposalId, "proposal_id"); id(proof.approvalId, "proposal_approval_id");
  id(proof.proposalMessageId, "proposal_message_id"); id(proof.customerMessageId, "customer_message_id");
  id(proof.customerSourceId, "customer_source_id");
  const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
  const [caseSnap, reviewSnap, responseSnap, proposalSnap, approvalSnap, jobSnap, outboundSnap, inboundSnap] = await Promise.all([
    tx.get(caseRef), tx.get(db.collection("commercial_os_proposal_question_reviews_v1")
      .doc(proof.answerReviewId)),
    tx.get(db.collection("commercial_os_proposal_responses_v1").doc(proof.responseId)),
    tx.get(db.collection("orcamentos").doc(proof.proposalId)),
    tx.get(db.collection("commercial_os_proposal_delivery_approvals_v1").doc(proof.approvalId)),
    tx.get(db.collection("commercial_os_proposal_question_jobs_v1").doc(proof.answerReviewId)),
    tx.get(db.collection("messages").doc(proof.proposalMessageId)),
    tx.get(db.collection("messages").doc(proof.customerMessageId)),
  ]);
  const state = caseSnap.data(), review = reviewSnap.data(), response = responseSnap.data();
  const proposal = proposalSnap.data(), approval = approvalSnap.data(), job = jobSnap.data();
  const outbound = outboundSnap.data(), inbound = inboundSnap.data();
  const payload = proposalQuestionAnswerPayloadHash(text, proof);
  const currentContent = { title: String(proposal?.titulo || "").trim().slice(0, 180),
    summary: String(proposal?.resumo || "").trim().slice(0, 4000), totalValue: Number(proposal?.valorTotal),
    validUntil: typeof proposal?.validade === "string" && proposal.validade.trim()
      ? proposal.validade.trim().slice(0, 10) : null };
  if (state?.tenantId !== tenantId || state.caseId !== caseId ||
      state.activeProposal?.proposalId !== proof.proposalId ||
      state.activeProposal?.approvalId !== proof.approvalId ||
      state.activeProposal?.messageId !== proof.proposalMessageId ||
      state.activeProposal?.responseId !== proof.responseId ||
      review?.tenantId !== tenantId || review.caseId !== caseId ||
      review.answerReviewId !== proof.answerReviewId || review.responseId !== proof.responseId ||
      review.proposalId !== proof.proposalId || review.status !== "approved_for_send" ||
      review.approvedBy !== proof.approvedBy || review.answerText !== text ||
      review.answerHash !== payload ||
      response?.tenantId !== tenantId || response.caseId !== caseId || response.status !== "reviewed" ||
      response.proposalId !== proof.proposalId || response.approvalId !== proof.approvalId ||
      response.proposalMessageId !== proof.proposalMessageId ||
      response.customerMessageId !== proof.customerMessageId ||
      response.customerSourceId !== proof.customerSourceId ||
      response.proposalContentHash !== proof.proposalContentHash ||
      response.humanReview?.classification !== "question" ||
      proposal?.tenantId !== tenantId || proposal.commercialCaseId !== caseId || proposal.status !== "Enviado" ||
      proposal.commercialDelivery?.approvalId !== proof.approvalId ||
      proposal.commercialDelivery?.messageId !== proof.proposalMessageId ||
      proposal.commercialDelivery?.contentHash !== proof.proposalContentHash ||
      proposalDeliveryContentHash(currentContent) !== proof.proposalContentHash ||
      proposalDeliveryContentHash(proof.content) !== proof.proposalContentHash ||
      approval?.tenantId !== tenantId || approval.proposalId !== proof.proposalId ||
      approval.caseId !== caseId || approval.status !== "approved" ||
      approval.approvalId !== proof.approvalId || approval.contentHash !== proof.proposalContentHash ||
      !isVisibleCommercialMessage(outbound) || outbound.tenantId !== tenantId || outbound.chatId !== state.primaryChatId ||
      outbound.commercialActionId !== state.activeProposal.actionId || outbound.text !== approval.deliveryText ||
      outbound.text !== renderProposalDelivery(approval.proof) ||
      !isVisibleCommercialMessage(inbound) || inbound.tenantId !== tenantId ||
      inbound.chatId !== state.primaryChatId || inbound.sender !== "client" ||
      typeof inbound.text !== "string" || inbound.text.trim().slice(0, 6000) !== response.customerMessage ||
      job?.tenantId !== tenantId || job.caseId !== caseId || job.answerReviewId !== proof.answerReviewId ||
      !["processing", "awaiting_approval"].includes(job.status) || job.text !== text ||
      proposalQuestionAnswerPayloadHash(text, job.proof) !== payload) {
    throw new Error("stale_proposal_question_answer_proof");
  }
  await assertTransactionalTenantAuthority(tx, { tenantId, userId: requestedBy.id,
    capability: "respond_inbox", module: "inbox" });
}

async function verifyProposalTextSources(tx: FirebaseFirestore.Transaction, db: Firestore,
  action: Pick<CommercialAction, "tenantId" | "caseId" | "requestedBy" | "text" |
    "proposalDeliveryProof" | "proposalQuestionAnswerProof">, nowMs = Date.now()) {
  const { tenantId, caseId, requestedBy, text, proposalDeliveryProof, proposalQuestionAnswerProof } = action;
  if (proposalDeliveryProof?.content.validUntil || proposalQuestionAnswerProof?.content.validUntil) {
    const settings = await tx.get(db.collection("tenant_settings").doc(tenantId));
    const timeZone = settings.get("timezone");
    if (proposalDeliveryProof) {
      const validity = proposalValidityState(proposalDeliveryProof.content.validUntil, timeZone, nowMs);
      if (validity === "expired") throw new Error("proposal_validity_expired");
      if (validity === "unknown") throw new Error("proposal_delivery_content_invalid");
    }
    if (proposalQuestionAnswerProof && !matchesProposalQuestionValidity(proposalQuestionAnswerProof, timeZone, nowMs)) {
      throw new Error("stale_proposal_question_validity");
    }
  }
  if (proposalDeliveryProof) await validateProposalDeliveryProof(tx, db, {
    tenantId, caseId, requestedBy, text: text as string, proof: proposalDeliveryProof,
  });
  if (proposalQuestionAnswerProof) await validateProposalQuestionAnswerProof(tx, db, {
    tenantId, caseId, requestedBy, text: text as string, proof: proposalQuestionAnswerProof,
  });
}

/** A proposal is a durable intent, not evidence that a message was sent. */
export async function proposeCommercialAction(input: {
  tenantId: string; caseId: string; actionId: string; expectedVersion: number;
  kind: CommercialAction["kind"]; targetId: string; payloadHash?: string; text?: string;
  catalogMediaProof?: CatalogMediaActionProof;
  knowledgeProof?: KnowledgeActionProof;
  caseHistoryProof?: CaseHistoryReplyProof;
  orderStatusProof?: OrderStatusProof;
  appointmentStatusProof?: AppointmentStatusProof;
  offerProof?: OfferActionProof;
  purchaseLinkProof?: PurchaseLinkActionProof;
  catalogTextProof?: CatalogTextProof;
  catalogNoAlternativeHandoffProof?: CatalogNoAlternativeHandoffProof;
  offerFulfillmentHandoffProof?: OfferFulfillmentHandoffProof;
  genericHandoffProof?: GenericHandoffProof;
  offerFulfillmentConfirmationProof?: OfferFulfillmentConfirmationProof;
  proposalDeliveryProof?: ProposalDeliveryProof;
  proposalQuestionAnswerProof?: ProposalQuestionAnswerProof;
  requestedBy: CaseOwner; roleId: string;
  expectedActivationCertificateId?: string;
  commitmentId?: string;
}, db: Firestore = adminDb): Promise<{ status: "proposed" | "duplicate"; action: CommercialAction }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id"), actionId = id(input.actionId, "action_id");
  const targetId = id(input.targetId, "target_id");
  const requestedBy = { kind: input.requestedBy.kind, id: id(input.requestedBy.id, "owner_id") };
  const roleId = id(input.roleId, "role_id");
  const commitmentId = input.commitmentId ? id(input.commitmentId, "commitment_id") : undefined;
  if (requestedBy.kind !== "human" && requestedBy.kind !== "agent") throw new Error("invalid_owner_kind");
  if (input.kind !== "send_text" && input.kind !== "send_media") throw new Error("invalid_action_kind");
  const text = input.kind === "send_text" && typeof input.text === "string" ? input.text.trim() : undefined;
  if (input.kind === "send_text" && (!text || text.length > 4096)) throw new Error("invalid_action_text");
  if (input.kind === "send_media" && input.text !== undefined) throw new Error("unexpected_action_text");
  if (input.kind === "send_text" && input.catalogMediaProof !== undefined) throw new Error("unexpected_media_proof");
  if (input.kind === "send_media" && input.knowledgeProof !== undefined) throw new Error("unexpected_knowledge_proof");
  if (input.kind === "send_media" && input.purchaseLinkProof !== undefined) throw new Error("unexpected_purchase_proof");
  if (input.kind !== "send_text" && input.catalogTextProof) throw new Error("unexpected_catalog_text_proof");
  if (input.kind === "send_media" && input.offerProof !== undefined) throw new Error("unexpected_offer_proof");
  if (input.kind !== "send_text" && input.genericHandoffProof) throw new Error("unexpected_handoff_proof");
  if (input.kind !== "send_text" && input.caseHistoryProof) throw new Error("unexpected_case_history_proof");
  if (input.kind !== "send_text" && input.orderStatusProof) throw new Error("unexpected_order_status_proof");
  if (input.kind !== "send_text" && input.appointmentStatusProof) throw new Error("unexpected_appointment_status_proof");
  if ([input.knowledgeProof, input.caseHistoryProof, input.orderStatusProof, input.appointmentStatusProof, input.offerProof, input.purchaseLinkProof, input.catalogNoAlternativeHandoffProof,
    input.offerFulfillmentHandoffProof, input.genericHandoffProof, input.offerFulfillmentConfirmationProof,
    input.proposalDeliveryProof, input.proposalQuestionAnswerProof]
    .filter(Boolean).length > 1) throw new Error("conflicting_text_proof");
  if (input.knowledgeProof && (input.kind !== "send_text" ||
      !/^[a-f0-9]{64}$/.test(input.knowledgeProof.contentHash) ||
      text !== renderKnowledgeReply(input.knowledgeProof.excerpt))) throw new Error("invalid_knowledge_proof");
  if (input.catalogMediaProof && (input.kind !== "send_media" ||
      catalogMediaPayloadHash(input.catalogMediaProof) !== input.payloadHash)) throw new Error("invalid_media_proof_hash");
  if (input.purchaseLinkProof) {
    const proof = input.purchaseLinkProof;
    const validState = proof.purchaseState === "ready"
      ? Boolean(proof.purchaseUrl && /^https:\/\/[^\s]+$/i.test(proof.purchaseUrl) &&
        text?.includes(proof.purchaseUrl) && ["in_stock", "backorder_possible"].includes(proof.availability))
      : proof.purchaseState === "unavailable" && proof.availability === "out_of_stock" &&
        proof.purchaseUrl === null;
    if (input.kind !== "send_text" || proof.source !== "shopify_purchase_link" || !validState) {
      throw new Error("invalid_purchase_proof");
    }
  }
  if (input.catalogNoAlternativeHandoffProof) {
    const proof = input.catalogNoAlternativeHandoffProof;
    if (input.kind !== "send_text" || proof.source !== "shopify_variant_alternatives" ||
        !["none", "incomplete"].includes(proof.alternativesState) ||
        !proof.reason.trim() || proof.reason.length > 500) throw new Error("invalid_catalog_handoff_proof");
    id(proof.taskId, "task_id"); id(proof.selectionSourceId, "selection_source_id");
    id(proof.connectionId, "connection_id");
    if (!/^gid:\/\/shopify\/Product\/\d+$/.test(proof.productId) ||
        (proof.excludedVariantId !== null && !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(proof.excludedVariantId))) {
      throw new Error("invalid_catalog_handoff_proof");
    }
    id(proof.triggerSourceId, "trigger_source_id");
    id(proof.transferId, "transfer_id"); id(proof.roleId, "handoff_role_id"); id(proof.humanId, "human_id");
  }
  if (input.offerFulfillmentHandoffProof) {
    const proof = input.offerFulfillmentHandoffProof;
    const checkedAtMs = Date.parse(proof.checkedAt);
    if (input.kind !== "send_text" || proof.source !== "offer_fulfillment_draft" ||
        !["appointment", "proposal"].includes(proof.fulfillmentKind) ||
        !/^[a-f0-9]{64}$/.test(proof.sourceHash) || !Number.isFinite(checkedAtMs) ||
        checkedAtMs > Date.now() + 30_000 || Date.now() - checkedAtMs > 5 * 60_000 ||
        !proof.reason.trim() || proof.reason.length > 500) throw new Error("invalid_offer_fulfillment_handoff_proof");
    id(proof.taskId, "task_id"); id(proof.selectionSourceId, "selection_source_id");
    id(proof.offerId, "offer_id"); id(proof.triggerSourceId, "trigger_source_id");
    id(proof.transferId, "transfer_id"); id(proof.roleId, "handoff_role_id"); id(proof.humanId, "human_id");
  }
  if (input.offerFulfillmentConfirmationProof) {
    const proof = input.offerFulfillmentConfirmationProof;
    if (input.kind !== "send_text" || proof.source !== "offer_fulfillment_application" ||
        proof.fulfillmentKind !== proof.application.kind || !/^[a-f0-9]{64}$/.test(proof.sourceHash) ||
        !/^[a-f0-9]{64}$/.test(proof.applicationHash) ||
        text !== renderOfferFulfillmentConfirmation(proof)) {
      throw new Error("invalid_offer_fulfillment_confirmation_proof");
    }
  }
  if (input.proposalDeliveryProof && (input.kind !== "send_text" ||
      input.proposalDeliveryProof.source !== "commercial_os_proposal_delivery" ||
      proposalDeliveryContentHash(input.proposalDeliveryProof.content) !==
        input.proposalDeliveryProof.contentHash ||
      text !== renderProposalDelivery(input.proposalDeliveryProof))) {
    throw new Error("invalid_proposal_delivery_proof");
  }
  if (input.proposalQuestionAnswerProof && (input.kind !== "send_text" ||
      input.proposalQuestionAnswerProof.source !== "commercial_os_proposal_answer" ||
      text !== renderProposalQuestionAnswer(input.proposalQuestionAnswerProof))) {
    throw new Error("invalid_proposal_question_answer_proof");
  }
  if (input.offerProof) {
    const proof = input.offerProof;
    if (input.kind !== "send_text" || proof.source !== "tenant_offer_directory" ||
        proof.offerIds.length < 1 || proof.offerIds.length > 6 ||
        proof.offerIds.length !== proof.sourceHashes.length ||
        new Set(proof.offerIds).size !== proof.offerIds.length ||
        proof.sourceHashes.some((value) => !/^[a-f0-9]{64}$/.test(value)) ||
        !Number.isFinite(Date.parse(proof.checkedAt))) throw new Error("invalid_offer_proof");
    id(proof.taskId, "task_id");
    proof.offerIds.forEach((value) => id(value, "offer_document_id"));
  }
  const basePayloadHash = input.kind === "send_text"
    ? input.genericHandoffProof ? genericHandoffPayloadHash(text as string, input.genericHandoffProof)
      : input.purchaseLinkProof ? purchaseLinkPayloadHash(text as string, input.purchaseLinkProof)
      : input.catalogNoAlternativeHandoffProof
        ? catalogNoAlternativePayloadHash(text as string, input.catalogNoAlternativeHandoffProof)
        : input.offerFulfillmentHandoffProof
        ? offerFulfillmentHandoffPayloadHash(text as string, input.offerFulfillmentHandoffProof)
        : input.offerFulfillmentConfirmationProof
          ? offerFulfillmentConfirmationPayloadHash(text as string, input.offerFulfillmentConfirmationProof)
        : input.proposalDeliveryProof
          ? proposalDeliveryPayloadHash(text as string, input.proposalDeliveryProof)
        : input.proposalQuestionAnswerProof
          ? proposalQuestionAnswerPayloadHash(text as string, input.proposalQuestionAnswerProof)
        : input.orderStatusProof ? orderStatusPayloadHash(text as string, input.orderStatusProof)
        : input.appointmentStatusProof ? appointmentStatusPayloadHash(text as string, input.appointmentStatusProof)
        : input.caseHistoryProof ? caseHistoryPayloadHash(text as string, input.caseHistoryProof)
        : input.offerProof ? offerPayloadHash(text as string, input.offerProof)
        : hash(text as string)
    : id(input.payloadHash, "payload_hash");
  const payloadHash = bindCatalogTextProof(basePayloadHash, input.catalogTextProof);
  if (!/^[a-f0-9]{64}$/.test(payloadHash) || input.payloadHash && input.payloadHash !== payloadHash) {
    throw new Error("invalid_payload_hash");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("invalid_expected_version");
  const { caseRef, actionRef } = refs(db, tenantId, caseId, actionId);
  const commitmentRef = commitmentId ? caseRef.collection("commitments").doc(hash(commitmentId)) : null;
  const { headRef, versionRef } = operatingPlanRefs(db, tenantId);
  const { headRef: activationHeadRef } = commercialOsActivationRefs(db, tenantId);
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, actionSnapshot, commitmentSnapshot, headSnapshot, activationSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(actionRef), commitmentRef ? tx.get(commitmentRef) : Promise.resolve(null), tx.get(headRef),
      tx.get(activationHeadRef),
    ]);
    const current = scopedCase(caseSnapshot.data(), tenantId, caseId);
    const activation = activationSnapshot.data();
    if (input.expectedActivationCertificateId !== undefined &&
        (activation?.status !== "active" || activation.certificateId !== input.expectedActivationCertificateId)) {
      throw new Error("stale_action_activation");
    }
    if (actionSnapshot.exists) {
      const action = scopedAction(actionSnapshot.data(), tenantId, caseId, actionId);
      if (action.kind !== input.kind || action.targetId !== targetId || action.payloadHash !== payloadHash ||
          action.text !== text ||
          JSON.stringify(action.catalogMediaProof || null) !== JSON.stringify(input.catalogMediaProof || null) ||
          JSON.stringify(action.knowledgeProof || null) !== JSON.stringify(input.knowledgeProof || null) ||
          JSON.stringify(action.orderStatusProof || null) !== JSON.stringify(input.orderStatusProof || null) ||
          JSON.stringify(action.appointmentStatusProof || null) !== JSON.stringify(input.appointmentStatusProof || null) ||
          JSON.stringify(action.caseHistoryProof || null) !== JSON.stringify(input.caseHistoryProof || null) ||
          JSON.stringify(action.offerProof || null) !== JSON.stringify(input.offerProof || null) ||
          JSON.stringify(action.purchaseLinkProof || null) !== JSON.stringify(input.purchaseLinkProof || null) ||
          JSON.stringify(action.catalogTextProof || null) !== JSON.stringify(input.catalogTextProof || null) ||
          JSON.stringify(action.catalogNoAlternativeHandoffProof || null) !==
            JSON.stringify(input.catalogNoAlternativeHandoffProof || null) ||
          JSON.stringify(action.offerFulfillmentHandoffProof || null) !==
            JSON.stringify(input.offerFulfillmentHandoffProof || null) ||
          JSON.stringify(action.genericHandoffProof || null) !== JSON.stringify(input.genericHandoffProof || null) ||
          JSON.stringify(action.offerFulfillmentConfirmationProof || null) !==
            JSON.stringify(input.offerFulfillmentConfirmationProof || null) ||
          JSON.stringify(action.proposalDeliveryProof || null) !==
            JSON.stringify(input.proposalDeliveryProof || null) ||
          JSON.stringify(action.proposalQuestionAnswerProof || null) !==
            JSON.stringify(input.proposalQuestionAnswerProof || null) ||
          !sameOwner(action.requestedBy, requestedBy) || action.roleId !== roleId ||
          action.commitmentId !== commitmentId) throw new Error("action_id_conflict");
      return { status: "duplicate" as const, action };
    }
    if (activation?.status === "suspended") throw new Error("commercial_os_not_exclusive_executor");
    if (current.version !== input.expectedVersion) throw new Error("stale_case_version");
    if (caseSnapshot.data()?.routeActive === false) throw new Error("inactive_case");
    if (!sameOwner(current.owner, requestedBy)) throw new Error("not_case_owner");
    const chatId = id(caseSnapshot.data()?.primaryChatId, "case_chat_id");
    const chatSnapshot = await tx.get(db.collection("chats").doc(chatId));
    const targetBindingHash = verifiedWhatsAppTarget(caseSnapshot.data(), chatSnapshot.data(), tenantId, targetId);
    if (input.orderStatusProof) await verifyOrderStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: input.expectedVersion, proof: input.orderStatusProof, text });
    if (input.appointmentStatusProof) await verifyAppointmentStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: input.expectedVersion, proof: input.appointmentStatusProof, text });
    if (input.caseHistoryProof) await verifyCaseHistoryReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: input.expectedVersion, agentReturnVersion: current.agentReturn?.caseVersion, proof: input.caseHistoryProof, text });
    let knowledgeDocumentType: "faq" | "policy" | null = null;
    if (input.knowledgeProof) {
      const proof = input.knowledgeProof;
      const task = (await tx.get(caseRef.collection("tasks").doc(hash(proof.taskId)))).data();
      const document = (await tx.get(db.collection("kb_docs").doc(id(proof.documentId, "knowledge_document_id")))).data();
      const content = typeof document?.content === "string" ? document.content.trim() : "";
      knowledgeDocumentType = document?.type === "faq" || document?.type === "policy" ? document.type : null;
      if (task?.tenantId !== tenantId || task.caseId !== caseId || task.roleId !== "knowledge" ||
          task.status !== "completed" || task.result?.source !== "tenant_knowledge" ||
          !task.result.matches?.some((item: KnowledgeActionProof & { type?: string }) =>
            item.documentId === proof.documentId && item.excerpt === proof.excerpt &&
            item.contentHash === proof.contentHash && item.type === knowledgeDocumentType) ||
          document?.tenantId !== tenantId || !knowledgeDocumentType ||
          document.useInAi === false || document.availability === "paused" || document.archivedAt ||
          knowledgeContentHash(content) !== proof.contentHash ||
          !(readKnowledgeFileMetadata(document.knowledgeFile) ? content : content.slice(0, 1200)).includes(proof.excerpt)) {
        throw new Error("stale_knowledge_source");
      }
    }
    if (input.offerProof) {
      const proof = input.offerProof;
      const task = (await tx.get(caseRef.collection("tasks").doc(hash(proof.taskId)))).data();
      const evidence = task?.result;
      const documents = await Promise.all(proof.offerIds.map((documentId) =>
        tx.get(db.collection("kb_docs").doc(documentId))));
      const matches = evidence?.source === "tenant_offer_directory" ? evidence.matches : null;
      if (task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== proof.taskId ||
          task.roleId !== "offers" || task.taskKind !== "offer_search" || task.status !== "completed" ||
          evidence?.status !== "matches" || evidence.checkedAt !== proof.checkedAt ||
          !Array.isArray(matches) ||
          proof.offerIds.some((documentId, index) => {
            const match = matches.find((item: { documentId?: string }) => item.documentId === documentId);
            const current = documents[index].data();
            const verified = current && verifiedOfferDocument(documentId, current, tenantId);
            return match?.documentId !== documentId || match.sourceHash !== proof.sourceHashes[index] ||
              verified?.sourceHash !== proof.sourceHashes[index];
          })) throw new Error("stale_offer_source");
    }
    if (input.offerFulfillmentHandoffProof) {
      const proof = input.offerFulfillmentHandoffProof;
      const task = (await tx.get(caseRef.collection("tasks").doc(hash(id(proof.taskId, "task_id"))))).data();
      const evidence = task?.result;
      const selection = (await tx.get(caseRef.collection("offer_next_step_selections")
        .doc(hash(id(proof.selectionSourceId, "selection_source_id"))))).data();
      const offerSelection = selection?.offerSelectionSourceId ? (await tx.get(caseRef.collection("offer_selections")
        .doc(hash(id(selection.offerSelectionSourceId, "offer_selection_source_id"))))).data() : null;
      const document = (await tx.get(db.collection("kb_docs").doc(id(proof.offerId, "offer_id")))).data();
      const currentOffer = document && verifiedOfferDocument(proof.offerId, document, tenantId);
      const trigger = (await tx.get(caseRef.collection("events")
        .doc(hash(id(proof.triggerSourceId, "trigger_source_id"))))).data();
      if (task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== proof.taskId ||
          task.status !== "completed" || task.taskKind !== (proof.fulfillmentKind === "appointment"
            ? "offer_appointment" : "offer_proposal") || task.selectionSourceId !== proof.selectionSourceId ||
          task.roleId !== (proof.fulfillmentKind === "appointment" ? "scheduling" : "proposal") ||
          evidence?.source !== "offer_fulfillment_draft" || evidence.status !== "awaiting_human_confirmation" ||
          evidence.fulfillmentKind !== proof.fulfillmentKind || evidence.selectionSourceId !== proof.selectionSourceId ||
          evidence.offerId !== proof.offerId || evidence.sourceHash !== proof.sourceHash ||
          evidence.checkedAt !== proof.checkedAt || text !== renderOfferFulfillmentNotice(evidence) ||
          selection?.tenantId !== tenantId || selection.caseId !== caseId ||
          selection.customerSourceId !== proof.selectionSourceId || selection.nextStep !== proof.fulfillmentKind ||
          offerSelection?.tenantId !== tenantId || offerSelection.caseId !== caseId ||
          offerSelection.customerSourceId !== selection.offerSelectionSourceId ||
          offerSelection.offer?.documentId !== proof.offerId || offerSelection.offer?.sourceHash !== proof.sourceHash ||
          !currentOffer || currentOffer.sourceHash !== proof.sourceHash ||
          trigger?.tenantId !== tenantId || trigger.caseId !== caseId || trigger.kind !== "specialist_result" ||
          trigger.sourceId !== proof.triggerSourceId || trigger.referenceId !== proof.taskId) {
        throw new Error("stale_offer_fulfillment_handoff_proof");
      }
    }
    if (input.offerFulfillmentConfirmationProof) {
      await validateOfferFulfillmentConfirmationProof(tx, db, { tenantId, caseId, chat: chatSnapshot, requestedBy,
        text: text as string, proof: input.offerFulfillmentConfirmationProof });
    }
    await verifyProposalTextSources(tx, db, { tenantId, caseId, requestedBy, text,
      proposalDeliveryProof: input.proposalDeliveryProof, proposalQuestionAnswerProof: input.proposalQuestionAnswerProof });
    const head = headSnapshot.data();
    if (!head || head.tenantId !== tenantId || !Number.isSafeInteger(head.revision) || head.revision < 1) {
      throw new Error("active_operating_plan_required");
    }
    const plan = (await tx.get(versionRef(id(head.activeVersionId, "plan_version_id")))).data() as OperatingPlanVersion | undefined;
    if (!plan || plan.tenantId !== tenantId || plan.versionId !== head.activeVersionId) throw new Error("active_plan_missing");
    if (input.knowledgeProof && !plan.knowledgeSources?.some((source) =>
      source.documentId === input.knowledgeProof?.documentId &&
      source.type === knowledgeDocumentType)) throw new Error("stale_knowledge_source");
    if (input.offerProof && input.offerProof.offerIds.some((documentId) =>
      !plan.offerSources?.some((source) => source.documentId === documentId))) throw new Error("stale_offer_source");
    const offerMedia = input.catalogMediaProof?.source === "tenant_offer_media" ? input.catalogMediaProof : null;
    if (offerMedia) {
      if (!plan.offerSources?.some((source) => source.documentId === offerMedia.offerId)) throw new Error("stale_offer_source");
      await verifyOfferMediaSource(tx, db, caseRef, { tenantId, caseId, proof: offerMedia });
    }
    if (input.offerFulfillmentConfirmationProof && !plan.offerSources?.some((source) =>
      source.documentId === input.offerFulfillmentConfirmationProof?.offerId)) {
      throw new Error("stale_offer_source");
    }
    if (input.proposalDeliveryProof && !plan.offerSources?.some((source) =>
      source.documentId === input.proposalDeliveryProof?.offerId)) throw new Error("stale_offer_source");
    const permission = checkActionAuthority(plan, roleId, requestedBy, input.kind);
    if (input.genericHandoffProof) {
      const chat = chatSnapshot.data();
      if (!chat) throw new Error("handoff_conversation_conflict");
      const settings = (await tx.get(db.collection("tenant_settings").doc(tenantId))).data();
      await verifyGenericHandoff(tx, db, { tenantId, caseId, actionId, caseVersion: input.expectedVersion, text,
        roleId, requestedBy, plan, planRevision: head.revision, proof: input.genericHandoffProof,
        chat, companyWebsite: settings?.website });
    }
    if (input.catalogNoAlternativeHandoffProof) {
      const proof = input.catalogNoAlternativeHandoffProof;
      const handoffRole = plan.roles.find((role) => role.roleId === proof.roleId);
      if (!handoffRole?.assignees.some((assignee) =>
        assignee.kind === "human" && assignee.id === proof.humanId)) throw new Error("stale_catalog_handoff_recipient");
    }
    if (input.offerFulfillmentHandoffProof) {
      const proof = input.offerFulfillmentHandoffProof;
      const handoffRole = plan.roles.find((role) => role.roleId === proof.roleId);
      if (!handoffRole?.assignees.some((assignee) =>
        assignee.kind === "human" && assignee.id === proof.humanId)) {
        throw new Error("stale_offer_fulfillment_handoff_recipient");
      }
    }
    if (commitmentId && (commitmentSnapshot?.data()?.tenantId !== tenantId ||
        commitmentSnapshot.data()?.caseId !== caseId || commitmentSnapshot.data()?.commitmentId !== commitmentId ||
        !["open", "reported_done", "escalated"].includes(commitmentSnapshot.data()?.status))) {
      throw new Error("invalid_action_commitment");
    }
    const now = FieldValue.serverTimestamp();
    const action: CommercialAction = { commercialActionSchema: 1, tenantId, caseId, actionId, chatId,
      kind: input.kind, targetId, payloadHash,
      ...(text ? { text } : {}),
      ...(input.catalogMediaProof ? { catalogMediaProof: input.catalogMediaProof } : {}),
      ...(input.knowledgeProof ? { knowledgeProof: input.knowledgeProof } : {}),
      ...(input.caseHistoryProof ? { caseHistoryProof: input.caseHistoryProof } : {}),
      ...(input.orderStatusProof ? { orderStatusProof: input.orderStatusProof } : {}),
      ...(input.appointmentStatusProof ? { appointmentStatusProof: input.appointmentStatusProof } : {}),
      ...(input.offerProof ? { offerProof: input.offerProof } : {}),
      ...(input.purchaseLinkProof ? { purchaseLinkProof: input.purchaseLinkProof } : {}),
      ...(input.catalogTextProof ? { catalogTextProof: input.catalogTextProof } : {}),
      ...(input.catalogNoAlternativeHandoffProof
        ? { catalogNoAlternativeHandoffProof: input.catalogNoAlternativeHandoffProof } : {}),
      ...(input.offerFulfillmentHandoffProof
        ? { offerFulfillmentHandoffProof: input.offerFulfillmentHandoffProof } : {}),
      ...(input.genericHandoffProof ? { genericHandoffProof: input.genericHandoffProof } : {}),
      ...(input.offerFulfillmentConfirmationProof
        ? { offerFulfillmentConfirmationProof: input.offerFulfillmentConfirmationProof } : {}),
      ...(input.proposalDeliveryProof ? { proposalDeliveryProof: input.proposalDeliveryProof } : {}),
      ...(input.proposalQuestionAnswerProof
        ? { proposalQuestionAnswerProof: input.proposalQuestionAnswerProof } : {}),
      targetBindingHash, requestedBy, roleId: permission.roleId, authority: permission.authority,
      planVersionId: plan.versionId, planRevision: head.revision,
      ...(activation?.tenantId === tenantId && activation.status === "active" &&
        activation.planVersionId === plan.versionId && activation.planRevision === head.revision &&
        typeof activation.certificateId === "string" ? { activationCertificateId: activation.certificateId } : {}),
      ...(commitmentId ? { commitmentId } : {}), caseVersion: current.version + 1,
      status: "proposed", createdAt: now, updatedAt: now };
    if (action.catalogMediaProof?.source === "shopify_variant_media") {
      await verifyCatalogMediaAsset(tx, db, caseRef, action, Date.now());
    }
    await verifyCatalogTextAction(tx, db, caseRef, action, Date.now());
    tx.update(caseRef, { version: action.caseVersion, updatedAt: now,
      ...commercialWorkflowPatch({ state: "executing", caseVersion: action.caseVersion,
        sourceKind: "action", sourceId: actionId }) });
    tx.create(actionRef, action);
    return { status: "proposed" as const, action };
  });
}

/** Claim immediately before contacting the provider. A stale action cannot be dispatched. */
export async function claimCommercialAction(input: { tenantId: string; caseId: string; actionId: string },
  db: Firestore = adminDb): Promise<CommercialAction & { dispatchCertificateId: string }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id"), actionId = id(input.actionId, "action_id");
  const { caseRef, actionRef } = refs(db, tenantId, caseId, actionId);
  const { headRef, versionRef } = operatingPlanRefs(db, tenantId);
  const { headRef: activationHeadRef } = commercialOsActivationRefs(db, tenantId);
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") throw new Error("commercial_os_execution_disabled");
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, actionSnapshot, headSnapshot, settingsSnapshot, activationSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(actionRef), tx.get(headRef), tx.get(db.collection("tenant_settings").doc(tenantId)),
      tx.get(activationHeadRef),
    ]);
    const current = scopedCase(caseSnapshot.data(), tenantId, caseId);
    const action = scopedAction(actionSnapshot.data(), tenantId, caseId, actionId);
    if (action.status !== "proposed") throw new Error("action_already_claimed");
    if (action.kind === "send_text" && (!action.text ||
        bindCatalogTextProof(action.genericHandoffProof ? genericHandoffPayloadHash(action.text, action.genericHandoffProof)
          : action.purchaseLinkProof ? purchaseLinkPayloadHash(action.text, action.purchaseLinkProof)
          : action.catalogNoAlternativeHandoffProof
            ? catalogNoAlternativePayloadHash(action.text, action.catalogNoAlternativeHandoffProof)
            : action.offerFulfillmentHandoffProof
              ? offerFulfillmentHandoffPayloadHash(action.text, action.offerFulfillmentHandoffProof)
            : action.offerFulfillmentConfirmationProof
              ? offerFulfillmentConfirmationPayloadHash(action.text, action.offerFulfillmentConfirmationProof)
            : action.proposalDeliveryProof
              ? proposalDeliveryPayloadHash(action.text, action.proposalDeliveryProof)
            : action.proposalQuestionAnswerProof
              ? proposalQuestionAnswerPayloadHash(action.text, action.proposalQuestionAnswerProof)
            : action.orderStatusProof ? orderStatusPayloadHash(action.text, action.orderStatusProof)
            : action.appointmentStatusProof ? appointmentStatusPayloadHash(action.text, action.appointmentStatusProof)
            : action.caseHistoryProof ? caseHistoryPayloadHash(action.text, action.caseHistoryProof)
            : action.offerProof ? offerPayloadHash(action.text, action.offerProof)
            : hash(action.text), action.catalogTextProof) !== action.payloadHash)) {
      throw new Error("action_payload_corrupted");
    }
    let knowledgeDocumentType: "faq" | "policy" | null = null;
    if (action.knowledgeProof) {
      const proof = action.knowledgeProof;
      const document = (await tx.get(db.collection("kb_docs").doc(id(proof.documentId, "knowledge_document_id")))).data();
      const content = typeof document?.content === "string" ? document.content.trim() : "";
      knowledgeDocumentType = document?.type === "faq" || document?.type === "policy" ? document.type : null;
      if (action.kind !== "send_text" || action.text !== renderKnowledgeReply(proof.excerpt) ||
          document?.tenantId !== tenantId || !knowledgeDocumentType ||
          document.useInAi === false || document.availability === "paused" || document.archivedAt ||
          knowledgeContentHash(content) !== proof.contentHash ||
          !(readKnowledgeFileMetadata(document.knowledgeFile) ? content : content.slice(0, 1200)).includes(proof.excerpt)) {
        throw new Error("stale_knowledge_source");
      }
    }
    if (action.offerProof) {
      const proof = action.offerProof;
      const task = (await tx.get(caseRef.collection("tasks").doc(hash(proof.taskId)))).data();
      const evidence = task?.result;
      const documents = await Promise.all(proof.offerIds.map((documentId) =>
        tx.get(db.collection("kb_docs").doc(id(documentId, "offer_document_id")))));
      if (action.kind !== "send_text" || task?.tenantId !== tenantId || task.caseId !== caseId ||
          task.taskId !== proof.taskId || task.roleId !== "offers" || task.taskKind !== "offer_search" ||
          task.status !== "completed" || evidence?.source !== "tenant_offer_directory" ||
          evidence.status !== "matches" || evidence.checkedAt !== proof.checkedAt ||
          !Array.isArray(evidence.matches) ||
          proof.offerIds.some((documentId, index) => {
            const match = evidence.matches.find((item: { documentId?: string }) => item.documentId === documentId);
            const current = documents[index].data();
            const verified = current && verifiedOfferDocument(documentId, current, tenantId);
            return match?.documentId !== documentId || match.sourceHash !== proof.sourceHashes[index] ||
              verified?.sourceHash !== proof.sourceHashes[index];
          })) throw new Error("stale_offer_source");
    }
    if (action.kind === "send_media") await verifyCatalogMediaAsset(tx, db, caseRef, action, Date.now());
    if (action.kind === "send_text") {
      await verifyCatalogTextAction(tx, db, caseRef, action, Date.now());
      if (!action.catalogTextProof) await rejectUnverifiedCatalogDecision(tx, caseRef, action);
    }
    if (action.offerFulfillmentHandoffProof) {
      const proof = action.offerFulfillmentHandoffProof;
      const checkedAtMs = Date.parse(proof.checkedAt);
      const task = (await tx.get(caseRef.collection("tasks").doc(hash(proof.taskId)))).data();
      const evidence = task?.result;
      const selection = (await tx.get(caseRef.collection("offer_next_step_selections")
        .doc(hash(proof.selectionSourceId)))).data();
      const offerSelection = selection?.offerSelectionSourceId ? (await tx.get(caseRef.collection("offer_selections")
        .doc(hash(id(selection.offerSelectionSourceId, "offer_selection_source_id"))))).data() : null;
      const document = (await tx.get(db.collection("kb_docs").doc(id(proof.offerId, "offer_id")))).data();
      const currentOffer = document && verifiedOfferDocument(proof.offerId, document, tenantId);
      const trigger = (await tx.get(caseRef.collection("events").doc(hash(proof.triggerSourceId)))).data();
      if (action.kind !== "send_text" || !Number.isFinite(checkedAtMs) ||
          checkedAtMs > Date.now() + 30_000 || Date.now() - checkedAtMs > 5 * 60_000 ||
          task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== proof.taskId ||
          task.status !== "completed" || task.taskKind !== (proof.fulfillmentKind === "appointment"
            ? "offer_appointment" : "offer_proposal") || task.selectionSourceId !== proof.selectionSourceId ||
          task.roleId !== (proof.fulfillmentKind === "appointment" ? "scheduling" : "proposal") ||
          evidence?.source !== "offer_fulfillment_draft" || evidence.status !== "awaiting_human_confirmation" ||
          evidence.fulfillmentKind !== proof.fulfillmentKind || evidence.selectionSourceId !== proof.selectionSourceId ||
          evidence.offerId !== proof.offerId || evidence.sourceHash !== proof.sourceHash ||
          evidence.checkedAt !== proof.checkedAt || action.text !== renderOfferFulfillmentNotice(evidence) ||
          selection?.tenantId !== tenantId || selection.caseId !== caseId ||
          selection.customerSourceId !== proof.selectionSourceId || selection.nextStep !== proof.fulfillmentKind ||
          offerSelection?.tenantId !== tenantId || offerSelection.caseId !== caseId ||
          offerSelection.customerSourceId !== selection.offerSelectionSourceId ||
          offerSelection.offer?.documentId !== proof.offerId || offerSelection.offer?.sourceHash !== proof.sourceHash ||
          !currentOffer || currentOffer.sourceHash !== proof.sourceHash ||
          trigger?.tenantId !== tenantId || trigger.caseId !== caseId || trigger.kind !== "specialist_result" ||
          trigger.sourceId !== proof.triggerSourceId || trigger.referenceId !== proof.taskId) {
        throw new Error("stale_offer_fulfillment_handoff_proof");
      }
    }
    await verifyProposalTextSources(tx, db, action);
    if (!isCertifiedCommercialOsExecution({ settings: settingsSnapshot.data(), planHead: headSnapshot.data(),
      activation: activationSnapshot.data() })) throw new Error("commercial_os_not_exclusive_executor");
    if (current.version !== action.caseVersion || caseSnapshot.data()?.routeActive === false ||
        !sameOwner(current.owner, action.requestedBy)) throw new Error("stale_action_authority");
    const chatId = id(caseSnapshot.data()?.primaryChatId, "case_chat_id");
    const chatSnapshot = await tx.get(db.collection("chats").doc(chatId));
    if (action.offerFulfillmentConfirmationProof) {
      await validateOfferFulfillmentConfirmationProof(tx, db, { tenantId, caseId, chat: chatSnapshot,
        requestedBy: action.requestedBy, text: action.text as string,
        proof: action.offerFulfillmentConfirmationProof });
    }
    if (action.orderStatusProof) await verifyOrderStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, proof: action.orderStatusProof, text: action.text });
    if (action.appointmentStatusProof) await verifyAppointmentStatusReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, proof: action.appointmentStatusProof, text: action.text });
    if (action.caseHistoryProof) await verifyCaseHistoryReply(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: action.caseVersion - 1, agentReturnVersion: current.agentReturn?.caseVersion,
      proof: action.caseHistoryProof, text: action.text });
    const fenceRef = commercialProviderDispatchFenceRef({ tenantId, chatId }, db);
    const fenceSnapshot = await tx.get(fenceRef);
    const fence = fenceSnapshot.data();
    if (fence && (fence.tenantId !== tenantId || fence.chatId !== chatId)) throw new Error("provider_dispatch_fence_conflict");
    if (fence && ["dispatching", "uncertain"].includes(fence.status) &&
        Number(fence.expiresAtMs) > Date.now() && fence.actionId !== actionId) {
      throw new Error("conversation_dispatch_in_progress");
    }
    let currentBindingHash: string;
    try {
      currentBindingHash = verifiedWhatsAppTarget(caseSnapshot.data(), chatSnapshot.data(), tenantId, action.targetId);
    } catch {
      throw new Error("stale_action_destination");
    }
    if (currentBindingHash !== action.targetBindingHash) throw new Error("stale_action_destination");
    const head = headSnapshot.data();
    if (!head || head.tenantId !== tenantId || head.activeVersionId !== action.planVersionId ||
        head.revision !== action.planRevision) throw new Error("stale_operating_plan");
    if (!actionMatchesCommercialOsActivation(action, activationSnapshot.data())) {
      throw new Error("stale_action_activation");
    }
    const plan = (await tx.get(versionRef(id(head.activeVersionId, "plan_version_id")))).data() as OperatingPlanVersion | undefined;
    if (!plan || plan.tenantId !== tenantId || plan.versionId !== head.activeVersionId) throw new Error("active_plan_missing");
    if (action.knowledgeProof && !plan.knowledgeSources?.some((source) =>
      source.documentId === action.knowledgeProof?.documentId &&
      source.type === knowledgeDocumentType)) throw new Error("stale_knowledge_source");
    if (action.offerProof && action.offerProof.offerIds.some((documentId) =>
      !plan.offerSources?.some((source) => source.documentId === documentId))) throw new Error("stale_offer_source");
    const offerMedia = action.catalogMediaProof?.source === "tenant_offer_media" ? action.catalogMediaProof : null;
    if (offerMedia && !plan.offerSources?.some((source) => source.documentId === offerMedia.offerId)) {
      throw new Error("stale_offer_source");
    }
    if (action.offerFulfillmentConfirmationProof && !plan.offerSources?.some((source) =>
      source.documentId === action.offerFulfillmentConfirmationProof?.offerId)) {
      throw new Error("stale_offer_source");
    }
    if (action.proposalDeliveryProof && !plan.offerSources?.some((source) =>
      source.documentId === action.proposalDeliveryProof?.offerId)) throw new Error("stale_offer_source");
    const permission = checkActionAuthority(plan, action.roleId, action.requestedBy, action.kind);
    if (action.genericHandoffProof) {
      const chat = chatSnapshot.data();
      if (!chat) throw new Error("handoff_conversation_conflict");
      await verifyGenericHandoff(tx, db, { tenantId, caseId, actionId, caseVersion: action.caseVersion - 1,
        text: action.text, roleId: action.roleId, requestedBy: action.requestedBy, plan,
        planRevision: head.revision, proof: action.genericHandoffProof, chat, companyWebsite: settingsSnapshot.get("website") });
    }
    if (action.catalogNoAlternativeHandoffProof) {
      const proof = action.catalogNoAlternativeHandoffProof;
      const handoffRole = plan.roles.find((role) => role.roleId === proof.roleId);
      if (!handoffRole?.assignees.some((assignee) =>
        assignee.kind === "human" && assignee.id === proof.humanId)) throw new Error("stale_catalog_handoff_recipient");
    }
    if (action.offerFulfillmentHandoffProof) {
      const proof = action.offerFulfillmentHandoffProof;
      const handoffRole = plan.roles.find((role) => role.roleId === proof.roleId);
      if (!handoffRole?.assignees.some((assignee) =>
        assignee.kind === "human" && assignee.id === proof.humanId)) {
        throw new Error("stale_offer_fulfillment_handoff_recipient");
      }
    }
    let approvalValid = false;
    if (action.authority === "propose" && action.approvalStatus === "approved" && action.approvalDecisionId) {
      const approval = (await tx.get(actionRef.collection("approvals")
        .doc(hash(id(action.approvalDecisionId, "approval_decision_id"))))).data();
      approvalValid = approval?.tenantId === tenantId && approval.caseId === caseId &&
        approval.actionId === actionId && approval.decisionId === action.approvalDecisionId &&
        approval.decision === "approved" && approval.payloadHash === action.payloadHash &&
        approval.planVersionId === action.planVersionId && approval.planRevision === action.planRevision &&
        approval.activationCertificateId === action.activationCertificateId;
    }
    const directlyExecutable = permission.authority === "execute" && action.authority === "execute";
    const humanApproved = permission.authority === "propose" && action.authority === "propose" && approvalValid;
    if (permission.roleId !== action.roleId || (!directlyExecutable && !humanApproved)) {
      throw new Error("action_requires_approval_or_new_plan");
    }
    const recovery = action.genericHandoffProof
      ? await prepareCommercialRepair({ tenantId, caseId, actionId, kind: "deferred_handoff",
        reason: "handoff_notice_dispatch_started" }, tx, db) : null;
    recovery?.();
    tx.update(actionRef, { status: "dispatching", updatedAt: FieldValue.serverTimestamp() });
    tx.update(caseRef, commercialWorkflowPatch({ state: "awaiting_receipt", caseVersion: current.version,
      sourceKind: "action", sourceId: actionId }));
    tx.set(fenceRef, { tenantId, chatId, caseId, actionId, requestedBy: action.requestedBy,
      status: "dispatching", expiresAtMs: Date.now() + 5 * 60_000,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return { ...action, status: "dispatching", dispatchCertificateId: activationSnapshot.data()?.certificateId as string };
  });
}

const receiptTransitions: Record<ActionReceiptStatus, ActionStatus[]> = {
  accepted: ["dispatching", "uncertain"],
  delivered: ["dispatching", "accepted", "uncertain"],
  rejected: ["dispatching", "accepted", "uncertain"],
  uncertain: ["dispatching"],
  failed: ["dispatching", "accepted", "uncertain"],
};

export async function repairCommercialDeferredHandoff(input: {
  tenantId: string; caseId: string; actionId: string;
}, db: Firestore = adminDb): Promise<"pending" | void> {
  let action = await getCommercialAction(input, db);
  if (action?.genericHandoffProof && action.status === "dispatching") {
    try {
      await recordCommercialActionReceipt({ ...input, receiptId: "handoff-dispatch-expired", status: "uncertain",
        provider: "commercial_os_dispatch_recovery", providerReference: hash(input.tenantId, input.caseId, input.actionId),
        requireExpiredHandoffDispatch: true }, db);
      action = await getCommercialAction(input, db);
    } catch (error) {
      if (error instanceof Error && error.message === "handoff_dispatch_still_open") return "pending";
      throw error;
    }
  }
  const genericProof = action?.genericHandoffProof;
  const proof = genericProof || action?.catalogNoAlternativeHandoffProof || action?.offerFulfillmentHandoffProof;
  if (!action || !proof || action.approvalStatus === "rejected") return;
  const needsNoticeProjection = action.status === "accepted" || action.status === "delivered" ||
    Boolean(genericProof && action.status === "rejected" && action.providerChannelId);
  if (!needsNoticeProjection && !(genericProof && ["uncertain", "failed"].includes(action.status))) return;
  const context = await getCommercialCaseContext({ tenantId: input.tenantId, caseId: input.caseId }, db);
  if (context.owner?.kind === "human" && context.owner.id === proof.humanId) {
    await resolveCommercialRepair({ ...input, kind: "deferred_handoff" });
    return;
  }
  const noticeMessageId = hash(action.tenantId, action.caseId, action.actionId, "outbound");
  const noticeEvent = context.events.find((event) => event.sourceId === `message:${noticeMessageId}` &&
    event.referenceId === noticeMessageId && event.kind === "assistant_message");
  if (needsNoticeProjection && (!noticeEvent || noticeEvent.version !== action.caseVersion + 1)) {
    throw new Error("deferred_handoff_notice_not_projected");
  }
  const expectedVersion = needsNoticeProjection ? action.caseVersion + 1 : action.caseVersion;
  if (!context.active || context.owner?.kind !== "agent" ||
      context.owner.id !== action.requestedBy.id || context.version !== expectedVersion) {
    throw new Error("stale_deferred_handoff");
  }
  if (genericProof && !action.activationCertificateId) throw new Error("handoff_action_certificate_missing");
  const to = { kind: "human" as const, id: proof.humanId };
  const packet = buildCommercialHandoffPacket({ context, transferId: proof.transferId,
    triggerSourceId: proof.triggerSourceId, to, reason: proof.reason });
  if (genericProof?.appointmentRequest) {
    const state = await getCommercialCase(input, db);
    const target = state?.primaryChatId ? await findAppointmentChangeTarget({ tenantId: input.tenantId,
      caseId: input.caseId, chatId: state.primaryChatId, caseVersion: context.version,
      triggerSourceId: proof.triggerSourceId, kind: genericProof.appointmentRequest }, db) : null;
    packet.appointmentRequest = { kind: genericProof.appointmentRequest, target };
  }
  await transferCommercialCase({ tenantId: input.tenantId, caseId: input.caseId,
    transferId: proof.transferId, expectedVersion, to, reason: proof.reason,
    expectedPlan: { versionId: action.planVersionId, revision: action.planRevision },
    ...(genericProof ? { handoffAction: { actionId: action.actionId, certificateId: action.activationCertificateId! } } : {}),
    handoffPacket: packet }, db);
  await resolveCommercialRepair({ ...input, kind: "deferred_handoff" });
}

/** Backward-compatible name for workers deployed before deferred handoffs were generalized. */
export async function repairCatalogNoAlternativeHandoff(input: {
  tenantId: string; caseId: string; actionId: string;
}, db: Firestore = adminDb): Promise<void> {
  await repairCommercialDeferredHandoff(input, db);
}

/** Provider evidence changes action status; proposed and dispatching are never shown as delivered. */
export async function recordCommercialActionReceipt(input: {
  tenantId: string; caseId: string; actionId: string; receiptId: string;
  status: ActionReceiptStatus; provider: string; providerReference: string;
  channelId?: string; phoneNumberId?: string;
  requireExpiredHandoffDispatch?: boolean;
  whatsappProjection?: { messageId: string; stateUpdateTime: Timestamp; evidenceKey: string;
    recipientVerification: "phone" | "evolution_lid" | "provider_reference" };
}, db: Firestore = adminDb): Promise<{ status: "recorded" | "duplicate"; actionStatus: ActionStatus }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id"), actionId = id(input.actionId, "action_id");
  const receiptId = id(input.receiptId, "receipt_id"), provider = id(input.provider, "provider"), providerReference = id(input.providerReference, "provider_reference");
  const channelId = input.channelId ? id(input.channelId, "channel_id") : undefined;
  const phoneNumberId = input.phoneNumberId ? id(input.phoneNumberId, "phone_number_id") : undefined;
  if (!Object.hasOwn(receiptTransitions, input.status)) throw new Error("invalid_receipt_status");
  const { caseRef, actionRef } = refs(db, tenantId, caseId, actionId);
  const receiptRef = actionRef.collection("receipts").doc(hash(receiptId));
  const result = await db.runTransaction(async (tx) => {
    const bindingRef = channelId && phoneNumberId && ["accepted", "delivered", "rejected"].includes(input.status)
      ? commercialProviderMessageBindingRef({ tenantId, phoneNumberId, externalMessageId: providerReference }, db) : null;
    const [actionSnapshot, receiptSnapshot, caseSnapshot] = await Promise.all([
      tx.get(actionRef), tx.get(receiptRef), tx.get(caseRef),
    ]);
    const action = scopedAction(actionSnapshot.data(), tenantId, caseId, actionId);
    const caseData = caseSnapshot.data();
    if (caseData?.tenantId !== tenantId || caseData.caseId !== caseId ||
        !Number.isSafeInteger(caseData.version)) throw new Error("case_scope_conflict");
    const proposalDeliveryRef = action.proposalDeliveryProof
      ? db.collection("orcamentos").doc(action.proposalDeliveryProof.proposalId) : null;
    const proposalDeliverySnapshot = proposalDeliveryRef ? await tx.get(proposalDeliveryRef) : null;
    if (action.proposalDeliveryProof) {
      const proposal = proposalDeliverySnapshot?.data(), delivery = proposal?.commercialDelivery;
      if (proposal?.tenantId !== tenantId || proposal.commercialCaseId !== caseId ||
          delivery?.approvalId !== action.proposalDeliveryProof.approvalId ||
          delivery?.jobId !== action.proposalDeliveryProof.jobId ||
          delivery?.contentHash !== action.proposalDeliveryProof.contentHash) {
        throw new Error("proposal_delivery_receipt_scope_conflict");
      }
    }
    const fenceRef = action.chatId ? commercialProviderDispatchFenceRef({ tenantId, chatId: action.chatId }, db) : null;
    const [bindingSnapshot, fenceSnapshot] = await Promise.all([
      bindingRef ? tx.get(bindingRef) : Promise.resolve(null), fenceRef ? tx.get(fenceRef) : Promise.resolve(null),
    ]);
    const binding = bindingSnapshot?.data();
    const fence = fenceSnapshot?.data();
    if (input.requireExpiredHandoffDispatch) {
      if (input.status !== "uncertain" || !action.genericHandoffProof) throw new Error("invalid_handoff_dispatch_recovery");
      if (action.status !== "dispatching") throw new Error("handoff_dispatch_still_open");
      if (!fence || fence.actionId !== actionId || fence.status !== "dispatching" ||
          fence.tenantId !== tenantId || fence.caseId !== caseId || fence.chatId !== action.chatId ||
          !Number.isSafeInteger(fence.expiresAtMs)) throw new Error("handoff_dispatch_fence_conflict");
      if (fence.expiresAtMs > Date.now()) throw new Error("handoff_dispatch_still_open");
    }
    const projection = input.whatsappProjection;
    const messageRef = projection ? db.collection("messages").doc(projection.messageId) : null;
    let messagePatch: Record<string, unknown> | null = null;
    if (projection && messageRef) {
      if (!channelId || !phoneNumberId || !["delivered", "rejected"].includes(input.status) ||
          action.providerChannelId !== channelId || action.providerPhoneNumberId !== phoneNumberId ||
          action.providerReference !== providerReference || provider !== "whatsapp_delivery_status") {
        throw new Error("receipt_action_binding_changed");
      }
      const [messageSnapshot, whatsappState] = await Promise.all([
        tx.get(messageRef), tx.get(whatsappDeliveryStateRef(tenantId, phoneNumberId, providerReference, db)),
      ]);
      const message = messageSnapshot.data(), state = whatsappState.data();
      const event = whatsAppEventFromState(state, providerReference);
      if (!whatsappState.updateTime?.isEqual(projection.stateUpdateTime) || state?.recordType !== "state" || state.tenantId !== tenantId ||
          state.phoneNumberId !== phoneNumberId || state.metaMessageId !== providerReference ||
          state.localMessageId !== messageRef.id || state.chatId !== caseData.primaryChatId ||
          !event || !(input.status === "delivered" ? ["delivered", "read"].includes(event.status) : event.status === "failed")) {
        throw new Error("receipt_state_changed_during_verification");
      }
      if (!message || message.tenantId !== tenantId || message.chatId !== caseData.primaryChatId ||
          message.source !== "commercial_os" || message.commercialCaseId !== caseId || message.commercialActionId !== actionId ||
          message.channelId !== channelId || message.channelPhoneNumberId !== phoneNumberId || message.metaMessageId !== providerReference) {
        throw new Error("receipt_message_binding_mismatch");
      }
      if (message.commercialDeliveryVerified !== true || shouldApplyWhatsAppDelivery(message, event)) {
        messagePatch = { ...whatsappDeliveryPatch(event, phoneNumberId),
          deliveryRecipientId: action.targetId, commercialDeliveryVerified: true,
          commercialDeliveryEvidenceKey: projection.evidenceKey };
      }
    }
    const projectWorkflow = caseData.version === action.caseVersion;
    const workflowState = input.status === "delivered" ? "awaiting_customer"
      : input.status === "rejected" || input.status === "failed" ? "blocked" : "awaiting_receipt";
    const workflow = commercialWorkflowPatch({ state: workflowState,
      caseVersion: action.caseVersion, sourceKind: "receipt", sourceId: `${actionId}:${receiptId}` });
    if (binding && (binding.tenantId !== tenantId || binding.caseId !== caseId || binding.actionId !== actionId ||
        binding.phoneNumberId !== phoneNumberId || binding.externalMessageId !== providerReference ||
        binding.requestedBy?.kind !== action.requestedBy.kind || binding.requestedBy?.id !== action.requestedBy.id)) {
      throw new Error("provider_message_binding_conflict");
    }
    const ownsFence = fence?.tenantId === tenantId && fence.caseId === caseId &&
      fence.actionId === actionId && fence.chatId === action.chatId;
    if (fence && !ownsFence && !projection) throw new Error("provider_dispatch_fence_conflict");
    if (projection && action.status === input.status) {
      if (messageRef && messagePatch) tx.update(messageRef, messagePatch);
      return { status: "duplicate" as const, actionStatus: action.status };
    }
    if (receiptSnapshot.exists) {
      const previous = receiptSnapshot.data();
      if (previous?.status !== input.status || previous?.provider !== provider || previous?.providerReference !== providerReference ||
          previous?.receiptId !== receiptId || previous?.channelId !== channelId ||
          previous?.phoneNumberId !== phoneNumberId) throw new Error("receipt_id_conflict");
      if (bindingRef && !bindingSnapshot?.exists) tx.create(bindingRef, { tenantId, caseId, actionId,
        phoneNumberId, externalMessageId: providerReference, requestedBy: action.requestedBy,
        actionKind: action.kind, createdAt: FieldValue.serverTimestamp() });
      if (fenceRef && ownsFence) tx.update(fenceRef, { status: input.status,
        providerReference, ...(bindingRef ? { externalMessageId: providerReference } : {}),
        updatedAt: FieldValue.serverTimestamp() });
      if (projectWorkflow && action.status === input.status) tx.update(caseRef, workflow);
      return { status: "duplicate" as const, actionStatus: action.status };
    }
    if (!receiptTransitions[input.status].includes(action.status)) {
      // A proven delivery can follow a failure webhook for the same provider message.
      if (!projection || input.status !== "delivered" || action.status !== "rejected" || !action.lastReceiptId) {
        throw new Error("invalid_receipt_transition");
      }
      const prior = (await tx.get(actionRef.collection("receipts").doc(hash(action.lastReceiptId)))).data();
      if (prior?.status !== "rejected" || prior.provider !== provider || prior.providerReference !== providerReference ||
          prior.channelId !== channelId || prior.phoneNumberId !== phoneNumberId) throw new Error("invalid_receipt_transition");
    }
    const recovery = action.genericHandoffProof && ["accepted", "uncertain", "failed"].includes(input.status)
      ? await prepareCommercialRepair({ tenantId, caseId, actionId,
        kind: input.status === "accepted" ? "text_projection" : "deferred_handoff",
        reason: input.status === "accepted" ? "handoff_notice_accepted" : "handoff_notice_unconfirmed" }, tx, db)
      : null;
    const photoSeries = action.catalogMediaProof?.source === "shopify_variant_media"
      ? action.catalogMediaProof.series : undefined;
    const photoRecovery = photoSeries && input.status === "accepted"
      ? await prepareCommercialRepair({ tenantId, caseId, actionId, kind: "media_projection",
        reason: "catalog_photo_accepted" }, tx, db) : null;
    const workRef = photoSeries?.remainingMediaIds.length && input.status === "accepted" && projectWorkflow &&
      caseData.routeActive !== false && action.activationCertificateId
      ? db.collection("commercial_os_case_work_v1").doc(hash(tenantId, caseId)) : null;
    const work = workRef ? (await tx.get(workRef)).data() : null;
    if (work && (work.tenantId !== tenantId || work.caseId !== caseId ||
        !Number.isSafeInteger(work.revision) || work.revision < 1)) throw new Error("invalid_case_work_scope");
    const now = FieldValue.serverTimestamp();
    recovery?.();
    photoRecovery?.();
    if (workRef && !work?.requiresHumanReview && (!work || work.latestEventVersion < action.caseVersion)) {
      const leaseActive = work?.status === "processing" && Number(work.leaseUntilMs) > Date.now();
      tx.set(workRef, { tenantId, caseId, latestSourceId: catalogPhotoWorkSource(actionId),
        latestEventVersion: action.caseVersion, revision: (work?.revision || 0) + 1,
        status: leaseActive ? "processing" : "pending", activationCertificateId: action.activationCertificateId,
        attempts: 0, nextAttemptAtMs: FieldValue.delete(), updatedAt: now,
        ...(work ? {} : { createdAt: now }) }, { merge: true });
    }
    tx.create(receiptRef, { tenantId, caseId, actionId, receiptId, status: input.status, provider, providerReference,
      ...(projection ? { recipientVerification: projection.recipientVerification } : {}),
      ...(channelId ? { channelId } : {}), ...(phoneNumberId ? { phoneNumberId } : {}), createdAt: now });
    tx.update(actionRef, { status: input.status, updatedAt: now, lastReceiptId: receiptId, providerReference,
      ...(channelId ? { providerChannelId: channelId } : {}),
      ...(phoneNumberId ? { providerPhoneNumberId: phoneNumberId } : {}) });
    if (messageRef && messagePatch) tx.update(messageRef, messagePatch);
    if (bindingRef && !bindingSnapshot?.exists) tx.create(bindingRef, { tenantId, caseId, actionId,
      phoneNumberId, externalMessageId: providerReference, requestedBy: action.requestedBy,
      actionKind: action.kind, createdAt: now });
    if (fenceRef && ownsFence) tx.update(fenceRef, { status: input.status,
      providerReference, ...(bindingRef ? { externalMessageId: providerReference } : {}), updatedAt: now });
    if (projectWorkflow) tx.update(caseRef, workflow);
    if (proposalDeliveryRef && action.proposalDeliveryProof) {
      const state = input.status === "delivered" ? "delivered"
        : input.status === "accepted" ? "provider_accepted"
        : input.status === "uncertain" ? "uncertain" : "needs_attention";
      tx.update(proposalDeliveryRef, { ...(input.status === "delivered" ? { status: "Enviado" } : {}),
        "commercialDelivery.state": state, "commercialDelivery.actionId": actionId,
        "commercialDelivery.provider": provider,
        "commercialDelivery.providerReference": providerReference,
        "commercialDelivery.lastReceiptStatus": input.status,
        "commercialDelivery.lastReceiptAt": now, updatedAt: now });
    }
    return { status: "recorded" as const, actionStatus: input.status };
  });
  return result;
}
