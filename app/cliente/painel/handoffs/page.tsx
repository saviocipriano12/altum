"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Bot,
  Headphones,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Search,
  UserCheck,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  EmptyState,
  PageHeader,
  PanelCard,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type ChatStateItem = {
  aiEnabled: boolean;
  pausedUntil?: unknown;
  humanOwnerUserId?: string | null;
  updatedAt?: unknown;
};

type ChatItem = {
  id: string;
  contactName?: string;
  contactPhone?: string;
  channel?: string;
  lastMessage?: string;
  lastMessageTime?: unknown;
  status?: string;
  priority?: string;
  unreadCount?: number;
  assignedUserId?: string;
  queueStatus?: string;
  leadId?: string;
  isGroup?: boolean;
  aiState?: ChatStateItem | null;
};

type AiLog = {
  id: string;
  chatId?: string;
  decision?: "respond" | "ask_more" | "handoff" | "skip";
  reason?: string;
  createdAt?: unknown;
  output?: string;
};

type TenantUser = {
  id: string;
  userId?: string;
  name?: string;
  email?: string;
  availability?: "online" | "busy" | "offline";
};

type HandoffRow = {
  chatId: string;
  contactName: string;
  contactPhone: string;
  channel: string;
  unreadCount: number;
  leadId: string;
  humanOwnerUserId: string;
  humanOwnerName: string;
  handoffReason: string;
  handoffTime: number;
  aiPaused: boolean;
  preview: string;
};

