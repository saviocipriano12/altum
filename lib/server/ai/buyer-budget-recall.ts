import { extractObservedBuyerBudget, readContextualBuyerBudget } from "@/lib/server/crm/conversation-facts";
import { asksForOwnBudgetInContext } from "./conversation-policy";
import { isConversationReplyTurn, type ContextTurn } from "./conversation-context";

/** Read the customer's latest statement, including a withdrawal, never the assistant's quote. */
export function readObservedBuyerBudget(turns: readonly ContextTurn[], messageId: string) {
  const current = turns.findIndex(turn => turn.id === messageId);
  const previous = turns.slice(0, current < 0 ? turns.length : current).filter(isConversationReplyTurn);
  for (let index = previous.length - 1; index >= 0; index--) {
    const turn = previous[index];
    if (turn.sender !== "client") continue;
    const budget = extractObservedBuyerBudget(turn.text) ?? readContextualBuyerBudget(turn.text, previous[index - 1]);
    if (budget !== undefined) return budget;
  }
  return undefined;
}

function amount(value: string) {
  const match = value.trim().match(/^(?:R\$\s*)?(\d+(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(mil|k|reais?|por m[eê]s)?$/i);
  if (!match) return null;
  const numeric = match[1].includes(",") || /\.\d{3}/.test(match[1])
    ? Number(match[1].replace(/\./g, "").replace(",", ".")) : Number(match[1]);
  return Number.isFinite(numeric) ? Math.round(numeric * (/^(mil|k)$/i.test(match[2] || "") ? 1000 : 1) * 100) : null;
}

/** Exempt only an attributed, source-verified buyer budget. A quote in the same reply still needs price evidence. */
export function verifiedBudgetRecallWithoutAmounts(inbound: string, reply: string, observed: string | null | undefined) {
  const declared = extractObservedBuyerBudget(inbound);
  if (declared === undefined && !asksForOwnBudgetInContext(inbound)) return reply;
  const proven = declared ?? observed;
  if (!proven) return reply;
  const expected = amount(proven);
  if (expected === null) return reply;
  return reply.replace(/R\$\s*\d+(?:[.,]\d+)*(?:\s*(?:mil|k)\b)?|\b\d+(?:[.,]\d+)*\s+(?:mil\s+)?reais?\b/gi, (currency, offset: number) => {
    const prefix = reply.slice(Math.max(0, offset - 90), offset);
    const confirmedCustomerContext = /\bentendi que voc[eê]s?\b[^.!?;]*$/i.test(reply.slice(0, offset));
    const attribution = prefix.match(/(?:seu|vosso|nosso)\s+(?:limite|teto|or[cç]amento)[^.!?;]{0,65}$|or[cç]amento\s+(?:informado|que voc[eê] (?:informou|falou|passou))[^.!?;]{0,50}$/i)?.[0]
      || (confirmedCustomerContext ? prefix.match(/\bcom um or[cç]amento\s+(?:de\s+)?(?:at[eé]\s+)?$/i)?.[0] : undefined);
    const isQuote = attribution && /\b(?:pre[cç]o|custa|custar|cobramos|cobrado|mensalidade|desconto|parcelamos|pagar[aá]|pague|plano|produto|pacote|servi[cç]o|assinatura)\b/i.test(attribution);
    return attribution && !isQuote && amount(currency) === expected ? "[orçamento informado]" : currency;
  });
}
