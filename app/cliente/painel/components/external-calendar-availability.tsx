"use client";

import Link from "next/link";
import {useEffect, useState} from "react";
import {authedFetch} from "@/app/lib/authed-fetch";
import {useClienteTenant} from "@/app/cliente/ClientePanelGuard";
import {CrmButton} from "./crm-workspace";

export function ExternalCalendarAvailability({tenantId, start, end}: {tenantId: string; start: Date | null; end: Date | null}) {
  const {hasCapability} = useClienteTenant();
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/google-calendar";
  const settings = "/cliente/painel/configuracoes/integracoes/agenda?from=agenda&tenantId=" + encodeURIComponent(tenantId);
  const [connection, setConnection] = useState<{calendar: string | null; configured: boolean} | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{range: string; message: string; reconnect?: boolean} | null>(null);
  const startAt = start && Number.isFinite(start.getTime()) ? start.toISOString() : null;
  const endAt = end && Number.isFinite(end.getTime()) ? end.toISOString() : null;
  const range = startAt && endAt && endAt > startAt ? startAt + "/" + endAt : "";
  const canManage = hasCapability("manage_channels");

  useEffect(() => {
    let active: AbortController;
    function readConnection() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      void authedFetch(endpoint, {cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])})
        .then(async response => response.ok ? await response.json() : null)
        .then(data => { if (!controller.signal.aborted && data) setConnection(data); })
        .catch(() => { /* The internal Agenda remains usable independently. */ });
    }
    readConnection();
    window.addEventListener("focus", readConnection);
    return () => {
      active.abort();
      window.removeEventListener("focus", readConnection);
    };
  }, [endpoint]);

  if (!connection?.configured) return null;
  if (!connection.calendar) {
    return canManage ? <Link href={settings} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold underline">
      Configurar consulta ao Google Calendar (nova aba)
    </Link> : <p className="text-sm text-[var(--cliente-card-text-muted)]">Peça a um administrador para conectar o Google Calendar da empresa.</p>;
  }

  async function check() {
    if (!range || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await authedFetch(endpoint, {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({action: "check", startAt, endAt}), signal: AbortSignal.timeout(18_000)});
      const data = await response.json();
      const message = response.ok && data.availability === "busy" ? "O calendário da empresa está ocupado nesse horário. Confira outro horário antes de marcar."
        : response.ok && data.availability === "free" ? "Horário livre no Google Calendar da empresa no momento da consulta."
        : data.error || "Não foi possível verificar o horário. Tente novamente.";
      setResult({range, message, reconnect: data.code === "reconnect_required"});
    } catch {
      setResult({range, message: "Não foi possível verificar o horário. Tente novamente."});
    } finally { setBusy(false); }
  }

  const current = result?.range === range ? result : null;
  return <div className="space-y-2">
    <CrmButton type="button" disabled={!range || busy} onClick={() => void check()}>
      {busy ? "Consultando horário…" : "Ver disponibilidade no Google Calendar"}
    </CrmButton>
    {current && <div className="space-y-1">
      <p role="status" className="text-sm">{current.message}</p>
      {current.reconnect && canManage && <Link href={settings} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold underline">
        Configurar Google Calendar (nova aba)
      </Link>}
    </div>}
  </div>;
}
