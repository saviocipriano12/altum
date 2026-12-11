import { after, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getDefaultTenantMembershipForUser, getTenantMembershipForUser } from "@/lib/server/tenant";
import { getPlatformPlan } from "@/lib/server/platform-plans";
import { applyPlatformPlanEntitlements } from "@/lib/server/platform-plan-entitlements";
import { asaasRequest, AsaasApiError } from "@/lib/server/asaas-api";
import {
  isPlanUpgrade,
  isWithinRefundWindow,
  REFUND_WINDOW_DAYS,
} from "@/lib/platform-subscription-policy";
import {
  requireFirebaseUser,
  SelfServiceAuthError,
  timestampToMillis,
} from "@/lib/server/self-service-auth";
import { getTenantCommercialUsage } from "@/lib/server/tenant-usage";
import { cancelPlatformSubscription } from "@/lib/server/subscription-cancellation";
import { deliverSubscriptionReceipts, hasSubscriptionReceiptEmailConfiguration } from "@/lib/server/subscription-notifications";
import { billingLink, canPaySubscriptionCharge, paidAccessEnd, subscriptionCardLastFour } from "@/lib/subscription-lifecycle";
import { canManageClientBilling, getTenantBillingAccessDenial, type RestrictedBillingAccess } from "@/lib/tenant-billing-access";
import { ASAAS_CHECKOUT_TTL_MINUTES } from "@/lib/asaas-checkout";
import { availableAsaasCheckoutUrl } from "@/lib/server/asaas-checkout-opening";
import type { AsaasInvoice } from "@/lib/vendor/asaas/invoice";
import { getTenantEntitlements } from "@/lib/server/tenant-entitlements";
import { readStripeSubscriptionBilling } from "@/lib/server/stripe-card-update";
import { subscriptionProvider } from "@/lib/client-subscription-provider";

function clean(value: unknown, max = 240) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function toIso(value: unknown) {
  const millis = timestampToMillis(value);
  return millis ? new Date(millis).toISOString() : null;
}

async function billingContext(uid: string, tenantIdHint?: unknown) {
  const requestedTenantId = clean(tenantIdHint, 180);
  const membership = requestedTenantId
    ? await getTenantMembershipForUser(uid, requestedTenantId)
    : await getDefaultTenantMembershipForUser(uid);
  if (!membership || membership.status !== "active") {
    throw new SelfServiceAuthError(403, "tenant_not_found", "Conta da empresa nao encontrada.");
  }
  const tenantRef = adminDb.collection("tenants").doc(membership.tenantId);
  const tenantSnap = await tenantRef.get();
  return {
    membership,
    tenantRef,
    tenant: (tenantSnap.data() || {}) as Record<string, unknown>,
  };
}

const billingOwnerRequired = "O faturamento está disponível para quem administra a assinatura.";

type PaymentPage = { data?: Array<Record<string, unknown>>; hasMore?: boolean };

function paymentResponse(payment: Record<string, unknown>, pixCode?: Record<string, unknown> | null) {
  return {
    id: clean(payment.id, 180),
    status: clean(payment.status, 40),
    value: typeof payment.value === "number" ? payment.value : null,
    dueDate: clean(payment.dueDate, 40) || null,
    paidAt: clean(payment.confirmedDate, 40) || clean(payment.paymentDate, 40) || null,
    billingType: clean(payment.billingType, 40) || null,
    invoiceUrl: billingLink(payment.invoiceUrl),
    bankSlipUrl: billingLink(payment.bankSlipUrl),
    receiptUrl: billingLink(payment.transactionReceiptUrl),
    pixPayload: clean(pixCode?.payload, 2_000) || null,
    pixQrCode: clean(pixCode?.encodedImage, 500_000) || null,
  };
}

