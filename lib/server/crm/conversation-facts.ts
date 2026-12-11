import { countConversationQuestions, splitConversationSentences } from "@/lib/server/ai/conversation-policy";

const budgetNumber = String.raw`\d+(?:[.,]\d+)*(?:\s*(?:mil|reais?|k))?`;
const budgetAmount = String.raw`(?:r\$\s*)?(${budgetNumber})\b(?![.,]\d|\s*%|\s*(?:x\b|×)|\s+(?:parcelas?|vezes|meses|dias|pessoas?|unidades?)\b)`;
const buyerBudgetPatterns = [
  new RegExp(String.raw`\b(?:meu|nosso)\s+orcamento\s*(?:agora\s+)?(?:e(?:\s+de)?|de|:|fica em)?\s*(?:ate\s*)?${budgetAmount}`, "g"),
  new RegExp(String.raw`\b(?:posso|podemos|consigo|conseguimos)\s+(?:investir|pagar|gastar)\s*(?:ate\s*)?${budgetAmount}`, "g"),
  new RegExp(String.raw`\b(?:meu|nosso)\s+orcamento\s+era\s+(?:r\$\s*)?${budgetNumber}\s*[,;.]?\s*(?:mas\s+)?agora\s+(?:e|sao|fica em|ficou em)\s*(?:ate\s*)?${budgetAmount}`, "g"),
  /\b(?:nao\s+(?:defini|definimos)\s+(?:(?:o|meu|nosso)\s+)?orcamento|nao\s+(?:tenho|temos)\s+(?:(?:um|o)\s+)?orcamento\s+definido|(?:meu|nosso)\s+orcamento\s+(?:esta|ficou)\s+(?:indefinido|a definir))\b/g,
];

function normalizeCommercialText(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function buyerStatements(value: string) {
  const text = value.trim().slice(0, 4000);
  if (/\b(?:se eu|se nos|supondo|por exemplo)\b/.test(normalizeCommercialText(text))) return "";
  return splitConversationSentences(text)
    .filter((sentence) => countConversationQuestions(sentence) === 0).join(" ").replace(/\s+/g, " ");
}

function budgetFromStatements(normalized: string): string | undefined {
  let latest: RegExpMatchArray | undefined;
  for (const pattern of buyerBudgetPatterns) {
    for (const match of normalized.matchAll(pattern)) {
      const before = normalized.slice(0, match.index);
      if (/\b(?:nao|nunca|se)\s*$/.test(before)) continue;
      if (!latest || match.index! + match[0].length > latest.index! + latest[0].length) latest = match;
    }
  }
  return latest ? latest[1]?.trim() ?? "" : undefined;
}

/** An empty value records a buyer's explicit withdrawal of the previous amount. */
export function extractObservedBuyerBudget(value: string): string | undefined {
  return budgetFromStatements(normalizeCommercialText(buyerStatements(value)));
}

export function isStandaloneBuyerBudget(value: string) {
  const normalized = normalizeCommercialText(value).trim().replace(/\s+/g, " ")
    .replace(/^(?:corrigindo|na verdade)[ ,:]+/, "").replace(/[.!]$/, "");
  return buyerBudgetPatterns.some((pattern) => [...normalized.matchAll(pattern)].some((match) => match[0] === normalized));
}

/** Conservative extraction for the passive CRM observer; never invent missing facts. */
export function extractObservedCommercialFacts(value: string) {
  const text = buyerStatements(value);
  const normalized = normalizeCommercialText(text);
  const facts: Record<string, string> = {};
  const capture = (key: string, pattern: RegExp) => {
    const match = text.match(pattern);
    const prefix = match?.index === undefined ? "" : normalized.slice(0, match.index);
    if (match?.[1] && !/\b(?:nao|nunca)\s*$/.test(prefix)) facts[key] = match[1].trim().slice(0, 320);
  };
  const budget = budgetFromStatements(normalized);
  if (budget !== undefined) facts.budgetBand = budget;
  const cityPrefix = normalized.match(/\b(?:moro em|minha cidade e|nossa empresa fica em|empresa em|estamos localizados em)\s+/);
  if (cityPrefix?.index !== undefined && !/\b(?:nao|nunca)\s*$/.test(normalized.slice(0, cityPrefix.index))) {
    const city = text.slice(cityPrefix.index + cityPrefix[0].length).match(/^([A-Za-zÀ-ÿ]+(?:\s+(?:de|do|da|dos|das)\s+[A-Za-zÀ-ÿ]+|\s+[A-ZÀ-Ý][a-zà-ÿ]+){0,4})/);
    if (city) facts.city = city[1].trim();
  }
  capture("teamSize", /\b(?:equipe|time)\s+(?:de|com)\s+(\d{1,3}\s*(?:pessoas|vendedores|atendentes|funcion[áa]rios)?)/i);
  capture("serviceInterest", /\b(?:tenho interesse (?:em|no|na)|quero contratar|preciso contratar|procuro)\s+([^.!?;]{3,160})/i);
  capture("primaryGoal", /\b(?:meu objetivo [ée]|nosso objetivo [ée]|quero melhorar|precisamos melhorar)\s+([^.!?;]{3,160})/i);
  capture("need", /\b(?:meu problema [ée]|nosso problema [ée]|a dificuldade [ée]|estamos com dificuldade (?:em|para))\s+([^.!?;]{3,200})/i);
  capture("deadline", /\b(?:preciso|precisamos|quero)\s+(?:come[çc]ar|implantar|resolver|ter pronto)\s+([^.!?;]{3,120})/i);
  if (!/\bnao\s+(?:sou|decido)\b/.test(normalized) && /\b(?:sou (?:o dono|a dona|proprietario|proprietaria)|eu que decido)\b/.test(normalized)) facts.decisionMaker = "Cliente declara ser o decisor";
  const priceObjection = normalized.match(/\b(?:achei|esta|ficou) (?:muito )?caro\b|\bfora do (?:meu |nosso )?orcamento\b/);
  if (priceObjection?.index !== undefined && !/\b(?:nao|nunca)\s*$/.test(normalized.slice(0, priceObjection.index))) facts.dominantObjection = text.slice(0, 320);
  return facts;
}
