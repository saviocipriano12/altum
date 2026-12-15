import { splitConversationSentences } from "./conversation-policy";

type KnowledgeSource = { type: string; content: string; useInAi?: boolean };
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const topics = [
  { word: /\bhistorico\b/, subject: "A visibilidade do histórico" },
  { word: /\bconversas?\b/, subject: "O acesso às conversas" },
  { word: /\bmensagens?\b/, subject: "O acesso às mensagens" },
];
const allActors = String.raw`(?:todos? (?:os |as )?(?:vendedores|atendentes|usuarios|membros)|qualquer (?:vendedor|atendente|usuario|pessoa)|toda a equipe|todo mundo)`;
const visibility = new RegExp(String.raw`\b(?:(?:visivel|visiveis|disponivel|disponiveis|acessivel|acessiveis)\s+(?:para|a|por)\s+${allActors}|${allActors}\s+(?:da equipe\s+)?(?:podem?|consegue[m]?|tem|temos)\s+(?:acesso|acessar|ver|visualizar|consultar)|(?:historico|acesso)\s+(?:e\s+)?public[oa])\b`);
const restricted = /\b(?:conforme|respeita|respeitam|respeitando|de acordo com|depende|dependem)\b.{0,55}\b(?:permissoes|perfil de acesso|niveis de acesso)\b/;

export function containsPublishedAccessClaim(text: string) {
  return splitConversationSentences(text).some(sentence => visibility.test(normalize(sentence)) && topics.some(topic => topic.word.test(normalize(sentence))));
}

/** Published guidance can constrain a visibility claim; it never grants database access. */
export function preservePublishedAccessScope(replyText: string, sources: readonly KnowledgeSource[]) {
  let constrained = false, unverified = false;
  const sentences = splitConversationSentences(replyText).map(sentence => {
    const text = normalize(sentence);
    const topic = topics.find(topic => topic.word.test(text));
    const claim = text.match(visibility);
    if (!topic || !claim || /\b(?:nem|nao(?: e| fica| esta| sera)?)\s*$/.test(text.slice(0, claim.index))) return sentence;
    const relevant = sources.filter(doc => doc.useInAi !== false && ["faq", "policy"].includes(doc.type))
      .flatMap(doc => splitConversationSentences(doc.content)).filter(source => topic.word.test(normalize(source)) && !source.endsWith("?"));
    const rule = relevant.find(source => {
      const plain = normalize(source), match = plain.match(restricted);
      return match && !/\b(?:nao|nunca)\s*$/.test(plain.slice(0, match.index));
    });
    if (rule) {
      constrained = true;
      const role = rule.match(/as permiss(?:ões|oes) de cada (?:vendedor|atendente|usu[aá]rio|membro|operador)/i)?.[0];
      return `${topic.subject} respeita ${role || "a regra de permissões publicada para esse recurso"}.`;
    }
    const confirmsAll = relevant.some(source => visibility.test(normalize(source)) &&
      !/\b(?:nao|nem|se|talvez|exceto|apenas|somente)\b/.test(normalize(source)));
    if (confirmsAll) return sentence;
    unverified = true;
    return "Ainda não tenho a regra de acesso confirmada para esse recurso. A equipe pode conferir as permissões do perfil antes de orientar você.";
  });
  return { text: sentences.join(" "), constrained, unverified };
}
