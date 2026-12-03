import "server-only";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { resolveAsaasPaymentBinding } from "@/lib/server/asaas-payment-binding";
import { isVerifiedAsaasBillingProof } from "@/lib/server/crm/asaas-commercial-proof";
import { commitAsaasFinanceMutation } from "@/lib/server/crm/asaas-finance-occurrence";
import { commitAsaasLeadPayment } from "@/lib/server/crm/asaas-lead-payment";
import { commitAsaasCommercialState } from "@/lib/server/crm/asaas-commercial-state";
import { type AsaasMutationExecution } from "@/lib/server/crm/asaas-mutation-execution";
import { prepareTenantBillingReactivation } from "@/lib/server/contract-billing";
import { normalizeTenantEntitlements } from "@/lib/tenant-entitlements";
import { getPlatformPlanEntitlements } from "@/lib/platform-plan-entitlements";
import { getBillingBlockAt } from "@/lib/platform-subscription-policy";
import { projectAsaasContractAccess } from "@/lib/asaas-contract-access";
import { planAsaasLinkedPlatformOrder, writeAsaasLinkedPlatformOrder, planAsaasPaymentOrder, asaasPaymentOrderHeld, asaasPlatformOrderApplies, writeAsaasPaymentOrder } from "@/lib/server/asaas-payment-order";

export type AsaasMappedPayment = { status: "pendente" | "pago" | "atrasado" | "cancelado"; isPaid?: boolean };
type Root = { tenantId: string; paidId: string | null; stageId: string | null };
function text(value: unknown, max = 240) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function platformPatch(current: FirebaseFirestore.DocumentData, input: { event: string; chargeId: string; payment: Record<string, unknown>; mapped: AsaasMappedPayment }, planId: string, subscriptionId: string) {
  const patch: FirebaseFirestore.DocumentData = { billingProvider: "asaas", asaasLastEvent: input.event, asaasLastPaymentId: input.chargeId, updatedAt: FieldValue.serverTimestamp() };
  if (subscriptionId) patch.asaasSubscriptionId = subscriptionId;
  if (input.mapped.isPaid) {
    Object.assign(patch, { billingStatus: "active", status: "active", platformPlan: planId, billingActivatedAt: FieldValue.serverTimestamp(), blockedReason: null, billingBlockAt: FieldValue.delete(), billingOverdueAt: FieldValue.delete() });
    if (!current.subscriptionStartedAt) patch.subscriptionStartedAt = FieldValue.serverTimestamp();
    if (current.cancelAtPeriodEnd || ["refund_pending", "cancelled"].includes(current.billingStatus) || current.billingOperationPending) {
      for (const key of ["billingStatus", "status", "platformPlan"]) { if (current[key] === undefined) delete patch[key]; else patch[key] = current[key]; }
    }
  } else if (input.mapped.status === "atrasado" && !current.cancelAtPeriodEnd && !current.billingOperationPending && !["refund_pending", "cancelled"].includes(String(current.billingStatus))) {
    Object.assign(patch, { billingStatus: "past_due", status: "active", billingOverdueAt: FieldValue.serverTimestamp(), billingBlockAt: getBillingBlockAt(input.payment.dueDate), blockedReason: null });
  } else if (input.event === "PAYMENT_REFUND_IN_PROGRESS") {
    Object.assign(patch, { billingStatus: "refund_pending", status: "active", refundRequestedAt: FieldValue.serverTimestamp() });
  } else if (input.event === "PAYMENT_REFUNDED") {
    Object.assign(patch, { billingStatus: "cancelled", status: "blocked", blockedReason: "asaas_refunded", refundedAt: FieldValue.serverTimestamp() });
  } else if (input.mapped.status === "cancelado" && !current.cancelAtPeriodEnd && !current.billingOperationPending && !["cancel_scheduled", "refund_pending", "cancelled"].includes(String(current.billingStatus))) {
    Object.assign(patch, { billingStatus: "blocked", status: "blocked", blockedReason: `asaas_${input.mapped.status}` });
  }
  return patch;
}

