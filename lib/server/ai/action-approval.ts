import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { AiActionPlan } from "@/lib/server/ai/action-plan";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";

export const AI_ACTION_APPROVAL_VERSION = "ai-action-approval-v1" as const;

function approvalId(tenantId: string, idempotencyKey: string) {
  return `${tenantId}_${idempotencyKey}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 240);
}

export function callbackReviewBinding(fence: ConversationCommercialFence) {
  return {
    chat: observationSnapshotVersion(fence.chatGeneration),
    lead: observationSnapshotVersion(fence.leadGeneration),
    contact: fence.contactId || "",
    contactGeneration: observationSnapshotVersion(fence.contactGeneration),
    selection: fence.selectionId || "",
    message: observationSnapshotVersion(fence.messageVersion),
  };
}

export async function ensureAiActionApprovals(plan: AiActionPlan, fence?: ConversationCommercialFence, changedCallback = false) {
  const pendingSteps = plan.steps.filter((step) => changedCallback
    ? step.kind === "create_follow_up" && step.authorization === "ready" && step.dueAt
    : step.authorization === "approval_required");
  await Promise.all(pendingSteps.map(async (step) => {
    const ref = adminDb.collection("ai_action_approvals").doc(approvalId(plan.tenantId, step.idempotencyKey));
    await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const data = snapshot.data() as Record<string, unknown>;
        if (data.tenantId !== plan.tenantId) throw new Error("action_approval_tenant_mismatch");
        return;
      }
      const callbackSource = step.kind === "create_follow_up" && step.dueAt && fence?.messageId === plan.messageId
        ? callbackReviewBinding(fence) : null;
      if (callbackSource && !await matchesConversationCommercialFence(transaction, fence!)) return;
      transaction.create(ref, {
        schemaVersion: AI_ACTION_APPROVAL_VERSION,
        tenantId: plan.tenantId,
        chatId: plan.chatId,
        messageId: plan.messageId,
        leadId: plan.leadId,
        planFingerprint: plan.fingerprint,
        stepId: step.id,
        actionKind: step.kind,
        risk: step.risk,
        reason: changedCallback ? "customer_callback_time_change" : step.authorizationReason,
        preconditions: step.preconditions,
        expectedEvidence: step.expectedEvidence,
        ...(step.dueAt ? { dueAt: step.dueAt } : {}),
        ...(callbackSource ? { callbackSource } : {}),
        compensation: step.compensation,
        idempotencyKey: step.idempotencyKey,
        status: "pending",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  }));
  return pendingSteps.map((step) => step.kind);
}
