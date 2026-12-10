import { planAsaasSubscriptionOrder, writeAsaasSubscriptionOrder } from "@/lib/server/asaas-payment-order";
import { commitAsaasPaymentEvent } from "@/lib/server/asaas-payment-event";
import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { applyPlatformPlanEntitlements } from "@/lib/server/platform-plan-entitlements";
import { checkoutSubscriptionFields } from "@/lib/asaas-checkout-state";
import { recoverAsaasCheckoutOpening } from "@/lib/server/asaas-checkout-opening";
import { projectAsaasContractAccess } from "@/lib/asaas-contract-access";
import { readAsaasProjectionContract } from "@/lib/server/asaas-contract-projection";
import { isPlatformPlanId } from "@/lib/platform-plans";
import { asaasCommercialPaymentProof, matchesEarlierAsaasReferenceClassification } from "@/lib/server/crm/asaas-commercial-proof";
import { asaasCommercialApprovalId } from "@/lib/server/commercial-charge";
import { processFinancePaidOccurrence } from "@/lib/server/crm/finance-paid-occurrence";
import { processFinanceStageTransition } from "@/lib/server/crm/finance-stage-transition";
import { holdAsaasCommercialContentConflict } from "@/lib/server/crm/asaas-commercial-order";

const ASAAS_WEBHOOK_TOKEN = process.env.ASAAS_WEBHOOK_TOKEN;

