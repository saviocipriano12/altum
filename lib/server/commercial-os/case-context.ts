import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseEventKind, CaseOwner } from "./case-store";
import type { CaseHistoryEvidence } from "./case-history";
import { getCaseFacts, type CaseFact } from "./case-facts";
import { getCaseCommitments, type CaseCommitment } from "./case-commitments";
import type { CatalogTaskResult } from "./catalog-specialist";
import type { KnowledgeTaskResult } from "./knowledge-specialist";
import type { OfferTaskResult } from "./offer-specialist";
import type { OfferFulfillmentEvidence } from "./offer-fulfillment-specialist";
import { normalizeAppointmentLifecycleEvent, type AppointmentLifecycleEvent } from "./appointment-lifecycle";
import { getCatalogProductSelections, getCatalogVariantSelections,
  type CatalogProductSelection, type CatalogVariantSelection } from "./catalog-selection";
import { getOfferNextStepSelections, getOfferSelections,
  type OfferNextStepSelection, type OfferSelection } from "./offer-selection";

export type CaseContextMessage = {
  messageId: string;
  text: string;
  type: string;
  mediaName: string | null;
  deliveryStatus: string | null;
  evidenceLevel: "legacy_message_record";
};

export type CaseContextEvent = {
  version: number;
  kind: CaseEventKind | "owner_transferred" | "specialist_result";
  sourceId: string;
  referenceId: string;
  message: CaseContextMessage | null;
  requiresHumanReview?: true;
  lateProjection?: true;
  reason?: string;
  appointmentChange?: AppointmentLifecycleEvent;
  specialistRoleId?: string;
  specialistResult?: CatalogTaskResult | KnowledgeTaskResult | OfferTaskResult | OfferFulfillmentEvidence;
};

export type CommercialCaseContext = {
  tenantId: string;
  caseId: string;
  version: number;
  owner: CaseOwner | null;
  active: boolean;
  agentReturnVersion?: number;
  events: CaseContextEvent[];
  facts: CaseFact[];
  commitments: CaseCommitment[];
  catalogSelections: CatalogProductSelection[];
  catalogVariantSelections: CatalogVariantSelection[];
  offerSelections?: OfferSelection[];
  offerNextStepSelections?: OfferNextStepSelection[];
  hasEarlierEvents: boolean;
  recoveredHistory?: CaseHistoryEvidence;
};

