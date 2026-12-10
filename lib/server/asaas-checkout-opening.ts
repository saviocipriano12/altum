import "server-only";

import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { buildAsaasCheckoutUrl, buildAsaasRecurringCheckoutPayload } from "@/lib/asaas-checkout";
import { canReuseAsaasCheckout, hasManagedAsaasSubscription } from "@/lib/asaas-checkout-state";
import { hasManagedStripeSubscription } from "@/lib/client-subscription-provider";
import { PLATFORM_CATALOG_VERSION, type PlatformPlan } from "@/lib/platform-plans";
import { timestampToMillis } from "@/lib/server/self-service-auth";
import { BILLING_TERMS_VERSION } from "@/lib/subscription-lifecycle";
import { getTenantBillingAccessDenial } from "@/lib/tenant-billing-access";

const attempts = () => adminDb.collection("asaas_checkout_attempts");
const checkouts = () => adminDb.collection("asaas_checkouts");
const tenants = () => adminDb.collection("tenants");
const providerId = /^[a-zA-Z0-9_-]{1,180}$/;
const attemptIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

type CheckoutPayload = ReturnType<typeof buildAsaasRecurringCheckoutPayload>;
type CheckoutAttempt = {
  tenantId: string; userId: string; planId: string; monthlyPrice: number;
  setupFee: PlatformPlan["setupFee"]; setupMode: PlatformPlan["setupMode"];
  catalogVersion: string; termsVersion: string; createdAt: FirebaseFirestore.Timestamp;
  billingDocumentLast4?: string; providerApiUrl: string; externalReference: string;
  callback: CheckoutPayload["callback"]; billingState: string;
  status: "opening" | "review" | "ready" | "closed" | "rejected"; checkoutId?: string;
};

export class AsaasCheckoutOpeningError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

function managedSubscription(tenant: FirebaseFirestore.DocumentData) {
  const accessEndsAt = timestampToMillis(tenant.accessEndsAt);
  const ended = tenant.billingStatus === "cancel_scheduled" && accessEndsAt !== null && accessEndsAt <= Date.now();
  return hasManagedStripeSubscription(tenant) || hasManagedAsaasSubscription({
    subscriptionId: tenant.asaasSubscriptionId, billingProvider: tenant.billingProvider,
    billingStatus: ended ? "cancelled" : tenant.billingStatus,
  });
}

function billingState(tenant: FirebaseFirestore.DocumentData) {
  return JSON.stringify([tenant.status, tenant.billingStatus, tenant.billingProvider, tenant.asaasCheckoutId,
    tenant.asaasSubscriptionId, tenant.stripeSubscriptionId, tenant.blockedReason,
    tenant.platformPlan, tenant.pendingPlan, tenant.pendingMonthlyPrice, timestampToMillis(tenant.accessEndsAt)]);
}

export function availableAsaasCheckoutUrl(checkoutId: string, apiUrl: string, record?: FirebaseFirestore.DocumentData) {
  const url = buildAsaasCheckoutUrl(checkoutId, apiUrl);
  if (record?.providerApiUrl && buildAsaasCheckoutUrl(checkoutId, record.providerApiUrl) !== url) return "";
  return url;
}

