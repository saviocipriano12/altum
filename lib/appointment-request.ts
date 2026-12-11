import { readAppointmentHourOnly } from "./appointment-preference";

const meeting = /\b(?:reuniao|demonstracao|visita|consulta|call)\b/u;
const booking = /\b(?:(?:quero|queria|gostaria de|preciso|posso|pode|podemos|vamos|da pra|da para|tem como)\s+(?:agendar|marcar|reservar)|agende|marque|reserve)\b/u;
const change = /\b(?:remarcar|reagendar|cancelar|desmarcar|mudar o horario|alterar o horario)\b/u;
const timePreference = /\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|(?:[01]?\d|2[0-3])(?:\s*h(?:[0-5]\d)?|:[0-5]\d))\b/u;
const timeAcceptance = /^(?:pode ser |prefiro |consigo )?(?:para |na |no |as )?/u;
const requestChangeSubject = "(?:(?:a|o) )?(?:(?:minha|meu|nossa|nosso|essa|esse) )?(?:reuniao|demonstracao|visita|consulta|call|agendamento|pedido de reuniao)";
const changePrefix = "(?:(?:eu )?(?:quero|queria|gostaria de|preciso|pode|podemos|poderia|da pra|da para|tem como) )?";
const withdrawal = new RegExp(`^${changePrefix}(?:cancelar|desmarcar) ${requestChangeSubject}$`, "u");
const preferenceChange = new RegExp(`^${changePrefix}(?:(?:reagendar|remarcar) ${requestChangeSubject}|(?:mudar|alterar) o horario (?:da|do) ${requestChangeSubject})(?: (?:para|pra) (.+))?$`, "u");
const preferenceQuestion = "Qual dia ou horário funciona melhor para a reunião?";
const day = "(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?|(?:dia )?\\d{1,2}/\\d{1,2}";
const clock = "(?:[01]?\\d|2[0-3])(?:\\s*h(?:[0-5]\\d)?|:[0-5]\\d)";
const shortPreference = new RegExp(`^(?:(?:pode ser|prefiro|consigo) )?(?:(?:para|pra|na|no) )?(?:(?:${day})(?:,? (?:as ${clock}|de manha|a tarde|a noite))?|(?:as )?${clock})$`, "u");

export const appointmentRequestReply = "Registrei seu pedido de reunião. A equipe ainda precisa conferir a disponibilidade antes de confirmar.";
export const appointmentRequestTimeQuestion = "Registrei seu pedido de reunião. Qual dia e horário funcionam melhor para você?";
export const appointmentRequestHourQuestion = "Registrei o dia no seu pedido de reunião. Qual horário funciona melhor?";
export const appointmentConflictReply = "Esse horário estava ocupado na nossa agenda quando consultei. Seu pedido ficou registrado. Qual outro dia ou horário funciona para você?";
export const appointmentConditionReply = "Registrei seu pedido de reunião. Quando souber se pode nesse horário, me confirme o dia e a hora por aqui.";
export const appointmentPreferenceReply = "Atualizei a preferência no seu pedido. A equipe vai conferir a disponibilidade antes de confirmar a reunião.";
export const appointmentPreferenceQuestion = "A reunião ainda está em revisão. " + preferenceQuestion;

export function isAppointmentBookingPrompt(text: unknown) {
  return text === appointmentRequestTimeQuestion || text === appointmentPreferenceQuestion ||
    text === appointmentConflictReply || text === appointmentConditionReply || text === appointmentRequestHourQuestion;
}
export type PendingAppointmentChange = "cancel" | "preference" | "ask_preference";

export type AppointmentSchedulingEvidence =
  | { state: "none" | "outdated" }
  | { state: "day"; dayHref: string }
  | { state: "time"; timeHref: string; dayHref?: string };

