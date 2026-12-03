import "server-only";
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { parseAsaasEventTime } from "@/lib/server/crm/asaas-event-time";
import { decideProviderEventOrder, type ProviderFact, type ProviderOrderCursor, type ProviderOrderDecision } from "@/lib/provider-event-order";
import type { resolveAsaasPaymentBinding } from "@/lib/server/asaas-payment-binding";

type Binding = Extract<Awaited<ReturnType<typeof resolveAsaasPaymentBinding>>, { unknown: false }>;
type Row = FirebaseFirestore.DocumentData;
type Order = ProviderOrderDecision & { ref: FirebaseFirestore.DocumentReference; type: string; resourceId: string; binding: string; tenantId: string;
  incoming: ProviderFact; previous: Row | null; canWrite: boolean; ledgerId: string; proofFingerprint: string };
export type AsaasPaymentOrder = { charge: Order; platform: Order | null };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function state(event: unknown, fallback?: unknown): string | null {
  if (["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"].includes(String(event))) return "paid";
  if (event === "PAYMENT_REFUND_IN_PROGRESS") return "refund_pending";
  if (event === "PAYMENT_REFUNDED") return "refunded";
  if (event === "PAYMENT_OVERDUE") return "overdue";
  if (["PAYMENT_CREATED", "PAYMENT_AWAITING_RISK_ANALYSIS", "PAYMENT_RESTORED"].includes(String(event))) return "pending";
  if (["PAYMENT_DELETED", "PAYMENT_CANCELED", "PAYMENT_CHARGEBACK_REQUESTED", "PAYMENT_CHARGEBACK_DISPUTE"].includes(String(event))) return String(event);
  return ({ pago: "paid", atrasado: "overdue", cancelado: "cancelled" } as Record<string, string>)[String(fallback)] || null;
}
/** A later metadata event can replace asaasLastEvent in legacy records.
 * Losing that label does not erase a stored payment/access fact or supply its
 * missing clock. Conflicting transitions still require reconciliation. */
function legacyPlatformState(tenant: Row): string | null {
  if (!tenant.asaasLastPaymentId) return null;
  return state(tenant.asaasLastEvent) || ({ active: "paid", past_due: "overdue", refund_pending: "refund_pending",
    cancelled: "refunded", blocked: "blocked" } as Record<string, string>)[String(tenant.billingStatus)] || "unknown_recorded_payment";
}
function validFact(value: unknown): value is ProviderFact {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.fingerprint === "string" && /^[a-f0-9]{64}$/.test(row.fingerprint) && typeof row.state === "string"
    && ["absolute", "provider_wall_clock", "unknown"].includes(String(row.clockDomain))
    && (row.occurredAtMs === null || typeof row.occurredAtMs === "number" && Number.isFinite(row.occurredAtMs) && row.occurredAtMs > 0);
}
async function plan(tx: FirebaseFirestore.Transaction, input: { type: string; resourceId: string; binding: string; tenantId: string;
  incoming: ProviderFact; legacyState: string | null; ledgerId: string; proofFingerprint: string }): Promise<Order> {
  const ref = adminDb.collection("jobs").doc(`${input.type}_${digest(input.resourceId)}`), previous = (await tx.get(ref)).data() || null;
  const base = { ...input, ref, previous, canWrite: true };
  if (previous && (previous.type !== input.type || previous.protocolVersion !== 1 || previous.resourceId !== input.resourceId
    || previous.tenantId !== input.tenantId || previous.binding !== input.binding || !["observed", "reconciliation_required"].includes(previous.status)
    || previous.fact !== null && !validFact(previous.fact) || previous.status === "observed" && (!validFact(previous.fact)
      || !/^[a-f0-9]{64}$/.test(String(previous.sourceLedgerId || "")) || !/^[a-f0-9]{64}$/.test(String(previous.sourceProofFingerprint || ""))))) {
    return { ...base, canWrite: false, decision: "reconcile", reason: "cursor_identity_or_protocol_requires_review", nextFact: null };
  }
  const cursor: ProviderOrderCursor | null = previous ? { binding: previous.binding, status: previous.status, fact: previous.fact } : null;
  return { ...base, ...decideProviderEventOrder({ binding: input.binding, incoming: input.incoming, previous: cursor, legacyState: input.legacyState }) };
}

