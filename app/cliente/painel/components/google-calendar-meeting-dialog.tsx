"use client";

import Link from "next/link";
import {useEffect, useRef, useState} from "react";
import {useClienteTenant} from "@/app/cliente/ClientePanelGuard";
import {authedFetch} from "@/app/lib/authed-fetch";
import {formatLocalCalendarRange} from "@/lib/local-calendar-time";
import {resolveCompanyTimeZone} from "@/lib/company-time-zone";
import {supportAppointmentHelpHref} from "@/lib/client-support";
import {CrmButton} from "./crm-workspace";
import {CustomerProfileDrawer} from "./customer-profile-drawer";

type Meeting = {
  title: string; startAt: string | null; endAt: string | null; calendar: string | null; ready: boolean; proof: string | null;
  automatic?: {state: "queued" | "paused" | "attention"; reason: string | null; kind?: "first_publish" | "publication_cleanup" | "update"} | null;
  status: "inactive" | "unpublished" | "working" | "publish" | "update" | "remove" | "synced" | "removed";
};
const messages = {
  inactive: "A publicação está disponível para reuniões agendadas ou confirmadas.",
  unpublished: "Nenhum evento foi publicado para esta reunião.",
  working: "A sincronização está em andamento. Consulte novamente em alguns segundos.",
  publish: "A Cyprian enviará o título e o horário da reunião para este calendário.",
  update: "O evento no Google Calendar precisa receber os dados atuais da reunião.",
  remove: "A reunião foi cancelada na Cyprian. Remova o evento correspondente do Google Calendar.",
  synced: "A reunião está sincronizada com o Google Calendar.",
  removed: "O evento foi removido do Google Calendar.",
};
const availableActions = {publish: "Publicar reunião", update: "Atualizar no Google", remove: "Remover do Google"} as const;
const automaticMessages = {
  queued: "Atualização automática na fila. Este painel acompanha o resultado.",
  paused: "A atualização automática está desativada. Você pode aplicar a mudança manualmente.",
  attention: "A atualização automática precisa de atenção. Confira os dados antes de tentar novamente.",
};
const automaticReasons: Record<string, string> = {
  calendar_slot_occupied: "O horário está ocupado no Google Calendar. Volte para a Agenda e confira outro horário.",
  appointment_past: "O horário desta reunião já passou.",
  google_event_has_guests: "Este evento tem convidados. Atualize-o no Google Calendar para decidir como avisá-los.",
  calendar_write_unavailable: "A conta conectada precisa de permissão de edição no calendário original.",
  reconnect_required: "Peça a um administrador para reconectar o Google Calendar.",
  appointment_access_changed: "Peça ao responsável atual ou a um gestor para aplicar a alteração.",
};
const unavailableMessage = "Um administrador precisa autorizar a publicação e escolher um calendário que a empresa possa editar.";

