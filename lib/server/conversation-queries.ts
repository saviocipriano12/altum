import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { decodeConversationCursor } from "@/lib/server/conversation-pagination";
import { conversationTimestamp } from "@/lib/conversation-order";

async function cursorTimestamp(
  cursor: NonNullable<ReturnType<typeof decodeConversationCursor>>,
  scope: { collection: "chats" | "messages"; field: string; tenantId?: string; chatId?: string }
) {
  if (cursor.version === 2) return new Timestamp(cursor.seconds, cursor.nanoseconds);
  // Upgrade v1 precision only from its matching scoped anchor. Deleted, moved,
  // or changed anchors retain the explicit legacy timestamp+ID semantics.
  const anchor = await adminDb.collection(scope.collection).doc(cursor.documentId).get();
  const data = anchor.data();
  const exact = conversationTimestamp(data?.[scope.field]);
  if (data && exact && (!scope.tenantId || data.tenantId === scope.tenantId) &&
      (!scope.chatId || data.chatId === scope.chatId) &&
      exact.seconds * 1000 + Math.floor(exact.nanoseconds / 1_000_000) === cursor.timestampMs) {
    return new Timestamp(exact.seconds, exact.nanoseconds);
  }
  return Timestamp.fromMillis(cursor.timestampMs);
}

export async function listRecentChats(
  tenantId: string,
  pageLimit: number,
  cursor: ReturnType<typeof decodeConversationCursor>
) {
  let query: FirebaseFirestore.Query = adminDb
    .collection("chats")
    .where("tenantId", "==", tenantId)
    .orderBy("lastMessageTime", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (cursor) {
    query = query.startAfter(await cursorTimestamp(cursor, { collection: "chats", field: "lastMessageTime", tenantId }), cursor.documentId);
  }
  // Never fall back to an unordered slice. Returning an explicit index error
  // is safer than showing an incomplete inbox as if it were authoritative.
  return query.limit(pageLimit + 1).get();
}

export type MessagePageDirection = "initial" | "older" | "newer";

export async function listChatMessages(input: {
  tenantId?: string;
  chatId: string;
  direction: MessagePageDirection;
  cursor: ReturnType<typeof decodeConversationCursor>;
  legacySinceMs: number | null;
  limit: number;
}) {
  const ascending = input.direction === "newer";
  let query: FirebaseFirestore.Query = adminDb
    .collection("messages")
    .where("chatId", "==", input.chatId)
    .orderBy("createdAt", ascending ? "asc" : "desc")
    .orderBy(FieldPath.documentId(), ascending ? "asc" : "desc");

  if (input.tenantId) {
    query = query.where("tenantId", "==", input.tenantId);
  }

  if (input.cursor) {
    query = query.startAfter(
      await cursorTimestamp(input.cursor, { collection: "messages", field: "createdAt", tenantId: input.tenantId, chatId: input.chatId }),
      input.cursor.documentId
    );
  } else if (input.direction === "newer" && input.legacySinceMs) {
    query = query.where("createdAt", ">", Timestamp.fromMillis(input.legacySinceMs));
  }

  // One extra document proves whether another page exists. We intentionally
  // fail when the required index is missing: an unordered fallback can hide
  // or duplicate messages and is not a safe degradation for a sales inbox.
  return query.limit(input.limit + 1).get();
}

