import { countConversationQuestions, splitConversationSentences } from "@/lib/server/ai/conversation-policy";
import { extractObservedBuyerCompany } from "./conversation-facts";

type Prompt = { sender: string; text: string; deliveryStatus?: string | null };
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plainValue = (text: string) => normalize(text).replace(/[.!;]+$/, "").trim();
const roleVerb = String.raw`(?:decid[eo]|decidem|aprov[ao]|aprovam|autoriz[ao]|autorizam|assin[ao]|assinam|bato o martelo|bate o martelo)`;
const explicitRole = /\b(?:sou|e) (?:(?:o|a|um|uma) )?(?:dono|dona|proprietari[oa]|decisor[ae]?|responsavel pela (?:decisao|aprovacao))\b|\b(?:sou )?eu (?:e )?que (?:decido|aprovo|autorizo|assino)|\bsou eu quem (?:decide|aprova|autoriza|assina)|\bbato o martelo\b/;
const unknownTiming = /\b(?:nao\s+(?:tenho|temos|sei|sabemos|defini|definimos)\b.{0,35}\b(?:prazo|data|previsao|urgencia)|(?:prazo|data|previsao)\s+(?:indefinid[ao]|a\s+definir))\b/;
const timingOnly = /^(?:(?:estou|estamos) (?:so |apenas )?comparando(?: (?:opcoes|solucoes))?|(?:ainda )?nao (?:preciso|precisamos|quero|queremos|vamos) (?:contratar|comprar|decidir|fechar|assinar)(?: (?:agora|ainda|hoje|no momento))?|(?:estou|estamos) (?:sem pressa|so pesquisando)|(?:posso|podemos) esperar(?: mais)?(?: \d+ dias)?)(?:\s*[,.!]*)$/;

function sentencesWithValue(source: string, value: string) {
  const needle = plainValue(value);
  return splitConversationSentences(source).map(normalize).filter(sentence =>
    countConversationQuestions(sentence) === 0 && !/\b(?:se eu|se nos|supondo|por exemplo)\b/.test(sentence) && sentence.includes(needle));
}
function answersDecisionQuestion(value: string, previous?: Prompt) {
  if (previous?.sender !== "agent" || !["sent", "delivered", "read"].includes(previous.deliveryStatus || "") || countConversationQuestions(previous.text) !== 1) return false;
  const question = normalize(splitConversationSentences(previous.text).find(sentence => sentence.endsWith("?")) || "");
  if (!/^(?:quem (?:decide|aprova|autoriza|assina)|quem e (?:o |a )?(?:decisor|responsavel pela (?:aprovacao|decisao)))\b/.test(question) || /\b(?:e|ou) (?:qual|quanto|quem|como|quando|onde)\b/.test(question)) return false;
  return !/\b(?:nao|talvez|ninguem|sei|definimos|prefiro|pesquisando|comparando)\b/.test(normalize(value)) &&
    /^(?:eu|sou eu|eu mesmo|eu mesma|(?:meu|minha|nosso|nossa) (?:soci[oa]|chefe|diretor[ae]?)(?: [\p{L} -]+)?|[\p{L}][\p{L}-]+(?: [\p{L}][\p{L}-]+){0,3})[.!]?$/u.test(value.trim());
}

/** Literal evidence also needs the meaning of its field. This does not grant write authority. */
export function commercialFactMeaningIssue(field: string, value: string, source: string, previous?: Prompt): string | null {
  if (!["company", "businessType", "decisionMaker", "need", "deadline", "urgency"].includes(field)) return null;
  const candidate = plainValue(value), sentences = sentencesWithValue(source, value);
  if (!sentences.length) return "non_declarative_commercial_fact";
  if (field === "company") return plainValue(extractObservedBuyerCompany(source) || "") === candidate ? null : "buyer_company_not_declared";
  if (field === "businessType") {
    const isCompanyName = sentences.every(sentence => {
      const introduction = sentence.match(/\b(?:sou|eu sou|me chamo|meu nome e)\s+.+?\s+(?:da|do|na|no)\s+(?:empresa\s+)?(.+?)(?:[.!;,]|$)/);
      const named = sentence.match(/\b(?:(?:nome (?:da|de nossa) empresa) e|(?:nossa empresa|a empresa) se chama|(?:empresa |loja )?chamada)\s+(.+?)(?:[.!;,]|$)/);
      return [introduction?.[1], named?.[1]].some(name => name && plainValue(name) === candidate);
    });
    return isCompanyName ? "company_name_is_not_business_type" : null;
  }
  if (field === "decisionMaker") {
    if (answersDecisionQuestion(value, previous)) return null;
    const actor = escape(candidate);
    const object = String.raw`(?:\s+(?:a|o) (?:compra|contratacao|orcamento|pagamento|contrato|proposta|pedido))?`;
    const actorRole = new RegExp(String.raw`\b${actor}\s+(?:(?:e )?quem |que |e )?${roleVerb}\b|\b(?:quem (?:decide|aprova|autoriza|assina)${object}|(?:o |a )?responsavel pela (?:aprovacao|decisao))\s+(?:e|sou)\s+(?:(?:o|a) )?${actor}(?:\b|$)|\b${actor}\s+e (?:(?:o|a) )?(?:dono|dona|proprietari[oa]|decisor[ae]?)\b`);
    const supported = sentences.flatMap(sentence => sentence.split(/[,;]|\s+mas\s+/)).filter(clause => clause.includes(candidate)).some(sentence => {
      if (/\b(?:nao (?:sou|e|decido|aprovo|autorizo|assino)|nunca (?:decido|aprovo))\b/.test(sentence)) return false;
      return actorRole.test(sentence) || explicitRole.test(candidate);
    });
    return supported ? null : "decision_authority_not_declared";
  }
  if (field === "need") return candidate.split(/\s+e\s+|[,;]/).filter(part => part.trim()).every(part => timingOnly.test(part.trim())) ? "timing_is_not_customer_need" : null;
  if (sentences.every(sentence => unknownTiming.test(sentence))) return "unspecified_deadline";
  if (field === "deadline" && (/\bnao (?:precisa|precisam|preciso|precisamos)\b.{0,45}\b(?:confirmar|marcar|agendar|definir)\b.{0,35}\b(?:data|horario|reuniao)\b/.test(candidate) ||
      /^(?:nao|nenhum|nenhuma|ainda nao|sem prazo|sem data|a definir)$/.test(candidate))) return "unspecified_deadline";
  return null;
}
