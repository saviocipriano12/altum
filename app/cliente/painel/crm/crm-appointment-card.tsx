"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { chooseCrmAppointment, type CrmAppointmentSummaryRecord } from "@/lib/crm-appointment-summary";
import { fetchInboxJson } from "@/lib/inbox-request";
import { formatLocalCalendarTime } from "@/lib/local-calendar-time";
import { CrmButton } from "@/app/cliente/painel/components/crm-workspace";

export function CrmAppointmentCard({ tenantId, leadId, returnTo, checkedAt }: {
  tenantId: string;
  leadId: string;
  returnTo: string;
  checkedAt: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ checkedAt: number; items: CrmAppointmentSummaryRecord[] } | "error" | null>(null);

  useEffect(() => {
    if (!checkedAt) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ leadId });
    async function load() {
      try {
        const { response, payload } = await fetchInboxJson<{ items?: CrmAppointmentSummaryRecord[] }>((signal) =>
          authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/appointments?${query}`, {
            signal: AbortSignal.any([signal, controller.signal]),
          }), 12_000);
        if (!response.ok || !Array.isArray(payload?.items)) throw new Error("Reuniões indisponíveis");
        if (!controller.signal.aborted) setResult({ checkedAt: Date.now(), items: payload.items });
      } catch {
        if (!controller.signal.aborted) setResult("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, checkedAt, leadId, tenantId]);

  if (result === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cliente-border)] p-3">
        <p className="text-sm text-[var(--cliente-text-muted)]" role="status">Não conseguimos carregar as reuniões.</p>
        <CrmButton type="button" onClick={() => {
          setResult(null);
          setAttempt((value) => value + 1);
        }}>Tentar de novo</CrmButton>
      </div>
    );
  }
  const appointment = result && chooseCrmAppointment(result.items, result.checkedAt);
  if (!appointment) return null;
  const title = typeof appointment.item.title === "string" ? appointment.item.title.trim() : "";
  const owner = typeof appointment.item.ownerName === "string" ? appointment.item.ownerName.trim() : "";
  const target = commercialHref("agenda", {
    tenantId, leadId, appointmentId: appointment.item.id, view: "appointments", calendar: "list", returnTo,
  });
  return (
    <div className="min-w-0 space-y-1 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
      <p className="text-xs font-medium text-[var(--cliente-text-muted)]">{appointment.label}</p>
      <p className="break-words text-sm font-semibold text-[var(--cliente-text)]">
        {title || "Reunião comercial"}
      </p>
      <p className="text-xs text-[var(--cliente-text-muted)]">{formatLocalCalendarTime(appointment.item.startAt, "Horário a definir")}</p>
      {owner && <p className="break-words text-xs text-[var(--cliente-text-muted)]">Responsável pela reunião · {owner}</p>}
      <Link href={target} className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)] underline underline-offset-2">
        Abrir na Agenda
      </Link>
    </div>
  );
}
