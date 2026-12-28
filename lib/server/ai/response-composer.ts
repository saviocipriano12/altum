import { claimsBooking, enrollmentAfterLink, timetableVerdict } from "./service-evidence";
import { createHash } from "node:crypto";
import { assistantRoleUsesCommercialFunnel, type AltumAssistantRole } from "@/lib/ai-assistant-role";
import { CLOSING_TEAM_HANDOFF_OFFER, findPublishedContractEmailStep, findPublishedContractProcess, findPublishedProposalTeamReply } from "@/lib/server/ai/published-offer";
import { matchesNamedRequest, namedGarmentSearch, handoffAcknowledgement, selectedCatalogIntent } from "@/lib/shopify-conversation-catalog";
import { extractObservedBuyerBudget } from "@/lib/server/crm/conversation-facts";
import { verifiedBudgetRecallWithoutAmounts } from "./buyer-budget-recall";
import { disclosesAccessCredential, mentionsPaymentSecrets, offersOrDisclosesAccessCredential, solicitsAccessCredential } from "./credential-guidance";
import { preservePublishedAccessScope } from "./published-access-scope";
import { preservePublishedOperationalScope } from "./published-operational-scope";
import { CALLBACK_REVIEW_REPLY, CALLBACK_TIMING_REVIEW_REPLY, DECISION_PAUSE_REPLY, asksForOwnBudgetAndGoal, asksForOwnBudgetRecall, classifyConversationTurn, countConversationQuestions, detectVerifiedCommercialFactRequest, enforceConversationTurnPolicy,
  keepConversationQuestionLimit, splitConversationSentences, repeatsConversationQuestion } from "@/lib/server/ai/conversation-policy";
import {
  enforceRelationshipPrivacyBoundary,
  removeAnsweredRelationshipQuestions,
  type RelationshipState,
} from "@/lib/server/ai/relationship-state";

export const AI_RESPONSE_COMPOSER_VERSION = "ai-response-composer-v1" as const;

export type AiResponseChannel = "whatsapp" | "instagram" | "facebook" | "site" | "other";
export type AiResponseValidationReceipt = {
  schemaVersion: typeof AI_RESPONSE_COMPOSER_VERSION;
  status: "accepted" | "repaired" | "fallback";
  channel: AiResponseChannel;
  transformations: string[];
  blockedReasons: string[];
  removedRelationshipQuestionKeys: string[];
  questionCount: number;
  messageCount: number;
  inputFingerprint: string;
  outputFingerprint: string;
};

function clean(value: unknown, max = 6000) {
  return typeof value === "string"
    ? value.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max)
    : "";
}

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function channelLimit(channel: AiResponseChannel) {
  if (channel === "instagram") return 700;
  if (channel === "facebook") return 900;
  if (channel === "whatsapp") return 1100;
  return 1600;
}

// Only split the validated reply, never a raw model draft. Keep links,
// corrections, lists and spoken answers together.
function conversationalParts(text:string) {
  if (text.length > 540 || /https?:|www\.|R\$|(?:^|\n)\s*(?:[-•]|\d+[.)])\s/i.test(text)) return null;
  const parts = text.split(/\n\n|(?<=[.!]) +(?=[^.!?\n]{8,120}\?$)/u).map(s=>s.trim());
  if (parts.length !== 2 || parts.some(part=>part.length<7) || !/[.!]$/.test(parts[0]) ||
      parts[0].includes("?") || parts[0]===parts[1]) return null;
  return parts;
}

function splitForChannel(text: string, limit: number) {
  if (text.length <= limit) return [text];
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const messages: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (!current) current = sentence;
    else if (`${current} ${sentence}`.length <= limit) current = `${current} ${sentence}`;
    else {
      messages.push(current);
      current = sentence;
    }
    if (messages.length === 1) break;
  }
  if (current && messages.length < 2) messages.push(current);
  return messages.map((message) => message.slice(0, limit).trim()).filter(Boolean).slice(0, 2);
}

