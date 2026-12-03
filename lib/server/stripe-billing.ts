import Stripe from "stripe";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getPlatformBillingPlan } from "@/lib/platform-billing";

import { resolveStripeBinding, mergeStripeRefs, stripeSubscriptionRefs, stripeObjectId, assertStripeFinanceIdentity, type StripeBindingRefs } from "@/lib/server/stripe-payment-binding";

import { refreshStripeInvoice, refreshStripeSubscription, assertStripeResourceClaims, completeStripeResourceClaims } from "@/lib/server/stripe-resource-refresh";

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function toNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function unixToYmd(value: unknown) {
  const seconds = Number(value || 0);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function normalizeAccessForSubscriptionStatus(status: string) {
  const normalized = clean(status, 80).toLowerCase();
  if (normalized === "active") {
    return { contractAccessStatus: "active", tenantStatus: "active", billingStatus: "active", blockedReason: null };
  }
  if (normalized === "trialing") {
    return { contractAccessStatus: "trial", tenantStatus: "active", billingStatus: "active", blockedReason: null };
  }
  if (normalized === "incomplete" || normalized === "past_due") {
    return { contractAccessStatus: "pending", tenantStatus: "blocked", billingStatus: "blocked", blockedReason: "stripe_payment_pending" };
  }
  return { contractAccessStatus: "blocked", tenantStatus: "blocked", billingStatus: "blocked", blockedReason: "stripe_subscription_inactive" };
}

function resolveSiteUrl(req?: Request | null) {
  const envUrl = clean(process.env.NEXT_PUBLIC_SITE_URL, 500).replace(/\/+$/, "");
  if (envUrl) return envUrl;
  if (!req) return "http://localhost:3000";
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}`;
}

export function getStripeServer() {
  const secretKey = clean(process.env.STRIPE_SECRET_KEY, 400);
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY nao configurada.");
  }
  return new Stripe(secretKey);
}

export function resolveStripePriceId(input: {
  platformPlan?: string | null;
  stripePriceId?: string | null;
}) {
  const explicit = clean(input.stripePriceId, 180);
  if (explicit) return explicit;

  const plan = getPlatformBillingPlan(input.platformPlan);
  if (!plan.stripeEnvKey) return "";
  return clean(process.env[plan.stripeEnvKey], 200);
}

export async function ensureStripeCustomerForContract(input: {
  clientId: string;
  tenantId?: string | null;
  clientName: string;
  email?: string | null;
  phone?: string | null;
  existingCustomerId?: string | null;
}) {
  const stripe = getStripeServer();
  const existingCustomerId = clean(input.existingCustomerId, 180);
  if (existingCustomerId) {
    try {
      const current = await stripe.customers.retrieve(existingCustomerId);
      if (!("deleted" in current && current.deleted)) {
        return current;
      }
    } catch (error) {
      console.warn("Falha ao reutilizar customer Stripe existente:", existingCustomerId, error);
    }
  }

  const customer = await stripe.customers.create({
    name: clean(input.clientName, 180) || "Cliente Altum",
    email: clean(input.email, 180) || undefined,
    phone: clean(input.phone, 40) || undefined,
    metadata: {
      clientId: clean(input.clientId, 140),
      tenantId: clean(input.tenantId, 140) || "",
      source: "altum_admin_contract",
    },
  });

  return customer;
}

export async function createStripeSubscriptionCheckout(input: {
  req: Request;
  clientId: string;
  tenantId?: string | null;
  clientName: string;
  email?: string | null;
  phone?: string | null;
  platformPlan?: string | null;
  stripePriceId?: string | null;
  stripeCustomerId?: string | null;
  monthlyValue?: number | null;
  actorId?: string | null;
  actorName?: string | null;
}) {
  const stripe = getStripeServer();
  const priceId = resolveStripePriceId({
    platformPlan: input.platformPlan,
    stripePriceId: input.stripePriceId,
  });

  if (!priceId) {
    throw new Error("Nenhum price ID Stripe encontrado para este plano.");
  }

  const siteUrl = resolveSiteUrl(input.req);
  const customer = await ensureStripeCustomerForContract({
    clientId: input.clientId,
    tenantId: input.tenantId,
    clientName: input.clientName,
    email: input.email,
    phone: input.phone,
    existingCustomerId: input.stripeCustomerId,
  });

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customer.id,
    client_reference_id: clean(input.clientId, 140),
    success_url: `${siteUrl}/admin/clientes/${encodeURIComponent(input.clientId)}/portal?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/admin/clientes/${encodeURIComponent(input.clientId)}/portal?stripe=cancel`,
    allow_promotion_codes: true,
    locale: "pt-BR",
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: {
      clientId: clean(input.clientId, 140),
      tenantId: clean(input.tenantId, 140) || "",
      platformPlan: clean(input.platformPlan, 120) || "",
      monthlyValue: String(Number(toNumber(input.monthlyValue).toFixed(2))),
      source: "altum_admin_contract",
    },
    subscription_data: {
      metadata: {
        clientId: clean(input.clientId, 140),
        tenantId: clean(input.tenantId, 140) || "",
        platformPlan: clean(input.platformPlan, 120) || "",
        source: "altum_admin_contract",
      },
    },
  });

  await Promise.all([
    adminDb.collection("client_contracts").doc(input.clientId).set(
      {
        billingProvider: "stripe",
        platformAccessMode: "stripe_subscription",
        platformAccessStatus: "pending",
        stripeCustomerId: customer.id,
        stripePriceId: priceId,
        stripeCheckoutUrl: clean(session.url, 800) || null,
        stripeCheckoutSessionId: session.id,
        stripeCheckoutCreatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    ),
    adminDb.collection("audit_logs").add({
      type: "stripe_checkout_created",
      clientId: clean(input.clientId, 140),
      tenantId: clean(input.tenantId, 140) || null,
      stripeCustomerId: customer.id,
      stripePriceId: priceId,
      stripeCheckoutSessionId: session.id,
      actorId: clean(input.actorId, 140) || "stripe_admin",
      actorName: clean(input.actorName, 180) || "Admin Altum",
      createdAt: FieldValue.serverTimestamp(),
    }),
  ]);

  return {
    checkoutUrl: clean(session.url, 800) || "",
    checkoutSessionId: session.id,
    customerId: customer.id,
    priceId,
  };
}

export async function createStripeCustomerPortalSession(input: {
  req: Request;
  clientId: string;
  tenantId?: string | null;
  stripeCustomerId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
}) {
  const stripe = getStripeServer();
  const customerId = clean(input.stripeCustomerId, 180);
  if (!customerId) {
    throw new Error("Cliente ainda sem Stripe customer ID.");
  }

  const siteUrl = resolveSiteUrl(input.req);
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${siteUrl}/admin/clientes/${encodeURIComponent(input.clientId)}/portal`,
  });

  await Promise.all([
    adminDb.collection("client_contracts").doc(input.clientId).set(
      {
        stripeCustomerPortalUrl: clean(session.url, 800) || null,
        stripeCustomerPortalOpenedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    ),
    adminDb.collection("audit_logs").add({
      type: "stripe_customer_portal_created",
      clientId: clean(input.clientId, 140),
      tenantId: clean(input.tenantId, 140) || null,
      stripeCustomerId: customerId,
      actorId: clean(input.actorId, 140) || "stripe_admin",
      actorName: clean(input.actorName, 180) || "Admin Altum",
      createdAt: FieldValue.serverTimestamp(),
    }),
  ]);

  return {
    portalUrl: clean(session.url, 800) || "",
    customerId,
  };
}

