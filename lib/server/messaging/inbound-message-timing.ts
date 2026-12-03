import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { CANONICAL_INBOUND_EVENT_VERSION } from "./inbound-event";

export function inboundMessageTime(message: DocumentData | undefined, persistedAt: Timestamp | undefined,
  bound: "earliest" | "latest" = "latest") {
  if (!persistedAt || message?.sender !== "client" || message.inboundCanonicalVersion !== CANONICAL_INBOUND_EVENT_VERSION ||
      !(message.receivedAt instanceof Timestamp) || !Number.isSafeInteger(message.providerOccurredAtMs) ||
      message.providerOccurredAtMs < 0 || message.deliveryClass === "future_clock_skew" ||
      Array.isArray(message.normalizationNotes) && message.normalizationNotes.includes("provider_timestamp_missing")) return persistedAt;
  // Provider timestamps can have whole-second precision. Pick the conservative bound for each decision.
  const providerTime = message.providerOccurredAtMs + (bound === "latest" ? 999 : 0);
  return providerTime < persistedAt.toMillis() ? Timestamp.fromMillis(providerTime) : persistedAt;
}
