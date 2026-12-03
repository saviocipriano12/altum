import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseOwner } from "./case-store";
import { operatingPlanRefs, type OperatingPlanVersion } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";
import { catalogSizeInquiry } from "./catalog-selection";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export async function createCommercialSpecialistTask(input: {
  tenantId: string; caseId: string; taskId: string; sourceId: string; roleId: string;
  request: string; requestedBy: CaseOwner; expectedVersion: number;
  planVersionId: string; planRevision: number;
  taskKind?: "generic" | "offer_search" | "offer_appointment" | "offer_proposal" |
    "catalog_purchase_link" | "catalog_variant_alternatives" | "catalog_variant_photo" | "catalog_more_variant_media";
  selectionSourceId?: string;
  requestedSize?: string;
}, db: Firestore = adminDb) {
  const request = input.request.trim();
  if (!request || request.length > 500) throw new Error("invalid_specialist_request");
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskKind = input.taskKind || "generic";
  if (["offer_appointment", "offer_proposal", "catalog_purchase_link", "catalog_variant_alternatives", "catalog_variant_photo", "catalog_more_variant_media"].includes(taskKind) && (!input.selectionSourceId ||
      input.selectionSourceId.includes("/") || input.selectionSourceId.length > 240)) {
    throw new Error("invalid_specialist_selection_source");
  }
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const { headRef, versionRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, taskSnapshot, sourceSnapshot, headSnapshot, planSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(taskRef), tx.get(caseRef.collection("events").doc(digest(input.sourceId))),
      tx.get(headRef), tx.get(versionRef(input.planVersionId)),
    ]);
    if (taskSnapshot.exists) {
      const previous = taskSnapshot.data();
      if (previous?.tenantId !== input.tenantId || previous?.caseId !== input.caseId ||
          previous?.taskId !== input.taskId || previous?.sourceId !== input.sourceId ||
          previous?.roleId !== input.roleId || previous?.request !== request ||
          (previous?.taskKind || "generic") !== taskKind ||
          String(previous?.selectionSourceId || "") !== String(input.selectionSourceId || "") ||
          previous?.requestedSize !== input.requestedSize) {
        throw new Error("specialist_task_conflict");
      }
      return { status: "duplicate" as const, taskId: input.taskId };
    }
    const state = caseSnapshot.data(), source = sourceSnapshot.data(), head = headSnapshot.data();
    if (state?.tenantId !== input.tenantId || state?.caseId !== input.caseId ||
        state?.version !== input.expectedVersion || state?.routeActive === false ||
        state?.owner?.kind !== input.requestedBy.kind || state?.owner?.id !== input.requestedBy.id) {
      throw new Error("stale_specialist_task");
    }
    if (source?.tenantId !== input.tenantId || source?.caseId !== input.caseId ||
        source?.sourceId !== input.sourceId ||
        !["customer_message", "specialist_result"].includes(source?.kind)) {
      throw new Error("invalid_specialist_source");
    }
    if (input.requestedSize !== undefined) {
      if (taskKind !== "catalog_variant_alternatives" || source.kind !== "customer_message" ||
          source.requiresHumanReview || typeof source.referenceId !== "string" || !source.referenceId) {
        throw new Error("invalid_specialist_size_source");
      }
      const message = (await tx.get(db.collection("messages").doc(source.referenceId))).data();
      if (message?.tenantId !== input.tenantId || message.chatId !== state.primaryChatId || message.sender !== "client" ||
          typeof message.text !== "string" || catalogSizeInquiry(message.text) !== input.requestedSize) {
        throw new Error("invalid_specialist_size_source");
      }
    }
    if (head?.tenantId !== input.tenantId || head?.activeVersionId !== input.planVersionId ||
        head?.revision !== input.planRevision) throw new Error("stale_specialist_plan");
    const plan = planSnapshot.data() as OperatingPlanVersion | undefined;
    const role = plan?.tenantId === input.tenantId && plan.versionId === input.planVersionId
      ? plan.roles.find((item) => item.roleId === input.roleId) : null;
    const assignee = role?.assignees[0];
    if (!assignee) throw new Error("specialist_unavailable");
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "awaiting_specialist", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.create(taskRef, { tenantId: input.tenantId, caseId: input.caseId, taskId: input.taskId,
      sourceId: input.sourceId, roleId: input.roleId, request, requestedBy: input.requestedBy,
      taskKind, ...(input.selectionSourceId ? { selectionSourceId: input.selectionSourceId } : {}),
      ...(input.requestedSize ? { requestedSize: input.requestedSize } : {}),
      assignedTo: assignee, status: "pending", caseVersion: version, planVersionId: input.planVersionId,
      planRevision: input.planRevision, createdAt: now, updatedAt: now });
    return { status: "created" as const, taskId: input.taskId };
  });
}
