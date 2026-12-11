import "server-only";

import { createHash } from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { appointmentDateIso, appointmentTimeZone } from "@/lib/appointment-clock";
import { sameAppointmentNoticeProof, type AppointmentNoticeProof } from "@/lib/appointment-notice-proof";
import { parseAppointmentStatusRequest } from "@/lib/server/commercial-os/appointment-status";
import { formatAppointmentSlot } from "@/lib/server/commercial-os/offer-fulfillment-confirmation";
import { getTenantEntitlements } from "@/lib/server/tenant-entitlements";
import { messageInCommercialTarget, readMatchingCommercialFenceTarget, readUnambiguousConversationLead,
  type ConversationCommercialFence } from "./conversation-commercial-context";
import { observationSnapshotVersion } from "./observation-receipt-identity";

type Inquiry = { tenantId: string; chatId: string; sourceMessageId: string };

export const unverifiedAppointmentStatusReply = "Não consegui confirmar o horário do compromisso nesta conversa.";

function replyForStatus(row: FirebaseFirestore.DocumentSnapshot, timeZone: string | null, now: number) {
  const status = row.get("status");
  if (status === "draft") return "Seu pedido de reunião está registrado e ainda aguarda confirmação de horário.";
  if (status === "canceled") return "Seu compromisso consta como cancelado na Agenda.";
  if (status === "completed") return "Seu compromisso consta como concluído na Agenda.";
  if (status === "no_show") return "Seu compromisso consta como não realizado na Agenda.";
  if (!["scheduled", "confirmed"].includes(status)) return null;
  const startAt = appointmentDateIso(row.get("startAt")), endAt = appointmentDateIso(row.get("endAt"));
  if (!timeZone || !startAt || !endAt || startAt >= endAt) return null;
  if (Date.parse(endAt) <= now) return "O horário registrado na Agenda já passou. Ainda não consigo confirmar o desfecho por aqui.";
  const name = status === "confirmed" ? "confirmado" : "agendado";
  return `Seu compromisso está ${name} para ${formatAppointmentSlot({ startAt, endAt, timeZone })}.`;
}

async function readAppointmentStatus(tx: Transaction, input: Inquiry, fence?: ConversationCommercialFence) {
  const { tenantId, chatId, sourceMessageId } = input;
  const target = fence ? await readMatchingCommercialFenceTarget(tx, fence) : await readUnambiguousConversationLead(tx, input);
  if (!target?.ok || target.selectionId || !(await getTenantEntitlements(tenantId, tx)).modules.crm) return null;
  const [chat, message, settings, records] = await Promise.all([
    tx.get(adminDb.collection("chats").doc(chatId)),
    tx.get(adminDb.collection("messages").doc(sourceMessageId)),
    tx.get(adminDb.collection("tenant_settings").doc(tenantId)),
    tx.get(adminDb.collection("appointments").where("tenantId", "==", tenantId).where("leadId", "==", target.leadId)
      .where("sourceChatId", "==", chatId).limit(25)),
  ]);
  const inquiry = message.get("text");
  const request = typeof inquiry === "string" ? parseAppointmentStatusRequest(inquiry) : null;
  if (!request || request.detail || request.offerName || message.get("tenantId") !== tenantId || message.get("chatId") !== chatId ||
    message.get("sender") !== "client" || message.get("type") !== "text" ||
    message.get("deletedAt") || message.get("deleted") || message.get("isDeleted") || message.get("contentUnavailable") ||
    !messageInCommercialTarget(message, target) || records.size === 25) return null;

  const candidates = records.docs.filter(row =>
    row.createTime.toMillis() >= target.chatGeneration.toMillis() && row.get("sourceLeadGeneration")?.isEqual?.(target.generation));
  const now = Date.now();
  const current = candidates.filter(row => row.get("status") === "draft" ||
    (["scheduled", "confirmed"].includes(row.get("status")) && Date.parse(row.get("endAt") || "") > now));
  const selection = current.length ? current : candidates;
  if (selection.length !== 1) return null;
  const [record] = selection;
  const text = replyForStatus(record, appointmentTimeZone(settings.get("timezone")), now);
  if (!text) return null;
  const destination = [chat.get("channel"), chat.get("channelId"), chat.get("channelPhoneNumberId"),
    chat.get("channelExternalAccountId"), chat.get("contactPhone"), chat.get("contactExternalId")];
  const revision = createHash("sha256").update(JSON.stringify([
    tenantId, chatId, target.leadId, observationSnapshotVersion(target.generation), observationSnapshotVersion(target.chatGeneration),
    destination, sourceMessageId, observationSnapshotVersion(message.updateTime), record.id,
    observationSnapshotVersion(record.updateTime), text,
  ])).digest("hex");
  const proof: AppointmentNoticeProof = { appointmentId: record.id, revision, kind: "status" };
  return { text, proof };
}

export function prepareAiAppointmentStatus(fence: ConversationCommercialFence) {
  return adminDb.runTransaction(tx => readAppointmentStatus(tx, {
    tenantId: fence.tenantId, chatId: fence.chatId, sourceMessageId: fence.messageId,
  }, fence), { readOnly: true });
}

export async function isCurrentAiAppointmentStatus(tx: Transaction, input: Inquiry & { proof: AppointmentNoticeProof; text: unknown }) {
  const prepared = await readAppointmentStatus(tx, input);
  return prepared?.text === input.text && sameAppointmentNoticeProof(prepared?.proof, input.proof);
}