export type AppointmentCustomerReview = {
  revision: string;
  conversationHref: string;
  messages: { id: string; text: string }[];
  messageCount: number;
  scheduling?: AppointmentSchedulingEvidence;
};

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function requestsNewAppointment(value: string, deliveredMeetingQuestion?: string | null) {
  const text = normalize(value);
  if (!text || text.length > 800 || change.test(text) ||
    /\bnao\s+(?:(?:quero|preciso|pode|podemos|deve)\s+(?:agendar|marcar|reservar)|agende|marque|reserve)\b/u.test(text)) return false;

  if (meeting.test(text) && booking.test(text)) return true;
  const previous = deliveredMeetingQuestion ? normalize(deliveredMeetingQuestion) : "";
  if (/\bou\b/u.test(text) || !meeting.test(previous) ||
      !/\b(?:qual (?:o |seria o )?(?:melhor )?(?:dia|horario)|que (?:dia|horario)|quando (?:voce|podemos))\b/u.test(previous)) return false;
  if (timePreference.test(text) &&
    /^(?:posso|pode|podemos|da pra|da para|tem como)\s+(?:agendar|marcar|reservar)\s+(?:(?:para|pra|na|no|as)\s+)?(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d)/u.test(text)) return true;
  const preference = text.replace(timeAcceptance, "").replace(/[.!?]+$/u, "").trimEnd();
  const numericDate = /^(?:dia )?(\d{1,2})\/(\d{1,2})(?:,?\s+(?:as\s+)?(?:[01]?\d|2[0-3])(?:\s*h(?:[0-5]\d)?|:[0-5]\d))?$/u.exec(preference);
  if (numericDate) {
    const day = Number(numericDate[1]);
    const month = Number(numericDate[2]);
    return day >= 1 && month >= 1 && month <= 12 && day <= new Date(Date.UTC(2000, month, 0)).getUTCDate();
  }
  return timePreference.test(preference) &&
    /^(?:(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b|\d)(?:[\p{L}\d\s:,.-]{0,65})$/u.test(preference) &&
    !/\b(?:nao|quanto|preco|valor|voce|fica|tenho|cliente|custa|entrega|retirada)\b/u.test(preference);
}

export function readPendingAppointmentChange(value: string, previousReply?: string | null): PendingAppointmentChange | null {
  const text = normalize(value).replace(/^(?:oi|ola|bom dia|boa tarde|boa noite)[,! ]+/u, "")
    .replace(/[.!?]+$/u, "").replace(/[, ]+por favor$/u, "");
  if (!text || text.length > 400) return null;
  if (withdrawal.test(text)) return "cancel";
  const timing = preferenceChange.exec(text);
  if (timing) return timing[1] && shortPreference.test(timing[1]) && requestsNewAppointment(timing[1], preferenceQuestion) ? "preference" : "ask_preference";
  const acknowledged = [appointmentRequestReply, appointmentPreferenceReply, appointmentRequestTimeQuestion, appointmentPreferenceQuestion,
    appointmentConflictReply, appointmentConditionReply, appointmentRequestHourQuestion]
    .some(reply => previousReply && normalize(reply) === normalize(previousReply));
  if (!acknowledged) return null;
  if (previousReply === appointmentRequestHourQuestion && readAppointmentHourOnly(text)) return "preference";
  if (/^(?:pode )?(?:cancelar|desmarcar)(?: entao| o pedido)?$/u.test(text) ||
    /^(?:pode cancelar o pedido\.\s*)?(?:vou|prefiro) deixar a (?:reuniao|demonstracao) para (?:outro dia|outro mes|mais tarde|depois)$/u.test(text)) return "cancel";
  const revised = text.replace(/^.{0,52}\bnao (?:vou conseguir|consigo|posso)(?: (?:mais|ir))?\s*[.!;,]\s*/u, "");
  // A restated booking after a blocked time updates the one open request for that conversation.
  if (previousReply && [appointmentConflictReply, appointmentConditionReply].some(reply => normalize(reply) === normalize(previousReply)) &&
      timePreference.test(revised) && requestsNewAppointment(revised)) return "preference";
  return shortPreference.test(revised) && requestsNewAppointment(revised, preferenceQuestion) ? "preference" : null;
}
