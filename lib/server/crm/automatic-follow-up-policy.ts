import "server-only";
import { createHash } from "node:crypto";
import { FieldValue, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { aiConversationTextIdentity } from "@/lib/server/ai/text-delivery";
import { closesAutomaticFollowUp, hasCustomerCallbackRequest, requestsTimeToDecide } from "@/lib/server/ai/conversation-policy";
import { observedMessageContent } from "@/lib/server/ai/inbound-enrichment-source";
import { getConversationTurnDocId } from "@/lib/server/ai/turn-coordinator";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { proactiveTime } from "@/lib/server/ai/proactive-activity";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { observationSnapshotVersion } from "./observation-receipt-identity";
import { loadTenantPipelineInTransaction, TenantPipelineConfigurationError } from "./pipeline";
import { protectsCustomerTiming, readBuyerIntent } from "@/lib/buyer-intent";
import { buyerIntentFence } from "./buyer-intent";
import { matchesConversationCommercialFence } from "./conversation-commercial-context";

export const automaticFollowUpCandidateType = "commercial_automatic_follow_up_candidate";
export const automaticFollowUpPolicyRef = (tenantId: string) => adminDb.collection("automatic_follow_up_policies").doc(tenantId);

export type AutomaticFollowUpProof = {
  revision: string;
  sourceMessageId: string;
  inboundMessageId: string;
  chatGeneration: string;
  leadId: string;
  leadGeneration: string;
};

export class AutomaticFollowUpUnavailable extends Error {
  constructor(message = "A autorização da retomada automática mudou.") { super(message); }
}

export function readAutomaticFollowUpPolicy(snapshot: DocumentSnapshot, tenantId: string) {
  const row = snapshot.data();
  const actorId = commercialRecordId(row?.actorId);
  const revision = commercialRecordId(row?.revision);
  const stageId = normalizePipelineStageId(row?.stageId, "");
  if (row?.tenantId !== tenantId || row.enabled !== true || !actorId || !revision || !stageId ||
      (row.hours !== 24 && row.hours !== 48) || !proactiveTime(row.activatedAt)) return null;
  const siteText = typeof row.siteText === "string" && row.siteText.trim() && row.siteText.length <= 1024 ? row.siteText.trim() : "";
  const channelId = commercialRecordId(row.whatsapp?.channelId);
  const templateId = commercialRecordId(row.whatsapp?.templateId);
  const whatsapp = channelId && templateId ? { channelId, templateId } : null;
  if (!siteText && !whatsapp) return null;
  return { actorId, revision, stageId, siteText, whatsapp, hours: row.hours as 24 | 48, activatedAt: proactiveTime(row.activatedAt) };
}

function allowsChat(policy: NonNullable<ReturnType<typeof readAutomaticFollowUpPolicy>>, chat: FirebaseFirestore.DocumentData) {
  return chat.channelScope !== "personal" && (chat.channel === "site_chat"
    ? Boolean(policy.siteText)
    : chat.channel === "whatsapp" && Boolean(policy.whatsapp && policy.whatsapp.channelId === chat.channelId));
}

function automaticReturnHold(inbound: DocumentSnapshot, tenantId: string, chatId: string, leadId: string) {
  const item = inbound.data();
  if (item?.tenantId !== tenantId || item.chatId !== chatId || (item.leadId != null && item.leadId !== leadId) ||
      item.sender !== "client" || item.deletedAt) return "A mensagem que originou o retorno deixou de estar disponível.";
  const content = observedMessageContent(item, inbound.createTime);
  if (String(item.type || "").toLowerCase() === "audio" && content.kind !== "audio_transcription") {
    return "O último áudio do cliente está sem transcrição confirmada.";
  }
  const message = content.text.trim();
  if (!message || /^\[[^[\]]+\]$/.test(message)) {
    return "A última mensagem do cliente não tem um texto para orientar o retorno.";
  }
  if (requestsTimeToDecide(message) || hasCustomerCallbackRequest(message)) {
    return "O cliente pediu tempo para decidir ou um retorno em outro horário.";
  }
  if (closesAutomaticFollowUp(message)) return "O cliente encerrou a conversa ou recusou a proposta.";
  return null;
}

async function savedCustomerTimingHold(tx: Transaction, tenantId: string, lead: DocumentSnapshot) {
  const intent = readBuyerIntent(lead.data() || {});
  return intent && intent.tenantId === tenantId && intent.leadId === lead.id && protectsCustomerTiming(intent) &&
    await matchesConversationCommercialFence(tx, buyerIntentFence(intent))
    ? "O cliente pediu tempo, um retorno específico ou encerrou a negociação. Confira a orientação registrada na conversa." : null;
}

async function assertNoAppointmentForAutomaticReturn(tx: Transaction, input: {
  tenantId: string; chat: DocumentSnapshot; lead: DocumentSnapshot; proof: AutomaticFollowUpProof;
}) {
  const { tenantId, chat, lead, proof } = input;
  // Times in older appointments can be timestamps or strings. A time range
  // from Firestore would only cover one representation.
  const appointments = await tx.get(adminDb.collection("appointments").where("tenantId", "==", tenantId).where("leadId", "==", lead.id)
    .select("status", "deletedAt", "startAt", "endAt", "completedAt", "sourceLeadGeneration", "sourceChatId", "sourceMessageId",
      "customerRequestUpdate.messageId", "requestedByCustomer"));
  const replyAt = proactiveTime(chat.get("lastAgentMessageAt"));
  const now = Date.now();
  for (const appointment of appointments.docs) {
    const row = appointment.data();
    if (row.deletedAt || (row.sourceLeadGeneration != null
      ? observationSnapshotVersion(row.sourceLeadGeneration) !== proof.leadGeneration
      : proactiveTime(appointment.createTime) < proactiveTime(lead.createTime))) continue;
    const status = String(row.status || "scheduled").toLowerCase();
    if (status === "draft" && row.requestedByCustomer === true && row.sourceChatId === chat.id &&
      (row.sourceMessageId === proof.inboundMessageId || row.customerRequestUpdate?.messageId === proof.inboundMessageId)) {
      throw new AutomaticFollowUpUnavailable("O cliente pediu uma reunião nesta conversa. Confira o pedido na Agenda.");
    }
    const start = proactiveTime(row.startAt);
    const end = proactiveTime(row.endAt);
    if (["scheduled", "confirmed"].includes(status) && start &&
      ((end > start ? end : start + 3_600_000) > now || (replyAt > 0 && start >= replyAt))) {
      throw new AutomaticFollowUpUnavailable("Esta oportunidade já tem uma reunião na Agenda.");
    }
    const completedAt = proactiveTime(row.completedAt) || end || start;
    if (status === "completed" && replyAt > 0 && completedAt >= replyAt) {
      throw new AutomaticFollowUpUnavailable("Já houve uma reunião nesta oportunidade depois da última resposta da IA.");
    }
  }
}

/** Persist alongside the accepted primary reply. A restart can resume the
 * scheduling request without replaying the outbound provider call. */
export async function readAutomaticFollowUpCandidate(tx: Transaction, input: {
  chat: DocumentSnapshot;
  message: DocumentSnapshot;
  patch: Record<string, unknown>;
}) {
  const { chat, message, patch } = input;
  const tenantId = commercialRecordId(patch.tenantId);
  const jobId = commercialRecordId(message.get("outboundJobId"));
  const chatRow = chat.data();
  const leadId = commercialRecordId(chatRow?.leadId);
  if (!tenantId || !jobId || !chatRow || chatRow.tenantId !== tenantId || patch.aiGenerated !== true ||
      patch.automationGenerated === true || patch.type !== "text" ||
      !["sent", "delivered", "read"].includes(String(patch.deliveryStatus)) ||
      !leadId || !["site_chat", "whatsapp"].includes(chatRow.channel)) return null;
  const policy = readAutomaticFollowUpPolicy(await tx.get(automaticFollowUpPolicyRef(tenantId)), tenantId);
  if (!policy || !allowsChat(policy, chatRow)) return null;
  const [outgoing, lead] = await Promise.all([
    tx.get(adminDb.collection("chat_outbound_jobs").doc(jobId)),
    tx.get(adminDb.collection("leads").doc(leadId)),
  ]);
  const inboundMessageId = commercialRecordId(outgoing.get("aiSourceMessageId"));
  if (!inboundMessageId || lead.get("tenantId") !== tenantId || lead.get("deletedAt") ||
      outgoing.get("origin") !== "ai" || outgoing.get("kind") !== "text" ||
      outgoing.get("handoffAckAuthorization") || outgoing.get("appointmentNoticeProof") ||
      outgoing.get("tenantId") !== tenantId || outgoing.get("chatId") !== chat.id || outgoing.get("messageId") !== message.id ||
      proactiveTime(outgoing.createTime) < policy.activatedAt ||
      aiConversationTextIdentity({ tenantId, chatId: chat.id, sourceMessageId: inboundMessageId, slot: "primary" }).jobId !== jobId) return null;
  const inbound = await tx.get(adminDb.collection("messages").doc(inboundMessageId));
  if (automaticReturnHold(inbound, tenantId, chat.id, leadId) || await savedCustomerTimingHold(tx, tenantId, lead)) return null;
  const chatGeneration = observationSnapshotVersion(chat.createTime);
  const proof = { revision: policy.revision, sourceMessageId: message.id, inboundMessageId, chatGeneration, leadId,
    leadGeneration: observationSnapshotVersion(lead.createTime) };
  const id = createHash("sha256").update(JSON.stringify([automaticFollowUpCandidateType, tenantId, chat.id, chatGeneration, message.id])).digest("hex");
  const ref = adminDb.collection("jobs").doc(id);
  if ((await tx.get(ref)).exists) return null;
  return { ref, row: { type: automaticFollowUpCandidateType, tenantId, chatId: chat.id, proof, status: "ready",
    executeAfter: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), attempts: 0 } };
}

