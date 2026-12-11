import { normalizePersonalName } from "./client-personal-profile";
import { commercialHref, commercialRecordId } from "./client-commercial-navigation";
import { clientReadinessHref } from "./client-readiness-navigation";
import { CAMPAIGN_RUNS_PATH, campaignRunFromQuery, campaignRunHref, type CampaignRunReference } from "./campaign-run-results";
import { COMPANY_CHANNELS_PATH } from "./channel-provider-return";

export const SUPPORT_MESSAGE_LIMIT = 600;
export const SUPPORT_TEAM_PATH = "/equipe/suporte";
export const SUPPORT_TEAM_REPLY_LIMIT = 2_400;
export const CLIENT_SUPPORT_PATH = "/cliente/painel/suporte";
export const SUPPORT_HANDOFF_LIMIT = 1_200;
export const SUPPORT_SUBSCRIPTION_CARD_SUMMARY = "Preciso de orientação para trocar o cartão vinculado à minha assinatura da Cyprian no Asaas.";
export const CLIENT_SUPPORT_PHONE = "+55 31 97254-5430";
export const CLIENT_SUPPORT_EMAIL = "suporte.altum@gmail.com";
export const SUPPORT_TOPICS = ["profile", "access", "implementation", "channels", "conversations", "agenda", "campaigns", "billing", "commercial_billing", "notifications", "support_case", "unknown"] as const;
export type SupportTopic = typeof SUPPORT_TOPICS[number];
export type SupportDestination = "profile" | "access" | "implementation" | "channels" | "personal_channel" | "conversations" | "agenda" | "calendar_integration" | "campaigns" | "billing" | "commercial_billing" | "notifications";
export type SupportChannel = "whatsapp" | "instagram" | "messenger";
export type SupportChargeReference = { kind: "review" | "finance"; id: string };
export type SupportConnectionState = "credential_ok" | "paused" | "reconnect" | "use_channel_settings" |
  "unavailable" | "receiving" | "webhook_missing" | "status_outdated" | "repaired" | "repair_unconfirmed" | "changed";
export type SupportConnectionResult = { state: SupportConnectionState; canRepair: boolean };
export type SupportChannelCheckResult = SupportConnectionResult & {
  tenantId: string;
  channelId: string;
  channelName: string;
  repairRevision?: string;
};
export type SupportReply = {
  text: string;
  topic: SupportTopic;
  destination?: SupportDestination;
  conversationId?: string;
  appointmentId?: string;
  campaignRun?: CampaignRunReference;
  charge?: SupportChargeReference;
  supportCase?: { reference: string; replyId?: string };
  readinessItem?: string;
  offerHandoff?: boolean;
  action?: { kind: "rename_profile"; name: string } |
    { kind: "check_channels"; personal: boolean; channel?: SupportChannel } |
    { kind: "check_notifications" } |
    { kind: "reopen_conversation"; revision: string } |
    { kind: "review_calendar_sync" };
};
export type SupportHandoffReceipt = { reference: string; message: string };
export type SupportDeliveryState = "pending" | "sent" | "review";
export type SupportDeliveryReceipt = SupportHandoffReceipt & { delivery: SupportDeliveryState };
export type SupportRequestEntry = SupportDeliveryReceipt & { summary: string; requestedAt: string | null; lastTeamReplyAt?: string };
export type SupportRequestPage = { requests: SupportRequestEntry[]; nextCursor: string | null };
export type SupportRequestUpdate = Pick<SupportRequestEntry, "summary" | "requestedAt" | "delivery"> & { id: string; source?: "customer" };
export type SupportTeamReply = Pick<SupportRequestEntry, "summary" | "requestedAt"> & { id: string; source: "team" };
export type SupportCaseActivity = {
  updates: Array<SupportRequestUpdate | SupportTeamReply>;
  nextUpdateCursor: string | null;
};
export type SupportTeamCase = SupportCaseActivity & { reference: string; report: string };
export type SupportTeamQueue = {
  requests: Array<{ reference: string; summary: string; requestedAt: string; hasReply: boolean }>;
  nextCursor: string | null;
};
export type ClientSupportCase = SupportCaseActivity & { report: string; highlightedReply: SupportTeamReply | null };