/** Claim/authentication stay in the original handler. Unique commercial
 * admission, financial facts, access projections and completion share a commit;
 * original CRM services still produce their own jobs/events/receipts. */
export async function commitAsaasPaymentEvent(input: { ledgerId: string; event: string; chargeId: string; payment: Record<string, unknown>; mapped: AsaasMappedPayment }) {
  const ledgerRef = adminDb.collection("asaas_webhook_events_internal").doc(input.ledgerId);
  return adminDb.runTransaction(async tx => {
    const ledger = (await tx.get(ledgerRef)).data(), proof = ledger?.commercialPayment;
    if (!ledger || ledger.status !== "processing" || ledger.chargeId !== input.chargeId || ledger.event !== input.event || !isVerifiedAsaasBillingProof(proof, input.chargeId, Boolean(input.mapped.isPaid)) || proof.event !== input.event) throw new Error("ASAAS_PAYMENT_AUTHORITY_CHANGED");
    const binding = await resolveAsaasPaymentBinding(tx, input.payment, input.chargeId);
    const empty = { commercialRoots: [] as Root[], financeUpdated: 0, leadsUpdated: 0, reactivationChecked: 0 };
    // Admission before the producer stores its invoice must remain retryable.
    // The handler records failed; a later identical delivery can resolve binding.
    if (binding.unknown) throw new Error("ASAAS_LOCAL_BINDING_PENDING");
    if (binding.previousSubscription) {
      tx.set(ledgerRef, { status: "completed", ignored: "previous_subscription", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, ignored: true };
    }
    const { tenantId, tenant, selfService, subscriptionId, invoice, finance, lead } = binding;
    // Commercial lead services already own their atomic order/amount proof.
    // Complete the previously unprotected no-lead/projection path here; do not
    // replace those services or grant access when a commercial mutation refuses.
    if (invoice && finance && input.mapped.isPaid && Math.round(Number(finance.valor) * 100) !== proof.amountCents) throw new Error("ASAAS_FINANCE_AMOUNT_CHANGED");
    const projectionRef = adminDb.collection("financeiro").doc(binding.projectionId);
    if (selfService && !invoice && subscriptionId && (await tx.get(projectionRef)).exists) throw new Error("ASAAS_PROJECTION_ID_REQUIRES_REVIEW");
    const order = !lead ? await planAsaasPaymentOrder(tx, binding, proof, input.ledgerId) : null;
    const linkedPlatformOrder = lead ? await planAsaasLinkedPlatformOrder(tx, binding, proof, input.ledgerId) : null;
    if (linkedPlatformOrder?.decision === "reconcile") {
      writeAsaasLinkedPlatformOrder(tx, linkedPlatformOrder, { holdOnly: true });
      tx.set(ledgerRef, { status: "completed", requiresReconciliation: true, ignored: "ambiguous_provider_order",
        completionMeaning: "event_retained_for_reconciliation_no_business_change", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, ignored: true, requiresReconciliation: true };
    }
    if (order?.charge.decision === "stale") {
      writeAsaasPaymentOrder(tx, order, { ignored: true });
      tx.set(ledgerRef, { status: "completed", ignored: "older_provider_timestamp", requiresReconciliation: false,
        completionMeaning: "older_event_recorded_no_business_change", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, ignored: true };
    }
    if (order && asaasPaymentOrderHeld(order)) {
      writeAsaasPaymentOrder(tx, order, { holdOnly: true });
      tx.set(ledgerRef, { status: "completed", requiresReconciliation: true, ignored: "ambiguous_provider_order",
        completionMeaning: "event_retained_for_reconciliation_no_business_change", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, ignored: true, requiresReconciliation: true };
    }
    if (order?.charge.decision === "same_fact" && (!order.platform || order.platform.decision !== "apply")) {
      writeAsaasPaymentOrder(tx, order);
      tx.set(ledgerRef, { status: "completed", requiresReconciliation: false,
        completionMeaning: "same_financial_fact_no_business_change", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, ignored: true };
    }
    const platformApplies = linkedPlatformOrder ? linkedPlatformOrder.decision === "apply" : asaasPlatformOrderApplies(order);
    const tenantPatch = selfService && platformApplies ? platformPatch(tenant, input, selfService.planId, subscriptionId) : null;
    let entitlementAfter = binding.entitlementSnap.data() || null, entitlementWrite: FirebaseFirestore.DocumentData | null = null;
    if (selfService && platformApplies && input.mapped.isPaid && !tenant.cancelAtPeriodEnd && !tenant.billingOperationPending && !["cancelled", "refund_pending"].includes(String(tenant.billingStatus))) {
      const current = entitlementAfter ? normalizeTenantEntitlements(tenantId, entitlementAfter) : null, source = String(current?.entitlementSource || "");
      if (!current || !(source.startsWith("admin_") || current.mode === "custom" && source !== "trial")) {
        const plan = getPlatformPlanEntitlements(selfService.planId);
        entitlementWrite = { version: 1, tenantId, mode: "custom", modules: plan.modules, limits: plan.limits, entitlementSource: "asaas_webhook", platformPlan: selfService.planId, updatedAt: FieldValue.serverTimestamp(), updatedBy: "asaas_webhook", updatedByName: "asaas_webhook" };
        entitlementAfter = { ...entitlementAfter, ...entitlementWrite };
      }
    }
    let projection: FirebaseFirestore.DocumentData | null = null;
    if (selfService && !invoice && subscriptionId) {
      const dueDate = text(input.payment.dueDate, 20) || null, invoiceUrl = text(input.payment.invoiceUrl, 500) || null;
      projection = { tenantId, clientId: binding.contractId, contractId: binding.contractId, descricao: "Assinatura Altum", valor: Number(input.payment.value || 0) || 0, status: input.mapped.status,
        dueDate, vencimento: dueDate, contractDueDate: dueDate, billingType: text(input.payment.billingType, 40) || "PIX", asaasChargeId: input.chargeId, asaasSubscriptionId: subscriptionId,
        invoiceUrl, paymentLink: invoiceUrl, contractAutoBilling: true, asaasEvent: input.event, asaasStatus: text(input.payment.status, 80) || null, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    }
    const execution: AsaasMutationExecution = { transaction: tx, ...(selfService ? { platform: { tenantId, tenant: { ...tenant, ...(tenantPatch || {}) }, entitlements: entitlementAfter, ...(projection ? { projection: { id: projectionRef.id, data: projection } } : {}) } } : {}) };
    const reactivation = platformApplies && !selfService && invoice && finance?.contractAutoBilling === true && input.mapped.isPaid
      ? await prepareTenantBillingReactivation(tx, { tenantId, financeId: invoice.id, asaasChargeId: input.chargeId, ledgerId: input.ledgerId }, true) : null;
    const roots: Root[] = [];
    let ignored = false, reconciliationError: string | null = null;
    if (invoice && finance && lead && !binding.projectionOnly) {
      const billing = selfService || finance.contractAutoBilling === true ? { platformTenantId: selfService?.tenantId, subscriptionId: subscriptionId || undefined } : undefined;
      const linkLeadId = !binding.linkedLeadId ? lead.id : undefined;
      if (input.mapped.isPaid) {
        const result = await commitAsaasFinanceMutation({ financeId: invoice.id, ledgerId: input.ledgerId, chargeId: input.chargeId,
          patch: { status: input.mapped.status, meioPagamento: text(input.payment.billingType, 40) || null, asaasEvent: input.event, asaasStatus: text(input.payment.status, 80) || null, updatedAt: FieldValue.serverTimestamp(), dataPagamento: FieldValue.serverTimestamp(), paymentConfirmedAt: FieldValue.serverTimestamp() }, billing, linkLeadId }, execution);
        ignored = "ignored" in result && Boolean(result.ignored);
        reconciliationError = "reconciliationError" in result ? result.reconciliationError || null : null;
        if (result.financePaidOccurrenceId) roots.push({ tenantId, paidId: result.financePaidOccurrenceId, stageId: result.financeStageTransitionId });
      } else {
        const result = await commitAsaasCommercialState({ financeId: invoice.id, ledgerId: input.ledgerId, chargeId: input.chargeId, billing, linkLeadId }, execution);
        ignored = result.ignored;
      }
    } else if (lead) {
      const billing = selfService ? { platformTenantId: tenantId, subscriptionId: subscriptionId || undefined } : undefined;
      if (input.mapped.isPaid) {
        const result = await commitAsaasLeadPayment({ leadId: lead.id, ledgerId: input.ledgerId, chargeId: input.chargeId, billing }, execution);
        ignored = "ignored" in result && Boolean(result.ignored);
        reconciliationError = "reconciliationError" in result ? result.reconciliationError || null : null;
        if (result.financeStageTransitionId) roots.push({ tenantId, paidId: null, stageId: result.financeStageTransitionId });
      } else {
        const result = await commitAsaasCommercialState({ leadId: lead.id, ledgerId: input.ledgerId, chargeId: input.chargeId, billing }, execution);
        ignored = result.ignored;
      }
    } else if (invoice && finance) {
      if (input.mapped.isPaid && Math.round(Number(finance.valor) * 100) !== proof.amountCents) throw new Error("ASAAS_FINANCE_AMOUNT_CHANGED");
    }
    if (reconciliationError) {
      // The original service may persist an operational hold without granting
      // access or confirming a financial fact. Preserve that review evidence.
      tx.set(ledgerRef, { status: "failed", error: reconciliationError, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ...empty, reconciliationError };
    }
    if (!ignored) {
      if (invoice && finance && (!lead || binding.projectionOnly)) {
        const patch: FirebaseFirestore.DocumentData = { status: input.mapped.status, meioPagamento: text(input.payment.billingType, 40) || null, asaasEvent: input.event, asaasStatus: text(input.payment.status, 80) || null, updatedAt: FieldValue.serverTimestamp() };
        if (input.mapped.isPaid) Object.assign(patch, { dataPagamento: FieldValue.serverTimestamp(), paymentConfirmedAt: FieldValue.serverTimestamp() });
        tx.update(invoice.ref, patch);
      }
      if (projection) tx.create(projectionRef, projection);
      if (selfService && tenantPatch) {
        tx.set(binding.tenantRef, tenantPatch, { merge: true });
        tx.set(binding.contractSnap.ref, { billingProvider: "asaas", platformAccessMode: "asaas_subscription", platformPlan: selfService.planId,
          ...projectAsaasContractAccess({ ...tenant, ...tenantPatch }),
          ...(subscriptionId ? { asaasSubscriptionId: subscriptionId } : {}), asaasLastPaymentId: input.chargeId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        if (entitlementWrite) tx.set(binding.entitlementSnap.ref, entitlementWrite, { merge: true });
      }
      reactivation?.apply();
      if (order) writeAsaasPaymentOrder(tx, order);
      if (linkedPlatformOrder) writeAsaasLinkedPlatformOrder(tx, linkedPlatformOrder);
    }
    tx.set(ledgerRef, { status: "completed", ...(order ? { requiresReconciliation: false } : {}),
      ...((order?.platform?.decision === "stale" || linkedPlatformOrder?.decision === "stale") ? { platformIgnored: "older_platform_financial_fact" } : {}), completedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { commercialRoots: roots, financeUpdated: binding.invoices.size, leadsUpdated: binding.chargeLeads.size, reactivationChecked: reactivation ? 1 : 0, ignored };
  });
}
