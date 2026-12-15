import { countConversationQuestions, splitConversationSentences } from "./conversation-policy";
import { extractObservedBuyerBudget, extractObservedCommercialFacts, isStandaloneBuyerBudget, readContextualBuyerBudget } from "@/lib/server/crm/conversation-facts";
import { asksForOwnBudgetAndGoal, asksForOwnBudgetRecall } from "./conversation-policy";
import { isConversationReplyTurn, isUndeliveredConversationTurn, selectConversationContext } from "./conversation-context";

const PRICE_QUESTION = /\b(?:quanto (?:custa|fica)|qual (?:e )?(?:o |a )?(?:preco|valor|mensalidade)|(?:saber|informar) (?:o |a )?(?:preco|valor|mensalidade))\s+(?:(?:do|da|o|a|de)\s+)?((?:plano|pacote|servico) .+)$/;
const FIXED_PRICE = /^(?:(?:o|a)\s+)?((?:plano|pacote|servi[cç]o)\s+[\p{L}\d][\p{L}\d -]{0,68}?)\s+custa\s+R\$\s*(\d+(?:\.\d{3})*(?:,\d{2})?)(\s+(?:(?:por|ao)\s+(?:m[êe]s|ano)|mensais|anuais|[àa] vista))?\.?$/iu;
export function parsePublishedFixedPriceSentence(sentence: string) {
  const match = sentence.match(FIXED_PRICE);
  return match ? { name: match[1], amount: match[2], cadence: match[3] || "", text: sentence } : null;
}
const CONTRACT_CHOICE = /\b(?:quero|vou|gostaria de)\s+(?:contratar|assinar)\s+(?:(?:o|a)\s+)?((?:plano|pacote|servico) .+)$/;
const CONTRACT_QUESTION = /\bcomo(?: eu)?(?: faco para| posso)?\s+(?:contratar|assinar)\s+(?:(?:o|a)\s+)?((?:plano|pacote|servico) .+)$/;
const CONTRACT_CONTACT = /^para (?:contratar|assinar)\s+(?:(?:o|a)\s+)?((?:plano|pacote|servi[cç]o)\s+[\p{L}\d][\p{L}\d -]{0,68}?)\s*,\s*informe\s+(?:o\s+|seu\s+)?e-?mail profissional para a equipe preparar a minuta\.?$/iu;
const SHARED_EMAIL = /^(?:(?:meu|nosso)\s+e-?mail(?:\s+profissional)?\s*(?:[ée]|:)?\s*)?([\w%+-]+(?:\.[\w%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?![\w@-])/i;
const ASKS_DRAFT_TIMING = /^(?:e )?(?:(?:pode|podem|consegue|conseguem|da para) (?:me )?(?:enviar|mandar|preparar) (?:a )?minuta(?: (?:ainda )?hoje)?|quando (?:a minuta fica pronta|(?:recebo|enviam|mandam) (?:a )?minuta)|qual (?:e )?o prazo (?:da|para a) minuta)$/;
const ASKS_PAYMENT_METHOD = /^(?:e )?(?:(?:posso|consigo|da para) pagar (?:com|no|via|por) (?:cartao(?: de (?:credito|debito))?|pix|boleto)|(?:aceita|aceitam) (?:cartao(?: de (?:credito|debito))?|pix|boleto)|quais (?:sao )?as formas de pagamento)$/;

const PROPOSAL_PROMISE = /^(?:(?:eu )?(?:posso|vou|consigo) |(?:deixa|deixe) (?:que )?eu )(?:(?:te|lhe) )?(?:preparar|montar|elaborar|gerar|fazer|enviar|mandar) (?:uma |a |sua )?(?:proposta|minuta) (?:do|de|para o) (.+?)(?: para (?:(?:voce|voces) )?(?:avaliar|analisar|revisar))?$/;
const PROPOSAL_HANDOFF_QUESTION = "Quer que eu encaminhe a conversa à equipe?";
const CONTRACT_HANDOFF_QUESTION = "Quer que eu chame alguém para seguir por aqui?";
export const CLOSING_TEAM_HANDOFF_OFFER = "A equipe pode confirmar as condições finais e como começar. Quer que eu encaminhe a conversa à equipe?";
const HANDOFF_CONSENT = /^(?:(?:sim|claro)(?: por favor)?|(?:(?:sim|claro) )?pode (?:chamar|encaminhar)(?: por favor)?|por favor (?:chame|encaminhe))$/;

type ContractMessage = { id: string; sender: "client" | "agent" | "system"; text: string; senderId?: string | null; deliveryStatus?: string | null };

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

export function findReferencedPublishedPrice(inbound: string, sources: readonly { type: string; content: string }[],
  conversation: readonly ContractMessage[], messageId: string) {
  const sentences = splitConversationSentences(inbound).map(comparable).filter(text => text && !/^(?:oi|ola|voltei|obrigad[oa])$/.test(text));
  if (sentences.length !== 1 ||
    !/^(?:e )?(?:quanto (?:custa|fica)(?: por mes)?|qual (?:e )?(?:o |a )?(?:preco|valor|mensalidade))\s+(?:aquele|aquela|daquele|daquela|esse|essa|desse|dessa)\s+(?:plano|pacote|servico)(?: (?:que (?:concentra|reune|unifica) o whatsapp|de que falamos|que voce mencionou))?$/.test(sentences[0])) return null;
  const offers = new Map<string, string>();
  for (const source of sources) {
    if (source.type !== "policy") continue;
    for (const sentence of splitConversationSentences(source.content)) {
      const name = sentence.match(FIXED_PRICE)?.[1];
      if (name) offers.set(comparable(name), name);
    }
  }
  const context = selectConversationContext(conversation.filter(isConversationReplyTurn), messageId);
  if (context.previousDeliveryUnconfirmed) return null;
  const turns = context.turns.slice(-12);
  const mentions = [...offers].filter(([key]) => turns.some(turn => ` ${comparable(turn.text)} `.includes(` ${key} `)));
  if (mentions.length !== 1 || (sentences[0].endsWith("o whatsapp") && !turns.some(turn => comparable(turn.text).includes("whatsapp")))) return null;
  const price = findPublishedNamedPrice(`Quanto custa o ${mentions[0][1]}`, sources);
  return price?.kind === "quote" ? { kind: "price" as const, text: price.text } : null;
}

export function findBuyerBudgetRecall(inbound: string, conversation: readonly ContractMessage[], messageId: string) {
  const asksGoal = asksForOwnBudgetAndGoal(inbound);
  if (!asksGoal && !asksForOwnBudgetRecall(inbound)) return null;
  const currentIndex = conversation.findIndex(turn => turn.id === messageId);
  const previousTurns = conversation.slice(0, currentIndex === -1 ? conversation.length : currentIndex)
    .filter(isConversationReplyTurn);
  let budget: string | undefined;
  let buyerGoal = "";
  for (let index = previousTurns.length - 1; index >= 0; index--) {
    const message = previousTurns[index];
    if (message.sender !== "client") continue;
    if (budget === undefined) budget = extractObservedBuyerBudget(message.text) ?? readContextualBuyerBudget(message.text, previousTurns[index - 1]);
    if (asksGoal && !buyerGoal) buyerGoal = extractObservedCommercialFacts(message.text).primaryGoal || "";
    if (budget !== undefined && (!asksGoal || buyerGoal)) break;
  }
  if (budget === undefined) return null;
  const budgetReply = budget
    ? `O último orçamento que você informou foi de R$ ${budget.replace(/ reais?$/, "")}.`
    : "Seu último retorno deixou o orçamento em aberto.";
  const goalReply = buyerGoal ? ` Você mencionou como objetivo ${buyerGoal.replace(/[.!?]+$/, "")}.`
    : asksGoal ? " Pode me confirmar seu objetivo?" : "";
  return { kind: "buyer_budget" as const, text: budgetReply + goalReply };
}

function findTeamContractStep(offerName: string, sources: readonly { type?: string; content: string }[]) {
  for (const source of sources) {
    if (source.type !== "policy") continue;
    for (const sentence of splitConversationSentences(source.content)) {
      const offer = sentence.match(CONTRACT_CONTACT)?.[1];
      if (offer && comparable(offer) === offerName) return { offer, sentence };
    }
  }
  return null;
}

export function findPublishedContractEmailStep(inbound: string, sources: readonly { type?: string; content: string }[]) {
  const names = requestedOfferNames(inbound, CONTRACT_CHOICE);
  return names.size === 1 ? findTeamContractStep([...names][0], sources)?.sentence ?? null : null;
}

export function findPublishedContractProcess(inbound: string, sources: readonly { type?: string; content: string }[]) {
  const names = requestedOfferNames(inbound, CONTRACT_QUESTION);
  const offer = names.size === 1 ? findTeamContractStep([...names][0], sources)?.offer : null;
  return offer ? `Quando você decidir contratar o ${offer}, a equipe usa o e-mail profissional para preparar a minuta.` : null;
}

export function findPublishedProposalTeamReply(sentence: string, sources: readonly { type?: string; content: string }[]) {
  const requested = comparable(sentence).match(PROPOSAL_PROMISE)?.[1];
  if (!requested) return null;
  const offer = findTeamContractStep(requested, sources)?.offer;
  return offer ? `A equipe prepara a proposta do ${offer}. ${PROPOSAL_HANDOFF_QUESTION}` : null;
}

export function acceptsPublishedTeamHandoff(conversation: readonly ContractMessage[], messageId: string) {
  const index = conversation.findIndex(message => message.id === messageId);
  const buyer = conversation[index];
  const offer = index > 0 ? conversation.slice(0, index).findLast(isConversationReplyTurn) : undefined;
  if (buyer?.sender !== "client" || countConversationQuestions(buyer.text) || offer?.sender !== "agent" || offer.senderId !== "altum_ai" ||
    !["sent", "delivered", "read"].includes(offer.deliveryStatus || "") || !HANDOFF_CONSENT.test(comparable(buyer.text)) ||
    countConversationQuestions(offer.text) !== 1) return false;
  const sentences = splitConversationSentences(offer.text);
  return offer.text === CLOSING_TEAM_HANDOFF_OFFER ||
    (sentences.at(-2)?.startsWith("A equipe prepara a proposta do ") && sentences.at(-1) === PROPOSAL_HANDOFF_QUESTION) ||
    (sentences[0]?.startsWith("Recebi seu e-mail para a minuta do ") && sentences.at(-1) === CONTRACT_HANDOFF_QUESTION);
}

/** Bind the address to the buyer's choice and the email request immediately before it. */
export function readContractContactFollowUp(conversation: readonly ContractMessage[], index: number) {
  const buyer = conversation[index];
  if (buyer?.sender !== "client") return null;
  const previous = conversation.slice(0, index).filter(isConversationReplyTurn);
  const prompt = previous.at(-1);
  const selection = previous.at(-2);
  if (prompt?.sender !== "agent" || isUndeliveredConversationTurn(prompt) || selection?.sender !== "client") return null;
  const offer = prompt.text.trim().match(CONTRACT_CONTACT)?.[1];
  // A previously sent request can still receive an answer after the contracting guidance changed.
  const names = new Set([...requestedOfferNames(selection.text, CONTRACT_CHOICE), ...requestedOfferNames(selection.text, CONTRACT_QUESTION)]);
  if (!offer || names.size !== 1 || !names.has(comparable(offer))) return null;

  const email = buyer.text.trim().match(SHARED_EMAIL);
  if (!email || email[1].length > 254) return null;
  const remainder = buyer.text.trim().slice(email[0].length);
  if (remainder && !/^(?:[.!](?:\s|$)|\r?\n)/.test(remainder)) return null;
  const questions = splitConversationSentences(remainder).map(comparable).filter(Boolean);
  if (questions.some(question => !ASKS_DRAFT_TIMING.test(question) && !ASKS_PAYMENT_METHOD.test(question) &&
    !/^(?:obrigad[oa]|valeu)$/.test(question))) return null;
  return { offer, email: email[1].toLowerCase(), requestedStep: prompt.text,
    contextMessageIds: [selection.id, prompt.id], asksTiming: questions.some(question => ASKS_DRAFT_TIMING.test(question)),
    asksPayment: questions.some(question => ASKS_PAYMENT_METHOD.test(question)) };
}

export function publishedContractContactReply(contact: NonNullable<ReturnType<typeof readContractContactFollowUp>>,
  sources: readonly { type: string; content: string; productName?: string | null; paymentConditions?: string | null }[]) {
  const currentStep = findTeamContractStep(comparable(contact.offer), sources)?.sentence;
  if (!currentStep || comparable(currentStep) !== comparable(contact.requestedStep)) return null;
  const conditions = new Set(sources.filter(source => source.type === "catalog" && comparable(source.productName || "") === comparable(contact.offer))
    .map(source => source.paymentConditions?.trim()).filter(Boolean));
  const paymentConditions = conditions.size === 1 ? [...conditions][0] : undefined;
  const unanswered = [contact.asksTiming ? "quando a minuta fica pronta" : "",
    contact.asksPayment && !paymentConditions ? "quais formas de pagamento estão disponíveis" : ""].filter(Boolean);
  const nextStep = unanswered.length ? `A equipe pode confirmar ${unanswered.join(" e ")}.` : "A equipe prepara a minuta.";
  const payment = contact.asksPayment && paymentConditions
    ? `As condições de pagamento publicadas para esse plano são ${paymentConditions.replace(/[.!]+$/, "")}.` : "";
  return { kind: "contract_contact_received" as const, text: [
    `Recebi seu e-mail para a minuta do ${contact.offer}.`, nextStep, payment, CONTRACT_HANDOFF_QUESTION,
  ].filter(Boolean).join(" ") };
}

/** Skip generation only when every part of the turn has a verified, direct answer. */
export function findDirectPublishedReply(inbound: string, sources: readonly { type: string; content: string }[]) {
  const sentences = splitConversationSentences(inbound);
  const requests = sentences.flatMap<{ index: number; kind: "price" | "contract" }>((sentence, index) => {
    const text = comparable(sentence).replace(/^(?:oi|ola|gostei|perfeito) /, "");
    if (text.match(PRICE_QUESTION)?.index === 0) return [{ index, kind: "price" as const }];
    if ([CONTRACT_CHOICE, CONTRACT_QUESTION].some(pattern => text.match(pattern)?.index === 0)) return [{ index, kind: "contract" as const }];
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
  const step = findPublishedContractEmailStep(sentences[index], sources);
  if (step) return { kind, text: step };
  const process = findPublishedContractProcess(sentences[index], sources);
  return process ? { kind: "contract_process" as const, text: process } : null;
}