function id(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${name}`);
  return normalized;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Assembles only source-backed history for one tenant and one commercial case. */
export async function getCommercialCaseContext(input: { tenantId: string; caseId: string; limit?: number },
  db: Firestore = adminDb): Promise<CommercialCaseContext> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const limit = input.limit ?? 40;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 80) throw new Error("invalid_context_limit");
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const caseSnapshot = await caseRef.get();
  const state = caseSnapshot.data();
  if (!state || state.tenantId !== tenantId || state.caseId !== caseId) throw new Error("case_not_found");
  if (!Number.isSafeInteger(state.version) || state.version < 1) throw new Error("invalid_case_version");
  const eventSnapshots = await caseRef.collection("events").where("version", "<=", state.version)
    .orderBy("version", "desc").limit(limit + 1).get();
  const selected = eventSnapshots.docs.slice(0, limit).reverse();
  const messageKinds = new Set(["customer_message", "human_message", "assistant_message", "automation_message"]);
  const messageIds = selected.filter((row) => messageKinds.has(row.data().kind)).map((row) => String(row.data().referenceId));
  const messages = messageIds.length ? await db.getAll(...messageIds.map((messageId) => db.collection("messages").doc(messageId))) : [];
  const taskIds = selected.filter((row) => row.data().kind === "specialist_result")
    .map((row) => String(row.data().referenceId));
  const tasks = taskIds.length ? await db.getAll(...taskIds.map((taskId) => caseRef.collection("tasks").doc(digest(taskId)))) : [];
  const [facts, commitments, catalogSelections, catalogVariantSelections, offerSelections,
    offerNextStepSelections] = await Promise.all([
    getCaseFacts({ tenantId, caseId }, db), getCaseCommitments({ tenantId, caseId }, db),
    getCatalogProductSelections({ tenantId, caseId }, db), getCatalogVariantSelections({ tenantId, caseId }, db),
    getOfferSelections({ tenantId, caseId }, db),
    getOfferNextStepSelections({ tenantId, caseId }, db),
  ]);
  if (facts.some((fact) => fact.caseVersion > state.version)) throw new Error("case_context_changed");
  if (commitments.some((commitment) => commitment.caseVersion > state.version)) throw new Error("case_context_changed");
  if (catalogSelections.some((selection) => selection.caseVersion > state.version)) throw new Error("case_context_changed");
  if (catalogVariantSelections.some((selection) => selection.caseVersion > state.version)) throw new Error("case_context_changed");
  if (offerSelections.some((selection) => selection.caseVersion > state.version)) throw new Error("case_context_changed");
  if (offerNextStepSelections.some((selection) => selection.caseVersion > state.version)) throw new Error("case_context_changed");
  const byId = new Map(messages.map((snapshot) => [snapshot.id, snapshot.data()]));
  const tasksById = new Map(tasks.map((snapshot, index) => [taskIds[index], snapshot.data()]));
  const events = selected.map((snapshot): CaseContextEvent => {
    const event = snapshot.data();
    if (event.tenantId !== tenantId || event.caseId !== caseId || !Number.isSafeInteger(event.version)) throw new Error("invalid_case_event_scope");
    if (event.kind === "owner_transferred") return { version: event.version, kind: event.kind,
      sourceId: `transfer:${event.transferId}`, referenceId: event.transferId, message: null, reason: String(event.reason || "") };
    if (event.kind === "system_event") {
      const appointmentChange = normalizeAppointmentLifecycleEvent(event.appointmentChange);
      return { version: event.version, kind: event.kind, sourceId: event.sourceId,
        referenceId: event.referenceId, message: null, ...(appointmentChange ? { appointmentChange } : {}) };
    }
    if (event.kind === "specialist_result") {
      const task = tasksById.get(event.referenceId);
      if (!task || task.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== event.referenceId ||
          task.status !== "completed" || task.roleId !== event.roleId || task.completedCaseVersion !== event.version ||
          !(task.roleId === "catalog"
            ? ["shopify_live", "shopify_variant_media", "shopify_purchase_link",
              "shopify_variant_alternatives", "catalog_blocked"].includes(task.result?.source)
            : task.roleId === "knowledge"
              ? ["tenant_knowledge", "knowledge_blocked"].includes(task.result?.source)
              : task.roleId === "offers"
                ? ["tenant_offer_directory", "offer_blocked"].includes(task.result?.source)
              : ["scheduling", "proposal"].includes(task.roleId)
                ? task.result?.source === "offer_fulfillment_draft"
              : false)) {
        throw new Error("specialist_result_missing_or_out_of_scope");
      }
      return { version: event.version, kind: event.kind, sourceId: event.sourceId,
        referenceId: event.referenceId, message: null, specialistRoleId: event.roleId,
        specialistResult: task.result as CatalogTaskResult | KnowledgeTaskResult | OfferTaskResult | OfferFulfillmentEvidence };
    }
    if (!messageKinds.has(event.kind)) throw new Error("unknown_case_event_kind");
    const message = byId.get(event.referenceId);
    if (!message || message.tenantId !== tenantId ||
        (state.primaryChatId && message.chatId !== state.primaryChatId)) throw new Error("case_event_message_missing_or_out_of_scope");
    const senderMatches = event.kind === "customer_message" ? message.sender === "client"
      : event.kind === "human_message" ? message.sender === "agent" && message.aiGenerated !== true && message.automationGenerated !== true
      : event.kind === "assistant_message" ? message.sender === "agent" && message.aiGenerated === true
      : message.sender === "agent" && message.automationGenerated === true;
    if (!senderMatches) throw new Error("case_event_sender_changed");
    return { version: event.version, kind: event.kind, sourceId: event.sourceId, referenceId: event.referenceId,
      ...(event.requiresHumanReview === true ? { requiresHumanReview: true as const } : {}),
      ...(event.lateProjection === true ? { lateProjection: true as const } : {}),
      message: { messageId: event.referenceId, text: String(message.text || "").slice(0, 6000),
        type: String(message.type || "text"), mediaName: typeof message.mediaName === "string" ? message.mediaName : null,
        deliveryStatus: typeof message.deliveryStatus === "string" ? message.deliveryStatus : null,
        evidenceLevel: "legacy_message_record" } };
  });
  return { tenantId, caseId, version: state.version, owner: state.owner ?? null, active: state.routeActive !== false,
    ...(state.agentReturn ? { agentReturnVersion: state.agentReturn.caseVersion } : {}),
    events, facts, commitments, catalogSelections, catalogVariantSelections, offerSelections,
    offerNextStepSelections,
    hasEarlierEvents: eventSnapshots.size > limit };
}