export async function reserveAsaasCheckout(input: {
  tenantId: string; userId: string; plan: PlatformPlan & { monthlyPrice: number };
  apiUrl: string; siteUrl: string; configured: boolean; billingDocumentLast4?: string;
}) {
  const { tenantId, userId, plan, apiUrl } = input;
  const attemptId = randomUUID();
  const externalReference = `altum:${tenantId}:${plan.id}:${attemptId}`;
  const payload = buildAsaasRecurringCheckoutPayload({ plan, siteUrl: input.siteUrl, externalReference, tenantId, attemptId });
  const tenantRef = tenants().doc(tenantId);
  return adminDb.runTransaction(async tx => {
    const tenant = (await tx.get(tenantRef)).data();
    if (!tenant) throw new AsaasCheckoutOpeningError("Conta da empresa não encontrada.", 403, "tenant_unavailable");
    if (managedSubscription(tenant)) {
      throw new AsaasCheckoutOpeningError("Esta empresa já possui uma assinatura gerenciada. Use a central de faturamento.", 409, "subscription_already_exists");
    }
    const denial = getTenantBillingAccessDenial(tenant);
    if (denial?.code === "tenant_billing_blocked") {
      throw new AsaasCheckoutOpeningError(denial.message, denial.status, denial.code);
    }
    if (tenant.billingOperationPending) {
      throw new AsaasCheckoutOpeningError("Existe uma solicitação financeira em conferência. Fale com a Cyprian.", 409, "billing_operation_pending");
    }
    if (tenant.asaasCheckoutAttemptId) {
      throw new AsaasCheckoutOpeningError("Já há uma abertura de checkout em conferência. Atualize a assinatura para acompanhar.", 409, "checkout_opening");
    }
    const previousId = typeof tenant.asaasCheckoutId === "string" ? tenant.asaasCheckoutId : "";
    const previous = providerId.test(previousId) ? (await tx.get(checkouts().doc(previousId))).data() : undefined;
    const url = availableAsaasCheckoutUrl(previousId, apiUrl, previous);
    const previousOpen = previous?.tenantId === tenantId && ["pending", "active"].includes(previous.status);
    if (tenant.billingStatus === "pending" && previousOpen
      && canReuseAsaasCheckout({
        checkoutUrl: url, checkoutCreatedAt: timestampToMillis(previous.createdAt || tenant.asaasCheckoutCreatedAt) || 0,
        pendingPlan: tenant.pendingPlan, pendingMonthlyPrice: tenant.pendingMonthlyPrice, catalogVersion: tenant.platformCatalogVersion,
        planId: plan.id, monthlyPrice: plan.monthlyPrice, expectedCatalogVersion: PLATFORM_CATALOG_VERSION,
      })) return { reused: true as const, checkoutUrl: url };
    if (previousOpen || (tenant.billingStatus === "pending" && !(previous?.tenantId === tenantId && previous.status === "closed"))) {
      throw new AsaasCheckoutOpeningError("Há um checkout em conferência. Consulte o pagamento antes de iniciar outro.", 409, "checkout_pending");
    }
    if (!input.configured || !/^https:\/\/(?:api\.asaas\.com|api-sandbox\.asaas\.com|sandbox\.asaas\.com)\/v3$/.test(apiUrl) || externalReference.length > 200) {
      throw new AsaasCheckoutOpeningError("Checkout temporariamente indisponível.", 503, "checkout_unavailable");
    }
    tx.create(attempts().doc(attemptId), {
      tenantId, userId, planId: plan.id, monthlyPrice: plan.monthlyPrice, setupFee: plan.setupFee, setupMode: plan.setupMode,
      ...(input.billingDocumentLast4 ? { billingDocumentLast4: input.billingDocumentLast4 } : {}),
      termsVersion: BILLING_TERMS_VERSION, catalogVersion: PLATFORM_CATALOG_VERSION,
      providerApiUrl: apiUrl, externalReference, callback: payload.callback, billingState: billingState(tenant),
      status: "opening", createdAt: FieldValue.serverTimestamp(),
    });
    tx.update(tenantRef, { asaasCheckoutAttemptId: attemptId });
    return { reused: false as const, attemptId, payload };
  });
}

export async function markAsaasCheckoutOpening(attemptId: string, rejected: boolean) {
  await adminDb.runTransaction(async tx => {
    const attemptRef = attempts().doc(attemptId);
    const attempt = (await tx.get(attemptRef)).data() as CheckoutAttempt | undefined;
    if (attempt?.status !== "opening") return;
    const tenantRef = tenants().doc(attempt.tenantId);
    const tenant = (await tx.get(tenantRef)).data();
    tx.update(attemptRef, { status: rejected ? "rejected" : "review", updatedAt: FieldValue.serverTimestamp() });
    if (rejected && tenant?.asaasCheckoutAttemptId === attemptId) tx.update(tenantRef, { asaasCheckoutAttemptId: FieldValue.delete() });
  });
}

