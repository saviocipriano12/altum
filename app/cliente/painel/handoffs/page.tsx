"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Headphones, Loader2, RefreshCw, Search } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ConversationChannelBadge } from "@/app/cliente/painel/inbox/conversation-channel-badge";
import { ClientActionButton, EmptyState, PageHeader, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { handoffQueueHref, type HandoffQueueRow } from "@/lib/handoff-queue";
import { fetchInboxJson } from "@/lib/inbox-request";

const filters = [
  { id: "all", label: "Todos" },
  { id: "waiting", label: "Sem responsável" },
  { id: "mine", label: "Comigo" },
  { id: "assigned", label: "Com responsável" },
] as const;
const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function formatWait(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes === 0) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  if (minutes < 1440) return `há ${Math.floor(minutes / 60)} h`;
  return `há ${Math.floor(minutes / 1440)} d`;
}

const actionLink = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--cliente-border)] px-3.5 text-sm font-semibold text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cliente-primary)]";

function HandoffQueue({ tenantId }: { tenantId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const chatIdFilter = params.get("chatId") || "";
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/handoffs`;
  const [rows, setRows] = useState<HandoffQueueRow[] | null>(null);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [filter, setFilter] = useState<(typeof filters)[number]["id"]>("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<{ chatId: string; text: string } | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const loadingRequest = useRef<AbortController | null>(null);
  const actionRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (quiet && (loadingRequest.current || actionRequest.current)) return null;
    loadingRequest.current?.abort();
    const controller = new AbortController();
    loadingRequest.current = controller;
    if (!quiet) setLoading(true);
    try {
      const { response, payload } = await fetchInboxJson<{ items?: HandoffQueueRow[]; error?: string }>(signal =>
        authedFetch(endpoint, { signal: AbortSignal.any([controller.signal, signal]) }));
      if (controller.signal.aborted) return null;
      if (!response.ok) throw new Error(payload.error || "Não foi possível carregar a fila.");
      const items = payload.items ?? [];
      setRows(items);
      setLoadError("");
      return items;
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Não foi possível carregar a fila.");
      return null;
    } finally {
      if (loadingRequest.current === controller) {
        loadingRequest.current = null;
        setLoading(false);
      }
    }
  }, [endpoint]);

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      loadingRequest.current?.abort();
      loadingRequest.current = null;
      actionRequest.current?.abort();
      actionRequest.current = null;
    };
  }, [load]);

  async function claim(row: HandoffQueueRow) {
    if (actionRequest.current) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    setActing(row.chatId);
    setNotice(null);
    const conversationPath = commercialHref("inbox", { tenantId, chatId: row.chatId });
    try {
      const { response, payload } = await fetchInboxJson<{ chatId?: string; error?: string }>(signal =>
        authedFetch(endpoint, { method: "POST", signal: AbortSignal.any([controller.signal, signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: row.chatId, version: row.version }) }));
      if (controller.signal.aborted) return;
      if (response.ok && payload.chatId === row.chatId) {
        router.push(conversationPath);
        return;
      }
      if (response.ok || response.status >= 500) throw new Error("Confirmação do atendimento pendente.");
      setNotice({ chatId: row.chatId, text: payload.error || "Não foi possível confirmar. Confira a fila e tente novamente." });
      await load();
    } catch {
      if (!controller.signal.aborted) {
        const refreshed = await load();
        if (controller.signal.aborted) return;
        if (refreshed?.some(item => item.chatId === row.chatId && item.version === row.version &&
            item.ownedByViewer && item.canOpen)) {
          router.push(conversationPath);
          return;
        }
        setNotice({
          chatId: row.chatId,
          text: refreshed ? "A confirmação não chegou. Confira a fila antes de tentar novamente."
            : "Ainda não foi possível confirmar quem assumiu. Atualize a fila para conferir.",
        });
      }
    } finally {
      if (actionRequest.current === controller) {
        actionRequest.current = null;
        setActing(null);
      }
    }
  }

  const term = search.trim().toLocaleLowerCase("pt-BR");
  const visible = (rows || []).filter(row => (!chatIdFilter || row.chatId === chatIdFilter) &&
    (filter === "all" || (filter === "mine" && row.ownedByViewer) ||
      (filter === "waiting" && !row.ownerName) || (filter === "assigned" && Boolean(row.ownerName))) &&
    (!term || `${row.contactName} ${row.ownerName} ${row.reason}`.toLocaleLowerCase("pt-BR").includes(term)));
  const showQueue = Boolean(rows?.length);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <Link href={commercialHref("inbox", { tenantId })} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-hover)] focus-visible:outline-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Conversas
      </Link>
      <PageHeader title="Pedidos de atendimento" subtitle="A equipe atende os pedidos encaminhados pelo assistente."
        actions={<ClientActionButton disabled={loading} onClick={() => void load()} className="rounded-xl">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
          Atualizar fila
        </ClientActionButton>} />

      {loadError && <p role="alert" className="rounded-xl bg-[var(--cliente-danger-soft)] px-4 py-3 text-sm">{loadError}</p>}
      {notice && !visible.some(row => row.chatId === notice.chatId) &&
        <p role="status" className="rounded-xl bg-[var(--cliente-surface-muted)] px-4 py-3 text-sm">{notice.text}</p>}

      {(showQueue || chatIdFilter) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1" aria-label="Filtrar pedidos" role="group">
            {filters.map(item => (
              <ClientActionButton key={item.id} type="button" variant={item.id === filter ? "primary" : "ghost"}
                className="rounded-full" aria-pressed={item.id === filter} onClick={() => setFilter(item.id)}>
                {item.label}
              </ClientActionButton>
            ))}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="relative block min-w-0 flex-1 sm:w-52">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--cliente-card-text-muted)]" aria-hidden="true" />
              <input type="search" aria-label="Buscar pedidos" value={search} onChange={event => setSearch(event.target.value)}
                placeholder="Buscar pedidos" className="client-input h-11 w-full rounded-xl border pl-9 pr-2 text-base sm:text-sm" />
            </label>
            {chatIdFilter && <Link className={actionLink} href={handoffQueueHref(tenantId)}>Ver toda a fila</Link>}
          </div>
        </div>
      )}

      {rows === null && loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--cliente-card-text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando pedidos…
        </div>
      ) : rows !== null && visible.length === 0 ? (
        <PanelCard className="p-5">
          <EmptyState icon={Headphones} title={term || filter !== "all" || chatIdFilter ? "Nenhum pedido encontrado" : "Nenhum pedido na fila"}
            description={chatIdFilter ? "Este pedido pode ter sido assumido ou encerrado." : term || filter !== "all" ? "Experimente outra busca ou filtro." : "Os próximos encaminhamentos do assistente aparecem aqui."} />
        </PanelCard>
      ) : visible.length > 0 ? (
        <PanelCard className="overflow-hidden p-0">
          <ul aria-label="Pedidos de atendimento">
            {visible.map(row => (
              <li key={row.chatId} className="flex min-w-0 flex-col gap-3 border-b border-[var(--cliente-border)] p-4 last:border-b-0 min-[900px]:flex-row min-[900px]:items-center">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 className="min-w-0 break-words text-sm font-semibold">{row.contactName}</h2>
                    <ConversationChannelBadge channel={row.channel} />
                    {row.priority === "high" && <StateBadge label="Prioridade alta" tone="warning" />}
                  </div>
                  <p className="break-words text-sm text-[var(--cliente-card-text-muted)]">{row.reason}</p>
                  <p className="break-words text-xs text-[var(--cliente-card-text-muted)]">
                    <time dateTime={new Date(row.requestedAt).toISOString()} title={dateFormat.format(row.requestedAt)}>Encaminhado {formatWait(row.requestedAt)}</time>
                    {" · "}{row.ownedByViewer ? "Com você" : row.ownerName || "Sem responsável"}{" · "}{row.aiPaused ? "IA pausada" : "IA sem pausa"}
                  </p>
                  {notice?.chatId === row.chatId && <p role="status" className="break-words text-sm font-medium">{notice.text}</p>}
                </div>
                {row.canClaim ? (
                  <ClientActionButton type="button" variant="primary" onClick={() => void claim(row)} disabled={Boolean(acting)}
                    className="min-h-11 w-full rounded-xl min-[900px]:w-auto">
                    {acting === row.chatId ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Assumindo…</> : "Assumir e abrir conversa"}
                  </ClientActionButton>
                ) : row.canOpen ? (
                  <Link className={actionLink} href={commercialHref("inbox", { tenantId, chatId: row.chatId })}>
                    Abrir conversa <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </PanelCard>
      ) : null}
    </div>
  );
}

export default function ClienteHandoffsPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  if (!hasCapability("respond_inbox")) {
    return <PanelCard className="p-5"><EmptyState icon={Headphones} title="Fila de atendimento restrita"
      description="Peça ao administrador o acesso para responder conversas." /></PanelCard>;
  }
  return <HandoffQueue key={tenant.tenantId} tenantId={tenant.tenantId} />;
}