export async function GET(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    const { searchParams } = new URL(req.url);
    const { membership, tenant } = await billingContext(actor.uid, searchParams.get("tenantId"));
    if (!canManageClientBilling(membership.role)) {
      const billingAccess: RestrictedBillingAccess = {
        tenantId: membership.tenantId,
        tenantName: clean(tenant.name, 180),
        paused: Boolean(getTenantBillingAccessDenial(tenant)),
      };
      const context = searchParams.has("paymentOffset") || searchParams.has("download") ? {} : { billingAccess };
      return NextResponse.json({ error: billingOwnerRequired, code: "billing_owner_required", ...context }, {
        status: 403, headers: { "Cache-Control": "private, no-store" },
      });
    }
    const provider = subscriptionProvider(tenant);
    const stripe = provider === "stripe";
    const subscriptionId = stripe ? "" : clean(tenant.asaasSubscriptionId, 180);
    const paymentPath = `/subscriptions/${encodeURIComponent(subscriptionId)}/payments?limit=24`;
    if (searchParams.has("paymentOffset")) {
      const offset = Number(searchParams.get("paymentOffset"));
      if (!Number.isSafeInteger(offset) || offset <= 0 || !subscriptionId) {
        return NextResponse.json({ error: "A página de cobranças é inválida." }, { status: 400 });
      }
      const page = await asaasRequest<PaymentPage>(`${paymentPath}&offset=${offset}`);
      if (!Array.isArray(page.data)) return NextResponse.json({ error: "O Asaas não retornou esta página." }, { status: 502 });
      return NextResponse.json({ payments: page.data.map(payment => paymentResponse(payment)),
        nextPaymentOffset: page.hasMore && page.data.length ? offset + page.data.length : null },
      { headers: { "Cache-Control": "no-store" } });
    }
    const providerReads = subscriptionId ? Promise.allSettled([
      asaasRequest<Record<string, unknown>>(`/subscriptions/${encodeURIComponent(subscriptionId)}`),
      asaasRequest<PaymentPage>(paymentPath),
      asaasRequest<{ data?: AsaasInvoice[] }>(`/subscriptions/${encodeURIComponent(subscriptionId)}/invoices?limit=24`),
    ]) : Promise.resolve([]);
    const checkoutId = clean(tenant.asaasCheckoutId, 180);
    const checkoutRead = tenant.billingStatus === "pending" && /^[A-Za-z0-9_-]+$/.test(checkoutId)
      ? adminDb.collection("asaas_checkouts").doc(checkoutId).get() : Promise.resolve(null);
    const [usage, entitlements, providerResults, operations, checkout, stripeBilling] = await Promise.all([
      getTenantCommercialUsage(membership.tenantId).catch(() => null),
      getTenantEntitlements(membership.tenantId), providerReads,
      adminDb.collection("billing_operations").where("tenantId", "==", membership.tenantId).limit(30).get(),
      checkoutRead,
      stripe ? readStripeSubscriptionBilling(membership.tenantId).catch(() => null) : Promise.resolve(null),
    ]);
    const subscriptionResult = providerResults[0];
    const paymentsResult = providerResults[1];
    const invoicesResult = providerResults[2];
    const subscription: Record<string, unknown> = subscriptionResult?.status === "fulfilled" ? subscriptionResult.value : {};
    const paymentsPayload = paymentsResult?.status === "fulfilled" && Array.isArray(paymentsResult.value.data)
      ? paymentsResult.value : null;
    const payments = paymentsPayload?.data || (Array.isArray(tenant.billingPaymentsSnapshot) ? tenant.billingPaymentsSnapshot as Array<Record<string, unknown>> : []);
    const pixPayment = paymentsPayload?.data?.find((payment) => clean(payment.billingType, 40).toUpperCase() === "PIX"
      && canPaySubscriptionCharge(clean(payment.status, 40).toUpperCase()) && clean(payment.id, 180));
    const pixCode = pixPayment ? await asaasRequest<Record<string, unknown>>(`/payments/${encodeURIComponent(clean(pixPayment.id, 180))}/pixQrCode`).catch(() => null) : null;
    const invoicesPayload = invoicesResult?.status === "fulfilled" && Array.isArray(invoicesResult.value.data)
      ? invoicesResult.value : null;
    const invoices = invoicesPayload?.data || [];
    const invoicesAvailable = Boolean(invoicesPayload);
    const providerAvailable = subscriptionResult?.status === "fulfilled" || paymentsResult?.status === "fulfilled" || tenant.asaasSubscriptionStatus === "DELETED";
    const receiptEmailConfigured = hasSubscriptionReceiptEmailConfiguration();
    const waitingEmail = receiptEmailConfigured ? "pending" : "unavailable";
    const emailStates = { sent: "sent", pending: waitingEmail, retrying: waitingEmail,
      needs_review: "review", no_email: "unavailable" } as const;
    const activity = operations.docs.map((doc) => {
      const operation = doc.data();
      const emailStatus = operation.emailStatus;
      const receiptEmail = Object.hasOwn(emailStates, emailStatus) ? emailStates[emailStatus as keyof typeof emailStates] : null;
      return { id: doc.id, action: "cancel", createdAt: toIso(operation.createdAt),
        protocol: clean(operation.result?.protocol, 80) || null, pending: operation.status !== "completed", receiptEmail };
    }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const paidEnd = paidAccessEnd(payments);
    const checkoutRecord = checkout?.data();
    const checkoutStatus = !stripe && checkoutRecord?.tenantId === membership.tenantId ? clean(checkoutRecord.status, 40) : null;
    const checkoutCreatedAt = timestampToMillis(checkoutRecord?.createdAt) ?? 0;
    const checkoutAge = Date.now() - checkoutCreatedAt;
    const checkoutOpening = !stripe && Boolean(tenant.asaasCheckoutAttemptId);
    const checkoutUrl = !tenant.billingOperationPending && !checkoutOpening && (checkoutStatus === "pending" || checkoutStatus === "active") && checkoutCreatedAt
      && checkoutAge >= 0 && checkoutAge < ASAAS_CHECKOUT_TTL_MINUTES * 60_000
      ? availableAsaasCheckoutUrl(checkoutId, process.env.ASAAS_API_URL || "https://api.asaas.com/v3", checkoutRecord) || null : null;
    const responseData = {
      ok: true,
      paymentsAvailable: stripe ? Boolean(stripeBilling?.payments) : Boolean(paymentsPayload),
      nextPaymentOffset: paymentsPayload?.hasMore && payments.length ? payments.length : null,
      invoicesAvailable,
      activity,
      invoices: invoices.map((invoice) => ({ id: invoice.id, status: invoice.status, number: invoice.number || null,
        value: invoice.value, effectiveDate: invoice.effectiveDate, pdfUrl: billingLink(invoice.pdfUrl), xmlUrl: billingLink(invoice.xmlUrl) })),
      billing: {
        tenantId: membership.tenantId,
        tenantName: clean(tenant.name, 180) || null,
        accessDenial: getTenantBillingAccessDenial(tenant),
        status: clean(tenant.billingStatus, 40) || "trial",
        planId: clean(tenant.platformPlan, 80) || "essencial",
        pendingPlanId: clean(tenant.pendingPlan, 80) || null,
        checkoutStatus,
        checkoutOpening,
        checkoutUrl,
        trialEndsAt: toIso(tenant.trialEndsAt),
        blockAt: toIso(tenant.billingBlockAt),
        accessEndsAt: toIso(tenant.accessEndsAt),
        provider,
        cancelAtPeriodEnd: stripe ? stripeBilling?.cancelAtPeriodEnd === true : Boolean(tenant.cancelAtPeriodEnd),
        subscriptionId: (stripe ? clean(tenant.stripeSubscriptionId, 180) : subscriptionId) || null,
        nextDueDate: stripe ? stripeBilling?.nextDueDate || clean(tenant.stripeCurrentPeriodEnd, 40) || null
          : clean(subscription.nextDueDate, 40) || clean(tenant.asaasNextDueDate, 40) || null,
        billingType: stripe ? stripeBilling?.billingType ?? null : clean(subscription.billingType, 40) || clean(tenant.asaasBillingType, 40) || null,
        cardLastFour: stripe ? stripeBilling?.cardLastFour ?? null : subscriptionCardLastFour(subscription.creditCard),
        value: stripe ? stripeBilling?.value ?? null : typeof subscription.value === "number" ? subscription.value : null,
        providerAvailable: stripe ? Boolean(stripeBilling) : providerAvailable,
        canUpdateStripeCard: stripeBilling?.canUpdateCard === true,
        cardUpdatePending: stripeBilling?.cardUpdatePending === true,
        fiscalStatus: clean(tenant.billingFiscalStatus, 80) || "not_configured",
        operationPending: Boolean(tenant.billingOperationPending),
        cancelProtocol: clean(tenant.cancelProtocol, 80) || null,
        paidAccessEndsAt: paidEnd?.toISOString() || toIso(tenant.accessEndsAt),
        refundEligible: isWithinRefundWindow(toIso(tenant.subscriptionStartedAt) || toIso(tenant.firstPaymentAt)),
        canManage: membership.role === "client_owner" || membership.role === "client_admin",
      },
      payments: stripe ? stripeBilling?.payments || [] : payments.map(payment => paymentResponse(payment, payment === pixPayment ? pixCode : null)),
      usage,
      limits: entitlements.limits,
      policy: { refundWindowDays: REFUND_WINDOW_DAYS, graceDays: 3 },
    };
    if (searchParams.get("download") === "1") {
      return new NextResponse(JSON.stringify(responseData, null, 2), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": "attachment; filename=cyprian-assinatura.json", "Cache-Control": "no-store" },
      });
    }
    return NextResponse.json(responseData, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("Falha ao consultar assinatura:", error);
    return NextResponse.json({ error: "Nao foi possivel consultar a assinatura." }, { status: 500 });
  }
}

