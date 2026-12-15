import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getRelationshipConversationFence, readMatchingRelationshipFenceTarget } from "@/lib/server/crm/conversation-relationship-context";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";

/** Only a current support draft is exposed. A past purchase's sales guidance
 * must not become the suggestion for a conversation without a negotiation. */
export async function readRelationshipSuggestion(input: { tenantId: string; chatId: string; messageId: string }) {
  const fence = await getRelationshipConversationFence(input);
  if (!fence) return null;
  const logId = `ai_log_v2_${createHash("sha256").update(JSON.stringify([input.tenantId, input.chatId, input.messageId])).digest("hex")}`;
  return adminDb.runTransaction(async tx => {
    if (!await readMatchingRelationshipFenceTarget(tx, fence)) return null;
    const [log, chat, source, state] = await tx.getAll(adminDb.collection("ai_logs").doc(logId), adminDb.collection("chats").doc(input.chatId), adminDb.collection("messages").doc(input.messageId),
      adminDb.collection("chat_state").doc(getChatStateDocId(input.tenantId, input.chatId)));
    if (state.get("tenantId") !== input.tenantId || state.get("chatId") !== input.chatId || state.get("lastMessageId") !== input.messageId) return null;
    const row = log.data();
    if (!row || row.tenantId !== input.tenantId || row.chatId !== input.chatId || row.messageId !== input.messageId || row.commercialSelectionId !== fence.selectionId ||
        row.contextMode !== "relationship" || row.reason !== "relationship_suggestion_only" || typeof row.suggestedResponse !== "string" || !row.suggestedResponse.trim()) return null;
    const lastAgent = chat.get("lastAgentMessageAt"), time = lastAgent?.toMillis?.() || (lastAgent instanceof Date ? lastAgent.getTime() : 0);
    if (time > source.createTime!.toMillis()) return null;
    return { text: row.suggestedResponse.slice(0, 1800), selectionId: fence.selectionId, messageId: input.messageId };
  }, { readOnly: true });
}
