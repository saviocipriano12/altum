export type AppointmentNoticeProof = { appointmentId: string; revision: string; kind?: "status" };

export function normalizeAppointmentNoticeProof(value: unknown): AppointmentNoticeProof | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { appointmentId, revision, kind } = value as Partial<AppointmentNoticeProof>;
  return typeof appointmentId === "string" && /^[^/\s]{1,180}$/.test(appointmentId) &&
    typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) && (kind === undefined || kind === "status")
      ? { appointmentId, revision, ...(kind ? { kind } : {}) } : null;
}

export function sameAppointmentNoticeProof(a?: AppointmentNoticeProof | null, b?: AppointmentNoticeProof | null) {
  return a?.appointmentId === b?.appointmentId && a?.revision === b?.revision && a?.kind === b?.kind;
}
