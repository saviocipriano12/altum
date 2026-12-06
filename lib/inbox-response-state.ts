const DEFAULT_INBOX_RESPONSE_MINUTES = 15;

type ConversationTiming = {
  status?: unknown;
  isGroup?: unknown;
  mergedIntoChatId?: unknown;
  lastClientMessageAt?: unknown;
  lastAgentMessageAt?: unknown;
  slaDueAt?: unknown;
};

function timestamp(value: unknown) {
  let time = 0;
  if (value instanceof Date) time = value.getTime();
  else if (typeof value === "number") time = value;
  else if (typeof value === "string") time = Date.parse(value);
  else if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    time = value.toMillis();
  } else if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    time = value.toDate().getTime();
  } else if (value && typeof value === "object" && "_seconds" in value && typeof value._seconds === "number") {
    time = value._seconds * 1000 + ("_nanoseconds" in value && typeof value._nanoseconds === "number" ? value._nanoseconds / 1_000_000 : 0);
  }
  return Number.isFinite(time) && time > 0 ? time : 0;
}

export function inboxResponseState(chat: ConversationTiming | Record<string, unknown>, now = Date.now()) {
  if (chat.isGroup === true) return { state: "group" } as const;
  const status = typeof chat.status === "string" ? chat.status.trim().toLowerCase() : "";
  if (["resolved", "archived", "closed", "merged"].includes(status) || chat.mergedIntoChatId) {
    return { state: "closed" } as const;
  }
  const lastClientMessage = timestamp(chat.lastClientMessageAt);
  if (!lastClientMessage) return { state: "idle" } as const;
  if (timestamp(chat.lastAgentMessageAt) >= lastClientMessage) return { state: "replied" } as const;
  const dueAt = timestamp(chat.slaDueAt) || lastClientMessage + DEFAULT_INBOX_RESPONSE_MINUTES * 60_000;
  if (dueAt <= now) return { state: "late", dueAt } as const;
  return { state: "waiting", dueAt } as const;
}
