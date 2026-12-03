export type ConversationTimestamp = { seconds: number; nanoseconds: number };

/** Keep the Firestore ordering pair; Date alone discards submillisecond precision. */
export function conversationTimestamp(value: unknown): ConversationTimestamp | null {
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const raw = value as Record<string, unknown>;
    const seconds = raw.seconds ?? raw._seconds;
    const nanoseconds = raw.nanoseconds ?? raw._nanoseconds ?? 0;
    if (typeof seconds === "number" && Number.isInteger(seconds) && seconds >= -62135596800 && seconds <= 253402300799 &&
        typeof nanoseconds === "number" && Number.isInteger(nanoseconds) && nanoseconds >= 0 && nanoseconds < 1_000_000_000) {
      return { seconds, nanoseconds };
    }
    return null;
  }
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < -62135596800 || seconds > 253402300799) return null;
  return { seconds, nanoseconds: Math.round((ms - seconds * 1000) * 1_000_000) };
}

const encoder = new TextEncoder();
/** Firestore document names compare by UTF-8 bytes, not locale collation. */
export function compareConversationIds(left: string, right: string) {
  if (left === right) return 0;
  const a = encoder.encode(left), b = encoder.encode(right);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

export function compareConversationOrder(left: { id: string; timestamp: unknown }, right: { id: string; timestamp: unknown }) {
  const a = conversationTimestamp(left.timestamp) ?? { seconds: 0, nanoseconds: 0 };
  const b = conversationTimestamp(right.timestamp) ?? { seconds: 0, nanoseconds: 0 };
  return a.seconds - b.seconds || a.nanoseconds - b.nanoseconds || compareConversationIds(left.id, right.id);
}
