import { createHash } from "node:crypto";
import { appointmentTimeZone } from "./appointment-wall-time";

export type ProposalDeliveryProof = {
  source: "commercial_os_proposal_delivery";
  proposalId: string;
  approvalId: string;
  jobId: string;
  taskId: string;
  fulfillmentReviewId: string;
  offerId: string;
  offerSourceHash: string;
  approvedBy: string;
  revision?: {
    kind: "counterproposal";
    negotiationReviewId: string;
    baseProposalId: string;
    responseId: string;
  };
  content: {
    title: string;
    summary: string;
    totalValue: number;
    validUntil: string | null;
  };
  contentHash: string;
};

export function proposalDeliveryDigest(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function proposalDeliveryContentHash(content: ProposalDeliveryProof["content"]): string {
  return proposalDeliveryDigest(content.title, content.summary, content.totalValue, content.validUntil);
}

export function formatProposalValue(value: number): string {
  if (!Number.isFinite(value) || value < 0) throw new Error("invalid_proposal_delivery_value");
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function proposalDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(value + "T12:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null;
}

export function formatProposalValidity(value: string): string {
  const parsed = proposalDate(value);
  if (!parsed) throw new Error("invalid_proposal_delivery_validity");
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric",
    timeZone: "UTC" }).format(parsed);
}

/** A dated proposal is valid through the end of that calendar day in the company's time zone. */
export function proposalValidityState(validUntil: string | null, timezone: unknown, nowMs: number) {
  if (validUntil === null) return "undated";
  const timeZone = appointmentTimeZone(timezone);
  if (!timeZone || !proposalDate(validUntil) || !Number.isFinite(new Date(nowMs).getTime())) return "unknown";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, calendar: "gregory", numberingSystem: "latn",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(nowMs);
  const date = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [date.year.padStart(4, "0"), date.month, date.day].join("-") > validUntil ? "expired" : "valid";
}

/** Exact approved proposal content. No model-generated wording enters the delivery path. */
export function renderProposalDelivery(proof: ProposalDeliveryProof): string {
  const validity = proof.content.validUntil ? `\nValidade: ${formatProposalValidity(proof.content.validUntil)}` : "";
  return `*${proof.content.title}*\n\n${proof.content.summary}\n\nValor: ${formatProposalValue(proof.content.totalValue)}${validity}\n\n` +
    "Se quiser, posso esclarecer qualquer ponto por aqui.";
}

export function proposalDeliveryPayloadHash(text: string, proof: ProposalDeliveryProof): string {
  return proposalDeliveryDigest(text, proof.source, proof.proposalId, proof.approvalId, proof.jobId,
    proof.taskId, proof.fulfillmentReviewId, proof.offerId, proof.offerSourceHash, proof.approvedBy,
    proof.revision || null, proof.content, proof.contentHash);
}
