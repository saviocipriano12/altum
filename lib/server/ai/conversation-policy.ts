export type ConversationTurnKind =
  | "greeting"
  | "relational"
  | "correction"
  | "conversation_request"
  | "decision_pause"
  | "customer_callback"
  | "product_request"
  | "direct_question"
  | "commercial_need"
  | "continuation";

export type ConversationTurnPolicy = {
  kind: ConversationTurnKind;
  normalizedText: string;
  shouldRetrieveKnowledge: boolean;
  allowCatalog: boolean;
  mustAcknowledgeFirst: boolean;
  resetCommercialTopic: boolean;
  maxQuestions: number;
};

export type VerifiedCommercialFactKind =
  | "price"
  | "inventory"
  | "payment"
  | "delivery"
  | "commercial_policy";

function normalize(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9?\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const handoffTarget = String.raw`(?:(?:um|uma|o|a)\s+)?(?:human[oa]|atendente|pessoa|alguem|consultora?|vendedora?|gerente|supervisora?|equipe(?:\s+comercial)?|atendimento humano|suporte humano)`;
const explicitHandoff = new RegExp(String.raw`(?:\b(?:falar|conversar|tratar)\s+com\s+|\b(?:chame|chamar|acione|acionar|me passe para|me transfira para|me encaminhe para|me passar para|me transferir para|me encaminhar para)\s+|\b(?:ser atendid[oa]|ser transferid[oa])\s+por\s+)${handoffTarget}\b`);
const shortHandoff = new RegExp(String.raw`^(?:por favor\s+)?(?:(?:quero|preciso de|gostaria de)\s+)?${handoffTarget}(?:\s+por favor)?\??$`);

export function requestsHumanHandoff(value: string) {
  return value.split(/[.!?;,]|\bmas\b/iu).map(normalize).some(text => {
    if (/\bnao\s+(?:quero|preciso|prefiro|pode|chame|chamar|acione|acionar|me (?:chame|passe|transfira|encaminhe))\b/.test(text)) return false;
    return shortHandoff.test(text) || explicitHandoff.test(text);
  });
}

const asksForDecisionTime = /^(?:pode me dar|me da|posso ter|(?:eu )?(?:preciso|gostaria) de|(?:eu )?quero) (?:um tempo|mais tempo|um prazo|(?:\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|alguns|algumas) (?:dias?|semanas?)|ate (?:amanha|domingo|segunda|terca|quarta|quinta|sexta|sabado)(?: feira)?) (?:para|pra) (?:pensar|avaliar|decidir)\??$/;
const beforeDecisionPause = /^(?:(?:entendi|certo|beleza|ta bom|ok|obrigad[oa])(?: (?:mas|por enquanto))? )+/;
const afterDecisionPause = / (?:e )?(?:eu |nos |a gente )?(?:te avis[oa]|te avisamos|te dou um retorno|te damos um retorno|entr[oa] em contato|entramos em contato|volt[oa] a falar|voltamos a falar)(?: depois)?$/;
const thinkingItOver = /^(?:(?:eu|nos) )?(?:vou|vamos|quero|preciso|prefiro|deixa eu) (?:pensar|avaliar|analisar)(?: (?:melhor|um pouco|com calma|sobre isso|(?:essa|a) (?:proposta|opcao))){0,2}(?: antes de decidir)?$/;
const consultingBeforeDeciding = /^(?:(?:eu |nos )?(?:vou|vamos|preciso|precisamos)|a gente (?:vai|precisa)) (?:falar|conversar|alinhar|validar) com (?:(?:o |a )?(?:meu|minha|nosso|nossa) (?:soci[oa]|equipe|chef[ea]|gerente|gestor[oa]?)|o financeiro)(?: antes de decidir)?$/;
const decidingLater = /^(?:depois|mais tarde) (?:eu )?(?:vejo|decido)$|^(?:ainda )?nao (?:decidi|decidimos|sei se vou contratar)$/;
export const DECISION_PAUSE_REPLY = "Claro, fique à vontade para avaliar com calma. Se quiser retomar ou se surgir uma dúvida, é só me chamar por aqui.";
export const CALLBACK_REVIEW_REPLY = "Entendi o horário que você pediu. A equipe ainda precisa confirmar o retorno.";
export const CALLBACK_TIMING_REVIEW_REPLY = "Entendi que você pediu um retorno. A equipe ainda precisa conferir o dia e o horário.";

/** A short request for decision time is distinct from a price question, a refusal or an instruction to proceed. */
export function requestsTimeToDecide(value: string) {
  const text = normalize(value).replace(beforeDecisionPause, "").replace(afterDecisionPause, "");
  return asksForDecisionTime.test(text) || thinkingItOver.test(text) || consultingBeforeDeciding.test(text) || decidingLater.test(text);
}

const declinesFurtherContact = [
  /^nao precisam? (?:me|nos) (?:chamar|ligar|procurar|retornar)(?: de novo| novamente| mais)?$/,
  /^nao (?:me|nos) (?:chamem?|liguem?|procurem?|retornem?)(?: de novo| novamente| mais)?$/,
  /^(?:eu(?: mesm[oa])? )?entro em contato se precisar$/,
  /^nao (?:me|nos) (?:mandem?|enviem?) mais mensagens$/,
  /^(?:eu )?nao quero(?: mais)? receber(?: mais)? mensagens$/,
  /^parem? de (?:me|nos) (?:mandar|enviar) mensagens$/,
];
const closesNegotiation = [
  /^(?:(?:eu|nos) )?nao (?:tenho|temos)(?: mais)? interesse(?: (?:na proposta|no produto|no servico))?$/,
  /^(?:(?:eu|nos) )?nao (?:quero|queremos) (?:seguir|prosseguir)(?: com (?:isso|a proposta|a compra))?$/,
  /^(?:(?:eu|nos) )?ja (?:fechei|fechamos|contratei|contratamos) com outr[oa](?: fornecedora?| empresa| prestadora?)?$/,
];
const closingCourtesy = /^(?:valeu|tchau|ate logo|ate mais|(?:muito )?obrigad[oa]s?(?: pel[oa] (?:atendimento|ajuda|retorno|envio|informacoes))?)$/;
const neutralAcknowledgment = /^(?:recebi|entendi|certo|tudo certo|ok|beleza)$/;

export function closesAutomaticFollowUp(value: string) {
  const parts = splitConversationSentences(value).flatMap(sentence => sentence.split(/[,;]/))
    .flatMap(sentence => normalize(sentence).split(/(?:^|\s+)(?:mas|porem)\s+/))
    .filter(part => part && part !== "por favor");
  if (parts.some(part => declinesFurtherContact.some(pattern => pattern.test(part)))) return true;
  const closing = (part: string) => closingCourtesy.test(part) || closesNegotiation.some(pattern => pattern.test(part));
  return parts.some(closing) && parts.every(part => closing(part) || neutralAcknowledgment.test(part));
}

const callbackPhrase = /^(?:voce )?(?:(?:pode|poderia|consegue) )?(?:me (?:chamar|chama|chame|ligar|liga|ligue|retornar|retorna|retorne)(?: de volta)?|retornar o contato) (?:para |pra |na |no )?(.+)$/;
const callbackTimeHint = /^(?:(?:hoje|amanha|domingo|segunda|terca|quarta|quinta|sexta|sabado|dia|as|mais tarde|depois do almoco|daqui a|semana que vem|(?:na )?proxima semana)\b|\d)/;
const callbackAvailability = /^(?:(?:hoje|agora|neste momento) )?(?:eu )?(?:(?:estou|to) (?:em (?:uma )?reuniao|ocupad[oa]|sem tempo)|nao (?:posso|consigo) (?:falar|atender))(?: (?:hoje|agora|neste momento))?$/;

function isCallbackContext(value: string) {
  return requestsTimeToDecide(value) || /^(?:oi|ola|entendi|obrigad[oa]|ok|certo)$/.test(normalize(value)) ||
    callbackAvailability.test(normalize(value));
}

function callbackTimingFromSentence(value: string) {
  const request = value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\s+/g, " ").replace(/^por favor[, ]+|[, ]+por favor[.!?]*$|[.!?]+$/g, "").trim();
  if (!request || request.length > 180) return null;
  const parts = request.split(/(?:[,;]\s*|\s+e\s+)(?=(?:voce )?(?:(?:pode|poderia|consegue) )?(?:me |retornar o contato))/);
  const timing = parts.pop()?.match(callbackPhrase)?.[1];
  if (!timing || !callbackTimeHint.test(timing) || !parts.every(isCallbackContext)) return null;
  return timing;
}

