import { Timestamp, type DocumentSnapshot, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { CONVERSATION_HISTORY_TURNS, conversationDeliveryStatus, isConversationReplyTurn } from "./conversation-context";
import { messageInCommercialTarget, readMatchingCommercialFenceTarget, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { messageInRelationshipTarget, readMatchingRelationshipFenceTarget, type ConversationRelationshipFence, type RelationshipConversationTarget } from "@/lib/server/crm/conversation-relationship-context";

const HISTORY_LIMIT = CONVERSATION_HISTORY_TURNS;
const PAGE_SIZE = 75;
const MAX_PAGES = 4;

export function conversationMessageRemoved(data: FirebaseFirestore.DocumentData) {
  return Boolean(data.deletedAt || data.deleted === true || data.isDeleted === true);
}

export function conversationMessageSender(value: unknown): "agent" | "client" | "system" {
  const sender = typeof value === "string" ? value.toLowerCase() : "";
  return sender === "agent" || sender === "system" ? sender : "client";
}

function eventTime(snapshot: DocumentSnapshot): Timestamp {
  const raw = snapshot.get("createdAt") || snapshot.get("receivedAt") || snapshot.get("timestamp");
  if (raw instanceof Timestamp) return raw;
  const milliseconds = raw instanceof Date ? raw.getTime()
    : typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
  if (Number.isFinite(milliseconds)) {
    try { return Timestamp.fromMillis(milliseconds); } catch { /* Preserve the stored record boundary for invalid dates. */ }
  }
  return snapshot.createTime!;
}

function compareTime(left: Timestamp, right: Timestamp) {
  return left.seconds - right.seconds || left.nanoseconds - right.nanoseconds;
}

function precedingTurns(rows: QueryDocumentSnapshot[], source: DocumentSnapshot, chatBornAt: Timestamp | undefined, leadId?: string,
  target?: NonNullable<Awaited<ReturnType<typeof readMatchingCommercialFenceTarget>>> | RelationshipConversationTarget, historyLimit = HISTORY_LIMIT) {
  const anchor = eventTime(source);
  const storedAt = source.createTime!;
  const candidates = rows.filter(row => {
    if (row.id === source.id || (target?.selectionId && !("referenceLeadId" in target ? messageInRelationshipTarget(row, target) : messageInCommercialTarget(row, target))) || (chatBornAt && compareTime(row.createTime, chatBornAt) < 0) ||
        ["internal_note", "activity", "system"].includes(String(row.get("type") || "").toLowerCase())) return false;
    const timestamp = compareTime(eventTime(row), anchor);
    const storage = compareTime(row.createTime, storedAt);
    if (storage > 0 || timestamp > 0 || (timestamp === 0 && storage === 0)) return false;
    return isConversationReplyTurn({
      sender: conversationMessageSender(row.get("sender")),
      deliveryStatus: conversationDeliveryStatus(row.data()),
    });
  }).sort((a, b) => compareTime(eventTime(b), eventTime(a)) || compareTime(b.createTime, a.createTime));

  const turns: DocumentSnapshot[] = [];
  let availableTurns = 0;
  let lastWasRemoved = false;
  for (const row of candidates) {
    const taggedLead = row.get("leadId");
    if (taggedLead && taggedLead !== leadId) return { turns, boundary: eventTime(row) };
    const removed = conversationMessageRemoved(row.data());
    // A removed turn still separates replies, but a run of removals should not exhaust the history window.
    if (!removed || !lastWasRemoved) turns.push(row);
    lastWasRemoved = removed;
    if (!removed) availableTurns += 1;
    if (availableTurns === historyLimit - 1) return { turns, boundary: eventTime(row) };
  }
  return { turns, boundary: null };
}

/** Anchor to the client message being processed. A busy queue or a late history import
 * cannot substitute later customer turns for the conversation that preceded it. */
export async function readConversationThroughSource(input: {
  tenantId: string; chatId: string; source: DocumentSnapshot; chatBornAt?: Timestamp; leadId?: string; conversationFence?: ConversationCommercialFence; relationshipFence?: ConversationRelationshipFence; historyLimit?: number;
}): Promise<DocumentSnapshot[]> {
  const { tenantId, chatId, source, chatBornAt } = input;
  const historyLimit = Number.isFinite(input.historyLimit) ? Math.max(HISTORY_LIMIT, Math.min(500, Math.floor(input.historyLimit!))) : HISTORY_LIMIT;
  const maxPages = historyLimit > HISTORY_LIMIT ? 8 : MAX_PAGES;
  const support = input.relationshipFence;
  const leadId = support ? support.referenceLeadId || undefined : input.leadId;
  if (support && input.conversationFence || support && (support.tenantId !== tenantId || support.chatId !== chatId || support.messageId !== source.id || !source.updateTime?.isEqual(support.messageVersion))) return [];
  if (!source.exists || source.get("tenantId") !== tenantId || source.get("chatId") !== chatId ||
      conversationMessageRemoved(source.data()!) || conversationMessageSender(source.get("sender")) !== "client" ||
      source.get("leadId") && source.get("leadId") !== leadId) return [];
  const fence = input.conversationFence;
  if (fence && (fence.tenantId !== tenantId || fence.chatId !== chatId || fence.leadId !== leadId ||
      fence.messageId !== source.id || !source.updateTime?.isEqual(fence.messageVersion))) return [];
  const target = support ? await adminDb.runTransaction(tx => readMatchingRelationshipFenceTarget(tx, support), { readOnly: true }) : fence ? await adminDb.runTransaction(tx => readMatchingCommercialFenceTarget(tx, fence), { readOnly: true }) : undefined;
  if (support && (!target || !("referenceLeadId" in target) || !messageInRelationshipTarget(source, target))) return [];
  if (fence && (!target || "referenceLeadId" in target || !messageInCommercialTarget(source, target))) return [];

  const scoped = adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", chatId);
  const createdAt = source.get("createdAt");
  const ordered = scoped.orderBy("createdAt", "desc");
  const bounded = createdAt instanceof Timestamp ? ordered.where("createdAt", "<=", createdAt) : ordered;
  const query = createdAt instanceof Timestamp && target?.selectedAfter ? bounded.where("createdAt", ">=", target.selectedAfter) : bounded;
  const rows: QueryDocumentSnapshot[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  let turns: DocumentSnapshot[] = [];
  try {
    for (let page = 0; page < maxPages; page++) {
      const snapshot = await (cursor ? query.startAfter(cursor) : query).limit(PAGE_SIZE).get();
      rows.push(...snapshot.docs);
      const selected = precedingTurns(rows, source, chatBornAt, leadId, target || undefined, historyLimit);
      turns = selected.turns;
      cursor = snapshot.docs.at(-1);
      if (!cursor || snapshot.size < PAGE_SIZE ||
          (selected.boundary && compareTime(eventTime(cursor), selected.boundary) < 0)) break;
    }
  } catch (error) {
    // Older installations can be missing the compound index. Keep the source
    // boundary and scope even on the bounded compatibility query.
    if ((error as { code?: unknown })?.code !== 9) throw error;
    const legacy = await scoped.limit(PAGE_SIZE * maxPages).get();
    turns = precedingTurns(legacy.docs, source, chatBornAt, leadId, target || undefined, historyLimit).turns;
  }
  return [...turns.reverse(), source];
}
