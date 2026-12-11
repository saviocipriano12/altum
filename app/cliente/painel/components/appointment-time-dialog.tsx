"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { readAppointmentCustomerNoticeKind, type AppointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { fetchInboxJson } from "@/lib/inbox-request";
import { appointmentRevision, readCurrentAppointment, type EditableAppointment } from "@/lib/appointment-update";
import { canApplyCustomerAppointmentPreference, formatCustomerAppointmentDay } from "@/lib/appointment-preference";
import { appointmentDateTimeInput, appointmentTimeZone, parseAppointmentDateTime } from "@/lib/appointment-clock";
import { resolveCompanyTimeZone } from "@/lib/company-time-zone";
import { differentCompanyTimeZone, formatLocalCalendarRange, formatLocalCalendarTime } from "@/lib/local-calendar-time";
import type { AppointmentCustomerReview, AppointmentSchedulingEvidence } from "@/lib/appointment-request";
import { CrmButton, CrmInput } from "./crm-workspace";
import { ExternalCalendarAvailability } from './external-calendar-availability';
import { CustomerProfileDrawer } from "./customer-profile-drawer";

const DEFAULT_DURATION = 60 * 60_000;

export function canRescheduleAppointment(appointment: EditableAppointment) {
  return ["scheduled", "confirmed"].includes(appointment.status || "scheduled");
}

function appointmentRange(item: EditableAppointment) {
  const recordedStart = item.startAt ? new Date(item.startAt) : null;
  const start = recordedStart && Number.isFinite(recordedStart.getTime())
    ? recordedStart : new Date(Math.ceil(Date.now() / DEFAULT_DURATION) * DEFAULT_DURATION);
  const length = item.endAt ? Date.parse(item.endAt) - start.getTime() : 0;
  const duration = Number.isFinite(length) && length >= 60_000 ? length : DEFAULT_DURATION;
  return { start, end: new Date(start.getTime() + duration), duration };
}

