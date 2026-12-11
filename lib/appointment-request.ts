const meeting = /\b(?:reuniao|demonstracao|visita|consulta|call)\b/u;
const booking = /\b(?:(?:quero|queria|gostaria de|preciso|posso|pode|podemos|vamos|da pra|da para|tem como)\s+(?:agendar|marcar|reservar)|agende|marque|reserve)\b/u;
const change = /\b(?:remarcar|reagendar|cancelar|desmarcar|mudar o horario|alterar o horario)\b/u;
const timePreference = /\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|(?:[01]?\d|2[0-3])(?:\s*h(?:[0-5]\d)?|:[0-5]\d))\b/u;
const timeAcceptance = /^(?:pode ser |prefiro |consigo (?:na |no )?|(?:na|no|as) )?/u;

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function requestsNewAppointment(value: string, deliveredMeetingQuestion?: string | null) {
  const text = normalize(value);
  if (!text || text.length > 800 || change.test(text) ||
    /\bnao\s+(?:(?:quero|preciso|pode|podemos|deve)\s+(?:agendar|marcar|reservar)|agende|marque|reserve)\b/u.test(text)) return false;

  if (meeting.test(text) && booking.test(text)) return true;
  const previous = deliveredMeetingQuestion ? normalize(deliveredMeetingQuestion) : "";
  if (!meeting.test(previous) || !/\b(?:qual (?:o |seria o )?(?:melhor )?(?:dia|horario)|que (?:dia|horario)|quando (?:voce|podemos))\b/u.test(previous)) return false;
  if (timePreference.test(text) &&
    /^(?:posso|pode|podemos|da pra|da para|tem como)\s+(?:agendar|marcar|reservar)\s+(?:(?:para|pra|na|no|as)\s+)?(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d)/u.test(text)) return true;
  const preference = text.replace(timeAcceptance, "");
  return timePreference.test(preference) &&
    /^(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d)(?:[\p{L}\d\s:.-]{0,65})$/u.test(preference) &&
    !/\b(?:nao|quanto|preco|valor|voce|fica|tenho|cliente|custa|entrega|retirada)\b/u.test(preference);
}
