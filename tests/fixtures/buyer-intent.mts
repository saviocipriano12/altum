import type { BuyerIntent, BuyerIntentKind } from "../../lib/buyer-intent.ts";

export function intent(kind: BuyerIntentKind, excerpt: string): BuyerIntent {
  return { schemaVersion: 1, kind, excerpt, source: "customer_message", tenantId: "tenant", leadId: "lead", chatId: "chat", messageId: "buyer",
    messageVersion: "100:1", messageGeneration: "100:1", leadGeneration: "90:1", chatGeneration: "90:2", contactId: null, contactGeneration: null,
    selectionId: null, occurredAtMs: 100000, sourceOrder: "000000000100:000000001" };
}
