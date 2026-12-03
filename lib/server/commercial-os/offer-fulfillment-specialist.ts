import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialWorkflowPatch } from "./case-workflow";
import type { OfferNextStepSelection, OfferSelection } from "./offer-selection";
import { verifiedOfferDocument } from "./offer-specialist";
import { operatingPlanRefs } from "./operating-plan";
import { createOfferFulfillmentReviewInTransaction, offerFulfillmentReviewRef } from "./offer-fulfillment-review";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type OfferFulfillmentEvidence = {
  source: "offer_fulfillment_draft";
  status: "awaiting_human_confirmation";
  fulfillmentKind: "appointment" | "proposal";
  selectionSourceId: string;
  offerSelectionSourceId: string;
  offerId: string;
  offerName: string;
  offerKind: string;
  sourceHash: string;
  checkedAt: string;
  customerRequest?: string;
  missingFields: string[];
  draft: {
    schedulingRules: string | null;
    serviceScope: string | null;
    deliverables: string | null;
    duration: string | null;
    priceFrom: number | null;
    priceTo: number | null;
    currency: string;
  };
};

export function renderOfferFulfillmentNotice(input: Pick<OfferFulfillmentEvidence,
  "fulfillmentKind" | "offerName">): string {
  const name = input.offerName.replace(/[\p{Cc}\p{Cf}\r\n]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  const work = input.fulfillmentKind === "appointment" ? "os horários" : "os detalhes da proposta";
  return `Já organizei as informações de ${name}. Vou chamar uma pessoa da equipe para confirmar ${work} com você.`;
}

/** Builds an internal, source-bound brief. It never books a slot or sends commercial terms. */
export async function runPendingOfferFulfillmentTask(input: {
  tenantId: string; caseId: string; taskId: string;
}, db: Firestore = adminDb): Promise<{ status: "completed" | "duplicate";
  evidence: OfferFulfillmentEvidence }> {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const first = (await taskRef.get()).data();
  const expectedKind = first?.taskKind === "offer_appointment" ? "appointment"
    : first?.taskKind === "offer_proposal" ? "proposal" : null;
  const expectedRole = expectedKind === "appointment" ? "scheduling" : expectedKind === "proposal" ? "proposal" : null;
  if (first?.tenantId !== input.tenantId || first.caseId !== input.caseId || first.taskId !== input.taskId ||
      !expectedKind || first.roleId !== expectedRole || first.assignedTo?.kind !== "agent" ||
      typeof first.selectionSourceId !== "string") throw new Error("offer_fulfillment_task_not_authorized");
  if (first.status === "completed") return { status: "duplicate", evidence: first.result as OfferFulfillmentEvidence };
  if (first.status !== "pending") throw new Error("offer_fulfillment_task_not_pending");
  const nextStepRef = caseRef.collection("offer_next_step_selections").doc(digest(first.selectionSourceId));
  const nextStep = (await nextStepRef.get()).data() as OfferNextStepSelection | undefined;
  if (nextStep?.tenantId !== input.tenantId || nextStep.caseId !== input.caseId ||
      nextStep.customerSourceId !== first.selectionSourceId || nextStep.nextStep !== expectedKind) {
    throw new Error("offer_fulfillment_selection_mismatch");
  }
  const offerSelectionRef = caseRef.collection("offer_selections").doc(digest(nextStep.offerSelectionSourceId));
  const offerSelection = (await offerSelectionRef.get()).data() as OfferSelection | undefined;
  if (offerSelection?.tenantId !== input.tenantId || offerSelection.caseId !== input.caseId ||
      offerSelection.customerSourceId !== nextStep.offerSelectionSourceId) {
    throw new Error("offer_fulfillment_offer_missing");
  }
  const sourceRef = db.collection("kb_docs").doc(offerSelection.offer.documentId);
  const current = (await sourceRef.get()).data();
  const offer = current && verifiedOfferDocument(offerSelection.offer.documentId, current, input.tenantId);
  if (!offer || offer.sourceHash !== offerSelection.offer.sourceHash) throw new Error("offer_fulfillment_source_changed");
  const missingFields = expectedKind === "appointment"
    ? offer.schedulingRules ? [] : ["schedulingRules"]
    : [offer.serviceScope ? null : "serviceScope", offer.deliverables ? null : "deliverables",
        offer.priceFrom !== null || offer.priceTo !== null ? null : "price"].filter((item): item is string => Boolean(item));
  const draft: OfferFulfillmentEvidence = { source: "offer_fulfillment_draft",
    status: "awaiting_human_confirmation", fulfillmentKind: expectedKind,
    selectionSourceId: nextStep.customerSourceId, offerSelectionSourceId: offerSelection.customerSourceId,
    offerId: offer.documentId, offerName: offer.name, offerKind: offer.kind, sourceHash: offer.sourceHash,
    checkedAt: new Date().toISOString(), missingFields,
    draft: { schedulingRules: offer.schedulingRules, serviceScope: offer.serviceScope,
      deliverables: offer.deliverables, duration: offer.duration, priceFrom: offer.priceFrom,
      priceTo: offer.priceTo, currency: offer.currency } };
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  const resultSourceId = `task-result:${input.taskId}`;
  const resultEventRef = caseRef.collection("events").doc(digest(resultSourceId));
  const reviewRef = offerFulfillmentReviewRef(db, input);
  return db.runTransaction(async (tx) => {
    const [taskSnap, caseSnap, headSnap, nextSnap, selectionSnap, sourceSnap, eventSnap, reviewSnap] = await Promise.all([
      tx.get(taskRef), tx.get(caseRef), tx.get(headRef), tx.get(nextStepRef), tx.get(offerSelectionRef),
      tx.get(sourceRef), tx.get(resultEventRef), tx.get(reviewRef),
    ]);
    const task = taskSnap.data(), state = caseSnap.data(), head = headSnap.data();
    const durableNext = nextSnap.data() as OfferNextStepSelection | undefined;
    const durableSelection = selectionSnap.data() as OfferSelection | undefined;
    const durableOffer = sourceSnap.exists && verifiedOfferDocument(sourceSnap.id, sourceSnap.data()!, input.tenantId);
    if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
        task.status !== "pending" || task.taskKind !== first.taskKind || task.roleId !== expectedRole ||
        task.selectionSourceId !== first.selectionSourceId || task.assignedTo?.kind !== "agent" ||
        state?.tenantId !== input.tenantId || state.caseId !== input.caseId || state.version !== task.caseVersion ||
        state.routeActive === false || head?.tenantId !== input.tenantId ||
        head.activeVersionId !== task.planVersionId || head.revision !== task.planRevision || eventSnap.exists ||
        reviewSnap.exists ||
        durableNext?.tenantId !== input.tenantId || durableNext.caseId !== input.caseId ||
        durableNext.customerSourceId !== draft.selectionSourceId || durableNext.nextStep !== expectedKind ||
        durableNext.offerSelectionSourceId !== draft.offerSelectionSourceId ||
        durableSelection?.customerSourceId !== draft.offerSelectionSourceId || !durableOffer ||
        durableOffer.sourceHash !== draft.sourceHash) throw new Error("stale_offer_fulfillment_task");
    const chatId = typeof state.primaryChatId === "string" ? state.primaryChatId.trim() : "";
    if (!chatId || chatId.includes("/")) throw new Error("offer_fulfillment_chat_missing");
    const chat = (await tx.get(db.collection("chats").doc(chatId))).data();
    if (chat?.tenantId !== input.tenantId || chat.isGroup === true) {
      throw new Error("offer_fulfillment_chat_changed");
    }
    const leadId = typeof chat.leadId === "string" && chat.leadId.trim() && !chat.leadId.includes("/")
      ? chat.leadId.trim() : null;
    const evidence = durableNext.customerRequest ? { ...draft, customerRequest: durableNext.customerRequest } : draft;
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "triage", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.update(taskRef, { status: "completed", result: evidence, completedCaseVersion: version, updatedAt: now });
    tx.create(resultEventRef, { tenantId: input.tenantId, caseId: input.caseId, sourceId: resultSourceId,
      kind: "specialist_result", referenceId: input.taskId, roleId: expectedRole, version, createdAt: now });
    createOfferFulfillmentReviewInTransaction(tx, { db, tenantId: input.tenantId, caseId: input.caseId,
      taskId: input.taskId, chatId, leadId, evidence, planVersionId: task.planVersionId,
      planRevision: task.planRevision, caseVersion: version });
    return { status: "completed" as const, evidence };
  });
}