export function GoogleCalendarMeetingDialog({tenantId, appointmentId, onDismiss, onApplied}: {
  tenantId: string; appointmentId: string; onDismiss: () => void; onApplied?: (status: "synced" | "removed") => void;
}) {
  const {tenant, hasCapability} = useClienteTenant();
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(appointmentId) + "/google-calendar";
  const settings = "/cliente/painel/configuracoes/integracoes/agenda?from=agenda&tenantId=" + encodeURIComponent(tenantId);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [busy, setBusy] = useState<"read" | "sync" | null>("read");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const blocked = !meeting || !meeting.ready || !meeting.proof;
  const firstPublication = meeting?.automatic?.kind === "first_publish";
  const queued = meeting?.automatic?.state === "queued";
  const waiting = queued || meeting?.status === "working";
  const action = meeting && meeting.status in availableActions ? availableActions[meeting.status as keyof typeof availableActions] : null;
  const queuedAction = firstPublication ? "Publicar agora" : "Sincronizar agora";
  const automaticNotice = meeting?.automatic && (queued && firstPublication
    ? "Publicação automática na fila. Este painel acompanha o resultado."
    : automaticMessages[meeting.automatic.state]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchMeeting(endpoint, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])})
      .then(result => { if (!controller.signal.aborted) setMeeting(result); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(null); });
    return () => controller.abort();
  }, [endpoint]);

  useEffect(() => {
    if (!waiting || busy) return;
    const controller = new AbortController();
    let reading = false;
    const timer = window.setInterval(() => {
      if (reading || inFlight.current) return;
      reading = true;
      void fetchMeeting(endpoint, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)])})
        .then(result => { if (!controller.signal.aborted) setMeeting(result); })
        .catch(() => { /* The displayed status remains valid until the next successful read. */ })
        .finally(() => { reading = false; });
    }, 5_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [endpoint, waiting, busy]);

  async function run(kind: "read" | "sync") {
    if (inFlight.current || busy) return;
    inFlight.current = true;
    setBusy(kind);
    setError("");
    try {
      const result = await fetchMeeting(endpoint, kind === "sync" ? {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({proof: meeting?.proof}), signal: AbortSignal.timeout(48_000)} : {signal: AbortSignal.timeout(12_000)});
      setMeeting(result);
      if (kind === "sync" && (result.status === "synced" || result.status === "removed")) onApplied?.(result.status);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível acessar o Google Calendar.");
      if (kind === "sync") {
        await fetchMeeting(endpoint, {signal: AbortSignal.timeout(12_000)}).then(setMeeting).catch(() => undefined);
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return <CustomerProfileDrawer open title="Google Calendar" width="md" onClose={() => { if (busy !== "sync") onDismiss(); }}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <CrmButton disabled={busy === "sync"} onClick={onDismiss}>Fechar</CrmButton>
      {action && !blocked && <CrmButton tone={meeting?.status === "remove" ? "danger" : "primary"} disabled={Boolean(busy)}
        onClick={() => void run("sync")}>{busy === "sync" ? "Sincronizando…" : queued ? queuedAction : action}</CrmButton>}
    </div>}>
    <div className="space-y-4 text-sm">
      {busy === "read" && <p role="status">Consultando a reunião…</p>}
      {meeting && <div className="space-y-2">
        <h2 className="break-words text-base font-semibold">{meeting.title}</h2>
        {meeting.startAt && meeting.endAt && <p>{formatLocalCalendarRange(new Date(meeting.startAt), new Date(meeting.endAt), resolveCompanyTimeZone(tenant?.companyTimeZone))}</p>}
        {meeting.calendar && <p className="break-words">Calendário · {meeting.calendar}</p>}
        <p role="status">{meeting.status !== "working" && automaticNotice ? automaticNotice : messages[meeting.status]}</p>
        {meeting.automatic?.state === "attention" && meeting.automatic.reason && automaticReasons[meeting.automatic.reason] && (
          <p>{automaticReasons[meeting.automatic.reason]}</p>
        )}
        {action && !meeting.ready && <p>{unavailableMessage}</p>}
        {(meeting.status === "publish" || meeting.status === "update") && meeting.ready && <p>Os avisos ao cliente continuam em Conversas.</p>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        {(!meeting || error || meeting.status === "working" || Boolean(action && blocked)) && busy !== "read" && <CrmButton disabled={Boolean(busy)} onClick={() => void run("read")}>Conferir novamente</CrmButton>}
        {meeting && action && !meeting.ready && hasCapability("manage_channels") &&
          <Link href={settings} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Configurar Google Calendar (nova aba)</Link>}
        {!onApplied && busy !== "sync" && (error || meeting?.automatic?.state === "attention" || meeting && action && !meeting.ready) &&
          <Link href={supportAppointmentHelpHref(tenantId, appointmentId)}
            className="inline-flex min-h-11 items-center font-semibold underline">Pedir ajuda sobre esta reunião</Link>}
      </div>
    </div>
  </CustomerProfileDrawer>;
}

async function fetchMeeting(endpoint: string, options: RequestInit) {
  const response = await authedFetch(endpoint, {...options, cache: "no-store"}).catch(() => null);
  const data = await response?.json().catch(() => null);
  if (!response?.ok || typeof data?.status !== "string") throw new Error(data?.error || "A resposta demorou. Confira a reunião antes de tentar novamente.");
  return data as Meeting;
}
