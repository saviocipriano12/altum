import { createHash } from "node:crypto";

export type AppointmentNoticeChange = {
  kind: "rescheduled" | "canceled";
  version: number;
  destination: { phone: string; channelId: string };
};

export type OfferFulfillmentConfirmationProof = {
  source: "offer_fulfillment_application";
  fulfillmentKind: "appointment" | "proposal";
  taskId: string;
  reviewId: string;
  offerId: string;
  offerName: string;
  sourceHash: string;
  applicationRecordId: string;
  applicationHash: string;
  appointmentChange?: AppointmentNoticeChange;
  application: {
    kind: "appointment";
    startAt: string;
    endAt: string;
    timeZone: string;
  } | {
    kind: "proposal";
    status: "Rascunho";
    totalValue: number;
    validUntil: string | null;
    summaryHash: string;
  };
};

export function offerFulfillmentConfirmationDigest(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function fulfillmentNoticeJobId(tenantId: string, caseId: string, taskId: string, appointmentVersion?: number) {
  return `fulfillment_notice_${offerFulfillmentConfirmationDigest(tenantId, caseId, taskId,
    ...(appointmentVersion === undefined ? [] : [appointmentVersion]))}`;
}

function formatAppointmentPart(value: string, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("invalid_fulfillment_confirmation_date");
  try {
    return new Intl.DateTimeFormat("pt-BR", { timeZone, ...options }).format(date);
  } catch {
    throw new Error("invalid_fulfillment_confirmation_timezone");
  }
}

export function formatAppointmentSlot({ startAt, endAt, timeZone }: { startAt: string; endAt: string; timeZone: string }) {
  const date = formatAppointmentPart(startAt, timeZone, {
    weekday: "long", day: "2-digit", month: "long", year: "numeric",
  });
  const time = (value: string) => formatAppointmentPart(value, timeZone, {
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  return `${date}, das ${time(startAt)} às ${time(endAt)}`;
}

/** Customer-facing language is derived only from the committed application proof.
 * A proposal draft is deliberately never described as sent or delivered. */
export function renderOfferFulfillmentConfirmation(proof: OfferFulfillmentConfirmationProof): string {
  if (proof.application.kind === "proposal") {
    return `A equipe preparou o rascunho da proposta de ${proof.offerName}. ` +
      "Os detalhes ainda serão revisados com você antes do envio final.";
  }
  if (proof.appointmentChange?.kind === "canceled") {
    return `A equipe cancelou o seu agendamento de ${proof.offerName}. Se quiser combinar outro horário, me avise por aqui.`;
  }
  const status = proof.appointmentChange?.kind === "rescheduled" ? "foi remarcado" : "ficou agendado";
  return `Seu atendimento de ${proof.offerName} ${status} para ${formatAppointmentSlot(proof.application)}. ` +
    "Se precisar ajustar, me avise por aqui.";
}

export function offerFulfillmentConfirmationPayloadHash(text: string,
  proof: OfferFulfillmentConfirmationProof): string {
  return offerFulfillmentConfirmationDigest(text, proof.source, proof.fulfillmentKind, proof.taskId,
    proof.reviewId, proof.offerId, proof.offerName, proof.sourceHash, proof.applicationRecordId,
    proof.applicationHash, proof.application, ...(proof.appointmentChange ? [proof.appointmentChange] : []));
}
