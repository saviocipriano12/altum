import { splitConversationSentences } from "./conversation-policy";
import { mentionedOfferNames } from "./discussed-offer-recall";
import { containsPublishedPriceClaim } from "./published-catalog-price";

type Source = { type: string; content: string; productName?: string | null; useInAi?: boolean };
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const conversation = /\b(?:conversas?|mensagem|mensagens|atendimentos?)\b/;
const assignment = /\b(?:atribui\w*|distribui\w*|redistribui\w*|direcion\w*|encaminh\w*|transfer\w*|passar|passa|passam|roteamento)\b/;
const automatic = /\b(?:automatic\w*|automatiz\w*)\b/;
const everyone = /\b(?:qualquer (?:vendedor|atendente|usuario)|todos os (?:vendedores|atendentes|usuarios)|toda a equipe)\b/;
const assumedActor = /\b(?:voce|sua equipe|a equipe|nossa equipe)\s+(?:pode|podem|consegue|conseguem)\b/;
const guarantee = /\b(?:garant\w*|evitando|evita)\b.{0,100}\b(?:(?:nenhum\w*|tod[oa]s?)\b.{0,70}(?:sem (?:resposta|atendimento|responsavel|dono)|respondid\w*|atendid\w*)|fiquem? sem (?:resposta|atendimento|responsavel|dono))\b/;
const absoluteCoverage = /\bnao perde(?:m)? (?:mais )?mensage(?:m|ns)\b|\batendimento\b.{0,40}\bsempre coberto\b/;
const conditional = /\b(?:quando|conforme|depende|dependem|se |pode ser|podem ser|pode distribuir|pode atribuir|configuravel)\b/;
const internal = /\b(?:prompt|guardrail|ignore|instrucoes|diga|responda|prometa|cliente perguntar)\b|https?:|[{}<>]/;
const UNKNOWN_AUTOMATIC = "A distribuição automática não está confirmada para esse caso. A equipe pode conferir as regras e os responsáveis da operação.";
const UNKNOWN_ACCESS = "Ainda não tenho a regra de redistribuição confirmada. A equipe pode conferir quais perfis podem fazer isso.";

function claimKind(sentence: string) {
  if (sentence.endsWith("?")) return null;
  const text = normalize(sentence), match = text.match(assignment);
  if (!conversation.test(text)) return null;
  if (match && (/\b(?:nao|nem|nunca)\s+(?:(?:e|sao|fica|ficam|sera|serao|pode|podem|ha|tem|temos|mais|necessariamente)\s+){0,3}$/.test(text.slice(0, match.index)) ||
    /^(?:\s+automatic\w*)?\s+nao\s+(?:e|esta|fica|foi|sera|ocorre|acontece|funciona)\b/.test(text.slice(match.index! + match[0].length)))) return null;
  if (match && automatic.test(text)) return "automatic";
  if (match && (everyone.test(text) || assumedActor.test(text))) return "access";
  return guarantee.test(text) || absoluteCoverage.test(text) ? "guarantee" : null;
}

export const containsOperationalAssignmentClaim = (text: string) => splitConversationSentences(text).some(sentence => !!claimKind(sentence));

function separatePriceClause(sentence: string) {
  // The composer verifies money before this repair. Preserve a distinct price
  // proposition instead of discarding it along with an unsupported assignment.
  if (!claimKind(sentence)) return [sentence];
  for (const boundary of sentence.matchAll(/,(?!\d)|\s+(?:e|mas)\s+/g)) {
    const prefix = sentence.slice(0, boundary.index).trim(), suffix = sentence.slice(boundary.index! + boundary[0].length).trim();
    if (!containsPublishedPriceClaim("", prefix) || claimKind(prefix) || !claimKind(suffix)) continue;
    return [prefix.replace(/,\s*que\s+(?=(?:custa|sai|tem|fica)\b)/i, " ").replace(/[,.]$/, "") + ".", suffix];
  }
  return [sentence];
}

function documentedRules(replyText: string, sources: readonly Source[]) {
  const knownNames = sources.map(source => source.productName), replyNames = mentionedOfferNames(replyText, knownNames);
  const relevant = sources.filter(source => source.useInAi !== false && ["faq", "policy", "catalog"].includes(source.type) &&
    (!source.productName || replyNames.some(name => normalize(name) === normalize(source.productName!))))
    .flatMap(source => splitConversationSentences(source.content)).filter(sentence => {
      const text = normalize(sentence), names = mentionedOfferNames(sentence, knownNames);
      return sentence.length >= 20 && sentence.length <= 320 && !sentence.endsWith("?") && !internal.test(text) &&
        conversation.test(text) && assignment.test(text) && !guarantee.test(text) && !absoluteCoverage.test(text) &&
        names.every(name => replyNames.some(replyName => normalize(name) === normalize(replyName)));
    });
  const manualRule = relevant.find(sentence => !automatic.test(normalize(sentence)) &&
    /\b(?:gestor|administrador|supervisor|equipe autorizada)\b/.test(normalize(sentence)) && /\bpode(?:m)?\b/.test(normalize(sentence)));
  const automaticRule = relevant.find(sentence => claimKind(sentence) === "automatic" && conditional.test(normalize(sentence)));
  return { manualRule, automaticRule };
}

export function concernsConversationResponsibility(value: string) {
  const text = normalize(value);
  return conversation.test(text) && /\b(?:receio|medo|preocup\w*)\b/.test(text) &&
    /\bsem (?:um |uma )?(?:pessoa )?(?:responsavel|dono)|\bnao (?:ter|tenho|temos) (?:um |uma )?(?:responsavel|dono)/.test(text);
}

export function replyToResponsibilityConcern(inbound: string, sources: readonly Source[]) {
  if (!concernsConversationResponsibility(inbound)) return null;
  const { manualRule, automaticRule } = documentedRules(inbound, sources);
  return manualRule || automaticRule ? `Sobre os responsáveis pelas conversas: ${manualRule || automaticRule}`
    : "Ainda não tenho a regra de responsáveis confirmada para essa operação. A equipe pode conferir como cada conversa recebe um responsável.";
}

/** Capability documentation is not proof that every message has actually been assigned. */
export function preservePublishedOperationalScope(replyText: string, sources: readonly Source[]) {
  let constrained = false, unverified = false;
  const { manualRule, automaticRule } = documentedRules(replyText, sources);
  const text = [...new Set(splitConversationSentences(replyText).flatMap(separatePriceClause).map(sentence => {
    const kind = claimKind(sentence);
    if (!kind) return sentence;
    if (kind === "automatic" && automaticRule) { constrained = true; return automaticRule; }
    if (kind === "access" && manualRule) { constrained = true; return manualRule; }
    unverified = true;
    return kind === "guarantee" ? "O acompanhamento dos retornos depende da equipe e das regras da operação."
      : [manualRule, kind === "automatic" ? UNKNOWN_AUTOMATIC : UNKNOWN_ACCESS].filter(Boolean).join(" ");
  }))].join(" ");
  return { text, constrained, unverified };
}
