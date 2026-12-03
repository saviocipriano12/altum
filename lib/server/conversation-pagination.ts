import { conversationTimestamp } from "@/lib/conversation-order";

export type ConversationCursor =
  | { version: 1; timestampMs: number; documentId: string }
  | { version: 2; seconds: number; nanoseconds: number; documentId: string };

function validDocumentId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.includes("/") &&
    value !== "." && value !== ".." && Buffer.byteLength(value, "utf8") <= 1500;
}

export function encodeConversationCursor(timestamp: unknown, documentId: string) {
  if (!validDocumentId(documentId)) return null;
  let payload: ConversationCursor;
  // Numeric callers retain v1; Firestore handlers pass the timestamp for exact v2.
  if (typeof timestamp === "number") {
    const timestampMs = Math.round(timestamp);
    if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0 || !conversationTimestamp(timestampMs)) return null;
    payload = { version: 1, timestampMs, documentId };
  } else {
    const exact = conversationTimestamp(timestamp);
    if (!exact) return null;
    payload = { version: 2, ...exact, documentId };
  }
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeConversationCursor(value: unknown): ConversationCursor | null {
  if (typeof value !== "string" || !value || value.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const raw = parsed as Record<string, unknown>;
    if (!validDocumentId(raw.documentId)) return null;
    if (raw.version === 1 && typeof raw.timestampMs === "number" && Number.isSafeInteger(raw.timestampMs) &&
        raw.timestampMs > 0 && conversationTimestamp(raw.timestampMs)) {
      return { version: 1, timestampMs: raw.timestampMs, documentId: raw.documentId };
    }
    if (raw.version === 2 && typeof raw.seconds === "number" && typeof raw.nanoseconds === "number") {
      const exact = conversationTimestamp(raw);
      if (exact) return { version: 2, ...exact, documentId: raw.documentId };
    }
    return null;
  } catch {
    return null;
  }
}

