"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { formatLocalCalendarTime, localDateTimeInput, parseLocalDateTime } from "@/lib/local-calendar-time";
import { CrmButton, CrmInput } from "./crm-workspace";
import { CustomerProfileDrawer } from "./customer-profile-drawer";

export type AppointmentTimeRecord = {
  id: string;
  leadId?: string | null;
  leadName?: string | null;
  title?: string;
  status?: string;
  startAt?: string | null;
  endAt?: string | null;
  version?: number;
  expectedRevision?: string;
};

const DEFAULT_DURATION = 60 * 60_000;

export function canRescheduleAppointment(appointment: AppointmentTimeRecord) {
  return ["scheduled", "confirmed"].includes(appointment.status || "scheduled");
}

function appointmentRange(item: AppointmentTimeRecord) {
  const recordedStart = item.startAt ? new Date(item.startAt) : null;
  const start = recordedStart && Number.isFinite(recordedStart.getTime())
    ? recordedStart : new Date(Math.ceil(Date.now() / DEFAULT_DURATION) * DEFAULT_DURATION);
  const length = item.endAt ? Date.parse(item.endAt) - start.getTime() : 0;
  const duration = Number.isFinite(length) && length >= 60_000 ? length : DEFAULT_DURATION;
  return { start, end: new Date(start.getTime() + duration), duration };
}

function revisionOf(item: AppointmentTimeRecord) {
  const expectedVersion = Number.isInteger(item.version) && Number(item.version) >= 0 ? item.version : undefined;
  const expectedRevision = typeof item.expectedRevision === "string" && /^\d+:\d{1,9}$/.test(item.expectedRevision)
    ? item.expectedRevision : undefined;
  return expectedVersion === undefined && expectedRevision === undefined ? null : { expectedVersion, expectedRevision };
}

