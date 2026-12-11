import { createHash } from "node:crypto";
import type { DocumentData, DocumentReference, DocumentSnapshot, Firestore, Timestamp, Transaction } from "firebase-admin/firestore";
import { currentChatAuthority } from "@/lib/server/current-chat-authority";
import type { CommercialHandoffPacket } from "./handoff-packet";

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const isHandoffId = (value: unknown): value is string => typeof value === "string" && /^[^/\s]{1,240}$/.test(value);

export async function readHandoffChatAuthority(tx: Transaction, db: Firestore, tenantId: string, chat: DocumentData,
  loadedChannel?: DocumentSnapshot) {
  const channels = new Map<string, DocumentData>();
  const channelId = chat.channelId;
  if (isHandoffId(channelId)) {
    const snapshot = loadedChannel?.id === channelId ? loadedChannel : await tx.get(db.collection("tenant_channels").doc(channelId));
    const channel = snapshot.data();
    if (channel) channels.set(channelId, channel);
  }
  return currentChatAuthority(tenantId, chat, channels);
}

const messageKinds = new Set(["customer_message", "human_message", "assistant_message", "automation_message"]);
type LiveEvidence = { kind: string; referenceId: string; version: number; text?: string; crmCorrection?: boolean;
  messageCreatedAt?: Timestamp; messageUpdatedAt?: Timestamp };
type MessageScope = { tenantId: string; chatId: string; caseId: string; caseVersion: number };

function senderMatches(kind: string, message: FirebaseFirestore.DocumentData) {
  if (kind === "customer_message") return message.sender === "client";
  if (message.sender !== "agent") return false;
  if (kind === "assistant_message") return message.aiGenerated === true;
  if (kind === "automation_message") return message.automationGenerated === true;
  return kind === "human_message" && message.aiGenerated !== true && message.automationGenerated !== true;
}

export function isVisibleCommercialMessage(message: DocumentData | undefined): message is DocumentData {
  return Boolean(message && !message.deletedAt && message.deleted !== true && message.isDeleted !== true &&
    message.contentUnavailable !== true && message.isInternal !== true && message.internal !== true);
}

/** Re-read the source records in the same snapshot as the case or notice claim. */
export async function readCurrentHandoffSources(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  scope: MessageScope, sourceIds: unknown[]) {
  const ids = [...new Set(sourceIds.filter(isHandoffId))];
  const evidence = new Map<string, LiveEvidence>();
  if (!ids.length) return evidence;
  const sources = await tx.getAll(...ids.map(id => caseRef.collection("events").doc(hash(id))));
  const events = sources.flatMap((snapshot, index) => {
    const row = snapshot.data();
    if (!row || row.tenantId !== scope.tenantId || row.caseId !== scope.caseId || row.sourceId !== ids[index] ||
        !Number.isSafeInteger(row.version) || row.version > scope.caseVersion || row.version < 1 ||
        !isHandoffId(row.referenceId)) return [];
    if (row.kind === "system_event" && row.type === "crm_field_corrected") {
      evidence.set(row.sourceId, { kind: row.kind, referenceId: row.referenceId, version: row.version, crmCorrection: true });
    }
    return messageKinds.has(row.kind) ? [row] : [];
  });
  if (!events.length) return evidence;
  const idsForMessages = [...new Set(events.map(row => String(row.referenceId)))];
  const messages = await tx.getAll(...idsForMessages.map(id => db.collection("messages").doc(id)));
  const byId = new Map(messages.map(snapshot => [snapshot.id, snapshot]));
  for (const row of events) {
    const snapshot = byId.get(row.referenceId);
    const message = snapshot?.data();
    if (!isVisibleCommercialMessage(message) || message.tenantId !== scope.tenantId || message.chatId !== scope.chatId ||
        !senderMatches(row.kind, message)) continue;
    evidence.set(row.sourceId, { kind: row.kind, referenceId: row.referenceId, version: row.version,
      text: typeof message.text === "string" ? message.text : "", messageCreatedAt: snapshot?.createTime,
      messageUpdatedAt: snapshot?.updateTime });
  }
  return evidence;
}

export function currentHandoffQuestion(packet: Pick<CommercialHandoffPacket, "latestCustomerRequest">,
  sources: Map<string, LiveEvidence>) {
  const original = packet.latestCustomerRequest;
  const source = original && sources.get(original.sourceId);
  if (!original || source?.kind !== "customer_message" || source.referenceId !== original.messageId) return null;
  const text = source.text?.trim().slice(0, 2000);
  return text ? { sourceId: original.sourceId, messageId: original.messageId, text } : null;
}

export function currentHandoffReason(packet: Pick<CommercialHandoffPacket, "reason" | "latestCustomerRequest">,
  question: ReturnType<typeof currentHandoffQuestion>) {
  return packet.latestCustomerRequest && question?.text !== packet.latestCustomerRequest.text.trim() ? "Confira o atendimento na conversa." : packet.reason;
}