export function AppointmentTimeDialog({ tenantId, appointment, confirmationReview, onDismiss, onConfirm }: {
  tenantId: string;
  appointment: EditableAppointment;
  confirmationReview?: AppointmentCustomerReview;
  onDismiss: (refresh?: boolean) => void;
  onConfirm: (startAt: Date, wasDraft: boolean, publicationQueued?: boolean, noticeKind?: AppointmentCustomerNoticeKind | null) => void;
}) {
  const { tenant } = useClienteTenant();
  const companyTimeZone = resolveCompanyTimeZone(tenant?.companyTimeZone);
  const showDeviceTime = Boolean(differentCompanyTimeZone(companyTimeZone));
  const confirmingReservedTime = confirmationReview !== undefined;
  const confirmingDraft = appointment.status === "draft";
  const needsNewTime = confirmingDraft && appointment.requestedByCustomer && !appointment.startAt;
  const [baseline, setBaseline] = useState(appointment);
  const [start, setStart] = useState(() => needsNewTime ? "" : appointmentDateTimeInput(appointmentRange(appointment).start, companyTimeZone));
  const [end, setEnd] = useState(() => needsNewTime ? "" : appointmentDateTimeInput(appointmentRange(appointment).end, companyTimeZone));
  const [endEdited, setEndEdited] = useState(false);
  const pending = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState<"saving" | "checking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsReview, setNeedsReview] = useState(() => !appointmentRevision(appointment));
  const [latest, setLatest] = useState<EditableAppointment | null | undefined>(undefined);
  const [customerReview, setCustomerReview] = useState<AppointmentCustomerReview | null>(() => confirmationReview ?? null);
  const [scheduling, setScheduling] = useState<AppointmentSchedulingEvidence>();
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const usedCustomerPreference = useRef(false);
  const [reviewedCustomerRevision, setReviewedCustomerRevision] = useState<string>();
  const customerReviewPanel = useRef<HTMLElement>(null);
  const mustReviewCustomer = customerReview !== null && customerReview.revision !== reviewedCustomerRevision;

  const original = appointmentRange(baseline);
  const reviewedPreference = baseline.customerAppointmentPreference;
  const reviewingRequest = confirmingDraft && baseline.requestedByCustomer === true && !needsReview;
  const sourcesChecking = reviewingRequest && scheduling === undefined && !sourceError;
  const requestedDay = reviewingRequest && scheduling?.state === "day" ? formatCustomerAppointmentDay(baseline.customerAppointmentDay) : null;
  const canShowPreference = reviewingRequest && reviewedPreference && scheduling?.state === "time" &&
    canApplyCustomerAppointmentPreference(reviewedPreference);
  const startDate = confirmingReservedTime ? baseline.startAt && new Date(baseline.startAt) : parseAppointmentDateTime(start, companyTimeZone);
  const endDate = confirmingReservedTime ? baseline.endAt && new Date(baseline.endAt) : parseAppointmentDateTime(end, companyTimeZone);
  const validRange = startDate instanceof Date && endDate instanceof Date && endDate > startDate;
  const unchanged = !confirmingReservedTime && !confirmingDraft && start === appointmentDateTimeInput(original.start, companyTimeZone) &&
    end === appointmentDateTimeInput(original.end, companyTimeZone);
  const canReviewLatest = latest && (confirmingReservedTime ? latest.status === "scheduled" : confirmingDraft
    ? latest.status === "draft" : canRescheduleAppointment(latest)) && appointmentRevision(latest);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (!reviewingRequest) return;
    const controller = new AbortController();
    const { signal } = controller;
    const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(baseline.id);
    void fetchInboxJson<{
      appointmentId?: string; expectedRevision?: string; customerReview?: AppointmentCustomerReview | null;
      scheduling?: AppointmentSchedulingEvidence;
    }>(deadline => authedFetch(endpoint, { signal: AbortSignal.any([signal, deadline]) }), 15_000)
      .then(({response, payload}) => {
        if (signal.aborted) return;
        if (!response.ok || payload.appointmentId !== baseline.id || !payload.scheduling) {
          setSourceError("Não foi possível conferir as mensagens deste pedido.");
          return;
        }
        if (payload.expectedRevision !== baseline.expectedRevision) {
          setNeedsReview(true);
          return;
        }
        setScheduling(payload.scheduling);
        setCustomerReview(payload.customerReview ?? null);
      })
      .catch(() => { if (!signal.aborted) setSourceError("Não foi possível conferir as mensagens deste pedido."); });
    return () => controller.abort();
  }, [baseline.id, baseline.expectedRevision, reviewingRequest, sourceAttempt, tenantId]);

  useEffect(() => {
    if (customerReview && customerReview !== confirmationReview) customerReviewPanel.current?.focus();
  }, [customerReview, confirmationReview]);

  function dismiss() {
    if (!pending.current) onDismiss(needsReview);
  }

  async function readLatest() {
    setBusy("checking");
    setError(null);
    setLatest(undefined);
    try {
      const current = await readCurrentAppointment(tenantId, appointment);
      if (active.current) setLatest(current);
    } catch {
      if (active.current) setError("Não foi possível consultar o compromisso. Tente novamente.");
    }
  }

  async function reloadAppointment() {
    if (pending.current) return;
    pending.current = true;
    await readLatest();
    pending.current = false;
    if (active.current) setBusy(null);
  }

  function acceptLatest() {
    if (!latest || !canReviewLatest) return;
    setBaseline(latest);
    setNeedsReview(false);
    setError(null);
    setCustomerReview(null);
    setScheduling(undefined);
    setSourceError(null);
    setReviewedCustomerRevision(undefined);
  }

  function clearAppliedPreference() {
    if (!usedCustomerPreference.current) return;
    usedCustomerPreference.current = false;
    setStart("");
    setEnd("");
    setEndEdited(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || needsReview || unchanged || mustReviewCustomer || sourcesChecking) return;
    if (!validRange) {
      setError("Escolha um início e um fim válidos. O fim deve ser depois do início.");
      return;
    }
    const revision = appointmentRevision(baseline);
    if (!revision) {
      setNeedsReview(true);
      return;
    }
    pending.current = true;
    setBusy("saving");
    setError(null);
    try {
      const { response, payload } = await fetchInboxJson<{
        ok?: boolean; appointmentId?: string; code?: string; error?: string; customerReview?: AppointmentCustomerReview; googleCalendarPublicationQueued?: boolean; customerNoticeKind?: AppointmentCustomerNoticeKind;
      }>((signal) => authedFetch(
        "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(appointment.id),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...revision,
            reviewedCustomerRevision,
            ...(confirmingReservedTime ? { status: "confirmed" } : {
              ...(confirmingDraft ? { status: "scheduled" } : {}),
              startAt: startDate.toISOString(),
              endAt: endDate.toISOString(),
            }),
          }),
          signal,
        },
      ), 20_000);
      if (!active.current) return;
      if (response.status === 403 || response.status === 404) {
        setNeedsReview(true);
        setLatest(null);
        return;
      }
      if (response.status === 409 && payload?.code === "appointment_version_conflict") {
        clearAppliedPreference();
        setNeedsReview(true);
        await readLatest();
        return;
      }
      if (response.status === 409 && payload.customerReview) {
        if (payload.customerReview.scheduling?.state !== "time") clearAppliedPreference();
        setSourceError(null);
        setScheduling(payload.customerReview.scheduling);
        setCustomerReview(payload.customerReview);
        setReviewedCustomerRevision(undefined);
        return;
      }
      if (response.status === 409 && payload?.code === "appointment_customer_request_unavailable") {
        clearAppliedPreference();
        setScheduling({state: "outdated"});
      }
      if (!response.ok || payload?.ok !== true || payload.appointmentId !== appointment.id) {
        throw new Error(payload?.error || "Não foi possível confirmar o horário. Tente novamente.");
      }
      onConfirm(startDate, confirmingDraft, payload.googleCalendarPublicationQueued, readAppointmentCustomerNoticeKind(payload.customerNoticeKind));
    } catch (caught) {
      if (active.current) {
        setError(caught instanceof TypeError
          ? "Perdemos a resposta. Tente novamente com o mesmo horário para conferir o agendamento."
          : caught instanceof Error ? caught.message : "Não foi possível confirmar o horário. Tente novamente.");
      }
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  return (
    <CustomerProfileDrawer open width="md" title={confirmingReservedTime ? "Confirmar reunião" : confirmingDraft ? "Definir data e horário" : "Reagendar compromisso"}
      subtitle={baseline.leadName || undefined} showAvatar={!confirmingReservedTime} onClose={dismiss}
      initialFocusRef={confirmingReservedTime ? customerReviewPanel : undefined}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <CrmButton type="button" onClick={dismiss} disabled={!!busy}>{confirmingReservedTime ? "Voltar à agenda" : "Cancelar"}</CrmButton>
        <CrmButton type="submit" form="appointment-time" tone="primary" disabled={!!busy || needsReview || unchanged || mustReviewCustomer || sourcesChecking || !validRange}>
          {busy === "saving" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "saving" ? "Salvando…" : confirmingReservedTime ? "Confirmar horário" : confirmingDraft ? "Agendar" : "Salvar novo horário"}
        </CrmButton>
      </div>}>
      <form id="appointment-time" noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-[var(--cliente-card-text)]">{baseline.title || "Compromisso com o cliente"}</h2>
          {confirmingDraft && baseline.requestedByCustomer && baseline.notes && <div className="space-y-1 text-sm">
            <p className="font-medium">Pedido original</p>
            <p className="whitespace-pre-wrap break-words text-[var(--cliente-card-text-muted)]">{baseline.notes}</p>
          </div>}
          {confirmingDraft && baseline.customerRequestUpdate && !customerReview && <div className="space-y-1 text-sm">
            <p className="font-medium">Resposta mais recente do cliente</p>
            <p className="whitespace-pre-wrap break-words text-[var(--cliente-card-text-muted)]">{baseline.customerRequestUpdate.text}</p>
          </div>}
          {confirmingReservedTime && !needsReview && validRange && <div className="space-y-1 text-sm text-[var(--cliente-card-text-muted)]">
            <p className="font-medium">Horário reservado no fuso da empresa</p>
            <p>{formatLocalCalendarRange(startDate, endDate, companyTimeZone)}</p>
            {showDeviceTime && <p>No seu aparelho · {formatLocalCalendarRange(startDate, endDate)}</p>}
          </div>}
          {!confirmingReservedTime && !confirmingDraft && <div className="text-sm text-[var(--cliente-card-text-muted)]">
            <p>Início atual · {formatLocalCalendarTime(baseline.startAt, "Sem data", companyTimeZone)}</p>
            {baseline.endAt && <p>Fim atual · {formatLocalCalendarTime(baseline.endAt, "Sem data", companyTimeZone)}</p>}
          </div>}
        </div>
        {sourcesChecking && <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">Conferindo o pedido do cliente…</p>}
        {reviewingRequest && sourceError && <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status" className="text-[var(--cliente-card-text-muted)]">{sourceError}</p>
          <CrmButton type="button" disabled={!!busy} onClick={() => {
            setSourceError(null);
            setSourceAttempt(attempt => attempt + 1);
          }}>Conferir novamente</CrmButton>
        </div>}
        {customerReview && !needsReview && <section ref={customerReviewPanel} tabIndex={-1} aria-labelledby="appointment-new-messages"
          className="space-y-3 rounded-xl border border-[var(--cliente-border)] p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cliente-primary)]">
          <h3 id="appointment-new-messages" className="font-semibold" role="status">
            {confirmingReservedTime ? "Confira as respostas do cliente" : "O cliente respondeu depois do pedido"}
          </h3>
          {customerReview.messages.map((message) => <blockquote key={message.id} className="whitespace-pre-wrap break-words border-l-2 border-[var(--cliente-border)] pl-2">{message.text}</blockquote>)}
          <a href={customerReview.conversationHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-medium underline">
            {customerReview.messageCount > customerReview.messages.length ? "Ler todas as novas mensagens"
              : scheduling?.state === "day" && customerReview.conversationHref === scheduling.dayHref ? "Ver mensagem com o dia"
                : scheduling?.state === "time" && customerReview.conversationHref === scheduling.timeHref ? "Ver mensagem com o horário"
                  : "Abrir conversa"}
          </a>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={!mustReviewCustomer} disabled={!!busy} onChange={event => {
              setReviewedCustomerRevision(event.target.checked ? customerReview.revision : undefined);
            }} />
            Conferi as mensagens do cliente
          </label>
        </section>}
        {requestedDay && scheduling?.state === "day" && <section className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm" aria-label="Dia pedido pelo cliente">
          <h3 className="font-semibold">Dia pedido pelo cliente</h3>
          <p>{requestedDay}</p>
          <p className="text-[var(--cliente-card-text-muted)]">Ainda falta combinar o horário.</p>
          {customerReview?.conversationHref !== scheduling.dayHref && (
            <a href={scheduling.dayHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-medium underline">Ver mensagem com o dia</a>
          )}
        </section>}
        {reviewingRequest && scheduling?.state === "outdated" && <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">
          Confira as mensagens antes de usar a data ou o horário registrado neste pedido.
        </p>}
        {canShowPreference && scheduling?.state === "time" && <section className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm" aria-label="Horário pedido pelo cliente">
          <h3 className="font-semibold">Horário pedido pelo cliente</h3>
          <p>{formatLocalCalendarTime(reviewedPreference.startAt, "Sem data", appointmentTimeZone(reviewedPreference.timeZone) ?? companyTimeZone)}</p>
          <p className="text-[var(--cliente-card-text-muted)]">
            {reviewedPreference.conflict ? "Esse horário estava ocupado na agenda interna quando o cliente pediu." : "Confira a disponibilidade antes de agendar."}
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <CrmButton type="button" disabled={!!busy || mustReviewCustomer}
              onClick={() => {
                usedCustomerPreference.current = true;
                setStart(appointmentDateTimeInput(new Date(reviewedPreference.startAt), companyTimeZone));
                setEnd(appointmentDateTimeInput(new Date(reviewedPreference.endAt), companyTimeZone));
                setEndEdited(false);
                setError(null);
              }}>Usar horário pedido</CrmButton>
            {scheduling.dayHref && (
              <a href={scheduling.dayHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-medium underline">Ver mensagem com o dia</a>
            )}
            {customerReview?.conversationHref !== scheduling.timeHref && (
              <a href={scheduling.timeHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-medium underline">Ver mensagem com o horário</a>
            )}
          </div>
        </section>}
        {!needsReview && !confirmingReservedTime && <fieldset disabled={!!busy || sourcesChecking} className="min-w-0 space-y-3">
          <legend className="mb-2 text-sm font-semibold text-[var(--cliente-card-text)]">Horário no fuso da empresa</legend>
          <label className="grid gap-1.5 text-sm font-semibold">
            Início
            <CrmInput required type="datetime-local" value={start} onChange={(event) => {
              usedCustomerPreference.current = false;
              const next = parseAppointmentDateTime(event.target.value, companyTimeZone);
              setStart(event.target.value);
              if (!endEdited && next) setEnd(appointmentDateTimeInput(new Date(next.getTime() + original.duration), companyTimeZone));
              setError(null);
            }} className="!min-h-11 w-full min-w-0 !text-base" />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Fim
            <CrmInput required type="datetime-local" value={end} onChange={(event) => {
              usedCustomerPreference.current = false;
              setEnd(event.target.value);
              setEndEdited(true);
              setError(null);
            }} className="!min-h-11 w-full min-w-0 !text-base" />
          </label>
          {startDate && endDate && endDate > startDate && (
            <div role="status" className="flex items-start gap-2 rounded-xl bg-[var(--cliente-surface-muted)] p-3 text-sm">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <div className="space-y-2">
                <p>
                  Início · {formatLocalCalendarTime(startDate, "Sem data", companyTimeZone)}<br />
                  Fim · {formatLocalCalendarTime(endDate, "Sem data", companyTimeZone)}
                </p>
                {showDeviceTime ? <p><strong>No seu aparelho</strong><br />
                  Início · {formatLocalCalendarTime(startDate)}<br />Fim · {formatLocalCalendarTime(endDate)}
                </p> : null}
              </div>
            </div>
          )}
          <p className="text-xs text-[var(--cliente-card-text-muted)]">
            {(start && !startDate) || (end && !endDate)
              ? "Escolha horários válidos e sem ambiguidade no fuso da empresa."
              : "Se você enviou um convite por outro calendário, atualize-o lá também."}
          </p>
        </fieldset>}
        {!needsReview && <ExternalCalendarAvailability key={tenantId} tenantId={tenantId} start={startDate || null} end={endDate || null} />}
        {needsReview && <div role="status" className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
          {busy === "checking" ? <p>Consultando o compromisso…</p> : latest === null || (latest && !canReviewLatest) ? (
            <p>O compromisso já foi tratado ou não está mais disponível para este ajuste.</p>
          ) : canReviewLatest && latest ? (
            <>
              <p>O compromisso mudou enquanto você editava. Confira o horário atual antes de confirmar.</p>
              <p className="font-semibold">{formatLocalCalendarTime(latest.startAt, "Sem data", companyTimeZone)}</p>
              <CrmButton type="button" onClick={acceptLatest}>Usar versão atual</CrmButton>
            </>
          ) : (
            <>
              <p>Consulte o compromisso antes de salvar.</p>
              <CrmButton type="button" onClick={() => void reloadAppointment()}>Consultar compromisso</CrmButton>
            </>
          )}
        </div>}
        {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
      </form>
    </CustomerProfileDrawer>
  );
}
