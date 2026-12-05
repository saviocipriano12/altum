import { compareConversationOrder } from "./conversation-order";

/** Only unseen IDs from an incremental newer page count; edits/retries never do. */
export function collectInboxNewMessageIds(
  existingIds: readonly string[], incomingIds: readonly string[], pendingIds: readonly string[], followingLatest: boolean
) {
  if (followingLatest) return [];
  const existing = new Set(existingIds);
  return [...new Set([...pendingIds, ...incomingIds.filter((id) => id && !existing.has(id))])];
}

export function inboxUnreadCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

type MessageReference = { id: string; createdAt?: unknown };
type ArrivalNotice = { scope: string; ids: string[] };

export function updateInboxNewMessageNotice(current: ArrivalNotice, input: {
  scope: string;
  baseline: readonly MessageReference[];
  incoming: readonly MessageReference[];
  followingLatest: boolean;
  removed: ReadonlySet<string>;
}): ArrivalNotice {
  const { scope, baseline, incoming, followingLatest, removed } = input;
  if (followingLatest) return current.scope === scope && !current.ids.length ? current : { scope, ids: [] };
  const newest = baseline.at(-1);
  const pending = current.scope === scope ? current.ids.filter(id => !removed.has(id)) : [];
  const additions = newest ? incoming.filter(message => !removed.has(message.id) && compareConversationOrder(
    { id: message.id, timestamp: message.createdAt }, { id: newest.id, timestamp: newest.createdAt }
  ) >= 0) : [];
  const ids = collectInboxNewMessageIds(baseline.map(message => message.id), additions.map(message => message.id), pending, false);
  if (current.scope === scope && ids.length === current.ids.length && ids.every((id, index) => id === current.ids[index])) return current;
  return { scope, ids };
}
