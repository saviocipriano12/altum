import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { shouldAdvanceConversationCursor } from "./inbound-event";

type ProjectionInput = {
  tenantId: string; chatId: string; channelId: string; channel: string;
  text: string; incomingOccurredAtMs: number;
};
function owner(row: FirebaseFirestore.DocumentData) {
  const value = row.ownerId || row.assignedTo;
  return typeof value === "string" && value.trim() ? value : null;
}

/** The latest persisted cursor and its patch share a commit. Creation by the
 * identity resolver does not exempt this check: another message may already
 * have advanced the newly created conversation before its creator returns. */
export async function projectInboundChat(input: ProjectionInput, buildPatch: (
  current: FirebaseFirestore.DocumentData, advancesCursor: boolean,
) => FirebaseFirestore.DocumentData | Promise<FirebaseFirestore.DocumentData>) {
  if (!Number.isFinite(input.incomingOccurredAtMs) || input.incomingOccurredAtMs <= 0) throw new Error("INBOUND_CHAT_CLOCK_INVALID");
  const ref = adminDb.collection("chats").doc(input.chatId);
  return adminDb.runTransaction(async tx => {
    const snapshot = await tx.get(ref), current = snapshot.data();
    if (!current || current.tenantId !== input.tenantId || current.channel && current.channel !== input.channel ||
        current.channelId && current.channelId !== input.channelId) throw new Error("INBOUND_CHAT_PROJECTION_SCOPE_CHANGED");
    const advancesCursor = shouldAdvanceConversationCursor({ previousOccurredAtMs: current.lastInboundOccurredAtMs,
      incomingOccurredAtMs: input.incomingOccurredAtMs });
    const patch = { ...await buildPatch(current, advancesCursor) };
    if (patch.tenantId !== undefined && patch.tenantId !== input.tenantId || patch.channelId !== undefined && patch.channelId !== input.channelId ||
        patch.channel !== undefined && patch.channel !== input.channel) throw new Error("INBOUND_CHAT_PROJECTION_PATCH_SCOPE_INVALID");
    if (advancesCursor) Object.assign(patch, { lastMessage: input.text, lastMessageTime: new Date(input.incomingOccurredAtMs), lastInboundOccurredAtMs: input.incomingOccurredAtMs });
    else {
      // Old content remains in history, but cannot roll back the preview or
      // replace the operator selected on the current conversation.
      for (const key of ["lastMessage", "lastMessageTime", "lastInboundOccurredAtMs", "ownerId", "ownerName", "assignedUserName", "assignedTo", "channelOwnerUserId", "channelScope"]) delete patch[key];
    }
    tx.set(ref, patch, { merge: true });
    const projected = { ...current, ...patch };
    const leadId = !projected.opportunityUnlinked && typeof projected.leadId === "string" && projected.leadId.trim()
      ? projected.leadId : null;
    return { outOfOrder: !advancesCursor, ownerId: advancesCursor ? owner(projected) : owner(current), leadId };
  });
}
