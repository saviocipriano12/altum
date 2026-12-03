import type { CommercialCaseContext } from "./case-context";
import type { CaseOwner } from "./case-store";
import type { AppointmentChangeKind, AppointmentChangeTarget } from "./appointment-status";
import { canProcessAfterAgentReturn } from "./case-event-execution";

export type CommercialHandoffPacket = {
  schemaVersion: 1;
  tenantId: string;
  caseId: string;
  transferId: string;
  caseVersion: number;
  triggerSourceId: string;
  from: CaseOwner;
  to: CaseOwner;
  reason: string;
  reasonIsInterpretation: true;
  appointmentRequest?: { kind: AppointmentChangeKind; target: AppointmentChangeTarget | null };
  latestCustomerRequest: { sourceId: string; messageId: string; text: string } | null;
  recentMessages: Array<{ kind: string; sourceId: string; messageId: string; text: string }>;
  facts: Array<{ key: string; value: string; mode: string; evidenceSourceId: string }>;
  openCommitments: Array<{ commitmentId: string; title: string; dueAtMs: number;
    status: string; assignedTo: CaseOwner; promiseSourceId: string }>;
  specialistChecks: Array<{ roleId: string; taskId: string; source: string; status: string }>;
  contextTruncated: boolean;
};

function boundedValue(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return String(text ?? "").slice(0, max);
}

/** Produces a source-linked snapshot for a human, without inventing a summary. */
export function buildCommercialHandoffPacket(input: { context: CommercialCaseContext;
  transferId: string; triggerSourceId: string; to: CaseOwner; reason: string }): CommercialHandoffPacket {
  const { context } = input;
  const trigger = context.events.find((event) => event.sourceId === input.triggerSourceId);
  if (!context.active || context.owner?.kind !== "agent" || input.to.kind !== "human" ||
      !trigger) {
    throw new Error("handoff_packet_context_invalid");
  }
  const messages = context.events.filter((event) => event.message &&
    ["customer_message", "human_message", "assistant_message", "automation_message"].includes(event.kind));
  const latestCustomer = [...messages].reverse().find((event) => event.kind === "customer_message" &&
    event.version <= trigger.version && canProcessAfterAgentReturn(context, event));
  const checks = context.events.filter((event) => event.kind === "specialist_result" &&
    event.specialistRoleId && event.specialistResult);
  const open = context.commitments.filter((item) => ["open", "reported_done", "escalated"].includes(item.status));
  return { schemaVersion: 1, tenantId: context.tenantId, caseId: context.caseId,
    transferId: input.transferId, caseVersion: context.version, triggerSourceId: input.triggerSourceId,
    from: context.owner, to: input.to, reason: input.reason.slice(0, 500), reasonIsInterpretation: true,
    latestCustomerRequest: latestCustomer?.message ? { sourceId: latestCustomer.sourceId,
      messageId: latestCustomer.message.messageId, text: latestCustomer.message.text.slice(0, 2000) } : null,
    recentMessages: messages.slice(-10).map((event) => ({ kind: event.kind, sourceId: event.sourceId,
      messageId: event.message!.messageId, text: event.message!.text.slice(0, 1200) })),
    facts: context.facts.slice(0, 20).map((fact) => ({ key: fact.key,
      value: boundedValue(fact.value, 400), mode: fact.mode, evidenceSourceId: fact.evidenceSourceId })),
    openCommitments: open.slice(0, 20).map((item) => ({ commitmentId: item.commitmentId,
      title: item.title.slice(0, 300), dueAtMs: item.dueAtMs, status: item.status,
      assignedTo: item.assignedTo, promiseSourceId: item.promiseSourceId })),
    specialistChecks: checks.slice(-8).map((event) => ({ roleId: event.specialistRoleId!,
      taskId: event.referenceId, source: event.specialistResult!.source,
      status: "status" in event.specialistResult! ? event.specialistResult!.status :
        event.specialistResult!.source === "shopify_live" ? event.specialistResult!.searchState :
          event.specialistResult!.source === "shopify_variant_media" ? event.specialistResult!.mediaState :
            event.specialistResult!.source === "shopify_purchase_link" ? event.specialistResult!.purchaseState :
              event.specialistResult!.source === "shopify_variant_alternatives"
                ? event.specialistResult!.alternativesState : "unknown" })),
    contextTruncated: context.hasEarlierEvents || messages.length > 10 || context.facts.length > 20 ||
      open.length > 20 || checks.length > 8 };
}
