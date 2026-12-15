import { countConversationQuestions } from "./conversation-policy";
import { isUnconfirmedConversationTurn, type ContextTurn } from "./conversation-context";

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const HISTORY_QUESTION = /^(?:(?:voce )?(?:lembra|recorda) )?(?:qual (?:foi |era |e )?(?:mesmo )?(?:o |a )?(?:plano|pacote|produto|servico|oferta|solucao)(?: que)? (?:discutimos|conversamos|falamos|(?:voce (?:me )?)?recomendou)(?: para (?:isso|mim|nos))?|(?:de )?qual (?:plano|pacote|produto|servico|oferta|solucao) (?:nos )?(?:falamos|conversamos))(?: mesmo)?(?: por favor)?$/;

/** Historical identity only. Price, availability and new recommendations need their own evidence. */
export function asksForDiscussedOfferRecall(value: string) {
  return countConversationQuestions(value) <= 1 && HISTORY_QUESTION.test(normalize(value));
}

export function mentionedOfferNames(text: string, knownOffers: readonly (string | null | undefined)[] = []) {
  const words = ` ${normalize(text)} `;
  const candidates = [...knownOffers.filter((name): name is string => typeof name === "string"),
    ...[...text.matchAll(/\b(?:Plano|Pacote|Produto|Serviço|Oferta|Solução)\s+[A-ZÀ-Ý][\p{L}\d+-]*(?:\s+[A-ZÀ-Ý][\p{L}\d+-]*){0,2}/gu)].map(match => match[0])];
  return [...new Map(candidates.map(name => name.trim()).filter(name => name.length >= 3 && name.length <= 120 &&
    !/[!?;:<>{}\r\n@]|[.,]\s|https?:|R\$|\$|€|£|\d+[,.]\d{2}\b/i.test(name) && words.includes(` ${normalize(name)} `))
    .map(name => [normalize(name), name])).values()];
}

export function findDiscussedOfferRecall(inbound: string, turns: readonly ContextTurn[], messageId: string,
  knownOffers: readonly (string | null | undefined)[] = []) {
  if (!asksForDiscussedOfferRecall(inbound)) return null;
  const index = turns.findIndex(turn => turn.id === messageId);
  if (index < 0) return null;
  let offers: string[] = [];
  for (const turn of turns.slice(0, index).reverse()) {
    if (turn.sender !== "agent") continue;
    const names = mentionedOfferNames(turn.text, knownOffers);
    if (!names.length) {
      if (!turn.text.trim() && isUnconfirmedConversationTurn(turn)) break;
      continue;
    }
    const status = turn.deliveryStatus?.trim().toLowerCase();
    if (["queued", "pending", "failed", "cancelled", "canceled"].includes(status || "")) continue;
    if (["sent", "delivered", "read"].includes(status || "") && names.length <= 4) offers = names;
    break;
  }
  const display = (name: string) => `${/^(?:plano|pacote|produto|servi[cç]o)\b/i.test(name) ? "o " : /^(?:oferta|solu[cç][aã]o)\b/i.test(name) ? "a " : ""}${name}`;
  const names = offers.map(display);
  return { kind: "discussed_offer" as const, text: names.length === 1 ? `Conversamos sobre ${names[0]}.`
    : names.length > 1 ? `Conversamos sobre ${names.slice(0, -1).join(", ")} e ${names.at(-1)}. Não identifiquei uma única recomendação.`
    : "Não encontrei uma única opção confirmada nas mensagens enviadas desta negociação." };
}