/** A standalone timing request can drive the callback response. Keep other questions on the normal reply path. */
export function customerCallbackTiming(value: string) {
  let timing: string | null = null;
  for (const sentence of splitConversationSentences(value)) {
    const candidate = callbackTimingFromSentence(sentence);
    if (candidate) {
      if (timing) return null;
      timing = candidate;
    } else if (!isCallbackContext(sentence)) return null;
  }
  return timing;
}

/** An explicit callback still supersedes generic follow-up when the same message has another question. */
export function hasCustomerCallbackRequest(value: string) {
  return splitConversationSentences(value).some(sentence => callbackTimingFromSentence(sentence) !== null);
}

const anotherQuestion = /\b(?:e|tambem) (?:o que|qual|quais|quanto|quem|como|quando|onde|por que)\b/;
const ownGoalQuestion = /\s+e (?:o que (?:eu )?(?:quero|queria|preciso|precisava) (?:organizar|melhorar|resolver)|qual (?:e|foi|era) (?:o )?meu objetivo)\??$/;

export function asksForOwnBudgetRecall(value: string) {
  const text = normalize(value);
  const describedAsOwn = /\b(?:meu|minha|nosso|nossa)\s+(?:teto|orcamento)\b/.test(text);
  const budgetGivenByBuyer = /\b(?:teto|orcamento) que (?:(?:eu|nos) )?(?:(?:te|lhe) )?(?:deixei|deixamos|informei|informamos|falei|falamos|dissemos|passei|passamos|disse)\b/.test(text);
  const givenByBuyer = /\b(?:deixei|deixamos|informei|informamos|falei|falamos|eu disse|dissemos|passei|passamos|combinamos)\b/.test(text);
  return countConversationQuestions(value) === 1 && !anotherQuestion.test(text) && !/\b(?:plano|pacote|servico|custa|preco|mensalidade)\b/.test(text) &&
    (budgetGivenByBuyer || (describedAsOwn && givenByBuyer)) && /\b(?:quanto|qual)\b/.test(text);
}