export function isSupportReference(value: string | null): value is string {
  return typeof value === "string" && /^CY-[A-F0-9]{12}$/.test(value);
}

export function isSupportTeamReplyId(value: unknown): value is string {
  return typeof value === "string" && /^team_[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value);
}

export function supportRequestHref(tenantId: string, reference: string, replyId?: string) {
  const params = new URLSearchParams({ tenantId, protocolo: reference });
  if (replyId) params.set("resposta", replyId);
  return CLIENT_SUPPORT_PATH + "?" + params;
}

export function supportRequestHistoryHref(tenantId: string) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, historico: "1" });
}

export function requestsSupportCaseStatus(message: string, previousTopic: SupportTopic, previousReference: string | null):
  { kind: "reference"; reference: string } | { kind: "latest" | "multiple" } | null {
  const references = [...new Set((message.match(/\bCY-[a-f\d]{12}\b/gi) || []).map(reference => reference.toUpperCase()))];
  if (references.length > 1) return { kind: "multiple" };
  if (references.length === 1) return { kind: "reference", reference: references[0] };

  const text = normalText(message).trim();
  const mentionsSupport = /\b(?:chamado|(?:pedido|solicitacao) (?:de|do) suporte|resposta (?:do suporte|da equipe)|suporte (?:ja )?(?:me )?(?:respondeu|retornou))\b/.test(text);
  const asksStatus = /\b(?:acompanhar|consultar|conferir|ver|status|situacao|respostas?|respondeu|respondid[oa]|retorno|retornou|novidades?|andamento)\b/.test(text);
  const followsCase = /^(?:e\s+)?(?:agora\b|(?:ja )?(?:me )?responderam\b|(?:tem )?(?:alguma )?novidade\b|(?:confira|confere|conferir|veja) (?:de novo|novamente)\b)/.test(text);
  if (!(mentionsSupport && asksStatus) && !(previousTopic === "support_case" && followsCase)) return null;
  if (previousTopic === "support_case" && isSupportReference(previousReference) && !/\b(?:ultim[oa]|mais recente)\b/.test(text)) {
    return { kind: "reference", reference: previousReference };
  }
  return { kind: "latest" };
}

export function supportSubscriptionCardHref(tenantId: string) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, pedido: "cartao" });
}

export function isSupportTopic(value: unknown): value is SupportTopic {
  return SUPPORT_TOPICS.some((topic) => topic === value);
}

export function supportConversationFromReturnHref(href: string | null, tenantId: string) {
  if (!href || href.length > 1800 || !href.startsWith("/cliente/painel/inbox?")) return null;
  const { searchParams } = new URL(href, "https://cyprian.invalid");
  const tenants = searchParams.getAll("tenantId");
  if (tenants.length > 1 || (tenants.length === 1 && tenants[0] !== tenantId)) return null;
  const ids = searchParams.getAll("chatId");
  return ids.length === 1 ? commercialRecordId(ids[0]) : null;
}

export function supportConversationHref(tenantId: string, conversationId?: string) {
  return commercialHref("inbox", { tenantId, chatId: conversationId });
}

export function supportAppointmentFromReturnHref(href: string | null, tenantId: string) {
  if (!href || href.length > 1800 || !href.startsWith("/cliente/painel/agenda?")) return null;
  const { searchParams } = new URL(href, "https://cyprian.invalid");
  const ids = searchParams.getAll("appointmentId");
  const tenants = searchParams.getAll("tenantId");
  return ids.length === 1 && (tenants.length === 0 || (tenants.length === 1 && tenants[0] === tenantId)) && !searchParams.has("taskId")
    ? commercialRecordId(ids[0]) : null;
}

export function supportAppointmentHref(tenantId: string, appointmentId?: string) {
  return commercialHref("agenda", { tenantId, appointmentId, view: "appointments", calendar: "list" });
}

export function supportAppointmentHelpHref(tenantId: string, appointmentId: string) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, voltar: supportAppointmentHref(tenantId, appointmentId) });
}

export function supportCampaignFromReturnHref(href: string | null, tenantId: string) {
  if (!href?.startsWith(CAMPAIGN_RUNS_PATH + "?") || href.length > 1800) return null;
  return campaignRunFromQuery(new URL(href, "https://cyprian.invalid").searchParams, tenantId);
}

