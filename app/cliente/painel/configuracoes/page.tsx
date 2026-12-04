"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  Building2,
  ChevronRight,
  CreditCard,
  Instagram,
  Loader2,
  MessageSquare,
  Plug,
  PlugZap,
  Rocket,
  Send,
  ShieldCheck,
  Shuffle,
  Terminal,
  UsersRound,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  PageHeader,
  PanelCard,
  SectionHeader,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type SettingsPayload = {
  settings?: {
    name?: string;
    niche?: string;
    businessProfileId?: string;
    phone?: string;
    website?: string;
    rules?: {
      inbox?: {
        firstResponseSlaMinutes?: number;
        assignmentMode?: string;
        businessHoursOnly?: boolean;
        teams?: Array<{ id?: string; name?: string }>;
      };
    };
  };
  error?: string;
};

type UsersPayload = {
  items?: Array<{
    status?: string;
  }>;
  error?: string;
};

type ChannelsPayload = {
  items?: Array<{
    status?: string;
    type?: string;
  }>;
  error?: string;
};

type ReadinessPayload = {
  summary?: {
    pilotReady?: boolean;
    readinessScore?: number;
    criticalBlockers?: number;
  };
  onboarding?: {
    progressPct?: number;
  };
  activation?: {
    status?: "approved" | "ready_to_activate" | "blocked";
  };
  message?: string;
  error?: string;
};

type PushSubscriptionPayload = {
  enabled?: boolean;
  hasOwnSubscription?: boolean;
  error?: string;
};

