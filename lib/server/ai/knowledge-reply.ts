import { splitConversationSentences } from "./conversation-policy";

const COMMON_WORDS = new Set(
  "ainda algo algumas alguns aqui aquilo atendente atendimento atende atendentes aquela aquele caixa cliente colocar como com consigo consegue conseguem conta dados desse dessa detalhe dentro dia disse dois duvida equipe esta este esse essa fala fazer fica foi funciona gente hoje isso mais manda mesmo mesma meu minha modo nosso nossa numero para pode podemos posso plano por porque quando quero qual quais quanto quatro reuniao saber seja seria serve sobre soma somente sistema usar tudo uma umas voce voces whatsapp".split(" ")
);

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

function topicWords(text: string) {
  return new Set((normalize(text).match(/[a-z]{4,}/g) || [])
    .filter(word => !COMMON_WORDS.has(word))
    .map(word => word.replace(/(?:coes|cao)$/, "cao").replace(/s$/, "")));
}

const CUSTOMER_DETAIL = /\b(pelo celular|por celular|no celular|via celular|(?:\d+|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez) (?:atendentes?|pessoas?|usuarios?|acessos?|operadores?))\b/;
const CHANNEL_INBOX = /\bcaixa de entrada\b/;
const INTERNAL_INSTRUCTION = /^(?:[-#*]|assistente|sistema|instrucoes?|politica|interno|restrito|nunca|sempre|se (?:o|a) (?:lead|cliente)|informe|envie|solicite|oriente|use|pede|peca|confirme|prometa|apresente|ignore|responda|diga|registre|encaminhe)\b|\b(?:prompt|guardrail|playbook|token secreto|senha|cvv|api key)\b/;
const UNCONFIRMED_DETAIL = "A equipe precisa confirmar esse detalhe.";
const UNCONFIRMED_ANSWER = "Ainda não tenho essa informação confirmada. Você pode pedir para falar com uma pessoa da equipe por aqui.";

function confirmsDeviceUse(sentence: string, question: string) {
  if (!/\b(?:funciona|disponivel|compativel|suporta|permite|possivel responder|pode ser usado)\b/.test(sentence) ||
      /\b(?:demonstracao|testar|ver se|talvez|a confirmar|precisa confirmar|mas|porem|exceto)\b/.test(sentence)) return false;
  const devices = [/\bcelular\b/, /\b(?:computador|desktop|notebook)\b/].filter(device => device.test(question));
  return devices.length > 0 && devices.every(device => device.test(sentence));
}

function knowledgeQuestion(inboundText: string) {
  const buyerSentences = splitConversationSentences(inboundText);
  const specificQuestion = buyerSentences.findLast(sentence => sentence.endsWith("?") ||
    /\b(?:a|minha) duvida (?:e|seria)\b/.test(normalize(sentence))) || buyerSentences.at(-1) || "";
  return { specificQuestion, question: normalize(specificQuestion) };
}

export function asksForDocumentedCapabilityDetail(inboundText: string) {
  return CUSTOMER_DETAIL.test(knowledgeQuestion(inboundText).question);
}

export function replyToDemoContinuation(inboundText: string, previousBuyerText?: string | null) {
  const question = normalize(inboundText);
  const earlier = normalize(previousBuyerText || "");
  if (!/\b(?:pode|podemos|vamos) (?:continuar|retomar|seguir) (?:do|de onde|de que) (?:ponto em que |ponto que )?(?:paramos|a gente parou)\b/.test(question) ||
      /\b(?:nao|cancelar|remarcar|reagendar|outra demonstracao|outro plano)\b/.test(question) ||
      !/\b(?:podemos|posso|quero|queremos|gostaria de) ver\b.{0,100}\b(?:na|em uma) demonstracao\b/.test(earlier) ||
      !CUSTOMER_DETAIL.test(earlier) || !/\bcelular\b/.test(earlier)) return null;
  return "Você queria ver como responder pelo celular na demonstração. A equipe precisa confirmar esse detalhe e a disponibilidade. Qual dia ou horário funciona para você?";
}

export function buildKnowledgeQuestionReply(inboundText: string, docs: readonly { content: string; type: string }[]) {
  const { specificQuestion, question } = knowledgeQuestion(inboundText);
  const words = topicWords(specificQuestion);
  const detail = question.match(CUSTOMER_DETAIL)?.[0];
  let best: { sentence: string; score: number; coversDetail: boolean } | null = null;

  for (const doc of docs) {
    if (doc.type === "catalog") continue;
    for (const part of splitConversationSentences(doc.content)) {
      const sentence = part.replace(/^(?:faq\s*:\s*)?(?:resposta\s*:\s*)/i, "").trim();
      const normalized = normalize(sentence);
      if (sentence.length < 20 || sentence.length > 240 || !/[.!]$/.test(sentence) ||
          /[:{}<>]|https?:\/\//i.test(sentence) || INTERNAL_INSTRUCTION.test(normalized) ||
          /\b(?:o assistente|para contratar|revisao humana e aceite)\b/.test(normalized) ||
          (/R\$|\b(?:custa|mensalidade|parcelas?)\b/i.test(sentence) && !/\b(?:quanto|preco|valor|custa|mensalidade)\b/.test(question))) continue;
      const sentenceWords = topicWords(sentence);
      const hits = [...words].filter(word => sentenceWords.has(word));
      const sharedInbox = CHANNEL_INBOX.test(question) && CHANNEL_INBOX.test(normalized);
      const coversDetail = !detail || (detail.includes("celular")
        ? confirmsDeviceUse(normalized, question)
        : normalized.includes(detail));
      // A demo reference alone cannot establish that a particular device or setup is supported.
      if (detail?.includes("celular") && !/\bcelular\b/.test(normalized)) continue;
      if (hits.length === 0 && !sharedInbox) continue;
      if (hits.length === 1 && hits[0] === "demonstracao" && words.size > 1 && !sharedInbox) continue;
      const score = hits.length + Number(sharedInbox) * 2 + Number(Boolean(detail && coversDetail));
      if (!best || score > best.score) best = { sentence, score, coversDetail };
    }
  }

  if (!best) return UNCONFIRMED_ANSWER;
  return best.coversDetail ? best.sentence : `${best.sentence} ${UNCONFIRMED_DETAIL}`;
}
