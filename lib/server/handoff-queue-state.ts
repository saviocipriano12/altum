import { createHash } from "node:crypto";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";

type Row = Record<string, unknown>;

export const HANDOFF_PAUSE_REASONS = ["handoff_requested", "commercial_os_handoff"] as const;

export function hasHandoffRequest(state: Row) {
  return state.handoffQueueActive !== false && (Boolean(state.handoffRequestedAt) ||
    HANDOFF_PAUSE_REASONS.some(reason => reason === state.pauseReason));
}

export function handoffQueueTime(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }
  return 0;
}

export function legacyHandoffTime(state: Row) {
  const until = handoffQueueTime(state.pausedUntil);
  return state.pauseReason === "handoff_requested" && until > 30 * 60_000
    ? until - 30 * 60_000 : handoffQueueTime(state.updatedAt);
}

export function activeHandoff(chat: Row, state: Row, generation: FirebaseFirestore.Timestamp | undefined) {
  if (!generation || chat.isGroup === true || ["resolved", "archived"].includes(String(chat.status))) return null;
  if (!hasHandoffRequest(state)) return null;
  const requestedAt = handoffQueueTime(state.handoffRequestedAt) || legacyHandoffTime(state);
  if (!Number.isFinite(requestedAt) || requestedAt <= handoffQueueTime(chat.lastServiceClosedAt)) return null;
  const ownerId = resolveCommercialAssigneeId(chat) ||
    (typeof state.humanOwnerUserId === "string" ? state.humanOwnerUserId : "");
  const ownerName = typeof chat.assignedUserName === "string" && chat.assignedUserName.trim() ||
    typeof chat.ownerName === "string" && chat.ownerName.trim() ||
    (state.updatedBy === ownerId && typeof state.updatedByName === "string" ? state.updatedByName.trim() : "");
  const storedVersion = typeof state.handoffQueueVersion === "string" ? state.handoffQueueVersion : "";
  const version = storedVersion || createHash("sha256").update(JSON.stringify([
    state.tenantId, state.chatId, generation.seconds, generation.nanoseconds,
    requestedAt,
  ])).digest("hex");
  return { requestedAt, ownerId, ownerName, version, aiPaused: true };
}

export function canClaimUnassignedHandoff(chat: Row, userId: string) {
  return String(chat.channelScope || "").toLowerCase() !== "personal" || chat.channelOwnerUserId === userId;
}

export function isAutomatedOutboundPaused(chat: Row, state: Row | undefined, generation: FirebaseFirestore.Timestamp | undefined) {
  return Boolean(state && (activeHandoff(chat, state, generation) ||
    handoffQueueTime(state.pausedUntil) > Date.now() || (state.aiEnabled === false && state.humanOwnerUserId)));
}