export function asksForOwnBudgetAndGoal(value: string) {
  const text = normalize(value);
  const goal = text.match(ownGoalQuestion);
  return countConversationQuestions(value) === 1 && Boolean(goal && asksForOwnBudgetRecall(text.slice(0, goal.index) + "?"));
}

/** A recall can include the team or discussed plan without asking for a seller's price. */
export function asksForOwnBudgetInContext(value: string) {
  if (asksForOwnBudgetRecall(value) || asksForOwnBudgetAndGoal(value)) return true;
  const text = normalize(value);
  if (/\bquanto (?:eu )?(?:disse|falei|informei|passei)\b/.test(text) && /\b(?:gastar|pagar|investir)\b/.test(text)
    && !/\b(?:preco|custa|mensalidade)\b/.test(text)) return true;
  return countConversationQuestions(value) >= 1 && countConversationQuestions(value) <= 3 &&
    /\borcamento\b/.test(text) && /\b(?:eu|nos|meu|nosso)\b/.test(text) &&
    /\b(?:lembra|lembrar|falei|falamos|informei|informamos|passei|passamos|disse|dissemos)\b/.test(text) &&
    !/\b(?:preco|custa|custar|mensalidade|quanto fica|valor do|valor da)\b/.test(text);
}

export function detectVerifiedCommercialFactRequest(value: string): VerifiedCommercialFactKind | null {
  const questions = splitConversationSentences(value).filter(sentence => sentence.endsWith("?"));
  const text = normalize(questions.length ? questions.join(" ") : value).slice(0, 24000);
  if (!text || asksForOwnBudgetInContext(value)) return null;
  const buyerBudgetStatement = !questions.length && /\b(?:meu|nosso) (?:orcamento|teto|limite)\b/.test(text)
    && /(?:r\$|\b\d+\b)/.test(text) && !/\b(?:quanto|qual|quais|como|quando|me (?:diga|informe))\b/.test(text);
  if (buyerBudgetStatement) return null;

  if (/\b(preco|precos|valor|valores|quanto custa|quanto fica|mensalidade|investimento)\b/.test(text)) {
    return "price";
  }
  if (/\b(estoque|em estoque|tem disponivel|esta disponivel|disponibilidade|a pronta entrega)\b/.test(text)) {
    return "inventory";
  }
  // A note accompanying a gift is not a payment method. Remove only the
  // stationery reference so another payment question still gets checked.
  const paymentText = text.replace(/\bcartao (?:de (?:mensagem|aniversario|felicitacoes|agradecimento)|junto (?:com (?:o|a) (?:presente|buque)|ou (?:paga|custa|cobra) (?:a parte|extra))|(?:o que|que (?:mensagem|texto)) (?:eu )?(?:escrevi|coloquei|pedi pra escrever))\b/g, " ");
  if (/\b(forma de pagamento|formas de pagamento|parcelamento|parcela|parcelas|pix|boleto|cartao|checkout|link de pagamento)\b/.test(paymentText)) {
    return "payment";
  }
  if (/\b(prazo de entrega|quando chega|frete|entrega para|envia para|envio para)\b/.test(text)) {
    return "delivery";
  }
  if (/\b(garantia|troca|devolucao|cancelamento|reembolso|politica de)\b/.test(text)) {
    return "commercial_policy";
  }
  return null;
}

