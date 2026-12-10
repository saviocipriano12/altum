"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Loader2 } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, PanelCard } from "@/app/cliente/painel/components/ui";
import { authedFetch } from "@/app/lib/authed-fetch";
import { dailyReportDate, dailyReportDays, dailyReportHref, type DailyReportHistory } from "@/lib/client-daily-report";
import { commercialReportRange } from "@/lib/client-report-summary";
import { hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { fetchInboxJson } from "@/lib/inbox-request";
import styles from "../commercial-reports.module.css";

const pageSize = 7;
const dateLabel = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" });

function calendarDate(dateKey: string) {
  return new Date(`${dateKey}T00:00:00Z`);
}

export default function DailyReportHistoryPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const params = useSearchParams();
  const range = commercialReportRange(params.get("rangeDays"));
  const selected = dailyReportDate(params.get("day"));
  const canRead = Boolean(tenant && hasTeamWideCommercialAccess({ role: tenant.tenantRole, capabilities: tenant.capabilities ?? [] }));
  return <div className="client-daily-page space-y-4 pb-10">
    <header className={styles.header}>
      <div>
        <Link href={dailyReportHref(tenant?.tenantId, String(range))} className={styles.actionLink}>
          <ArrowLeft size={16} aria-hidden="true" /> Relatórios
        </Link>
        <h1 className="mt-3">Fechamentos diários</h1>
      </div>
    </header>
    {tenant?.tenantId && canRead && hasCapability("view_metrics") ? (
      <History key={JSON.stringify([tenant.tenantId, tenant.userId, range, selected])} tenantId={tenant.tenantId} range={range} selected={selected} />
    ) : <PanelCard className={styles.section}>O fechamento diário está disponível para quem acompanha os resultados da equipe.</PanelCard>}
  </div>;
}

function History({ tenantId, range, selected }: { tenantId: string; range: number; selected: string | null }) {
  const [history, setHistory] = useState<DailyReportHistory>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(pageSize);
  const selectedRow = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/daily-reports?view=history&rangeDays=${range}`;
    void fetchInboxJson<DailyReportHistory & { tenantId?: string; error?: string }>(signal => authedFetch(endpoint, {
      signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
    }), 18_000).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) setHistory(undefined);
      if (!response.ok || payload?.tenantId !== tenantId || !dailyReportDate(payload.today) || !Array.isArray(payload.entries)) {
        throw new Error(payload?.error || "Não foi possível consultar os fechamentos.");
      }
      setHistory(payload);
      const selectedIndex = selected ? dailyReportDays(payload.today, range).indexOf(selected) : -1;
      if (selectedIndex >= pageSize) setVisible((Math.floor(selectedIndex / pageSize) + 1) * pageSize);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Não foi possível consultar os fechamentos.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [attempt, range, selected, tenantId]);

  useEffect(() => {
    if (loading) return;
    selectedRow.current?.focus({ preventScroll: true });
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [loading]);

  const days = history ? dailyReportDays(history.today, range) : [];
  const savedByDay = new Map(history?.entries.map(entry => [entry.dateKey, entry]));
  const latest = history?.entries[0];
  const openDay = (date: string) => dailyReportHref(tenantId, String(range), date, true);

  return <>
    <div className={styles.periodBar}>
      <p className="text-sm text-[var(--cliente-card-text-muted)]">Empresa · Últimos {range} dias</p>
      {history ? <Link href={openDay(history.today)} className={styles.actionLink}>Consultar hoje</Link> : null}
    </div>
    {loading ? <p role="status" className="flex items-center gap-2 text-sm">
      <Loader2 size={16} aria-hidden="true" className="animate-spin" /> Consultando fechamentos…
    </p> : null}
    {error ? <div className={styles.alert}>
      <p role="alert">{error}</p>
      <ClientActionButton className="mt-2" type="button" onClick={() => {
        setError("");
        setLoading(true);
        setAttempt(value => value + 1);
      }}>Tentar novamente</ClientActionButton>
    </div> : null}

    {history ? <>
      {latest && !savedByDay.has(history.today) ? <PanelCard className={styles.section}>
        <div className={styles.sectionTitle}>
          <div>
            <h2>Último fechamento salvo</h2>
            <p className="text-sm text-[var(--cliente-card-text-muted)]">{shortDate.format(calendarDate(latest.dateKey))}</p>
          </div>
          <Link href={openDay(latest.dateKey)} className={styles.actionLink}>Abrir fechamento</Link>
        </div>
      </PanelCard> : null}
      <PanelCard className={styles.section}>
        <ol className={styles.closingList} aria-label="Fechamentos por data">
          {days.slice(0, visible).map(day => {
            const item = savedByDay.get(day);
            const title = dateLabel.format(calendarDate(day));
            const status = !item ? day === history.today ? "Aguardando fechamento" : "Sem fechamento salvo"
              : item.wonDeals === undefined ? "Fechamento salvo"
                : item.wonDeals === 0 ? "Nenhuma oportunidade ganha"
                  : item.wonDeals === 1 ? "1 oportunidade ganha" : `${item.wonDeals.toLocaleString("pt-BR")} oportunidades ganhas`;
            return <li key={day}>
              {item ? <Link href={openDay(day)} className={styles.closingRow}
                ref={day === selected ? selectedRow : undefined} data-selected={day === selected ? true : undefined}>
                <span><time dateTime={day}>{title}</time><span>{status}</span></span>
                <ChevronRight size={17} aria-hidden="true" />
              </Link> : <div className={styles.closingRow}><span><time dateTime={day}>{title}</time><span>{status}</span></span></div>}
            </li>;
          })}
        </ol>
        {visible < days.length ? <ClientActionButton type="button" className="mt-2" onClick={() => setVisible(value => value + pageSize)}>
          Ver mais dias
        </ClientActionButton> : null}
      </PanelCard>
    </> : null}
  </>;
}
