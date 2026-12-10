"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, RefreshCw, Send } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, MetricCard, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { addAgendaDays, agendaDateKey, parseAgendaDate } from "@/lib/agenda-calendar";
import {
  dailyReportAttempt, dailyReportDate, dailyReportHistoryHref, dailyReportHref, dailyReportSendError, dailyReportTimestamp,
  readDailyReportAttempt, reconcileDailyReportAttempt, todayForDailyReport, type DailyReportAttempt,
} from "@/lib/client-daily-report";
import { fetchInboxJson } from "@/lib/inbox-request";
import styles from "./daily-report.module.css";

type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "ai";
type ReportAction = { id: string; title: string; description: string; href: string; tone: Tone };
type DailyReport = {
  tenantId?: string;
  dateKey: string;
  timezone?: string;
  summaryText: string;
  whatsappText: string;
  ownerName?: string;
  ownerLastFour?: string;
  sendReview?: string;
  sendStatus?: "not_sent" | "sent" | "failed";
  sendError?: string;
  sentAt?: unknown;
  updatedAt?: unknown;
  dataUpdatedAt?: unknown;
  deliveryUpdatedAt?: unknown;
  sentReportDataAt?: unknown;
  sentRecipientName?: string;
  sentRecipientLastFour?: string;
  metrics?: Array<{ id: string; label: string; value: number; detail?: string; tone: Tone }>;
  highlights?: string[];
  alerts?: ReportAction[];
  tomorrowPlan?: ReportAction[];
};
type ReportResponse = {
  ok?: boolean;
  tenantId?: string;
  report?: DailyReport | null;
  error?: string;
  code?: string;
  result?: { sent?: boolean; skipped?: boolean; reason?: string; error?: string; report?: DailyReport };
};
type Operation = "read" | "refresh" | "send";

function displayDate(date: string) {
  return date.split("-").reverse().join("/");
}

function displaySentAt(value: string, timezone?: string) {
  const date = new Date(value);
  const options: Intl.DateTimeFormatOptions = { dateStyle: "short", timeStyle: "short" };
  try {
    return date.toLocaleString("pt-BR", { ...options, timeZone: timezone });
  } catch {
    return date.toLocaleString("pt-BR", options);
  }
}

function displayTimezone(timezone: string) {
  return timezone === "America/Sao_Paulo" ? "Horário de Brasília" : timezone.replaceAll("_", " ");
}

function readRequest<T>(endpoint: string, controller: AbortController, options?: RequestInit) {
  return fetchInboxJson<T>(signal => authedFetch(endpoint, {
    ...options, signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
  }), 20_000);
}

export default function ClienteDailyReportPage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = use(params);
  const { tenant } = useClienteTenant();
  return <DailyReportWorkspace dateKey={dailyReportDate(date)} key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole, date])} />;
}

