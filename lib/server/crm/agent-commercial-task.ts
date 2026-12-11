import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { activityDateIso } from "@/lib/crm-activity";
import { withCommercialTaskIndex } from "@/lib/crm-task-index";
import { appointmentHandoffKind } from "@/lib/inbox-handoff-context";
import { prepareAppointmentHandoffTask } from "./appointment-handoff";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "./conversation-commercial-context";

export class AgentCommercialContextChanged extends Error {
  constructor(reason = "CRM_AGENT_COMMERCIAL_CONTEXT_CHANGED") { super(reason); }
}

export type AgentCommercialTaskInput = {
  tenantId: string; leadId: string; conversationFence?: ConversationCommercialFence;
  title: string; type: string; priority: string; dueAt?: Date | null; reasonCode: string; taskKey: string;
};

export const CUSTOMER_CALLBACK_REASON = "customer_requested_callback";
export const CUSTOMER_CALLBACK_TITLE = "Retorno solicitado pelo cliente";

export function pendingConversationTaskQuery(tenantId: string, leadId: string) {
  return adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId).where("status", "==", "pending");
}

export function matchingCustomerCallbackTask(rows: FirebaseFirestore.QueryDocumentSnapshot[], fence: ConversationCommercialFence) {
  return rows.find(row => {
    const generation = row.get("sourceLeadGeneration");
    return row.get("reasonCode") === CUSTOMER_CALLBACK_REASON && row.get("sourceChatId") === fence.chatId &&
      generation instanceof Timestamp && fence.leadGeneration.isEqual(generation);
  });
}

export function customerCallbackTaskKey(chatId: string) {
  const scope = chatId.slice(0, 120).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `${CUSTOMER_CALLBACK_REASON}:${scope || "default"}`;
}

export function taskRevision(row: FirebaseFirestore.DocumentSnapshot | undefined) {
  return row?.updateTime ? `${row.updateTime.seconds}:${row.updateTime.nanoseconds}` : null;
}

/** The observation, task, assignee and audit are committed under the same source.
 * Stable identity also preserves a seller's completion/edit on a later retry. */
export async function ensureConversationAgentTask(input: AgentCommercialTaskInput) {
  return adminDb.runTransaction(tx => writeConversationAgentTask(tx, input));
}

export async function writeConversationAgentTask(tx: FirebaseFirestore.Transaction, input: AgentCommercialTaskInput,
  review?: { userId: string; userName: string; expectedTaskRevision: string | null }) {
  const fence = input.conversationFence;
  if (!fence || fence.tenantId !== input.tenantId || fence.leadId !== input.leadId) throw new AgentCommercialContextChanged();
  const generation = (stamp: FirebaseFirestore.Timestamp) => [stamp.seconds, stamp.nanoseconds];
  const identity = [input.tenantId, input.leadId, generation(fence.leadGeneration), fence.chatId, generation(fence.chatGeneration), fence.messageId, input.taskKey];
  const taskRef = adminDb.collection("lead_tasks").doc(`agent_task_${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`);
  const leadRef = adminDb.collection("leads").doc(input.leadId);
  if (!await matchesConversationCommercialFence(tx, fence)) throw new AgentCommercialContextChanged();
  const lead = (await tx.get(leadRef)).data()!;
  const saved = await tx.get(taskRef);
  if (saved.exists) {
    if (saved.data()?.tenantId !== input.tenantId || saved.data()?.leadId !== input.leadId || saved.data()?.sourceMessageId !== fence.messageId) throw new Error("CRM_AGENT_TASK_IDENTITY_CONFLICT");
    return review ? taskRef.id : null;
  }
  const pending = await tx.get(pendingConversationTaskQuery(input.tenantId, input.leadId));
  if (review && input.reasonCode === CUSTOMER_CALLBACK_REASON) {
    const previous = matchingCustomerCallbackTask(pending.docs, fence);
    if (taskRevision(previous) !== review.expectedTaskRevision) throw new AgentCommercialContextChanged("customer_callback_task_changed");
    if (previous) {
      if (activityDateIso(previous.get("dueAt")) !== activityDateIso(input.dueAt)) {
        const version = Number(previous.get("version") || 0) + 1;
        tx.update(previous.ref, withCommercialTaskIndex({
          dueAt: input.dueAt || null, version, callbackMessageId: fence.messageId,
          updatedAt: FieldValue.serverTimestamp(), updatedBy: review.userId, updatedByName: review.userName,
        }, previous.data()));
        tx.create(leadRef.collection("events").doc(`task_updated_${previous.id}_${version}`), {
          tenantId: input.tenantId, type: "task_updated", title: "Horário do retorno atualizado", taskId: previous.id,
          evidenceMessageId: fence.messageId, sourceChatId: fence.chatId, actorId: review.userId, actorName: review.userName,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      return previous.id;
    }
  } else if (input.reasonCode === CUSTOMER_CALLBACK_REASON ? matchingCustomerCallbackTask(pending.docs, fence)
    : !appointmentHandoffKind(input.reasonCode) &&
      pending.docs.some(row => row.data().taskKey === input.taskKey || row.data().reasonCode === input.reasonCode)) {
    return null;
  }
  const appointmentRequest = await prepareAppointmentHandoffTask(tx, adminDb, fence, input.reasonCode);
  const ownerUserId = lead.assignedTo || lead.ownerId || lead.ownerUserId || review?.userId || null;
  tx.create(taskRef, withCommercialTaskIndex({
    tenantId: input.tenantId, leadId: input.leadId, contactId: fence.contactId,
    title: input.title, type: input.type, priority: input.priority, dueAt: input.dueAt || null,
    reasonCode: input.reasonCode, taskKey: input.taskKey, status: "pending", version: 1,
    source: "ai_sales_agent", sourceMessageId: fence.messageId, sourceChatId: fence.chatId,
    sourceLeadGeneration: fence.leadGeneration,
    ...(appointmentRequest ? { appointmentRequest } : {}),
    ownerUserId,
    ownerName: lead.ownerName || lead.owner || (ownerUserId === review?.userId ? review?.userName : null) || null,
    createdBy: review?.userId || "ai_sales_agent", createdByName: review?.userName || "AI Sales Agent", completedAt: null, canceledAt: null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  }));
  tx.create(leadRef.collection("events").doc(`task_created_${taskRef.id}`), {
    tenantId: input.tenantId, type: "crm_task_created", title: review ? "Retorno confirmado pela equipe" : "IA criou retorno", taskId: taskRef.id,
    detail: `${input.type}: ${input.title}`, reasonCode: input.reasonCode,
    evidenceMessageId: fence.messageId, sourceChatId: fence.chatId,
    actorId: review?.userId || "ai_sales_agent", actorName: review?.userName || "AI Sales Agent", createdAt: FieldValue.serverTimestamp(),
  });
  return taskRef.id;
}
