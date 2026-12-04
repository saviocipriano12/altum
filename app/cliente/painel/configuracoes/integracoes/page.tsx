"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Clipboard,
  Loader2,
  Plug,
  RefreshCw,
  RotateCw,
  ShoppingBag,
  ShoppingCart,
  Store,
  Truck,
  Workflow,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { commerceConnectionState, normalizeShopifyStore } from "@/lib/shopify-connection";
import {
  BrandIcon,
  type BrandIconId,
  CardTitle,
  ClientActionButton,
  EmptyState,
  MetricCard,
  PanelCard,
  SectionHeader,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

const ECOMMERCE_PLATFORMS = [
  { id: "shopify", label: "Shopify", detail: "Produtos, pedidos e checkout", brand: "shopify" },
  { id: "nuvemshop", label: "Nuvemshop", detail: "Loja, catalogo e pedidos", brand: "nuvemshop" },
  { id: "woocommerce", label: "WooCommerce", detail: "WordPress + ecommerce", brand: "woocommerce" },
  { id: "vtex", label: "VTEX", detail: "Comercio enterprise", brand: "vtex" },
  { id: "tray", label: "Tray", detail: "Loja, pedidos e carrinhos", brand: "tray" },
  { id: "loja_integrada", label: "Loja Integrada", detail: "Catalogo e pedidos", brand: "loja_integrada" },
  { id: "checkout_externo", label: "Checkout externo", detail: "Yampi, Cartpanda, Appmax e outros", brand: "generic" },
] as const;

const CHANNEL_INTEGRATIONS: Array<{
  id: BrandIconId;
  title: string;
  detail: string;
  status: string;
}> = [
  { id: "whatsapp", title: "WhatsApp", detail: "Atendimento, mensagens, templates e contexto para a IA.", status: "Ativo em Canais" },
  { id: "instagram", title: "Instagram", detail: "DMs, comentarios, captacao social e automacoes.", status: "Ativo em Canais" },
  { id: "messenger", title: "Messenger", detail: "Conversas sociais conectadas ao atendimento.", status: "Ativo em Canais" },
  { id: "meta", title: "Meta Ads", detail: "Campanhas, origem e sinais de conversao.", status: "Ativo em Campanhas" },
  { id: "google", title: "Google Ads", detail: "Midia paga, busca e atribuicao comercial.", status: "Ativo em Campanhas" },
];

function platformMeta(provider: string) {
  return ECOMMERCE_PLATFORMS.find((platform) => platform.id === provider) || ECOMMERCE_PLATFORMS[0];
}

type EcommerceConnection = {
  id: string;
  provider: string;
  providerLabel: string;
  displayName: string;
  storeUrl: string;
  storeId: string;
  status: "draft" | "active" | "paused" | "error";
  connectionStatus: string;
  syncMode: string;
  connectionMode?: "api_and_webhook" | "webhook";
  hasApiCredentials?: boolean;
  oauthManaged?: boolean;
  realtime?: { requested: number; active: number; failed: number; provisionedAt: string | null };
  capabilities?: string[];
  webhookSecretMasked: string;
  lastEventAt: string | null;
  lastSyncAt?: string | null;
  lastError: string;
  productCount: number;
  orderCount: number;
  cartCount: number;
};

type EcommercePayload = {
  connections?: EcommerceConnection[];
  managedConnection?: { shopify?: boolean; nuvemshop?: boolean };
  summary?: {
    totalConnections?: number;
    activeConnections?: number;
    products?: number;
    orders?: number;
    abandonedCarts?: number;
    events?: number;
    pendingActions?: number;
  };
  recent?: {
    orders?: RecentItem[];
    carts?: RecentItem[];
    products?: RecentItem[];
    actions?: RecentItem[];
  };
  error?: string;
};

type RecentItem = {
  id: string;
  providerLabel?: string;
  type?: string;
  name?: string;
  detail?: string;
  status?: string;
  totalPrice?: number | null;
  currency?: string;
  leadId?: string;
};

type FormState = {
  provider: string;
  displayName: string;
  storeUrl: string;
  storeId: string;
  status: "draft" | "active";
  credentials: {
    accessToken: string;
    consumerKey: string;
    consumerSecret: string;
  };
};

type AutomationTemplate = {
  enabled: boolean;
  templateName: string;
  languageCode: string;
  params: string[];
};

type EcommerceAutomation = {
  autoSendEnabled: boolean;
  agent: {
    mode: "off" | "shadow" | "automatic";
    agentVersion: string;
    rolloutPercent: number;
    maxActionsPerRun: number;
    experiment: {
      enabled: boolean;
      challengerVersion: string;
      challengerPercent: number;
      autoRollback: boolean;
      minSampleSize: number;
      maxFailureRate: number;
      maxRelativeConversionDrop: number;
    };
  };
  purchaseConfirmation: AutomationTemplate;
  trackingAvailable: AutomationTemplate;
  abandonedCartRecovery: AutomationTemplate;
  postPurchaseUpsell: AutomationTemplate;
};

const EMPTY_FORM: FormState = {
  provider: "shopify",
  displayName: "",
  storeUrl: "",
  storeId: "",
  status: "active",
  credentials: { accessToken: "", consumerKey: "", consumerSecret: "" },
};

const DEFAULT_AUTOMATION: EcommerceAutomation = {
  autoSendEnabled: false,
  agent: {
    mode: "off",
    agentVersion: "ecommerce-v1",
    rolloutPercent: 0,
    maxActionsPerRun: 10,
    experiment: { enabled: false, challengerVersion: "", challengerPercent: 10, autoRollback: true, minSampleSize: 50, maxFailureRate: 0.15, maxRelativeConversionDrop: 0.25 },
  },
  purchaseConfirmation: { enabled: true, templateName: "compra_confirmada_altum", languageCode: "pt_BR", params: ["{{nome}}", "{{pedido}}"] },
  trackingAvailable: { enabled: true, templateName: "rastreio_disponivel_altum", languageCode: "pt_BR", params: ["{{nome}}", "{{pedido}}", "{{rastreio}}"] },
  abandonedCartRecovery: { enabled: true, templateName: "recuperar_carrinho_altum", languageCode: "pt_BR", params: ["{{nome}}", "{{produtos}}", "{{checkout_url}}"] },
  postPurchaseUpsell: { enabled: false, templateName: "pos_compra_altum", languageCode: "pt_BR", params: ["{{nome}}", "{{produtos}}", "{{oferta_recomendada}}"] },
};

function money(value: number | null | undefined, currency = "BRL") {
  if (typeof value !== "number") return "valor nao informado";
  return value.toLocaleString("pt-BR", { style: "currency", currency: currency || "BRL" });
}

function statusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (status === "active" || status === "receiving_events" || status === "connected") return "success";
  if (status === "syncing") return "info";
  if (status === "error" || status === "failed") return "danger";
  if (status === "paused" || status === "draft") return "warning";
  return "info";
}

