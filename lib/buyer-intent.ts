import { customerCallbackTiming, requestsHumanHandoff, requestsTimeToDecide, splitConversationSentences } from "./server/ai/conversation-policy";

export const buyerIntentKinds = ["evaluating", "decision_pause", "callback_requested", "proposal_requested", "meeting_requested", "purchase_requested", "human_requested", "declined"] as const;
export type BuyerIntentKind = typeof buyerIntentKinds[number];
export type BuyerIntent = {
  schemaVersion: 1; kind: BuyerIntentKind; source: "customer_message"; excerpt: string;
  tenantId: string; leadId: string; chatId: string; messageId: string;
  messageVersion: string; messageGeneration: string; leadGeneration: string; chatGeneration: string;
  selectionId: string | null; occurredAtMs: number; sourceOrder: string;
  contactId: string | null; contactGeneration: string | null;
};
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const id = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 300 && value.trim() === value && !/[\/\x00-\x1f]/.test(value);
const version = (value: unknown) => {
  if (typeof value !== "string" || !/^\d+:\d+$/.test(value)) return false;
  const [seconds, nanos] = value.split(":").map(Number);
  return Number.isSafeInteger(seconds) && seconds <= 253402300799 && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9;
};

export function readBuyerIntent(lead: Record<string, unknown>): BuyerIntent | null {
  const value = record(lead.aiBuyerIntent);
  if (value.schemaVersion !== 1 || value.source !== "customer_message" || !buyerIntentKinds.includes(value.kind as BuyerIntentKind) ||
      ![value.tenantId, value.leadId, value.chatId, value.messageId].every(id) ||
      ![value.messageVersion, value.messageGeneration, value.leadGeneration, value.chatGeneration].every(version) ||
      typeof value.excerpt !== "string" || !value.excerpt.trim() || value.excerpt.length > 4000 ||
      typeof value.occurredAtMs !== "number" || !Number.isFinite(value.occurredAtMs) ||
      typeof value.sourceOrder !== "string" || !/^\d{12}:\d{9}$/.test(value.sourceOrder) ||
      value.selectionId !== null && !id(value.selectionId) || lead.tenantId && lead.tenantId !== value.tenantId) return null;
  if (value.contactId === null ? value.contactGeneration !== null : !id(value.contactId) || !version(value.contactGeneration)) return null;
  if (detectBuyerIntent(value.excerpt)?.kind !== value.kind) return null;
  return value as BuyerIntent;
}
export const isBuyingIntent = (intent: Pick<BuyerIntent, "kind"> | null) => !!intent && ["proposal_requested", "meeting_requested", "purchase_requested"].includes(intent.kind);
export const protectsCustomerTiming = (intent: Pick<BuyerIntent, "kind"> | null) => !!intent && ["decision_pause", "callback_requested", "declined"].includes(intent.kind);

