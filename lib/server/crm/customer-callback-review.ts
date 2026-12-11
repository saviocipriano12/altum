import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { appointmentTimeZone } from "@/lib/appointment-clock";
import { readExplicitAppointmentPreference } from "@/lib/appointment-preference";
import { activityDateIso } from "@/lib/crm-activity";
import { callbackReviewBinding } from "@/lib/server/ai/action-approval";
import { classifyConversationTurn, customerCallbackTiming, hasCustomerCallbackRequest } from "@/lib/server/ai/conversation-policy";
import { observedMessageContent } from "@/lib/server/ai/inbound-enrichment-source";
import { getConversationTurnDocId } from "@/lib/server/ai/turn-coordinator";
import { assertAssignedCommercialRecordAccess, readChatCommercialAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority, readTransactionalTenantSettings } from "@/lib/server/tenant-operation-authority";
import { assertTenantCapability } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import {
  AgentCommercialContextChanged, CUSTOMER_CALLBACK_REASON, CUSTOMER_CALLBACK_TITLE, customerCallbackTaskKey,
  matchingCustomerCallbackTask, pendingConversationTaskQuery, taskRevision, writeConversationAgentTask,
} from "./agent-commercial-task";
import { messageInCommercialTarget, readUnambiguousConversationLead, type ConversationCommercialFence } from "./conversation-commercial-context";
import { conversationMessageReference, observationSnapshotVersion } from "./observation-receipt-identity";
import type { InboxHandoffSource } from "@/lib/inbox-handoff-context";

type Scope = { tenantId: string; chatId: string; userId: string };
type Choice = "confirm" | "dismiss";

export class CallbackReviewChanged extends Error {
  constructor() { super("O pedido ou a tarefa mudou. Confira o horário atualizado antes de revisar."); }
}

export type CustomerCallbackReview = {
  id: string;
  dueAt: string;
  timeZone: string;
  existingTask: { dueAt: string | null; revision: string } | null;
  source: InboxHandoffSource;
};

const safeId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() && !value.includes("/");
const millis = (value: unknown) => value instanceof Timestamp ? value.toMillis() : Date.parse(activityDateIso(value) || "");
const approvals = () => adminDb.collection("ai_action_approvals");

async function reviewScope(tx: FirebaseFirestore.Transaction, scope: Scope) {
  const membership = await assertTransactionalTenantAuthority(tx, { ...scope, capability: "edit_leads", module: "crm" });
  assertTenantCapability(membership, "respond_inbox");
  await assertTenantModule(scope.tenantId, "inbox");
  const { chat } = await readChatCommercialAccess({ ...scope, membership, transaction: tx });
  if (chat.deletedAt || chat.opportunityUnlinked === true) return null;
  const target = await readUnambiguousConversationLead(tx, scope);
  if (!target.ok) return null;
  const lead = (await tx.get(adminDb.collection("leads").doc(target.leadId))).data()!;
  assertAssignedCommercialRecordAccess(membership, scope.userId, lead);
  return target;
}

function readTiming(doc: FirebaseFirestore.DocumentSnapshot) {
  const row = doc.data()!;
  const content = observedMessageContent(row, doc.createTime);
  const messageType = String(row.type || "text").toLowerCase();
  const trustedText = messageType === "text" || content.kind === "audio_transcription";
  const kind = classifyConversationTurn(content.text, messageType, content.kind === "audio_transcription").kind;
  return { text: content.text, kind, trustedText };
}

function interruptsCallback(timing: ReturnType<typeof readTiming>) {
  const text = timing.text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return timing.kind === "decision_pause" || timing.kind === "customer_callback" ||
    (timing.trustedText && hasCustomerCallbackRequest(timing.text)) ||
    /\b(?:nao (?:precisa|quero que) (?:mais )?(?:me )?(?:ligar|ligue|chamar|chame|retornar)|nao me (?:liga|ligue|chama|chame)|cancele? (?:o )?retorno)\b/.test(text);
}

