/** A bounded chronological transcript, not a 220-character preview of each turn. */
export type ContextTurn = { id: string; text: string; sender: "agent" | "client" | "system"; deliveryStatus?: string | null };

type DeliveryTurn = Pick<ContextTurn, "sender" | "deliveryStatus">;
export const CONVERSATION_HISTORY_TURNS = 80;

export function conversationDeliveryStatus(data: { status?: unknown; deliveryStatus?: unknown }) {
  const status = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const delivery = typeof data.deliveryStatus === "string" ? data.deliveryStatus.trim().toLowerCase() : "";
  // An in-flight request can still have "queued" as its last published delivery status.
  return status === "sending" && delivery === "queued" ? status : delivery || status;
}

function deliveryState(turn: DeliveryTurn) {
  if (turn.sender !== "agent") return "visible";
  const status = turn.deliveryStatus?.trim().toLowerCase() || "";
  if (/^(sending|pending_confirmation|confirmation_pending)$/.test(status)) return "uncertain";
  if (/^(queued|pending|failed|cancelled|canceled)$/.test(status)) return "unsent";
  return "visible";
}

export function isUnconfirmedConversationTurn(turn: DeliveryTurn) {
  return deliveryState(turn) === "uncertain";
}

export function isUndeliveredConversationTurn(turn: DeliveryTurn) {
  return deliveryState(turn) !== "visible";
}

export function isConversationReplyTurn(turn: DeliveryTurn) {
  // A reply could refer to a message with missing delivery confirmation. Keep it as a boundary.
  return turn.sender !== "system" && deliveryState(turn) !== "unsent";
}

export function boundedConversationText(value: string) {
  const text = value.replace(/\r/g, "").trim();
  return text.length <= 4000 ? text : `${text.slice(0, 1950)}\n[trecho intermediario omitido]\n${text.slice(-1950)}`;
}

export function selectConversationContext(turns: readonly ContextTurn[], currentMessageId?: string) {
  const sourceIndex = currentMessageId === undefined ? -1 : turns.findIndex(turn => turn.id === currentMessageId);
  const previousTurns = sourceIndex < 0 ? turns : turns.slice(0, sourceIndex);
  const candidates = previousTurns.filter(turn => turn.text.trim() && !isUndeliveredConversationTurn(turn));
  const selected: ContextTurn[] = [];
  let characters = 0;
  for (const turn of candidates.slice(-CONVERSATION_HISTORY_TURNS).reverse()) {
    const text = boundedConversationText(turn.text);
    if (characters + text.length > 24000) break;
    selected.unshift({ ...turn, text }); characters += text.length;
  }
  const previousReplyTurn = previousTurns.findLast(isConversationReplyTurn);
  return { turns: selected, omittedTurns: candidates.length - selected.length, characters,
    previousDeliveryUnconfirmed: !!previousReplyTurn && isUnconfirmedConversationTurn(previousReplyTurn) };
}
