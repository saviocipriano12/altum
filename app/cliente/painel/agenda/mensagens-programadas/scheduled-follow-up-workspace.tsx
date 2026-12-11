"use client";

import Link from "next/link";
import { ArrowLeft, MessageSquare, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton, ClientEmptyState, ClientTabs, PageHeader, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { CrmButton, CrmNotice } from "@/app/cliente/painel/components/crm-workspace";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { resolveCompanyTimeZone } from "@/lib/company-time-zone";
import { fetchInboxJson } from "@/lib/inbox-request";
import { formatLocalCalendarTime } from "@/lib/local-calendar-time";
import type { ScheduledFollowUpAgendaItem, ScheduledFollowUpAgendaPage, ScheduledFollowUpView } from "@/lib/scheduled-follow-up-agenda";

const views = [
  { value: "open", label: "Em acompanhamento" },
  { value: "history", label: "Histórico" },
];
const statuses = {
  scheduled: { label: "Programada", tone: "neutral" },
  queued: { label: "Na fila", tone: "neutral" },
  sent: { label: "Enviada", tone: "success" },
  cancelled: { label: "Cancelada", tone: "neutral" },
  attention: { label: "Conferir envio", tone: "warning" },
} as const;
const linkStyle = "inline-flex min-h-11 w-fit items-center gap-2 rounded-lg px-2 text-sm font-semibold text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]";

export function ScheduledFollowUpWorkspace({ tenantId, timeZone, available }: {
  tenantId: string;
  timeZone?: string | null;
  available: boolean;
}) {
  const [view, setView] = useState<ScheduledFollowUpView>("open");
  return <div data-v4-clean className="mx-auto grid max-w-4xl gap-4">
    <Link href={commercialHref("agenda", { tenantId, view: "returns" })} className={linkStyle}>
      <ArrowLeft size={16} aria-hidden="true" /> Voltar à Agenda
    </Link>
    <PageHeader title="Mensagens programadas" subtitle="Acompanhe os retornos programados em Conversas e pelo Assistente Cyprian." />
    {available ? <>
      <div className="w-fit">
        <ClientTabs className="max-sm:[&_button]:min-h-11" items={views} value={view}
          onChange={value => setView(value === "history" ? "history" : "open")} />
      </div>
      <ScheduledFollowUpList key={view} tenantId={tenantId} timeZone={resolveCompanyTimeZone(timeZone)} view={view} />
    </> : <ClientEmptyState title="Mensagens programadas indisponíveis" description="Esta área precisa dos módulos de Conversas e CRM." />}
  </div>;
}

function ScheduledFollowUpList({ tenantId, timeZone, view }: { tenantId: string; timeZone: string; view: ScheduledFollowUpView }) {
  const [items, setItems] = useState<ScheduledFollowUpAgendaItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<ScheduledFollowUpAgendaItem | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const tenantPath = "/api/tenant/" + encodeURIComponent(tenantId);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ view });
    if (request.cursor) query.set("cursor", request.cursor);
    async function load() {
      try {
        const { response, payload } = await fetchInboxJson<ScheduledFollowUpAgendaPage & { error?: string }>(
          deadline => authedFetch(tenantPath + "/scheduled-follow-ups?" + query, {
            cache: "no-store", signal: AbortSignal.any([deadline, controller.signal]),
          }), 15_000,
        );
        if (controller.signal.aborted) return;
        if ([401, 403, 404].includes(response.status)) {
          setItems([]);
          setNextCursor(null);
        }
        if (!response.ok || !Array.isArray(payload?.items)) {
          throw new Error(payload?.error || "Não foi possível carregar as mensagens programadas.");
        }
        setItems(previous => request.cursor
          ? [...new Map([...previous, ...payload.items].map(item => [item.id, item])).values()]
          : payload.items);
        setNextCursor(payload.nextCursor);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Falha ao consultar as mensagens.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [request, tenantPath, view]);

  function loadPage(cursor: string | null) {
    setError("");
    setLoading(true);
    setRequest({ cursor });
  }

  return <>
    <div className="flex flex-wrap items-center gap-2">
      <ClientActionButton ref={refreshButton} type="button" tone="secondary" onClick={() => loadPage(null)} disabled={loading}>
        <RefreshCw size={15} aria-hidden="true" /> Atualizar
      </ClientActionButton>
      {loading && <p className="text-sm text-[var(--cliente-card-text-soft)]" role="status">Consultando mensagens…</p>}
    </div>
    {error && <CrmNotice tone="red">{error}</CrmNotice>}
    {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
    {items.length ? <PanelCard className="overflow-hidden p-0">
      <ul aria-label="Mensagens de retorno" className="divide-y divide-[var(--cliente-border)]">
        {items.map(item => <li key={item.id} className="flex min-w-0 flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold">{item.customerName}</h2>
              <StateBadge {...statuses[item.status]} />
            </div>
            <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
              {item.channel === "whatsapp" ? "WhatsApp" : "Chat do site"}{item.automatic ? " · Retomada automática" : ""} · Prevista para{" "}
              <time dateTime={item.dueAt}>{formatLocalCalendarTime(item.dueAt, "Horário indisponível", timeZone)}</time>
            </p>
            {item.reason && <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{item.reason}</p>}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-1">
            <Link href={commercialHref("inbox", { tenantId, chatId: item.chatId })} className={linkStyle}
              aria-label={"Abrir conversa de " + item.customerName}><MessageSquare size={15} aria-hidden="true" /> Abrir conversa</Link>
            {item.canCancel && <ClientActionButton type="button" tone="secondary" onClick={() => setSelected(item)}
              aria-label={"Cancelar mensagem para " + item.customerName}>Cancelar envio</ClientActionButton>}
          </div>
        </li>)}
      </ul>
    </PanelCard> : !loading && !error && !nextCursor && <ClientEmptyState
      title={view === "open" ? "Nenhuma mensagem em acompanhamento" : "Nenhuma mensagem no histórico"}
      description={view === "open" ? "Programe uma mensagem na próxima ação da ficha do cliente em Conversas." : undefined}
      action={view === "open" ? <Link href={commercialHref("inbox", { tenantId })} className={linkStyle}>Ir para Conversas</Link> : undefined}
    />}
    {nextCursor && <div className="flex flex-wrap items-center gap-2">
      {!items.length && !loading && !error && <p className="text-sm">Nenhuma mensagem disponível nesta página.</p>}
      <ClientActionButton type="button" tone="secondary" disabled={loading} onClick={() => loadPage(nextCursor)}>Ver mais</ClientActionButton>
    </div>}
    {selected && <CancelScheduledMessage tenantPath={tenantPath} item={selected} onDismiss={refresh => {
      setSelected(null);
      if (refresh) loadPage(null);
    }} onCanceled={() => {
      setSelected(null);
      setItems(previous => previous.filter(item => item.id !== selected.id));
      setNotice("Mensagem programada cancelada. Você pode consultá-la no Histórico.");
      requestAnimationFrame(() => refreshButton.current?.focus());
    }} />}
  </>;
}

function CancelScheduledMessage({ tenantPath, item, onDismiss, onCanceled }: {
  tenantPath: string;
  item: ScheduledFollowUpAgendaItem;
  onDismiss: (refresh?: boolean) => void;
  onCanceled: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function cancel() {
    if (running.current || conflict) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setError("");
    try {
      const search = new URLSearchParams({ id: item.id });
      if (item.revision) search.set("revision", item.revision);
      const endpoint = tenantPath + "/chats/" + encodeURIComponent(item.chatId) + "/scheduled-follow-up?" + search;
      const { response, payload } = await fetchInboxJson<{
        schedule?: { id: string; status: string }; error?: string;
      }>(deadline => authedFetch(endpoint, {
        method: "DELETE", cache: "no-store", signal: AbortSignal.any([deadline, controller.signal]),
      }), 15_000);
      if (controller.signal.aborted) return;
      if (response.ok && payload?.schedule?.id === item.id && payload.schedule.status === "cancelled") {
        onCanceled();
        return;
      }
      setConflict([401, 403, 404, 409].includes(response.status));
      setError(payload?.error || "Não foi possível confirmar o cancelamento. Tente novamente.");
    } catch {
      if (!controller.signal.aborted) setError("A confirmação se perdeu. Tente novamente para conferir o cancelamento.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      running.current = null;
    }
  }

  const dismiss = () => { if (!running.current) onDismiss(conflict || Boolean(error)); };
  return <CustomerProfileDrawer open width="md" title="Cancelar mensagem programada" subtitle={item.customerName} showAvatar={false} onClose={dismiss}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <CrmButton type="button" onClick={dismiss} disabled={busy}>{error ? "Voltar à lista" : "Manter envio"}</CrmButton>
      {!conflict && <CrmButton type="button" tone="danger" onClick={() => void cancel()} disabled={busy}>
        {busy ? "Confirmando…" : "Confirmar cancelamento"}
      </CrmButton>}
    </div>}>
    {error ? <CrmNotice tone="red">{error}</CrmNotice>
      : <p className="text-sm">A mensagem sairá da programação. Você pode revê-la no Histórico.</p>}
  </CustomerProfileDrawer>;
}
