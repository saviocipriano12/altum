"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Send, Sparkles } from "lucide-react";
import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { GoogleCalendarMeetingDialog } from "@/app/cliente/painel/components/google-calendar-meeting-dialog";
import { PageHeader, PanelCard } from "@/app/cliente/painel/components/ui";
import { useClientePersonalProfile } from "@/app/cliente/painel/components/cliente-personal-profile";
import { SupportHandoff, SupportRequestHistory, SupportRequestUpdates } from "./support-handoff";
import { fetchInboxJson } from "@/lib/inbox-request";
import { inboxChannelStatus, type InboxConnectChannel } from "@/lib/inbox-channel-setup";
import { workspaceReturnHref } from "@/lib/client-workspaces";
import { CAMPAIGN_RUNS_PATH, campaignRunHref, readCampaignRunReference, type CampaignRunReference } from "@/lib/campaign-run-results";
import { CLIENT_READINESS_PATH } from "@/lib/client-readiness-navigation";
import { updateBrowserAlertSettings } from "@/lib/client-alert-preferences";
import { browserPushSubscriptionRequest, currentBrowserPushSubscriptionId, getOrCreateBrowserPushSubscription } from "@/lib/client-browser-push";
import { buildSupportHandoffSummary, CLIENT_SUPPORT_PATH, isSupportTopic, redactSupportText, supportAppointmentHref, supportChannelHref, supportConversationHref, supportConversationOrigin, supportImplementationHref, SUPPORT_MESSAGE_LIMIT, type SupportChannel, type SupportChannelCheckResult, type SupportConnectionState, type SupportDestination, type SupportReply, type SupportTopic } from "@/lib/client-support";
import { isSupportReference, isSupportTeamReplyId, readSupportChargeReference, supportRequestHistoryHref, supportRequestHref,
  supportChargeHref, SUPPORT_SUBSCRIPTION_CARD_SUMMARY, type SupportChargeReference } from "@/lib/client-support";
import type { ClientPersonalProfile } from "@/lib/client-personal-profile";
import { canManageClientBilling } from "@/lib/tenant-billing-access";
import styles from "./support-workspace.module.css";

const DESTINATIONS: Record<SupportDestination, { path: string; label: string }> = {
  profile: { path: "/cliente/painel/conta?secao=perfil", label: "Abrir perfil" },
  access: { path: "/cliente/painel/conta?secao=acesso", label: "Abrir acesso" },
  implementation: { path: CLIENT_READINESS_PATH, label: "Abrir Implantação" },
  channels: { path: "/cliente/painel/configuracoes/canais", label: "Abrir canais da empresa" },
  personal_channel: { path: "/cliente/painel/configuracoes/meu-whatsapp", label: "Abrir Meu WhatsApp" },
  billing: { path: "/cliente/painel/configuracoes/faturamento", label: "Abrir plano e faturamento" },
  commercial_billing: { path: "/cliente/painel/comercial?tab=finance", label: "Abrir cobranças de clientes" },
  conversations: { path: "/cliente/painel/inbox", label: "Abrir Conversas" },
  agenda: { path: "/cliente/painel/agenda", label: "Abrir Agenda" },
  campaigns: { path: CAMPAIGN_RUNS_PATH, label: "Abrir Disparos" },
  calendar_integration: { path: "/cliente/painel/configuracoes/integracoes/agenda", label: "Configurar Google Calendar" },
  notifications: { path: "/cliente/painel/conta?secao=preferencias", label: "Abrir preferências" },
};

type Turn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  destination?: SupportDestination;
  channelId?: string;
  conversationId?: string;
  appointmentId?: string;
  campaignRun?: CampaignRunReference;
  charge?: SupportChargeReference;
  supportCase?: SupportReply["supportCase"];
  readinessItem?: string;
  topic?: SupportTopic;
  offerHandoff?: boolean;
  browserAlertAction?: "allow" | "check" | "activate" | "test" | "verify";
};

type BrowserAlertResult = { text: string; browserAlertAction?: Turn["browserAlertAction"] };
type SupportTurnContext = Pick<Turn, "destination" | "topic" | "offerHandoff" | "channelId" | "conversationId" | "appointmentId" | "campaignRun" | "charge" | "supportCase" | "readinessItem">;
type SupportChannelOption = { id: string; label: string };
type SupportChannelCheck = { turnId: string; options: SupportChannelOption[]; selectedId: string; repairRevision: string | null };
type SupportReopenConfirmation = { turnId: string; conversationId: string; revision: string };

const channelNames = { whatsapp: "WhatsApp", instagram: "Instagram", messenger: "Messenger" } as const;
const connectionGuidance: Record<SupportConnectionState, string> = {
  credential_ok: "A Meta reconheceu a credencial desta conta. Para confirmar que as mensagens chegam à Cyprian, faça um teste no canal.",
  paused: "A conexão está pausada. Abra a tela do canal para conferir antes de retomar.",
  reconnect: "A conta precisa ser conectada novamente. Abra a tela do canal para confirmar a conta e autorizar o acesso.",
  use_channel_settings: "Abra a tela do canal para verificar o pareamento. Se o WhatsApp pedir um QR Code, use o telefone vinculado para escanear.",
  unavailable: "Não consegui confirmar a conexão agora. Tente verificar novamente ou fale com uma pessoa.",
  receiving: "A Meta confirmou que esta conta está inscrita para encaminhar mensagens à Cyprian.",
  webhook_missing: "O acesso à conta está válido, mas o vínculo que encaminha mensagens à Cyprian está ausente.",
  status_outdated: "A Meta confirmou o vínculo da conta. A Cyprian ainda precisa atualizar a situação do canal.",
  repaired: "O recebimento desta conta foi confirmado na Meta e atualizado na Cyprian. Você pode conferir a chegada das mensagens em Conversas.",
  repair_unconfirmed: "Ainda não consegui confirmar o reparo. Teste a conexão novamente para conferir o estado atual.",
  changed: "A conexão mudou durante a consulta. Teste novamente para conferir a situação atual.",
};

const browserAlertContext = { topic: "notifications", destination: "notifications" } as const;
const browserAlertActionLabels = {
  allow: "Permitir avisos", check: "Conferir novamente", activate: "Ativar avisos neste navegador", test: "Enviar aviso de teste",
} as const;

function supportsBrowserAlerts() {
  return "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
}