const URL_IN_CONVERSATION = /https?:\/\/[^\s<>]+/gi;

export function countConversationQuestions(text: string) {
  return (text.replace(URL_IN_CONVERSATION, "").match(/\?/g) || []).length;
}

export function splitConversationSentences(text: string) {
  // Keep original offsets while excluding punctuation inside URLs and amounts.
  const masked = text.replace(URL_IN_CONVERSATION, (url) => url.replace(/[.!?]/g, "_"))
    .replace(/(?<=\d)\.(?=\d)/g, "_");
  return Array.from(masked.matchAll(/[^.!?\r\n]+[.!?]?/g), (segment) =>
    text.slice(segment.index, segment.index + segment[0].length).trim()).filter(Boolean);
}

export function keepConversationQuestionLimit(value: string, maxQuestions = 1) {
  const raw = String(value || "").trim();
  const clean = raw.replace(/\s+/g, " ");
  if (!clean || maxQuestions < 1) return clean.replace(/https?:\/\/[^\s<>]+|\?/gi, (part) => part === "?" ? "." : part);
  if (countConversationQuestions(clean) <= maxQuestions) return clean;

  const segments = splitConversationSentences(raw);
  const kept: string[] = [];
  let questionCount = 0;

  for (const segment of segments) {
    if (!countConversationQuestions(segment)) {
      kept.push(segment);
      continue;
    }
    if (questionCount >= maxQuestions) continue;
    kept.push(segment);
    questionCount += 1;
  }

  return kept.join(" ").replace(/\s+/g, " ").trim() || clean;
}

export function repeatsConversationQuestion(current: string, previous: string) {
  const questions = (text: string) => splitConversationSentences(text)
    .filter(sentence => countConversationQuestions(sentence) > 0)
    .map(sentence => normalize(sentence).replace(/\?+/g, "").trim()).filter(Boolean);
  const keyWords = (question: string) => new Set(question.split(" ").filter(word =>
    word.length >= 4 && !/^(?:voce|voces|pode|posso|para|como|qual|quais|hoje|agora|sabe|mesmo|mesma)$/.test(word)));
  const earlierQuestions = questions(previous);
  const purchaseLinkOffer = (question: string) => /\blink\b/.test(question) && /\b(?:quer|gostaria|posso|envio|enviar|manda|mandar)\b/.test(question);
  return questions(current).some(question => earlierQuestions.some(earlier => {
    if (purchaseLinkOffer(question) && purchaseLinkOffer(earlier)) return true;
    if (question === earlier) return true;
    const left = keyWords(question);
    const right = keyWords(earlier);
    const hits = [...left].filter(word => right.has(word)).length;
    return hits >= 3 && hits / Math.max(left.size, right.size) >= 0.8;
  }));
}

