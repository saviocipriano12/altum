import { commercialRecordId } from "./client-commercial-navigation";
import { activityDateIso } from "./crm-activity";

export type CrmAppointmentSummaryRecord = {
  id: string;
  status?: string | null;
  title?: string | null;
  ownerName?: string | null;
  startAt?: unknown;
  endAt?: unknown;
};

function timestamp(value: unknown) {
  const iso = activityDateIso(value);
  return iso ? Date.parse(iso) : null;
}

type AppointmentCandidate = {
  item: CrmAppointmentSummaryRecord;
  label: string;
  priority: number;
  order: number;
};

export function chooseCrmAppointment(items: CrmAppointmentSummaryRecord[], now: number) {
  let selected: AppointmentCandidate | null = null;

  for (const item of items) {
    if (!commercialRecordId(item.id)) continue;
    const start = timestamp(item.startAt);
    const end = timestamp(item.endAt);
    const status = item.status || "scheduled";
    const scheduled = status === "scheduled" || status === "confirmed";
    let candidate: AppointmentCandidate;
    if (scheduled && start !== null && start <= now && end !== null && end > now) {
      candidate = { item, label: "Reunião em andamento", priority: 0, order: start };
    } else if (scheduled && start !== null && start >= now) {
      candidate = { item, label: "Próxima reunião", priority: 1, order: start };
    } else if (scheduled && start !== null) {
      candidate = { item, label: "Reunião a revisar", priority: 2, order: -start };
    } else if (scheduled || status === "draft") {
      candidate = {
        item,
        label: status === "draft" ? "Sugestão de reunião" : "Reunião sem horário",
        priority: 3,
        order: start ?? Infinity,
      };
    } else if (start !== null && ["completed", "canceled", "no_show"].includes(status)) {
      const label = status === "completed" ? "Última reunião concluída"
        : status === "canceled" ? "Reunião cancelada" : "Cliente não compareceu";
      candidate = { item, label, priority: 4, order: Math.abs(start - now) };
    } else {
      continue;
    }
    if (!selected || candidate.priority < selected.priority || (
      candidate.priority === selected.priority && candidate.order < selected.order
    )) selected = candidate;
  }
  return selected && { item: selected.item, label: selected.label };
}