export function supportCampaignHelpHref(tenantId: string, run: CampaignRunReference) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, voltar: campaignRunHref(tenantId, run) });
}

export function supportChannelFromReturnHref(href: string | null, tenantId: string) {
  if (!href?.startsWith(COMPANY_CHANNELS_PATH + "?") || href.length > 1800) return null;
  const { searchParams } = new URL(href, "https://cyprian.invalid");
  const tenants = searchParams.getAll("tenantId");
  const channels = searchParams.getAll("channelId");
  return tenants.length === 1 && tenants[0] === tenantId && channels.length === 1
    ? commercialRecordId(channels[0]) : null;
}

export function supportChannelHref(tenantId: string, channelId: string) {
  return COMPANY_CHANNELS_PATH + "?" + new URLSearchParams({ tenantId, channelId });
}

export function supportChannelHelpHref(tenantId: string, channelId: string) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, voltar: supportChannelHref(tenantId, channelId) });
}

export function readSupportChargeReference(input: unknown): SupportChargeReference | null {
  const value = input as Partial<SupportChargeReference> | null;
  const id = commercialRecordId(value?.id);
  return id && (value?.kind === "finance" || value?.kind === "review") ? { kind: value.kind, id } : null;
}

export function supportChargeFromReturnHref(href: string | null, tenantId: string) {
  if (!href?.startsWith("/cliente/painel/comercial?") || href.length > 1800) return null;
  const params = new URL(href, "https://cyprian.invalid").searchParams;
  const tenants = params.getAll("tenantId");
  const tabs = params.getAll("tab");
  const reviews = params.getAll("chargeId");
  const finance = params.getAll("recordId");
  if (tenants.length !== 1 || tenants[0] !== tenantId || tabs.length !== 1 || tabs[0] !== "finance" || reviews.length + finance.length !== 1) return null;
  return readSupportChargeReference(reviews.length ? { kind: "review", id: reviews[0] } : { kind: "finance", id: finance[0] });
}

export function supportChargeHref(tenantId: string, charge: SupportChargeReference) {
  return commercialHref("proposals", {
    tenantId, salesTab: "finance", ...(charge.kind === "finance" ? { recordId: charge.id } : { chargeId: charge.id }),
  });
}

export function supportChargeHelpHref(tenantId: string, charge: SupportChargeReference) {
  return CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId, voltar: supportChargeHref(tenantId, charge) });
}

export function supportConversationOrigin(href: string | null, tenantId: string, canManageCampaigns: boolean) {
  const conversationId = supportConversationFromReturnHref(href, tenantId);
  const appointmentId = supportAppointmentFromReturnHref(href, tenantId);
  const campaignRun = canManageCampaigns ? supportCampaignFromReturnHref(href, tenantId) : null;
  const charge = supportChargeFromReturnHref(href, tenantId);
  const companyChannelId = supportChannelFromReturnHref(href, tenantId);

  const storageScope: string[] = [];
  if (conversationId) storageScope.push("conversation", conversationId);
  if (appointmentId) storageScope.push("appointment", appointmentId);
  if (campaignRun) storageScope.push("campaign", campaignRun.campaignId, campaignRun.runId);
  if (charge) storageScope.push(charge.kind, charge.id);
  if (companyChannelId) storageScope.push("channel", companyChannelId);

  return { conversationId, appointmentId, campaignRun, charge, companyChannelId, storageScope };
}

export function supportImplementationHref(tenantId: string, readinessItem?: string, returnTo?: string | null) {
  const url = new URL(clientReadinessHref(tenantId, readinessItem), "https://cyprian.invalid");
  url.searchParams.set("from", "suporte");
  if (returnTo) url.searchParams.set("voltar", returnTo);
  return url.pathname + url.search + url.hash;
}