function safeTokenEquals(incoming: string, expected: string) {
  const left = Buffer.from(incoming);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function parseSelfServiceReference(value: unknown) {
  const [prefix, tenantId, planId] = clean(value, 400).split(":");
  if (prefix !== "altum" || !tenantId || !planId) return null;
  return { tenantId: clean(tenantId, 180), planId: clean(planId, 80) };
}

type FinanceWebhookStatus = {
  status: "pendente" | "pago" | "atrasado" | "cancelado";
  title: string;
  detail: string;
  isPaid?: boolean;
};

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function normalizeEvent(value: unknown) {
  return clean(value, 80).toUpperCase();
}

function money(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "R$ 0,00";
  return parsed.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function mapWebhookStatus(event: string, payment: Record<string, unknown>): FinanceWebhookStatus | null {
  if (event === "PAYMENT_CREATED" || event === "PAYMENT_AWAITING_RISK_ANALYSIS") {
    return {
      status: "pendente",
      title: "Cobrança criada",
      detail: `Cobrança via ${clean(payment.billingType, 40) || "Asaas"} no valor de ${money(payment.value)} disponível para pagamento.`,
    };
  }
  if (event === "PAYMENT_RECEIVED" || event === "PAYMENT_CONFIRMED") {
    return {
      status: "pago",
      title: "Pagamento confirmado",
      detail: `Pagamento via ${clean(payment.billingType, 40) || "Asaas"} no valor de ${money(payment.value)} confirmado.`,
      isPaid: true,
    };
  }

  if (event === "PAYMENT_OVERDUE") {
    return {
      status: "atrasado",
      title: "Pagamento em atraso",
      detail: "A cobranca entrou em atraso no Asaas. Revisar follow-up financeiro.",
    };
  }

  if (event === "PAYMENT_RESTORED") {
    return {
      status: "pendente",
      title: "Cobranca reaberta",
      detail: "A cobranca foi restaurada no Asaas e voltou para status pendente.",
    };
  }

  if (
    event === "PAYMENT_DELETED" ||
    event === "PAYMENT_CANCELED" ||
    event === "PAYMENT_REFUNDED" ||
    event === "PAYMENT_REFUND_IN_PROGRESS" ||
    event === "PAYMENT_CHARGEBACK_REQUESTED" ||
    event === "PAYMENT_CHARGEBACK_DISPUTE"
  ) {
    return {
      status: "cancelado",
      title: "Cobranca cancelada",
      detail: "A cobranca foi cancelada/estornada no Asaas.",
    };
  }

  return null;
}

export async function POST(req: Request) {
  let eventLedgerRef: FirebaseFirestore.DocumentReference | null = null;
  let ledgerClaimed = false;
  try {
    if (!ASAAS_WEBHOOK_TOKEN) {
      return NextResponse.json(
        { error: "ASAAS_WEBHOOK_TOKEN nao configurado no servidor." },
        { status: 503 }
      );
    }

    const incoming = req.headers.get("asaas-access-token") || req.headers.get("x-webhook-token");
    if (!incoming || !safeTokenEquals(incoming, ASAAS_WEBHOOK_TOKEN)) {
      return NextResponse.json({ error: "Webhook nao autorizado." }, { status: 401 });
    }

    const rawBody = await req.text();
    const body = JSON.parse(rawBody);
    const event = normalizeEvent(body?.event);
    const payment = body?.payment && typeof body.payment === "object"
      ? (body.payment as Record<string, unknown>)
      : {};
    const checkout = body?.checkout && typeof body.checkout === "object"
      ? (body.checkout as Record<string, unknown>)
      : {};
    const subscription = body?.subscription && typeof body.subscription === "object"
      ? (body.subscription as Record<string, unknown>)
      : {};

    const chargeId = clean(payment.id, 140);
    const checkoutId = clean(checkout.id, 180);
    const webhookSubscriptionId = clean(subscription.id, 180);
    if (!chargeId && !checkoutId && !webhookSubscriptionId) {
      return NextResponse.json({ received: true, ignored: true }, { status: 200 });
    }

    const eventKey = createHash("sha256")
      .update(clean(body?.id, 180) || `${event}:${chargeId || checkoutId || webhookSubscriptionId}:${clean(payment.status, 80) || clean(checkout.status, 80) || clean(subscription.status, 80)}`)
      .digest("hex");
    eventLedgerRef = adminDb.collection("asaas_webhook_events_internal").doc(eventKey);
    const commercialPayment = chargeId && event.startsWith("PAYMENT_") ? asaasCommercialPaymentProof(event, payment, body.dateCreated) : null;
    const duplicate = await adminDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(eventLedgerRef!);
      const previous = snapshot.data();
      const reclassifyRejectedReference = previous?.status === "failed" && previous.error === "ASAAS_REFERENCE_INVALID" &&
        commercialPayment && asaasCommercialApprovalId(payment.externalReference) &&
        matchesEarlierAsaasReferenceClassification(previous.commercialPayment, commercialPayment);
      if (commercialPayment && snapshot.data()?.commercialPayment && snapshot.data()?.commercialPayment.protocol !== commercialPayment.protocol) {
        await holdAsaasCommercialContentConflict(transaction, [chargeId, String(snapshot.data()?.chargeId || "")], eventKey, "legacy_proof_protocol_requires_review");
        return "legacy_proof";
      }
      if (!reclassifyRejectedReference && commercialPayment && previous?.commercialPayment &&
          previous.commercialPayment.fingerprint !== commercialPayment.fingerprint) {
        await holdAsaasCommercialContentConflict(transaction, [chargeId, String(snapshot.data()?.chargeId || "")], eventKey);
        return "content_changed";
      }
      const knownUnbound = snapshot.data()?.status === "completed" && snapshot.data()?.ignored === "no_local_binding";
      const reopenKnownUnbound = knownUnbound && commercialPayment && snapshot.data()?.commercialPayment?.fingerprint === commercialPayment.fingerprint;
      if (knownUnbound && !reopenKnownUnbound) throw new Error("ASAAS_LEGACY_UNBOUND_REQUIRES_RECONCILIATION");
      if (snapshot.exists && snapshot.data()?.status === "completed" && !reopenKnownUnbound) return snapshot.data()?.requiresReconciliation ? "reconciliation_required" : true;
      if (snapshot.data()?.status === "processing" && Number(snapshot.data()?.lockUntil) > Date.now()) return "busy";
      transaction.set(eventLedgerRef!, {
        event, chargeId: chargeId || null, checkoutId: checkoutId || null,
        subscriptionId: webhookSubscriptionId || null,
        ...(commercialPayment ? { commercialPayment } : {}),
        ...(reclassifyRejectedReference ? { error: FieldValue.delete() } : {}),
        status: "processing", attempts: FieldValue.increment(1),
        ...(reopenKnownUnbound ? {
          reopenedFrom: "no_local_binding", reopenedAt: FieldValue.serverTimestamp(),
          ...(snapshot.data()?.completedAt ? { priorIgnoredCompletedAt: snapshot.data()!.completedAt } : {}),
          ignored: FieldValue.delete(), completedAt: FieldValue.delete(), error: FieldValue.delete(),
        } : {}),
        lockUntil: Date.now() + 120_000,
        receivedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return false;
    });
    if (duplicate === "legacy_proof") throw new Error("ASAAS_PROOF_VERSION_REQUIRES_RECONCILIATION");
    if (duplicate === "content_changed") throw new Error("ASAAS_EVENT_CONTENT_CHANGED");
    if (duplicate === "busy") return NextResponse.json({ error: "Evento em processamento. Tente novamente." }, { status: 503 });
    if (duplicate === "reconciliation_required") return NextResponse.json({ received: true, duplicate: true, requiresReconciliation: true });
    if (duplicate === true) return NextResponse.json({ received: true, duplicate: true });
    ledgerClaimed = true;

    if (webhookSubscriptionId && event.startsWith("SUBSCRIPTION_")) {
      let reference = parseSelfServiceReference(subscription.externalReference);
      if (!reference) {
        const tenantMatch = await adminDb.collection("tenants").where("asaasSubscriptionId", "==", webhookSubscriptionId).limit(2).get();
        if (tenantMatch.size > 1) throw new Error("ASAAS_SUBSCRIPTION_BINDING_AMBIGUOUS");
        const tenantDoc = tenantMatch.docs[0];
        if (tenantDoc) reference = { tenantId: tenantDoc.id, planId: clean(tenantDoc.data().platformPlan, 80) };
      }
      const ignored = await adminDb.runTransaction(async tx => {
        if (reference?.tenantId) {
          const tenantRef = adminDb.collection("tenants").doc(reference.tenantId);
          const currentSnap = await tx.get(tenantRef);
          if (!currentSnap.exists) throw new Error("ASAAS_SUBSCRIPTION_TENANT_MISSING");
          const current = currentSnap.data()!;
          // CREATED is a notification, not authority to replace a saved generation.
          // Read the current generation in the same commit as its projection.
          if (current.asaasSubscriptionId && current.asaasSubscriptionId !== webhookSubscriptionId) {
            tx.set(eventLedgerRef!, { status: "completed", ignored: "previous_subscription", completedAt: FieldValue.serverTimestamp() }, { merge: true });
            return true;
          }
          const temporal = await planAsaasSubscriptionOrder(tx, { tenantId: reference.tenantId, tenant: current,
            subscriptionId: webhookSubscriptionId, event, subscription, occurredAt: body.dateCreated, ledgerId: eventKey });
          if ([temporal.metadata, temporal.platform].some(part => part?.decision === "stale")) {
            writeAsaasSubscriptionOrder(tx, temporal, { ignored: true });
            tx.set(eventLedgerRef!, { status: "completed", ignored: "older_provider_timestamp", completedAt: FieldValue.serverTimestamp() }, { merge: true });
            return true;
          }
          if ([temporal.metadata, temporal.platform].some(part => part?.decision === "reconcile")) {
            writeAsaasSubscriptionOrder(tx, temporal, { holdOnly: true });
            tx.set(eventLedgerRef!, { status: "completed", requiresReconciliation: true, ignored: "ambiguous_provider_order",
              completionMeaning: "event_retained_for_reconciliation_no_business_change", completedAt: FieldValue.serverTimestamp() }, { merge: true });
            return "reconciliation_required" as const;
          }
          if (temporal.metadata.decision === "same_fact" && (!temporal.platform || temporal.platform.decision !== "apply")) {
            writeAsaasSubscriptionOrder(tx, temporal);
            tx.set(eventLedgerRef!, { status: "completed", completedAt: FieldValue.serverTimestamp() }, { merge: true });
            return true;
          }
          const scheduledCancellation = current.billingStatus === "cancel_scheduled" || Boolean(current.billingOperationPending);
          const inactive = event === "SUBSCRIPTION_INACTIVATED" || event === "SUBSCRIPTION_DELETED";
          const patch: Record<string, unknown> = {
            asaasSubscriptionId: webhookSubscriptionId,
            asaasSubscriptionStatus: clean(subscription.status, 80) || event.replace("SUBSCRIPTION_", ""),
            asaasCustomerId: clean(subscription.customer, 180) || null,
            asaasNextDueDate: clean(subscription.nextDueDate, 80) || null,
            asaasLastEvent: event, updatedAt: FieldValue.serverTimestamp(),
          };
          // Subscription changes alone are not proof of payment or entitlement.
          if (inactive && !scheduledCancellation) Object.assign(patch, { billingStatus: "cancelled", status: "blocked", blockedReason: "asaas_subscription_inactive" });
          const contract = patch.billingStatus ? await readAsaasProjectionContract(tx, reference.tenantId, current) : null;
          writeAsaasSubscriptionOrder(tx, temporal);
          if (contract?.exists) tx.set(contract.ref, {
            ...projectAsaasContractAccess({ ...current, ...patch }),
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
          tx.set(tenantRef, patch, { merge: true });
        }
        tx.set(eventLedgerRef!, { status: "completed", completedAt: FieldValue.serverTimestamp() }, { merge: true });
        return false;
      });
      return NextResponse.json({ received: true, event, subscriptionId: webhookSubscriptionId, ...(ignored ? { ignored: true } : {}), ...(ignored === "reconciliation_required" ? { requiresReconciliation: true } : {}) });
    }

    if (checkoutId && event.startsWith("CHECKOUT_")) {
      const checkoutRef = adminDb.collection("asaas_checkouts").doc(checkoutId);
      const result = await adminDb.runTransaction(async tx => {
        const ledger = eventLedgerRef!;
        const finish = (checkoutUpdated: boolean, ignored?: string, requiresReconciliation = false) => {
          tx.set(ledger, {
            status: "completed", completedAt: FieldValue.serverTimestamp(),
            ...(ignored ? { ignored } : {}),
            ...(requiresReconciliation ? { requiresReconciliation } : {}),
          }, { merge: true });
          return { checkoutUpdated, ...(ignored ? { ignored: true } : {}), ...(requiresReconciliation ? { requiresReconciliation } : {}) };
        };
        const saved = (await tx.get(checkoutRef)).data();
        const paid = event === "CHECKOUT_PAID";
        const closed = event === "CHECKOUT_CANCELED" || event === "CHECKOUT_EXPIRED";
        if (!saved) {
          if ((event === "CHECKOUT_CREATED" || closed) &&
            await recoverAsaasCheckoutOpening(tx, checkoutId, checkout, closed ? "closed" : "active")) return finish(true);
          return finish(false, "unknown_checkout", paid);
        }
        if (saved.status === "paid" || saved.status === "closed") {
          return finish(false, "terminal_checkout", paid && saved.status === "closed");
        }
        const customerId = clean(checkout.customer, 180);
        if (paid) {
          const tenantId = clean(saved.tenantId, 180);
          const planId = clean(saved.planId, 80);
          if (!tenantId || !isPlatformPlanId(planId)) throw new Error("ASAAS_CHECKOUT_BINDING_MISSING");
          const tenantRef = adminDb.collection("tenants").doc(tenantId);
          const current = (await tx.get(tenantRef)).data();
          if (!current) throw new Error("ASAAS_CHECKOUT_TENANT_MISSING");
          if (current.asaasCheckoutId !== checkoutId) return finish(false, "previous_checkout", true);
          if (current.billingStatus !== "pending" || current.billingOperationPending) {
            return finish(false, "checkout_not_pending", true);
          }
          if (current.pendingPlan !== planId || (saved.checkoutId && saved.checkoutId !== checkoutId)
            || (customerId && [saved.asaasCustomerId, current.asaasCustomerId].some(id => id && id !== customerId))) {
            throw new Error("ASAAS_CHECKOUT_BINDING_CHANGED");
          }
          const contract = await readAsaasProjectionContract(tx, tenantId, current);
          const subscriptionFields = checkoutSubscriptionFields(checkout);
          if (customerId && contract.data()?.asaasCustomerId && contract.data()?.asaasCustomerId !== customerId) {
            throw new Error("ASAAS_CHECKOUT_CONTRACT_CUSTOMER_CHANGED");
          }
          const subscriptionId = subscriptionFields.asaasSubscriptionId;
          if (subscriptionId) {
            const owners = await tx.get(adminDb.collection("tenants").where("asaasSubscriptionId", "==", subscriptionId).limit(2));
            if (owners.docs.some(owner => owner.id !== tenantId)) throw new Error("ASAAS_CHECKOUT_SUBSCRIPTION_OUTSIDE_TENANT");
          } else if (current.asaasSubscriptionId || contract.data()?.asaasSubscriptionId) {
            return finish(false, "checkout_subscription_unproven", true);
          }
          const patch = {
            status: "active", billingStatus: "active", billingProvider: "asaas",
            cancelAtPeriodEnd: false, accessEndsAt: FieldValue.delete(),
            billingOperationPending: false, cancelProtocol: FieldValue.delete(),
            platformPlan: planId, blockedReason: null,
            ...subscriptionFields,
            ...(customerId ? { asaasCustomerId: customerId } : {}),
            billingActivatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          };
          await applyPlatformPlanEntitlements({ tenantId, planId, source: "asaas_webhook" }, tx);
          tx.set(tenantRef, patch, { merge: true });
          tx.set(contract.ref, {
            ...projectAsaasContractAccess(patch), tenantId, billingProvider: "asaas",
            platformAccessMode: "asaas_subscription", platformPlan: planId,
            ...subscriptionFields, ...(customerId ? { asaasCustomerId: customerId } : {}),
            monthlyValue: Number(saved.monthlyPrice || 0), updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
        tx.set(checkoutRef, {
          status: paid ? "paid" : closed ? "closed" : "active",
          lastEvent: event,
          ...(customerId ? { asaasCustomerId: customerId } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return finish(true);
      });
      return NextResponse.json({ received: true, event, checkoutId, ...result });
    }

    console.log(`[Webhook Asaas] Evento recebido: ${event} para pagamento ${chargeId}`);

    const mapped = mapWebhookStatus(event, payment);
    if (!mapped) {
      await eventLedgerRef.set({ status: "completed", ignored: true, completedAt: FieldValue.serverTimestamp() }, { merge: true });
      return NextResponse.json({ received: true, ignored: true }, { status: 200 });
    }

    const result = await commitAsaasPaymentEvent({ ledgerId: eventLedgerRef.id, event, chargeId, payment, mapped });
    if ("reconciliationError" in result && result.reconciliationError) throw new Error(result.reconciliationError);
    for (const source of result.commercialRoots) {
      try {
        if (source.stageId) await processFinanceStageTransition(source.stageId, source.tenantId);
        if (source.paidId) await processFinancePaidOccurrence(source.paidId, source.tenantId);
      } catch { console.warn("[Webhook Asaas] Ocorrencia comercial persistida; consumidor periodico retomara."); }
    }
    return NextResponse.json({ received: true, chargeId, event, mappedStatus: mapped.status,
      financeUpdated: result.financeUpdated, leadsUpdated: result.leadsUpdated,
      reactivationChecked: result.reactivationChecked, ...("ignored" in result && result.ignored ? { ignored: true } : {}),
      ...("requiresReconciliation" in result && result.requiresReconciliation ? { requiresReconciliation: true } : {}) });
  } catch (error) {
    console.error("[Webhook Asaas] Erro critico:", error);
    if (eventLedgerRef && ledgerClaimed) {
      const failedRef = eventLedgerRef;
      await adminDb.runTransaction(async transaction => {
        const current = await transaction.get(failedRef);
        // A lost commit acknowledgement is not a rejected payment. Financial
        // facts and completed ledger may already have committed atomically.
        if (current.data()?.status === "completed") return;
        transaction.set(failedRef, { status: "failed", error: error instanceof Error ? error.message.slice(0, 500) : "unknown", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }).catch(() => undefined);
    }
    return NextResponse.json({ error: "Erro no processamento do webhook" }, { status: 500 });
  }
}