async function currentReview(tx: FirebaseFirestore.Transaction, scope: Scope, target: NonNullable<Awaited<ReturnType<typeof reviewScope>>>) {
  const result = await tx.get(approvals().where("tenantId", "==", scope.tenantId)
    .where("chatId", "==", scope.chatId).where("actionKind", "==", "create_follow_up"));
  const candidate = result.docs.filter(doc => doc.get("leadId") === target.leadId && safeId(doc.get("messageId")) && typeof doc.get("dueAt") === "string")
    .sort((a, b) => millis(b.get("createdAt")) - millis(a.get("createdAt")) || b.id.localeCompare(a.id))[0];
  if (candidate?.get("status") !== "pending") return null;
  const messageId = candidate.get("messageId") as string;
  const message = await tx.get(adminDb.collection("messages").doc(messageId));
  const row = message.data();
  const source = conversationMessageReference(messageId, message.createTime, message.updateTime);
  if (!row || row.tenantId !== scope.tenantId || row.chatId !== scope.chatId || row.sender !== "client" ||
      !source || !message.updateTime || !message.createTime || !messageInCommercialTarget(message, target)) return null;
  const fence: ConversationCommercialFence = {
    tenantId: scope.tenantId, chatId: scope.chatId, leadId: target.leadId, leadGeneration: target.generation, chatGeneration: target.chatGeneration,
    contactId: target.contactId, contactGeneration: target.contactGeneration, selectionId: target.selectionId,
    messageId, messageVersion: message.updateTime,
  };
  const savedBinding = candidate.get("callbackSource");
  if (savedBinding) {
    if (Object.entries(callbackReviewBinding(fence)).some(([key, value]) => value !== savedBinding[key])) return null;
  } else {
    // An older proposal had no source versions. It can only authorize an unchanged occurrence from before its creation.
    const proposed = millis(candidate.get("createdAt"));
    if (!Number.isFinite(proposed) || [message.updateTime, target.generation, target.chatGeneration].some(stamp => stamp.toMillis() > proposed)) return null;
  }
  const [settings, turn] = await Promise.all([
    readTransactionalTenantSettings(tx, scope.tenantId),
    tx.get(adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(scope.tenantId, scope.chatId))),
  ]);
  const timeZone = appointmentTimeZone(settings?.timezone);
  const request = readTiming(message);
  const timing = request.kind === "customer_callback" ? customerCallbackTiming(request.text) : null;
  const receivedAt = millis(row.createdAt ?? row.receivedAt ?? row.timestamp);
  const dueAt = timing && timeZone ? readExplicitAppointmentPreference(timing, receivedAt, timeZone)?.startAt : null;
  if (!timeZone || !dueAt || dueAt !== candidate.get("dueAt") || Date.parse(dueAt) <= Date.now()) return null;
  const lastSourceTime = message.createTime;
  const changedBy = (doc: FirebaseFirestore.DocumentSnapshot) => {
    const incoming = doc.data();
    return doc.id !== messageId && incoming?.tenantId === scope.tenantId && incoming.chatId === scope.chatId && incoming.sender === "client" &&
      doc.createTime && doc.createTime.valueOf() > lastSourceTime.valueOf() && messageInCommercialTarget(doc, target) &&
      interruptsCallback(readTiming(doc));
  };
  // Check the replies since this request. A later acknowledgement does not revive an earlier cancellation.
  const later = await tx.get(adminDb.collection("messages").where("tenantId", "==", scope.tenantId)
    .where("chatId", "==", scope.chatId).where("sender", "==", "client").where("createdAt", ">=", Timestamp.fromMillis(receivedAt))
    .orderBy("createdAt", "desc").limit(40));
  if (later.size === 40 || later.docs.some(changedBy)) return null;
  const latestId = turn.get("latestMessageId");
  if (safeId(latestId) && latestId !== messageId && !later.docs.some(doc => doc.id === latestId)) {
    const latest = await tx.get(adminDb.collection("messages").doc(latestId));
    if (changedBy(latest)) return null;
  }
  const pending = await tx.get(pendingConversationTaskQuery(scope.tenantId, target.leadId));
  const task = matchingCustomerCallbackTask(pending.docs, fence);
  const revision = taskRevision(task);
  const view: CustomerCallbackReview = {
    id: candidate.id, dueAt, timeZone,
    existingTask: task && revision ? { dueAt: activityDateIso(task.get("dueAt")), revision } : null,
    source,
  };
  return { view, fence, candidate };
}

export async function readCustomerCallbackReview(scope: Scope) {
  return adminDb.runTransaction(async tx => {
    const target = await reviewScope(tx, scope);
    return target ? (await currentReview(tx, scope, target))?.view || null : null;
  }, { readOnly: true });
}

export async function resolveCustomerCallbackReview(scope: Scope & { userName: string }, input: {
  id: string; choice: Choice; expectedTaskRevision: string | null;
}) {
  return adminDb.runTransaction(async tx => {
    const target = await reviewScope(tx, scope);
    if (!target) throw new CallbackReviewChanged();
    const existing = await tx.get(approvals().doc(input.id));
    const row = existing.data();
    if (row?.tenantId !== scope.tenantId || row.chatId !== scope.chatId || row.leadId !== target.leadId ||
        row.actionKind !== "create_follow_up" || typeof row.dueAt !== "string") throw new CallbackReviewChanged();
    const status = input.choice === "confirm" ? "confirmed" : "dismissed";
    if (row.status === status && row.reviewedBy === scope.userId) {
      const binding = row.callbackSource;
      if (!binding || binding.chat !== observationSnapshotVersion(target.chatGeneration) ||
          binding.lead !== observationSnapshotVersion(target.generation) || binding.contact !== (target.contactId || "") ||
          binding.contactGeneration !== observationSnapshotVersion(target.contactGeneration) || binding.selection !== (target.selectionId || "")) {
        throw new CallbackReviewChanged();
      }
      return { status, taskId: typeof row.taskId === "string" ? row.taskId : null, leadId: target.leadId };
    }
    const current = await currentReview(tx, scope, target);
    if (current?.candidate.id !== input.id || (current.view.existingTask?.revision || null) !== input.expectedTaskRevision) throw new CallbackReviewChanged();
    let taskId: string | null = null;
    if (input.choice === "confirm") {
      try {
        taskId = await writeConversationAgentTask(tx, {
          conversationFence: current.fence, tenantId: scope.tenantId, leadId: target.leadId,
          title: CUSTOMER_CALLBACK_TITLE, type: "follow_up", priority: "medium", dueAt: new Date(current.view.dueAt),
          reasonCode: CUSTOMER_CALLBACK_REASON, taskKey: customerCallbackTaskKey(scope.chatId),
        }, { userId: scope.userId, userName: scope.userName, expectedTaskRevision: input.expectedTaskRevision });
      } catch (error) {
        if (error instanceof AgentCommercialContextChanged) throw new CallbackReviewChanged();
        throw error;
      }
      if (!taskId) throw new CallbackReviewChanged();
    }
    tx.update(existing.ref, { status, taskId, callbackSource: callbackReviewBinding(current.fence), reviewedBy: scope.userId,
      reviewedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return { status, taskId, leadId: target.leadId };
  });
}