function DailyReportWorkspace({ dateKey }: { dateKey: string | null }) {
  const { tenant, hasCapability } = useClienteTenant();
  const router = useRouter();
  const search = useSearchParams();
  const tenantId = tenant?.tenantId;
  const range = search.get("rangeDays");
  const fromHistory = search.get("from") === "fechamentos";
  const canSend = hasCapability("manage_settings") && hasCapability("view_metrics");
  const [report, setReport] = useState<DailyReport>();
  const [missing, setMissing] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [busy, setBusy] = useState<Operation | null>("read");
  const [error, setError] = useState("");
  const [deliveryError, setDeliveryError] = useState(false);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<DailyReportAttempt | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [override, setOverride] = useState(false);
  const foreground = useRef<AbortController | null>(null);
  const attemptRef = useRef<DailyReportAttempt | null>(null);
  const storageUnavailable = useRef(false);
  const confirmation = useRef<HTMLDialogElement>(null);
  const attemptKey = JSON.stringify(["cyprian:daily-report-send:v1", tenantId, dateKey]);

  const run = useCallback(async (mode: Operation, shown?: DailyReport, allowUnknown = false) => {
    if (!tenantId || !dateKey || foreground.current || (mode === "send" && !canSend)) return;
    const controller = new AbortController();
    foreground.current = controller;
    const alive = () => !controller.signal.aborted;
    const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/daily-reports";
    const readEndpoint = endpoint + "?dateKey=" + encodeURIComponent(dateKey) + "&stored=1";
    setBusy(mode);
    setError("");
    setDeliveryError(mode === "send" || (mode === "read" && Boolean(shown)));
    setNotice("");

    function storedAttempt() {
      if (storageUnavailable.current) return attemptRef.current;
      try { return readDailyReportAttempt(window.localStorage.getItem(attemptKey)); }
      catch { return attemptRef.current; }
    }

    function remember(attempt: DailyReportAttempt | null, expected?: DailyReportAttempt) {
      if (!attempt && expected) {
        const latest = storedAttempt();
        if (latest && latest.id !== expected.id) {
          if (alive()) setPending(latest);
          return;
        }
      }
      attemptRef.current = attempt;
      try {
        if (attempt) window.localStorage.setItem(attemptKey, JSON.stringify(attempt));
        else window.localStorage.removeItem(attemptKey);
      } catch { storageUnavailable.current = true; }
      if (alive()) setPending(attempt);
    }

    function matches(payload: ReportResponse, row?: DailyReport | null): row is DailyReport {
      return Boolean(row?.dateKey === dateKey && (!payload.tenantId || payload.tenantId === tenantId) && (!row.tenantId || row.tenantId === tenantId));
    }

    async function consult() {
      const { response, payload } = await readRequest<ReportResponse>(readEndpoint, controller);
      if (!alive()) return;
      if (response.ok && payload?.tenantId === tenantId && payload.report === null) {
        setReport(undefined);
        setMissing(true);
        return;
      }
      if (!response.ok || !payload || !matches(payload, payload.report)) {
        if (response.status === 401 || response.status === 403) {
          setReport(undefined);
          setMissing(false);
          setAccessDenied(true);
        }
        if (payload?.code === "daily_report_team_access") throw new Error(payload.error);
        throw new Error("Não foi possível consultar o fechamento.");
      }
      setMissing(false);
      setAccessDenied(false);
      setReport(payload.report);
      return payload.report;
    }

    async function sendOrRefresh() {
      const stored = storedAttempt();
      if (stored && mode === "refresh") {
        setPending(stored);
        setError("Confira o envio anterior antes de atualizar o fechamento.");
        return;
      }

      let previous = shown;
      let started: DailyReportAttempt | undefined;
      if (mode === "send") {
        previous = await consult();
        if (!alive() || !previous) return;
        const priorSend = dailyReportAttempt(previous).sent;
        const shownSend = shown ? dailyReportAttempt(shown).sent : null;
        if (!previous.sendReview || previous.sendReview !== shown?.sendReview || priorSend !== shownSend) {
          if (stored && reconcileDailyReportAttempt(stored, previous) === "sent") remember(null, stored);
          setNotice("O fechamento mudou. Confira a versão atual antes de continuar.");
          return;
        }
        if (stored && !allowUnknown) {
          setPending(stored);
          setReviewed(false);
          return;
        }
        started = { ...dailyReportAttempt(previous), id: globalThis.crypto?.randomUUID?.() || String(Date.now()) };
        remember(started);
        setReviewed(false);
      }

      const { response, payload } = await readRequest<ReportResponse>(endpoint, controller, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "send" ? { dateKey, send: true, expectedReview: previous?.sendReview } : { dateKey }),
      });
      if (!alive()) return;
      if (mode === "refresh") {
        if (response.status === 401 || response.status === 403) {
          setReport(undefined);
          setMissing(false);
          setAccessDenied(true);
          throw new Error(payload?.error || "O acesso ao fechamento mudou.");
        }
        if (!response.ok || !payload || !matches(payload, payload.report)) throw new Error("Não foi possível atualizar o fechamento.");
        setMissing(false);
        setReport(payload.report);
        setNotice(shown ? "Fechamento atualizado." : "Fechamento gerado.");
        return;
      }

      const result = payload?.result;
      const returnedReport = result?.report;
      const hasMatchingResult = payload && matches(payload, returnedReport);
      if (response.ok && result?.sent === true && hasMatchingResult && returnedReport) {
        remember(null, started);
        setReport(returnedReport);
        setNotice("Resumo enviado pelo WhatsApp.");
        return;
      }
      if (response.status === 409 && hasMatchingResult && returnedReport) {
        if (result?.reason !== "daily_report_in_progress") remember(null, started);
        setReport(returnedReport);
        setError(dailyReportSendError(result?.reason));
        return;
      }
      if ((response.ok || response.status === 422) && hasMatchingResult && (result?.skipped || result?.sent === false)) {
        remember(null, started);
        const message = dailyReportSendError(result.reason || result.error);
        setError(message);
        if (returnedReport) setReport(returnedReport);
        return;
      }
      if ([400, 401, 403, 404].includes(response.status)) {
        remember(null, started);
        if (response.status === 401 || response.status === 403) setReport(undefined);
        setError("O envio não foi autorizado para esta empresa e data.");
        return;
      }
      throw new Error("O envio ainda precisa ser conferido.");
    }

    try {
      if (mode === "read") {
        const stored = storedAttempt();
        setPending(stored);
        const current = await consult();
        if (stored && current) {
          const outcome = reconcileDailyReportAttempt(stored, current);
          if (outcome === "unknown") setReviewed(true);
          else {
            remember(null, stored);
            if (outcome === "sent") setNotice("Envio confirmado no histórico do fechamento.");
            if (outcome === "failed") {
              setDeliveryError(true);
              setError(dailyReportSendError(current.sendError));
            }
          }
        }
      } else if (navigator.locks) {
        await navigator.locks.request(attemptKey, { ifAvailable: true }, async lock => {
          if (!alive()) return;
          if (!lock) setNotice("Outra aba está atualizando ou enviando este fechamento.");
          else await sendOrRefresh();
        });
      } else {
        await sendOrRefresh();
      }
    } catch (cause) {
      if (alive()) {
        const message = cause instanceof Error ? cause.message : "";
        setError(mode === "send" && attemptRef.current
          ? "Não foi possível confirmar o envio. Consulte a situação antes de reenviar."
          : message || "Não foi possível concluir a operação.");
      }
    } finally {
      if (foreground.current === controller) {
        foreground.current = null;
        if (alive()) setBusy(null);
      }
    }
  }, [attemptKey, canSend, dateKey, tenantId]);

  useEffect(() => {
    if (dateKey && tenantId) void run("read");
    return () => {
      foreground.current?.abort();
      foreground.current = null;
    };
  }, [dateKey, run, tenantId]);

  const today = todayForDailyReport(new Date(), tenant?.companyTimeZone ?? report?.timezone);
  const selectedDate = parseAgendaDate(dateKey);
  const lastSent = dailyReportTimestamp(report?.sentAt);
  const dataUpdatedAt = dailyReportTimestamp(report?.dataUpdatedAt);
  const sentReportDataAt = dailyReportTimestamp(report?.sentReportDataAt);
  const previewChanged = Boolean(lastSent && dataUpdatedAt && (sentReportDataAt ? sentReportDataAt !== dataUpdatedAt : dataUpdatedAt > lastSent));
  const wasSent = Boolean(lastSent || report?.sendStatus === "sent");
  const reportFailed = report?.sendStatus === "failed";
  const contactEnd = report?.ownerLastFour;
  const recipient = [report?.ownerName, contactEnd ? "final " + contactEnd : ""].filter(Boolean).join(" · ");
  const sentRecipient = [report?.sentRecipientName, report?.sentRecipientLastFour ? "final " + report.sentRecipientLastFour : ""].filter(Boolean).join(" · ");
  const canOpenSettings = tenantId && hasCapability("manage_settings");
  const settingsHref = "/cliente/painel/configuracoes/empresa?" + new URLSearchParams({ tenantId: tenantId ?? "", secao: "resumo" });

  function moveTo(day: string) {
    const next = dailyReportDate(day);
    if (next && next <= today && next !== dateKey) router.push(dailyReportHref(tenantId, range, next, fromHistory));
  }

  function prepareSend(allowUncertain = false) {
    setOverride(allowUncertain);
    confirmation.current?.showModal();
  }

  return (
    <div className={"client-daily-page space-y-4 pb-10 " + styles.page}>
      <header className={styles.header}>
        <div>
          <Link href={fromHistory && !accessDenied ? dailyReportHistoryHref(tenantId, range, dateKey) : dailyReportHref(tenantId, range)}
            className={styles.back}><ArrowLeft size={16} aria-hidden="true" /> {fromHistory && !accessDenied ? "Fechamentos diários" : "Relatórios"}</Link>
          <h1>Fechamento do dia</h1>
        </div>
        {report ? <div className={styles.actions}>
          <ClientActionButton type="button" disabled={Boolean(busy) || Boolean(pending)} onClick={() => void run("refresh", report)}>
            <RefreshCw size={16} aria-hidden="true" /> Atualizar dados
          </ClientActionButton>
          <a href="#envio-whatsapp" className={styles.settings}>Ir para envio</a>
        </div> : null}
      </header>

      {!accessDenied ? <div className={styles.dateBar}>
        <div className={styles.dateButtons} aria-label="Navegação por data" role="group">
          <button type="button" aria-label="Dia anterior" disabled={!selectedDate} onClick={() => selectedDate && moveTo(agendaDateKey(addAgendaDays(selectedDate, -1)))}>
            <ChevronLeft size={19} aria-hidden="true" />
          </button>
          <button type="button" aria-pressed={dateKey === today} onClick={() => moveTo(today)}>Hoje</button>
          <button type="button" aria-label="Dia seguinte" disabled={!selectedDate || !dateKey || dateKey >= today} onClick={() => selectedDate && moveTo(agendaDateKey(addAgendaDays(selectedDate, 1)))}>
            <ChevronRight size={19} aria-hidden="true" />
          </button>
        </div>
        <input type="date" aria-label="Data do fechamento" className="client-input" value={dateKey ?? ""} max={today} onChange={event => moveTo(event.target.value)} />
        <p aria-live="polite">{dateKey ? displayDate(dateKey) : "Selecione uma data"}{report?.timezone ? " · " + displayTimezone(report.timezone) : ""}</p>
      </div> : null}

      {!dateKey ? <PanelCard className={styles.panel}>
        <p role="alert">A data deste endereço é inválida. Escolha uma data no calendário ou abra o fechamento de hoje.</p>
      </PanelCard> : null}
      {dateKey && busy ? <p role="status" className={styles.feedback}>
        <Loader2 size={16} aria-hidden="true" className="animate-spin" />
        {busy === "send" ? "Enviando resumo…" : busy === "refresh" ? "Atualizando fechamento…" : "Consultando fechamento…"}
      </p> : null}
      {error && (!deliveryError || !report) ? <p role="alert" className={styles.error}>{error}</p> : null}
      {notice ? <p role="status" className={styles.feedback}>{notice}</p> : null}
      {dateKey && !report && !busy && error && !accessDenied ? <ClientActionButton type="button" onClick={() => void run("read")}>Tentar novamente</ClientActionButton> : null}
      {missing && !busy && !error ? <PanelCard className={styles.panel}>
        <h2>{dateKey === today ? "O fechamento de hoje ainda não foi gerado" : "Dia sem fechamento salvo"}</h2>
        {dateKey === today ? <ClientActionButton type="button" className="mt-3" onClick={() => void run("refresh")}>
          Gerar fechamento
        </ClientActionButton> : <p className="mt-2 text-sm">Consulte outra data no histórico.</p>}
        <Link href={dailyReportHistoryHref(tenantId, range)} className={styles.back + " mt-3"}>Ver histórico</Link>
      </PanelCard> : null}

      {report ? <>
        <PanelCard className={styles.panel}>
          <h2>Resumo</h2>
          <p className="mt-2 text-sm leading-6 text-[var(--cliente-card-text-muted)]">{report.summaryText}</p>
          {dataUpdatedAt ? <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">Dados consultados em {displaySentAt(dataUpdatedAt, report.timezone)}.</p> : null}
        </PanelCard>
        {report.metrics?.length ? <section aria-label="Indicadores do dia" className={styles.metrics}>
          {report.metrics.map(metric => <MetricCard key={metric.id} label={metric.label} value={metric.value.toLocaleString("pt-BR")} trend={metric.detail}
            tone={metric.tone === "ai" ? "ai" : "neutral"} />)}
        </section> : null}
        <div className={styles.columns}>
          <PanelCard className={styles.panel}>
            <h2>Pontos de atenção</h2>
            <ActionList items={report.alerts ?? []} empty="Sem alertas críticos no fechamento." />
          </PanelCard>
          <PanelCard className={styles.panel}>
            <h2>Plano para o próximo dia</h2>
            <ActionList items={report.tomorrowPlan ?? []} empty="Sem ações pendentes para o próximo dia." />
          </PanelCard>
        </div>
        {report.highlights?.length ? <details className={styles.fold}>
          <summary>Destaques do dia</summary>
          <ul className="mt-2 grid gap-2">{report.highlights.map((text, index) => <li key={index} className="text-sm">{text}</li>)}</ul>
        </details> : null}

        <PanelCard className={styles.panel}>
          <div className={styles.sendHeader}>
            <h2 id="envio-whatsapp" tabIndex={-1}>Envio por WhatsApp</h2>
            <StateBadge label={pending ? "Envio a conferir" : reportFailed ? "Última tentativa falhou" : wasSent ? "Enviado" : "Ainda não enviado"}
              tone={pending ? "warning" : reportFailed ? "danger" : wasSent ? "success" : "neutral"} />
          </div>
          {lastSent ? <p className="mt-2 text-sm">Último envio registrado em {displaySentAt(lastSent, report.timezone)}.</p> : null}
          {lastSent && sentRecipient && canSend ? <p className="mt-1 text-sm">Destinatário desse envio · {sentRecipient}</p> : null}
          {deliveryError && error ? <p role="alert" className={`${styles.error} mt-2`}>{error}</p>
            : reportFailed ? <p className="mt-2 text-sm">{dailyReportSendError(report.sendError)}</p> : null}
          {canSend && recipient ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">
            Destino da prévia · {recipient}
          </p> : null}
          <details className={styles.preview}>
            <summary>Prévia da mensagem atual</summary>
            {previewChanged ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Esta prévia usa dados atualizados após a versão do último envio.</p> : null}
            <p className={styles.message}>{report.whatsappText}</p>
          </details>
          <div className={styles.actions}>
            {pending ? <ClientActionButton type="button" onClick={() => void run("read", report)} disabled={Boolean(busy)}>Conferir envio</ClientActionButton> : null}
            {canSend && (!pending || reviewed) ? <ClientActionButton type="button" tone={!pending ? "primary" : "secondary"}
              disabled={Boolean(busy) || !report.sendReview} onClick={() => prepareSend(Boolean(pending))}>
              <Send size={15} aria-hidden="true" /> {pending ? "Preparar novo envio" : wasSent ? "Reenviar resumo" : "Enviar resumo"}
            </ClientActionButton> : null}
            {canOpenSettings ? <Link href={settingsHref} className={styles.settings}>Configurar envio</Link> : null}
          </div>
          {pending ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">A confirmação da tentativa anterior ainda está pendente. Confira a situação ou confirme o recebimento com o responsável.</p> : null}
          {!canSend ? <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">O envio está disponível para quem gerencia as configurações da empresa.</p> : null}
        </PanelCard>
      </> : null}

      <dialog className={styles.dialog} ref={confirmation} aria-labelledby="daily-send-title">
        <h2 id="daily-send-title">{wasSent || override ? "Confirmar novo envio" : "Enviar resumo pelo WhatsApp"}</h2>
        <p>O resumo de {dateKey ? displayDate(dateKey) : "hoje"} será enviado pelo WhatsApp.</p>
        {recipient ? <p>Destinatário · <strong>{recipient}</strong></p> : null}
        {override ? <p>Como a tentativa anterior segue sem confirmação, um novo envio pode chegar em duplicidade. Confira com o responsável antes de continuar.</p> : null}
        <div className={styles.actions}>
          <ClientActionButton type="button" onClick={() => confirmation.current?.close()}>Cancelar</ClientActionButton>
          <ClientActionButton type="button" tone="primary" onClick={() => {
            confirmation.current?.close();
            void run("send", report, override);
          }}>Confirmar envio</ClientActionButton>
        </div>
      </dialog>
    </div>
  );
}

function ActionList({ items, empty }: { items: ReportAction[]; empty: string }) {
  if (!items.length) return <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{empty}</p>;
  return <ul className={styles.actionList}>
    {items.map(item => <li key={item.id}>
      <Link href={item.href}>
        <span><strong>{item.title}</strong><span>{item.description}</span></span>
        <ChevronRight size={17} aria-hidden="true" />
      </Link>
    </li>)}
  </ul>;
}