/** Complements the existing commercial/lead cursor for the coordinator's
 * previously unprotected projection/no-lead path. Read before any writes. */
export async function planAsaasPaymentOrder(tx: FirebaseFirestore.Transaction, binding: Binding, proof: Row, ledgerId: string): Promise<AsaasPaymentOrder> {
  const financialState = state(proof.event);
  if (!financialState) throw new Error("ASAAS_PAYMENT_ORDER_EVENT_INVALID");
  const purpose = Boolean(binding.selfService || binding.finance?.contractAutoBilling === true);
  const subscription = binding.subscriptionId || String(binding.finance?.asaasSubscriptionId || (purpose ? binding.tenant.asaasSubscriptionId : "") || "");
  const financeId = binding.invoice?.id || (binding.selfService ? binding.projectionId : "");
  const scope = digest([binding.tenantId, proof.chargeId, subscription, binding.contractId, financeId, binding.lead?.id || null, binding.selfService?.planId || null]);
  const incoming: ProviderFact = { state: financialState, fingerprint: digest([financialState, proof.amountCents, proof.method]),
    occurredAtMs: proof.occurredAtMs ?? null, clockDomain: proof.clockDomain };
  const charge = await plan(tx, { type: "asaas_payment_state_cursor", resourceId: proof.chargeId, binding: scope, tenantId: binding.tenantId,
    incoming, legacyState: binding.finance ? state(binding.finance.asaasEvent, binding.finance.status) : null, ledgerId, proofFingerprint: proof.fingerprint });
  const platform = purpose ? await planAsaasLinkedPlatformOrder(tx, binding, proof, ledgerId) : null;
  return { charge, platform };
}

/** A platform subscription remains the same resource when its payments have
 * commercial leads. Keep their existing per-charge services; order only their
 * shared platform projection here, in the same coordinator transaction. */
export async function planAsaasLinkedPlatformOrder(tx: FirebaseFirestore.Transaction, binding: Binding, proof: Row, ledgerId: string): Promise<Order | null> {
  const purpose = Boolean(binding.selfService || binding.finance?.contractAutoBilling === true);
  if (!purpose) return null;
  const subscription = binding.subscriptionId || String(binding.finance?.asaasSubscriptionId || binding.tenant.asaasSubscriptionId || "");
  const financialState = state(proof.event);
  if (!financialState) throw new Error("ASAAS_PLATFORM_ORDER_EVENT_INVALID");
  return plan(tx, { type: "asaas_platform_payment_cursor", resourceId: `${binding.tenantId}:${subscription || binding.contractId}`,
    binding: digest([binding.tenantId, subscription || null, binding.contractId, binding.selfService?.planId || null]), tenantId: binding.tenantId,
    incoming: { state: financialState, fingerprint: digest([proof.chargeId, digest([financialState, proof.amountCents, proof.method])]),
      occurredAtMs: proof.occurredAtMs ?? null, clockDomain: proof.clockDomain },
    legacyState: legacyPlatformState(binding.tenant), ledgerId, proofFingerprint: proof.fingerprint });
}

/** A subscription notification proves its metadata, never a new payment.
 * Inactivation also fences its access effect against the shared payment fact.
 * An older notification cannot revoke access proved by a newer payment. */
export async function planAsaasSubscriptionOrder(tx: FirebaseFirestore.Transaction, input: {
  tenantId: string; tenant: Row; subscriptionId: string; event: string; subscription: Row; occurredAt: unknown; ledgerId: string;
}) {
  const customer = String(input.subscription.customer || "").trim();
  if (customer && input.tenant.asaasCustomerId && customer !== input.tenant.asaasCustomerId) throw new Error("ASAAS_SUBSCRIPTION_CUSTOMER_CHANGED");
  const inactive = ["SUBSCRIPTION_INACTIVATED", "SUBSCRIPTION_DELETED"].includes(input.event);
  const subscriptionState = inactive ? "INACTIVE" : String(input.subscription.status || input.event.replace("SUBSCRIPTION_", "")).trim().slice(0, 80);
  const clock = parseAsaasEventTime(input.occurredAt), fingerprint = digest([input.subscriptionId, subscriptionState, customer,
    String(input.subscription.nextDueDate || "").trim()]), proofFingerprint = digest([input.event, fingerprint, clock]);
  const metadata = await plan(tx, { type: "asaas_subscription_state_cursor", resourceId: `${input.tenantId}:${input.subscriptionId}`,
    binding: digest([input.tenantId, input.subscriptionId, input.tenant.asaasCustomerId || customer || null]), tenantId: input.tenantId,
    incoming: { ...clock, state: subscriptionState, fingerprint }, legacyState: input.tenant.asaasSubscriptionStatus || null,
    ledgerId: input.ledgerId, proofFingerprint });
  const contractId = input.tenant.legacyClientId || input.tenantId;
  const platform = inactive ? await plan(tx, { type: "asaas_platform_payment_cursor", resourceId: `${input.tenantId}:${input.subscriptionId}`,
    binding: digest([input.tenantId, input.subscriptionId, contractId, input.tenant.platformPlan || null]), tenantId: input.tenantId,
    incoming: { ...clock, state: "subscription_inactive", fingerprint: digest(["subscription_inactive", input.subscriptionId]) },
    legacyState: legacyPlatformState(input.tenant), ledgerId: input.ledgerId, proofFingerprint }) : null;
  return { metadata, platform };
}