async function bindAsaasCheckout(tx: FirebaseFirestore.Transaction, attemptId: string, checkoutId: string,
  attempt: CheckoutAttempt, status: "pending" | "active" | "closed") {
  if (!providerId.test(checkoutId)) return null;
  const tenantRef = tenants().doc(attempt.tenantId), checkoutRef = checkouts().doc(checkoutId);
  const [tenantDoc, checkoutDoc] = await tx.getAll(tenantRef, checkoutRef);
  const tenant = tenantDoc.data();
  const checkoutUrl = buildAsaasCheckoutUrl(checkoutId, attempt.providerApiUrl);
  if (!tenant || !checkoutUrl) return null;
  if (attempt.status === "ready" && attempt.checkoutId === checkoutId && checkoutDoc.exists && tenant.asaasCheckoutId === checkoutId) {
    const existing = checkoutDoc.data();
    return tenant.billingStatus === "pending" && existing?.tenantId === attempt.tenantId &&
      ["pending", "active"].includes(existing.status) ? checkoutUrl : null;
  }
  if (!["opening", "review"].includes(attempt.status) || tenant.asaasCheckoutAttemptId !== attemptId ||
      tenant.billingOperationPending || managedSubscription(tenant) || billingState(tenant) !== attempt.billingState || checkoutDoc.exists) return null;

  const { tenantId, userId, externalReference, planId, monthlyPrice, setupFee, setupMode, catalogVersion, termsVersion, createdAt,
    billingDocumentLast4, providerApiUrl } = attempt;
  const billingDocument = billingDocumentLast4 ? { billingDocumentLast4 } : {};
  tx.create(checkoutRef, { tenantId, userId, checkoutId, checkoutUrl, externalReference, planId, monthlyPrice, setupFee, setupMode,
    catalogVersion, ...billingDocument, termsVersion, termsAcceptedBy: userId, termsAcceptedAt: createdAt, providerApiUrl,
    status, createdAt, updatedAt: FieldValue.serverTimestamp() });
  tx.update(tenantRef, {
    billingProvider: "asaas", billingStatus: "pending", pendingPlan: planId, pendingMonthlyPrice: monthlyPrice,
    pendingSetupFee: setupFee, platformCatalogVersion: catalogVersion, asaasCheckoutId: checkoutId, asaasCheckoutUrl: checkoutUrl,
    asaasCheckoutCreatedAt: createdAt, asaasCheckoutAttemptId: FieldValue.delete(), ...billingDocument, updatedAt: FieldValue.serverTimestamp(),
  });
  tx.update(attempts().doc(attemptId), { status: status === "closed" ? "closed" : "ready", checkoutId, updatedAt: FieldValue.serverTimestamp() });
  return checkoutUrl;
}

export async function finishAsaasCheckoutOpening(attemptId: string, checkoutId: string) {
  return adminDb.runTransaction(async tx => {
    const attempt = (await tx.get(attempts().doc(attemptId))).data() as CheckoutAttempt | undefined;
    return attempt ? bindAsaasCheckout(tx, attemptId, checkoutId, attempt, "pending") : null;
  });
}

/** Recovery authenticates the provider event and matches the server's saved callbacks.
 * The browser's return URL is only navigation and never passes through this step. */
export async function recoverAsaasCheckoutOpening(tx: FirebaseFirestore.Transaction, checkoutId: string,
  checkout: Record<string, unknown>, status: "active" | "closed") {
  if (status === "active" ? checkout.status !== "ACTIVE" : !["CANCELED", "EXPIRED"].includes(String(checkout.status))) return false;
  const callback = checkout.callback as Partial<CheckoutPayload["callback"]> | undefined;
  if (typeof callback?.successUrl !== "string") return false;
  let attemptId = "";
  try { attemptId = new URL(callback.successUrl).searchParams.get("attempt") || ""; } catch { return false; }
  if (!attemptIdPattern.test(attemptId)) return false;
  const attempt = (await tx.get(attempts().doc(attemptId))).data() as CheckoutAttempt | undefined;
  if (!attempt || !["successUrl", "cancelUrl", "expiredUrl"].every(key => {
    const field = key as keyof CheckoutPayload["callback"];
    return callback[field] === attempt.callback[field];
  }) || checkout.externalReference !== undefined && checkout.externalReference !== null && checkout.externalReference !== attempt.externalReference) return false;
  const items = Array.isArray(checkout.items) ? checkout.items : [];
  if (!Array.isArray(checkout.chargeTypes) || !checkout.chargeTypes.includes("RECURRENT") || items.length !== 1 ||
    items[0]?.quantity !== 1 || items[0]?.value !== attempt.monthlyPrice) return false;
  return Boolean(await bindAsaasCheckout(tx, attemptId, checkoutId, attempt, status));
}
