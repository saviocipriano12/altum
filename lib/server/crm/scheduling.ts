export type LeadSchedulingAdapter = {
  provider: "google_calendar";
  status: "not_configured" | "ready";
  syncReady: boolean;
  calendarId: string | null;
  suggestedEvent: {
    title: string;
    startAt: string;
    endAt: string;
    description: string;
    attendees: string[];
  };
};

function cleanText(value: unknown, max = 500) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function nextSuggestedMeetingDate() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(10, 0, 0, 0);
  const end = new Date(date.getTime() + 45 * 60 * 1000);
  return {
    startAt: date.toISOString(),
    endAt: end.toISOString(),
  };
}

export async function buildLeadSchedulingAdapter(input: {
  tenantId: string;
  lead: Record<string, unknown>;
}) {
  const meetingWindow = nextSuggestedMeetingDate();
  const leadName = cleanText(input.lead.nome, 180) || "Lead";
  const leadCompany = cleanText(input.lead.empresa, 180);
  const leadEmail = cleanText(input.lead.email, 180);
  const leadPhone = cleanText(input.lead.telefone, 40);

  return {
    provider: "google_calendar",
    // The legacy scheduling contract reports event synchronization, independent of free/busy access.
    status: "not_configured",
    syncReady: false,
    calendarId: null,
    suggestedEvent: {
      title: `Reuniao comercial - ${leadName}`,
      startAt: meetingWindow.startAt,
      endAt: meetingWindow.endAt,
      description: [
        `Lead: ${leadName}`,
        leadCompany ? `Empresa: ${leadCompany}` : "",
        leadPhone ? `Telefone: ${leadPhone}` : "",
        cleanText(input.lead.notes, 400) ? `Resumo: ${cleanText(input.lead.notes, 400)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      attendees: leadEmail ? [leadEmail] : [],
    },
  } satisfies LeadSchedulingAdapter;
}