export async function syncContractFromStripeSubscription(input: Parameters<typeof prepareStripeSubscriptionSync>[1]) {
  const refreshed = await refreshStripeSubscription(getStripeServer(), stripeObjectId(input.subscription.id));
  const originRefs = mergeStripeRefs(stripeSubscriptionRefs(input.subscription, input.customerId), input.originRefs || {});
  return adminDb.runTransaction(async tx => {
    await assertStripeResourceClaims(tx, [refreshed.claim]);
    const plan = await prepareStripeSubscriptionSync(tx, { ...input, subscription: refreshed.subscription, originRefs });
    plan.apply(); completeStripeResourceClaims(tx, [refreshed.claim]); return plan.result;
  });
}

export async function prepareStripeSubscriptionSync(tx: Transaction, input: {
  subscription: Stripe.Subscription;
  customerId?: string | null;
  eventType: string;
  checkoutSessionId?: string | null;
  originRefs?: StripeBindingRefs;
}) {
  const refs = mergeStripeRefs(stripeSubscriptionRefs(input.subscription, input.customerId), input.originRefs || {}, { checkoutSessionId: input.checkoutSessionId });
  const binding = await resolveStripeBinding(tx, refs);
  if (!binding) return { result: { found: false as const, reason: "contract_not_found" }, apply: () => undefined };
  const { contract, clientId, tenantId, customerId, subscriptionId } = binding;
  const firstItem = input.subscription.items.data[0];
  const priceId = clean(firstItem?.price?.id, 180) || clean(contract.stripePriceId, 180) || resolveStripePriceId({ platformPlan: clean(contract.platformPlan, 120), stripePriceId: clean(contract.stripePriceId, 180) });
  const currentPeriodEnd = unixToYmd(firstItem?.current_period_end);
  const access = normalizeAccessForSubscriptionStatus(clean(input.subscription.status, 80));
  const stripeFields = { stripeCustomerId: customerId || null, stripeSubscriptionId: subscriptionId || null, stripeSubscriptionStatus: clean(input.subscription.status, 80) || null, stripeCurrentPeriodEnd: currentPeriodEnd };
  return {
    result: { found: true as const, clientId, tenantId: tenantId || null, contractAccessStatus: access.contractAccessStatus, subscriptionStatus: clean(input.subscription.status, 80) },
    apply: () => {
      tx.set(adminDb.collection("client_contracts").doc(clientId), {
        billingProvider: "stripe", platformAccessMode: "stripe_subscription", platformAccessStatus: access.contractAccessStatus,
        ...stripeFields, stripePriceId: priceId || null, ...(input.checkoutSessionId ? { stripeCheckoutSessionId: input.checkoutSessionId } : {}),
        stripeLastWebhookEventType: clean(input.eventType, 120), stripeLastWebhookAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      tx.create(adminDb.collection("audit_logs").doc(), { type: "stripe_subscription_synced", clientId, tenantId: tenantId || null, stripeCustomerId: customerId || null, stripeSubscriptionId: subscriptionId || null, stripeStatus: clean(input.subscription.status, 80) || null, eventType: clean(input.eventType, 120), createdAt: FieldValue.serverTimestamp() });
      if (tenantId) {
        tx.set(adminDb.collection("tenants").doc(tenantId), { status: access.tenantStatus, billingStatus: access.billingStatus, blockedReason: access.blockedReason, ...stripeFields, billingUpdatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.set(adminDb.collection("tenant_settings").doc(tenantId), { billing: { provider: "stripe", status: access.billingStatus, reason: access.blockedReason, ...stripeFields, updatedAt: FieldValue.serverTimestamp() }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    },
  };
}

function resolveInvoiceDueDate(invoice: Stripe.Invoice) {
  const dueDate = unixToYmd((invoice as Stripe.Invoice & { due_date?: number | null }).due_date);
  if (dueDate) return dueDate;

  const line = invoice.lines.data[0];
  const periodEnd = unixToYmd(line?.period?.end);
  if (periodEnd) return periodEnd;

  const nextAttempt = unixToYmd((invoice as Stripe.Invoice & { next_payment_attempt?: number | null }).next_payment_attempt);
  if (nextAttempt) return nextAttempt;

  return unixToYmd((invoice as Stripe.Invoice & { period_end?: number | null }).period_end);
}

function resolveInvoiceSubscriptionId(invoice: Stripe.Invoice) {
  const subscriptionFromParent =
    invoice.parent?.type === "subscription_details"
      ? invoice.parent.subscription_details?.subscription
      : null;

  if (typeof subscriptionFromParent === "string") return subscriptionFromParent;
  if (
    subscriptionFromParent &&
    typeof subscriptionFromParent === "object" &&
    "id" in subscriptionFromParent &&
    typeof subscriptionFromParent.id === "string"
  ) {
    return subscriptionFromParent.id;
  }

  return "";
}

function mapInvoiceStatus(invoice: Stripe.Invoice, eventType: string) {
  const normalized = clean(invoice.status, 80).toLowerCase();
  if (normalized === "paid") return "pago";
  if (eventType === "invoice.paid") throw new Error("STRIPE_PAID_EVENT_CURRENT_STATE_CONFLICT");
  if (eventType === "invoice.payment_failed" || normalized === "uncollectible") return "atrasado";
  if (normalized === "void" || normalized === "deleted") return "cancelado";
  return "pendente";
}

export function stripeInvoiceRefs(invoice: Stripe.Invoice): StripeBindingRefs {
  return { clientId: invoice.metadata?.clientId, tenantId: invoice.metadata?.tenantId, subscriptionId: resolveInvoiceSubscriptionId(invoice), customerId: stripeObjectId(invoice.customer) };
}

export async function upsertStripeFinanceFromInvoice(input: Parameters<typeof prepareStripeFinanceSync>[1]) {
  const stripe = getStripeServer(), refreshed = await refreshStripeInvoice(stripe, stripeObjectId(input.invoice.id));
  const originRefs = mergeStripeRefs(stripeInvoiceRefs(input.invoice), input.originRefs || {}, input.subscription ? stripeSubscriptionRefs(input.subscription) : {}, stripeInvoiceRefs(refreshed.invoice));
  const subscriptionId = stripeObjectId(originRefs.subscriptionId);
  const current = subscriptionId ? await refreshStripeSubscription(stripe, subscriptionId) : null;
  const claims = [refreshed.claim, ...(current ? [current.claim] : [])];
  return adminDb.runTransaction(async tx => {
    await assertStripeResourceClaims(tx, claims);
    const plan = await prepareStripeFinanceSync(tx, { ...input, invoice: refreshed.invoice, subscription: current?.subscription, originRefs });
    plan.apply(); completeStripeResourceClaims(tx, claims); return plan.result;
  });
}

export async function prepareStripeFinanceSync(tx: Transaction, input: {
  invoice: Stripe.Invoice;
  eventType: string;
  subscription?: Stripe.Subscription;
  originRefs?: StripeBindingRefs;
}) {
  const refs = mergeStripeRefs(stripeInvoiceRefs(input.invoice), input.subscription ? stripeSubscriptionRefs(input.subscription) : {}, input.originRefs || {});
  const invoiceId = stripeObjectId(input.invoice.id);
  if (!invoiceId) throw new Error("Invoice Stripe sem identidade.");
  const binding = await resolveStripeBinding(tx, refs);
  if (!binding) return { result: { found: false as const, reason: "contract_not_found" }, apply: () => undefined };
  const { contract, clientId, tenantId, customerId, subscriptionId } = binding;
  const financeSnap = await tx.get(adminDb.collection("financeiro").where("stripeInvoiceId", "==", invoiceId).limit(2));
  if (financeSnap.size > 1) throw new Error("Invoice Stripe com financeiros ambiguos.");
  if (!financeSnap.empty) assertStripeFinanceIdentity(financeSnap.docs[0].data(), binding, invoiceId);
  const amount = Number(
    (toNumber(input.invoice.amount_paid || input.invoice.amount_due || input.invoice.total) / 100).toFixed(2)
  );
  const dueDate = resolveInvoiceDueDate(input.invoice);
  const status = mapInvoiceStatus(input.invoice, input.eventType);
  const existingFinance = financeSnap.docs[0]?.data();
  if (existingFinance?.status === "pago" && status !== "pago") throw new Error("STRIPE_PAID_INVOICE_REQUIRES_RECONCILIATION");
  const payload = {
    descricao: `Mensalidade plataforma - ${clean(contract.clientName, 180) || "Cliente Altum"}`,
    valor: amount,
    tipo: "Receita",
    categoria: "Mensalidade",
    status,
    payoutStatus: "pendente",
    referencia: "Stripe Subscription",
    clientId,
    clientName: clean(contract.clientName, 180) || "Cliente Altum",
    tenantId: tenantId || null,
    contractId: clientId,
    contractDueDate: dueDate,
    vencimento: dueDate,
    billingProvider: "stripe",
    billingType: "subscription",
    stripeInvoiceId: invoiceId,
    stripeInvoiceStatus: clean(input.invoice.status, 80) || null,
    stripeCustomerId: customerId || null,
    stripeSubscriptionId: subscriptionId || null,
    invoiceUrl: clean(input.invoice.hosted_invoice_url, 800) || null,
    paymentLink: clean(input.invoice.hosted_invoice_url, 800) || null,
    dataPagamento: status === "pago" ? existingFinance?.dataPagamento || FieldValue.serverTimestamp() : null,
    paymentConfirmedAt: status === "pago" ? existingFinance?.paymentConfirmedAt || FieldValue.serverTimestamp() : null,
    updatedAt: FieldValue.serverTimestamp(),
  };

  const financeRef = financeSnap.empty ? adminDb.collection("financeiro").doc() : financeSnap.docs[0].ref;
  return {
    result: { found: true as const, clientId, tenantId: tenantId || null, invoiceId, financeId: financeRef.id, status },
    apply: () => {
      if (financeSnap.empty) tx.create(financeRef, { ...payload, createdAt: FieldValue.serverTimestamp() });
      else tx.set(financeRef, payload, { merge: true });
      tx.create(adminDb.collection("audit_logs").doc(), { type: "stripe_invoice_synced", clientId, tenantId: tenantId || null, stripeInvoiceId: invoiceId, stripeSubscriptionId: subscriptionId || null, invoiceStatus: clean(input.invoice.status, 80) || null, eventType: clean(input.eventType, 120), createdAt: FieldValue.serverTimestamp() });
    },
  };
}
