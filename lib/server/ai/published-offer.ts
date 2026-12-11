import { splitConversationSentences } from "./conversation-policy";
import { isStandaloneBuyerBudget } from "@/lib/server/crm/conversation-facts";

const PRICE_QUESTION = /\b(?:quanto (?:custa|fica)|qual (?:e )?(?:o |a )?(?:preco|valor|mensalidade)|(?:saber|informar) (?:o |a )?(?:preco|valor|mensalidade))\s+(?:(?:do|da|o|a|de)\s+)?((?:plano|pacote|servico) .+)$/;
const FIXED_PRICE = /^(?:(?:o|a)\s+)?((?:plano|pacote|servi[cç]o)\s+[\p{L}\d][\p{L}\d -]{0,68}?)\s+custa\s+R\$\s*(\d+(?:\.\d{3})*(?:,\d{2})?)(\s+(?:(?:por|ao)\s+(?:m[êe]s|ano)|mensais|anuais|[àa] vista))?\.?$/iu;
const CONTRACT_QUESTION = /\b(?:quero|vou|gostaria de|como(?: faco para)?)\s+(?:contratar|assinar)\s+(?:(?:o|a)\s+)?((?:plano|pacote|servico) .+)$/;
const CONTRACT_CONTACT = /^para (?:contratar|assinar)\s+(?:(?:o|a)\s+)?((?:plano|pacote|servi[cç]o)\s+[\p{L}\d][\p{L}\d -]{0,68}?)\s*,\s*informe\s+(?:o\s+|seu\s+)?e-?mail profissional para a equipe preparar a minuta\.?$/iu;

function comparable(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function requestedOfferNames(inbound: string, request: RegExp) {
  return new Set(splitConversationSentences(inbound).flatMap((sentence) => {
    const text = comparable(sentence).replace(/ por favor$/, "");
    const match = text.match(request);
    if (!match || /\b(?:nao|nunca|se eu|caso eu)(?: (?:quero|vou|preciso))? $/.test(text.slice(0, match.index))) return [];
    return [match[1]];
  }));
}

/** Quote only when the published policy binds an exact amount to the requested name. */
export function findPublishedNamedPrice(inbound: string, sources: readonly { type: string; content: string }[]) {
  const requestedNames = requestedOfferNames(inbound, PRICE_QUESTION);
  if (!requestedNames.size) return null;
  const quotes = new Map<string, { name: string; amounts: Map<string, string> }>();
  for (const source of sources) {
    if (source.type !== "policy") continue;
    for (const sentence of splitConversationSentences(source.content)) {
      const match = sentence.match(FIXED_PRICE);
      if (!match) continue;
      const [, name, amount, cadence = ""] = match;
      const key = comparable(name);
      if (!requestedNames.has(key)) continue;
      const found = quotes.get(key) ?? { name, amounts: new Map<string, string>() };
      found.amounts.set(comparable(amount + cadence), `${found.name} custa R$ ${amount}${cadence}.`);
      quotes.set(key, found);
    }
  }
  if (quotes.size !== 1) return null;
  const [offer] = quotes.values();
  if (offer.amounts.size !== 1) return { kind: "conflict" as const };
  return { kind: "quote" as const, text: [...offer.amounts.values()][0] };
}

export function findPublishedContractEmailStep(inbound: string, sources: readonly { type?: string; content: string }[]) {
  const requestedNames = requestedOfferNames(inbound, CONTRACT_QUESTION);
  if (requestedNames.size !== 1) return null;
  for (const source of sources) {
    if (source.type !== "policy") continue;
    for (const sentence of splitConversationSentences(source.content)) {
      const name = sentence.match(CONTRACT_CONTACT)?.[1];
      if (name && requestedNames.has(comparable(name))) return sentence;
    }
  }
  return null;
}

/** Skip generation only when every part of the turn has a verified, direct answer. */
export function findDirectPublishedReply(inbound: string, sources: readonly { type: string; content: string }[]) {
  const sentences = splitConversationSentences(inbound);
  const requests = sentences.flatMap<{ index: number; kind: "price" | "contract" }>((sentence, index) => {
    const text = comparable(sentence).replace(/^(?:oi|ola|gostei|perfeito) /, "");
    if (text.match(PRICE_QUESTION)?.index === 0) return [{ index, kind: "price" as const }];
    if (text.match(CONTRACT_QUESTION)?.index === 0) return [{ index, kind: "contract" as const }];
    return [];
  });
  if (requests.length !== 1) return null;
  const [{ index, kind }] = requests;
  const extraRequest = sentences.some((sentence, position) => position !== index &&
    !/^(?:oi|ola|gostei|perfeito|obrigad[oa])$/.test(comparable(sentence)) &&
    !(kind === "price" && isStandaloneBuyerBudget(sentence)) &&
    !(kind === "contract" && /^qual (?:e )?o proximo passo$/.test(comparable(sentence))));
  if (extraRequest) return null;
  if (kind === "price") {
    const price = findPublishedNamedPrice(sentences[index], sources);
    return price?.kind === "quote" ? { kind, text: price.text } : null;
  }
  const text = findPublishedContractEmailStep(sentences[index], sources);
  return text ? { kind, text } : null;
}
