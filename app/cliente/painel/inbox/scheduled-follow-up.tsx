"use client";

import {useId, useState} from "react";
import Link from "next/link";
import {authedFetch} from "@/app/lib/authed-fetch";
import {scheduledFollowUpAgendaHref} from "@/lib/scheduled-follow-up-agenda";
import styles from "./conversations.module.css";

type Template = {id: string; templateName: string; languageCode: string; displayText: string};
type Schedule = {id: string; revision: string | null; status: "scheduled" | "queued" | "sent" | "cancelled" | "attention"; dueAt: string; reason: string | null; canCancelBeforeDelivery?: boolean; automatic?: boolean;
  content?: {kind: "text"; text: string} | {kind: "template"; displayText: string}};
type Response = {schedule: Schedule | null; channel: "whatsapp" | "site_chat" | null; templates: Template[]; reason: string | null; connectionRequired?: boolean};
const statusLabels: Record<Schedule["status"], string> = {
  scheduled: "Retorno programado", queued: "Na fila de envio", sent: "Mensagem enviada",
  cancelled: "Retorno cancelado", attention: "Confira o envio na conversa",
};

export default function ScheduledFollowUp({tenantId, chatId, channelsHref}: {tenantId: string; chatId: string; channelsHref?: string | null}) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/chats/" + encodeURIComponent(chatId) + "/scheduled-follow-up";
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Response | null>(null);
  const [hours, setHours] = useState("24");
  const [templateId, setTemplateId] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selected = data?.templates.find(item => item.id === templateId);
  const schedule = data?.schedule;
  const scheduledText = schedule?.content?.kind === "text" ? schedule.content.text : schedule?.content?.displayText;
  const canCancel = schedule?.canCancelBeforeDelivery ?? (schedule?.status === "scheduled" || schedule?.status === "queued");
  const pending = schedule?.status === "scheduled" || schedule?.status === "queued";
  const canSchedule = Boolean(data?.channel && (!schedule || schedule.status === "cancelled" || schedule.status === "sent"));

  async function request(method = "GET") {
    setBusy(true);
    setError("");
    try {
      const search = new URLSearchParams({id: schedule?.id || ""});
      if (schedule?.revision) search.set("revision", schedule.revision);
      const url = method === "DELETE" ? endpoint + "?" + search : endpoint;
      const response = await authedFetch(url, {method, cache: "no-store", signal: AbortSignal.timeout(15_000),
        ...(method === "POST" ? {headers: {"Content-Type": "application/json"},
          body: JSON.stringify({hours: Number(hours), templateId, text})} : {})});
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Não foi possível atualizar o retorno.");
      if (method === "GET") setData(body);
      else setData(old => old ? {...old, schedule: body.schedule} : old);
    } catch (failure) {
      setError(failure instanceof Error && failure.name !== "TimeoutError" ? failure.message : "O retorno demorou para carregar. Tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-2">
    <button type="button" className={`${styles.secondaryButton} ${styles.scheduledFollowUpControl}`} aria-expanded={open} aria-controls={panelId} onClick={() => {
      setOpen(!open);
      if (!open) void request();
    }}>Programar mensagem de retorno</button>
    {open && <div id={panelId} aria-busy={busy} className="mt-2 space-y-2 text-sm">
      {busy && !data && <p role="status">Consultando a conversa…</p>}
      {error && <p role="alert">{error}</p>}
      {error && !data && <button type="button" className={`${styles.secondaryButton} ${styles.scheduledFollowUpControl}`} disabled={busy} onClick={() => void request()}>Tentar novamente</button>}
      {schedule && <div className="space-y-1">
        <p role="status" className="font-semibold">{statusLabels[schedule.status]}</p>
        {schedule.automatic && <p>Programado pelo Assistente Cyprian.</p>}
        {pending && <p>Previsto para {new Intl.DateTimeFormat("pt-BR", {dateStyle: "short", timeStyle: "short"}).format(new Date(schedule.dueAt))}.</p>}
        {pending && scheduledText && <details><summary>Ver mensagem</summary>
          <p className="whitespace-pre-wrap break-words">{scheduledText}</p>
        </details>}
        {schedule.reason && <p>{schedule.reason}</p>}
        {(pending || schedule.status === "attention" || data?.connectionRequired) && <div className="flex flex-wrap gap-2">
          {canCancel && <button type="button" className={`${styles.secondaryButton} ${styles.scheduledFollowUpControl}`} disabled={busy} onClick={() => void request("DELETE")}>Cancelar retorno</button>}
          <button type="button" className={`${styles.secondaryButton} ${styles.scheduledFollowUpControl}`} disabled={busy} onClick={() => void request()}>Atualizar situação</button>
        </div>}
      </div>}
      {data?.reason && <p>{data.connectionRequired && !channelsHref
        ? "O canal está desconectado. Peça a um administrador para reconectar."
        : data.reason}</p>}
      {data?.connectionRequired && channelsHref && <Link href={channelsHref} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Revisar canal</Link>}
      {canSchedule && <form className="space-y-2" onSubmit={event => {event.preventDefault(); void request("POST");}}>
        <p>A mensagem é enviada se a conversa continuar sem resposta até o prazo.</p>
        <label className="block">Prazo após a última mensagem da equipe
          <select value={hours} onChange={event => setHours(event.target.value)} className="block w-full min-h-11 rounded-md border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2">
            <option value="24">24 horas</option>
            <option value="48">48 horas</option>
          </select>
        </label>
        {data?.channel === "whatsapp" ? data.templates.length ? <>
          <label className="block">Modelo aprovado
            <select value={templateId} onChange={event => setTemplateId(event.target.value)} className="block w-full min-h-11 rounded-md border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2">
              <option value="">Escolher modelo</option>
              {data.templates.map(template => <option key={template.id} value={template.id}>{template.templateName} · {template.languageCode}</option>)}
            </select>
          </label>
          {selected && <p className="whitespace-pre-wrap break-words">{selected.displayText}</p>}
        </> : <p>Crie e aprove no WhatsApp um modelo com apenas texto e sem campos variáveis.</p> : <label className="block">Mensagem
          <textarea rows={3} maxLength={1024} value={text} onChange={event => setText(event.target.value)}
            className="block w-full rounded-md border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2" />
        </label>}
        <button type="submit" className={`${styles.primaryButton} ${styles.scheduledFollowUpControl}`} disabled={busy || (data?.channel === "whatsapp" ? !selected : !text.trim())}>
          Programar envio
        </button>
      </form>}
      <Link href={scheduledFollowUpAgendaHref(tenantId)} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
        Ver mensagens programadas na Agenda
      </Link>
    </div>}
  </div>;
}
