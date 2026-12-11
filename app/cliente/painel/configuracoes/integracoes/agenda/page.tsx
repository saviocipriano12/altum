"use client";

import Link from "next/link";
import {Suspense, useEffect, useState} from "react";
import {useSearchParams} from "next/navigation";
import {ArrowLeft, CalendarDays} from "lucide-react";
import {useClienteTenant} from "@/app/cliente/ClientePanelGuard";
import {authedFetch} from "@/app/lib/authed-fetch";
import {CrmButton} from "@/app/cliente/painel/components/crm-workspace";

type Connection = {configured: boolean; authorized: boolean; calendar: string | null; eventWriteAuthorized?: boolean; calendarWritable?: boolean; autoSync?: boolean; autoPublish?: boolean; aiBooking?: boolean};
type Choice = {id: string; name: string; writable?: boolean};
const resultMessages: Record<string, string> = {
  authorized: "Conta autorizada. Escolha o calendário que a equipe vai consultar.",
  canceled: "A autorização foi cancelada. Você pode tentar de novo quando quiser.",
  expired: "A autorização expirou. Use Conectar Google Calendar para começar de novo.",
  permissions: "Para continuar, confira as permissões de agenda solicitadas pelo Google.",
  failed: "Não foi possível concluir a autorização. Tente conectar o Google Calendar novamente.",
};

export default function CalendarSettingsPage() {
  return <Suspense fallback={<p role="status">Carregando Google Calendar…</p>}><CalendarSettings /></Suspense>;
}

function CalendarSettings() {
  const {tenant, hasCapability, hasModule} = useClienteTenant();
  const params = useSearchParams();
  if (!tenant?.tenantId) return null;
  const tenantId = tenant.tenantId;
  const fromAgenda = params.get("from") === "agenda";
  const backHref = (fromAgenda ? "/cliente/painel/agenda" : "/cliente/painel/configuracoes") + "?tenantId=" + encodeURIComponent(tenantId);
  return (
    <section className="mx-auto max-w-2xl space-y-5 px-4 py-6 sm:px-6">
      <Link href={backHref} className="inline-flex items-center gap-2 text-sm font-semibold">
        <ArrowLeft className="size-4" aria-hidden />{fromAgenda ? "Agenda" : "Configurações"}
      </Link>
      <div className="space-y-2">
        <CalendarDays className="size-6" aria-hidden />
        <h1 className="text-2xl font-semibold tracking-tight">Google Calendar</h1>
        <p className="text-sm text-[var(--cliente-card-text-muted)]">A equipe pode consultar os horários livres e ocupados de um calendário da empresa ao marcar reuniões na Cyprian.</p>
      </div>
      {params.has("tenantId") && params.get("tenantId") !== tenantId ? <p>Para gerenciar esta conexão, abra primeiro a empresa indicada no link.</p>
        : !hasModule("crm") || !hasCapability("manage_channels") ? <p>Peça a um administrador da empresa para configurar o Google Calendar.</p>
        : <ConnectionPanel key={JSON.stringify([tenantId, tenant.userId])} tenantId={tenantId}
          initialMessage={resultMessages[params.get("calendarResult") || ""] || ""} />}
    </section>
  );
}