export function writeAsaasLinkedPlatformOrder(tx: FirebaseFirestore.Transaction, part: Order, options: { holdOnly?: boolean; ignored?: boolean } = {}) {
  writeAsaasOrderParts(tx, part.ledgerId, [["platform", part]], options);
}
export function writeAsaasSubscriptionOrder(tx: FirebaseFirestore.Transaction, order: Awaited<ReturnType<typeof planAsaasSubscriptionOrder>>, options: { holdOnly?: boolean; ignored?: boolean } = {}) {
  writeAsaasOrderParts(tx, order.metadata.ledgerId, [["subscription", order.metadata], ["platform", order.platform]], options);
}

export function asaasPaymentOrderHeld(order: AsaasPaymentOrder) {
  return [order.charge, order.platform].some(part => part?.decision === "reconcile");
}
export function asaasPlatformOrderApplies(order: AsaasPaymentOrder | null) {
  return !order?.platform || ["apply", "same_fact"].includes(order.platform.decision);
}
export function writeAsaasPaymentOrder(tx: FirebaseFirestore.Transaction, order: AsaasPaymentOrder, options: { holdOnly?: boolean; ignored?: boolean } = {}) {
  writeAsaasOrderParts(tx, order.charge.ledgerId, [["charge", order.charge], ["platform", order.platform]], options);
}
function writeAsaasOrderParts(tx: FirebaseFirestore.Transaction, ledgerId: string, parts: readonly (readonly [string, Order | null])[], options: { holdOnly?: boolean; ignored?: boolean }) {
  const summaries: Record<string, unknown> = {};
  for (const [kind, part] of parts) {
    if (!part) continue;
    summaries[kind] = { cursorId: part.ref.id, decision: part.decision, reason: part.reason, sourceProofFingerprint: part.proofFingerprint };
    if (!part.canWrite || options.ignored || part.decision === "stale" || options.holdOnly && part.decision !== "reconcile") continue;
    if (part.decision === "reconcile") {
      tx.set(part.ref, { ...(part.previous || { type: part.type, protocolVersion: 1, resourceId: part.resourceId, tenantId: part.tenantId,
        binding: part.binding, fact: null, createdAt: FieldValue.serverTimestamp() }), status: "reconciliation_required",
        reconciliationReason: part.reason, conflictingLedgerId: part.ledgerId, conflictingFact: part.incoming,
        sourceRequiresAuthoritativeReconciliation: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    } else {
      const anchorChanged = part.decision === "apply" || !part.previous?.fact
        || JSON.stringify(part.previous.fact) !== JSON.stringify(part.nextFact);
      tx.set(part.ref, { type: part.type, protocolVersion: 1, resourceId: part.resourceId, tenantId: part.tenantId, binding: part.binding,
        status: "observed", fact: part.nextFact,
        sourceLedgerId: anchorChanged ? part.ledgerId : part.previous!.sourceLedgerId,
        sourceProofFingerprint: anchorChanged ? part.proofFingerprint : part.previous!.sourceProofFingerprint,
        lastObservedLedgerId: part.ledgerId, lastObservedProofFingerprint: part.proofFingerprint,
        createdAt: part.previous?.createdAt || FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
  }
  tx.set(adminDb.collection("asaas_webhook_events_internal").doc(ledgerId), { temporalOrdering: summaries }, { merge: true });
}
