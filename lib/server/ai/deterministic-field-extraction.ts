import { countConversationQuestions, splitConversationSentences } from "./conversation-policy";

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function deriveDeterministicConversationFields(inboundText: string) {
  const statements = splitConversationSentences(String(inboundText || "").slice(0, 1400)).map(normalize)
    .filter(sentence => countConversationQuestions(sentence) === 0 && !/\b(?:se eu|se nos|supondo|por exemplo)\b/.test(sentence));
  const text = statements.join(" ");
  const extracted: Record<string, string> = {};
  const niches = ["imobiliaria", "clinica odontologica", "clinica medica", "clinica", "agencia", "advocacia", "consultoria", "construtora", "ecommerce", "loja", "escola", "restaurante", "hotel", "industria"];
  const niche = niches.find(item => statements.some(sentence => {
    const statement = sentence.match(new RegExp(String.raw`\b(?:(?:sou|somos|tenho|temos|trabalho (?:em|com)|atuamos (?:em|com))\s+(?:(?:um|uma|o|a|na|no)\s+)?|(?:minha|nossa)\s+|(?:nosso|meu) (?:ramo|segmento|nicho) e\s+)${item}\b`));
    return statement && !/\b(?:nao|nunca)\s*$/.test(sentence.slice(0, statement.index));
  }));
  if (niche) extracted.businessType = niche;
  const goals = [
    { terms: ["vender mais", "mais vendas", "aumentar vendas", "converter mais"], value: "aumentar vendas" },
    { terms: ["captar mais", "gerar mais leads", "mais leads", "mais oportunidades", "mais demanda"], value: "gerar mais leads qualificados" },
    { terms: ["organizar atendimento", "organizar comercial", "organizar vendas", "crm", "pipeline"], value: "organizar a operacao comercial" },
    { terms: ["responder mais rapido", "atendimento mais rapido"], value: "ganhar velocidade no atendimento" },
  ];
  const goal = goals.find((item) => item.terms.some((term) => text.includes(term)));
  if (goal) extracted.primaryGoal = goal.value;
  const channels = ["whatsapp", "instagram", "facebook", "google", "meta", "site", "landing page", "crm"].filter((channel) => text.includes(channel));
  if (channels.length) extracted.currentChannels = [...new Set(channels)].join(", ");
  return extracted;
}
