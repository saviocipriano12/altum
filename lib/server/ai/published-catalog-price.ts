import { splitConversationSentences } from "./conversation-policy";
import { verifiedBudgetRecallWithoutAmounts } from "./buyer-budget-recall";
import { parsePublishedFixedPriceSentence } from "./published-offer";

export type PublishedCatalogFact = {
  id: string; type: string; content: string; productName?: string | null; serviceKey?: string | null;
  priceFrom?: number | null; priceTo?: number | null; currency?: string | null; duration?: string | null;
  availability?: string; availabilityConfigured?: boolean; useInAi?: boolean;
  inventoryQuantity?: number | null; backorderConfirmed?: boolean;
};

const normalized = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MONEY = /R\$\s*(\d+(?:[.,]\d+)*)|\b(\d+(?:[.,]\d+)*)\s+reais?\b/gi;
const OTHER_CURRENCY = /(?:US\$|\bUSD\b|\bEUR\b|€|£|(?<!R)\$)\s*\d/i;
const cents = (value: number) => Math.round(value * 100);
function parseAmount(value: string) {
  if (!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(value) && !/^\d+\.\d{1,2}$/.test(value)) return null;
  const number = value.includes(",") || /\.\d{3}/.test(value)
    ? Number(value.replace(/\./g, "").replace(",", ".")) : Number(value);
  return Number.isFinite(number) && number >= 0 ? cents(number) : null;
}

function cadences(value: string) {
  const text = normalized(value);
  return [
    /\b(?:mensal|mensais|por mes|ao mes)\b/.test(text) ? "month" : "",
    /\b(?:anual|anuais|por ano|ao ano)\b/.test(text) ? "year" : "",
    /\b(?:semanal|semanais|por semana)\b/.test(text) ? "week" : "",
    /\b(?:pagamento unico|uma unica vez|cobranca unica)\b/.test(text) ? "once" : "",
  ].filter(Boolean);
}

function namedClauses(sentence: string, facts: readonly PublishedCatalogFact[]) {
  const text = plain(sentence.normalize("NFC"));
  const names = [...new Set(facts.map(doc => doc.productName ? plain(doc.productName.normalize("NFC")).trim() : "").filter(name => name.length >= 4))];
  const hits: Array<{ name: string; index: number }> = [];
  for (const name of names) {
    let start = 0, index = text.indexOf(name, start);
    while (index >= 0) {
      if (!/[\p{L}\d]/u.test(text[index - 1] || " ") && !/[\p{L}\d]/u.test(text[index + name.length] || " ")) hits.push({ name, index });
      start = index + name.length; index = text.indexOf(name, start);
    }
  }
  hits.sort((left, right) => left.index - right.index || right.name.length - left.name.length);
  const exact = hits.filter((hit, index) => !hits.slice(0, index).some(other => hit.index < other.index + other.name.length));
  if (!exact.length) return [text];
  const clauses = [text.slice(0, exact[0].index)];
  for (let index = 0; index < exact.length; index++) {
    const hit = exact[index], next = exact[index + 1];
    const clause = text.slice(hit.index, next?.index);
    // A single amount after a list of offer names is ambiguous; quote each offer separately.
    if (next && /^(?:e(?: tambem| ainda)?|ou|,)(?:\s+(?:o|a|os|as))?$/.test(text.slice(hit.index + hit.name.length, next.index).trim())) return [text];
    clauses.push(clause);
  }
  return clauses;
}

export function containsPublishedPriceClaim(inboundText: string, replyText: string, observedBuyerBudget?: string | null) {
  return splitConversationSentences(replyText).some(sentence => {
    const text = verifiedBudgetRecallWithoutAmounts(inboundText, sentence, observedBuyerBudget);
    return !![...text.matchAll(MONEY)].length || OTHER_CURRENCY.test(text);
  });
}