export default function ClienteConfiguracoesPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const canManageUsers = hasCapability("manage_users") || hasCapability("manage_settings");
  const canManageSettings = hasCapability("manage_settings");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsPayload["settings"] | null>(null);
  const [users, setUsers] = useState<UsersPayload["items"]>([]);
  const [channels, setChannels] = useState<ChannelsPayload["items"]>([]);
  const [readiness, setReadiness] = useState<ReadinessPayload | null>(null);

  const [pushStatus, setPushStatus] = useState<PushSubscriptionPayload>({});
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(
    "unsupported"
  );
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [goLiveBusy, setGoLiveBusy] = useState(false);
  const [goLiveNotice, setGoLiveNotice] = useState<string | null>(null);

  const loadPushStatus = useCallback(async () => {
    try {
      const res = await authedFetch("/api/client-portal/push/subscription");
      const payload = (await res.json()) as PushSubscriptionPayload;
      if (res.ok) setPushStatus(payload);
    } catch {
      // Silencioso
    }
  }, []);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    try {
      setLoading(true);
      setError(null);
      const [settingsRes, usersRes, channelsRes] = await Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/settings`),
        authedFetch(`/api/tenant/${tenant.tenantId}/users`),
        authedFetch(`/api/tenant/${tenant.tenantId}/channels`),
      ]);
      const settingsPayload = (await settingsRes.json()) as SettingsPayload;
      const usersPayload = (await usersRes.json()) as UsersPayload;
      const channelsPayload = (await channelsRes.json()) as ChannelsPayload;

      if (!settingsRes.ok) {
        setError(settingsPayload.error || "Falha ao carregar configurações.");
      }
      setSettings(settingsPayload.settings || null);
      setUsers(usersPayload.items || []);
      setChannels(channelsPayload.items || []);

      void authedFetch(`/api/tenant/${tenant.tenantId}/readiness`)
        .then(async (res) => {
          if (res.ok) setReadiness((await res.json()) as ReadinessPayload);
        })
        .catch(() => undefined);

      await loadPushStatus();
    } catch {
      setError("Falha ao carregar configurações.");
    } finally {
      setLoading(false);
    }
  }, [loadPushStatus, tenant?.tenantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }
    setNotificationPermission(Notification.permission);
  }, []);

  async function handleEnableNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    setPushBusy(true);
    setPushNotice(null);
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      setPushNotice(
        result === "granted"
          ? "Notificações ativadas neste navegador."
          : "Permissão não concedida no navegador."
      );
      await loadPushStatus();
    } finally {
      setPushBusy(false);
    }
  }

  async function handleSendPushTest() {
    setPushBusy(true);
    setPushNotice(null);
    try {
      const res = await authedFetch("/api/client-portal/push/test", { method: "POST" });
      const payload = (await res.json()) as { error?: string; result?: { sent?: number } };
      if (!res.ok) {
        setPushNotice(payload.error || "Falha ao testar notificação.");
        return;
      }
      setPushNotice(
        (payload.result?.sent || 0) > 0
          ? "Notificação de teste enviada para este dispositivo!"
          : "Ative as notificações primeiro neste navegador."
      );
    } catch {
      setPushNotice("Falha ao testar notificação.");
    } finally {
      setPushBusy(false);
    }
  }

  async function handleValidateGoLive() {
    if (!tenant?.tenantId) return;
    setGoLiveBusy(true);
    setGoLiveNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/readiness`, { method: "POST" });
      const payload = (await res.json()) as ReadinessPayload;
      setReadiness(payload);
      setGoLiveNotice(
        payload.message ||
          payload.error ||
          (res.ok ? "Operação validada com sucesso!" : "Revise os itens pendentes da implantação.")
      );
    } catch {
      setGoLiveNotice("Não foi possível validar agora.");
    } finally {
      setGoLiveBusy(false);
    }
  }

  const activeUsers = useMemo(
    () => (users || []).filter((item) => item.status !== "blocked").length,
    [users]
  );
  const activeChannels = useMemo(
    () => (channels || []).filter((item) => item.status === "active").length,
    [channels]
  );
  const onboardingPct = readiness?.onboarding?.progressPct ?? readiness?.summary?.readinessScore ?? 0;

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--cliente-primary)]" />
      </div>
    );
  }

  const operationCards = [
    {
      href: "/cliente/painel/configuracoes/canais",
      icon: MessageSquare,
      title: "Canais de atendimento",
      detail: `${activeChannels} canal(is) conectado(s) — WhatsApp, Instagram e Messenger.`,
      badge: `${activeChannels} ${activeChannels === 1 ? "ativo" : "ativos"}`,
      tone: activeChannels > 0 ? ("success" as const) : ("warning" as const),
    },
    ...(canManageUsers
      ? [
          {
            href: "/cliente/painel/configuracoes/times",
            icon: UsersRound,
            title: "Equipe e permissões",
            detail: `${activeUsers} usuário(s) ativo(s) — vendedores, gestores e acessos por carteira.`,
            badge: `${activeUsers} pessoas`,
            tone: "info" as const,
          },
        ]
      : []),
    {
      href: "/cliente/painel/configuracoes/operacao",
      icon: Shuffle,
      title: "Regras da fila e distribuição",
      detail: `Meta de resposta de ${settings?.rules?.inbox?.firstResponseSlaMinutes || 15} min e distribuição ${settings?.rules?.inbox?.assignmentMode || "manual"}.`,
      badge: settings?.rules?.inbox?.businessHoursOnly ? "Horário comercial" : "24/7",
      tone: "neutral" as const,
    },
    {
      href: "/cliente/painel/configuracoes/integracoes",
      icon: Plug,
      title: "Integrações & Lojas",
      detail: "Shopify, Nuvemshop, WooCommerce, Asaas, Meta Ads e Google Ads.",
      badge: "Conectores",
      tone: "info" as const,
    },
    {
      href: "/cliente/painel/configuracoes/social",
      icon: Instagram,
      title: "Respostas sociais automáticas",
      detail: "Regras rápidas para comentários, novos seguidores e DMs.",
      badge: "Social",
      tone: "neutral" as const,
    },
  ];

  const companyCards = [
    {
      href: "/cliente/painel/configuracoes/empresa",
      icon: Building2,
      title: "Dados da empresa",
      detail: settings?.name
        ? `${settings.name}${settings.niche ? ` · ${settings.niche}` : ""}`
        : "Nome fantasia, segmento, fuso horário e dados comerciais.",
      badge: settings?.name ? "Configurado" : "Pendente",
      tone: settings?.name ? ("success" as const) : ("warning" as const),
    },
    {
      href: "/cliente/painel/configuracoes/faturamento",
      icon: CreditCard,
      title: "Plano e faturamento",
      detail: "Assinatura atual, faturas, forma de pagamento e limites contratados.",
      badge: "Financeiro",
      tone: "info" as const,
    },
    {
      href: "/cliente/painel/onboarding",
      icon: Rocket,
      title: "Implantação passo a passo",
      detail: "Checklist guiado para revisar canais, ofertas, equipe e Assistente Cyprian.",
      badge: `${onboardingPct}%`,
      tone: onboardingPct >= 80 ? ("success" as const) : ("warning" as const),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Configurações"
        title="Ajustes da conta e operação"
        subtitle="Gerencie canais conectados, equipe, integrações de e-commerce/anúncios e faturamento."
        actions={
          <ClientActionButton
            type="button"
            variant="secondary"
            disabled={goLiveBusy}
            onClick={() => void handleValidateGoLive()}
          >
            {goLiveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Verificar prontidão
          </ClientActionButton>
        }
      />

      <StatStrip
        items={[
          {
            label: "Empresa",
            value: settings?.name || "Completar",
            tone: settings?.name ? "neutral" : "warning",
          },
          {
            label: "Canais ativos",
            value: String(activeChannels),
            tone: activeChannels > 0 ? "success" : "warning",
          },
          {
            label: "Equipe ativa",
            value: String(activeUsers),
            tone: "info",
          },
          {
            label: "Implantação",
            value: `${onboardingPct}%`,
            tone: onboardingPct >= 80 ? "success" : "info",
          },
        ]}
      />

      {error ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      {goLiveNotice ? (
        <div className="rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {goLiveNotice}
        </div>
      ) : null}

      {/* Bloco 1: Operação e Canais */}
      <PanelCard className="p-4">
        <SectionHeader
          eyebrow="Atendimento & Vendas"
          title="Canais, equipe e integrações"
          subtitle="Onde os clientes falam com você e como as conversas são distribuídas."
        />
        <div className="grid gap-2.5 sm:grid-cols-2">
          {operationCards.map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.href}
                href={card.href}
                className="group flex items-center justify-between gap-3 rounded-[9px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3.5 transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-card)]"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-primary)]">
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13.5px] font-semibold text-[var(--cliente-card-text)]">{card.title}</p>
                      <StateBadge label={card.badge} tone={card.tone} />
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[12px] text-[var(--cliente-card-text-soft)]">
                      {card.detail}
                    </p>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--cliente-card-text-soft)] transition group-hover:translate-x-0.5 group-hover:text-[var(--cliente-card-text)]" />
              </Link>
            );
          })}
        </div>
      </PanelCard>

      {/* Bloco 2: Empresa e Plano */}
      <PanelCard className="p-4">
        <SectionHeader
          eyebrow="Conta"
          title="Empresa, assinatura e implantação"
          subtitle="Dados cadastrais, gestão do seu plano Cyprian e roteiro inicial."
        />
        <div className="grid gap-2.5 sm:grid-cols-3">
          {companyCards.map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.href}
                href={card.href}
                className="group flex flex-col justify-between gap-2.5 rounded-[9px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3.5 transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-card)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text)]">
                    <Icon className="h-4 w-4" />
                  </span>
                  <StateBadge label={card.badge} tone={card.tone} />
                </div>
                <div>
                  <p className="text-[13.5px] font-semibold text-[var(--cliente-card-text)]">{card.title}</p>
                  <p className="mt-0.5 line-clamp-2 text-[12px] text-[var(--cliente-card-text-soft)]">{card.detail}</p>
                </div>
              </Link>
            );
          })}
        </div>
      </PanelCard>

      {/* Bloco 3: Notificações neste dispositivo & Ferramentas Técnicas */}
      <div className="grid gap-4 lg:grid-cols-2">
        <PanelCard className="p-4">
          <SectionHeader
            eyebrow="Seu dispositivo"
            title="Alertas no navegador"
            subtitle="Receba avisos quando novos clientes chamarem ou pedirem atendimento humano."
          />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
            <div className="flex items-center gap-2.5">
              <Bell className="h-4 w-4 text-[var(--cliente-primary)]" />
              <span className="text-[12.5px] font-medium text-[var(--cliente-card-text)]">
                {notificationPermission === "granted" && pushStatus.hasOwnSubscription
                  ? "Notificações ativas neste dispositivo"
                  : notificationPermission === "denied"
                    ? "Bloqueado nas permissões do navegador"
                    : "Notificações desativadas neste navegador"}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {notificationPermission !== "granted" && notificationPermission !== "unsupported" ? (
                <ClientActionButton
                  type="button"
                  variant="primary"
                  disabled={pushBusy}
                  onClick={() => void handleEnableNotifications()}
                >
                  Ativar alertas
                </ClientActionButton>
              ) : null}
              <ClientActionButton
                type="button"
                variant="secondary"
                disabled={pushBusy}
                onClick={() => void handleSendPushTest()}
              >
                <Send className="h-3.5 w-3.5" />
                Testar
              </ClientActionButton>
            </div>
          </div>
          {pushNotice ? (
            <p className="mt-2 text-[12px] text-[var(--cliente-card-text-soft)]">{pushNotice}</p>
          ) : null}
        </PanelCard>

        {canManageSettings ? (
          <PanelCard className="p-4">
            <SectionHeader
              eyebrow="Avançado"
              title="Desenvolvedor, MCP e Auditoria"
              subtitle="Conexões externas por protocolo MCP e histórico técnico da conta."
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <Link
                href="/cliente/painel/configuracoes/mcp"
                className="flex items-center gap-2.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 transition hover:border-[var(--cliente-border-strong)]"
              >
                <PlugZap className="h-4 w-4 text-[var(--cliente-ai)]" />
                <div>
                  <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Conectores MCP</p>
                  <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Claude, ChatGPT & APIs</p>
                </div>
              </Link>

              <Link
                href="/cliente/painel/logs"
                className="flex items-center gap-2.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 transition hover:border-[var(--cliente-border-strong)]"
              >
                <Terminal className="h-4 w-4 text-[var(--cliente-card-text-muted)]" />
                <div>
                  <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Logs técnicos</p>
                  <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Eventos e diagnósticos</p>
                </div>
              </Link>
            </div>
          </PanelCard>
        ) : null}
      </div>
    </div>
  );
}