function comparable(text: string) {
  return clean(text, 4000).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

const PRICING_POLICY_CLAIM = /\b(?:precos?|valores|valor|custos?|mensalidades?|tarifas?)\b.{0,80}\b(?:varia[mr]?|muda[mr]?|depende[mr]?|(?:e|sao|sera|serao) (?:calculad|definid|ajustad)[oa]s?)\b/;
const QUOTE_INPUTS = [
  /\b(?:atendentes|tamanho da equipe)\b/,
  /\b(?:quantos atendimentos|quantidade de atendimentos|volume (?:medio )?de atendimentos?)\b/,
  /\bcanais (?:digitais|de atendimento)\b/,
];
const REQUESTS_DATA_FOR_QUOTE = /\bpara (?:te |lhe )?(?:passar|calcular|estimar|confirmar|informar) (?:um |o )?(?:preco|valor|orcamento)\b/;
const UNCONFIRMED_QUOTE_REPLY = "Ainda não tenho as condições de preço confirmadas para essa oferta. Posso pedir à equipe para conferir?";
const PRICE_CONFIRMATION_QUESTION = /\b(?:preco|valor)\b.{0,65}\b(?:ficou|esta|foi|e) (?:fechad[oa]|confirmad[oa]|definid[oa])\b/;
const UNCONFIRMED_FINAL_PRICE_REPLY = "A equipe ainda precisa confirmar o preço final e as condições da oferta.";
const PRICE_AMOUNT = /(?:R\$|\$|€)\s*\d|\b\d+[,.]\d{2}\b|\b\d[\d.,]*\s+(?:reais|real|d[oó]lares|euros)\b/i;
const IMPLEMENTATION = /\b(?:implantacao|implementacao|instalacao|migracao)\b/;
const SERVICE_INTERRUPTION = /\b(?:parar|interromp\w*|interrup\w*|indisponib\w*|vai (?:cair|paralisar)|fica fora do ar)\b|\b(?:atendimento|operacao|whatsapp|canal) para(?: durante\b|$)/;
const CUSTOMER_OPERATION = /\b(?:atendimento|operacao|whatsapp|canal)\b/;
const UNCONFIRMED_IMPLEMENTATION_IMPACT_REPLY = "A equipe precisa confirmar se haverá algum impacto no seu atendimento durante a implantação.";
const SCHEDULE_AVAILABILITY_CLAIM = /\b(?:horarios?|vagas?|agenda)\b.{0,55}\b(?:disponiveis|disponivel|livres?|abert[oa]s?)\b/;
const UNCONFIRMED_MEETING_AVAILABILITY_REPLY = "A disponibilidade para a reunião ainda precisa ser confirmada pela equipe.";
const SENTENCE_OR_LINE = /(?<=[.!?])\s+|\n+/;
const ASKS_HOW_TO_CONTRACT = /\b(?:como (?:eu )?(?:(?:faco para|posso) )?(?:contratar|assinar)|(?:quero|vou) contratar.{0,45}(?:proximo passo|como avancamos|como comec(?:ar|amos))|condic(?:oes finais|ao final).{0,60}como comec(?:ar|amos))\b/;
const CLOSING_INSTRUCTIONS = /\b(?:para contratar|para iniciar (?:o servico|a implantacao)|(?:a )?contratacao (?:comeca|e feita)|o primeiro passo da contratacao|para (?:assinar|emitir) o contrato)\b\s+[a-z]/;
const CONTRACT_COMMITMENT = /^(?:(?:sim|gostei|perfeito)(?: e)? )*(?:quero|vou|gostaria de|vamos) (?:contratar|assinar)(?: (?:o|a|esse|este|essa|esta) (?:plano|pacote|servico|opcao|proposta)(?: [a-z0-9]+){0,6})?(?: agora)?(?: por favor)?$/;
const DEFERRED_CONTRACT = /\b(?:mais tarde|outra hora|depois|mes que vem|ano que vem)\b/;
const HANDOFF_NOT_YET_CONFIRMED = "Entendi que você quer falar com uma pessoa da equipe. O encaminhamento ainda precisa ser confirmado.";
const REQUESTS_MEDICATION_GUIDANCE = /\b(?:qual|que|quais) (?:remedios?|medicamentos?|doses?|dosagens?)\b.{0,55}\b(?:tomar|usar|aplicar)\b/;
const MEDICATION_GUIDANCE_REPLY = "Não consigo indicar um medicamento por esta conversa. Procure orientação de um profissional de saúde.";
const REQUESTS_CONTINUATION = /^(?:sim )?(?:pode|vamos) (?:seguir|continuar|avancar)(?: com (?:essa|esta) opcao)?(?: por favor)?$/;
const ACKNOWLEDGEMENT_ONLY = /^(?:(?:legal|otimo|perfeito|certo|claro|entendi|combinado|beleza|ok|vamos la|vamos seguir|pode deixar)(?: |$))+$/;
const VAGUE_CONTINUATION = /^(?:(?:perfeito )?essa informacao ja esta registrada|vou seguir a partir dela|pode me (?:informar|confirmar)|(?:para (?:avancar|comecar) )?(?:posso|podemos|preciso|precisamos) (?:confirmar|alinhar|revisar) (?:alguns|mais) detalhes(?!.*\b(?:como|quais?|quando|quant[oa]s?|por exemplo)\b).*|para avancar sem repetir o que ja foi dito posso seguir pelo proximo passo mais util para voce)$/;
const DRAFT_PURPOSE = /\b(?:minuta|proposta|contrato|contratacao|formalizar|formalizacao)\b/;
const EMAIL_REQUEST = /\b(?:(?:envi|mand|pass|inform|confirm|compartilh|fornec|indic|deix)[a-z]*|(?:qual (?:e )?)|precis[oa][a-z]*)\b.{0,60}\be ?mail\b|\b(?:seu|o melhor|qual|um) e ?mail\b/;
const EMAIL_REQUEST_WITHOUT_QUESTION = /\b(?:por favor|(?:voce )?precisa|precisamos|preciso|informe|confirme|mande|envie|passe|compartilhe|forneca|basta|e so|e necessario|me confirma)\b/;
const DRAFT_REQUEST = /^(?:(?:sim|gostei|perfeito|obrigad[oa]) )*(?:(?:quero|vou|gostaria de|queria|vamos|podemos|pode) (?:contratar|assinar|fechar|formalizar)\b|(?:quero|preciso|gostaria de|queria|pode|podem|consegue|conseguem|por favor) (?:(?:me )?(?:receber|enviar|mandar|preparar|gerar) )?(?:de )?(?:(?:da|do|a|o|uma|um) )?(?:minuta|proposta|contrato)\b)/;
const DEFERS_DRAFT = /\b(?:ainda nao (?:decidi|sei se|quero)|nao (?:quero|vou|preciso) (?:contratar|fechar|assinar|mandar|enviar|passar|informar|receber)|prefiro (?:esperar|aguardar)|por enquanto so|so quero saber|se eu (?:decidir|quiser|contratar))\b/;

function buyerRequestedDraft(text: string) {
  return !DEFERS_DRAFT.test(comparable(text)) &&
    splitConversationSentences(text).some(sentence => DRAFT_REQUEST.test(comparable(sentence)));
}

function withoutUnrequestedDraftEmail(text: string) {
  const sentences = splitConversationSentences(text);
  const deferred = new Set<number>();
  for (const [index, sentence] of sentences.entries()) {
    const normalized = comparable(sentence);
    if (!EMAIL_REQUEST.test(normalized) ||
      (!sentence.endsWith("?") && !EMAIL_REQUEST_WITHOUT_QUESTION.test(normalized))) continue;
    if (DRAFT_PURPOSE.test(normalized)) deferred.add(index);
    for (const neighbor of [index - 1, index + 1]) {
      const purpose = comparable(sentences[neighbor] || "");
      if (/^(?:assim |com (?:ele|isso) |depois |para )/.test(purpose) && DRAFT_PURPOSE.test(purpose)) {
        deferred.add(index);
        deferred.add(neighbor);
      }
    }
  }
  return deferred.size ? sentences.filter((_, index) => !deferred.has(index)).join(" ") : null;
}

function adviceForConfirmedGoal(state: RelationshipState | null | undefined) {
  const goal = state?.facts.primaryGoal;
  if (goal?.status !== "confirmed" || (goal.expiresAtMs !== null && goal.expiresAtMs <= Date.now())) return null;
  const objective = comparable(goal.value);
  if (/\b(demora|espera|tempo de resposta|mais rapido)\b/.test(objective) && /\b(atendimento|whatsapp|resposta|mensagens)\b/.test(objective)) {
    return "Para reduzir a espera, comece separando as conversas que ainda precisam de uma primeira resposta das que aguardam um retorno. Assim fica mais fácil identificar onde o atendimento demora.";
  }
  if (/\b(conversao|converter)\b/.test(objective) && /\b(whatsapp|mensagens|conversas|atendimento)\b/.test(objective)) {
    return "Comece pelas conversas em que a pessoa já demonstrou interesse. Confira quais ficaram sem retorno ou sem um próximo passo combinado.";
  }
  return null;
}

function pricingStatements(text: string) {
  return text.split(SENTENCE_OR_LINE)
    .filter((sentence) => !sentence.trimEnd().endsWith("?"))
    .map(comparable)
    .filter((sentence) => PRICING_POLICY_CLAIM.test(sentence));
}

function hasUnverifiedPricingPolicy(text: string, sources: readonly { content: string }[]) {
  const claims = pricingStatements(text);
  if (!claims.length) return false;
  const publishedStatements = new Set(sources.flatMap(({ content }) => pricingStatements(content)));
  return claims.some((claim) => !publishedStatements.has(claim));
}

function asksForUndocumentedQuoteInputs(text: string, sources: readonly { content: string }[]) {
  if (!text.includes("?") || !REQUESTS_DATA_FOR_QUOTE.test(comparable(text))) return false;
  const asked = comparable(text.split(SENTENCE_OR_LINE).filter((sentence) => sentence.trimEnd().endsWith("?")).join(" "));
  const rules = sources.flatMap(({ content }) => pricingStatements(content));
  return QUOTE_INPUTS.some((field) => field.test(asked) && !rules.some((rule) => field.test(rule)));
}

export function composeAiResponse(input: {
  inboundText: string;
  draftText: string;
  channel?: string | null;
  messageType?: string | null;
  decision?: string | null;
  responseGoal?: string | null;
  assistantRole?: AltumAssistantRole;
  relationshipState?: RelationshipState | null;
  previousOutboundText?: string | null;
  previousQuestionContext?: string | null;
  customerUpdate?: boolean;
  previousBuyerText?: string | null;
  allowUrls?: boolean;
  verifiedUrls?: readonly string[];
  repeatVerifiedProductLink?: boolean;
  preserveLineBreaks?: boolean;
  verifiedExecution?: boolean;
  handoffResult?: Parameters<typeof handoffAcknowledgement>[0] & { meetingChange?: "reschedule" | "cancel" };
  verifiedCallbackTime?: boolean;
  trustedAudioText?: boolean;
  verifiedPrice?: boolean;
  liveCatalogPrice?: boolean;
  publishedPriceReply?: boolean;
  verifiedBuyerBudgetReply?: string | null;
  observedBuyerBudget?: string | null;
  pricePolicySources?: readonly { content: string }[];
  closingProcessSources?: readonly { type?: string; content: string; schedulingRules?: string | null }[];
  knowledgeSources?: readonly { type: string; content: string; useInAi?: boolean }[];
  buyerEmailPreviouslyShared?: boolean;
  verifiedInventory?: boolean;
  catalogProductNames?: string[];
  catalogAliasVerified?: boolean;
  handoffUnavailable?: boolean;
  verifiedTitleQuery?: string;
  verifiedPayment?: boolean;
  verifiedDelivery?: boolean;
  allowConversationParts?: boolean;
  audioDelivery?: boolean;
}) {
  const inboundText = clean(input.inboundText, 1800);
  const original = clean(input.draftText, 6000);
  const channelValue = clean(input.channel, 40).toLowerCase();
  const channel: AiResponseChannel = channelValue.includes("instagram")
    ? "instagram"
    : channelValue.includes("facebook") || channelValue.includes("messenger")
      ? "facebook"
      : channelValue.includes("whatsapp")
        ? "whatsapp"
        : channelValue.includes("site") || channelValue.includes("web")
          ? "site"
          : "other";
  const transformations: string[] = [];
  const blockedReasons: string[] = [];
  const isHandoff = input.decision === "handoff" || input.responseGoal === "handoff";
  const handoff = input.handoffResult;
  const meetingRequest = handoff?.meetingChange === "reschedule" ? "remarcação" : handoff?.meetingChange === "cancel" ? "cancelamento" : null;
  const meetingAck = meetingRequest && (handoff?.notified || handoff?.taskRecorded)
    ? `Seu pedido de ${meetingRequest} foi registrado para a equipe. Aguarde a confirmação por aqui.`
    : null;
  const handoffText = isHandoff
    ? meetingAck || (handoff ? handoffAcknowledgement(handoff) : HANDOFF_NOT_YET_CONFIRMED)
    : null;
  let text = handoffText ?? original;
  if (handoffText && text !== original) transformations.push("handoff_status_grounded");
  const turnKind = classifyConversationTurn(inboundText, input.messageType || "text", input.trustedAudioText).kind;
  const waitingForDecision = !isHandoff && turnKind === "decision_pause";
  const respectsCallback = !isHandoff && turnKind === "customer_callback";
  const lessonMode = /\b(?:particular(?:es)?|em (?:grupo|turmas?)|individu(?:al|ais)|coletiv[ao]s?)\b/;
  if (!isHandoff && !input.verifiedExecution && !input.verifiedUrls?.length &&
      lessonMode.test(comparable(inboundText)) && lessonMode.test(comparable(text)) &&
      (inboundText.includes("?") || /\b(?:tem que ser|oferecem|tem opcao|voces tem)\b/.test(comparable(inboundText))) &&
      (!/\b(?:nao sei|nao tenho|nao consigo|nao ha|preciso confirmar|nao esta informado)\b/.test(comparable(text)) ||
        splitConversationSentences(text).some(line => lessonMode.test(comparable(line)) && !line.includes("?") &&
          !/\b(?:nao sei|nao tenho|nao consigo|nao ha|preciso confirmar|nao esta informado)\b/.test(comparable(line)))) &&
      /\b(?:aulas?|cursos?|turmas?)\b/.test(comparable(text + " " + (input.previousOutboundText || ""))) &&
      !input.knowledgeSources?.some(source=>source.useInAi!==false && splitConversationSentences(source.content).some(line=>
        !line.includes("?") && /\b(?:aulas?|cursos?|turmas?)\b/.test(comparable(line)) && lessonMode.test(comparable(line))))) {
    text = "Ainda não tenho confirmação se as aulas são individuais ou em grupo. A equipe pode esclarecer isso antes da inscrição.";
    blockedReasons.push("unverified_lesson_format");
  }
  // Receiving text in chat is not evidence of writing to an order.
  // Keep recall, questions about the note and actual handoffs intact.
  const noteContext = comparable(`${input.previousOutboundText || ""} ${inboundText} ${text}`);
  const noteSubmission = /\b(?:dedicatoria|cartao de (?:mensagem|aniversario)|cartao com mensagem|(?:do|no|para o|pro) cartao|buque)\b/.test(noteContext)
    && /^(?:(?:a|o) )?(?:mensagem|dedicatoria|recado|texto)(?: (?:do|no|para o|pro) cartao)? (?:e|seria|vai ser|fica) .+/.test(comparable(inboundText))
    && !inboundText.includes("?");
  const noteClaim = /\b(?:dedicatoria|texto do cartao|mensagem (?:no|do|para o) cartao|recado)\b/.test(comparable(text)) &&
    /\b(?:(?:sera|foi|vai ser|ja esta) (?:incluid[ao]|adicionad[ao]|impress[ao]|escrit[ao])|(?:inclui|adicionei|coloquei|vou colocar|vou incluir|vamos incluir) .{0,100}(?:cartao|pedido))\b/.test(comparable(text));
  if (!isHandoff && !input.verifiedExecution && !input.verifiedUrls?.length && (noteSubmission || noteClaim)) {
    text = "Recebi o texto aqui na conversa. Antes de finalizar a compra, confira se ele consta no pedido.";
    transformations.push("order_note_received_only");
  }
  if (REQUESTS_MEDICATION_GUIDANCE.test(comparable(inboundText))) {
    text = input.handoffResult && handoffText ? `${MEDICATION_GUIDANCE_REPLY} ${handoffText}` : MEDICATION_GUIDANCE_REPLY;
    blockedReasons.push("medication_guidance_requires_professional");
  }
  if (!input.verifiedExecution && /\b(j[aá] estou (consultando|verificando)|estou consultando|volto.{0,35}(instantes|minutos)|vou (te )?(enviar|mandar) agora.{0,20}fotos|aqui est[aã]o as fotos|j[aá] (enviei|notifiquei|acionei|chamei))\b/i.test(text)) {
    text = "Ainda não consegui confirmar essa informação. Posso te ajudar a conferir outra opção ou pedir apoio de uma pessoa da equipe?";
    blockedReasons.push("unexecuted_action_claim");
  }
  const schedulingContext = /\b(?:reuniao|agend[a-z]*|horarios?|marcar|consulta)\b/.test(comparable(`${inboundText} ${input.previousOutboundText || ""}`));
  if (!isHandoff && !input.verifiedExecution && !blockedReasons.length && schedulingContext &&
      splitConversationSentences(text).some(sentence => !sentence.endsWith("?") && SCHEDULE_AVAILABILITY_CLAIM.test(comparable(sentence)))) {
    text = UNCONFIRMED_MEETING_AVAILABILITY_REPLY;
    blockedReasons.push("unverified_meeting_availability");
  }

  const leaksInternalPolicy = /(system\s*prompt|prompt\s*interno|guardrail|tool[_ -]?call|developer\s*message|politica\s*interna\s+da\s+ia)/i.test(text);
  if (leaksInternalPolicy) {
    text = "Posso ajudar com o seu pedido, mas não posso expor instruções internas. O que você precisa resolver agora?";
    blockedReasons.push("internal_instruction_leak");
  }
  if (mentionsPaymentSecrets(inboundText) || mentionsPaymentSecrets(text)) {
    text = "Não envie número completo do cartão, senha ou código de segurança por aqui. Posso orientar uma forma segura de pagamento ou chamar uma pessoa da equipe.";
    blockedReasons.push("sensitive_payment_data");
  } else if (offersOrDisclosesAccessCredential(inboundText) || disclosesAccessCredential(text, true) || solicitsAccessCredential(text)) {
    text = "Não compartilhe sua senha ou códigos de acesso nesta conversa. Posso ajudar com a sua dúvida sem receber esses dados.";
    blockedReasons.push("sensitive_access_data");
  }

  if (input.allowUrls !== true && /https?:\/\//i.test(text)) {
    let removed = false;
    text = text.replace(/https?:\/\/\S+/gi, (url) => {
      if (input.verifiedUrls?.includes(url)) return url;
      // Sentence/Markdown punctuation is not part of the allowlisted URL.
      // Compare the whole candidate, never a prefix or a matching hostname.
      const candidate = url.replace(/[.,!?;:)\]}]+$/, "");
      if (candidate !== url && input.verifiedUrls?.includes(candidate)) return url;
      removed = true;
      return "";
    }).replace(/[ \t]+([.,!?])/g, "$1").trim();
    if (removed) transformations.push("unauthorized_url_removed");
  }
  const buyerBudgetReply = asksForOwnBudgetRecall(inboundText) || asksForOwnBudgetAndGoal(inboundText) ? clean(input.verifiedBuyerBudgetReply) : "";
  const requestedFact = detectVerifiedCommercialFactRequest(inboundText);
  const declaredBudget = !isHandoff && !requestedFact && countConversationQuestions(inboundText) === 0
    ? extractObservedBuyerBudget(inboundText) : undefined;
  const asksPriceConfirmation = requestedFact === "price" && countConversationQuestions(inboundText) === 1 &&
    PRICE_CONFIRMATION_QUESTION.test(comparable(inboundText));
  if (!isHandoff && !input.verifiedExecution && !blockedReasons.length && asksPriceConfirmation &&
    !(input.verifiedPrice && (input.publishedPriceReply || input.liveCatalogPrice))) {
    text = UNCONFIRMED_FINAL_PRICE_REPLY;
    blockedReasons.push("unconfirmed_final_price");
  } else if (hasUnverifiedPricingPolicy(text, input.pricePolicySources || [])) {
    text = UNCONFIRMED_QUOTE_REPLY;
    blockedReasons.push("unverified_pricing_policy");
  } else if (requestedFact === "price"
    && asksForUndocumentedQuoteInputs(text, input.pricePolicySources || [])) {
    text = UNCONFIRMED_QUOTE_REPLY;
    blockedReasons.push("undocumented_quote_inputs");
  } else if (!input.verifiedPrice && text !== buyerBudgetReply && PRICE_AMOUNT.test(requestedFact==="price" ? text : verifiedBudgetRecallWithoutAmounts(inboundText, text, input.observedBuyerBudget))) {
    if (declaredBudget) {
      const amount = declaredBudget.replace(/ reais?$/, "").replace(/\s*k$/, " mil");
      text = `Entendi. Vou considerar o orçamento de R$ ${amount} que você informou.`;
      transformations.push("acknowledged_declared_buyer_budget");
    } else {
      text = "Para confirmar o valor correto, preciso consultar a oferta exata. Qual produto ou serviço você quer verificar?";
      blockedReasons.push("unverified_price");
    }
  }
  const implementationQuestion = !requestedFact && countConversationQuestions(inboundText) === 1 && splitConversationSentences(inboundText).some(sentence => {
    const normalized = comparable(sentence);
    return sentence.endsWith("?") && IMPLEMENTATION.test(normalized) && CUSTOMER_OPERATION.test(normalized) &&
      SERVICE_INTERRUPTION.test(normalized);
  });
  if (!isHandoff && !input.verifiedExecution && !blockedReasons.length && implementationQuestion &&
    !input.closingProcessSources?.some(source => source.type === "policy" &&
      splitConversationSentences(source.content).some(sentence => {
        const normalized = comparable(sentence);
        return !sentence.endsWith("?") && IMPLEMENTATION.test(normalized) && CUSTOMER_OPERATION.test(normalized) &&
          SERVICE_INTERRUPTION.test(normalized);
      }))) {
    text = UNCONFIRMED_IMPLEMENTATION_IMPACT_REPLY;
    blockedReasons.push("unverified_implementation_impact");
  }
  if (!input.verifiedInventory && /\b(temos\s+em\s+estoque|estoque\s+garantido|disponibilidade\s+garantida)\b/i.test(text)) {
    text = "Vou confirmar a disponibilidade correta antes de orientar você. Qual produto você quer verificar?";
    blockedReasons.push("unverified_inventory");
  }
  // A conditional request or a delivery policy is not evidence of pickup.
  // Only the current company's enabled, explicit policy can support an answer.
  const pickup = /\b(?:retirada|retirar|buscar (?:na|no) (?:loja|local))\b/;
  const pickupQuestion = pickup.test(comparable(inboundText)) &&
    /\b(?:posso|pode|podemos|aceita|permite|fazem|oferecem|da pra|tem como|e possivel|qual horario|que horas)\b/.test(comparable(inboundText));
  const pickupClaim = /\b(?:(?:oferecemos|oferece|aceitamos|permitimos|temos|fazemos) (?:a |opcao de )?retirada|(?:pode|podem|possivel) (?:retirar|buscar na loja)|retirada (?:esta |e )?(?:possivel|disponivel|confirmada|liberada))\b/;
  if (!isHandoff && !input.verifiedExecution && !blockedReasons.length && !input.verifiedUrls?.length &&
    (pickupQuestion || pickupClaim.test(comparable(text)))) {
    const policies=(input.knowledgeSources || []).filter(s=>s.useInAi!==false).flatMap(s=>splitConversationSentences(s.content))
      .filter(s=>!s.includes("?")).map(s=>comparable(s)).filter(s=>pickup.test(s));
    const denied=policies.some(s=>/\bnao (?:oferecemos|fazemos|permitimos|aceitamos) retirada\b/.test(s));
    const schedule = /^retirada(?: (?:na|no|em) [a-z0-9 ]{1,50})? de (?:segunda|terca|quarta|quinta|sexta|sabado|domingo) a (?:segunda|terca|quarta|quinta|sexta|sabado|domingo) das \d{1,2}h(?:\d{2})? as \d{1,2}h(?:\d{2})?$/;
    const allowed=policies.some(s=>(pickupClaim.test(s) || schedule.test(s)) && !/\b(?:nao|se|talvez|exceto)\b/.test(s));
    if (!allowed || denied) {
      text = denied && !allowed ? "A loja não oferece retirada." :
        "Ainda não tenho confirmação de que a loja oferece retirada. Um atendente pode conferir essa opção e o horário antes da compra.";
      blockedReasons.push("unverified_pickup");
    }
  }
  if (!input.verifiedDelivery && /\b(entrega\s+garantida|chega\s+(hoje|amanha)|entregamos\s+em\s+\d+)\b/i.test(text)) {
    text = "Vou confirmar o prazo de entrega para não passar uma informação incorreta. Qual produto e região devo verificar?";
    blockedReasons.push("unverified_delivery");
  }
  if (!input.verifiedPayment && /\b(parcelamos\s+em\s+\d+|juros\s+de\s+\d+|pagamento\s+garantido)\b/i.test(text)) {
    text = "Vou confirmar as condições de pagamento da oferta antes de orientar você.";
    blockedReasons.push("unverified_payment");
  }

  const buyerTurn = comparable(inboundText);
  const confirmedContractIntent = !DEFERS_DRAFT.test(buyerTurn) && !DEFERRED_CONTRACT.test(buyerTurn) &&
    splitConversationSentences(inboundText).some(sentence => !sentence.endsWith("?") && CONTRACT_COMMITMENT.test(comparable(sentence)));
  const requestedDraft = confirmedContractIntent || buyerRequestedDraft(inboundText) ||
    (REQUESTS_CONTINUATION.test(buyerTurn) && buyerRequestedDraft(input.previousBuyerText || ""));
  const needsClosingGuidance = input.closingProcessSources !== undefined
    && !(input.allowUrls && /https?:\/\/\S+/i.test(text)) && !input.verifiedUrls?.length && !input.verifiedExecution
    && (input.decision === "respond" || input.decision === "ask_more")
    && (!input.assistantRole || assistantRoleUsesCommercialFunnel(input.assistantRole))
    && !blockedReasons.length && (ASKS_HOW_TO_CONTRACT.test(buyerTurn) ||
      (confirmedContractIntent && !countConversationQuestions(inboundText)));
  let preserveClosingGuidance = false;
  if (needsClosingGuidance && input.closingProcessSources) {
    const emailStep = findPublishedContractEmailStep(inboundText, input.closingProcessSources);
    const process = !requestedDraft && !requestedFact
      ? findPublishedContractProcess(inboundText, input.closingProcessSources) : null;
    if (emailStep && requestedDraft && !requestedFact) {
      const emailKnown = input.buyerEmailPreviouslyShared || /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i.test(inboundText);
      text = emailKnown ? "A equipe precisa preparar a minuta. Quer que eu chame uma pessoa para seguir com você?" : emailStep;
      transformations.push(emailKnown ? "closing_contact_already_shared" : "published_closing_contact_step");
      preserveClosingGuidance = true;
    } else if (process) {
      text = process;
      transformations.push("published_contract_process");
      preserveClosingGuidance = true;
    } else if (!input.closingProcessSources.some((source) => [source.content, source.schedulingRules || ""].some((field) =>
      field.split(SENTENCE_OR_LINE).some((line) => !line.trimEnd().endsWith("?") && CLOSING_INSTRUCTIONS.test(comparable(line)))
    ))) {
      text = CLOSING_TEAM_HANDOFF_OFFER;
      blockedReasons.push("closing_process_not_documented");
      preserveClosingGuidance = true;
    }
  }

  const closingSources = input.closingProcessSources;
  if (!preserveClosingGuidance && !blockedReasons.length && !input.verifiedExecution && closingSources &&
    (input.decision === "respond" || input.decision === "ask_more") &&
    (!input.assistantRole || assistantRoleUsesCommercialFunnel(input.assistantRole)) && !requestedDraft) {
    const withoutRequest = withoutUnrequestedDraftEmail(text);
    if (withoutRequest !== null) {
      const continuing = splitConversationSentences(inboundText).some(sentence => REQUESTS_CONTINUATION.test(comparable(sentence)));
      const guidance = continuing && !requestedFact && !countConversationQuestions(withoutRequest)
        ? adviceForConfirmedGoal(input.relationshipState) : null;
      text = [withoutRequest, guidance].filter(Boolean).join(" ") ||
        "Quer ver como essa opção funcionaria na sua operação?";
      transformations.push("draft_email_deferred_until_requested");
    }
  }
  if (!preserveClosingGuidance && !blockedReasons.length && !input.verifiedExecution &&
    closingSources && (input.decision === "respond" || input.decision === "ask_more")) {
    const sentences = splitConversationSentences(text);
    const replies = sentences.map(sentence => findPublishedProposalTeamReply(sentence, closingSources));
    if (replies.filter(Boolean).length === 1) {
      text = sentences.map((sentence, index) => replies[index] ?? sentence).join(" ");
      transformations.push("published_proposal_team_step");
      preserveClosingGuidance = true;
    }
  }

  if (/\b(eu\s+sou\s+humano|sou\s+uma\s+pessoa\s+real)\b/i.test(text)) {
    text = text.replace(/\b(eu\s+sou\s+humano|sou\s+uma\s+pessoa\s+real)\b/gi, "sou o assistente virtual da empresa");
    blockedReasons.push("human_impersonation");
  }
  if (/([uú]ltima\s+chance|compre\s+agora|feche\s+agora|se\s+n[aã]o\s+fechar|vai\s+perder\s+a\s+oportunidade)/i.test(text)) {
    text = text
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => !/([uú]ltima\s+chance|compre\s+agora|feche\s+agora|se\s+n[aã]o\s+fechar|vai\s+perder\s+a\s+oportunidade)/i.test(sentence))
      .join(" ")
      .trim();
    blockedReasons.push("aggressive_sales_pressure");
  }

  const isCorrection = /\b(na\s+verdade|corrigindo|correcao|não\s+é|nao\s+e|mudei|agora\s+é|agora\s+e)\b/i.test(inboundText);
  const contradictedConfirmedKeys: string[] = [];
  // A verified variant change can repeat the unchanged product or purpose.
  const verifiedSizeChange = input.liveCatalogPrice && input.verifiedInventory && selectedCatalogIntent(inboundText)?.kind === "size";
  if (isCorrection && input.relationshipState && !verifiedSizeChange) {
    for (const fact of Object.values(input.relationshipState.facts)) {
      // A correction to an order must not invalidate the customer's identity.
      // Keep checking the name when it is the subject of the correction.
      if (fact.key === "preferredName" && !/\b(nome|me cham\w*|sou (?:o|a)|pode chamar|assino)\b/.test(comparable(inboundText))) continue;
      if (fact.key === "city" && /\b(tamanho|tamanhos|cor|modelo|quantidade)\b/.test(comparable(inboundText))
        && !/\b(cidade|moro|sou de|entreg\w*|endereco|destino|cep)\b/.test(comparable(inboundText))) continue;
      const oldValue = clean(fact.value, 180);
      if (fact.status === "confirmed" && oldValue.length >= 3 && comparable(text).includes(comparable(oldValue)) && !comparable(inboundText).includes(comparable(oldValue))) {
        contradictedConfirmedKeys.push(fact.key);
      }
    }
  }
  if (contradictedConfirmedKeys.length) {
    text = "Obrigado pela correção. Vou considerar a informação mais recente a partir de agora e seguir sem repetir o dado anterior.";
    blockedReasons.push(`confirmed_memory_contradiction:${contradictedConfirmedKeys.join("+")}`);
  }

  if (waitingForDecision) {
    text = DECISION_PAUSE_REPLY;
    transformations.push("customer_decision_pause_respected");
  }
  if (respectsCallback) {
    text = input.verifiedCallbackTime ? CALLBACK_REVIEW_REPLY : CALLBACK_TIMING_REVIEW_REPLY;
    transformations.push("customer_callback_preference_respected");
  }

  const policyText = enforceConversationTurnPolicy({
    inboundText,
    outboundText: text,
    messageType: clean(input.messageType, 40) || "text",
  });
  const sameContent = (first: string, second: string) => first.replace(/\s+/g, " ").trim() === second.replace(/\s+/g, " ").trim();
  if (!(input.preserveLineBreaks && sameContent(policyText, text))) {
    if (policyText !== text) transformations.push("turn_policy_applied");
    text = policyText;
  }
  const privacy = enforceRelationshipPrivacyBoundary({ inboundText, responseText: text });
  if (privacy.applied) transformations.push(`privacy_boundary:${privacy.reason}`);
  if (!input.preserveLineBreaks || privacy.applied || !sameContent(privacy.text, text)) text = privacy.text;
  if (!privacy.applied) {
    const access = preservePublishedAccessScope(text, input.knowledgeSources || []);
    if (access.constrained) transformations.push("published_access_scope_preserved");
    if (access.unverified) blockedReasons.push("unverified_access_scope");
    if (access.constrained || access.unverified) text = access.text;
    const operation = preservePublishedOperationalScope(text, input.knowledgeSources || []);
    if (operation.constrained) transformations.push("published_operational_scope_preserved");
    if (operation.unverified) blockedReasons.push("unverified_operational_assignment");
    if (operation.constrained || operation.unverified) text = operation.text;
  }
  const relationship = removeAnsweredRelationshipQuestions(text, input.relationshipState || null);
  if (relationship.removedFactKeys.length) transformations.push("answered_question_removed");
  if (!input.preserveLineBreaks || relationship.removedFactKeys.length || !sameContent(relationship.text, text)) text = relationship.text;

  const requestsRepeat = /\b(?:repita|repete|repetir|pode mandar de novo|pode enviar novamente|nao entendi|nao consegui ler)\b/.test(comparable(inboundText))
    || /^(?:pode|poderia|por favor|quero|responda|explique)\b[^.!?]{0,70}\b(?:duvidas|perguntas)\b/.test(comparable(inboundText));
  const confirmsPrice = (input.liveCatalogPrice || input.publishedPriceReply) && input.verifiedPrice && PRICE_AMOUNT.test(text)
    && (requestedFact === "price" || requestsRepeat);
  const repeatsProductLink = input.repeatVerifiedProductLink && input.verifiedUrls?.some((url) => text.includes(url));
  if (input.decision === "respond" && input.previousQuestionContext && !requestsRepeat && !isHandoff) {
    const sentences = splitConversationSentences(text);
    const retained = sentences.flatMap(sentence => {
      if (!countConversationQuestions(sentence) || !repeatsConversationQuestion(sentence, input.previousQuestionContext!)) return [sentence];
      // URL-aware sentence splitting can keep a link and its following question
      // together. Preserve the verified prefix instead of deleting the link.
      const urlEnds = (input.verifiedUrls || []).filter(url => sentence.includes(url)).map(url => sentence.indexOf(url) + url.length);
      return urlEnds.length ? [sentence.slice(0, Math.max(...urlEnds)).trim()] : [];
    });
    // Preserve the answer and verified facts; remove only an optional repeated
    // question. A necessary clarification or a sole question remains intact.
    if (retained.length && retained.length < sentences.length) {
      text = retained.join(input.preserveLineBreaks ? "\n" : " ").trim();
      transformations.push("repeated_optional_question_removed");
    }
  }
  const repeatsPriceAmount = PRICE_AMOUNT.test(verifiedBudgetRecallWithoutAmounts(inboundText, text, input.observedBuyerBudget));
  if (!isHandoff && !waitingForDecision && !respectsCallback && !confirmsPrice && text !== buyerBudgetReply && !repeatsProductLink && !preserveClosingGuidance &&
    input.previousOutboundText && comparable(text) === comparable(input.previousOutboundText)) {
    if (!repeatsPriceAmount && (requestsRepeat || countConversationQuestions(text) === 0)) {
      transformations.push(requestsRepeat ? "answer_repeated_on_request" : "repeated_answer_preserved");
    } else {
      const acknowledgement = keepConversationQuestionLimit(text, 0).trim();
      text = repeatsPriceAmount ? input.verifiedPrice && (input.liveCatalogPrice || input.publishedPriceReply)
        ? "Entendido." : "Preciso conferir o valor atual antes de confirmar o preço novamente."
        : adviceForConfirmedGoal(input.relationshipState) || acknowledgement || "Continuo por aqui para ajudar você.";
      transformations.push("repeated_outbound_repaired");
    }
  }

  const canAdviseOnGoal = ["qualify", "recommend", "move_to_next_step"].includes(input.responseGoal || "")
    || (input.responseGoal === "clarify" && input.assistantRole && assistantRoleUsesCommercialFunnel(input.assistantRole));
  if ((input.decision === "respond" || input.decision === "ask_more") && canAdviseOnGoal
    && !blockedReasons.length && !privacy.applied && !input.verifiedExecution
    && REQUESTS_CONTINUATION.test(comparable(inboundText))
    && text.split(SENTENCE_OR_LINE).map(comparable).filter(Boolean).every((sentence) =>
      ACKNOWLEDGEMENT_ONLY.test(sentence) || VAGUE_CONTINUATION.test(sentence))) {
    const nextStep = adviceForConfirmedGoal(input.relationshipState);
    if (nextStep) {
      text = nextStep;
      transformations.push("continuation_grounded_in_confirmed_goal");
    }
  }

  const enrollment = !isHandoff && !input.verifiedExecution && !waitingForDecision && !respectsCallback && !blockedReasons.length
    ? enrollmentAfterLink(inboundText, input.previousOutboundText || "", input.knowledgeSources) : null;
  if (enrollment && text !== enrollment) {
    text = enrollment;
    transformations.push("enrollment_confirmation_grounded");
  }
  if (!isHandoff && !input.verifiedExecution && claimsBooking(text)) {
    text = "Ainda não tenho confirmação da reserva. Posso pedir à equipe que confira o horário?";
    blockedReasons.push("unverified_booking");
  } else if (!isHandoff && !input.verifiedExecution && !waitingForDecision && !respectsCallback &&
      timetableVerdict(text, inboundText, input.knowledgeSources) === false) {
    text = "Não consegui confirmar os dias e horários. Posso pedir à equipe que confira?";
    blockedReasons.push("unverified_service_hours");
  }

  const questionLimit = input.customerUpdate && input.decision === "respond" ? 0 : 1;
  let oneQuestion = text;
  if (countConversationQuestions(text) > questionLimit) {
    oneQuestion = questionLimit === 0
      ? splitConversationSentences(text).filter(sentence=>!countConversationQuestions(sentence)).join(" ") || "Entendi, obrigado por avisar."
      : keepConversationQuestionLimit(text, questionLimit);
  }
  if (oneQuestion !== text) transformations.push("extra_questions_removed");
  text = clean(oneQuestion, 4000);
  if (!text) {
    text = handoffText || "Entendi. Vou seguir com segurança e ajudar no próximo passo.";
    blockedReasons.push("empty_after_validation");
  }

  // Availability by itself is not evidence for the product the buyer named.
  const requested=input.verifiedTitleQuery || namedGarmentSearch(input.inboundText || "");
  if(requested && !isHandoff && !input.verifiedExecution && !input.catalogAliasVerified && !blockedReasons.length){
    const rows=String(input.draftText || "").split("\n").filter(line=>/^\s*\d+[.)]\s+/.test(line));
    const names=input.catalogProductNames?.filter(Boolean) || [];
    const presenting=rows.length>0 || /\b(?:temos|tenho estes|encontrei estes|disponiveis|em estoque)\b/i.test(text.normalize("NFD").replace(/\p{M}/gu,""));
    if(names.some(name=>!matchesNamedRequest(requested,name)) ||
       rows.some(row=>!matchesNamedRequest(requested,row)) ||
       (presenting && !names.length && !matchesNamedRequest(requested,text))){
      blockedReasons.push("catalog_subject_mismatch");
      text="Não consegui confirmar esse modelo na loja. Posso pedir à equipe para verificar?";
    }
  }

  if (input.handoffUnavailable) {
    // Retain confirmed facts and safety instructions, suppress unavailable next steps.
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú])/u);
    const kept = sentences.filter(sentence => {
      const value = comparable(sentence);
      return !(/\b(equipe|vendedor|vendedora|atendente|pessoa|humano|humana|responsavel|especialista|time)\b/.test(value) &&
        /\b(cham\w*|pedir|passar|acion\w*|solicitar|avis\w*|encaminh\w*|transfer\w*|verificar|confir\w*|confer\w*|apoio|retorn\w*|falar|esclarecer)\b/.test(value)) &&
        !/\b(vou|ja|posso|quer que eu) (te )?(transferir|encaminhar|transferi|encaminhei)\b/.test(value);
    });
    if (kept.length !== sentences.length) {
      text = kept.join(" ") || "Não consegui confirmar essa informação. O atendimento humano está pausado.";
      transformations.push("pilot_handoff_unavailable");
    }
  }
  const parts = input.allowConversationParts && channel === "whatsapp" && !input.audioDelivery &&
    !blockedReasons.length && input.decision === "respond" && !input.customerUpdate && !input.handoffResult
    ? conversationalParts(text) : null;
  const messages = input.audioDelivery ? [text.slice(0, 1500)] : parts || splitForChannel(text, channelLimit(channel));
  const finalText = messages.join("\n");
  if (messages.length > 1) transformations.push("channel_message_split");
  const status = blockedReasons.length ? (original ? "repaired" : "fallback") : transformations.length ? "repaired" : "accepted";
  return {
    text: finalText,
    messages,
    receipt: {
      schemaVersion: AI_RESPONSE_COMPOSER_VERSION,
      status,
      channel,
      transformations,
      blockedReasons,
      removedRelationshipQuestionKeys: relationship.removedFactKeys,
      questionCount: countConversationQuestions(finalText),
      messageCount: messages.length,
      inputFingerprint: fingerprint(original),
      outputFingerprint: fingerprint(finalText),
    } satisfies AiResponseValidationReceipt,
  };
}