function normalText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function requestedSupportName(message: string) {
  // A question, a quoted example, or a model response cannot rename a profile.
  const value = message.match(/^(?:(?:por favor,?\s+)?(?:mude|altere|troque|corrija|atualize)|pode\s+(?:mudar|alterar|trocar|corrigir|atualizar))\s+(?:o\s+)?(?:meu\s+nome(?:\s+de\s+exibiç[aã]o)?|nome\s+do\s+meu\s+perfil)\s+(?:para|por)\s+(.+)$/iu)?.[1];
  if (!value) return null;
  const name = normalizePersonalName(value.replace(/(?:,?\s+por favor)?[.!?]?$/iu, ""));
  return name && /^[\p{L}\p{M}'’ -]+$/u.test(name) &&
    !/\b(?:e|também)\s+(?:meu|minha|altere|mude|troque|atualize|corrija)\b/iu.test(name) ? name : null;
}

export function supportChannelRequested(message: string) {
  return normalText(message).match(/\b(whatsapp|instagram|messenger)\b/)?.[1] as SupportChannel | undefined;
}

export function requestsHumanSupport(message: string) {
  const text = normalText(message).trim().replace(/[.!?]+$/, "");
  const request = text.replace(/^(?:por favor,?\s+)?(?:(?:quero|queria|gostaria de|preciso|posso|como faco para|como posso)\s+)?(?:falar|conversar)\s+com\s+/, "");
  return /^(?:(?:um|uma|o|a)\s+)?(?:atendente(?: humano)?|pessoa(?: do suporte)?|suporte humano|atendimento humano)(?:,?\s+por favor)?$/.test(request);
}

export function detectSupportTopic(message: string): SupportTopic {
  const text = normalText(message);
  if (/\b(disparos?|mensagens? em massa|campanhas? (?:de|do|no|pelo) whatsapp)\b/.test(text)) return "campaigns";
  if (/\b(notificac\w*|alertas?|avisos?|push)\b/.test(text)) return "notifications";
  if (/\b(assinatura|plano|fatura|cobranca|pagamento) d[ao] (cyprian|plataforma)\b/.test(text)) return "billing";
  const mentionsCharge = /\b(pagament\w*|pagou|pagar|cobranc\w*|faturas?|pix|boletos?|recebiment\w*|cobrar)\b/.test(text);
  const mentionsSale = /\b(pedidos?|vendas?|cobrancas? comercia(?:l|is))\b/.test(text)
    || /\b(?:meus?|minhas?|seus?|suas?|dos?|das?|de(?: um(?:a)?)?|para (?:o|a|um|uma)) (?:clientes?|comprador\w*|leads?)\b/.test(text)
    || /\b(?:o|a|um|uma) (?:cliente|comprador\w*|lead) (?:ja |ainda |nao )*(?:pagou|fez o pix|pediu o boleto)\b/.test(text);
  if (mentionsCharge && mentionsSale) return "commercial_billing";
  if (/\b(faturamento|assinatura|cartao|faturas?|cobranc\w*|pagamento|meu plano|plano atual)\b/.test(text)) return "billing";
  if (/\b(?:reabrir|reabra|reabro) (?:(?:a|o|esta|essa|este|esse|uma|um|minha|meu) )?(?:conversa|atendimento)\b/.test(text) ||
      /\bnao (?:consigo|consegui|da para|posso) (?:responder|enviar (?:a |uma )?mensagens?)\b/.test(text) ||
      /\b(?:como|onde) (?:posso )?(?:respondo|responder)\b/.test(text) ||
      /\b(?:a |esta |minha )?mensagem nao (?:foi enviada|sai|envia)\b/.test(text)) return "conversations";
  if (/\b(?:implantacao|prepar(?:ar|acao) (?:a |minha )?empresa|primeiro atendimento|comecar a atender|(?:liberar|verificar) (?:a |minha )?operacao)\b/.test(text)) return "implementation";
  if (/\b(google calendar|agenda|calendario|reuniao|reunioes|agendamentos?)\b/.test(text)) return "agenda";
  if (/\b(whatsapp|instagram|messenger|canais|canal|parear|conectar|reconectar|qr code)\b/.test(text)) return "channels";
  if (/\b(senha|login|email|e-mail|acesso|confirmar email)\b/.test(text)) return "access";
  if (/\b(nome|foto de perfil|avatar|perfil pessoal)\b/.test(text)) return "profile";
  return "unknown";
}

export function continuesSupportImplementation(message: string) {
  return /^(?:e\s+)?(?:agora\b|qual (?:e )?o proximo passo\b|o que (?:ainda )?falta\b|(?:eu )?ja (?:conectei|pareei|autorizei|validei|configurei|resolvi)\b|(?:ja )?posso atender\b)/.test(normalText(message).trim());
}

export function continuesSupportAgenda(message: string) {
  return /^(?:e\s+)?(?:agora\b|(?:ainda )?nao (?:apareceu|sincronizou)\b|(?:ja )?(?:conectei|reconectei)\b|(?:confira|confere|conferir|veja|tente) de novo\b|(?:confira|confere|conferir|tente) novamente\b)/.test(normalText(message).trim());
}

export function continuesSupportCampaign(message: string) {
  return /^(?:e\s+)?(?:agora\b|(?:confira|confere|conferir|veja|tente) (?:de novo|novamente)\b|(?:ainda )?nao (?:chegou|saiu|enviou)\b|(?:ainda )?(?:esta|continua) (?:em fila|parado|pendente)\b)/.test(normalText(message).trim());
}

export function requestsSupportChargeDetails(message: string, previousTopic: SupportTopic) {
  const text = normalText(message);
  if (/\b(assinatura|meu plano|plano atual|faturamento da cyprian|d[ao] (?:cyprian|plataforma)|trocar o cartao)\b/.test(text)) return false;
  return /\b(cobranc\w*|fatura|pix|boleto|recebiment\w*|pagament\w*|pagou|repasse)\b/.test(text) ||
    (previousTopic === "commercial_billing" && /^(?:e\s+)?(?:agora\b|(?:confira|confere|veja) (?:de novo|novamente)\b|(?:ainda )?nao (?:apareceu|funcionou)\b)/.test(text.trim()));
}

export function requestsSubscriptionStatus(message: string) {
  return /\b(status|situacao|venc\w*|pendente|atrasad\w*|em atraso|cancelad\w*|(?:assinatura|plano(?: atual)?) (?:esta )?ativ[oa]|paguei|(?:pagamento|fatura) (?:foi |esta )?(?:confirmad\w*|aprova\w*|pag[oa]))\b/.test(normalText(message));
}

export function redactSupportText(value: string) {
  return value
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[e-mail]")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/\b(?:cvv|cvc|c[oó]digo de seguran[çc]a)\s*(?:[:=]|é)?\s*\d{3,4}\b/gi, "[código de segurança]")
    .replace(/\b(?:senha|password|token|api[ _-]?key|código|codigo)\s*(?::|=|é)\s*\S+/gi, "[dado de acesso]")
    .replace(/\b(?:sk|pk|api)[_-][a-z\d_-]{12,}\b/gi, "[dado de acesso]")
    .replace(/\b(?:\d[ -]?){12,18}\d\b/g, "[número]")
    .replace(/\b\d{5,}\b/g, "[número]");
}

export function buildSupportHandoffSummary(turns: ReadonlyArray<{ role: "user" | "assistant"; text: string }>) {
  const recent = turns.slice(-4);
  const previousReport = recent.some(turn => turn.role === "user") ? undefined
    : turns.slice(0, -4).reverse().find(turn => turn.role === "user");
  const context = previousReport ? [previousReport, ...recent.slice(-3)] : recent;
  return context.map(({ role, text }) => {
    const excerpt = redactSupportText(text).trim();
    if (!excerpt) return "";
    const label = role === "user" ? "Meu relato" : "Resposta do assistente";
    return `${label}: ${excerpt.length > 260 ? excerpt.slice(0, 259) + "…" : excerpt}`;
  }).filter(Boolean).join("\n\n");
}

export function clientSupportContactLinks(subject: string, message: string) {
  const encode = (value: string) => encodeURIComponent(value.replace(/[\uD800-\uDFFF]/gu, "�"));
  return {
    whatsappUrl: `https://wa.me/${CLIENT_SUPPORT_PHONE.replace(/\D/g, "")}?text=${encode(message)}`,
    emailUrl: `mailto:${CLIENT_SUPPORT_EMAIL}?subject=${encode(subject)}&body=${encode(message)}`,
  };
}