function ConnectionPanel({tenantId, initialMessage}: {tenantId: string; initialMessage: string}) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/google-calendar";
  const [connection, setConnection] = useState<Connection | null>(null);
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [choice, setChoice] = useState("");
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [disconnect, setDisconnect] = useState(false);
  const [notice, setNotice] = useState(initialMessage);
  const [error, setError] = useState("");

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("calendarResult")) {
      url.searchParams.delete("calendarResult");
      window.history.replaceState(null, "", url);
    }
    const controller = new AbortController();
    void readConnection(endpoint, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])})
      .then(data => { if (!controller.signal.aborted) setConnection(data); },
        () => { if (!controller.signal.aborted) setError("Não foi possível verificar a conexão. Tente novamente."); });
    return () => controller.abort();
  }, [endpoint]);

  async function run(action: string, task: () => Promise<void>) {
    setBusy(action);
    setNotice("");
    setError("");
    try { await task(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "A conexão falhou. Tente novamente."); }
    finally { setBusy(""); }
  }

  async function list(page?: string) {
    const result = await readConnection<{calendars: Choice[]; nextPage: string | null}>(endpoint, post({action: "list", page}, 20_000));
    setChoices(current => page ? [...new Map([...(current || []), ...result.calendars].map(item => [item.id, item])).values()] : result.calendars);
    setNextPage(result.nextPage);
  }

  function authorize(publishEvents: boolean, upgrade = false) {
    void run(upgrade ? "publish" : "connect", async () => {
      const {url} = await readConnection<{url: string}>(endpoint, post({action: "connect", publishEvents}, 8000));
      window.location.assign(url);
    });
  }

  function resetChoices() {
    setChoices(null);
    setChoice("");
    setNextPage(null);
  }

  return (
    <div className="space-y-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:p-5">
      {!!error && <p role="alert" className="text-sm">{error}</p>}
      {!!notice && <p role="status" className="text-sm">{notice}</p>}
      {!connection && !error && <p role="status">Verificando a conexão…</p>}
      {!connection && !!error && <CrmButton disabled={!!busy} onClick={() => void run("read", async () => {
        setConnection(await readConnection(endpoint, {signal: AbortSignal.timeout(8000)}));
      })}>Tentar novamente</CrmButton>}
      {connection && <div className="space-y-4">
        <p className="text-sm font-medium break-words">{!connection.configured ? "Conexão indisponível neste ambiente"
          : connection.calendar ? "Calendário da equipe · " + connection.calendar : connection.authorized ? "Conta autorizada · escolha um calendário" : "Google Calendar desconectado"}</p>
        {connection.calendar && connection.configured && <p className="text-sm text-[var(--cliente-card-text-muted)]">
          {connection.calendarWritable ? "Consulta e publicação de reuniões" : "Consulta de disponibilidade"}
        </p>}
        {connection.configured && !choices && <div className="flex flex-wrap gap-2">
          {connection.authorized && <CrmButton tone="primary" disabled={!!busy || disconnect} onClick={() => void run("list", () => list())}>
            {busy === "list" ? "Carregando calendários…" : connection.calendar ? "Trocar calendário" : "Escolher calendário"}
          </CrmButton>}
          <CrmButton tone={connection.authorized ? "secondary" : "primary"} disabled={!!busy || disconnect} onClick={() => authorize(connection.eventWriteAuthorized === true)}>{busy === "connect" ? "Abrindo Google…" : connection.authorized ? "Reconectar conta" : "Conectar Google Calendar"}</CrmButton>
        </div>}
        {connection.configured && connection.authorized && !connection.eventWriteAuthorized && !choices && !disconnect && (
          <div className="space-y-2 text-sm">
            <p>Autorize a publicação para enviar título e horário das reuniões escolhidas ao Google Calendar.</p>
            <CrmButton disabled={!!busy} onClick={() => authorize(true, true)}>{busy === "publish" ? "Abrindo Google…" : "Permitir publicação de reuniões"}</CrmButton>
          </div>
        )}
        {choices && !disconnect && <div className="space-y-3">
          {choices.length > 0 ? <div className="grid gap-1 text-sm">
            <label className="font-medium" htmlFor="google-calendar-choice">Calendário da equipe</label>
            <select id="google-calendar-choice" className="min-h-11 w-full rounded-xl border border-[var(--cliente-border)] bg-transparent px-2" value={choice}
              onChange={event => setChoice(event.target.value)} disabled={!!busy}>
              <option value="">Selecione um calendário</option>
              {choices.map(item => <option key={item.id} value={item.id}>{item.name}{connection.eventWriteAuthorized && !item.writable ? " (somente consulta)" : ""}</option>)}
            </select>
          </div> : <p className="text-sm">Nenhum calendário disponível nesta página.</p>}
          <div className="flex flex-wrap gap-2">
            <CrmButton tone="primary" disabled={!choice || !!busy} onClick={() => void run("select", async () => {
              setConnection(await readConnection(endpoint, post({action: "select", calendarId: choice}, 28_000)));
              resetChoices();
              setNotice("A disponibilidade do calendário escolhido já pode ser consultada na Agenda.");
            })}>{busy === "select" ? "Verificando acesso…" : "Usar este calendário"}</CrmButton>
            {nextPage && <CrmButton disabled={!!busy} onClick={() => void run("more", () => list(nextPage))}>Carregar mais</CrmButton>}
            <CrmButton disabled={!!busy} onClick={resetChoices}>Voltar</CrmButton>
          </div>
        </div>}
        {connection.configured && connection.eventWriteAuthorized && !choices && !disconnect && (connection.calendarWritable || connection.autoSync) && (
          <div className="space-y-2 border-t border-[var(--cliente-border)] pt-4 text-sm">
            <h2 className="font-semibold">Atualização automática</h2>
            <p>Reagendamentos e cancelamentos feitos na Cyprian atualizam o evento já publicado no calendário original.</p>
            <p role="status" className="font-medium">{connection.autoSync ? "Ativada" : "Desativada"}</p>
            <CrmButton disabled={!!busy} onClick={() => void run("auto-sync", async () => {
              setConnection(await readConnection(endpoint, post({action: "auto-sync", enabled: !connection.autoSync}, 10_000)));
            })}>{busy === "auto-sync" ? "Salvando…" : connection.autoSync ? "Desativar atualização automática" : "Ativar atualização automática"}</CrmButton>
          </div>
        )}
        {connection.configured && connection.eventWriteAuthorized && !choices && !disconnect && (connection.calendarWritable || connection.autoPublish) && (
          <div className="space-y-2 border-t border-[var(--cliente-border)] pt-4 text-sm">
            <h2 className="font-semibold">Publicar ao confirmar</h2>
            <p>Ao confirmar uma nova reunião na Cyprian, o Google Calendar recebe o título e o horário se houver disponibilidade.</p>
            <p role="status" className="font-medium">{connection.autoPublish ? "Publicação automática ativada" : "Publicação automática desativada"}</p>
            <CrmButton disabled={!!busy} onClick={() => void run("auto-publish", async () => {
              setConnection(await readConnection(endpoint, post({action: "auto-publish", enabled: !connection.autoPublish}, 10_000)));
            })}>{busy === "auto-publish" ? "Salvando…" : connection.autoPublish ? "Desativar publicação automática" : "Ativar publicação automática"}</CrmButton>
          </div>
        )}
        {connection.configured && connection.calendar && !choices && !disconnect && (
          <div className="space-y-2 border-t border-[var(--cliente-border)] pt-4 text-sm">
            <h2 className="font-semibold">IA confirma reuniões</h2>
            <p>No WhatsApp oficial e no chat do site, a IA pode confirmar pedidos com dia e hora claros, dentro do expediente e com disponibilidade verificada. Os demais pedidos ficam para revisão da equipe.</p>
            <p>A confirmação reserva o horário na Agenda da Cyprian. Para criar o evento no Google Calendar, ative <strong>Publicar ao confirmar</strong> nas opções de publicação.</p>
            <Link className="inline-block font-medium underline" href={"/cliente/painel/configuracoes/empresa?secao=expediente&tenantId=" + encodeURIComponent(tenantId)}>
              Conferir expediente da empresa
            </Link>
            <p role="status" className="font-medium">{connection.aiBooking ? "Agendamento pela IA ativado" : "Agendamento pela IA desativado"}</p>
            <CrmButton disabled={!!busy} onClick={() => void run("ai-booking", async () => {
              setConnection(await readConnection(endpoint, post({action: "ai-booking", enabled: !connection.aiBooking}, 10_000)));
            })}>{busy === "ai-booking" ? "Salvando…" : connection.aiBooking ? "Desativar agendamento pela IA" : "Ativar agendamento pela IA"}</CrmButton>
          </div>
        )}
        {connection.authorized && !choices && (disconnect ? <div className="space-y-2" role="group" aria-label="Confirmar desconexão">
          <p className="text-sm">A equipe perderá o acesso ao Google Calendar pela Cyprian. Os compromissos e eventos já salvos permanecem nos calendários em que foram criados.</p>
          <div className="flex flex-wrap gap-2">
            <CrmButton tone="danger" disabled={!!busy} onClick={() => void run("disconnect", async () => {
              setConnection(await readConnection(endpoint, {method: "DELETE", signal: AbortSignal.timeout(8000)}));
              setDisconnect(false);
              setNotice("Google Calendar desconectado desta empresa.");
            })}>{busy === "disconnect" ? "Desconectando…" : "Confirmar desconexão"}</CrmButton>
            <CrmButton disabled={!!busy} onClick={() => setDisconnect(false)}>Cancelar</CrmButton>
          </div>
        </div> : <CrmButton disabled={!!busy} onClick={() => setDisconnect(true)}>Desconectar</CrmButton>)}
      </div>}
    </div>
  );
}

function post(body: object, timeout: number): RequestInit {
  return {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)};
}

async function readConnection<T = Connection>(endpoint: string, options: RequestInit): Promise<T> {
  const response = await authedFetch(endpoint, {...options, cache: "no-store"}).catch(() => null);
  const result = await response?.json().catch(() => null);
  if (!response?.ok || !result) throw new Error(result?.error || "Não foi possível acessar o Google Calendar. Tente novamente.");
  return result as T;
}
