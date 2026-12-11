import { createHash } from "node:crypto";
import { Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { AppointmentCustomerReview } from "@/lib/appointment-request";
import { conversationSourceHref, isConversationMessageId, scopeConversationSourceHref } from "@/lib/conversation-source-link";
import { observationSnapshotVersion } from "./observation-receipt-identity";

function generationOf(message: DocumentSnapshot) {
  const born = message.createTime;
  return born ? `${String(born.seconds).padStart(12, "0")}:${String(born.nanoseconds).padStart(9, "0")}` : "";
}

export async function readAppointmentCustomerEvidence(tx: Transaction, appointment: DocumentSnapshot, input: {tenantId: string; leadId: string}) {
  const chatId = appointment.get("sourceChatId"), messageId = appointment.get("sourceMessageId");
  if (!conversationSourceHref(chatId) || !isConversationMessageId(messageId)) return null;
  const [chat, source] = await tx.getAll(adminDb.collection("chats").doc(chatId), adminDb.collection("messages").doc(messageId));
  const generation = generationOf(source), sourceRevision = observationSnapshotVersion(source.updateTime);
  const originalTime = source.get("createdAt");
  if (chat.get("tenantId") !== input.tenantId || chat.get("leadId") !== input.leadId || chat.get("deletedAt") ||
    chat.get("opportunityUnlinked") || chat.get("isGroup") || chat.get("groupJid") ||
    source.get("tenantId") !== input.tenantId || source.get("chatId") !== chatId || source.get("sender") !== "client" ||
    source.get("deletedAt") || source.get("leadId") && source.get("leadId") !== input.leadId ||
    !generation || generation !== appointment.get("sourceMessageGeneration") ||
    sourceRevision !== appointment.get("sourceMessageRevision") || !(originalTime instanceof Timestamp)) return null;

  const updates = await tx.get(adminDb.collection("messages").where("tenantId", "==", input.tenantId)
    .where("chatId", "==", chatId).where("sender", "==", "client").where("createdAt", ">=", originalTime).orderBy("createdAt", "desc")
    .select("leadId", "createdAt", "type", "text", "message", "body", "content", "caption", "deletedAt", "recoveredForHistory"));
  const newer = updates.docs.filter(row => row.id !== messageId && row.get("recoveredForHistory") !== true &&
    (!row.get("leadId") || row.get("leadId") === input.leadId));
  const evidence = createHash("sha256").update(JSON.stringify([chatId, messageId, generation, sourceRevision,
    newer.map(row => [row.id, observationSnapshotVersion(row.updateTime)])])).digest("hex");
  return { chat, source, newer, evidence };
}

export function appointmentCustomerReview(appointment: DocumentSnapshot, input: {tenantId: string; userId: string},
  context: NonNullable<Awaited<ReturnType<typeof readAppointmentCustomerEvidence>>>): AppointmentCustomerReview | null {
  const { chat, source, newer, evidence } = context;
  if (!newer.length || appointment.get("reviewedCustomerEvidence") === evidence) return null;
  const revision = createHash("sha256").update(JSON.stringify([appointment.ref.path, observationSnapshotVersion(appointment.updateTime),
    input.userId, evidence])).digest("hex");
  const messages = newer.slice(0, 3).reverse().map(row => {
    const text = ["text", "message", "body", "content", "caption"].map(field => row.get(field))
      .find(value => typeof value === "string" && value.trim());
    return {id: row.id, text: row.get("deletedAt") ? "Mensagem apagada" : typeof text === "string" ? text.trim().slice(0, 600) :
      row.get("type") === "audio" ? "Mensagem de áudio" : "Mensagem sem texto"};
  });
  const anchor = newer.find(row => !row.get("deletedAt")) ?? source;
  const href = conversationSourceHref(chat.id, anchor.id, generationOf(anchor), observationSnapshotVersion(anchor.updateTime));
  return {revision, messages, messageCount: newer.length, conversationHref: scopeConversationSourceHref(href, input.tenantId)!};
}