type ActionBody = {
  action?: unknown;
  planId?: unknown;
  confirmation?: unknown;
  reason?: unknown;
};

export async function PATCH(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    const body = (await req.json()) as ActionBody & { tenantId?: unknown };
    const { membership, tenantRef, tenant } = await billingContext(actor.uid, body.tenantId);
    if (!canManageClientBilling(membership.role)) {
      throw new SelfServiceAuthError(403, "billing_owner_required", billingOwnerRequired);
    }
    if (subscriptionProvider(tenant) === "stripe") {
      return NextResponse.json({ error: "Fale com a Cyprian para mudar ou cancelar o plano Stripe." }, { status: 409 });
    }
    const action = clean(body.action, 40);
    const subscriptionId = clean(tenant.asaasSubscriptionId, 180);
    if (!subscriptionId) {
      return NextResponse.json({ error: "A assinatura do Asaas ainda nao foi sincronizada." }, { status: 409 });
    }

    if (action === "upgrade" && tenant.billingOperationPending) {
      return NextResponse.json({ error: "Existe uma solicitacao de cancelamento em conciliacao." }, { status: 409 });
    }
    if (action === "upgrade") {
      const currentBillingStatus = clean(tenant.billingStatus, 40).toLowerCase();
      if (currentBillingStatus !== "active" && currentBillingStatus !== "paid") {
        return NextResponse.json({ error: "Regularize ou reative sua assinatura antes de fazer upgrade." }, { status: 409 });
      }
      const plan = await getPlatformPlan(body.planId);
      if (!plan || !plan.active || !plan.monthlyPrice || !plan.checkoutEnabled) {
        return NextResponse.json({ error: "Plano indisponivel para upgrade." }, { status: 400 });
      }
      if (!isPlanUpgrade(tenant.platformPlan, plan.id)) {
        return NextResponse.json({ error: "Escolha um plano superior ao plano atual." }, { status: 400 });
      }

      await asaasRequest(`/subscriptions/${encodeURIComponent(subscriptionId)}`, {
        method: "PUT",
        body: {
          value: plan.monthlyPrice,
          description: `ALTUM ${plan.name}`,
          externalReference: `altum:${membership.tenantId}:${plan.id}`,
          updatePendingPayments: false,
        },
      });
      await Promise.all([
        tenantRef.set({
          platformPlan: plan.id,
          pendingPlan: FieldValue.delete(),
          planChangedAt: FieldValue.serverTimestamp(),
          planChangedBy: actor.uid,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true }),
        adminDb.collection("client_contracts").doc(membership.tenantId).set({
          platformPlan: plan.id,
          monthlyValue: plan.monthlyPrice,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true }),
        applyPlatformPlanEntitlements({
          tenantId: membership.tenantId,
          planId: plan.id,
          source: "asaas_subscription_upgrade",
          actorId: actor.uid,
          actorName: actor.name || actor.email || "Cliente",
        }),
        adminDb.collection("audit_logs").add({
          type: "asaas_subscription_upgraded",
          actorId: actor.uid,
          tenantId: membership.tenantId,
          previousPlan: clean(tenant.platformPlan, 80) || null,
          nextPlan: plan.id,
          subscriptionId,
          createdAt: FieldValue.serverTimestamp(),
        }),
      ]);
      return NextResponse.json({ ok: true, action: "upgrade", planId: plan.id });
    }

    if (action === "cancel") {
      if (clean(body.confirmation, 40).toUpperCase() !== "CANCELAR") {
        return NextResponse.json({ error: "Confirme o cancelamento para continuar." }, { status: 400 });
      }
      const result = await cancelPlatformSubscription({
        tenantId: membership.tenantId, subscriptionId, actorId: actor.uid,
        reason: clean(body.reason, 300) || "Cancelamento solicitado pelo cliente",
      });
      after(() => deliverSubscriptionReceipts(membership.tenantId).then(() => undefined));
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Acao de assinatura invalida." }, { status: 400 });
  } catch (error) {
    if (error instanceof SelfServiceAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof AsaasApiError) {
      console.error("Operacao recusada pelo Asaas:", { status: error.status, details: error.details });
      return NextResponse.json({ error: "O Asaas nao conseguiu concluir a operacao. Tente novamente ou fale com o suporte." }, { status: 502 });
    }
    console.error("Falha ao gerenciar assinatura Asaas:", error);
    return NextResponse.json({ error: "Nao foi possivel alterar a assinatura." }, { status: 500 });
  }
}