/** A price in a generated reply needs an exact named offer, not merely a price somewhere in the KB. */
export function verifyPublishedCatalogReplyPrice(input: {
  inboundText: string; replyText: string; observedBuyerBudget?: string | null;
  facts: readonly PublishedCatalogFact[]; complete: boolean;
}) {
  const failure = { verified: false, sourceIds: [] as string[] };
  if (!input.complete) return failure;
  const used = new Set<string>();
  const declarations: PublishedCatalogFact[] = input.facts.filter(doc => ["faq", "policy"].includes(doc.type) && doc.useInAi !== false)
    .flatMap(doc => splitConversationSentences(doc.content).flatMap((sentence, index) => {
      const quote = parsePublishedFixedPriceSentence(sentence), value = quote && parseAmount(quote.amount);
      return quote && value !== null ? [{ id: `${doc.id}#${index}`, type: "published_price", productName: quote.name,
        content: quote.text, currency: "BRL", priceFrom: value! / 100, priceTo: value! / 100 }] : [];
    }));
  let claims = 0;
  const clauses = splitConversationSentences(input.replyText).flatMap(original => namedClauses(
    verifiedBudgetRecallWithoutAmounts(input.inboundText, original, input.observedBuyerBudget), [...input.facts, ...declarations]));
  for (const text of clauses) {
    const amounts = [...text.matchAll(MONEY)];
    if (!amounts.length) {
      if (OTHER_CURRENCY.test(text)) return failure;
      continue;
    }
    if (OTHER_CURRENCY.test(text)) return failure;
    const words = ` ${normalized(text)} `;
    const candidates = [...input.facts.filter(doc => doc.type === "catalog"), ...declarations].filter(doc =>
      doc.productName && normalized(doc.productName).length >= 4 && words.includes(` ${normalized(doc.productName)} `));
    const prefix = normalized(text.slice(0, amounts[0].index));
    const name = candidates.map(doc => normalized(doc.productName!)).filter(name => prefix === name || prefix.startsWith(`${name} `))
      .sort((left, right) => right.length - left.length)[0];
    if (!name) return failure;
    const matching = candidates.filter(doc => normalized(doc.productName!) === name);
    const priceLead = prefix.slice(name.length).trim();
    if (!/^(?:(?:que )?(?:custa|custam|e(?: de)?(?: ate)?|fica (?:por|a partir de|ate)|sai por|vai de|tem (?:o )?(?:preco|valor) (?:de|a partir de))|por|de|a partir de|desde|ate|entre)?$/.test(priceLead)) return failure;
    const activeCatalog = matching.filter(doc => doc.type === "catalog" && doc.useInAi !== false && doc.availabilityConfigured === true && doc.availability === "active");
    if (matching.some(doc => doc.type === "catalog") && !activeCatalog.length) return failure;
    const available = [...activeCatalog, ...matching.filter(doc => doc.type === "published_price")];
    if (available.some(doc => doc.currency !== "BRL" || doc.inventoryQuantity === 0 && !doc.backorderConfirmed ||
        typeof doc.priceFrom !== "number" || !Number.isFinite(doc.priceFrom) || doc.priceFrom < 0 ||
        doc.priceTo != null && (!Number.isFinite(doc.priceTo) || doc.priceTo < doc.priceFrom))) return failure;
    const prices = new Set(available.map(doc => `${cents(doc.priceFrom!)}:${doc.priceTo == null ? "" : cents(doc.priceTo)}`));
    if (prices.size !== 1) return failure;
    const low = cents(available[0].priceFrom!), high = available[0].priceTo == null ? null : cents(available[0].priceTo);
    const values = amounts.map(match => parseAmount(match[1] || match[2]));
    if (values.some(value => value === null)) return failure;
    if (high === low) {
      if (values.some(value => value !== low)) return failure;
    } else if (values.length === 1) {
      const prefix = normalized(text.slice(0, amounts[0].index));
      if (!(values[0] === low && /\b(?:a partir de|desde)\s*$/.test(prefix)) &&
          !(high !== null && values[0] === high && /\bate\s*$/.test(prefix))) return failure;
    } else if (values.length === 2 && high !== null && values[0] === low && values[1] === high) {
      const between = normalized(text.slice(amounts[0].index! + amounts[0][0].length, amounts[1].index));
      if (!/^(?:a|ate|e)$/.test(between)) return failure;
    } else return failure;
    const sourceCadences = new Set(available.flatMap(doc => cadences(`${doc.content} ${doc.duration || ""}`)));
    const priceCadenceText = text.includes("[orcamento informado]")
      ? text.split(/\b(?:(?:seu|vosso|nosso)\s+(?:limite|teto|orcamento)|orcamento\s+(?:informado|que voce))\b/)[0] : text;
    const replyCadences = cadences(priceCadenceText);
    const requestedCadences = cadences(input.inboundText);
    if (replyCadences.length > 1 || replyCadences.some(period => sourceCadences.size !== 1 || !sourceCadences.has(period)) ||
        !replyCadences.length && requestedCadences.some(period => sourceCadences.size !== 1 || !sourceCadences.has(period))) return failure;
    claims += amounts.length;
    for (const doc of available) used.add(doc.id);
  }
  return claims ? { verified: true, sourceIds: [...used] } : failure;
}
