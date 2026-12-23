import { countConversationQuestions, requestsTimeToDecide, splitConversationSentences } from "@/lib/server/ai/conversation-policy";

const units = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9 };
const teens = { dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19 };
const tens = { vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
const hundreds = { cento: 100, duzentos: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500, seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900 };
const wordValues: Record<string, number> = { ...units, ...teens, ...tens, ...hundreds, cem: 100 };
const under100 = `(?:${Object.keys(units).join("|")}|${Object.keys(teens).join("|")}|(?:${Object.keys(tens).join("|")})(?: e (?:${Object.keys(units).join("|")}))?)`;
const under1000 = `(?:cem|(?:${Object.keys(hundreds).join("|")})(?: e ${under100})?|${under100})`;
const amountInWords = `(?:(?:${under1000} )?mil(?: e ${under1000})?|${under1000}|zero)(?: de)? reais?`;
const budgetNumber = String.raw`(?:\d+(?:[.,]\d+)*(?:\s*(?:mil(?:\s+reais?)?|reais?|k))?|${amountInWords})`;
const budgetAmount = String.raw`(?:r\$\s*)?(${budgetNumber})\b(?![.,]\d|\s*%|\s*(?:x\b|×)|\s+(?:parcelas?|vezes|meses|dias|pessoas?|unidades?)\b)`;
const numericAmount = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d{1,7})(?:,\d{1,2})?`;
const shortBudgetAmount = new RegExp(String.raw`^(?:(?:tenho|temos) )?(?:ate )?(r\$\s*${numericAmount}(?:\s*(?:mil(?: reais?)?|reais?))?|${numericAmount}\s*(?:mil(?: reais?)?|reais?|k)|${amountInWords})$`);
const budgetQuestion = /^(?:qual(?: e)? (?:(?:o|a) )?(?:(?:seu|sua) )?(?:orcamento|faixa de (?:orcamento|investimento)|limite de investimento)|quanto (?:(?:voce|voces) )?(?:pode[m]?|pretende[m]?|consegue[m]?|pensa[m]?) (?:em )?investir)\b/;
const buyerBudgetPatterns = [
  new RegExp(String.raw`\b(?:meu|nosso)\s+(?:orcamento|(?:teto|limite)(?:(?: de (?:orcamento|investimento|gasto))|(?: para (?:gastar|pagar|investir)))?)\s*(?:agora\s+)?(?:e(?:\s+de)?|de|:|fica em)?\s*(?:ate\s*)?${budgetAmount}`, "g"),
  new RegExp(String.raw`\b(?:posso|podemos|consigo|conseguimos)\s+(?:investir|pagar|gastar)\s*(?:ate\s*)?${budgetAmount}`, "g"),
  new RegExp(String.raw`\b(?:tenho|temos)\s+ate\s+r\$\s*(${budgetNumber})\b(?=\s+(?:para (?:investir|contratar|implantar)|e (?:quero|queremos) (?:comecar|contratar|implantar))\b)`, "g"),
  new RegExp(String.raw`\b(?:meu|nosso)\s+orcamento\s+era\s+(?:r\$\s*)?${budgetNumber}\s*[,;.]?\s*(?:mas\s+)?agora\s+(?:e|sao|fica em|ficou em)\s*(?:ate\s*)?${budgetAmount}`, "g"),
  /\b(?:nao\s+(?:defini|definimos)\s+(?:(?:o|meu|nosso)\s+)?orcamento|nao\s+(?:tenho|temos)\s+(?:(?:um|o)\s+)?orcamento\s+definido|(?:meu|nosso)\s+orcamento\s+(?:esta|ficou)\s+(?:indefinido|a definir))\b/g,
];

function normalizeCommercialText(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function buyerStatements(value: string) {
  const text = value.trim().slice(0, 24000);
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
  if (!latest) return undefined;
  return normalizeBudgetAmount(latest[1]?.trim() ?? "");
}

function normalizeBudgetAmount(amount: string) {
  if (!amount || /^\d/.test(amount)) return amount;
  const words = amount.replace(/(?: de)? reais?$/, "");
  const thousands = words.match(/^(?:(.*) )?mil(?: e (.+))?$/);
  const sum = (number: string) => number.split(" ").reduce((value, word) => value + (wordValues[word] || 0), 0);
  const value = thousands ? (thousands[1] ? sum(thousands[1]) : 1) * 1000 + sum(thousands[2] || "") : sum(words);
  return `${value} ${value === 1 ? "real" : "reais"}`;
}

/** An empty value records a buyer's explicit withdrawal of the previous amount. */
export function extractObservedBuyerBudget(value: string): string | undefined {
  return budgetFromStatements(normalizeCommercialText(buyerStatements(value)));
}

/** A short amount is evidence only when it answers a single budget question that reached the buyer. */
export function readContextualBuyerBudget(value: string, prompt?: { sender: string; text: string; deliveryStatus?: string | null }) {
  if (prompt?.sender !== "agent" || !["sent", "delivered", "read"].includes(prompt.deliveryStatus?.toLowerCase() ?? "") ||
      countConversationQuestions(prompt.text) !== 1 || countConversationQuestions(value) !== 0) return undefined;
  const question = splitConversationSentences(prompt.text).find(sentence => sentence.endsWith("?"));
  const normalizedQuestion = normalizeCommercialText(question || "");
  if (!budgetQuestion.test(normalizedQuestion) || /\b(?:e|ou) (?:quanto|quant[ao]s?|qual|quais|como|quando|onde|quem)\b/.test(normalizedQuestion)) return undefined;

  const statements = splitConversationSentences(normalizeCommercialText(value)).map(sentence =>
    sentence.replace(/[.!]$/, "").replace(/\s+/g, " ").trim()
  ).filter(sentence => !/^(?:oi|ola|voltei|(?:oi|ola),? voltei|obrigad[oa]|valeu)$/.test(sentence));
  if (statements.length !== 1) return undefined;
  const answer = statements[0].replace(/^(?:corrigindo|na verdade)[ ,:]+/, "");
  if (/^(?:ainda )?nao (?:defini|definimos)$/.test(answer)) return "";
  const amount = answer.match(shortBudgetAmount)?.[1];
  return amount === undefined ? undefined : normalizeBudgetAmount(amount.replace(/^r\$\s*/, ""));
}

export function isStandaloneBuyerBudget(value: string) {
  const normalized = normalizeCommercialText(value).trim().replace(/\s+/g, " ")
    .replace(/^(?:corrigindo|na verdade)[ ,:]+/, "").replace(/[.!]$/, "");
  return buyerBudgetPatterns.some((pattern) => [...normalized.matchAll(pattern)].some((match) => match[0] === normalized));
}

/** Keep an explicitly declared buyer company in identity, not in its business segment. */
export function extractObservedBuyerCompany(value: string): string | undefined {
  const companies = new Set<string>();
  for (const sentence of splitConversationSentences(buyerStatements(value))) {
    const name = sentence.match(/\b(?:(?:minha|nossa) empresa\s+(?:se chama|[ée] chamada)|(?:o )?nome da (?:minha |nossa )?empresa [ée])\s+([^.!?;,]{2,120})/i)?.[1]
      || sentence.match(/\b(?:trabalho (?:na|no)|represento (?:a|o))\s+([^.!?;,]{2,120})/i)?.[1]
      || sentence.match(/\b(?:empresa|neg[oó]cio|loja)\s+(?:se chama|chamad[ao])\s+([^.!?;,]{2,120})/i)?.[1];
    const introduction = sentence.match(/\b(?:sou|eu sou|me chamo)\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ -]{0,60}?)\s+(?:da|do)\s+([^.!?;,]{2,120})/i);
    const normalized = normalizeCommercialText(sentence);
    if (/\b(?:nao|nunca)\s+(?:sou|trabalho|represento)|\b(?:nao|nunca)\s+(?:minha|nossa) empresa\b/.test(normalized)) continue;
    const person = introduction?.[1] || "";
    const affiliation = introduction && !/\b(?:fa|cliente|consumidor|usuario|visitante|admirador)\b/.test(normalizeCommercialText(person)) ? introduction[2] : undefined;
    const company = (name || affiliation)?.split(/\s+e\s+(?:somos|temos|queremos|precisamos|atuamos|trabalhamos|vendemos|atendemos|buscamos|usamos|estamos|gostaria|gostariamos|pretendo|pretendemos)\b/i)[0].trim();
    if (company) companies.add(company);
  }
  return companies.size === 1 ? [...companies][0] : undefined;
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
  if (!facts.teamSize) {
    const staffing = normalized.match(new RegExp(String.raw`\b(?:meus|nossos|tenho|temos|somos)\s+(\d{1,3}|${under100})\s+(atendentes|vendedores|funcionarios)\b`));
    const prefix = staffing?.index === undefined ? "" : normalized.slice(0, staffing.index);
    if (staffing && !/\b(?:nao|nunca)\s*$/.test(prefix)) {
      const amount = /^\d+$/.test(staffing[1]) ? Number(staffing[1]) :
        staffing[1].split(" ").reduce((total, word) => total + (wordValues[word] || 0), 0);
      facts.teamSize = `${amount} ${staffing[2]}`;
    }
  }
  capture("serviceInterest", /\b(?:tenho interesse (?:em|no|na)|quero contratar|preciso contratar|procuro)\s+([^.!?;]{3,160})/i);
  capture("primaryGoal", /\b(?:meu objetivo [ée]|nosso objetivo [ée]|quero melhorar|precisamos melhorar)\s+([^.!?;]{3,160})/i);
  if (!facts.primaryGoal) capture("primaryGoal", /\b(?:quero|queremos)\s+(organizar\s+[^.!?;,]{3,150})/i);
  capture("need", /\b(?:meu problema [ée]|nosso problema [ée]|a dificuldade [ée]|estamos com dificuldade (?:em|para))\s+([^.!?;]{3,200})/i);
  capture("deadline", /\b(?:preciso|precisamos|quero)\s+(?:come[çc]ar|implantar|resolver|ter pronto)\s+([^.!?;]{3,120})/i);
  if (!/\bnao\s+(?:sou|decido)\b/.test(normalized) && /\b(?:sou (?:o dono|a dona|proprietario|proprietaria)|eu que decido)\b/.test(normalized)) facts.decisionMaker = "Cliente declara ser o decisor";
  const priceObjection = normalized.match(/\b(?:achei|esta|ficou) (?:muito )?caro\b|\bfora do (?:meu |nosso )?orcamento\b/);
  if (requestsTimeToDecide(value)) facts.dominantObjection = value.trim().slice(0, 320);
  else if (priceObjection?.index !== undefined && !/\b(?:nao|nunca)\s*$/.test(normalized.slice(0, priceObjection.index))) facts.dominantObjection = text.slice(0, 320);
  return facts;
}
