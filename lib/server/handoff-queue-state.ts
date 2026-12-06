import { createHash } from "node:crypto";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";

type Row = Record<string, unknown>;

export const HANDOFF_PAUSE_REASONS = ["handoff_requested", "commercial_os_handoff"] as const;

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
  const storedTime = state.handoffRequestedAt;
  const legacy = state.pauseReason === "handoff_requested";
  const commercial = state.pauseReason === "commercial_os_handoff";
  if (!storedTime && !legacy && !commercial) return null;
  const requestedAt = handoffQueueTime(storedTime) || legacyHandoffTime(state);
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
  return { requestedAt, ownerId, ownerName, version, aiPaused: state.aiEnabled === false &&
    (!state.pausedUntil || handoffQueueTime(state.pausedUntil) > Date.now()) };
}

export function canClaimUnassignedHandoff(chat: Row, userId: string) {
  return String(chat.channelScope || "").toLowerCase() !== "personal" || chat.channelOwnerUserId === userId;
}