/** A complete communication instruction is not a new transactional question.
 * Mixed requests remain with the conversational model instead of this parser. */
export function isPureCustomerCommunicationConstraint(value: string) {
  const text = normalize(value).replace(/[.!]+$/g, "").trim();
  if (text.length > 220 || /[?;,]|\b(?:mas|porem|quanto|pode|manda|envia|preciso)\b/.test(text)) return false;
  return /^(?:por favor )?nao precisa (?:mais )?(?:falar|mencionar|explicar|perguntar|repetir)\s+[a-z0-9 ]+$/.test(text);
}

export function classifyConversationTurn(value: string, messageType = "text", trustedAudioText = false): ConversationTurnPolicy {
  const text = normalize(value).slice(0, 800);
  const normalizedMessageType = normalize(messageType);
  const mediaMessage = /^(image|video|document|audio)$/.test(normalizedMessageType);
  const canReadCustomerIntent = !mediaMessage || (normalizedMessageType === "audio" && trustedAudioText);
  const correction = /\b(nao pedi|nao falei|nao perguntei|nao foi isso|entendeu errado|voce entendeu errado|nada a ver|eu quis dizer|na verdade)\b/.test(text);
  const asksToTalk = /\b(conversar primeiro|podemos conversar|pode conversar|quero conversar|so conversar|vamos conversar)\b/.test(text);
  const greeting = /^(oi|ola|opa|e ai|eai|bom dia|boa tarde|boa noite|fala)( tudo bem)?[?\s]*$/.test(text);
  const relational = /^(tudo bem|como voce esta|como voce ta|como vai|obrigad[oa]s?|valeu|beleza|show|kkk|haha)( por (tudo|isso|ajudar|sua ajuda))?[?\s]*$/.test(text);
  const productRequest = /\b(produto|produtos|servico|servicos|catalogo|modelo|opcao|opcoes|preco|valor|estoque|disponivel|disponibilidade|vende|vendem|oferece|oferecem|foto|imagem|video|mostra|mostrar)\b/.test(text);
  const commercialNeed = /\b(vender|vendas|lead|leads|cliente|clientes|atendimento|whatsapp|instagram|crm|funil|pipeline|proposta|orcamento|trafego|captacao|conversao)\b/.test(text);
  const directQuestion =
    text.includes("?") ||
    /^(qual|quais|quanto|como|quando|onde|porque|por que|voces|voce tem|tem como|posso)\b/.test(text) ||
    /\b(preciso de ajuda|preciso falar|me ajuda|pode me ajudar|quero ajuda|tenho um problema)\b/.test(text);

  let kind: ConversationTurnKind = "continuation";
  if (correction) kind = "correction";
  else if (asksToTalk) kind = "conversation_request";
  else if (canReadCustomerIntent && requestsTimeToDecide(value)) kind = "decision_pause";
  else if (canReadCustomerIntent && customerCallbackTiming(value)) kind = "customer_callback";
  else if (greeting && !commercialNeed && !productRequest && text.split(" ").length <= 5) kind = "greeting";
  else if (relational && !commercialNeed && !productRequest) kind = "relational";
  else if (productRequest || (mediaMessage && normalizedMessageType !== "audio")) kind = "product_request";
  else if (directQuestion) kind = "direct_question";
  else if (commercialNeed) kind = "commercial_need";

  const rejectsTopic = correction && /\b(nao pedi|nao falei|nao perguntei|nao foi isso|nada a ver)\b/.test(text);
  const noRetrieval = kind === "greeting" || kind === "relational" || rejectsTopic ||
    kind === "conversation_request" || kind === "decision_pause" || kind === "customer_callback";
  return {
    kind,
    normalizedText: text,
    shouldRetrieveKnowledge: !noRetrieval && (mediaMessage || productRequest || directQuestion || text.split(" ").length >= 4),
    allowCatalog: kind === "product_request" || (mediaMessage && normalizedMessageType !== "audio"),
    mustAcknowledgeFirst: kind === "correction" || kind === "conversation_request" || kind === "relational",
    resetCommercialTopic: rejectsTopic || kind === "conversation_request",
    maxQuestions: kind === "decision_pause" || kind === "customer_callback" ? 0 : 1,
  };
}

