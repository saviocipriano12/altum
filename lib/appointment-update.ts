"use client";

import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import type { CustomerAppointmentDay, CustomerAppointmentPreference } from "@/lib/appointment-preference";
import type { PendingAppointmentChange } from "@/lib/appointment-request";

export type EditableAppointment = {
  id: string;
  leadId?: string | null;
  leadName?: string | null;
  ownerName?: string | null;
  title?: string;
  status?: string;
  startAt?: string | null;
  endAt?: string | null;
  requestedByCustomer?: boolean;
  canceledByCustomer?: boolean;
  customerScheduleNotice?: "reschedule" | "cancellation";
  customerAppointmentPreference?: CustomerAppointmentPreference;
  customerAppointmentDay?: CustomerAppointmentDay;
  notes?: string | null;
  customerRequestUpdate?: { kind: PendingAppointmentChange; text: string; messageId: string; messageGeneration: string; messageRevision: string };
  version?: number;
  expectedRevision?: string;
};

export function appointmentRevision(item: EditableAppointment) {
  const expectedVersion = typeof item.version === "number" && Number.isInteger(item.version) && item.version >= 0
    ? item.version : undefined;
  const expectedRevision = typeof item.expectedRevision === "string" && /^\d+:\d{1,9}$/.test(item.expectedRevision)
    ? item.expectedRevision : undefined;
  return expectedVersion === undefined && expectedRevision === undefined ? null : { expectedVersion, expectedRevision };
}

export async function readCurrentAppointment(tenantId: string, appointment: EditableAppointment) {
  const query = new URLSearchParams({ appointmentId: appointment.id });
  if (appointment.leadId) query.set("leadId", appointment.leadId);
  const { response, payload } = await fetchInboxJson<{ items?: EditableAppointment[] }>((signal) =>
    authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/appointments?${query}`, { signal }), 15_000);
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok || !Array.isArray(payload?.items)) throw new Error("Compromisso indisponível");
  return payload.items.find((item) => item.id === appointment.id) || null;
}