export default function ClienteIntegracoesPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_channels");
  const canHandleActions = canManage || hasCapability("edit_leads");
  const [payload, setPayload] = useState<EcommercePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [connectingProvider, setConnectingProvider] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [shopifyConnectionId, setShopifyConnectionId] = useState("");
  const [automation, setAutomation] = useState<EcommerceAutomation>(DEFAULT_AUTOMATION);
  const [agentPerformance, setAgentPerformance] = useState<{
    champion?: { version: string; sent: number; failures: number; mature: number; conversions: number; revenue: number };
    challenger?: { version: string; sent: number; failures: number; mature: number; conversions: number; revenue: number };
    verdict?: { status: string; reason: string; relativeDrop: number };
  } | null>(null);
  const [freshSecrets, setFreshSecrets] = useState<Record<string, string>>({});

  const baseUrl = useMemo(() => (typeof window === "undefined" ? "" : window.location.origin), []);

  const load = useCallback(async () => {
    if (!tenant?.tenantId) return;
    setLoading(true);
    setError("");
    try {
      const [res, automationRes, performanceRes] = await Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/connections`),
        authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/automation`),
        authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/agent-performance`),
      ]);
      const data = (await res.json()) as EcommercePayload;
      const automationData = (await automationRes.json()) as { ecommerceAutomation?: EcommerceAutomation; error?: string };
      const performanceData = await performanceRes.json();
      if (!res.ok) throw new Error(data.error || "Falha ao carregar ecommerce.");
      if (!automationRes.ok) throw new Error(automationData.error || "Falha ao carregar automacoes ecommerce.");
      setPayload(data);
      setAutomation(automationData.ecommerceAutomation || DEFAULT_AUTOMATION);
      setAgentPerformance(performanceRes.ok ? performanceData : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar ecommerce.");
    } finally {
      setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("commerceResult");
    const provider = params.get("commerceProvider");
    const requestedShop = normalizeShopifyStore(params.get("shopifyShop"));
    if (requestedShop) setForm((current) => ({ ...current, provider: "shopify", storeId: requestedShop }));
    if (!result) return;
    const label = provider === "nuvemshop" ? "Nuvemshop" : "Shopify";
    if (result === "connected") setNotice(`${label} conectada e sincronizada com sucesso.`);
    else if (result === "connected_with_sync_warning") setNotice(`${label} autorizada. Alguns dados ou atualizações ainda estão pendentes. Confira a loja abaixo e use Sincronizar agora.`);
    else setError(params.get("commerceMessage") === "shopify_oauth_scopes_missing"
      ? "A Shopify não liberou todos os acessos necessários. Reconecte a loja e aprove as permissões solicitadas."
      : `Não foi possível concluir a conexão com ${label}. Confira a loja e tente novamente.`);
    params.delete("commerceResult");
    params.delete("commerceProvider");
    params.delete("commerceMessage");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  }, []);

  const connections = payload?.connections || [];
  const summary = payload?.summary || {};

  async function createConnection() {
    if (!tenant?.tenantId || !canManage) return;
    if (form.provider === "shopify" && shopifyConnectionId) {
      setError("Para completar este cadastro, use Conectar Shopify. Cancele a seleção antes de criar outra conexão manual.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/connections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = (await res.json()) as { error?: string; connectionId?: string; webhookSecret?: string; message?: string };
      if (!res.ok || !data.connectionId) throw new Error(data.error || "Falha ao criar conexao.");
      if (data.webhookSecret) setFreshSecrets((current) => ({ ...current, [data.connectionId as string]: data.webhookSecret as string }));
      setNotice(data.message || "Conexao ecommerce criada.");
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao criar conexao.");
    } finally {
      setSaving(false);
    }
  }

  async function connectManaged(provider: "shopify" | "nuvemshop", shopDomain?: string, connectionId?: string) {
    if (!tenant?.tenantId || !canManage) return;
    setConnectingProvider(provider);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/integrations/commerce/${provider}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant.tenantId,
          shopDomain: provider === "shopify" ? normalizeShopifyStore(shopDomain || form.storeId || form.storeUrl) : undefined,
          connectionId: provider === "shopify" ? connectionId || shopifyConnectionId || undefined : undefined,
          redirectPath: "/cliente/painel/configuracoes/integracoes",
        }),
      });
      const data = (await res.json()) as { authorizationUrl?: string; error?: string };
      if (!res.ok || !data.authorizationUrl) throw new Error(data.error || "Nao foi possivel abrir a autorizacao da loja.");
      window.location.assign(data.authorizationUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao iniciar conexao gerenciada.");
      setConnectingProvider("");
    }
  }

  function completeShopifyConnection(connection: EcommerceConnection) {
    const domain = normalizeShopifyStore(connection.storeId) || normalizeShopifyStore(connection.storeUrl);
    setShopifyConnectionId(connection.id);
    setForm({ ...EMPTY_FORM, displayName: connection.displayName, storeUrl: connection.storeUrl, storeId: domain });
    document.getElementById("connect-store")?.scrollIntoView({ behavior: "smooth", block: "center" });
    document.getElementById("shopify-store")?.focus();
  }

  async function updateConnection(connectionId: string, patch: Record<string, unknown>) {
    if (!tenant?.tenantId || !canManage) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/connections/${connectionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { error?: string; webhookSecret?: string };
      if (!res.ok) throw new Error(data.error || "Falha ao atualizar conexao.");
      if (data.webhookSecret) setFreshSecrets((current) => ({ ...current, [connectionId]: data.webhookSecret as string }));
      setNotice(patch.rotateWebhookSecret ? "Nova chave gerada. Use o valor exibido antes de sair da tela." : "Conexao atualizada.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar conexao.");
    } finally {
      setSaving(false);
    }
  }

  async function syncConnection(connectionId: string) {
    if (!tenant?.tenantId || !canManage) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/connections/${connectionId}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 20 }),
      });
      const data = (await res.json()) as { error?: string; processed?: number; summary?: { products?: number; orders?: number; carts?: number; warnings?: string[] } };
      if (!res.ok) throw new Error(data.error || "Falha ao sincronizar a loja.");
      const checkoutWarning = data.summary?.warnings?.includes("shopify_abandoned_checkouts_unavailable")
        ? " Pedidos e produtos foram atualizados; libere o acesso a checkouts abandonados na Shopify para sincronizar carrinhos."
        : "";
      setNotice(`${data.summary?.products || 0} produto(s), ${data.summary?.orders || 0} pedido(s) e ${data.summary?.carts || 0} carrinho(s) sincronizados.${checkoutWarning}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao sincronizar a loja.");
    } finally {
      setSaving(false);
    }
  }

  async function updateAction(actionId: string, status: "done" | "dismissed" | "pending") {
    if (!tenant?.tenantId || !canHandleActions) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/actions/${actionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Falha ao atualizar acao.");
      setNotice(status === "done" ? "Acao concluida." : status === "dismissed" ? "Acao ignorada." : "Acao reaberta.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar acao.");
    } finally {
      setSaving(false);
    }
  }

  async function saveAutomation(nextAutomation = automation) {
    if (!tenant?.tenantId || !canManage) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/automation`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ecommerceAutomation: nextAutomation }),
      });
      const data = (await res.json()) as { ecommerceAutomation?: EcommerceAutomation; error?: string };
      if (!res.ok) throw new Error(data.error || "Falha ao salvar automacoes.");
      setAutomation(data.ecommerceAutomation || nextAutomation);
      setNotice("Automacoes ecommerce salvas.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao salvar automacoes.");
    } finally {
      setSaving(false);
    }
  }

  async function processAutomation(dryRun = false) {
    if (!tenant?.tenantId || !canManage) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/actions/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10, dryRun }),
      });
      const data = (await res.json()) as { error?: string; processed?: number };
      if (!res.ok) throw new Error(data.error || "Falha ao processar automacoes.");
      setNotice(dryRun ? `${data.processed || 0} acao(oes) prontas para envio.` : `${data.processed || 0} acao(oes) processadas.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao processar automacoes.");
    } finally {
      setSaving(false);
    }
  }

  async function sendActionTemplate(actionId: string) {
    if (!tenant?.tenantId || !canHandleActions) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/actions/${actionId}/send-template`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markDone: true }),
      });
      const data = (await res.json()) as { error?: string; templateName?: string };
      if (!res.ok) throw new Error(data.error || "Falha ao enviar WhatsApp.");
      setNotice(`Template ${data.templateName || ""} enviado.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao enviar WhatsApp.");
    } finally {
      setSaving(false);
    }
  }

  function webhookUrl(connection: EcommerceConnection) {
    if (!tenant?.tenantId || !baseUrl) return "";
    const params = new URLSearchParams({ tenantId: tenant.tenantId, connectionId: connection.id });
    return `${baseUrl}/api/webhooks/ecommerce/${connection.provider}?${params.toString()}`;
  }

  async function copyText(value: string) {
    if (!value || typeof navigator === "undefined") return;
    await navigator.clipboard.writeText(value);
    setNotice("Copiado.");
  }

  return (
    <div className="client-daily-page space-y-5">
      <SectionHeader
        title="Integracoes nativas"
        subtitle="Conecte lojas, canais e anuncios para alimentar atendimento, vendas, campanhas, relatorios e IA."
        action={
          <Link
            href="/cliente/painel/configuracoes"
            className="inline-flex items-center gap-2 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)]"
          >
            <ArrowLeft className="h-4 w-4" />
            Configurar
          </Link>
        }
      />

      {error ? <div className="rounded-2xl border border-[var(--cliente-danger)]/25 bg-[var(--cliente-danger-soft)] px-4 py-3 text-sm text-[var(--cliente-danger)]">{error}</div> : null}
      {notice ? <div className="rounded-2xl border border-[var(--cliente-success)]/25 bg-[var(--cliente-success-soft)] px-4 py-3 text-sm text-[var(--cliente-success)]">{notice}</div> : null}

      <PanelCard tone="brand" className="overflow-hidden p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Motor conectado da operacao</p>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--cliente-card-text-muted)]">
              Canais, anuncios e lojas deixam de ser pecas soltas e passam a alimentar conversa, venda, acompanhamento e decisao.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(["whatsapp", "instagram", "messenger", "meta", "google", "shopify", "nuvemshop", "woocommerce"] as BrandIconId[]).map((brand) => (
              <BrandIcon key={brand} id={brand} size="md" />
            ))}
          </div>
        </div>
      </PanelCard>

      <PanelCard className="p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle
            title="Como os dados voltam para a venda"
            subtitle="O caminho ideal e simples: campanha traz o lead, conversa registra contexto, venda fecha e a Cyprian prepara o retorno para relatorios e campanhas."
          />
          <StateBadge label="trafego -> venda" tone="info" />
        </div>
        <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <DataLoopCard
            step="1"
            title="Campanha e origem"
            detail="Meta, Google, UTM e formularios ajudam a identificar de onde o lead veio."
            brand="meta"
          />
          <DataLoopCard
            step="2"
            title="Conversa com contexto"
            detail="Conversas e IA leem campanha, canal e oferta para responder com mais precisao."
            brand="whatsapp"
          />
          <DataLoopCard
            step="3"
            title="Venda registrada"
            detail="Proposta paga, financeiro e ecommerce alimentam o historico comercial."
            brand="altum"
          />
          <DataLoopCard
            step="4"
            title="Retorno para campanha"
            detail="Eventos de conversao ficam prontos para envio quando o conector esta ativo."
            brand="google"
          />
        </div>
      </PanelCard>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Lojas" value={String(summary.totalConnections || 0)} icon={ShoppingBag} trend={`${summary.activeConnections || 0} ativas`} tone="brand" />
        <MetricCard label="Produtos" value={String(summary.products || 0)} icon={Store} trend="usados pela IA no atendimento" tone="success" />
        <MetricCard label="Pedidos" value={String(summary.orders || 0)} icon={Truck} trend="compra, rastreio e pos-venda" tone="ai" />
        <MetricCard label="Acoes" value={String(summary.pendingActions || 0)} icon={Workflow} trend={`${summary.abandonedCarts || 0} carrinho(s) para recuperar`} tone="warning" />
      </section>

      <section className="grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
        <PanelCard className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div id="connect-store"><CardTitle title={shopifyConnectionId ? "Completar conexão da loja" : "Conectar loja"} subtitle="Autorize sua loja para acompanhar produtos, pedidos e clientes na Cyprian." /></div>
            <StateBadge label="loja" tone="info" />
          </div>

          <div className="mt-5 grid gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Plataforma</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {ECOMMERCE_PLATFORMS.map((platform) => {
                  const active = form.provider === platform.id;
                  return (
                    <button
                      key={platform.id}
                      type="button"
                      disabled={!canManage || saving}
                      onClick={() => { setShopifyConnectionId(""); setForm((current) => ({ ...current, provider: platform.id, credentials: { accessToken: "", consumerKey: "", consumerSecret: "" } })); }}
                      className={`flex items-center gap-3 rounded-2xl border px-3 py-3 text-left transition disabled:opacity-60 ${
                        active
                          ? "border-[var(--cliente-border-strong)] bg-[var(--cliente-primary-soft)] shadow-[0_14px_30px_-24px_var(--cliente-primary-glow)]"
                          : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
                      }`}
                    >
                      <BrandIcon id={platform.brand} size="sm" />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">{platform.label}</span>
                        <span className="mt-0.5 block truncate text-xs text-[var(--cliente-card-text-soft)]">{platform.detail}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            {form.provider === "shopify" ? (
              <div className="grid gap-3">
                <label className="grid gap-1.5 text-sm font-medium text-[var(--cliente-card-text)]" htmlFor="shopify-store">
                  Sua loja na Shopify
                  <input id="shopify-store" value={form.storeId} onChange={(event) => setForm((current) => ({ ...current, storeId: event.target.value }))}
                    disabled={!canManage || Boolean(connectingProvider)} placeholder="sua-loja.myshopify.com ou link do painel Shopify"
                    className="client-input rounded-2xl border px-3 py-2.5 text-sm outline-none" />
                </label>
                <p className="text-xs leading-5 text-[var(--cliente-card-text-soft)]">Cole o endereço do painel da sua loja. Você será levado à Shopify para aprovar o acesso.</p>
                {loading ? <p className="text-xs text-[var(--cliente-card-text-soft)]">Verificando disponibilidade da conexão…</p> : !payload?.managedConnection?.shopify ? (
                  <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    {payload ? "A conexão automática está em preparação pela Cyprian. Sua loja ainda não foi autorizada." : "Não foi possível verificar a conexão. Atualize a página ou solicite ajuda à Cyprian."}
                    <Link href="/contato" className="mt-2 block font-semibold underline">Solicitar ajuda para conectar</Link>
                  </div>
                ) : null}
                <ClientActionButton onClick={() => void connectManaged("shopify")}
                  disabled={!canManage || loading || !payload?.managedConnection?.shopify || Boolean(connectingProvider) || !normalizeShopifyStore(form.storeId)} tone="primary" className="w-full">
                  {connectingProvider === "shopify" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}
                  {connectingProvider === "shopify" ? "Abrindo Shopify…" : "Conectar Shopify"}
                </ClientActionButton>
                {form.storeId && !normalizeShopifyStore(form.storeId) ? <p role="alert" className="text-xs text-amber-700">Use o endereço .myshopify.com ou copie o link do painel admin.shopify.com/store/…</p> : null}
                {shopifyConnectionId ? <button type="button" onClick={() => { setShopifyConnectionId(""); setForm(EMPTY_FORM); }} className="text-left text-xs font-semibold text-[var(--cliente-primary)]">Cancelar e conectar outra loja</button> : null}
              </div>
            ) : null}
            <details key={form.provider} open={form.provider !== "shopify" ? true : undefined} className="rounded-2xl border border-[var(--cliente-border)] p-3">
              <summary className="cursor-pointer text-xs font-semibold text-[var(--cliente-card-text-muted)]">Avançado · configuração manual</summary>
              <div className="mt-3 grid gap-3">
            <label className="grid gap-1.5 text-sm font-medium text-[var(--cliente-card-text)]">
              Nome da loja
              <input
                value={form.displayName}
                onChange={(event) => setForm((current) => ({ ...current, displayName: event.target.value }))}
                disabled={!canManage || saving}
                placeholder="Loja principal"
                className="client-input rounded-2xl border px-3 py-2.5 text-sm outline-none"
              />
            </label>
            <label className="grid gap-1.5 text-sm font-medium text-[var(--cliente-card-text)]">
              URL da loja
              <input
                value={form.storeUrl}
                onChange={(event) => setForm((current) => ({ ...current, storeUrl: event.target.value }))}
                disabled={!canManage || saving}
                placeholder="https://minhaloja.com.br"
                className="client-input rounded-2xl border px-3 py-2.5 text-sm outline-none"
              />
            </label>
            <label className="grid gap-1.5 text-sm font-medium text-[var(--cliente-card-text)]">
              Identificador da loja
              <input
                value={form.storeId}
                onChange={(event) => setForm((current) => ({ ...current, storeId: event.target.value }))}
                disabled={!canManage || saving}
                placeholder={form.provider === "nuvemshop" ? "ID numérico da loja" : form.provider === "shopify" ? "sua-loja.myshopify.com" : "opcional"}
                className="client-input rounded-2xl border px-3 py-2.5 text-sm outline-none"
              />
            </label>
            {form.provider === "nuvemshop" && payload?.managedConnection?.nuvemshop ? (
              <div className="rounded-2xl border border-[var(--cliente-primary)]/20 bg-[var(--cliente-primary-soft)] p-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-[var(--cliente-card)] p-2 text-[var(--cliente-primary)] shadow-sm"><CheckCircle2 className="h-4 w-4" /></div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Conexão automática recomendada</p>
                    <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-muted)]">Autorize na plataforma. A Cyprian valida a conta, importa os primeiros dados e mantém a sincronização ativa.</p>
                  </div>
                </div>
                <ClientActionButton
                  onClick={() => void connectManaged("nuvemshop")}
                  disabled={!canManage || Boolean(connectingProvider)}
                  tone="primary"
                  className="mt-4 w-full"
                >
                  {connectingProvider === form.provider ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpRight className="h-4 w-4" />}
                  Autorizar com Nuvemshop
                </ClientActionButton>
              </div>
            ) : null}
            {form.provider === "shopify" || form.provider === "nuvemshop" ? (
              <details className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                <summary className="cursor-pointer list-none text-xs font-semibold text-[var(--cliente-card-text-muted)]">Conectar manualmente com token</summary>
                <div className="mt-3">
                  <SecretField
                    label={form.provider === "shopify" ? "Token da Admin API" : "Token de acesso OAuth"}
                    value={form.credentials.accessToken}
                    onChange={(value) => setForm((current) => ({ ...current, credentials: { ...current.credentials, accessToken: value } }))}
                    placeholder={form.provider === "shopify" ? "shpat_..." : "Token fornecido pela Nuvemshop"}
                    disabled={!canManage || saving}
                  />
                </div>
              </details>
            ) : null}
            {form.provider === "woocommerce" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <SecretField label="Consumer key" value={form.credentials.consumerKey} onChange={(value) => setForm((current) => ({ ...current, credentials: { ...current.credentials, consumerKey: value } }))} placeholder="ck_..." disabled={!canManage || saving} />
                <SecretField label="Consumer secret" value={form.credentials.consumerSecret} onChange={(value) => setForm((current) => ({ ...current, credentials: { ...current.credentials, consumerSecret: value } }))} placeholder="cs_..." disabled={!canManage || saving} />
              </div>
            ) : null}
            {!["shopify", "nuvemshop", "woocommerce"].includes(form.provider) ? (
              <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold leading-5 text-amber-800">{form.provider === "checkout_externo" ? "Use este conector quando a loja e o checkout forem plataformas diferentes. O checkout envia pedido, pagamento, itens e a atribuição recebida pela URL para a Cyprian por webhook assinado." : "Esta plataforma será conectada por webhook. A sincronização direta por API ainda não está disponível para este conector."}</p>
            ) : (
              <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold leading-5 text-emerald-800">Conexões por API são validadas, criptografadas e sincronizadas automaticamente.</p>
            )}
          </div>

          <ClientActionButton onClick={createConnection} disabled={!canManage || saving} tone="primary" className="mt-5 w-full">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plug className="h-4 w-4" />}
            Salvar conexão manual
          </ClientActionButton>
            </details>
          </div>
        </PanelCard>

        <PanelCard className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <CardTitle title="Lojas conectadas" subtitle="Produtos, pedidos e carrinhos recebidos aqui alimentam Produtos & Servicos, Conversas, Campanhas e Relatorios." />
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-hover)]"
            >
              <RefreshCw className="h-4 w-4" />
              Atualizar
            </button>
          </div>

          <div className="mt-5 space-y-3">
            {loading ? (
              <div className="flex min-h-[180px] items-center justify-center">
                <Loader2 className="h-7 w-7 animate-spin text-[var(--cliente-accent)]" />
              </div>
            ) : connections.length ? (
              connections.map((connection) => (
                <ConnectionCard
                  key={connection.id}
                  connection={connection}
                  webhookUrl={webhookUrl(connection)}
                  freshSecret={freshSecrets[connection.id] || ""}
                  canManage={canManage}
                  saving={saving}
                  onCopy={copyText}
                  onUpdate={updateConnection}
                  onSync={syncConnection}
                  onConnect={completeShopifyConnection}
                  connecting={Boolean(connectingProvider)}
                />
              ))
            ) : (
              <EmptyState title="Nenhuma loja conectada" description="Crie a primeira conexao para receber produtos, pedidos, rastreio e carrinhos abandonados." />
            )}
          </div>
        </PanelCard>
      </section>

      <PanelCard className="p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle title="Mensagens automaticas da loja" subtitle="Compra, rastreio, carrinho e pos-venda podem virar conversas comerciais no WhatsApp." />
          <div className="flex flex-wrap gap-2">
            <ClientActionButton onClick={() => void processAutomation(true)} disabled={!canManage || saving} tone="secondary">
              Simular pendentes
            </ClientActionButton>
            <ClientActionButton onClick={() => void processAutomation(false)} disabled={!canManage || saving || !automation.autoSendEnabled} tone="ai">
              Enviar pendentes
            </ClientActionButton>
            <ClientActionButton onClick={() => void saveAutomation()} disabled={!canManage || saving} tone="primary">
              Salvar
            </ClientActionButton>
          </div>
        </div>

        <div className="mt-5 grid gap-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 lg:grid-cols-[1.2fr_1fr_1fr]">
          <label>
            <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">Modo do agente ecommerce</span>
            <span className="mt-1 block text-xs leading-5 text-[var(--cliente-card-text-soft)]">Simulacao observa sem enviar. Automatico reage aos eventos reais da loja.</span>
            <select
              value={automation.agent.mode}
              disabled={!canManage || saving}
              onChange={(event) => {
                const mode = event.target.value as EcommerceAutomation["agent"]["mode"];
                setAutomation((current) => ({
                  ...current,
                  autoSendEnabled: mode === "automatic",
                  agent: { ...current.agent, mode, rolloutPercent: mode === "off" ? 0 : current.agent.rolloutPercent || 100 },
                }));
              }}
              className="mt-3 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-sm text-[var(--cliente-card-text)]"
            >
              <option value="off">Desligado</option>
              <option value="shadow">Simulacao segura</option>
              <option value="automatic">Automatico</option>
            </select>
          </label>
          <label>
            <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">Clientes liberados</span>
            <span className="mt-1 block text-xs leading-5 text-[var(--cliente-card-text-soft)]">Percentual deterministico da base que pode receber mensagens.</span>
            <div className="mt-3 flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={100}
                value={automation.agent.rolloutPercent}
                disabled={!canManage || saving || automation.agent.mode === "off"}
                onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, rolloutPercent: Number(event.target.value) } }))}
                className="w-full accent-[var(--cliente-primary)]"
              />
              <span className="w-12 text-right text-sm font-black text-[var(--cliente-card-text)]">{automation.agent.rolloutPercent}%</span>
            </div>
          </label>
          <label>
            <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">Versao em operacao</span>
            <span className="mt-1 block text-xs leading-5 text-[var(--cliente-card-text-soft)]">Identifica qual comportamento gerou cada decisao e resultado.</span>
            <input
              value={automation.agent.agentVersion}
              disabled={!canManage || saving}
              onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, agentVersion: event.target.value } }))}
              className="mt-3 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-sm text-[var(--cliente-card-text)]"
              placeholder="ecommerce-v1"
            />
          </label>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <TemplateEditor label="Compra realizada" value={automation.purchaseConfirmation} onChange={(value) => setAutomation((current) => ({ ...current, purchaseConfirmation: value }))} disabled={!canManage || saving} />
          <TemplateEditor label="Rastreio disponivel" value={automation.trackingAvailable} onChange={(value) => setAutomation((current) => ({ ...current, trackingAvailable: value }))} disabled={!canManage || saving} />
          <TemplateEditor label="Carrinho abandonado" value={automation.abandonedCartRecovery} onChange={(value) => setAutomation((current) => ({ ...current, abandonedCartRecovery: value }))} disabled={!canManage || saving} />
          <TemplateEditor label="Recompra e upsell" value={automation.postPurchaseUpsell} onChange={(value) => setAutomation((current) => ({ ...current, postPurchaseUpsell: value }))} disabled={!canManage || saving} />
        </div>

        <div className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Laboratorio de receita</p>
              <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Compara uma versao desafiante com a atual usando clientes estaveis e resultado comercial real.</p>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--cliente-card-text)]">
              <input
                type="checkbox"
                checked={automation.agent.experiment.enabled}
                disabled={!canManage || saving || !automation.agent.experiment.challengerVersion}
                onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, experiment: { ...current.agent.experiment, enabled: event.target.checked } } }))}
                className="h-4 w-4 accent-[var(--cliente-primary)]"
              />
              Experimento ativo
            </label>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <label className="text-xs font-semibold text-[var(--cliente-card-text-soft)]">
              Versao desafiante
              <input
                value={automation.agent.experiment.challengerVersion}
                disabled={!canManage || saving}
                onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, experiment: { ...current.agent.experiment, challengerVersion: event.target.value } } }))}
                className="mt-2 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-sm text-[var(--cliente-card-text)]"
                placeholder="ecommerce-v2"
              />
            </label>
            <label className="text-xs font-semibold text-[var(--cliente-card-text-soft)]">
              Coorte desafiante: {automation.agent.experiment.challengerPercent}%
              <input
                type="range"
                min={1}
                max={50}
                value={automation.agent.experiment.challengerPercent}
                disabled={!canManage || saving}
                onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, experiment: { ...current.agent.experiment, challengerPercent: Number(event.target.value) } } }))}
                className="mt-4 w-full accent-[var(--cliente-primary)]"
              />
            </label>
            <label className="flex items-center gap-2 self-end rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-xs font-semibold text-[var(--cliente-card-text)]">
              <input
                type="checkbox"
                checked={automation.agent.experiment.autoRollback}
                disabled={!canManage || saving}
                onChange={(event) => setAutomation((current) => ({ ...current, agent: { ...current.agent, experiment: { ...current.agent.experiment, autoRollback: event.target.checked } } }))}
                className="h-4 w-4 accent-[var(--cliente-primary)]"
              />
              Rollback automatico com evidencia
            </label>
          </div>
          {agentPerformance?.champion && agentPerformance?.challenger ? (
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              <ExperimentMetric label={`Principal · ${agentPerformance.champion.version}`} value={`${agentPerformance.champion.conversions}/${agentPerformance.champion.mature}`} detail={`${money(agentPerformance.champion.revenue)} atribuida`} />
              <ExperimentMetric label={`Desafiante · ${agentPerformance.challenger.version || "nao definida"}`} value={`${agentPerformance.challenger.conversions}/${agentPerformance.challenger.mature}`} detail={`${agentPerformance.challenger.failures} falha(s)`} />
              <ExperimentMetric label="Leitura atual" value={agentPerformance.verdict?.status || "sem leitura"} detail={agentPerformance.verdict?.reason || "aguardando amostra"} />
            </div>
          ) : null}
        </div>
      </PanelCard>

      <section className="grid gap-4 xl:grid-cols-[1fr_1fr]">
        <PanelCard className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <CardTitle title="Canais de atendimento e captacao" subtitle="Onde entram conversas, leads e sinais de campanha." />
            <StateBadge label="configuravel hoje" tone="success" />
          </div>
          <div className="mt-5 space-y-3">
            {CHANNEL_INTEGRATIONS.map((integration) => (
              <IntegrationRow
                key={integration.id}
                brand={integration.id}
                title={integration.title}
                detail={integration.detail}
                status={integration.status}
              />
            ))}
          </div>
          <Link
            href="/cliente/painel/configuracoes/canais"
            className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border-strong)] bg-[var(--cliente-accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-accent)] transition hover:brightness-95"
          >
            Gerenciar canais
            <ArrowUpRight className="h-4 w-4" />
          </Link>
        </PanelCard>

        <PanelCard className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <CardTitle title="Como a Cyprian usa ecommerce" subtitle="A conexao da loja alimenta atendimento, rastreio, recuperacao e recompra." />
            <StateBadge label="operacao com IA" tone="ai" />
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <CapabilityCard icon={CheckCircle2} title="Compra realizada" detail="pedido recebido vira contexto para confirmar compra e orientar o cliente." />
            <CapabilityCard icon={Truck} title="Rastreio" detail="quando a loja envia o codigo, a conversa passa a ter o dado pronto." />
            <CapabilityCard icon={ShoppingCart} title="Carrinho abandonado" detail="evento vira oportunidade para retomada por campanha ou WhatsApp." />
            <CapabilityCard icon={Workflow} title="Upsell e recompra" detail="historico de compra ajuda a sugerir proximas ofertas." />
          </div>
        </PanelCard>
      </section>

      <PanelCard className="p-5 md:p-6">
        <CardTitle title="Ultimos sinais do ecommerce" subtitle="Uma leitura rapida para saber se a loja esta alimentando a operacao." />
        <div className="mt-5 grid gap-3 lg:grid-cols-4">
          <RecentList
            title="Acoes"
            items={payload?.recent?.actions || []}
            empty="Nenhuma acao comercial gerada ainda."
            actionMode
            canHandleActions={canHandleActions}
            onUpdateAction={updateAction}
            onSendTemplate={sendActionTemplate}
          />
          <RecentList title="Pedidos" items={payload?.recent?.orders || []} empty="Nenhum pedido recebido ainda." />
          <RecentList title="Carrinhos" items={payload?.recent?.carts || []} empty="Nenhum carrinho recebido ainda." />
          <RecentList title="Produtos" items={payload?.recent?.products || []} empty="Nenhum produto recebido ainda." />
        </div>
      </PanelCard>
    </div>
  );
}