function toMillis(value: unknown) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return ((value as { _seconds: number })._seconds || 0) * 1000;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatRelative(value: number) {
  if (!value) return "recente";
  const minutes = Math.max(1, Math.round((Date.now() - value) / 60_000));
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours}h`;
  return `há ${Math.round(hours / 24)}d`;
}

function formatChannel(value?: string) {
  const ch = String(value || "").toLowerCase();
  if (ch === "instagram") return "Instagram";
  if (ch === "messenger") return "Messenger";
  if (ch === "site_chat") return "Chat do site";
  return "WhatsApp";
}

function humanizeReason(raw?: string) {
  const text = String(raw || "").trim();
  if (!text) return "Cliente pediu atendimento humano";
  return text.replaceAll("_", " ");
}

export default function ClienteHandoffsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { tenant, hasCapability } = useClienteTenant();
  const canOperate = hasCapability("respond_inbox");
  const canViewAiLogs = hasCapability("manage_ai");

  const [loading, setLoading] = useState(true);
  const [actingChatId, setActingChatId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [logs, setLogs] = useState<AiLog[]>([]);
  const [users, setUsers] = useState<TenantUser[]>([]);

  const [search, setSearch] = useState(searchParams.get("q") || "");
  const [filter, setFilter] = useState<"all" | "unassigned" | "unread" | "paused">("all");
  const chatIdFilter = searchParams.get("chatId") || "";

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    try {
      setLoading(true);
      setError(null);
      const [chatsRes, logsRes, usersRes] = await Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/chats`),
        canViewAiLogs
          ? authedFetch(`/api/tenant/${tenant.tenantId}/ai-logs`)
          : Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 })),
        authedFetch(`/api/tenant/${tenant.tenantId}/users`),
      ]);
      const chatsPayload = (await chatsRes.json()) as { items?: ChatItem[]; error?: string };
      const logsPayload = (await logsRes.json().catch(() => ({}))) as { items?: AiLog[] };
      const usersPayload = (await usersRes.json().catch(() => ({}))) as { items?: TenantUser[] };

      if (!chatsRes.ok) throw new Error(chatsPayload.error || "Falha ao carregar conversas.");
      setChats(chatsPayload.items || []);
      setLogs(logsPayload.items || []);
      setUsers(usersPayload.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar fila humana.");
    } finally {
      setLoading(false);
    }
  }, [canViewAiLogs, tenant?.tenantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const usersById = useMemo(
    () =>
      new Map(
        users.map((u) => [
          String(u.userId || u.id || ""),
          String(u.name || u.email || "Atendente"),
        ])
      ),
    [users]
  );

  const latestHandoffByChat = useMemo(() => {
    const map = new Map<string, AiLog>();
    logs
      .filter((item) => item.decision === "handoff" && item.chatId)
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
      .forEach((item) => {
        const key = String(item.chatId || "");
        if (!map.has(key)) map.set(key, item);
      });
    return map;
  }, [logs]);

  const rows = useMemo<HandoffRow[]>(() => {
    return chats
      .filter((chat) => !chat.isGroup)
      .map((chat) => {
        const latestLog = latestHandoffByChat.get(chat.id);
        const humanOwnerUserId = String(chat.aiState?.humanOwnerUserId || "");
        const pausedUntilMs = toMillis(chat.aiState?.pausedUntil);
        const aiPaused = chat.aiState?.aiEnabled === false || pausedUntilMs > Date.now();
        if (!latestLog && !humanOwnerUserId && !aiPaused) return null;

        return {
          chatId: chat.id,
          contactName: String(chat.contactName || chat.contactPhone || "Cliente"),
          contactPhone: String(chat.contactPhone || ""),
          channel: String(chat.channel || "whatsapp"),
          unreadCount: Number(chat.unreadCount || 0),
          leadId: String(chat.leadId || ""),
          humanOwnerUserId,
          humanOwnerName: humanOwnerUserId ? usersById.get(humanOwnerUserId) || "Atendente" : "Sem responsável",
          handoffReason: humanizeReason(
            latestLog?.reason || (humanOwnerUserId ? "Assumido pela equipe" : "IA pausada nesta conversa")
          ),
          handoffTime: toMillis(latestLog?.createdAt || chat.aiState?.updatedAt || chat.lastMessageTime),
          aiPaused,
          preview: String(chat.lastMessage || latestLog?.output || ""),
        };
      })
      .filter((item): item is HandoffRow => Boolean(item))
      .sort((a, b) => b.handoffTime - a.handoffTime);
  }, [chats, latestHandoffByChat, usersById]);

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (chatIdFilter && row.chatId !== chatIdFilter) return false;
      if (filter === "unassigned" && row.humanOwnerUserId) return false;
      if (filter === "unread" && row.unreadCount <= 0) return false;
      if (filter === "paused" && !row.aiPaused) return false;
      if (!term) return true;
      return `${row.contactName} ${row.contactPhone} ${row.handoffReason} ${row.humanOwnerName}`
        .toLowerCase()
        .includes(term);
    });
  }, [chatIdFilter, filter, rows, search]);

  async function handleAction(chatIdToUpdate: string, action: "takeover" | "resume") {
    if (!tenant?.tenantId || !canOperate) return;
    setActingChatId(chatIdToUpdate);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${chatIdToUpdate}/ai-state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, pausedMinutes: 240 }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao atualizar conversa.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar conversa.");
    } finally {
      setActingChatId(null);
    }
  }

  const unassignedCount = rows.filter((r) => !r.humanOwnerUserId).length;
  const unreadCount = rows.filter((r) => r.unreadCount > 0).length;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Assistente Cyprian"
        title="Pediram atendimento humano"
        subtitle="Clientes que a IA encaminhou para sua equipe assumir, negociar ou destravar."
        actions={
          <ClientActionButton type="button" variant="secondary" onClick={() => void loadData()}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Atualizar
          </ClientActionButton>
        }
      />

      <StatStrip
        items={[
          { label: "Total na fila humana", value: String(rows.length), tone: rows.length > 0 ? "info" : "neutral" },
          {
            label: "Sem responsável",
            value: String(unassignedCount),
            tone: unassignedCount > 0 ? "warning" : "success",
          },
          {
            label: "Com mensagens novas",
            value: String(unreadCount),
            tone: unreadCount > 0 ? "danger" : "neutral",
          },
        ]}
      />

      {error ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      <PanelCard className="p-3.5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-0.5">
            {[
              { id: "all" as const, label: "Todos" },
              { id: "unassigned" as const, label: "Sem dono" },
              { id: "unread" as const, label: "Não lidos" },
              { id: "paused" as const, label: "IA pausada" },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={
                  filter === item.id
                    ? "rounded-[6px] bg-[var(--cliente-card)] px-2.5 py-1 text-[12px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                    : "rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-card-text)]"
                }
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label className="relative flex-1 sm:w-[260px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar cliente ou motivo..."
                className="client-input h-8 w-full rounded-[7px] border pl-8 pr-2.5 text-[16px] outline-none sm:text-[12.5px]"
              />
            </label>
            {chatIdFilter ? (
              <ClientActionButton
                type="button"
                variant="ghost"
                onClick={() => router.replace("/cliente/painel/handoffs")}
              >
                <X className="h-3.5 w-3.5" />
                Limpar
              </ClientActionButton>
            ) : null}
          </div>
        </div>
      </PanelCard>

      <PanelCard className="overflow-hidden p-0">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-primary)]" />
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={Headphones}
              title="Nenhum cliente aguardando humano"
              description="Quando a IA identificar negociação sensível ou pedido de atendente, a conversa aparece aqui na hora."
            />
          </div>
        ) : (
          <div className="divide-y divide-[var(--cliente-border)]">
            {filteredRows.map((row) => (
              <article
                key={row.chatId}
                className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-[var(--cliente-surface-muted)] lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[13.5px] font-semibold text-[var(--cliente-card-text)]">
                      {row.contactName}
                    </p>
                    <StateBadge label={formatChannel(row.channel)} tone="neutral" />
                    {row.unreadCount > 0 ? (
                      <StateBadge label={`${row.unreadCount} nova(s)`} tone="success" />
                    ) : null}
                    <StateBadge
                      label={row.humanOwnerUserId ? row.humanOwnerName : "Sem responsável"}
                      tone={row.humanOwnerUserId ? "info" : "warning"}
                    />
                  </div>
                  <p className="mt-1 text-[12px] font-medium text-[var(--cliente-warning)]">
                    Motivo: {row.handoffReason} · {formatRelative(row.handoffTime)}
                  </p>
                  {row.preview ? (
                    <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--cliente-card-text-muted)]">
                      “{row.preview}”
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                  {canOperate && !row.humanOwnerUserId ? (
                    <ClientActionButton
                      type="button"
                      variant="secondary"
                      disabled={actingChatId === row.chatId}
                      onClick={() => void handleAction(row.chatId, "takeover")}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      Assumir
                    </ClientActionButton>
                  ) : null}

                  {canOperate && row.aiPaused ? (
                    <ClientActionButton
                      type="button"
                      variant="secondary"
                      disabled={actingChatId === row.chatId}
                      onClick={() => void handleAction(row.chatId, "resume")}
                    >
                      <Bot className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
                      Devolver p/ IA
                    </ClientActionButton>
                  ) : null}

                  <Link
                    href={`/cliente/painel/inbox?chatId=${encodeURIComponent(row.chatId)}`}
                    data-v4-solid=""
                    className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 text-[12.5px] font-medium text-white transition hover:brightness-95"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                    Responder
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </PanelCard>
    </div>
  );
}