export async function assertAutomaticFollowUpPolicy(tx: Transaction, input: {
  tenantId: string; userId: string; chat: DocumentSnapshot; lead: DocumentSnapshot; proof: AutomaticFollowUpProof;
}) {
  const { tenantId, userId, chat, lead, proof } = input;
  const chatRow = chat.data();
  const [policySnapshot, settings, state, turn, inbound] = await Promise.all([
    tx.get(automaticFollowUpPolicyRef(tenantId)),
    tx.get(adminDb.collection("tenant_settings").doc(tenantId)),
    tx.get(adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chat.id))),
    tx.get(adminDb.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, chat.id))),
    tx.get(adminDb.collection("messages").doc(proof.inboundMessageId)),
  ]);
  const policy = readAutomaticFollowUpPolicy(policySnapshot, tenantId);
  const ai = settings.get("ai") || {};
  if (!policy || policy.actorId !== userId || policy.revision !== proof.revision || !chatRow || !allowsChat(policy, chatRow) ||
      chatRow.tenantId !== tenantId || chatRow.lastAgentMessageId !== proof.sourceMessageId ||
      observationSnapshotVersion(chat.createTime) !== proof.chatGeneration || lead.get("tenantId") !== tenantId ||
      lead.id !== proof.leadId || observationSnapshotVersion(lead.createTime) !== proof.leadGeneration ||
      normalizePipelineStageId(lead.get("pipelineStage") || lead.get("stage"), "") !== policy.stageId ||
      turn.get("tenantId") !== tenantId || turn.get("chatId") !== chat.id || turn.get("latestMessageId") !== proof.inboundMessageId ||
      (state.exists && (state.get("tenantId") !== tenantId || state.get("chatId") !== chat.id || state.get("aiEnabled") === false ||
        state.get("handoffQueueActive") === true || state.get("humanOwnerUserId") || proactiveTime(state.get("pausedUntil")) > Date.now())) ||
      settings.get("aiEnabled") === false || ai.enabled === false || ai.responsePaused === true ||
      ai.operatingProfile?.rolloutMode === "shadow" || ai.rolloutMode === "shadow" ||
      ai.testOnly === true || ai.operatingProfile?.testOnly === true) {
    throw new AutomaticFollowUpUnavailable();
  }
  await assertTenantModule(tenantId, "ai");
  const hold = automaticReturnHold(inbound, tenantId, chat.id, lead.id) || await savedCustomerTimingHold(tx, tenantId, lead);
  if (hold) throw new AutomaticFollowUpUnavailable(hold);
  const { stages } = await loadTenantPipelineInTransaction(tx, tenantId).catch(error => {
    if (error instanceof TenantPipelineConfigurationError) {
      throw new AutomaticFollowUpUnavailable("O funil da empresa precisa de revisão para retomar automaticamente.");
    }
    throw error;
  });
  if (!stages.some(stage => stage.id === policy.stageId && !stage.isTerminal)) {
    throw new AutomaticFollowUpUnavailable("A etapa escolhida para a retomada automática mudou.");
  }
  await assertNoAppointmentForAutomaticReturn(tx, input);
  return policy;
}
