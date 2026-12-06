"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { commercialActivityStatus } from "@/lib/crm-activity";
import { nextFollowUpTime, postponedFollowUpDate } from "@/lib/follow-up-time";
import { differentCompanyTimeZone, formatLocalCalendarTime, parseLocalDateTime } from "@/lib/local-calendar-time";
import { FollowUpUpdateError, hasFollowUpVersion, readCurrentFollowUp, updateFollowUp, type EditableFollowUp } from "@/lib/follow-up-update";
import { CrmButton, CrmInput } from "./crm-workspace";
import { CustomerProfileDrawer } from "./customer-profile-drawer";

export function FollowUpRescheduleDrawer({ tenantId, task, onClose, onSaved }: {
  tenantId: string;
  task: EditableFollowUp;
  onClose: (refresh?: boolean) => void;
  onSaved: (dueAt: Date) => void;
}) {
  const { tenant } = useClienteTenant();
  const companyTimeZone = differentCompanyTimeZone(tenant?.companyTimeZone);
  const [baseline, setBaseline] = useState(task);
  const [scheduledTime, setScheduledTime] = useState(() => nextFollowUpTime(task.dueAt, "workday"));
  const [busy, setBusy] = useState<"saving" | "checking" | null>(null);
  const [needsReview, setNeedsReview] = useState(() => !hasFollowUpVersion(task));
  const [latest, setLatest] = useState<EditableFollowUp | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const active = useRef(false);
  const preview = parseLocalDateTime(scheduledTime);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function close() {
    if (!pending.current) onClose(needsReview);
  }

  async function checkLatest() {
    setBusy("checking");
    setLatest(undefined);
    try {
      const current = await readCurrentFollowUp(tenantId, task);
      if (!active.current) return;
      setLatest(current);
    } catch (caught) {
      if (!active.current) return;
      if (caught instanceof FollowUpUpdateError && [403, 404].includes(caught.status)) setLatest(null);
      else setError("Não foi possível consultar o prazo atual. Tente novamente.");
    }
  }

  async function reloadCurrentTask() {
    if (pending.current) return;
    pending.current = true;
    setError(null);
    await checkLatest();
    pending.current = false;
    if (active.current) setBusy(null);
  }

  function acceptLatest() {
    if (!latest || latest.status !== "pending" || !hasFollowUpVersion(latest)) return;
    setBaseline(latest);
    if (!postponedFollowUpDate(scheduledTime, latest.dueAt)) {
      setScheduledTime(nextFollowUpTime(latest.dueAt, "workday"));
    }
    setNeedsReview(false);
    setError(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending.current || needsReview) return;
    const due = postponedFollowUpDate(scheduledTime, baseline.dueAt);
    if (!due) {
      setError("Escolha um horário futuro e posterior ao prazo atual.");
      return;
    }

    pending.current = true;
    setBusy("saving");
    setError(null);
    try {
      const result = await updateFollowUp(tenantId, baseline, { dueAt: due.toISOString() });
      if (!active.current) return;
      if (commercialActivityStatus(result.status) !== "pending") {
        setNeedsReview(true);
        await checkLatest();
        return;
      }
      onSaved(due);
    } catch (caught) {
      if (!active.current) return;
      if (caught instanceof FollowUpUpdateError && [403, 404].includes(caught.status)) {
        setNeedsReview(true);
        setLatest(null);
      } else if (caught instanceof FollowUpUpdateError && caught.status === 409) {
        setNeedsReview(true);
        await checkLatest();
      } else {
        setError(caught instanceof Error ? caught.message : "Não foi possível confirmar o adiamento. Tente novamente.");
      }
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  const unavailable = latest === null || latest?.status === "done";
  const canAcceptLatest = latest?.status === "pending" && hasFollowUpVersion(latest);

  return (
    <CustomerProfileDrawer open onClose={close} width="md" title="Adiar retorno" subtitle={baseline.lead?.nome || "Cliente"}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <CrmButton type="button" onClick={close} disabled={!!busy}>Cancelar</CrmButton>
        <CrmButton type="submit" form="follow-up-reschedule" tone="primary" disabled={!!busy || needsReview || !preview}>
          {busy === "saving" && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy === "saving" ? "Salvando…" : "Salvar novo prazo"}
        </CrmButton>
      </div>}
    >
      <form id="follow-up-reschedule" onSubmit={(event) => void save(event)} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-[var(--cliente-card-text)]">{baseline.title || "Retorno comercial"}</h2>
          <p className="text-sm text-[var(--cliente-card-text-muted)]">Prazo atual · {formatLocalCalendarTime(baseline.dueAt)}</p>
        </div>
        {!needsReview && <fieldset disabled={!!busy} className="min-w-0 space-y-3">
          <legend className="mb-2 text-sm font-semibold text-[var(--cliente-card-text)]">Escolha o novo prazo</legend>
          <div className="flex flex-wrap gap-2">
            <CrmButton type="button" onClick={() => {
              setScheduledTime(nextFollowUpTime(baseline.dueAt, "workday")); setError(null);
            }} className="!min-h-11">Próximo dia útil</CrmButton>
            <CrmButton type="button" onClick={() => {
              setScheduledTime(nextFollowUpTime(baseline.dueAt, "week")); setError(null);
            }} className="!min-h-11">Uma semana depois</CrmButton>
          </div>
          <label className="grid gap-1.5 text-sm font-semibold text-[var(--cliente-card-text)]">Data e horário
            <CrmInput type="datetime-local" value={scheduledTime} onChange={(event) => {
              setScheduledTime(event.target.value); setError(null);
            }} aria-describedby="follow-up-time-help" className="!min-h-11 w-full min-w-0 !text-base" />
          </label>
          <p id="follow-up-time-help" className="text-xs text-[var(--cliente-card-text-muted)]">
            {scheduledTime && !preview ? "Escolha um horário válido no fuso do aparelho." : "O horário usa o fuso do seu aparelho."}
          </p>
          {preview && <div role="status" className="flex items-center gap-2 rounded-xl bg-[var(--cliente-surface-muted)] p-3 text-sm text-[var(--cliente-card-text)]">
            <CalendarClock className="h-4 w-4 shrink-0" aria-hidden />
            <div>
              <p>Novo prazo · {formatLocalCalendarTime(preview)}</p>
              {companyTimeZone ? <p>No fuso da empresa · {formatLocalCalendarTime(preview, "Sem prazo", companyTimeZone)}</p> : null}
            </div>
          </div>}
        </fieldset>}
        {needsReview && <div role="status" className="space-y-2 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">
          {busy === "checking" ? <p>Consultando o prazo atual…</p> : unavailable ? (
            <p>{latest?.status === "done" ? "Este retorno foi concluído enquanto o painel estava aberto." : "Este retorno já não está disponível."}</p>
          ) : canAcceptLatest ? (
            <>
              <p>O retorno mudou. Confira o prazo atualizado antes de salvar.</p>
              <p className="font-semibold">{formatLocalCalendarTime(latest.dueAt)}</p>
              <CrmButton type="button" onClick={acceptLatest}>Usar versão atual</CrmButton>
            </>
          ) : (
            <>
              <p>Consulte o retorno para confirmar o prazo atual.</p>
              <CrmButton type="button" onClick={() => void reloadCurrentTask()}>Consultar retorno</CrmButton>
            </>
          )}
        </div>}
        {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
      </form>
    </CustomerProfileDrawer>
  );
}