/** Extract a request, not enthusiasm, completeness, a salesperson suggestion or a feature question. */
export function detectBuyerIntent(value: string): { kind: BuyerIntentKind; excerpt: string } | null {
  let result: { kind: BuyerIntentKind; excerpt: string } | null = null;
  for (const excerpt of splitConversationSentences(value).flatMap(sentence => sentence.split(/[,;]|\s+mas\s+/i))) {
    const text = normalize(excerpt).replace(/^agora\s+/, "");
    if (!text || /\b(?:se eu|se nos|supondo|por exemplo)\b/.test(text)) continue;
    let kind: BuyerIntentKind | null = null;
    if (/^(?:nao (?:tenho|temos)(?: mais)? interesse|nao (?:quero|queremos) (?:seguir|prosseguir)|nao (?:me|nos) (?:chame|chamem|mande|mandem|envie|enviem) mais|pare de (?:me|nos) (?:mandar|enviar))/.test(text)) kind = "declined";
    else if (customerCallbackTiming(excerpt)) kind = "callback_requested";
    else if (requestsTimeToDecide(excerpt)) kind = "decision_pause";
    else if (/^(?:(?:estou|estamos) (?:so|apenas) (?:comparando|pesquisando)\b|(?:ainda )?nao (?:preciso|precisamos|quero|queremos) (?:contratar|comprar|fechar|assinar) (?:agora|ainda|hoje|no momento)\b)/.test(text)) kind = "evaluating";
    else if (/^(?:(?:certo|ok|entao|sim)\s+)?(?:(?:eu )?(?:quero|preciso|gostaria)(?: de)? (?:falar|conversar)|pode (?:me )?(?:passar|transferir|encaminhar)|me (?:passe|transfira|encaminhe))\b/.test(text) && requestsHumanHandoff(excerpt)) kind = "human_requested";
    else if (!/\b(?:nao|talvez|como|quando|voces|funciona|possivel)\b/.test(text)) {
      if (/^(?:(?:certo|ok|entao|sim)\s+)?(?:(?:eu|nos) )?(?:quero|queremos|gostaria de|preciso de|precisamos de|pode (?:me |nos )?(?:enviar|mandar|preparar)|me (?:envie|mande))\s+(?:(?:receber|ver|solicitar|pedir)\s+)?(?:(?:uma|a|sua|o|um)\s+)?(?:proposta|orcamento)\b/.test(text)) kind = "proposal_requested";
      else if (/^(?:(?:certo|ok|entao|sim)\s+)?(?:(?:eu|nos) )?(?:quero|queremos|gostaria de|vamos|pode(?:mos)?)\s+(?:agendar|marcar|combinar)\s+(?:(?:uma|a|um|o)\s+)?(?:reuniao|conversa|demonstracao|visita|consulta|horario|avaliacao)\b/.test(text)) kind = "meeting_requested";
      else if (/^(?:(?:certo|ok|entao|sim)\s+)?(?:(?:eu|nos) )?(?:quero|queremos|vou|vamos|gostaria de)\s+(?:comprar|contratar|assinar|fechar a compra|concluir a compra)\b/.test(text)) kind = "purchase_requested";
    }
    if (kind) result = { kind, excerpt: excerpt.trim().slice(0, 4000) };
  }
  return result;
}

export function qualificationDisposition(score: number, nextAction: string | null, intent: BuyerIntent | null) {
  if (intent?.kind === "human_requested") return { band: "handoff" as const, label: "Atendimento humano solicitado", nextAction: "alertar_humano" };
  if (intent?.kind === "declined") return { band: "cold" as const, label: "Cliente não quer prosseguir", nextAction: "respeitar_decisao_cliente" };
  if (intent?.kind === "callback_requested") return { band: "warming" as const, label: "Retorno solicitado pelo cliente", nextAction: "revisar_retorno_solicitado" };
  if (intent?.kind === "decision_pause") return { band: "warming" as const, label: "Cliente está avaliando", nextAction: "aguardar_retorno_cliente" };
  if (intent?.kind === "evaluating") return { band: "warming" as const, label: "Cliente está comparando opções", nextAction: "ajudar_na_avaliacao" };
  if (nextAction === "assumir_handoff_humano") return { band: "handoff" as const, label: "A equipe precisa continuar o atendimento", nextAction: "alertar_humano" };
  if (isBuyingIntent(intent)) return { band: "sales_ready" as const,
    label: intent!.kind === "proposal_requested" ? "Cliente solicitou uma proposta" : intent!.kind === "meeting_requested" ? "Cliente solicitou agendamento" : "Cliente quer avançar na compra",
    nextAction: intent!.kind === "proposal_requested" ? "preparar_proposta_comercial" : intent!.kind === "meeting_requested" ? "agendar_proximo_passo" : "orientar_contratacao" };
  if (nextAction === "aguardar_retorno_cliente") return { band: "warming" as const, label: "Aguardando retorno", nextAction };
  return score >= 45 ? { band: "warming" as const, label: "Contexto comercial registrado", nextAction: "confirmar_proximo_passo" }
    : { band: "cold" as const, label: "Qualificação em andamento", nextAction: "coletar_contexto_minimo" };
}