function SecretField({ label, value, onChange, placeholder, disabled }: { label: string; value: string; onChange: (value: string) => void; placeholder: string; disabled: boolean }) {
  return (
    <label className="grid gap-1.5 text-sm font-medium text-[var(--cliente-card-text)]">
      {label}
      <input
        type="password"
        autoComplete="new-password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        className="client-input rounded-2xl border px-3 py-2.5 text-sm outline-none"
      />
    </label>
  );
}

function ConnectionCard({
  connection,
  webhookUrl,
  freshSecret,
  canManage,
  saving,
  onCopy,
  onUpdate,
  onSync,
  onConnect,
  connecting,
}: {
  connection: EcommerceConnection;
  webhookUrl: string;
  freshSecret: string;
  canManage: boolean;
  saving: boolean;
  onCopy: (value: string) => Promise<void>;
  onUpdate: (connectionId: string, patch: Record<string, unknown>) => Promise<void>;
  onSync: (connectionId: string) => Promise<void>;
  onConnect: (connection: EcommerceConnection) => void;
  connecting: boolean;
}) {
  const active = connection.status === "active";
  const state = commerceConnectionState(connection);
  const meta = platformMeta(connection.provider);
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <BrandIcon id={meta.brand} size="md" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{connection.displayName || connection.providerLabel}</p>
              <StateBadge label={connection.providerLabel || meta.label} tone="info" />
              <StateBadge label={state.label} tone={state.tone} />
              {connection.realtime?.requested ? (
                <StateBadge
                  label={connection.realtime.failed ? `${connection.realtime.active}/${connection.realtime.requested} eventos ativos` : "Tempo real ativo"}
                  tone={connection.realtime.failed ? "warning" : "success"}
                />
              ) : null}
            </div>
            <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">{connection.storeUrl || "URL da loja nao informada"}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {connection.provider === "shopify" ? (
            <ClientActionButton onClick={() => onConnect(connection)} disabled={!canManage || saving || connecting} tone={connection.hasApiCredentials ? "secondary" : "primary"}>
              {connection.hasApiCredentials ? "Reconectar Shopify" : "Completar conexão"}
            </ClientActionButton>
          ) : null}
          {connection.hasApiCredentials ? (
            <button
              type="button"
              disabled={!canManage || saving}
              onClick={() => onSync(connection.id)}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--cliente-primary)] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[var(--cliente-primary-hover)] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${connection.connectionStatus === "syncing" ? "animate-spin" : ""}`} />
              Sincronizar agora
            </button>
          ) : null}
          <button
            type="button"
            disabled={!canManage || saving}
            onClick={() => onUpdate(connection.id, { status: active ? "paused" : "active" })}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-hover)] disabled:opacity-60"
          >
            {active ? "Pausar" : "Ativar"}
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <MiniStat label="Produtos" value={String(connection.productCount || 0)} />
        <MiniStat label="Pedidos" value={String(connection.orderCount || 0)} />
        <MiniStat label="Carrinhos" value={String(connection.cartCount || 0)} />
      </div>

      <p className="mt-3 text-xs text-[var(--cliente-card-text-soft)]">
        {connection.status === "paused" ? "Atualizações da loja pausadas." : connection.connectionStatus === "error" ? "A última atualização falhou. Tente sincronizar novamente ou reconecte a loja." : connection.hasApiCredentials
          ? `Sincronização automática ativa${connection.lastSyncAt ? ` · última execução ${new Date(connection.lastSyncAt).toLocaleString("pt-BR")}` : " · primeira carga em preparação"}`
          : connection.lastEventAt ? "Recebendo atualizações da loja." : connection.provider === "shopify" ? "Falta autorizar o acesso à Shopify. Clique em Completar conexão." : "Aguardando eventos enviados pela plataforma da loja."}
      </p>
      {connection.provider === "shopify" ? (
        <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
          Pagamentos confirmados atualizam o cliente, a receita e a conversão atribuída da campanha. Checkouts abandonados entram como oportunidade de retomada.
        </p>
      ) : null}
      {connection.realtime?.failed ? (
        <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
          A loja está conectada. Alguns eventos em tempo real serão retomados na próxima reconexão; a sincronização automática continua cobrindo os dados.
        </p>
      ) : null}

      <details className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
        <summary className="cursor-pointer list-none text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">
          Avançado · configuração técnica da loja
        </summary>
        <div className="mt-3 grid gap-2">
          <CopyLine label="URL de eventos" value={webhookUrl} onCopy={onCopy} />
          <CopyLine label="Chave de seguranca" value={freshSecret || connection.webhookSecretMasked || "gerada na criacao"} onCopy={onCopy} muted={!freshSecret} />
          <button type="button" disabled={!canManage || saving} onClick={() => onUpdate(connection.id, { rotateWebhookSecret: true })}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] disabled:opacity-60"><RotateCw className="h-3.5 w-3.5" />Nova chave</button>
        </div>

        <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
          Use estes dados apenas na configuracao tecnica da plataforma da loja para enviar produtos, pedidos, rastreio e carrinhos para a Cyprian.
        </p>
        {connection.provider === "checkout_externo" ? (
          <p className="mt-2 rounded-xl border border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,var(--cliente-border))] bg-[var(--cliente-primary-soft)] px-3 py-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
            Para Yampi, Cartpanda, Appmax e similares: envie o token no header <strong>x-altum-webhook-token</strong>. A Cyprian reconhece eventos de pedido, pagamento, rastreio, carrinho e reembolso, inclusive quando o pedido vier dentro de <strong>data</strong>, <strong>payload</strong> ou <strong>resource</strong>.
          </p>
        ) : null}
      </details>
    </div>
  );
}

function DataLoopCard({
  step,
  title,
  detail,
  brand,
}: {
  step: string;
  title: string;
  detail: string;
  brand: BrandIconId;
}) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <div className="flex items-center justify-between gap-3">
        <BrandIcon id={brand} size="sm" />
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] text-xs font-semibold text-[var(--cliente-card-text-muted)]">
          {step}
        </span>
      </div>
      <p className="mt-4 text-sm font-semibold text-[var(--cliente-card-text)]">{title}</p>
      <p className="mt-2 text-sm leading-5 text-[var(--cliente-card-text-muted)]">{detail}</p>
    </div>
  );
}

function TemplateEditor({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: AutomationTemplate;
  onChange: (value: AutomationTemplate) => void;
  disabled?: boolean;
}) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-[var(--cliente-card-text)]">{label}</span>
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
          className="h-4 w-4 accent-[var(--cliente-primary)]"
        />
      </label>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_96px]">
        <input
          value={value.templateName}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, templateName: event.target.value })}
          placeholder="nome_do_template"
          className="client-input rounded-xl border px-3 py-2 text-sm outline-none"
        />
        <input
          value={value.languageCode}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, languageCode: event.target.value })}
          placeholder="pt_BR"
          className="client-input rounded-xl border px-3 py-2 text-sm outline-none"
        />
      </div>
      <textarea
        value={(value.params || []).join("\n")}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, params: event.target.value.split(/\n/g).map((item) => item.trim()).filter(Boolean) })}
        rows={3}
        className="client-input mt-2 w-full rounded-xl border px-3 py-2 text-sm outline-none"
        placeholder={`{{nome}}\n{{pedido}}`}
      />
    </div>
  );
}

function CopyLine({ label, value, muted, onCopy }: { label: string; value: string; muted?: boolean; onCopy: (value: string) => Promise<void> }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-bold uppercase tracking-normal text-[var(--cliente-card-text-soft)]">{label}</p>
        <p className={`mt-1 truncate text-xs ${muted ? "text-[var(--cliente-card-text-soft)]" : "text-[var(--cliente-card-text)]"}`}>{value}</p>
      </div>
      <button type="button" onClick={() => onCopy(value)} className="rounded-lg p-2 text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-hover)]">
        <Clipboard className="h-4 w-4" />
      </button>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2">
      <p className="text-[10px] font-bold uppercase tracking-normal text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-1 text-sm font-semibold text-[var(--cliente-card-text)]">{value}</p>
    </div>
  );
}

function CapabilityCard({ icon: Icon, title, detail }: { icon: typeof CheckCircle2; title: string; detail: string }) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <Icon className="h-4 w-4 text-[var(--cliente-primary)]" />
      <p className="mt-3 text-sm font-semibold text-[var(--cliente-card-text)]">{title}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-muted)]">{detail}</p>
    </div>
  );
}

function ExperimentMetric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
      <p className="text-[11px] font-bold uppercase text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-2 text-lg font-black text-[var(--cliente-card-text)]">{value}</p>
      <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">{detail}</p>
    </div>
  );
}

function RecentList({
  title,
  items,
  empty,
  actionMode,
  canHandleActions,
  onUpdateAction,
  onSendTemplate,
}: {
  title: string;
  items: RecentItem[];
  empty: string;
  actionMode?: boolean;
  canHandleActions?: boolean;
  onUpdateAction?: (actionId: string, status: "done" | "dismissed" | "pending") => Promise<void>;
  onSendTemplate?: (actionId: string) => Promise<void>;
}) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{title}</p>
      <div className="mt-3 space-y-2">
        {items.length ? items.slice(0, 5).map((item) => (
          <div key={item.id} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <p className="truncate text-sm font-medium text-[var(--cliente-card-text)]">{item.name || item.providerLabel || "Registro ecommerce"}</p>
              {item.status ? <StateBadge label={item.status} tone={statusTone(item.status)} /> : null}
            </div>
            {typeof item.totalPrice === "number" ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{money(item.totalPrice, item.currency)}</p> : null}
            {item.detail ? <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{item.detail}</p> : null}
            {item.leadId ? (
              <Link href={`/cliente/painel/crm?leadId=${encodeURIComponent(item.leadId)}`} className="mt-2 inline-flex text-xs font-semibold text-[var(--cliente-primary)]">
                Abrir cliente
              </Link>
            ) : null}
            {actionMode && (item.status === "pending" || item.status === "failed") && canHandleActions && onUpdateAction ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {onSendTemplate && item.status === "pending" ? (
                  <button
                    type="button"
                    onClick={() => void onSendTemplate(item.id)}
                    className="rounded-lg border border-[var(--cliente-primary)]/25 bg-[var(--cliente-primary-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--cliente-primary)]"
                  >
                    Enviar WhatsApp
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => void onUpdateAction(item.id, item.status === "failed" ? "pending" : "done")}
                  className="rounded-lg border border-[var(--cliente-success)]/25 bg-[var(--cliente-success-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--cliente-success)]"
                >
                  {item.status === "failed" ? "Reprocessar" : "Concluir"}
                </button>
                {item.status === "pending" ? <button
                  type="button"
                  onClick={() => void onUpdateAction(item.id, "dismissed")}
                  className="rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-2.5 py-1.5 text-xs font-semibold text-[var(--cliente-card-text-soft)]"
                >
                  Ignorar
                </button> : null}
              </div>
            ) : null}
          </div>
        )) : <p className="text-sm text-[var(--cliente-card-text-soft)]">{empty}</p>}
      </div>
    </div>
  );
}

function IntegrationRow({
  brand,
  title,
  detail,
  status,
}: {
  brand: BrandIconId;
  title: string;
  detail: string;
  status: string;
}) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <BrandIcon id={brand} size="md" />
          <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{title}</p>
          <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{detail}</p>
          </div>
        </div>
        <StateBadge label={status} tone="info" />
      </div>
    </div>
  );
}
