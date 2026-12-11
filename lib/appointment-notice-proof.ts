export type AppointmentNoticeProof = { appointmentId: string; revision: string };

export function normalizeAppointmentNoticeProof(value: unknown): AppointmentNoticeProof | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { appointmentId, revision } = value as Partial<AppointmentNoticeProof>;
  return typeof appointmentId === "string" && /^[^/\s]{1,180}$/.test(appointmentId) &&
    typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) ? { appointmentId, revision } : null;
}

export function sameAppointmentNoticeProof(a?: AppointmentNoticeProof | null, b?: AppointmentNoticeProof | null) {
  return a?.appointmentId === b?.appointmentId && a?.revision === b?.revision;
}
