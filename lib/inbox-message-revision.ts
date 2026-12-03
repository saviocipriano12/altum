import { compareConversationOrder } from "@/lib/conversation-order";

/** HTTP responses can finish out of order while realtime is also updating a bubble. */
export function mergeMessageRevision<T extends { revision?: string }>(previous: T | undefined, incoming: T): T {
  if (previous?.revision && incoming.revision && previous.revision > incoming.revision) return previous;
  return { ...previous, ...incoming };
}

export function mergeConversationMessages<T extends { id: string; revision?: string; createdAt?: unknown }>(current: T[], incoming: T[]): T[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    byId.set(message.id, mergeMessageRevision(byId.get(message.id), message));
  }
  return Array.from(byId.values()).sort((a, b) => compareConversationOrder({ id: a.id, timestamp: a.createdAt }, { id: b.id, timestamp: b.createdAt }));
}
