"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CircleHelp,
  ChevronDown,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { whatsappSessionFeedback } from "@/lib/whatsapp-session-feedback";
import { inboxChannelReturnHref, takeInboxChannelProviderReturn } from "@/lib/inbox-channel-setup";
import { COMPANY_CHANNELS_PATH, rememberChannelProviderReturn, restoreChannelProviderReturn, type ChannelAuthorizationProvider } from "@/lib/channel-provider-return";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import { supportChannelHelpHref } from "@/lib/client-support";
import { fetchInboxJson } from "@/lib/inbox-request";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ChannelDirectory } from "./channel-directory-view";
import { channelCondition, channelInDirectory, channelType, type ChannelType } from "./channel-directory";
import styles from "./channels.module.css";
import WhatsAppDeliveryCheck from "./whatsapp-delivery-check";
import {
  BrandIcon,
  type BrandIconId,
  CardTitle,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type ChannelItem = {
  id?: string;
  type?: string;
  provider?: string;
  displayName?: string;
  status?: string;
  connectionStatus?: string;
  phoneNumber?: string;
  phoneNumberId?: string;
  wabaId?: string;
  username?: string;
  pageId?: string;
  externalAccountId?: string;
  hasAccessToken?: boolean;
  hasRefreshToken?: boolean;
  hasVerifyToken?: boolean;
  hasAppSecret?: boolean;
  accessTokenMasked?: string;
  refreshTokenMasked?: string;
  verifyTokenMasked?: string;
  appSecretMasked?: string;
  lastSyncAt?: string | null;
  updatedAt?: string | null;
  lastActivityAt?: string | null;
  lastError?: string;
  source?: string;
  chatCount?: number;
  openChatCount?: number;
  campaignSnapshotCount?: number;
  lastCampaignDateRef?: string | null;
  serverReady?: boolean;
  inboundReady?: boolean;
  outboundReady?: boolean;
  canTestDelivery?: boolean;
  routingReady?: boolean;
  syncReady?: boolean;
  requiresWebhook?: boolean;
  requiresExternalMapping?: boolean;
  metadata?: Record<string, string>;
  channelScope?: "shared" | "personal";
  ownerUserId?: string;
  ownerUserName?: string;
  distributionEnabled?: boolean;
};

type TenantUserOption = {
  id: string;
  userId?: string;
  name?: string;
  email?: string;
  role?: string;
  status?: string;
};

type ChannelsResponse = {
  items?: ChannelItem[];
  managedProviders?: { evolution?: boolean; officialWhatsApp?: boolean };
  error?: string;
};

type IntegrationPendingItem = {
  pendingId: string;
  provider: "meta" | "google";
  tenantId: string;
  channelType: ConnectorType;
  expiresAt: string;
  options: Array<{ id: string; label: string; description?: string; meta?: Record<string, string> }>;
};

type EmbeddedSignupConfig = {
  appId: string;
  configId: string;
  graphVersion?: string;
};

type ConversionHealthItem = {
  channelId: string;
  type: "meta_ads" | "google_ads";
  displayName: string;
  ready: boolean;
  status: string;
  issues: string[];
  configuredEvents: string[];
  recent: {
    processed: number;
    failed: number;
    claimed: number;
    skipped: number;
    total: number;
    lastStatus?: string;
    lastError?: string;
    lastEventAt?: string | null;
  };
};

type ConversionHealthResponse = {
  checkedAt?: string;
  ok?: boolean;
  summary?: {
    total: number;
    ready: number;
    failedRecent: number;
    processedRecent: number;
  };
  issues?: string[];
  items?: ConversionHealthItem[];
  error?: string;
};

type ConnectorType = ChannelType;

type ConnectorDefinition = {
  type: ConnectorType;
  label: string;
  description: string;
  provider: string;
  brand: BrandIconId;
  primaryLabel: string;
  secondaryLabel: string;
  secondaryKey: "username" | "pageId";
  metadataKey?: string;
  metadataLabel?: string;
};

declare global {
  interface Window {
    FB?: {
      init: (options: Record<string, unknown>) => void;
      login: (callback: (response: { authResponse?: { code?: string } }) => void, options: Record<string, unknown>) => void;
    };
  }
}

function supportsMetaWebhook(type: ConnectorType) {
  return type === "instagram" || type === "messenger" || type === "meta_ads";
}

const CONNECTORS: ConnectorDefinition[] = [
  {
    type: "whatsapp",
    label: "WhatsApp",
    description: "Atendimento e vendas por mensagem.",
    provider: "meta_whatsapp",
    brand: "whatsapp",
    primaryLabel: "phoneNumberId",
    secondaryLabel: "Numero",
    secondaryKey: "username",
  },
  {
    type: "instagram",
    label: "Instagram",
    description: "Mensagens diretas do Instagram.",
    provider: "meta_instagram",
    brand: "instagram",
    primaryLabel: "Instagram business ID",
    secondaryLabel: "Usuario",
    secondaryKey: "username",
  },
  {
    type: "messenger",
    label: "Facebook Messenger",
    description: "Mensagens da sua página no Facebook.",
    provider: "facebook_messenger",
    brand: "messenger",
    primaryLabel: "Facebook page ID",
    secondaryLabel: "Nome da pagina",
    secondaryKey: "pageId",
  },
  {
    type: "meta_ads",
    label: "Meta Ads",
    description: "Leads e conversões dos anúncios da Meta.",
    provider: "meta_ads",
    brand: "meta",
    primaryLabel: "Ad account ID",
    secondaryLabel: "Page ID",
    secondaryKey: "pageId",
    metadataKey: "formId",
    metadataLabel: "Lead form ID",
  },
  {
    type: "google_ads",
    label: "Google Ads",
    description: "Campanhas, custos e conversões.",
    provider: "google_ads",
    brand: "google",
    primaryLabel: "Customer ID",
    secondaryLabel: "Login customer ID (MCC)",
    secondaryKey: "pageId",
    metadataKey: "conversionActionId",
    metadataLabel: "Conversion action ID (opcional)",
  },
];

const QR_DISPLAY_LIMIT_MS = 90_000;

function toneForStatus(status?: string) {
  if (status === "active") return "success" as const;
  if (status === "inactive") return "warning" as const;
  if (status === "error") return "danger" as const;
  return "neutral" as const;
}

function statusLabel(status?: string) {
  if (status === "active") return "Ativo";
  if (status === "inactive") return "Inativo";
  if (status === "error") return "Erro";
  return "Rascunho";
}

function toneForConnectionStatus(status?: string) {
  if (status === "ready" || status === "connected") return "success" as const;
  if (status === "syncing" || status === "webhook_pending" || status === "auth_pending" || status === "connecting") return "info" as const;
  if (status === "degraded" || status === "reauth_required" || status === "revoked" || status === "offline" || status === "disconnected" || status === "qr_required") return "warning" as const;
  if (status === "error") return "danger" as const;
  return "neutral" as const;
}

function connectionStatusLabel(status?: string) {
  if (status === "auth_pending" || status === "connecting") return "Aguardando autorização";
  if (status === "qr_required") return "Aguardando pareamento";
  if (status === "disconnected" || status === "offline") return "Desconectado";
  if (status === "connected") return "Conectado";
  if (status === "webhook_pending") return "Aguardando eventos";
  if (status === "syncing") return "Sincronizando";
  if (status === "ready") return "Pronto";
  if (status === "degraded") return "Degradado";
  if (status === "reauth_required") return "Reconexão necessária";
  if (status === "revoked") return "Revogado";
  if (status === "error") return "Erro";
  return "Rascunho";
}

function formatDateTime(value?: string | null) {
  if (!value) return "Sem leitura";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Sem leitura" : parsed.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatOperationalCount(value?: number, noun = "conversas") {
  return `${Number(value || 0)} ${noun}`;
}

function readinessTone(value: boolean | undefined) {
  return value ? ("success" as const) : ("warning" as const);
}

function readinessLabel(value: boolean | undefined, positive = "Pronto", negative = "Pendente") {
  return value ? positive : negative;
}

function buildConnectorOperationalRows(input: {
  definition: ConnectorDefinition;
  channel: ChannelItem | null;
  operations: { chatCount: number; openChatCount: number; lastActivityAt: string | null };
  statusValue: string;
}) {
  const { definition, channel, operations, statusValue } = input;
  const isAdsConnector = definition.type === "meta_ads" || definition.type === "google_ads";
  const rows: Array<{ label: string; value: string; tone: "neutral" | "success" | "warning" | "danger" | "info" }> = [
    { label: "Status", value: statusLabel(statusValue), tone: toneForStatus(statusValue) },
    ...(definition.type === "whatsapp"
      ? []
      : [
          {
            label: "Status da integracao",
            value: connectionStatusLabel(channel?.connectionStatus || "draft"),
            tone: toneForConnectionStatus(channel?.connectionStatus || "draft"),
          } as { label: string; value: string; tone: "neutral" | "success" | "warning" | "danger" | "info" },
        ]),
    {
      label: "Mapeamento da conta",
      value: readinessLabel(
        !channel?.requiresExternalMapping || Boolean(channel?.externalAccountId || channel?.pageId),
        "Configurado",
        "Pendente"
      ),
      tone: !channel?.requiresExternalMapping || Boolean(channel?.externalAccountId || channel?.pageId) ? "success" : "warning",
    },
  ];

  if (channel?.requiresWebhook || definition.type === "whatsapp") {
    rows.push({
      label: definition.type === "meta_ads" ? "Entrada de leads" : "Entrada de mensagens",
      value: readinessLabel(channel?.inboundReady, "Configurada", "Pendente"),
      tone: readinessTone(channel?.inboundReady),
    });
  }

  if (!isAdsConnector) {
    rows.push({
      label: "Envio de mensagens",
      value: readinessLabel(channel?.outboundReady, "Configurado", "Pendente"),
      tone: readinessTone(channel?.outboundReady),
    });
  }

  if (isAdsConnector) {
    rows.push({ label: "Campanhas atualizadas", value: readinessLabel(channel?.syncReady), tone: readinessTone(channel?.syncReady) });
  } else if (channel?.channelScope !== "personal") {
    const paused = channel?.distributionEnabled === false;
    rows.push({ label: "Distribuição de conversas", value: paused ? "Pausada" : readinessLabel(channel?.routingReady, "Configurada"),
      tone: paused ? "warning" : readinessTone(channel?.routingReady) });
  }

  if (definition.type === "google_ads") {
    rows.push({
      label: "Conexao segura",
      value: readinessLabel(channel?.serverReady !== false, "Pronto", "Pendente"),
      tone: channel?.serverReady === false ? "warning" : "success",
    });
  }

  rows.push({
    label: "Ultima atualizacao",
    value: formatDateTime(channel?.updatedAt),
    tone: "info",
  });

  if (isAdsConnector) {
    rows.push(
      {
        label: "Ultima leitura",
        value: channel?.lastCampaignDateRef || formatDateTime(channel?.lastSyncAt),
        tone: channel?.lastCampaignDateRef || channel?.lastSyncAt ? "info" : "neutral",
      },
      {
        label: "Campanhas lidas",
        value: String(channel?.campaignSnapshotCount || 0),
        tone: Number(channel?.campaignSnapshotCount || 0) > 0 ? "success" : "neutral",
      }
    );
  } else {
    rows.push(
      {
        label: "Ultima atividade",
        value: formatDateTime(operations.lastActivityAt),
        tone: operations.lastActivityAt ? "info" : "neutral",
      },
      {
        label: "Conversas",
        value: formatOperationalCount(operations.chatCount),
        tone: operations.chatCount ? "info" : "neutral",
      },
      {
        label: "Backlog aberto",
        value: formatOperationalCount(operations.openChatCount, "abertas"),
        tone: operations.openChatCount ? "warning" : "neutral",
      }
    );
  }

  return rows;
}

const WHATSAPP_PROVIDER_OPTIONS = [
  {
    value: "meta_whatsapp",
    label: "Oficial Meta",
    description: "Número oficial para a equipe e campanhas com modelos aprovados.",
    brand: "meta" as const,
  },
  {
    value: "evolution",
    label: "WhatsApp por QR",
    description: "Conecte pelo QR Code o WhatsApp que você já usa.",
    brand: "whatsapp" as const,
  },
  {
    value: "whatsapp_gateway",
    label: "Conexão externa",
    description: "Use um provedor de WhatsApp que sua empresa já usa.",
    brand: "generic" as const,
  },
] as const;

function buildConnectorPlaybook(definition: ConnectorDefinition, channel: ChannelItem | null, crmHref: string) {
  const inboxHref = `/cliente/painel/inbox?channel=${encodeURIComponent(definition.type)}`;

  if (definition.type === "instagram" || definition.type === "messenger") {
    return {
      summary: channel?.routingReady
        ? "Canal pronto para receber mensagens e permitir atendimento manual em Conversas."
        : "Complete a conexao e o mapeamento da conta para liberar atendimento em Conversas.",
      links: [
        { href: inboxHref, label: "Abrir conversas" },
        { href: "/cliente/painel/handoffs", label: "Ver atendimento humano" },
      ],
    };
  }

  if (definition.type === "meta_ads" || definition.type === "google_ads") {
    return {
      summary: channel?.syncReady
        ? "Campanhas prontas para alimentar origem, CPL e atribuicao comercial."
        : "Complete credenciais e mapeamento da conta para sincronizar campanhas e atribuir leads com seguranca.",
      links: [
        { href: crmHref, label: "Abrir leads no CRM" },
        { href: "/cliente/painel/metricas", label: "Ver impacto nas metricas" },
      ],
    };
  }

  return {
    summary: channel?.routingReady
      ? "Canal pronto para mensagens, IA e atendimento humano dentro de Conversas."
      : "Finalize a conexao para colocar o canal em operacao completa.",
    links: [
      { href: inboxHref, label: "Abrir conversas" },
      { href: "/cliente/painel/handoffs", label: "Ver escaladas" },
    ],
  };
}

function emptyWhatsAppForm(provider = "meta_whatsapp") {
  return {
    channelId: "", provider, displayName: "WhatsApp", phoneNumber: "", phoneNumberId: "", wabaId: "",
    gatewayEndpoint: "", sessionStatusEndpoint: "", qrCodeEndpoint: "", callEndpoint: "", sessionId: "",
    accessToken: "", verifyToken: "", appSecret: "", status: "active",
    channelScope: "shared" as "shared" | "personal", ownerUserId: "", distributionEnabled: true,
  };
}

export default function ClienteCanaisPage() {
  const { tenant } = useClienteTenant();
  return tenant?.tenantId ? <TenantChannels key={tenant.tenantId} /> : null;
}

function TenantChannels() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const searchParams = useSearchParams();
  const returnToConversation = inboxChannelReturnHref(tenant?.tenantId, searchParams);
  const requestedChannelId = tenant?.tenantId === searchParams.get("tenantId") ? searchParams.get("channelId") : null;
  const openDeliveryTest = Boolean(requestedChannelId && searchParams.get("deliveryCheck") === "1");
  const requestedPendingId = tenant?.tenantId === searchParams.get("tenantId") ? commercialRecordId(searchParams.get("pendingId")) : null;
  const returnedAuthorization = tenant?.tenantId === searchParams.get("tenantId") ? searchParams.get("authorizationStatus") : null;
  const authorizationError = returnedAuthorization === "cancelled" ? "A autorização foi cancelada. Quando quiser continuar, abra a conexão novamente."
    : returnedAuthorization === "unconfirmed" ? "Não foi possível concluir a autorização. Confira as contas cadastradas e tente novamente." : null;
  const providerOperation = useRef(false);
  const [directoryError, setDirectoryError] = useState(false);
  const loadSequence = useRef(0);
  const lastAccountButton = useRef<HTMLButtonElement | null>(null);
  const [formKey, setFormKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [repairingConnections, setRepairingConnections] = useState(false);
  const [checkingConversions, setCheckingConversions] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [deletingChannel, setDeletingChannel] = useState(false);
  const [syncingCampaigns, setSyncingCampaigns] = useState(false);
  const [checkingWhatsAppSession, setCheckingWhatsAppSession] = useState(false);
  const [loadingPending, setLoadingPending] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState(0);
  const [pendingError, setPendingError] = useState<{ text: string; retry: boolean } | null>(null);
  const [completingPending, setCompletingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showManualWhatsAppSetup, setShowManualWhatsAppSetup] = useState(false);
  const [embeddedSignupLoading, setEmbeddedSignupLoading] = useState(false);
  const [embeddedSignupConfig, setEmbeddedSignupConfig] = useState<EmbeddedSignupConfig | null>(null);
  const canManage = hasCapability("manage_channels");

  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [managedEvolutionConfigured, setManagedEvolutionConfigured] = useState(false);
  const [officialWhatsAppConfigured, setOfficialWhatsAppConfigured] = useState<boolean>();
  const [tenantUsers, setTenantUsers] = useState<TenantUserOption[]>([]);
  const [conversionHealth, setConversionHealth] = useState<ConversionHealthResponse | null>(null);
  const [pendingSelection, setPendingSelection] = useState<IntegrationPendingItem | null>(null);
  const [pendingOptionId, setPendingOptionId] = useState("");
  const [whatsAppSession, setWhatsAppSession] = useState<{
    tenantId: string;
    channelId: string;
    feedback: ReturnType<typeof whatsappSessionFeedback>;
    imageState: "loading" | "ready" | "failed";
    expiresAt?: number;
  } | null>(null);
  const [whatsAppMasked, setWhatsAppMasked] = useState<{ access?: string; verify?: string; secret?: string }>({});
  const [whatsAppForm, setWhatsAppForm] = useState(() => emptyWhatsAppForm());
  const [genericForm, setGenericForm] = useState({
    channelId: "",
    displayName: "",
    externalAccountId: "",
    secondaryValue: "",
    status: "draft",
    metadataValue: "",
    pixelId: "",
    testEventCode: "",
    leadConversionActionId: "",
    qualifiedConversionActionId: "",
    meetingConversionActionId: "",
    meetingCompletedConversionActionId: "",
    saleConversionActionId: "",
  });

  const selectedChannel = channelInDirectory(channels, requestedChannelId || "");
  const selectedCondition = selectedChannel ? channelCondition(selectedChannel) : null;
  const needsPairing = selectedChannel?.connectionStatus === "qr_required" ||
    selectedChannel?.connectionStatus === "disconnected" || selectedChannel?.connectionStatus === "offline" ||
    Boolean(whatsAppSession?.feedback.qr) || whatsAppSession?.feedback.label === "QR expirado";
  const newType = !requestedChannelId && tenant?.tenantId === searchParams.get("tenantId")
    ? channelType(searchParams.get("connect")) : null;
  const editorType = channelType(selectedChannel?.type) || newType;
  const selectedType = editorType || "whatsapp";
  const editorOpen = Boolean(editorType);
  const selectedDefinition = CONNECTORS.find(item => item.type === selectedType) || CONNECTORS[0];
  const authorizationProvider = selectedType === "google_ads" ? "google" : "meta";
  const authorizationName = authorizationProvider === "google" ? "Google" : "Meta";
  const selectionKey = editorOpen ? JSON.stringify([selectedType, selectedChannel?.id || ""]) : "";
  const selectionPending = editorOpen && formKey !== selectionKey;
  const operationBusy = saving || connecting || deletingChannel || disconnecting || embeddedSignupLoading || completingPending || repairingConnections;
  const activeSelection = useRef(selectionKey);
  useEffect(() => { activeSelection.current = selectionKey; }, [selectionKey]);
  useEffect(() => {
    const expiresAt = whatsAppSession?.expiresAt;
    if (!expiresAt || !whatsAppSession?.feedback.qr) return;
    const timer = window.setTimeout(() => {
      setWhatsAppSession(current => current?.expiresAt === expiresAt ? {
        ...current,
        feedback: { label: "QR expirado", tone: "warning", message: "Gere outro QR Code para continuar.", qr: null },
      } : current);
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [whatsAppSession?.expiresAt, whatsAppSession?.feedback.qr]);

  const refreshChannels = useCallback(async (signal?: AbortSignal) => {
    if (!tenant?.tenantId) return;
    const sequence = ++loadSequence.current;
    const timeout = AbortSignal.timeout(20000);
    try {
      const res = await authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/channels`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const data = (await res.json()) as ChannelsResponse;
      if (!res.ok || !Array.isArray(data.items)) throw new Error("Canal não disponível");
      if (signal?.aborted || loadSequence.current !== sequence) return;
      setChannels(data.items);
      setManagedEvolutionConfigured(Boolean(data.managedProviders?.evolution));
      setOfficialWhatsAppConfigured(data.managedProviders?.officialWhatsApp);
      setDirectoryError(false);
      return data.items;
    } catch {
      if (!signal?.aborted && loadSequence.current === sequence) setDirectoryError(true);
    } finally {
      if (!signal?.aborted && loadSequence.current === sequence) setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshChannels(controller.signal);
    return () => controller.abort();
  }, [refreshChannels]);

  const showChannel = useCallback((type: ConnectorType | null, id = "", replaceUrl = false) => {
    if (!tenant?.tenantId) return;
    const url = new URL(window.location.href);
    if (url.pathname !== COMPANY_CHANNELS_PATH ||
        (url.searchParams.has("tenantId") && url.searchParams.get("tenantId") !== tenant.tenantId)) return;
    activeSelection.current = type ? JSON.stringify([type, id]) : "";
    url.searchParams.set("tenantId", tenant.tenantId);
    url.searchParams.delete("channelId");
    url.searchParams.delete("connect");
    url.searchParams.delete("authorizationStatus");
    if (type && id) url.searchParams.set("channelId", id);
    else if (type) url.searchParams.set("connect", type);
    if (replaceUrl) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }, [tenant?.tenantId]);

  useEffect(() => {
    if (!editorOpen) return;
    const heading = document.getElementById("channel-detail-title");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest" });
  }, [editorOpen, selectionKey]);

  useEffect(() => {
    if (requestedPendingId) document.getElementById("channel-provider-selection")?.focus({ preventScroll: true });
  }, [requestedPendingId]);

  function openChannel(type: ConnectorType, id: string, button: HTMLButtonElement) {
    lastAccountButton.current = button;
    setError(null);
    setNotice(null);
    setWhatsAppSession(null);
    showChannel(type, id);
  }

  function closeEditor() {
    setError(null);
    setNotice(null);
    setWhatsAppSession(null);
    showChannel(null, "", true);
    window.requestAnimationFrame(() => {
      const button = lastAccountButton.current;
      if (button?.isConnected) button.focus();
      else document.getElementById("channel-list-title")?.focus();
    });
  }

  useEffect(() => {
    if (!tenant?.tenantId || !canManage || !editorOpen || selectedType !== "whatsapp") return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/users`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        const data = await res.json() as { items?: TenantUserOption[] };
        if (!controller.signal.aborted && res.ok && Array.isArray(data.items)) {
          setTenantUsers(data.items.filter(user => user.status !== "blocked"));
        }
      } catch {
        // This list is used only to assign a personal number.
      }
    })();
    return () => controller.abort();
  }, [canManage, editorOpen, selectedType, tenant?.tenantId]);

  useEffect(() => {
    if (!tenant?.tenantId || !canManage || !editorOpen || selectedType !== "whatsapp") return;

    let active = true;
    void (async () => {
      try {
        const response = await authedFetch("/api/integrations/whatsapp/embedded-signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "config", tenantId: tenant.tenantId }),
        });
        const config = (await response.json().catch(() => ({}))) as {
          appId?: string;
          configId?: string;
          graphVersion?: string;
        };
        if (active && response.ok && config.appId && config.configId) {
          setEmbeddedSignupConfig({
            appId: config.appId,
            configId: config.configId,
            graphVersion: config.graphVersion,
          });
          if (!window.FB && !document.getElementById("meta-jssdk")) {
            const script = document.createElement("script");
            script.id = "meta-jssdk";
            script.src = "https://connect.facebook.net/pt_BR/sdk.js";
            script.async = true;
            document.head.appendChild(script);
          }
        }
      } catch {
        // A tela continua utilizável: o clique tentará carregar a configuração novamente.
      }
    })();

    return () => {
      active = false;
    };
  }, [canManage, editorOpen, selectedType, tenant?.tenantId]);

  useEffect(() => {
    if (!editorOpen || selectedType !== "whatsapp") return;
    setShowManualWhatsAppSetup(false);
    setFormKey(selectionKey);
    if (!selectedChannel) {
      setWhatsAppForm(emptyWhatsAppForm(managedEvolutionConfigured ? "evolution" : "meta_whatsapp"));
      setWhatsAppMasked({});
      setWhatsAppSession(null);
      return;
    }
    setWhatsAppForm((current) => ({
      ...current,
      channelId: selectedChannel.id || "",
      provider: selectedChannel.provider || "meta_whatsapp",
      displayName: selectedChannel.displayName || "WhatsApp",
      phoneNumber: selectedChannel.phoneNumber || "",
      phoneNumberId: selectedChannel.phoneNumberId || "",
      wabaId: selectedChannel.wabaId || selectedChannel.metadata?.wabaId || selectedChannel.metadata?.whatsappBusinessAccountId || "",
      gatewayEndpoint: selectedChannel.metadata?.gatewayEndpoint || "",
      sessionStatusEndpoint: selectedChannel.metadata?.sessionStatusEndpoint || "",
      qrCodeEndpoint: selectedChannel.metadata?.qrCodeEndpoint || "",
      callEndpoint: selectedChannel.metadata?.callEndpoint || "",
      sessionId: selectedChannel.metadata?.sessionId || "",
      status: selectedChannel.status || "active",
      accessToken: "",
      verifyToken: "",
      appSecret: "",
      channelScope: selectedChannel.channelScope || "shared",
      ownerUserId: selectedChannel.ownerUserId || "",
      distributionEnabled: selectedChannel.distributionEnabled !== false,
    }));
    setWhatsAppMasked({
      access: selectedChannel.accessTokenMasked || "",
      verify: selectedChannel.verifyTokenMasked || "",
      secret: selectedChannel.appSecretMasked || "",
    });
    setWhatsAppSession((current) =>
      current?.channelId === selectedChannel.id ? current : null
    );
  }, [editorOpen, managedEvolutionConfigured, selectedChannel, selectedType, selectionKey]);

  useEffect(() => {
    if (!editorOpen || selectedType === "whatsapp") return;
    setFormKey(selectionKey);
    const metadataKey = selectedDefinition.metadataKey || "";
    setGenericForm({
      channelId: selectedChannel?.id || "",
      displayName: selectedChannel?.displayName || selectedDefinition.label,
      externalAccountId: selectedChannel?.externalAccountId || "",
      secondaryValue:
        selectedDefinition.secondaryKey === "pageId"
          ? selectedChannel?.pageId || ""
          : selectedChannel?.username || "",
      status: selectedChannel?.status || "draft",
      metadataValue: metadataKey ? selectedChannel?.metadata?.[metadataKey] || "" : "",
      pixelId: selectedChannel?.metadata?.pixelId || selectedChannel?.metadata?.metaPixelId || "",
      testEventCode: selectedChannel?.metadata?.testEventCode || "",
      leadConversionActionId: selectedChannel?.metadata?.leadConversionActionId || "",
      qualifiedConversionActionId: selectedChannel?.metadata?.qualifiedConversionActionId || "",
      meetingConversionActionId: selectedChannel?.metadata?.meetingConversionActionId || "",
      meetingCompletedConversionActionId: selectedChannel?.metadata?.meetingCompletedConversionActionId || "",
      saleConversionActionId: selectedChannel?.metadata?.saleConversionActionId || "",
    });
  }, [editorOpen, selectedChannel, selectedDefinition, selectedType, selectionKey]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const integration = url.searchParams.get("integration");
    const result = url.searchParams.get("result");
    if ((integration !== "meta" && integration !== "google") || !result || !tenant?.tenantId) return;
    const callbackTenantId = url.searchParams.get("tenantId");
    if (callbackTenantId && callbackTenantId !== tenant.tenantId) return;
    if (callbackTenantId === tenant.tenantId && tenant.userId) {
      const restoredReturn = restoreChannelProviderReturn(url, tenant.tenantId, tenant.userId, integration);
      if (integration === "meta") {
        const chatId = takeInboxChannelProviderReturn(tenant.tenantId, tenant.userId);
        if (!restoredReturn && chatId && !url.searchParams.has("returnChatId")) url.searchParams.set("returnChatId", chatId);
      }
    }

    const pendingId = commercialRecordId(url.searchParams.get("pendingId"));
    const resultType = channelType(url.searchParams.get("channel"));
    const targetId = commercialRecordId(url.searchParams.get("channelId"));
    const message = url.searchParams.get("message");
    const warning = url.searchParams.get("warning");
    const preserveChoice = result === "select" && callbackTenantId === tenant.tenantId && Boolean(pendingId);
    const confirmedCallback = result === "success" && resultType && callbackTenantId === tenant.tenantId;
    for (const key of ["integration", "result", "message", "warning", "status", "channel", "authorizationStatus"]) url.searchParams.delete(key);
    if (!preserveChoice) url.searchParams.delete("pendingId");
    if (!preserveChoice && !confirmedCallback) {
      const cancelled = message === "access_denied" || message === "autorizacao_cancelada" || /user (?:denied|cancelled|canceled)/i.test(message || "");
      url.searchParams.set("tenantId", tenant.tenantId);
      url.searchParams.set("authorizationStatus", cancelled ? "cancelled" : "unconfirmed");
    }
    window.history.replaceState(null, "", url);

    if (preserveChoice || !confirmedCallback) return;

    void (async () => {
      const fresh = await refreshChannels();
      if (window.location.href !== url.href) return;
      const matches = fresh?.filter(item => item.type === resultType && (!targetId || item.id === targetId)) || [];
      if (!matches.length) {
        setError("A autorização retornou, mas não foi possível confirmar a conta. Atualize a lista antes de tentar conectar de novo.");
        return;
      }
      setNotice(warning || "Autorização recebida. Confira na lista se a conta já está pronta para uso.");
      if (matches.length === 1 && matches[0].id) showChannel(resultType, matches[0].id, true);
    })();
  }, [refreshChannels, showChannel, tenant?.tenantId, tenant?.userId]);

  useEffect(() => {
    if (!requestedPendingId || !tenant?.tenantId || !canManage) return;
    const controller = new AbortController();
    setLoadingPending(true);
    setPendingSelection(null);
    setPendingOptionId("");
    setPendingError(null);
    void (async () => {
      try {
        const { response, payload } = await fetchInboxJson<{ item?: IntegrationPendingItem }>(deadline =>
          authedFetch(`/api/integrations/pending/${encodeURIComponent(requestedPendingId)}`, {
            signal: AbortSignal.any([controller.signal, deadline]), cache: "no-store",
          }), 20_000);
        if (controller.signal.aborted) return;
        if ([403, 404, 410].includes(response.status)) {
          setPendingError({ text: "Esta autorização expirou, já foi usada ou não pertence à sua conta. Confira a lista de canais antes de iniciar outra autorização.", retry: false });
          return;
        }
        const item = payload?.item;
        if (!response.ok) throw new Error("Pending selection unavailable");
        if (!item || item.tenantId !== tenant.tenantId || item.pendingId !== requestedPendingId || !channelType(item.channelType)) {
          setPendingError({ text: "Não foi possível identificar esta autorização na empresa atual.", retry: false });
          return;
        }
        if (!Array.isArray(item.options) || item.options.length === 0) {
          setPendingError({ text: "O provedor não retornou nenhuma conta para vincular.", retry: false });
          return;
        }
        setPendingSelection(item);
      } catch {
        if (!controller.signal.aborted) setPendingError({ text: "Não foi possível buscar as contas agora. Você pode tentar de novo sem repetir a autorização.", retry: true });
      } finally {
        if (!controller.signal.aborted) setLoadingPending(false);
      }
    })();
    return () => controller.abort();
  }, [canManage, pendingAttempt, requestedPendingId, tenant?.tenantId]);

  const selectedOperations = useMemo(() => ({
    chatCount: Number(selectedChannel?.chatCount || 0),
    openChatCount: Number(selectedChannel?.openChatCount || 0),
    lastActivityAt: selectedChannel?.lastActivityAt || null,
  }), [selectedChannel?.chatCount, selectedChannel?.lastActivityAt, selectedChannel?.openChatCount]);
  const isAdsConnector = selectedDefinition.type === "meta_ads" || selectedDefinition.type === "google_ads";
  const crmLeadsHref = commercialHref("crm", { tenantId: tenant?.tenantId, crmChannel: selectedDefinition.type });
  const selectedStatus = selectedChannel?.status || "draft";
  const selectedReadinessRows = useMemo(
    () =>
      buildConnectorOperationalRows({
        definition: selectedDefinition,
        channel: selectedChannel,
        operations: selectedOperations,
        statusValue: selectedStatus,
      }),
    [selectedDefinition, selectedChannel, selectedOperations, selectedStatus]
  );
  const selectedPlaybook = useMemo(
    () => buildConnectorPlaybook(selectedDefinition, selectedChannel, crmLeadsHref),
    [selectedDefinition, selectedChannel, crmLeadsHref]
  );

  async function syncCampaignConnector() {
    if (!tenant?.tenantId || !canManage || !isAdsConnector) return;

    setSyncingCampaigns(true);
    setError(null);
    setNotice(null);

    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/campaigns/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: 7 }),
      });
      const data = (await res.json()) as { error?: string; synced?: number; failed?: number };
      if (!res.ok) {
        setError(data.error || "Falha ao sincronizar campanhas.");
        return;
      }
      setNotice(`Atualizacao concluida: ${data.synced || 0} campanha(s) revisadas e ${data.failed || 0} falha(s).`);
      await refreshChannels();
    } catch {
      setError("Falha ao sincronizar campanhas.");
    } finally {
      setSyncingCampaigns(false);
    }
  }

  const refreshConversionHealth = useCallback(async () => {
    if (!tenant?.tenantId) return;
    const res = await authedFetch(`/api/tenant/${tenant.tenantId}/campaigns/conversions/health`, { signal: AbortSignal.timeout(20000) });
    const data = (await res.json().catch(() => ({}))) as ConversionHealthResponse;
    if (!res.ok) throw new Error("Diagnóstico indisponível");
    setConversionHealth(data);
  }, [tenant?.tenantId]);

  async function checkConversionHealth() {
    setCheckingConversions(true);
    setError(null);
    setNotice(null);
    try {
      await refreshConversionHealth();
      setNotice("Diagnostico de pixels e conversoes atualizado.");
    } catch {
      setError("Falha ao validar pixels e conversoes.");
    } finally {
      setCheckingConversions(false);
    }
  }

  async function startManagedConnect(provider: ChannelAuthorizationProvider) {
    if (!tenant?.tenantId || !canManage || operationBusy || requestedPendingId || providerOperation.current) return;
    const accountsOfType = channels.filter(account => account.type === selectedType);
    if (directoryError || accountsOfType.length > 1 || (!selectedChannel && accountsOfType.length > 0)) {
      setError("Confira as contas já cadastradas antes de autorizar este serviço.");
      return;
    }
    if (selectedChannel && !window.confirm(
      `Vincular novamente ${selectedChannel.displayName || selectedDefinition.label}? Confira na autorização se a conta escolhida é a mesma.`
    )) return;
    const currentLocation = new URL(window.location.href);
    if (currentLocation.searchParams.has("authorizationStatus")) {
      currentLocation.searchParams.delete("authorizationStatus");
      window.history.replaceState(null, "", currentLocation);
    }
    const openedFrom = currentLocation.href;
    providerOperation.current = true;
    setConnecting(true);
    setError(null);
    setNotice(null);

    try {
      const endpoint = provider === "meta" ? "/api/integrations/meta/start" : "/api/integrations/google/start";
      const redirectPath = COMPANY_CHANNELS_PATH;
      const payload =
        provider === "meta"
          ? { tenantId: tenant.tenantId, channelType: selectedDefinition.type, redirectPath }
          : { tenantId: tenant.tenantId, redirectPath };
      const { response, payload: data } = await fetchInboxJson<{ error?: string; authUrl?: string }>(signal =>
        authedFetch(endpoint, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }), 20_000);
      if (window.location.href !== openedFrom) return;
      if (!response.ok || typeof data?.authUrl !== "string" || !data.authUrl) {
        setError(data?.error || "Não foi possível abrir o provedor. Tente novamente.");
        return;
      }
      const providerUrl = new URL(data.authUrl);
      if (providerUrl.protocol !== "https:") throw new Error("Invalid authorization URL");
      rememberChannelProviderReturn(tenant.tenantId, tenant.userId, provider, searchParams);
      window.location.assign(providerUrl.href);
    } catch {
      if (window.location.href === openedFrom) setError("Não foi possível abrir o provedor. Confira a conexão e tente novamente.");
    } finally {
      providerOperation.current = false;
      setConnecting(false);
    }
  }

  async function startWhatsAppEmbeddedSignup() {
    if (!tenant?.tenantId || !canManage || operationBusy || officialWhatsAppConfigured === false) return;
    setEmbeddedSignupLoading(true);
    setError(null);
    setNotice(null);

    try {
      let config = embeddedSignupConfig;
      if (!config) {
        const configResponse = await authedFetch("/api/integrations/whatsapp/embedded-signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "config", tenantId: tenant.tenantId }),
        });
        const data = (await configResponse.json().catch(() => ({}))) as { error?: string; appId?: string; configId?: string; graphVersion?: string };
        if (!configResponse.ok || !data.appId || !data.configId) {
          if (configResponse.status === 503) setOfficialWhatsAppConfigured(false);
          setError(data.error || "A conexão oficial da Meta não está disponível para esta conta.");
          return;
        }
        config = { appId: data.appId, configId: data.configId, graphVersion: data.graphVersion };
        setEmbeddedSignupConfig(config);
      }

      if (!window.FB) {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timeout);
            if (error) reject(error);
            else resolve();
          };
          const timeout = window.setTimeout(
            () => finish(new Error("A Meta não carregou no navegador. Libere pop-ups e desative bloqueadores de anúncios para este site.")),
            12000
          );
          const existing = document.getElementById("meta-jssdk") as HTMLScriptElement | null;
          if (existing) {
            existing.addEventListener("load", () => finish(), { once: true });
            existing.addEventListener("error", () => finish(new Error("Não foi possível carregar a Meta.")), { once: true });
            return;
          }
          const script = document.createElement("script");
          script.id = "meta-jssdk";
          script.src = "https://connect.facebook.net/pt_BR/sdk.js";
          script.async = true;
          script.onload = () => finish();
          script.onerror = () => finish(new Error("Não foi possível carregar a Meta."));
          document.head.appendChild(script);
        });
      }
      if (!window.FB) throw new Error("SDK da Meta indisponível.");
      window.FB.init({ appId: config.appId, cookie: true, xfbml: false, version: config.graphVersion || "v21.0" });

      let selection: { phoneNumberId: string; wabaId: string } | null = null;
      let loginFinished = false;
      const finishLogin = () => {
        if (loginFinished) return;
        loginFinished = true;
        if (loginTimeout) window.clearTimeout(loginTimeout);
        window.removeEventListener("message", receiveSelection);
        setEmbeddedSignupLoading(false);
      };
      const receiveSelection = (event: MessageEvent) => {
        if (event.origin !== "https://www.facebook.com") return;
        const payload = typeof event.data === "string" ? (() => { try { return JSON.parse(event.data); } catch { return null; } })() : event.data;
        if (!payload || payload.type !== "WA_EMBEDDED_SIGNUP") return;
        if (payload.event === "ERROR") {
          const metaError = String((payload.data as { error_message?: unknown } | undefined)?.error_message || "").trim();
          setError(metaError || "A Meta ainda não liberou a Cyprian para conectar números de outras empresas. Nossa habilitação como provedor está em análise.");
          finishLogin();
          return;
        }
        if (payload.event === "CANCEL") {
          setError("A conexão com a Meta foi cancelada antes da escolha do número.");
          finishLogin();
          return;
        }
        if (payload.event !== "FINISH") return;
        const data = payload.data as { phone_number_id?: unknown; waba_id?: unknown } | undefined;
        const phoneNumberId = String(data?.phone_number_id || "").trim();
        const wabaId = String(data?.waba_id || "").trim();
        if (phoneNumberId && wabaId) selection = { phoneNumberId, wabaId };
      };
      window.addEventListener("message", receiveSelection);

      const loginTimeout = window.setTimeout(() => {
        setError("A janela da Meta não respondeu. Libere pop-ups para este site e tente novamente.");
        finishLogin();
      }, 60000);

      window.FB.login((response) => {
        void (async () => {
          try {
            const code = String(response.authResponse?.code || "").trim();
            if (loginFinished) return;
            if (!code) {
              setError("A conexão com a Meta foi cancelada.");
              return;
            }
            for (let attempt = 0; !selection && attempt < 12; attempt += 1) {
              await new Promise((resolve) => window.setTimeout(resolve, 250));
            }
            if (loginFinished) return;
            if (!selection) {
              setError("A conexão foi cancelada ou a Meta não retornou o número selecionado.");
              return;
            }
            if (selectedChannel?.phoneNumberId && selectedChannel.phoneNumberId !== selection.phoneNumberId) {
              setError("A Meta retornou outro número. Escolha o número deste cadastro para reconectar ou adicione o novo número pela lista.");
              return;
            }
            const completeResponse = await authedFetch("/api/integrations/whatsapp/embedded-signup", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "complete", tenantId: tenant.tenantId, code, ...selection }),
            });
            const complete = (await completeResponse.json().catch(() => ({}))) as { error?: string; channelId?: string };
            if (!completeResponse.ok) {
              setError(complete.error || "Não foi possível concluir a conexão oficial.");
              return;
            }
            const fresh = await refreshChannels();
            if (complete.channelId && channelInDirectory(fresh || [], complete.channelId)) {
              setNotice("Autorização concluída. Confira o que este número já pode fazer.");
              showChannel("whatsapp", complete.channelId, true);
            } else {
              setError("Não foi possível confirmar o número na lista. Atualize os canais antes de autorizar novamente.");
            }
          } catch (signupError) {
            setError(signupError instanceof Error ? signupError.message : "Falha ao concluir a conexão oficial.");
          } finally {
            finishLogin();
          }
        })();
      }, {
        config_id: config.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: 2 },
      });
    } catch (signupError) {
      setError(signupError instanceof Error ? signupError.message : "Falha ao iniciar conexão oficial.");
      setEmbeddedSignupLoading(false);
    }
  }

  async function disconnectManagedChannel() {
    if (!tenant?.tenantId || !selectedChannel?.id || !canManage || selectedType === "whatsapp" || operationBusy) return;
    if (!window.confirm(
      `Desconectar ${selectedChannel.displayName || selectedDefinition.label}? O uso deste canal na Cyprian fica pausado, e o cadastro permanece na lista para reconectar.`
    )) return;
    setDisconnecting(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        channelId: selectedChannel.id,
        type: selectedType,
        provider: selectedChannel.provider || selectedDefinition.provider,
        displayName: selectedChannel.displayName || selectedDefinition.label,
        externalAccountId: selectedChannel.externalAccountId || "",
        status: "inactive",
        connectionStatus: "revoked",
        metadata: {
          ...(selectedChannel.metadata || {}),
          disconnectedAt: new Date().toISOString(),
        },
      };
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Falha ao desconectar canal.");
        return;
      }
      setNotice(`${selectedDefinition.label} desconectado com sucesso.`);
      await refreshChannels();
    } catch {
      setError("Falha ao desconectar canal.");
    } finally {
      setDisconnecting(false);
    }
  }

  async function deleteSelectedChannel() {
    if (!tenant?.tenantId || !selectedChannel?.id || !canManage || operationBusy) return;
    if (selectedChannel.source === "agency_env") {
      setError("Este numero virtual da Cyprian nao pode ser excluido por aqui.");
      return;
    }

    const label = selectedChannel.displayName || selectedDefinition.label || "canal";
    const confirmed = window.confirm(`Remover ${label} da lista? O cadastro do canal é excluído. O histórico de conversas existente permanece armazenado.`);
    if (!confirmed) return;

    setDeletingChannel(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: selectedChannel.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Falha ao excluir canal.");
        return;
      }

      setWhatsAppSession(null);
      showChannel(null, "", true);
      setNotice(`${label} removido da lista.`);
      await refreshChannels();
    } catch {
      setError("Falha ao excluir canal.");
    } finally {
      setDeletingChannel(false);
    }
  }

  async function testManagedChannelConnection() {
    if (!tenant?.tenantId || !canManage || !selectedChannel?.id || operationBusy || testingConnection) return;
    const id = selectedChannel.id;
    const target = selectionKey;
    setTestingConnection(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels/health`, { signal: AbortSignal.timeout(20000) });
      const data = (await res.json()) as {
        error?: string;
        items?: Array<{ channelId: string; type: string; ok: boolean; status: string; reason?: string }>;
      };
      if (activeSelection.current !== target) return;
      if (!res.ok) {
        setError(data.error || "Falha ao testar conexao.");
        return;
      }
      const item = (data.items || []).find((entry) => entry.channelId === id);
      if (!item) {
        setNotice("Sem diagnostico para este conector ainda.");
      } else if (selectedChannel.provider === "meta_whatsapp" && item.ok) {
        setNotice("Autorização da Meta válida. Para testar as mensagens, envie uma de outro número e responda em Conversas.");
      } else if (selectedChannel.provider === "meta_whatsapp" && item.status === "webhook_pending") {
        setNotice(item.reason || "A autorização está válida. Confira a entrada de mensagens.");
      } else if (item.ok) {
        setNotice(`${selectedChannel.displayName || selectedDefinition.label}: ${connectionStatusLabel(item.status)}.`);
      } else {
        setError(item.reason || `Conexao com problema (${connectionStatusLabel(item.status)}).`);
      }
      await refreshChannels();
    } catch {
      if (activeSelection.current === target) setError("Não foi possível testar a conexão. Tente novamente.");
    } finally {
      setTestingConnection(false);
    }
  }

  async function repairConnections() {
    if (!tenant?.tenantId || !canManage || repairingConnections) return;
    if (!window.confirm("Tentar reparar as conexões da empresa? A Cyprian vai verificar os serviços cadastrados e tentar renovar os vínculos disponíveis.")) return;
    setRepairingConnections(true);
    setError(null);
    setNotice(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/channels/health?attemptRepair=1`, { signal: AbortSignal.timeout(25000) });
      if (!response.ok) {
        setError("Não foi possível concluir a revisão das conexões.");
        return;
      }
      setNotice("Revisão concluída. Consulte a situação de cada conta na lista.");
      await refreshChannels();
    } catch {
      setError("Não foi possível confirmar o reparo. Confira os canais antes de tentar novamente.");
    } finally {
      setRepairingConnections(false);
    }
  }

  async function checkWhatsAppSession(action: "status" | "qr") {
    if (!tenant?.tenantId || !canManage || !selectedChannel?.id || selectedType !== "whatsapp" ||
        operationBusy || checkingWhatsAppSession) return;
    const { tenantId } = tenant;
    const { id: channelId } = selectedChannel;
    const target = selectionKey;
    setCheckingWhatsAppSession(true);
    setWhatsAppSession(null);
    setError(null);
    setNotice(null);

    try {
      const res = await authedFetch(
        `/api/tenant/${tenantId}/channels/${encodeURIComponent(channelId)}/whatsapp-session?action=${action}`,
        { signal: AbortSignal.timeout(22000) },
      );
      const data: unknown = await res.json().catch(() => undefined);
      const feedback = whatsappSessionFeedback(action, { ok: res.ok, data });
      if (activeSelection.current !== target) return;
      setWhatsAppSession({ tenantId, channelId, feedback, imageState: "loading",
        expiresAt: feedback.qr ? Date.now() + QR_DISPLAY_LIMIT_MS : undefined });
      if (res.ok || (action === "status" && [409, 503].includes(res.status))) await refreshChannels();
    } catch {
      if (activeSelection.current === target) setWhatsAppSession({ tenantId, channelId, feedback: whatsappSessionFeedback(action, { ok: false }),
        imageState: "loading" });
    } finally {
      setCheckingWhatsAppSession(false);
    }
  }

  function updateWhatsAppQrImage(session: NonNullable<typeof whatsAppSession>, imageState: "ready" | "failed") {
    setWhatsAppSession((current) => current?.feedback === session.feedback
      ? { ...current, imageState } : current);
  }

  function dismissPendingSelection() {
    const url = new URL(window.location.href);
    if (url.pathname !== COMPANY_CHANNELS_PATH || url.searchParams.get("tenantId") !== tenant?.tenantId ||
      url.searchParams.get("pendingId") !== requestedPendingId) return false;
    url.searchParams.delete("pendingId");
    window.history.replaceState(null, "", url);
    setPendingSelection(null);
    setPendingOptionId("");
    setPendingError(null);
    setLoadingPending(false);
    return true;
  }

  async function completePendingSelectionFlow() {
    if (!canManage || !pendingSelection || pendingSelection.pendingId !== requestedPendingId ||
      !pendingSelection.options.some(option => option.id === pendingOptionId) || providerOperation.current) return;
    const { pendingId, channelType: type } = pendingSelection;
    const openedFrom = window.location.href;
    providerOperation.current = true;
    setCompletingPending(true);
    setError(null);
    setNotice(null);
    try {
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; channelId?: string; warning?: string }>(signal =>
        authedFetch(`/api/integrations/pending/${encodeURIComponent(pendingId)}/complete`, {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selectionId: pendingOptionId }),
        }), 20_000);
      if (window.location.href !== openedFrom) return;
      if ([403, 404, 410].includes(response.status)) {
        setPendingSelection(null);
        setPendingError({ text: "Esta autorização expirou ou já foi usada. Confira a lista de canais antes de repetir.", retry: false });
        return;
      }
      const channelId = commercialRecordId(payload?.channelId);
      if (!response.ok || payload?.ok !== true || !channelId) throw new Error("Unconfirmed channel");
      if (!dismissPendingSelection()) return;
      setLoading(true);
      showChannel(type, channelId, true);
      const nextLocation = window.location.href;
      const fresh = await refreshChannels();
      if (window.location.href !== nextLocation) return;
      if (fresh?.some(item => item.id === channelId && item.type === type)) {
        setNotice(payload.warning || "Conta vinculada. Confira a situação do canal para saber o que já está disponível.");
      } else {
        setNotice("O vínculo foi salvo. Atualize a lista para conferir a situação da conta.");
      }
    } catch {
      if (window.location.href === openedFrom) {
        setPendingOptionId("");
        setPendingSelection(null);
        setPendingError({ text: "Não foi possível confirmar o vínculo. Consulte novamente a autorização ou confira a lista de canais antes de repetir.", retry: true });
      }
    } finally {
      providerOperation.current = false;
      setCompletingPending(false);
    }
  }

  async function onSubmitWhatsApp(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canManage || selectionPending || directoryError || operationBusy) return;

    setSaving(true);
    setError(null);
    setNotice(null);

    try {
      const isOfficial = whatsAppForm.provider === "meta_whatsapp";
      const sameProvider = selectedChannel?.provider === whatsAppForm.provider;
      const hasAccessToken = Boolean(whatsAppForm.accessToken.trim() || (sameProvider && selectedChannel?.hasAccessToken));
      if (isOfficial && (!whatsAppForm.phoneNumberId.trim() || !whatsAppForm.wabaId.trim() || !hasAccessToken)) {
        setError("No modo oficial, informe o ID do número, o ID da conta WhatsApp e a credencial de acesso.");
        return;
      }
      if (isOfficial && channels.some(item => item.type === "whatsapp" &&
        item.id !== selectedChannel?.id && item.phoneNumberId === whatsAppForm.phoneNumberId.trim())) {
        setError("Este número já está cadastrado. Abra a conta correspondente na lista para alterá-la.");
        return;
      }
      if (
        !isOfficial &&
        !(whatsAppForm.provider === "evolution" && managedEvolutionConfigured) &&
        (!whatsAppForm.gatewayEndpoint.trim() || !hasAccessToken)
      ) {
        setError(whatsAppForm.provider === "evolution"
          ? "Informe a URL da Evolution API e a API key."
          : "Informe a URL do provedor e a credencial de acesso.");
        return;
      }

      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: selectedChannel?.id || undefined,
          type: "whatsapp",
          provider: whatsAppForm.provider,
          displayName: whatsAppForm.displayName,
          phoneNumber: whatsAppForm.phoneNumber,
          phoneNumberId: whatsAppForm.phoneNumberId,
          wabaId: whatsAppForm.wabaId,
          accessToken: whatsAppForm.accessToken,
          status: whatsAppForm.status,
          channelScope: whatsAppForm.channelScope,
          ownerUserId: whatsAppForm.channelScope === "personal" ? whatsAppForm.ownerUserId : undefined,
          distributionEnabled: whatsAppForm.channelScope === "shared" && whatsAppForm.distributionEnabled,
          metadata: {
            gatewayEndpoint: whatsAppForm.gatewayEndpoint,
            wabaId: whatsAppForm.wabaId,
            whatsappBusinessAccountId: whatsAppForm.wabaId,
            sessionStatusEndpoint: whatsAppForm.sessionStatusEndpoint,
            qrCodeEndpoint: whatsAppForm.qrCodeEndpoint,
            callEndpoint: whatsAppForm.callEndpoint,
            sessionId: whatsAppForm.sessionId,
            verifyToken: whatsAppForm.verifyToken,
            appSecret: whatsAppForm.appSecret,
          },
        }),
      });
      const data = (await res.json()) as { error?: string; channelId?: string };
      if (!res.ok) {
        setError(data.error || "Falha ao salvar canal WhatsApp.");
        return;
      }

      setWhatsAppForm((current) => ({
        ...current,
        channelId: data.channelId || current.channelId,
        accessToken: "",
        verifyToken: "",
        appSecret: "",
      }));
      setNotice("Canal WhatsApp salvo com sucesso.");
      await refreshChannels();
      if (data.channelId) showChannel("whatsapp", data.channelId, true);
    } catch {
      setError("Falha ao salvar configuracao do canal.");
    } finally {
      setSaving(false);
    }
  }

  async function onSubmitGeneric(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canManage || selectionPending || directoryError || operationBusy) return;
    if (!selectedChannel && channels.some(item => item.type === selectedType)) {
      setError("Este serviço já tem uma conta cadastrada. Abra o cadastro na lista para fazer alterações.");
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);

    try {
      const metadata: Record<string, string> = {
        ...(selectedChannel?.metadata || {}),
        ...(selectedDefinition.metadataKey && genericForm.metadataValue
          ? { [selectedDefinition.metadataKey]: genericForm.metadataValue }
          : {}),
      };
      if (selectedDefinition.type === "meta_ads") {
        metadata.pixelId = genericForm.pixelId;
        metadata.testEventCode = genericForm.testEventCode;
      }
      if (selectedDefinition.type === "google_ads") {
        metadata.leadConversionActionId = genericForm.leadConversionActionId;
        metadata.qualifiedConversionActionId = genericForm.qualifiedConversionActionId;
        metadata.meetingConversionActionId = genericForm.meetingConversionActionId;
        metadata.meetingCompletedConversionActionId = genericForm.meetingCompletedConversionActionId;
        metadata.saleConversionActionId = genericForm.saleConversionActionId;
      }

      const body = {
        channelId: selectedChannel?.id || undefined,
        type: selectedDefinition.type,
        provider: selectedDefinition.provider,
        displayName: genericForm.displayName,
        externalAccountId: genericForm.externalAccountId,
        status: genericForm.status,
        metadata,
        ...(selectedDefinition.secondaryKey === "pageId"
          ? { pageId: genericForm.secondaryValue }
          : { username: genericForm.secondaryValue }),
      };

      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { error?: string; channelId?: string };
      if (!res.ok) {
        setError(data.error || "Falha ao salvar conector.");
        return;
      }

      setNotice(`${selectedDefinition.label} salvo com sucesso.`);
      await refreshChannels();
      if (data.channelId) showChannel(selectedType, data.channelId, true);
    } catch {
      setError("Falha ao salvar conector.");
    } finally {
      setSaving(false);
    }
  }

  const providerOptions = (
    <fieldset className={styles.methods}>
      <legend>Método de conexão</legend>
      {WHATSAPP_PROVIDER_OPTIONS.map(option => (
        <label key={option.value}>
          <input type="radio" name="whatsapp-provider" checked={whatsAppForm.provider === option.value}
            disabled={!canManage || operationBusy}
            onChange={() => {
              setWhatsAppForm(current => ({ ...current, provider: option.value }));
              setShowManualWhatsAppSetup(option.value !== "meta_whatsapp");
            }} />
          <span><strong>{option.label}</strong><small>{option.description}</small></span>
        </label>
      ))}
    </fieldset>
  );

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        {returnToConversation ? <Link href={returnToConversation} className={styles.textAction}>
          <ArrowLeft size={16} aria-hidden="true" /> {commercialRecordId(searchParams.get("returnChatId")) ? "Voltar à conversa" : "Voltar a Conversas"}
        </Link> : null}
        <h1>Canais da empresa</h1>
      </header>
      {error || authorizationError ? <p className={styles.error} role="alert">{error || authorizationError}</p> : null}
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
      {requestedPendingId && canManage ? (
        <section className={styles.providerSelection} aria-labelledby="channel-provider-selection">
          <h2 id="channel-provider-selection" tabIndex={-1}>Escolha a conta para vincular</h2>
          {loadingPending || (!pendingError && pendingSelection?.pendingId !== requestedPendingId) ?
            <p className={styles.providerDescription} role="status">Buscando as contas autorizadas…</p> : null}
          {pendingError ? <p className={styles.error} role="alert">{pendingError.text}</p> : null}
          {!pendingError && pendingSelection?.pendingId === requestedPendingId ? (
            <fieldset className={styles.methods} disabled={completingPending}>
              <legend>Contas de {CONNECTORS.find(connector => connector.type === pendingSelection.channelType)?.label || "atendimento"}</legend>
              {pendingSelection.options.map(option => (
                <label key={option.id}>
                  <input type="radio" name="provider-account" value={option.id} checked={pendingOptionId === option.id}
                    onChange={() => setPendingOptionId(option.id)} />
                  <span><strong>{option.label}</strong><small>{option.description || option.id}</small></span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <div className={styles.actions}>
            {pendingSelection?.pendingId === requestedPendingId && !pendingError ? <button type="button" className={styles.primary}
              disabled={!pendingOptionId || completingPending} onClick={() => void completePendingSelectionFlow()}>
              {completingPending ? "Vinculando…" : "Vincular conta selecionada"}
            </button> : null}
            {pendingError?.retry ? <button type="button" className={styles.primary} onClick={() => setPendingAttempt(attempt => attempt + 1)}>
              Consultar autorização
            </button> : null}
            <button type="button" className={styles.secondary} disabled={completingPending} onClick={() => {
              if (!dismissPendingSelection()) return;
              if (pendingError) {
                showChannel(null, "", true);
                setLoading(true);
                void refreshChannels();
              }
              window.requestAnimationFrame(() => (document.getElementById("channel-detail-title") || document.getElementById("channel-list-title"))?.focus());
            }}>{pendingError ? "Conferir lista de canais" : "Cancelar seleção"}</button>
          </div>
        </section>
      ) : null}
      {!requestedPendingId && requestedChannelId && !editorOpen && !loading && !directoryError ? (
        <p className={styles.notice} role="status">O canal solicitado está indisponível. Escolha uma conta da empresa.</p>
      ) : null}
      {!requestedPendingId ? <div className={styles.workspace} data-editor={editorOpen || undefined}>
        <ChannelDirectory accounts={channels} connectors={CONNECTORS} loading={loading} unavailable={directoryError}
          selectedId={requestedChannelId || ""} newType={newType || null} expanded={editorOpen} canManage={canManage} busy={operationBusy}
          onOpen={openChannel} onRetry={() => { setLoading(true); void refreshChannels(); }} />
        {editorOpen ? <section className={`${styles.editor} settings-channels-refined`} aria-labelledby="channel-detail-title">
          <button className={styles.textAction} type="button" onClick={closeEditor} disabled={operationBusy}>
            <ArrowLeft size={16} aria-hidden="true" /> Lista de canais
          </button>
          <header className={styles.editorHeader}>
            <BrandIcon id={selectedDefinition.brand} size="md" />
            <div>
              <h2 id="channel-detail-title" tabIndex={-1}>
                {selectedChannel?.displayName || (selectedChannel ? selectedDefinition.label : `Adicionar ${selectedDefinition.label}`)}
              </h2>
              {selectedChannel ? <p>{selectedChannel.phoneNumber || selectedChannel.username || selectedChannel.externalAccountId || selectedDefinition.label}</p>
                : <p>{selectedDefinition.description}</p>}
            </div>
            {selectedCondition ? <StateBadge {...selectedCondition} /> : null}
          </header>
          {canManage && tenant?.tenantId && selectedChannel?.id && selectedChannel.source !== "agency_env" &&
            ["whatsapp", "instagram", "messenger"].includes(selectedChannel.type || "") && (
              <Link href={supportChannelHelpHref(tenant.tenantId, selectedChannel.id)} className={styles.textAction}>
                <CircleHelp size={16} aria-hidden="true" /> Pedir ajuda com esta conexão
              </Link>
            )}
          {directoryError ? <p className={styles.notice}>Atualize a lista antes de alterar esta conta.</p>
            : selectedChannel?.source === "agency_env" ? (
            <p className={styles.notice}>Este número é gerenciado pela Cyprian. As alterações ficam disponíveis na conta que autorizou a conexão.</p>
          ) : selectionPending || loading ? <p className={styles.notice} role="status">Abrindo o canal…</p>
            : selectedType === "whatsapp" ? (
            <form onSubmit={onSubmitWhatsApp} className="mt-4 space-y-3">
              {!selectedChannel ? providerOptions : null}
              {whatsAppForm.provider === "meta_whatsapp" && !showManualWhatsAppSetup ? (
                <section className={styles.session} aria-labelledby="official-whatsapp-title">
                  <h3 id="official-whatsapp-title">Conexão oficial pela Meta</h3>
                  {officialWhatsAppConfigured === false
                    ? <p>A conexão automática pela Meta está indisponível. {canManage ? "Use a configuração manual se já tiver as credenciais, ou abra a Ajuda." : "Fale com quem administra os canais da empresa."}</p>
                    : <p>Ao entrar na Meta, escolha sua conta do WhatsApp Business e confirme o número que quer usar na Cyprian.</p>}
                  <div className={styles.actions}>
                    <button
                      type="button"
                      onClick={() => void startWhatsAppEmbeddedSignup()}
                      disabled={!canManage || operationBusy || officialWhatsAppConfigured === false}
                      className={styles.primary}
                    >
                      {embeddedSignupLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                      {selectedChannel?.provider === "meta_whatsapp" ? "Reconectar com a Meta" : "Conectar com a Meta"}
                    </button>
                    <button type="button" onClick={() => setShowManualWhatsAppSetup(true)} disabled={operationBusy} className={styles.secondary}>
                      Configuração manual
                    </button>
                  </div>
                </section>
              ) : null}
              {selectedChannel?.id && selectedChannel.provider !== "meta_whatsapp" ? (
                <section className={styles.session} aria-labelledby="whatsapp-pairing-title">
                  <h3 id="whatsapp-pairing-title">{needsPairing ? "Pareamento deste número" : "Conexão deste número"}</h3>
                  {needsPairing ? <p>No WhatsApp do número escolhido, abra Aparelhos conectados e toque em Conectar aparelho. Se estiver usando o mesmo celular, abra a Cyprian em outro aparelho para mostrar o QR Code.</p> : null}
                  <div className={styles.actions}>
                    <button type="button" className={needsPairing ? styles.primary : styles.secondary} onClick={() => void checkWhatsAppSession("qr")}
                      disabled={!canManage || checkingWhatsAppSession || operationBusy}>
                      {whatsAppSession?.feedback.label === "QR expirado" ? "Gerar outro QR Code" : "Gerar QR Code"}
                    </button>
                    <button type="button" className={needsPairing ? styles.secondary : styles.primary} onClick={() => void checkWhatsAppSession("status")}
                      disabled={!canManage || checkingWhatsAppSession || operationBusy}>Verificar conexão</button>
                  </div>
                  {checkingWhatsAppSession ? <p role="status">Consultando a sessão…</p> : null}
                  {whatsAppSession && whatsAppSession.tenantId === tenant?.tenantId && whatsAppSession.channelId === selectedChannel.id ? (
                    <>
                      <div role="status">
                        <StateBadge label={whatsAppSession.feedback.label} tone={whatsAppSession.feedback.tone} />
                        {whatsAppSession.feedback.message ? <p>{whatsAppSession.feedback.message}</p> : null}
                        {whatsAppSession.feedback.qr?.kind === "image" ? <p>{
                          whatsAppSession.imageState === "ready" ? "Depois de escanear, clique em Verificar conexão."
                            : whatsAppSession.imageState === "failed" ? "A imagem não carregou. Gere outro QR Code."
                            : "Carregando imagem…"
                        }</p> : null}
                      </div>
                      {whatsAppSession.feedback.qr?.kind === "image" && whatsAppSession.imageState !== "failed" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img className={styles.qr} src={whatsAppSession.feedback.qr.value} alt="QR Code do WhatsApp"
                          onLoad={() => updateWhatsAppQrImage(whatsAppSession, "ready")}
                          onError={() => updateWhatsAppQrImage(whatsAppSession, "failed")} />
                      ) : whatsAppSession.feedback.qr?.kind === "text" ? (
                        <pre className={styles.qrText}>{whatsAppSession.feedback.qr.value}</pre>
                      ) : null}
                    </>
                  ) : null}
                </section>
              ) : null}
              {selectedChannel ? <>
                <ConnectorDiagnostics
                  title="Diagnóstico do WhatsApp"
                  rows={selectedReadinessRows}
                  summary={selectedPlaybook.summary}
                  links={selectedPlaybook.links}
                />
                {tenant?.tenantId && selectedChannel.id && canManage && hasCapability("respond_inbox") &&
                  hasModule("inbox") && hasModule("whatsapp") && selectedChannel.canTestDelivery && (
                    <WhatsAppDeliveryCheck key={selectedChannel.id} tenantId={tenant.tenantId} channelId={selectedChannel.id}
                      initiallyOpen={openDeliveryTest && requestedChannelId === selectedChannel.id} />
                  )}
                <details className={styles.advanced}>
                  <summary>Alterar método de conexão</summary>
                  <div className="pt-2">{providerOptions}</div>
                </details>
              </> : null}
              {(whatsAppForm.provider !== "meta_whatsapp" || showManualWhatsAppSetup) ? (
                <details className={styles.advanced} open={!selectedChannel || showManualWhatsAppSetup || undefined}>
                  <summary>Dados do número e configurações avançadas</summary>
                  <div className="space-y-3 pt-2">
                  {whatsAppForm.provider === "meta_whatsapp" ? (
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-bold text-[var(--cliente-card-text)]">Configuração manual avançada</p>
                        <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Use apenas se o suporte Cyprian tiver fornecido os dados. Eles não são necessários na conexão por login.</p>
                      </div>
                      <button type="button" onClick={() => setShowManualWhatsAppSetup(false)} className="text-xs font-semibold text-[var(--cliente-primary)]">Voltar ao login</button>
                    </div>
                  ) : null}
              <Field label="Nome do canal" value={whatsAppForm.displayName} onChange={(value) => setWhatsAppForm((current) => ({ ...current, displayName: value }))} placeholder="WhatsApp Comercial" disabled={!canManage} />
              <Field label="Número" value={whatsAppForm.phoneNumber} onChange={(value) => setWhatsAppForm((current) => ({ ...current, phoneNumber: value }))} placeholder="+55 11 99999-9999" disabled={!canManage} />
              <div className="grid gap-3 md:grid-cols-2">
                <label className="settings-channels-field block space-y-1">
                  <span className="text-xs uppercase tracking-[0.14em] text-white/55">Uso do numero</span>
                  <select
                    value={whatsAppForm.channelScope}
                    onChange={(event) => setWhatsAppForm((current) => ({
                      ...current,
                      channelScope: event.target.value === "personal" ? "personal" : "shared",
                      distributionEnabled: event.target.value !== "personal" && current.distributionEnabled,
                    }))}
                    disabled={!canManage}
                    className="settings-channels-select w-full rounded-xl border border-white/12 bg-black/30 px-3 py-2.5 text-sm text-white outline-none transition focus:border-[var(--cliente-border-strong)]"
                  >
                    <option value="shared">Numero oficial compartilhado</option>
                    <option value="personal">Numero pessoal de vendedor</option>
                  </select>
                </label>
                {whatsAppForm.channelScope === "personal" ? (
                  <label className="settings-channels-field block space-y-1">
                    <span className="text-xs uppercase tracking-[0.14em] text-white/55">Vendedor responsavel</span>
                    <select
                      value={whatsAppForm.ownerUserId}
                      onChange={(event) => setWhatsAppForm((current) => ({ ...current, ownerUserId: event.target.value }))}
                      required
                      disabled={!canManage}
                      className="settings-channels-select w-full rounded-xl border border-white/12 bg-black/30 px-3 py-2.5 text-sm text-white outline-none transition focus:border-[var(--cliente-border-strong)]"
                    >
                      <option value="">Selecione o vendedor</option>
                      {tenantUsers.map((seller) => (
                        <option key={seller.userId || seller.id} value={seller.userId || ""}>
                          {seller.name || seller.email || "Vendedor"}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm text-white/76">
                    <input
                      type="checkbox"
                      checked={whatsAppForm.distributionEnabled}
                      onChange={(event) => setWhatsAppForm((current) => ({ ...current, distributionEnabled: event.target.checked }))}
                      disabled={!canManage}
                      className="h-4 w-4 rounded border-white/20"
                    />
                    Distribuir novas conversas entre vendedores
                  </label>
                )}
              </div>
              {whatsAppForm.provider === "meta_whatsapp" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="ID do numero na Meta" value={whatsAppForm.phoneNumberId} onChange={(value) => setWhatsAppForm((current) => ({ ...current, phoneNumberId: value }))} placeholder="123456789012345" required disabled={!canManage} />
                  <Field label="ID da conta WhatsApp (WABA)" value={whatsAppForm.wabaId} onChange={(value) => setWhatsAppForm((current) => ({ ...current, wabaId: value }))} placeholder="1495967261502319" disabled={!canManage} />
                </div>
              ) : whatsAppForm.provider === "evolution" && managedEvolutionConfigured ? (
                <div className="rounded-2xl border border-emerald-300/20 bg-emerald-500/10 p-3 text-sm text-emerald-50/85">
                  Conexao por QR gerenciada pela Cyprian. Salve o canal e escaneie o codigo com seu WhatsApp.
                </div>
              ) : (
                <Field
                  label={whatsAppForm.provider === "evolution" ? "URL da Evolution API" : "URL de envio do provedor"}
                  value={whatsAppForm.gatewayEndpoint}
                  onChange={(value) => setWhatsAppForm((current) => ({ ...current, gatewayEndpoint: value }))}
                  placeholder={whatsAppForm.provider === "evolution" ? "https://evolution.suaempresa.com" : "https://seu-provedor.com/messages/send"}
                  required
                  disabled={!canManage}
                />
              )}
              {whatsAppForm.provider === "evolution" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="Identificacao deste numero" value={whatsAppForm.sessionId} onChange={(value) => setWhatsAppForm((current) => ({ ...current, sessionId: value }))} placeholder="whatsapp-savio" disabled={!canManage} />
                  <div className="rounded-2xl border border-emerald-300/20 bg-emerald-500/10 p-3 text-xs leading-5 text-emerald-50/80">
                    Depois de salvar, clique em Gerar QR. A Cyprian cria a instancia, configura os eventos e acompanha a conexao automaticamente.
                  </div>
                </div>
              ) : whatsAppForm.provider !== "meta_whatsapp" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="URL de status" value={whatsAppForm.sessionStatusEndpoint} onChange={(value) => setWhatsAppForm((current) => ({ ...current, sessionStatusEndpoint: value }))} placeholder="https://seu-provedor.com/session/status" disabled={!canManage} />
                  <Field label="URL do QR" value={whatsAppForm.qrCodeEndpoint} onChange={(value) => setWhatsAppForm((current) => ({ ...current, qrCodeEndpoint: value }))} placeholder="https://seu-provedor.com/session/qr" disabled={!canManage} />
                  <Field label="URL de ligacao" value={whatsAppForm.callEndpoint} onChange={(value) => setWhatsAppForm((current) => ({ ...current, callEndpoint: value }))} placeholder="https://seu-provedor.com/calls/start" disabled={!canManage} />
                  <Field label="ID da sessao" value={whatsAppForm.sessionId} onChange={(value) => setWhatsAppForm((current) => ({ ...current, sessionId: value }))} placeholder="comercial-01" disabled={!canManage} />
                </div>
              ) : null}
              {whatsAppForm.provider === "evolution" && managedEvolutionConfigured ? null : (
                <SelectField label="Status" value={whatsAppForm.status} onChange={(value) => setWhatsAppForm((current) => ({ ...current, status: value }))} disabled={!canManage} />
              )}
              {!(whatsAppForm.provider === "evolution" && managedEvolutionConfigured) ? (
                <SecretField label={whatsAppForm.provider === "meta_whatsapp" ? "Credencial de acesso" : whatsAppForm.provider === "evolution" ? "API key da Evolution" : "Credencial do provedor"} value={whatsAppForm.accessToken} onChange={(value) => setWhatsAppForm((current) => ({ ...current, accessToken: value }))} placeholder={whatsAppMasked.access || "credencial"} required={!selectedChannel?.hasAccessToken} disabled={!canManage} />
              ) : null}
              {whatsAppForm.provider === "meta_whatsapp" ? (
                <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3 text-xs leading-5 text-blue-900">
                  A Cyprian protege e configura automaticamente o token de verificação e o segredo do aplicativo. Nunca envie esses dados ao cliente.
                </div>
              ) : (
                <div className="rounded-2xl border border-emerald-300/20 bg-emerald-500/10 p-3 text-xs leading-5 text-emerald-50/80">
                  {whatsAppForm.provider === "evolution"
                    ? "Mensagens, midias, audios, respostas da IA e atendimento humano usarao esta mesma conexao."
                    : "A conexao externa precisa aceitar envio de mensagens pela Cyprian para manter Conversas e Assistente no mesmo fluxo."}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <SaveButton saving={saving} label={selectedChannel ? "Salvar número" : "Salvar e preparar pareamento"} disabled={!canManage} />
                {selectedChannel?.id && selectedChannel.source !== "agency_env" ? (
                  <button
                    type="button"
                    onClick={() => void deleteSelectedChannel()}
                    disabled={deletingChannel || !canManage}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-300/20 bg-rose-500/10 px-4 py-2 text-sm font-semibold text-rose-100 transition hover:bg-rose-500/15 disabled:opacity-60"
                  >
                    {deletingChannel ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    Remover da lista
                  </button>
                ) : null}
              </div>
                  </div>
                </details>
              ) : null}
              {selectedChannel?.provider === "meta_whatsapp" && <button type="button" className={styles.secondary}
                onClick={() => void testManagedChannelConnection()} disabled={!canManage || testingConnection || operationBusy}>
                {testingConnection ? "Verificando…" : "Verificar autorização"}
              </button>}
              <div className="flex flex-wrap gap-2">
                <Link
                  href={selectedChannel?.id ? `/cliente/painel/inbox?${new URLSearchParams({ tenantId: tenant?.tenantId || "", channelAccount: selectedChannel.id })}`
                    : "/cliente/painel/inbox?channel=whatsapp"}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08]"
                >
                  Abrir Conversas
                </Link>
                <Link
                  href="/cliente/painel/metricas"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08]"
                >
                  Ver métricas
                </Link>
              </div>
            </form>
          ) : (
            <form onSubmit={onSubmitGeneric} className="mt-4 space-y-3">
              <ConnectorDiagnostics
                title={`Diagnostico de ${selectedDefinition.label}`}
                rows={selectedReadinessRows}
                summary={selectedPlaybook.summary}
                links={selectedPlaybook.links}
              />
              <div className={styles.session}>
                <h3>Autorização da conta</h3>
                <p>Entre em {authorizationName} e selecione a conta desta empresa. Na volta, a Cyprian mostra o que o canal já pode fazer.</p>
                <div className={styles.actions}>
                  <button type="button" onClick={() => void startManagedConnect(authorizationProvider)} disabled={operationBusy || !canManage} className={styles.primary}>
                    {connecting ? <Loader2 size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Link2 size={16} aria-hidden="true" />}
                    {connecting ? `Abrindo ${authorizationName}…` : `${selectedChannel?.id ? "Reconectar" : "Conectar"} ${authorizationName}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void testManagedChannelConnection()}
                    disabled={testingConnection || operationBusy || !selectedChannel?.id || !canManage}
                    className={styles.secondary}
                  >
                    {testingConnection ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    Testar conexão
                  </button>
                  <button
                    type="button"
                    onClick={() => void disconnectManagedChannel()}
                    disabled={operationBusy || !selectedChannel?.id || !canManage}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-300/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-100 transition hover:bg-rose-500/20 disabled:opacity-60"
                  >
                    {disconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                    Desconectar
                  </button>
                </div>
              </div>
              <details className={styles.advanced}>
                <summary>Configuração manual e dados da conta</summary>
                <div className="space-y-3 pt-2">
              <Field label="Nome do conector" value={genericForm.displayName} onChange={(value) => setGenericForm((current) => ({ ...current, displayName: value }))} placeholder={selectedDefinition.label} required disabled={!canManage} />
              <Field label={selectedDefinition.primaryLabel} value={genericForm.externalAccountId} onChange={(value) => setGenericForm((current) => ({ ...current, externalAccountId: value }))} placeholder="ID externo do conector" required disabled={!canManage} />
              <Field label={selectedDefinition.secondaryLabel} value={genericForm.secondaryValue} onChange={(value) => setGenericForm((current) => ({ ...current, secondaryValue: value }))} placeholder="Referencia secundaria" disabled={!canManage} />
              {selectedDefinition.metadataKey ? (
                <Field label={selectedDefinition.metadataLabel || selectedDefinition.metadataKey} value={genericForm.metadataValue} onChange={(value) => setGenericForm((current) => ({ ...current, metadataValue: value }))} placeholder="Dado complementar" disabled={!canManage} />
              ) : null}
              {selectedDefinition.type === "meta_ads" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field
                    label="Meta Pixel ID"
                    value={genericForm.pixelId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, pixelId: value }))}
                    placeholder="123456789012345"
                    disabled={!canManage}
                  />
                  <Field
                    label="Test event code"
                    value={genericForm.testEventCode}
                    onChange={(value) => setGenericForm((current) => ({ ...current, testEventCode: value }))}
                    placeholder="TEST123"
                    disabled={!canManage}
                  />
                </div>
              ) : null}
              {selectedDefinition.type === "google_ads" ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field
                    label="Conversion: lead criado"
                    value={genericForm.leadConversionActionId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, leadConversionActionId: value }))}
                    placeholder="1234567890"
                    disabled={!canManage}
                  />
                  <Field
                    label="Conversion: lead qualificado"
                    value={genericForm.qualifiedConversionActionId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, qualifiedConversionActionId: value }))}
                    placeholder="1234567890"
                    disabled={!canManage}
                  />
                  <Field
                    label="Conversion: reuniao marcada"
                    value={genericForm.meetingConversionActionId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, meetingConversionActionId: value }))}
                    placeholder="1234567890"
                    disabled={!canManage}
                  />
                  <Field
                    label="Conversion: reuniao concluida"
                    value={genericForm.meetingCompletedConversionActionId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, meetingCompletedConversionActionId: value }))}
                    placeholder="1234567890"
                    disabled={!canManage}
                  />
                  <Field
                    label="Conversion: venda ganha"
                    value={genericForm.saleConversionActionId}
                    onChange={(value) => setGenericForm((current) => ({ ...current, saleConversionActionId: value }))}
                    placeholder="1234567890"
                    disabled={!canManage}
                  />
                </div>
              ) : null}
              <SelectField label="Status" value={genericForm.status} onChange={(value) => setGenericForm((current) => ({ ...current, status: value }))} disabled={!canManage} />

              {supportsMetaWebhook(selectedDefinition.type) ? (
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/58">
                  Eventos da Meta serao recebidos pela Cyprian automaticamente quando a conexao estiver pronta.
                </div>
              ) : null}
              {selectedDefinition.type === "google_ads" ? (
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/58">
                  A leitura de campanhas do Google Ads depende da conexao gerenciada da Cyprian estar ativa.
                </div>
              ) : null}

              {selectedChannel?.lastError ? (
                <div className="rounded-2xl border border-rose-300/20 bg-rose-500/10 p-3 text-xs text-rose-100">
                  Ultimo alerta da conexao: {selectedChannel.lastError}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <SaveButton saving={saving} label={`Salvar ${selectedDefinition.label}`} disabled={!canManage} />
                {selectedChannel?.id ? (
                  <button
                    type="button"
                    onClick={() => void deleteSelectedChannel()}
                    disabled={deletingChannel || !canManage}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-300/20 bg-rose-500/10 px-4 py-2 text-sm font-semibold text-rose-100 transition hover:bg-rose-500/15 disabled:opacity-60"
                  >
                    {deletingChannel ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    Remover da lista
                  </button>
                ) : null}
              </div>
                </div>
              </details>
              <div className="flex flex-wrap gap-2">
                {isAdsConnector ? (
                  <button
                    type="button"
                    onClick={() => void syncCampaignConnector()}
                    disabled={syncingCampaigns || !canManage || !selectedChannel?.id}
                    className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08] disabled:opacity-60"
                  >
                    {syncingCampaigns ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    Atualizar campanhas
                  </button>
                ) : null}
                <Link
                  href={isAdsConnector ? crmLeadsHref : `/cliente/painel/inbox?channel=${encodeURIComponent(selectedDefinition.type)}`}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08]"
                >
                  {isAdsConnector ? "Abrir leads no CRM" : "Abrir Conversas"}
                </Link>
                <Link
                  href="/cliente/painel/metricas"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08]"
                >
                  Ver métricas
                </Link>
              </div>
            </form>
          )}

        </section> : null}
      </div> : null}
      {!requestedPendingId && canManage && (!editorOpen || isAdsConnector) ? <details className={styles.advanced}>
        <summary>Conversões e diagnóstico dos anúncios</summary>
        <section className="settings-channels-refined">
          <ConversionHealthPanel health={conversionHealth} loading={checkingConversions} onRefresh={() => void checkConversionHealth()} />
        </section>
        <button type="button" className={styles.secondary} disabled={operationBusy}
          onClick={() => void repairConnections()}>{repairingConnections ? "Verificando…" : "Tentar reparar conexões da empresa"}</button>
      </details> : null}
    </div>
  );
}

function ConversionHealthPanel({
  health,
  loading,
  onRefresh,
}: {
  health: ConversionHealthResponse | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  const summary = health?.summary;
  const issues = health?.issues || [];
  const items = health?.items || [];

  return (
    <div className="settings-channels-health-panel mt-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <CardTitle
          title="Pixels e conversoes"
          subtitle="Valide se leads, reunioes e vendas estao voltando para Meta e Google Ads."
        />
        <div className="flex items-center gap-2">
          <StateBadge
            label={health?.ok ? "Sem bloqueios" : issues.length ? `${issues.length} alerta(s)` : "Nao validado"}
            tone={health?.ok ? "success" : issues.length ? "warning" : "neutral"}
          />
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08] disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Validar
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <MiniPanel title="Contas prontas" value={`${summary?.ready || 0}/${summary?.total || 0}`} />
        <MiniPanel title="Eventos enviados" value={String(summary?.processedRecent || 0)} />
        <MiniPanel title="Falhas recentes" value={String(summary?.failedRecent || 0)} />
      </div>

      {items.length ? (
        <div className="mt-4 space-y-2">
          {items.map((item) => (
            <div key={item.channelId} className="rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-white">{item.displayName}</p>
                  <p className="mt-1 text-xs text-white/46">
                    {item.configuredEvents.length} evento(s) configurado(s) / ultimo envio {formatDateTime(item.recent.lastEventAt)}
                  </p>
                </div>
                <StateBadge label={item.ready ? "Pronto" : "Pendente"} tone={item.ready ? "success" : "warning"} />
              </div>
              {item.issues.length ? (
                <p className="mt-2 text-xs text-amber-100/80">{item.issues.join(" ")}</p>
              ) : (
                <p className="mt-2 text-xs text-white/50">
                  Processados {item.recent.processed} de {item.recent.total}; falhas {item.recent.failed}.
                </p>
              )}
              {item.recent.lastError ? (
                <p className="mt-2 text-xs text-rose-100/80">Ultimo alerta: {item.recent.lastError}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-sm text-white/52">Conecte Meta Ads ou Google Ads para validar o retorno de dados das campanhas.</p>
      )}
    </div>
  );
}

function MiniPanel({ title, value }: { title: string; value: string }) {
  return (
    <div className="settings-channels-mini-panel rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[11px] uppercase tracking-[0.14em] text-white/45">{title}</p>
      <p className="mt-2 text-sm text-white/68">{value}</p>
    </div>
  );
}

type ConnectorReadinessRow = {
  label: string;
  value: string;
  tone: "neutral" | "success" | "warning" | "danger" | "info";
};

function ConnectorDiagnostics({
  title,
  rows,
  summary,
  links,
}: {
  title: string;
  rows: ConnectorReadinessRow[];
  summary: string;
  links: Array<{ href: string; label: string }>;
}) {
  return (
    <details className="settings-connector-diagnostics group rounded-2xl border border-white/10 bg-white/[0.03]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold">
        <span className="inline-flex items-center gap-2">
          <Settings2 className="h-4 w-4" />
          Detalhes e diagnóstico
        </span>
        <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-white/10 p-3 lg:grid-cols-2">
        <ConnectorReadiness title={title} rows={rows} />
        <ConnectorGuidance summary={summary} links={links} />
      </div>
    </details>
  );
}

function ConnectorReadiness({
  title,
  rows,
}: {
  title: string;
  rows: ConnectorReadinessRow[];
}) {
  return (
    <div className="settings-channels-readiness rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[11px] uppercase tracking-[0.14em] text-white/45">{title}</p>
      <div className="mt-3 space-y-2">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-black/25 px-3 py-2">
            <span className="text-sm text-white/62">{row.label}</span>
            <StateBadge label={row.value} tone={row.tone} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ConnectorGuidance({
  summary,
  links,
}: {
  summary: string;
  links: Array<{ href: string; label: string }>;
}) {
  return (
    <div className="settings-channels-guidance rounded-2xl border border-white/10 bg-black/25 p-3">
      <p className="text-[11px] uppercase tracking-[0.14em] text-white/45">Playbook operacional</p>
      <p className="mt-2 text-sm leading-6 text-white/68">{summary}</p>
      {links.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {links.map((link) => (
            <Link
              key={`${link.href}-${link.label}`}
              href={link.href}
              className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.03] px-3 py-2 text-xs text-white/72 transition hover:bg-white/[0.08]"
            >
              {link.label}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SaveButton({ saving, label, disabled = false }: { saving: boolean; label: string; disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={saving || disabled}
      className="settings-channels-save inline-flex items-center gap-2 rounded-xl bg-[var(--cliente-accent)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--cliente-accent-strong)] disabled:opacity-60"
    >
      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
      {label}
    </button>
  );
}

function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="settings-channels-field block space-y-1">
      <span className="text-xs uppercase tracking-[0.14em] text-white/55">{props.label}</span>
      <input
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        required={props.required}
        disabled={props.disabled}
        className="settings-channels-input w-full rounded-xl border border-white/12 bg-black/30 px-3 py-2.5 text-sm text-white outline-none transition placeholder:text-white/35 focus:border-[var(--cliente-border-strong)] focus:bg-black/45"
      />
    </label>
  );
}

function SecretField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="settings-channels-field block space-y-1">
      <span className="text-xs uppercase tracking-[0.14em] text-white/55">{props.label}</span>
      <input
        type="password"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        required={props.required}
        disabled={props.disabled}
        className="settings-channels-input w-full rounded-xl border border-white/12 bg-black/30 px-3 py-2.5 text-sm text-white outline-none transition placeholder:text-white/35 focus:border-[var(--cliente-border-strong)] focus:bg-black/45"
      />
    </label>
  );
}

function SelectField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="settings-channels-field block space-y-1">
      <span className="text-xs uppercase tracking-[0.14em] text-white/55">{props.label}</span>
      <select
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        disabled={props.disabled}
        className="settings-channels-select w-full rounded-xl border border-white/12 bg-black/30 px-3 py-2.5 text-sm text-white outline-none transition focus:border-[var(--cliente-border-strong)] focus:bg-black/45"
      >
        <option value="draft">Rascunho</option>
        <option value="active">Ativo</option>
        <option value="inactive">Inativo</option>
        <option value="error">Erro</option>
      </select>
    </label>
  );
}