export function knowledgeScoreThreshold(mode: "keyword" | "hybrid" | "semantic") {
  if (mode === "semantic") return 1.15;
  if (mode === "hybrid") return 0.9;
  return 1;
}

export function conversationPolicyInstruction(policy: ConversationTurnPolicy) {
  if (policy.kind === "greeting") return "Este turno e apenas uma saudacao: acolha e deixe a pessoa falar, sem oferta ou qualificacao.";
  if (policy.kind === "relational") return "Este turno e relacional: responda como uma pessoa e nao transforme a fala em pitch.";
  if (policy.kind === "correction") return policy.resetCommercialTopic
    ? "O lead rejeitou uma suposicao: descarte apenas o assunto rejeitado, responda ao pedido explicito e nao reinicie a qualificacao."
    : "O lead corrigiu um detalhe: use o valor mais recente, preserve o restante da conversa e responda ao pedido atual sem reiniciar o atendimento.";
  if (policy.kind === "conversation_request") return "O lead pediu conversa: converse primeiro, sem diagnostico, oferta ou coleta mecanica de dados.";
  if (policy.kind === "decision_pause") return "A pessoa pediu tempo para decidir. Reconheça a pausa sem pressionar, fazer perguntas ou combinar um retorno que ela não pediu.";
  if (policy.kind === "customer_callback") return "A pessoa pediu retorno em outro momento. Preserve a preferência e só confirme uma ação que tenha sido registrada.";
  if (policy.kind === "product_request") return "O lead pediu produto, servico ou midia: use somente fatos relevantes da base e responda ao pedido antes de conduzir.";
  if (policy.kind === "direct_question") return "O lead fez uma pergunta ou pediu ajuda: responda diretamente ou acolha o pedido especifico antes de qualquer proximo passo comercial.";
  if (policy.kind === "commercial_need") return "O lead mostrou uma necessidade: entenda o momento com uma pergunta contextual antes de recomendar uma oferta.";
  return "Continue do assunto vivo sem reiniciar a conversa nem repetir perguntas.";
}

export function enforceConversationTurnPolicy(input: {
  inboundText: string;
  outboundText: string;
  messageType?: string;
}) {
  const policy = classifyConversationTurn(input.inboundText, input.messageType);
  const outbound = String(input.outboundText || "").replace(/\s+/g, " ").trim();
  const normalizedOutbound = normalize(outbound);
  const hasCommercialPush = /\b(consultoria|diagnostico|oferta|proposta|plano|pacote|gerar leads|vender mais|nicho|orcamento|agendar|reuniao|gargalo|objetivo comercial|resultado comercial|melhorar conversao|organizar atendimento|direcionar)\b/.test(normalizedOutbound);

  if (policy.kind === "correction" && policy.resetCommercialTopic && hasCommercialPush && !/\b(nao|sem|deix|desconsider|desculp|entendi errado|tem razao)\b/.test(normalizedOutbound)) {
    return "Você tem razão — eu entendi errado. Vamos deixar isso de lado. Sobre o que você gostaria de conversar?";
  }
  if (policy.kind === "conversation_request" && hasCommercialPush) {
    return "Claro. Podemos conversar sem pressa. O que você gostaria de me contar?";
  }
  if (policy.kind === "greeting" && hasCommercialPush) {
    return "Oi! Tudo bem? Pode falar — como posso te ajudar?";
  }
  if (policy.kind === "relational" && hasCommercialPush) {
    if (/\b(obrigad[oa]s?|valeu)\b/.test(policy.normalizedText)) {
      return "Imagina! Se precisar, estou por aqui.";
    }
    return "Tudo certo por aqui 😊 E com você?";
  }
  return keepConversationQuestionLimit(input.outboundText, policy.maxQuestions);
}
