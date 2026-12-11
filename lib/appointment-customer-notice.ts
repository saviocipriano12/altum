export type AppointmentCustomerNoticeKind = "confirmation" | "reschedule" | "cancellation";

export function readAppointmentCustomerNoticeKind(value: unknown): AppointmentCustomerNoticeKind | null {
  return value === "confirmation" || value === "reschedule" || value === "cancellation" ? value : null;
}

export function appointmentCustomerNoticeKind(appointment: {
  status?: unknown; requestedByCustomer?: unknown; canceledByCustomer?: unknown; customerScheduleNotice?: unknown;
}): AppointmentCustomerNoticeKind | null {
  if (appointment.requestedByCustomer !== true) return null;
  if (appointment.status === "canceled") {
    return appointment.customerScheduleNotice === "cancellation" && appointment.canceledByCustomer !== true ? "cancellation" : null;
  }
  if (appointment.customerScheduleNotice === "reschedule" &&
      (appointment.status === "scheduled" || appointment.status === "confirmed")) return "reschedule";
  return appointment.status === "confirmed" ? "confirmation" : null;
}

export const appointmentNoticeTitle: Record<AppointmentCustomerNoticeKind, string> = {
  confirmation: "Confirmação de reunião",
  reschedule: "Aviso de remarcação",
  cancellation: "Aviso de cancelamento",
};
