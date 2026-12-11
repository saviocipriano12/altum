"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { appointmentCustomerNoticeKind, readAppointmentCustomerNoticeKind, type AppointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";
import { appointmentRevision, readCurrentAppointment, type EditableAppointment } from "@/lib/appointment-update";
import { fetchInboxJson, InboxRequestTimeoutError } from "@/lib/inbox-request";
import { formatLocalCalendarTime } from "@/lib/local-calendar-time";
import { CrmButton, CrmNotice } from "./crm-workspace";
import { CustomerProfileDrawer } from "./customer-profile-drawer";

export function AppointmentCancellationDialog({ tenantId, appointment, onDismiss, onCanceled }: {
  tenantId: string;
  appointment: EditableAppointment;
  onDismiss: (refresh?: boolean) => void;
  onCanceled: (noticeKind: AppointmentCustomerNoticeKind | null) => void;
}) {
  const draft = appointment.status === "draft";
  const [current, setCurrent] = useState<EditableAppointment | null>(appointment);
  const [busy, setBusy] = useState<"checking" | "saving" | null>(null);
  const [needsCheck, setNeedsCheck] = useState(() => !appointmentRevision(appointment));
  const [updated, setUpdated] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const active = useRef(false);
  const revision = current && appointmentRevision(current);
  const ended = current && ["canceled", "completed", "no_show"].includes(current.status ?? "");
  const changedKind = current && draft !== (current.status === "draft");

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function dismiss() {
    if (!running.current) onDismiss(updated || needsCheck || unconfirmed || !current);
  }

  async function fetchLatest() {
    setBusy("checking");
    setNeedsCheck(true);
    try {
      const latest = await readCurrentAppointment(tenantId, appointment);
      if (!active.current) return;
      if (unconfirmed && latest?.status === "canceled") {
        onCanceled(appointmentCustomerNoticeKind(latest));
        return;
      }
      setCurrent(latest);
      setUpdated(true);
      setNeedsCheck(Boolean(latest && !appointmentRevision(latest)));
    } catch {
      if (active.current) setError("Não foi possível consultar a reunião. Tente verificar de novo.");
    }
  }

  async function check() {
    if (running.current) return;
    running.current = true;
    setError(null);
    try {
      await fetchLatest();
    } finally {
      running.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function cancel() {
    if (running.current || !revision || ended || changedKind || needsCheck) return;
    running.current = true;
    setBusy("saving");
    setError(null);
    try {
      const { response, payload } = await fetchInboxJson<{
        ok?: boolean; appointmentId?: string; code?: string; error?: string; customerNoticeKind?: AppointmentCustomerNoticeKind;
      }>((signal) => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/appointments/${encodeURIComponent(appointment.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "canceled", ...revision }),
          signal,
        },
      ), 20_000);
      if (!active.current) return;
      const acknowledged = payload?.ok === true && payload.appointmentId === appointment.id;
      const confirmationLost = response.status >= 500 || (response.ok && !acknowledged);
      setUnconfirmed(confirmationLost);
      if (confirmationLost) setNeedsCheck(true);
      if ([403, 404].includes(response.status)) {
        setCurrent(null);
      } else if (response.status === 409 && payload?.code === "appointment_version_conflict") {
        await fetchLatest();
      } else if (response.ok && acknowledged) {
        onCanceled(readAppointmentCustomerNoticeKind(payload.customerNoticeKind));
      } else {
        setError(payload?.error || "Não conseguimos confirmar o cancelamento. Tente novamente.");
      }
    } catch (caught) {
      if (!active.current) return;
      setUnconfirmed(true);
      setNeedsCheck(true);
      setError(caught instanceof TypeError || caught instanceof InboxRequestTimeoutError
        ? "Perdemos a confirmação. Tente novamente para conferir o cancelamento."
        : "Não conseguimos confirmar o cancelamento. Tente novamente.");
    } finally {
      running.current = false;
      if (active.current) setBusy(null);
    }
  }

  return (
    <CustomerProfileDrawer
      open
      width="md"
      title={draft ? "Descartar sugestão de reunião" : "Cancelar reunião"}
      subtitle={current?.leadName || undefined}
      onClose={dismiss}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <CrmButton type="button" onClick={dismiss} disabled={!!busy}>
          {unconfirmed ? "Voltar à Agenda" : !current || ended || changedKind ? "Fechar" : draft ? "Manter sugestão" : "Manter reunião"}
        </CrmButton>
        {current && !ended && !changedKind && (needsCheck ? (
          <CrmButton type="button" tone="primary" disabled={!!busy} onClick={() => void check()}>
            {busy === "checking" ? "Verificando…" : "Consultar versão atual"}
          </CrmButton>
        ) : (
          <CrmButton type="button" tone="danger" disabled={!!busy || !revision} onClick={() => void cancel()}>
            {busy === "saving" && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {busy === "saving" ? "Salvando…" : draft ? "Descartar sugestão" : "Confirmar cancelamento"}
          </CrmButton>
        ))}
      </div>}
    >
      <div className="space-y-4">
        {current && <div className="space-y-1">
          <h2 className="text-base font-semibold text-[var(--cliente-card-text)]">{current.title || "Reunião comercial"}</h2>
          <p className="text-sm text-[var(--cliente-card-text-muted)]">{formatLocalCalendarTime(current.startAt, "Horário a definir")}</p>
          {current.ownerName && <p className="text-sm text-[var(--cliente-card-text-muted)]">Responsável · {current.ownerName}</p>}
        </div>}
        {!current ? <CrmNotice tone="orange">Esta reunião não está mais disponível. Volte à Agenda para atualizar os itens.</CrmNotice>
          : ended ? <CrmNotice tone="blue">{current.status === "canceled" ? "Esta reunião já está cancelada." : "Esta reunião já foi encerrada."}</CrmNotice>
          : changedKind ? <CrmNotice tone="orange">O estado da reunião mudou. Abra o registro atualizado na Agenda.</CrmNotice>
          : updated && !needsCheck ? (
            <CrmNotice tone="orange">A reunião mudou. Confira os dados atualizados antes de confirmar.</CrmNotice>
          ) : null}
        {current && !ended && !changedKind && !needsCheck ? (
          <p className="text-sm text-[var(--cliente-card-text-muted)]">
            {draft
              ? "A sugestão sai da lista de reuniões em aberto. Você poderá consultá-la no histórico."
              : "A reunião fica como cancelada no histórico da Cyprian. Confira na conversa se o cliente recebeu o aviso."}
          </p>
        ) : null}
        {error && <CrmNotice tone="red">{error}</CrmNotice>}
      </div>
    </CustomerProfileDrawer>
  );
}