function fetchBrowserAlertStatus(tenantId: string, signal: AbortSignal) {
  return fetchInboxJson<{ enabled?: boolean; browserRegistered?: boolean; publicKey?: string | null }>(async (deadline) => {
    const requestSignal = AbortSignal.any([signal, deadline]);
    const params = new URLSearchParams({ tenantId, browserSubscriptionId: await currentBrowserPushSubscriptionId(tenantId) });
    return authedFetch(`/api/client-portal/push/subscription?${params}`, { signal: requestSignal });
  }, 12_000);
}

async function activateBrowserAlerts(tenantId: string, userId: string, signal: AbortSignal) {
  if (!supportsBrowserAlerts() || Notification.permission !== "granted") return;
  const { response, payload } = await fetchBrowserAlertStatus(tenantId, signal);
  if (!response.ok || !payload.enabled || !payload.publicKey || payload.browserRegistered) return;
  const { publicKey } = payload;

  await fetchInboxJson(async deadline => {
    const requestSignal = AbortSignal.any([signal, deadline]);
    const registration = await navigator.serviceWorker.ready;
    requestSignal.throwIfAborted();
    if (Notification.permission !== "granted" || auth.currentUser?.uid !== userId) throw new Error("A sessão ou a permissão mudou.");
    const subscription = await getOrCreateBrowserPushSubscription(registration, publicKey, requestSignal);
    requestSignal.throwIfAborted();
    if (!subscription?.endpoint || Notification.permission !== "granted" || auth.currentUser?.uid !== userId) {
      throw new Error("A inscrição do navegador não está disponível.");
    }
    return authedFetch(`/api/client-portal/push/subscription?${new URLSearchParams({ tenantId })}`,
      browserPushSubscriptionRequest(subscription, requestSignal));
  }, 15_000);
}

async function checkBrowserAlerts(tenantId: string, signal: AbortSignal): Promise<BrowserAlertResult> {
  if (!supportsBrowserAlerts()) {
    return { text: "Este navegador não oferece avisos fora do painel. Você pode acompanhar seus avisos pelo sino da Cyprian." };
  }
  if (Notification.permission === "denied") {
    return {
      text: "Os avisos estão bloqueados neste navegador. Nas configurações deste site, permita notificações e volte para conferir.",
      browserAlertAction: "check",
    };
  }

  const { response, payload } = await fetchBrowserAlertStatus(tenantId, signal);
  if (!response.ok) throw new Error("Falha ao conferir inscrição do navegador.");
  if (!payload.enabled) return {
    text: "Os avisos do navegador estão indisponíveis no momento. Os avisos no sino da Cyprian continuam disponíveis.",
    browserAlertAction: "check",
  };
  if (Notification.permission === "default") return {
    text: "Este navegador ainda precisa da sua permissão. Você pode abrir o pedido por aqui.",
    browserAlertAction: "allow",
  };
  if (payload.browserRegistered) return {
    text: "Este navegador está inscrito para receber avisos desta empresa. Posso enviar um aviso de teste para conferir se ele aparece aqui.",
    browserAlertAction: "test",
  };
  return {
    text: "Este navegador permite avisos, mas ainda precisa ser inscrito na Cyprian para esta empresa. Você pode ativar os avisos aqui.",
    browserAlertAction: "activate",
  };
}

const browserCheckUnavailable: BrowserAlertResult = {
  text: "Não consegui conferir os avisos agora. Tente novamente ou acompanhe os avisos pelo sino da Cyprian.",
  browserAlertAction: "check",
};

function readConversation(key: string): Turn[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) || "null");
    if (!Array.isArray(saved)) return [];
    return saved.filter((turn) => turn && typeof turn.id === "string" && typeof turn.text === "string" &&
      (turn.role === "user" || turn.role === "assistant")).slice(-16);
  } catch {
    return [];
  }
}

