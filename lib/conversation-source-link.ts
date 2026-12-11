import { commercialHref, commercialRecordId, commercialReturn } from "./client-commercial-navigation";

const id = (value: unknown, max = 180): value is string => typeof value === "string" && !!value && value.length <= max && !value.includes("/");
export const isConversationMessageId = (value: unknown): value is string => id(value, 300);
export function conversationSourceHref(chatId: unknown, messageId?: unknown, generation?: unknown, revision?: unknown) {
  if (!id(chatId)) return null;
  let href = `/cliente/painel/inbox?chatId=${encodeURIComponent(chatId)}`;
  if (isConversationMessageId(messageId)) {
    href += `&messageId=${encodeURIComponent(messageId)}`;
    if (typeof generation === "string" && /^\d{12}:\d{9}$/.test(generation)) href += `&messageGeneration=${encodeURIComponent(generation)}`;
    if (typeof revision === "string" && /^\d+:\d{1,9}$/.test(revision)) href += `&messageRevision=${encodeURIComponent(revision)}`;
  }
  return href;
}
export function referencedMessageChanged(actual?: string, expected?: string | null) {
  if (!expected) return false;
  const normalize = (value?: string | null) => value && /^\d+:\d{1,9}$/.test(value) ? value.split(":").map(part => String(Number(part))).join(":") : null;
  return !normalize(expected) || normalize(actual) !== normalize(expected);
}
export function selectReferencedMessage<T extends { id: string; generation?: string }>(payload: { items?: T[] }, messageId: string, generation?: string | null): T {
  if (!isConversationMessageId(messageId) || !Array.isArray(payload.items) || payload.items.length !== 1 || payload.items[0]?.id !== messageId)
    throw new Error("A mensagem não está disponível nesta conversa.");
  const item = payload.items[0];
  if (generation && (!/^\d{12}:\d{9}$/.test(generation) || item.generation !== generation))
    throw new Error("A mensagem original foi substituída. Confira a conversa antes de usar este registro.");
  return item;
}

export function scopeConversationSourceHref(href: string | null | undefined, tenantId?: string) {
  if (!href?.startsWith("/cliente/painel/inbox?")) return null;
  if (!id(tenantId)) return href;
  const params = new URLSearchParams(href.split("?", 2)[1]);
  params.set("tenantId", tenantId);
  return "/cliente/painel/inbox?" + params.toString();
}


export function commercialConversationSourceHref(href: string | null | undefined, context: {
  tenantId: string; leadId: string; returnTo: string;
}) {
  const source = scopeConversationSourceHref(href, context.tenantId);
  if (!source) return null;
  const original = new URLSearchParams(source.split("?", 2)[1]);
  const destination = commercialHref("inbox", { ...context, chatId: original.get("chatId") });
  const params = new URLSearchParams(destination.split("?", 2)[1]);
  if (!params.has("chatId")) return null;
  for (const key of ["messageId", "messageGeneration", "messageRevision"]) {
    const value = original.get(key);
    if (value) params.set(key, value);
  }
  return "/cliente/painel/inbox?" + params.toString();
}

export function proposalDeliveryConversationHref(reference: { chatId: string; messageId: string; generation: string }, context: {
  tenantId: string; leadId: string; returnTo: string;
}) {
  if (!isConversationMessageId(reference.messageId) || !/^\d{12}:\d{9}$/.test(reference.generation)) return null;
  const destination = commercialReturn(new URLSearchParams({
    returnLeadId: context.leadId, returnTo: context.returnTo,
  }), context.tenantId, context.leadId);
  if (destination?.page !== "proposals") return null;
  const proposal = new URLSearchParams(destination.href.split("?", 2)[1]);
  if (proposal.get("leadId") !== context.leadId || proposal.get("tab") === "finance" ||
    !commercialRecordId(proposal.get("recordId"))) return null;
  const href = commercialConversationSourceHref(
    conversationSourceHref(reference.chatId, reference.messageId, reference.generation),
    { ...context, returnTo: destination.href }
  );
  return href ? href + "&messagePurpose=proposal_delivery" : null;
}