export function AppointmentTimeDialog({ tenantId, appointment, onDismiss, onConfirm }: {
  tenantId: string;
  appointment: AppointmentTimeRecord;
  onDismiss: (refresh?: boolean) => void;
  onConfirm: (startAt: Date, wasDraft: boolean) => void;
}) {
  const confirmingDraft = appointment.status === "draft";
  const [baseline, setBaseline] = useState(appointment);
  const [start, setStart] = useState(() => localDateTimeInput(appointmentRange(appointment).start));
  const [end, setEnd] = useState(() => localDateTimeInput(appointmentRange(appointment).end));
  const [endEdited, setEndEdited] = useState(false);
  const pending = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState<"saving" | "checking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsReview, setNeedsReview] = useState(() => !revisionOf(appointment));
  const [latest, setLatest] = useState<AppointmentTimeRecord | null | undefined>(undefined);

  const original = appointmentRange(baseline);
  const startDate = parseLocalDateTime(start);
  const endDate = parseLocalDateTime(end);
  const unchanged = !confirmingDraft && start === localDateTimeInput(original.start) && end === localDateTimeInput(original.end);
  const canReviewLatest = latest && (confirmingDraft ? latest.status === "draft" : canRescheduleAppointment(latest)) && revisionOf(latest);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function dismiss() {
    if (!pending.current) onDismiss(needsReview);
  }

  async function readLatest() {
    setBusy("checking");
    setError(null);
    setLatest(undefined);
    try {
      const query = new URLSearchParams({ appointmentId: appointment.id });
      if (appointment.leadId) query.set("leadId", appointment.leadId);
      const { response, payload } = await fetchInboxJson<{ items?: AppointmentTimeRecord[] }>((signal) =>
        authedFetch("/api/tenant/" + encodeURIComponent(tenantId) + "/appointments?" + query, { signal }), 15_000);
      if (!active.current) return;
      if ([403, 404].includes(response.status)) {
        setLatest(null);
        return;
      }
      if (!response.ok || !Array.isArray(payload?.items)) throw new Error();
      setLatest(payload.items.find((item) => item.id === appointment.id) || null);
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
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || needsReview || unchanged) return;
    if (!startDate || !endDate || endDate <= startDate) {
      setError("Escolha um início e um fim válidos. O fim deve ser depois do início.");
      return;
    }
    const revision = revisionOf(baseline);
    if (!revision) {
      setNeedsReview(true);
      return;
    }
    pending.current = true;
    setBusy("saving");
    setError(null);
    try {
      const { response, payload } = await fetchInboxJson<{
        ok?: boolean; appointmentId?: string; code?: string; error?: string;
      }>((signal) => authedFetch(
        "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(appointment.id),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...revision,
            ...(confirmingDraft ? { status: "scheduled" } : {}),
            startAt: startDate.toISOString(),
            endAt: endDate.toISOString(),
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
        setNeedsReview(true);
        await readLatest();
        return;
      }
      if (!response.ok || payload?.ok !== true || payload.appointmentId !== appointment.id) {
        throw new Error(payload?.error || "Não foi possível confirmar o horário. Tente novamente.");
      }
      onConfirm(startDate, confirmingDraft);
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
    <CustomerProfileDrawer open width="md" title={confirmingDraft ? "Definir data e horário" : "Reagendar compromisso"}
      subtitle={baseline.leadName || undefined} onClose={dismiss}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <CrmButton type="button" onClick={dismiss} disabled={!!busy}>Cancelar</CrmButton>
        <CrmButton type="submit" form="appointment-time" tone="primary" disabled={!!busy || needsReview || unchanged || !startDate || !endDate}>
          {busy === "saving" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "saving" ? "Salvando…" : confirmingDraft ? "Agendar" : "Salvar novo horário"}
        </CrmButton>
      </div>}>
      <form id="appointment-time" noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-[var(--cliente-card-text)]">{baseline.title || "Compromisso com o cliente"}</h2>
          {!confirmingDraft && <div className="text-sm text-[var(--cliente-card-text-muted)]">
            <p>Início atual · {formatLocalCalendarTime(baseline.startAt, "Sem data")}</p>
            {baseline.endAt && <p>Fim atual · {formatLocalCalendarTime(baseline.endAt, "Sem data")}</p>}
          </div>}
        </div>
        {!needsReview && <fieldset disabled={!!busy} className="min-w-0 space-y-3">
          <legend className="mb-2 text-sm font-semibold text-[var(--cliente-card-text)]">Horário do compromisso</legend>
          <label className="grid gap-1.5 text-sm font-semibold">
            Início
            <CrmInput required type="datetime-local" value={start} onChange={(event) => {
              const next = parseLocalDateTime(event.target.value);
              setStart(event.target.value);
              if (!endEdited && next) setEnd(localDateTimeInput(new Date(next.getTime() + original.duration)));
              setError(null);
            }} className="!min-h-11 w-full min-w-0 !text-base" />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Fim
            <CrmInput required type="datetime-local" value={end} onChange={(event) => {
              setEnd(event.target.value);
              setEndEdited(true);
              setError(null);
            }} className="!min-h-11 w-full min-w-0 !text-base" />
          </label>
          {startDate && endDate && endDate > startDate && (
            <div role="status" className="flex items-start gap-2 rounded-xl bg-[var(--cliente-surface-muted)] p-3 text-sm">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>Início · {formatLocalCalendarTime(startDate)}<br />Fim · {formatLocalCalendarTime(endDate)}</p>
            </div>
          )}
          <p className="text-xs text-[var(--cliente-card-text-muted)]">
            {(start && !startDate) || (end && !endDate)
              ? "Escolha horários válidos no fuso do aparelho."
              : "O horário usa o fuso do aparelho. Se você enviou um convite por outro calendário, atualize-o lá também."}
          </p>
        </fieldset>}
        {needsReview && <div role="status" className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
          {busy === "checking" ? <p>Consultando o compromisso…</p> : latest === null || (latest && !canReviewLatest) ? (
            <p>O compromisso já foi tratado ou não está mais disponível para este ajuste.</p>
          ) : canReviewLatest && latest ? (
            <>
              <p>O compromisso mudou enquanto você editava. Confira o horário atual antes de confirmar.</p>
              <p className="font-semibold">{formatLocalCalendarTime(latest.startAt, "Sem data")}</p>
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