function SupportConversation({ tenantId, userId, origin, storageKey, returnTo, compact = false }: {
  tenantId: string; userId: string; origin: ReturnType<typeof supportConversationOrigin>; storageKey: string; returnTo: string | null; compact?: boolean;
}) {
  const profile = useClientePersonalProfile();
  const { hasCapability } = useClienteTenant();
  const canManageChannels = hasCapability("manage_channels");
  const canManageImplementation = hasCapability("manage_settings");
  const canRespond = hasCapability("respond_inbox");
  const canEditAgenda = hasCapability("edit_leads");
  const canManageCampaigns = hasCapability("manage_automations");
  const { conversationId, appointmentId, campaignRun, charge, companyChannelId, storageScope } = origin;
  const home = workspaceReturnHref("/cliente/painel", tenantId) || "/cliente/painel";
  const back = returnTo && !returnTo.startsWith(CLIENT_SUPPORT_PATH) ? returnTo : home;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [restored, setRestored] = useState(false);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [channelCheck, setChannelCheck] = useState<SupportChannelCheck | null>(null);
  const [channelRepairTurn, setChannelRepairTurn] = useState<string | null>(null);
  const [reopenConfirmation, setReopenConfirmation] = useState<SupportReopenConfirmation | null>(null);
  const [calendarReview, setCalendarReview] = useState<{turnId: string; appointmentId: string; open: boolean} | null>(null);
  const [requestsRevision, setRequestsRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const supportReplyResult = useRef<HTMLParagraphElement>(null);
  const focusSupportReplyResult = useRef(false);
  const channelRepairReview = useRef<HTMLParagraphElement>(null);
  const channelRepairButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setTurns(readConversation(storageKey));
    setRestored(true);
    return () => request.current?.abort();
  }, [storageKey]);

  useEffect(() => {
    if (!restored) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(turns.map((turn) => ({ ...turn, text: redactSupportText(turn.text) }))));
    } catch { /* The current conversation still works when storage is unavailable. */ }
    if (turns.length) end.current?.scrollIntoView({ block: "nearest" });
    if (focusSupportReplyResult.current && supportReplyResult.current) {
      focusSupportReplyResult.current = false;
      supportReplyResult.current.focus({ preventScroll: true });
    }
  }, [restored, storageKey, turns]);

  useEffect(() => {
    if (!channelRepairTurn) return;
    channelRepairReview.current?.focus({ preventScroll: true });
    channelRepairReview.current?.scrollIntoView({ block: "nearest" });
  }, [channelRepairTurn]);

  function append(role: Turn["role"], text: string, reply?: SupportTurnContext, browserAlertAction?: Turn["browserAlertAction"]) {
    const id = crypto.randomUUID();
    setTurns((current) => [...current, {
      id, role, text, destination: reply?.destination, channelId: reply?.channelId, conversationId: reply?.conversationId, appointmentId: reply?.appointmentId,
      campaignRun: reply?.campaignRun, charge: reply?.charge, readinessItem: reply?.readinessItem,
      supportCase: isSupportReference(reply?.supportCase?.reference ?? null) ? reply?.supportCase : undefined,
      topic: reply?.topic, offerHandoff: reply?.offerHandoff, browserAlertAction,
    }].slice(-16));
    return id;
  }

  async function sendBrowserAlertTest() {
    if (request.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError("");
    setPending("Enviando um aviso de teste a este navegador…");
    let attempted = false;
    let offerHandoff = false;
    let result: BrowserAlertResult = browserCheckUnavailable;
    try {
      const { response, payload } = await fetchInboxJson<{ retryAfterSeconds?: number; result?: { sent: number; pruned: number } }>(async (deadline) => {
        const requestSignal = AbortSignal.any([signal, deadline]);
        const browserSubscriptionId = window.Notification?.permission === "granted" && "serviceWorker" in navigator
          ? await currentBrowserPushSubscriptionId(tenantId) : "";
        if (!browserSubscriptionId) return Response.json({}, { status: 404 });
        requestSignal.throwIfAborted();
        if (auth.currentUser?.uid !== userId) throw new Error("Conta alterada.");
        attempted = true;
        return authedFetch(`/api/client-portal/push/test?${new URLSearchParams({ tenantId, browserSubscriptionId })}`, {
          method: "POST", signal: requestSignal,
        });
      }, 12_000);
      if (response.ok && (payload.result?.sent ?? 0) > 0) {
        result = { text: "O serviço de avisos aceitou o teste para este navegador. O aviso apareceu?", browserAlertAction: "verify" };
      } else if (response.status === 429) {
        const wait = payload.retryAfterSeconds;
        result = {
          text: typeof wait === "number" && wait > 0 && wait <= 60
            ? `Já houve um teste recente. Aguarde ${Math.ceil(wait)} s para enviar outro.`
            : "Já houve um teste recente. Aguarde alguns segundos antes de enviar outro.",
          browserAlertAction: "test",
        };
      } else if (response.status === 404 || (payload.result?.pruned ?? 0) > 0) {
        result = { text: "A inscrição deste navegador mudou. Confira os avisos novamente antes de enviar outro teste.", browserAlertAction: "check" };
      } else if (response.status === 500) {
        result = { text: "Não consegui confirmar o envio do teste. O aviso chegou a aparecer?", browserAlertAction: "verify" };
      } else {
        offerHandoff = true;
        result = { text: "O serviço de avisos não aceitou o teste. Você pode conferir a inscrição novamente ou pedir ajuda à equipe.", browserAlertAction: "check" };
      }
    } catch {
      if (attempted) result = { text: "Não consegui confirmar o envio do teste. O aviso chegou a aparecer?", browserAlertAction: "verify" };
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!signal.aborted) setPending("");
      }
    }
    if (!signal.aborted && auth.currentUser?.uid === userId) {
      focusSupportReplyResult.current = true;
      append("assistant", result.text, { ...browserAlertContext, offerHandoff }, result.browserAlertAction);
    }
  }

  function confirmBrowserAlertTest(received: boolean) {
    if (request.current || auth.currentUser?.uid !== userId) return;
    focusSupportReplyResult.current = true;
    append("user", received ? "O aviso de teste apareceu neste navegador." : "O aviso de teste não apareceu neste navegador.");
    append("assistant", received
      ? "O teste confirmou que este navegador consegue mostrar avisos da Cyprian."
      : "Confira se o sistema permite notificações para este navegador e se o modo Não perturbe está ligado. Se o aviso continuar sem aparecer, você pode revisar um pedido para a equipe com o resultado deste teste.",
    received ? { topic: "notifications" } : { ...browserAlertContext, offerHandoff: true }, received ? undefined : "check");
  }

  async function recheckBrowserAlerts(turn: Turn) {
    if (request.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError("");
    const activating = turn.browserAlertAction === "activate";
    setPending(activating ? "Ativando os avisos neste navegador…" : "Conferindo os avisos neste navegador…");
    let result = browserCheckUnavailable;
    try {
      if (turn.browserAlertAction === "allow" && window.Notification?.permission === "default") {
        await Notification.requestPermission();
        if (signal.aborted || auth.currentUser?.uid !== userId) return;
        updateBrowserAlertSettings();
      }
      if (activating) await activateBrowserAlerts(tenantId, userId, signal).catch(() => {
        // Conferir o registro mesmo se a resposta do salvamento se perder.
      });
      if (signal.aborted || auth.currentUser?.uid !== userId) return;
      result = await checkBrowserAlerts(tenantId, signal);
      if (activating && result.browserAlertAction === "activate") {
        result = { text: "Ainda não consegui confirmar a ativação. Você pode tentar de novo ou acompanhar os avisos pelo sino da Cyprian.", browserAlertAction: "activate" };
      }
    } catch {
      // Keep the diagnostic available so the customer can retry it.
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!signal.aborted) setPending("");
      }
    }
    if (!signal.aborted && auth.currentUser?.uid === userId) {
      focusSupportReplyResult.current = activating;
      if (activating && result.browserAlertAction === "test") updateBrowserAlertSettings(true);
      setTurns((current) => current.map((item) => item.id === turn.id ? {
        ...item, text: result.text, browserAlertAction: result.browserAlertAction,
        offerHandoff: item.offerHandoff || (activating && result.browserAlertAction !== "test"),
      } : item));
    }
  }

  async function checkChannels(personal: boolean, target: SupportChannel | undefined, signal: AbortSignal) {
    const { response, payload } = await fetchInboxJson<{ items?: InboxConnectChannel[] }>((deadline) =>
      authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/channels`, { signal: AbortSignal.any([signal, deadline]) }), 15_000);
    if (!response.ok || !Array.isArray(payload.items)) throw new Error("Falha ao consultar canais.");
    const visible = personal
      ? payload.items.filter((channel) => channel.type === "whatsapp" && channel.channelScope === "personal" && channel.ownerUserId === userId)
      : payload.items.filter((channel) => channel.channelScope !== "personal");
    const matching = visible.filter((channel) => channel.type && Object.hasOwn(channelNames, channel.type) &&
      (!target || channel.type === target) && (personal || !companyChannelId || channel.id === companyChannelId));
    const options = matching.map(channel => ({
      id: channel.id,
      label: channel.displayName?.trim().slice(0, 120) || channelNames[channel.type as SupportChannel],
    }));
    const status = inboxChannelStatus(matching);
    const label = target ? channelNames[target] : "canal de atendimento";
    if (status === "empty") return { options, text: `Não encontrei um cadastro para ${label}. Abra a tela do canal para concluir a conexão.` };
    if (status === "waiting") return { options, text: "A Cyprian aguarda a conexão de um canal. Você pode testar o canal por aqui ou retomar o pareamento nas configurações." };
    if (status === "needs_attention") return { options, text: "Os canais encontrados precisam de revisão. Teste a conta com problema por aqui." };
    return { options, text: `A Cyprian registra uma conexão ativa em ${label}. Teste a conta por aqui para conferir o estado atual.` };
  }

  async function checkChannelProvider(turn: Turn | null, action: "check" | "repair") {
    const direct = !turn && companyChannelId && canManageChannels && action === "check";
    const selection = direct ? {
      turnId: "", selectedId: companyChannelId, options: [{ id: companyChannelId, label: "Conexão selecionada" }], repairRevision: null,
    } : channelCheck;
    const destination = direct ? "channels" : turn?.destination;
    const company = destination === "channels";
    if (!selection || (!direct && selection.turnId !== turn?.id) || request.current || auth.currentUser?.uid !== userId ||
      (company && !canManageChannels) ||
      (action === "repair" && (!selection.repairRevision || channelRepairTurn !== selection.turnId))) return;
    const selected = selection.options.find(option => option.id === selection.selectedId);
    if (!selected) return;
    const selectionLabel = redactSupportText(selected.label);
    const context = { topic: "channels", destination } as const;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setChannelRepairTurn(null);
    setError("");
    setPending(action === "repair" ? "Revisando o recebimento deste canal…" : "Testando a conexão escolhida…");
    if (direct) append("user", "Conferir esta conexão");
    if (action === "repair") append("user", `Confirmar o reparo de ${selectionLabel}`);

    const showResult = (state: SupportConnectionState, name = selectionLabel, repairRevision: string | null = null, channelId?: string) => {
      focusSupportReplyResult.current = true;
      const turnId = append("assistant", `${name} · ${connectionGuidance[state]}`, {
        ...context, channelId: company ? channelId : undefined,
      });
      setChannelCheck({ ...selection, turnId, repairRevision,
        options: selection.options.map(option => option.id === selected.id ? { ...option, label: name } : option),
      });
    };

    try {
      const { response, payload } = await fetchInboxJson<SupportChannelCheckResult & { code?: string }>(deadline =>
        authedFetch(`/api/client-portal/support/channel?tenantId=${encodeURIComponent(tenantId)}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channelId: selection.selectedId, action,
            ...(company ? { scope: "company" } : {}), ...(action === "repair" ? { repairRevision: selection.repairRevision } : {}),
          }), signal: AbortSignal.any([signal, deadline]),
        }), 40_000);
      if (signal.aborted || auth.currentUser?.uid !== userId) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          append("assistant", "Esta conexão deixou de estar disponível para seu perfil.", context);
          setChannelCheck(null);
          return;
        }
        if (response.status === 409 && payload.code === "channel_check_changed") {
          showResult("changed", selectionLabel, null, selected.id);
          return;
        }
        if (response.status === 429) {
          setError("Aguarde alguns instantes antes de testar esta conta novamente.");
          if (action === "repair") setChannelCheck(null);
          return;
        }
        throw new Error("Falha ao consultar a conexão.");
      }
      if (payload.tenantId !== tenantId || payload.channelId !== selection.selectedId || !Object.hasOwn(connectionGuidance, payload.state)) {
        throw new Error("Resultado da verificação incompleto.");
      }
      const name = typeof payload.channelName === "string" && payload.channelName.trim()
        ? redactSupportText(payload.channelName.trim().slice(0, 120)) : selectionLabel;
      const repairRevision = payload.canRepair && payload.repairRevision && /^[a-f0-9]{64}$/.test(payload.repairRevision)
        ? payload.repairRevision : null;
      showResult(payload.state, name, repairRevision, payload.channelId);
    } catch {
      if (!signal.aborted && auth.currentUser?.uid === userId) {
        showResult(action === "repair" ? "repair_unconfirmed" : "unavailable");
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) setPending("");
    }
  }

  async function reopenConversation(confirmation: SupportReopenConfirmation) {
    if (request.current || !canRespond || confirmation.conversationId !== conversationId || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError("");
    setPending("Reabrindo o atendimento…");
    try {
      const { response, payload } = await fetchInboxJson<{ tenantId?: string; conversationId?: string;
        result?: "reopened" | "already_active" }>(deadline =>
        authedFetch(`/api/client-portal/support/conversation?tenantId=${encodeURIComponent(tenantId)}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId, revision: confirmation.revision }), signal: AbortSignal.any([signal, deadline]),
        }), 15_000);
      if (signal.aborted || auth.currentUser?.uid !== userId) return;
      if ([401, 403, 404, 409].includes(response.status)) {
        setReopenConfirmation(null);
        focusSupportReplyResult.current = true;
        append("assistant", response.status === 409
          ? "A conversa mudou desde a consulta. Confira novamente antes de reabrir."
          : "Esta conversa deixou de estar disponível para seu atendimento.",
          response.status === 409 ? { topic: "conversations", conversationId, destination: "conversations" } : { topic: "conversations" });
        return;
      }
      if (!response.ok || payload.tenantId !== tenantId || payload.conversationId !== conversationId ||
          (payload.result !== "reopened" && payload.result !== "already_active")) throw new Error("Reabertura sem confirmação.");
      setReopenConfirmation(null);
      focusSupportReplyResult.current = true;
      append("assistant", payload.result === "reopened"
        ? "Atendimento reaberto. Ele voltou para a fila como pendente."
        : "Este atendimento já está ativo. Você pode voltar à conversa.",
        { topic: "conversations", destination: "conversations", conversationId });
    } catch {
      if (!signal.aborted && auth.currentUser?.uid === userId) {
        setError("Não consegui confirmar a reabertura. Você pode tentar novamente ou voltar à conversa para conferir.");
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) setPending("");
    }
  }

  async function renameProfile(name: string, signal: AbortSignal) {
    const current = profile.profile;
    if (!current) {
      return "Não consegui confirmar a versão atual do seu perfil. Abra o perfil para conferir antes de trocar o nome.";
    }
    const form = new FormData();
    form.set("name", name);
    form.set("revision", String(current.revision));
    form.set("photoOperation", "keep");
    const { response, payload } = await fetchInboxJson<ClientPersonalProfile & { error?: string; profile?: ClientPersonalProfile }>((deadline) =>
      authedFetch(profile.endpoint, { method: "PATCH", body: form, signal: AbortSignal.any([signal, deadline]) }), 15_000);
    if (signal.aborted || auth.currentUser?.uid !== userId) return "";
    if (response.status === 409 && payload.profile) {
      profile.setProfile(payload.profile);
      return "Seu perfil mudou em outra aba ou aparelho. Confira o nome atual antes de solicitar a alteração novamente.";
    }
    if (!response.ok || payload.name !== name) {
      return "Não consegui confirmar a alteração do nome. Confira o perfil antes de tentar novamente.";
    }
    profile.setProfile(payload);
    return current.name === name ? `Seu nome de exibição já é ${name}.` : `Seu nome de exibição agora é ${name}.`;
  }

  async function send(value: string) {
    const text = value.trim();
    if (!text || request.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    setError("");
    setPending("Consultando a Cyprian…");
    try {
      const previous = turns.findLast(turn => turn.role === "assistant" && isSupportTopic(turn.topic));
      const previousTopic = previous?.topic;
      const previousSupportReference = previousTopic === "support_case" ? previous?.supportCase?.reference : undefined;
      const { response, payload } = await fetchInboxJson<SupportReply & { error?: string }>((deadline) =>
        authedFetch(`/api/client-portal/support?tenantId=${encodeURIComponent(tenantId)}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: text, previousTopic, previousSupportReference, conversationId, appointmentId, campaignRun, charge }),
          signal: AbortSignal.any([signal, deadline]),
        }), 25_000);
      if (signal.aborted || auth.currentUser?.uid !== userId) return;
      if (!response.ok || !payload.text) {
        setError(payload.error || "Não conseguimos responder agora. Tente novamente.");
        setQuestion(text);
        return;
      }
      setChannelCheck(null);
      setChannelRepairTurn(null);
      setReopenConfirmation(null);
      setCalendarReview(null);
      append("user", redactSupportText(text));
      setQuestion("");
      if (!payload.action) {
        if (payload.topic === "support_case" || (payload.topic === "commercial_billing" && charge)) focusSupportReplyResult.current = true;
        append("assistant", payload.text, payload);
        return;
      }
      if (payload.action.kind === "reopen_conversation") {
        const turnId = append("assistant", payload.text, payload);
        if (conversationId && payload.conversationId === conversationId) {
          setReopenConfirmation({ turnId, conversationId, revision: payload.action.revision });
        }
        return;
      }
      if (payload.action.kind === "review_calendar_sync") {
        const turnId = append("assistant", payload.text, payload);
        if (appointmentId && payload.appointmentId === appointmentId && canEditAgenda) {
          setCalendarReview({ turnId, appointmentId, open: false });
        }
        return;
      }
      setPending(payload.text);
      if (payload.action.kind === "check_notifications") {
        const result = await checkBrowserAlerts(tenantId, signal).catch(() => browserCheckUnavailable);
        if (!signal.aborted && auth.currentUser?.uid === userId) {
          append("assistant", result.text, payload, result.browserAlertAction);
        }
        return;
      }
      if (payload.action.kind === "check_channels") {
        try {
          const result = await checkChannels(payload.action.personal, payload.action.channel, signal);
          if (!signal.aborted && auth.currentUser?.uid === userId) {
            const turnId = append("assistant", result.text, payload);
            if (result.options.length) setChannelCheck({
              turnId, options: result.options, selectedId: result.options[0].id, repairRevision: null,
            });
          }
        } catch {
          if (!signal.aborted && auth.currentUser?.uid === userId) append("assistant", connectionGuidance.unavailable, payload);
        }
        return;
      }
      let result: string;
      try {
        result = await renameProfile(payload.action.name, signal);
      } catch {
        result = "A conexão caiu antes da confirmação. Confira o nome em Minha conta.";
      }
      if (!signal.aborted && auth.currentUser?.uid === userId && result) append("assistant", result, {
        ...payload, destination: "profile",
      });
    } catch {
      if (!signal.aborted) {
        setError("A resposta demorou. Sua mensagem continua disponível para tentar novamente.");
        setQuestion(text);
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!signal.aborted) setPending("");
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(question);
  }

  const handoffSummary = buildSupportHandoffSummary(turns);
  const currentConversationLinkTurn = [...turns].reverse().find(turn =>
    turn.destination === "conversations" && turn.conversationId === conversationId)?.id;
  const currentAgendaLinkTurn = [...turns].reverse().find(turn =>
    turn.destination === "agenda" && turn.appointmentId === appointmentId)?.id;
  const lastChannelTurn = turns.findLast(turn => turn.destination === "channels" && turn.channelId);
  const lastChargeTurn = charge ? turns.findLast(turn => turn.role === "assistant" && turn.destination === "commercial_billing") : undefined;
  const lastCaseTurn = turns.findLast(turn => turn.role === "assistant" && turn.topic === "support_case");
  const handoffCharge = readSupportChargeReference(lastChargeTurn?.charge);
  const handoff = <SupportHandoff key={handoffSummary} tenantId={tenantId} userId={userId} initialSummary={handoffSummary} charge={handoffCharge || undefined}
    originScope={storageScope}
    onRequested={() => setRequestsRevision(current => current + 1)} />;

  return (
    <div className={compact ? styles.compact : "mx-auto grid max-w-3xl gap-4"}>
      {calendarReview?.open && calendarReview.appointmentId === appointmentId && canEditAgenda && (
        <GoogleCalendarMeetingDialog key={calendarReview.appointmentId} tenantId={tenantId} appointmentId={calendarReview.appointmentId}
          onDismiss={() => setCalendarReview({ ...calendarReview, open: false })}
          onApplied={(status) => {
            if (auth.currentUser?.uid !== userId || !appointmentId) return;
            focusSupportReplyResult.current = true;
            append("assistant", status === "removed" ? "O Google Calendar confirmou a remoção do evento."
              : "O Google Calendar confirmou a sincronização da reunião.", { topic: "agenda", destination: "agenda", appointmentId });
            setCalendarReview(null);
          }} />
      )}
      {!compact && <Link href={back}
        className="inline-flex min-h-11 w-fit items-center gap-2 rounded-lg text-sm font-medium text-[var(--cliente-primary)]">
        <ArrowLeft size={16} aria-hidden="true" /> {back === home ? "Voltar ao Início" : companyChannelId ? "Voltar à conexão" : "Voltar à tela anterior"}
      </Link>}
      {!compact && <PageHeader title="Assistente de suporte" actions={<ClienteHelp label="Falar com uma pessoa" subject="Assistente de suporte"
        handoff={handoff} />} />}
      <PanelCard className={compact ? styles.conversation : "grid overflow-hidden"}>
        <div role="log" aria-label="Conversa com o suporte" aria-live="polite"
          className={compact ? styles.messages : "grid min-h-52 max-h-[min(46dvh,32rem)] auto-rows-max items-start gap-3 overflow-y-auto overscroll-contain p-4 sm:p-5"}>
          <div className="flex items-start gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]"><Sparkles size={16} aria-hidden="true" /></span>
            <p className="min-w-0 rounded-xl bg-[var(--cliente-surface-muted)] px-3 py-2.5 text-sm">Como posso ajudar com a Cyprian?</p>
          </div>
          {!turns.length && !pending && !conversationId && !appointmentId && !campaignRun && !charge && !companyChannelId && <div className="flex flex-wrap gap-2">
            {[
              ...(canManageImplementation ? ["O que falta para começar a atender?"] : []),
              "Meu WhatsApp não está conectado", "Como trocar minha senha?", "Não recebo notificações", "Acompanhar meu último pedido de suporte",
            ].map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => void send(suggestion)} className="min-h-11 rounded-xl border border-[var(--cliente-border)] px-3 text-left text-sm hover:bg-[var(--cliente-surface-hover)]">
                {suggestion}
              </button>
            ))}
          </div>}
          {turns.map((turn, index) => {
            const isLatest = index === turns.length - 1;
            const isBrowserAlert = turn.role === "assistant" && turn.topic === "notifications";
            const supersededConversationLink = turn.destination === "conversations" && turn.conversationId === conversationId &&
              turn.id !== currentConversationLinkTurn;
            const supersededAgendaLink = turn.destination === "agenda" && turn.appointmentId === appointmentId &&
              turn.id !== currentAgendaLinkTurn;
            const supersededChargeLink = turn.destination === "commercial_billing" && charge && turn.id !== lastChargeTurn?.id;
            const supersededChannelLink = turn.destination === "channels" && Boolean(turn.channelId) && turn.id !== lastChannelTurn?.id;
            const showDestination = !supersededConversationLink && !supersededAgendaLink && !supersededChargeLink && !supersededChannelLink &&
              (turn.destination !== "channels" || canManageChannels) &&
              (turn.destination !== "campaigns" || canManageCampaigns) &&
              (!isBrowserAlert || (isLatest && turn.browserAlertAction !== "verify"));
            const showImplementation = turn.destination === "implementation" && canManageImplementation;
            const reviewCalendar = isLatest && canEditAgenda && calendarReview?.turnId === turn.id &&
              calendarReview.appointmentId === appointmentId ? calendarReview : null;
            const resultRun = turn.destination === "campaigns" ? readCampaignRunReference(turn.campaignRun) : null;
            const resultCharge = turn.destination === "commercial_billing" ? readSupportChargeReference(turn.charge) : null;
            const activeCase = lastCaseTurn?.id === turn.id;
            const caseReference = turn.supportCase?.reference ?? null;
            const caseReply = isSupportTeamReplyId(turn.supportCase?.replyId) ? turn.supportCase?.replyId : undefined;
            const caseDestination = activeCase && (isSupportReference(caseReference)
              ? { path: supportRequestHref(tenantId, caseReference, caseReply), label: caseReply ? "Abrir resposta do suporte" : "Abrir protocolo" }
              : { path: supportRequestHistoryHref(tenantId), label: "Ver meus pedidos" });
            const destination = caseDestination || (showDestination && turn.destination && Object.hasOwn(DESTINATIONS, turn.destination)
              ? resultRun
                ? { path: campaignRunHref(tenantId, resultRun), label: "Abrir resultado do disparo" }
                : resultCharge ? { path: supportChargeHref(tenantId, resultCharge), label: "Abrir esta cobrança" }
                : turn.destination === "channels" && turn.channelId
                  ? { path: supportChannelHref(tenantId, turn.channelId), label: "Abrir esta conexão" }
                : turn.destination === "conversations" && turn.conversationId
                ? { path: supportConversationHref(tenantId, turn.conversationId), label: "Voltar à conversa" }
                : turn.destination === "agenda" && turn.appointmentId
                  ? { path: supportAppointmentHref(tenantId, turn.appointmentId), label: "Abrir reunião na Agenda" }
                  : turn.destination === "implementation"
                  ? showImplementation ? { ...DESTINATIONS.implementation, path: supportImplementationHref(tenantId, turn.readinessItem, returnTo) } : null
                  : DESTINATIONS[turn.destination]
              : null);
            const currentCheck = turn.id === channelCheck?.turnId && isLatest &&
              (turn.destination !== "channels" || canManageChannels) ? channelCheck : null;
            const confirmingChannel = currentCheck && channelRepairTurn === turn.id &&
              currentCheck.options.find(option => option.id === currentCheck.selectedId);
            const reopen = canRespond && isLatest && reopenConfirmation?.turnId === turn.id &&
              reopenConfirmation.conversationId === conversationId ? reopenConfirmation : null;
            return <div key={turn.id} className={`w-fit max-w-[90%] break-words rounded-xl px-3 py-2.5 text-sm ${turn.role === "user"
              ? "justify-self-end bg-[var(--cliente-primary-soft)]" : "bg-[var(--cliente-ai-soft)]"}`}>
              <span className="sr-only">{turn.role === "user" ? "Você: " : "Cyprian: "}</span>
              <p ref={turn.role === "assistant" && isLatest ? supportReplyResult : undefined} tabIndex={turn.role === "assistant" && isLatest ? -1 : undefined}
                className="whitespace-pre-wrap">{turn.text}</p>
              {currentCheck ? (
                <div className="mt-2 grid gap-1.5">
                  {currentCheck.options.length > 1 ? (
                    <label className="grid gap-1.5 text-xs font-medium">
                      Canal para testar
                      <select value={currentCheck.selectedId} disabled={Boolean(pending)} onChange={event => {
                        setChannelRepairTurn(null);
                        setChannelCheck({ ...currentCheck, selectedId: event.target.value, repairRevision: null });
                      }} className="min-h-11 w-full rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2 text-base sm:text-sm">
                        {currentCheck.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </select>
                    </label>
                  ) : <p className="font-medium">{currentCheck.options[0]?.label}</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={Boolean(pending)} onClick={() => void checkChannelProvider(turn, "check")}
                      className="min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-left font-semibold disabled:opacity-60">
                      Testar conexão
                    </button>
                    {currentCheck.repairRevision && !confirmingChannel ? <button ref={channelRepairButton} type="button" disabled={Boolean(pending)}
                      onClick={() => setChannelRepairTurn(turn.id)}
                      className="min-h-11 rounded-lg bg-[var(--cliente-ai)] px-3 text-left font-semibold text-white disabled:opacity-60">
                      Tentar reparar recebimento
                    </button> : null}
                  </div>
                  {confirmingChannel && <div className="space-y-2 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                    <p ref={channelRepairReview} tabIndex={-1} className="font-semibold">Reparar o recebimento de {confirmingChannel.label}?</p>
                    <p>A Cyprian vai renovar o vínculo desta conta com a Meta e conferir se ele ficou ativo.</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={Boolean(pending)} onClick={() => void checkChannelProvider(turn, "repair")}
                        className="min-h-11 rounded-lg bg-[var(--cliente-ai)] px-3 text-left font-semibold text-white disabled:opacity-60">
                        Confirmar reparo
                      </button>
                      <button type="button" onClick={() => {
                        setChannelRepairTurn(null);
                        requestAnimationFrame(() => channelRepairButton.current?.focus());
                      }} className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 font-semibold">
                        Voltar ao diagnóstico
                      </button>
                    </div>
                  </div>}
                </div>
              ) : null}
              {(destination || reopen || reviewCalendar || (isBrowserAlert && isLatest && turn.browserAlertAction)) &&
                <div className="mt-1 flex flex-wrap items-center gap-x-3">
                {reviewCalendar && (
                  <button type="button" disabled={Boolean(pending)} onClick={() => setCalendarReview({ ...reviewCalendar, open: true })}
                    className="min-h-11 rounded-lg bg-[var(--cliente-ai)] px-3 text-left font-semibold text-white disabled:opacity-60">
                    Revisar sincronização
                  </button>
                )}
                {reopen && <button type="button" disabled={Boolean(pending)} onClick={() => void reopenConversation(reopen)}
                  className="min-h-11 rounded-lg bg-[var(--cliente-ai)] px-3 text-left font-semibold text-white disabled:opacity-60">
                  Reabrir atendimento
                </button>}
                {isBrowserAlert && isLatest && turn.browserAlertAction &&
                  (turn.browserAlertAction === "verify" ? <div className="my-1 flex flex-wrap gap-2">
                    <button type="button" disabled={Boolean(pending)} onClick={() => confirmBrowserAlertTest(true)}
                      className="min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 font-semibold disabled:opacity-60">Sim, apareceu</button>
                    <button type="button" disabled={Boolean(pending)} onClick={() => confirmBrowserAlertTest(false)}
                      className="min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 font-semibold disabled:opacity-60">Não apareceu</button>
                  </div> : <button type="button" disabled={Boolean(pending)}
                    onClick={() => void (turn.browserAlertAction === "test" ? sendBrowserAlertTest() : recheckBrowserAlerts(turn))}
                    className="min-h-11 rounded-lg text-left font-semibold text-[var(--cliente-ai)] disabled:opacity-60">
                    {browserAlertActionLabels[turn.browserAlertAction]}
                  </button>)}
                {destination && <Link href={workspaceReturnHref(destination.path, tenantId) || destination.path}
                  className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-[var(--cliente-primary)]">
                  {destination.label} <ArrowRight size={15} aria-hidden="true" />
                </Link>}
                {isLatest && activeCase && isSupportReference(caseReference) && <button type="button" disabled={Boolean(pending)}
                  onClick={() => void send(`Conferir protocolo ${caseReference}`)}
                  className="min-h-11 rounded-lg text-left font-semibold text-[var(--cliente-ai)] disabled:opacity-60">Conferir novamente</button>}
                {showImplementation && isLatest && <button type="button" disabled={Boolean(pending)}
                  onClick={() => void send("Conferir implantação novamente")}
                  className="min-h-11 rounded-lg text-left font-semibold text-[var(--cliente-ai)] disabled:opacity-60">
                  Conferir novamente
                </button>}
              </div>}
              {turn.role === "assistant" && isLatest && turn.offerHandoff === true && (
                <div className="mt-2 w-fit rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)]">
                  <ClienteHelp label="Revisar pedido de suporte" subject="Assistente de suporte" handoff={handoff} />
                </div>
              )}
            </div>;
          })}
          {pending && <p className="text-sm text-[var(--cliente-text-muted)]" role="status">{pending}</p>}
          <div ref={end} aria-hidden="true" />
        </div>
        <form onSubmit={submit} className="grid gap-2 border-t border-[var(--cliente-border)] p-3 sm:p-4">
          {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
          {companyChannelId && canManageChannels && !channelCheck && <button type="button" disabled={Boolean(pending)}
            onClick={() => void checkChannelProvider(null, "check")}
            className="min-h-11 w-fit rounded-lg border border-[var(--cliente-border)] px-3 text-left text-sm font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-ai-soft)] disabled:opacity-60">
            {lastChannelTurn?.channelId === companyChannelId ? "Testar esta conexão novamente" : "Testar esta conexão"}
          </button>}
          {conversationId && <button type="button" disabled={Boolean(pending)}
            onClick={() => void send("Não consigo responder nesta conversa")}
            className="min-h-11 w-fit rounded-lg border border-[var(--cliente-border)] px-3 text-left text-sm font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-ai-soft)] disabled:opacity-60">
            {turns.at(-1)?.conversationId === conversationId ? "Conferir a conversa novamente" : "Conferir esta conversa"}
          </button>}
          {appointmentId && <button type="button" disabled={Boolean(pending)}
            onClick={() => void send("Conferir sincronização desta reunião")}
            className="min-h-11 w-fit rounded-lg border border-[var(--cliente-border)] px-3 text-left text-sm font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-ai-soft)] disabled:opacity-60">
            {turns.at(-1)?.appointmentId === appointmentId ? "Conferir a reunião novamente" : "Conferir esta reunião"}
          </button>}
          {campaignRun && <button type="button" disabled={Boolean(pending)}
            onClick={() => void send("Conferir a situação deste disparo")}
            className="min-h-11 w-fit rounded-lg border border-[var(--cliente-border)] px-3 text-left text-sm font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-ai-soft)] disabled:opacity-60">
            {turns.at(-1)?.campaignRun?.runId === campaignRun.runId ? "Conferir o disparo novamente" : "Conferir este disparo"}
          </button>}
          {charge && <button type="button" disabled={Boolean(pending)}
            onClick={() => void send("Conferir a situação desta cobrança")}
            className="min-h-11 w-fit rounded-lg border border-[var(--cliente-border)] px-3 text-left text-sm font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-surface-hover)] disabled:opacity-60">
            {lastChargeTurn?.charge ? "Conferir a cobrança novamente" : "Conferir esta cobrança"}
          </button>}
          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Mensagem para o assistente</span>
              <textarea value={question} onChange={(event) => setQuestion(event.target.value)} rows={2}
                placeholder="Conte o que aconteceu" maxLength={SUPPORT_MESSAGE_LIMIT} disabled={Boolean(pending)}
                className="block min-h-12 w-full resize-none rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base focus-visible:outline-[var(--cliente-primary)]" />
            </label>
            <button type="submit" disabled={!question.trim() || Boolean(pending)} aria-label="Enviar ao assistente"
              className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-[var(--cliente-primary)] text-[var(--cliente-on-primary)] disabled:opacity-50">
              <Send size={18} aria-hidden="true" />
            </button>
          </div>
        </form>
      </PanelCard>
      {!compact && <SupportRequestHistory key={JSON.stringify([tenantId, userId])} tenantId={tenantId} userId={userId} revision={requestsRevision} />}
    </div>
  );
}

export default function ClientSupportPage() {
  const { tenant } = useClienteTenant();
  return tenant ? <Suspense fallback={null}>
    <ScopedSupportConversation tenantId={tenant.tenantId} userId={tenant.userId} canManageBilling={canManageClientBilling(tenant.tenantRole)} />
  </Suspense> : null;
}

export function FloatingSupportConversation({ sourceHref }: { sourceHref: string }) {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant) return null;
  const returnTo = workspaceReturnHref(sourceHref, tenant.tenantId);
  const origin = supportConversationOrigin(returnTo ? sourceHref : null, tenant.tenantId, hasCapability("manage_automations"));
  const storageKey = JSON.stringify(["cyprian-support", tenant.tenantId, tenant.userId, ...origin.storageScope]);
  return <SupportConversation key={storageKey} tenantId={tenant.tenantId} userId={tenant.userId}
    origin={origin} storageKey={storageKey} returnTo={returnTo} compact />;
}

