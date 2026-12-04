import { commercialRecordId } from "./client-commercial-navigation";

export type MeetingAppointment = {
  id: string;
  leadId?: string | null;
  status?: string;
  title?: string;
  meetingUrl?: string | null;
};

export function validMeetingUrl(value: string) {
  const url = value.trim();
  if (!/^https?:\/\//i.test(url) || url.length > 800 || /[\u0000-\u0020\u007f\\]/u.test(url)) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname && !parsed.username && !parsed.password ? url : null;
  } catch {
    return null;
  }
}

export function assistedMeetingContext(
  target: { appointmentId: string; leadId: string; title: string; meetingUrl: string | null },
  appointment: MeetingAppointment | null,
) {
  const linked = Boolean(target.appointmentId);
  const current = linked && appointment?.id === target.appointmentId ? appointment : null;
  const leadId = commercialRecordId(linked ? current?.leadId : target.leadId);
  const excluded = current?.status === "canceled" || current?.status === "no_show";
  const meetingUrl = target.meetingUrl ?? current?.meetingUrl ?? "";
  return {
    leadId,
    title: target.title || current?.title || "",
    meetingUrl,
    safeUrl: validMeetingUrl(meetingUrl),
    unavailable: linked && !current,
    excluded,
    canComplete: current?.status === "scheduled" || current?.status === "confirmed",
  };
}