function ScopedSupportConversation({ tenantId, userId, canManageBilling }: { tenantId: string; userId: string; canManageBilling: boolean }) {
  const { hasCapability } = useClienteTenant();
  const search = useSearchParams();
  const reference = search.get("protocolo");
  const focusedReply = search.get("resposta");
  const assistant = CLIENT_SUPPORT_PATH + "?" + new URLSearchParams({ tenantId });
  const history = supportRequestHistoryHref(tenantId);
  if (isSupportReference(reference)) {
    const focusedReplyId = isSupportTeamReplyId(focusedReply) ? focusedReply : undefined;
    return <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-4">
      <PageHeader title={`Protocolo ${reference}`} actions={<Link className="inline-flex min-h-11 items-center gap-2 text-sm font-medium" href={history}>
        <ArrowLeft size={16} aria-hidden="true" /> Ver todos os pedidos
      </Link>} />
      <PanelCard className="min-w-0 px-4 py-4 text-sm sm:px-5">
        <SupportRequestUpdates key={JSON.stringify([tenantId, userId, reference, focusedReplyId])}
          tenantId={tenantId} userId={userId} reference={reference} direct focusedReplyId={focusedReplyId} />
      </PanelCard>
    </div>;
  }
  if (search.get("historico") === "1") {
    return <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-4">
      <PageHeader title="Suporte" actions={<Link className="inline-flex min-h-11 items-center gap-2 text-sm font-medium" href={assistant}>
        <ArrowLeft size={16} aria-hidden="true" /> Assistente de suporte
      </Link>} />
      <SupportRequestHistory key={JSON.stringify([tenantId, userId])} tenantId={tenantId} userId={userId} revision={0} initiallyOpen />
    </div>;
  }
  if (search.get("pedido") === "cartao" && canManageBilling) {
    const billing = DESTINATIONS.billing.path + "?" + new URLSearchParams({ tenantId });
    return <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-4">
      <PageHeader title="Troca de cartão" actions={<Link className="inline-flex min-h-11 items-center gap-2 text-sm font-medium" href={billing}>
        <ArrowLeft size={16} aria-hidden="true" /> Plano e faturamento
      </Link>} />
      <PanelCard className="min-w-0 px-4 py-4 text-sm sm:px-5">
        <SupportHandoff key={JSON.stringify([tenantId, userId])} tenantId={tenantId} userId={userId}
          initialSummary={SUPPORT_SUBSCRIPTION_CARD_SUMMARY} fixedSummary />
      </PanelCard>
    </div>;
  }
  const sourceHref = search.get("voltar");
  const returnTo = workspaceReturnHref(sourceHref, tenantId);
  const origin = supportConversationOrigin(returnTo ? sourceHref : null, tenantId, hasCapability("manage_automations"));
  const storageKey = JSON.stringify(["cyprian-support", tenantId, userId, ...origin.storageScope]);
  return <SupportConversation key={storageKey} tenantId={tenantId} userId={userId} origin={origin} storageKey={storageKey} returnTo={returnTo} />;
}
