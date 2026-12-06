import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import type Stripe from "stripe";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { billingLink } from "@/lib/subscription-lifecycle";
import { stripeCardCheckoutUrl, subscriptionProvider } from "@/lib/client-subscription-provider";
import { getStripeServer } from "@/lib/server/stripe-billing";
import { resolveStripeBinding, stripeObjectId, type StripeBinding } from "@/lib/server/stripe-payment-binding";

type CardAction = "open" | "sync";
type Attempt = {
  id: string;
  customerId: string;
  subscriptionId: string;
  returnOrigin: string;
  sessionId?: string;
  state: "pending" | "applied" | "expired";
};

export class StripeCardUpdateError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function attemptRef(tenantId: string) {
  return adminDb.collection("stripe_card_updates").doc(tenantId);
}

function linkedAttempt(attempt: Attempt | undefined, binding: StripeBinding) {
  return attempt?.id && attempt.customerId === binding.customerId && attempt.subscriptionId === binding.subscriptionId ? attempt : null;
}

async function readBinding(tx: FirebaseFirestore.Transaction, tenantId: string) {
  const tenant = (await tx.get(adminDb.collection("tenants").doc(tenantId))).data();
  if (!tenant || subscriptionProvider(tenant) !== "stripe" ||
      (tenant.asaasSubscriptionId && tenant.asaasSubscriptionStatus !== "DELETED")) return null;
  const subscriptionId = stripeObjectId(tenant.stripeSubscriptionId);
  if (!subscriptionId.startsWith("sub_")) return null;
  const binding = await resolveStripeBinding(tx, {
    tenantId, subscriptionId, customerId: tenant.stripeCustomerId, clientId: tenant.legacyClientId,
  });
  return binding?.tenantId === tenantId && binding.contract.billingProvider === "stripe" &&
    binding.customerId.startsWith("cus_") && binding.subscriptionId === subscriptionId ? binding : null;
}

function assertProviderSubscription(subscription: Stripe.Subscription, binding: StripeBinding) {
  if (subscription.id !== binding.subscriptionId || stripeObjectId(subscription.customer) !== binding.customerId) {
    throw new StripeCardUpdateError(409, "O provedor retornou outra assinatura. Fale com a Cyprian.");
  }
}

function canReplaceCard(subscription: Stripe.Subscription) {
  if (subscription.collection_method !== "charge_automatically" ||
      !["active", "trialing", "past_due", "unpaid"].includes(subscription.status)) return false;
  const methods = subscription.payment_settings?.payment_method_types;
  return !methods?.length || methods.includes("card");
}

function ymd(value?: number | null) {
  return value ? new Date(value * 1000).toISOString().slice(0, 10) : null;
}

function toPayment(invoice: Stripe.Invoice) {
  const overdue = invoice.due_date && invoice.due_date * 1000 < Date.now();
  const status = invoice.status === "paid" ? "RECEIVED" : invoice.status === "void" ? "CANCELED"
    : invoice.status === "open" ? overdue ? "OVERDUE" : "PENDING" : "PROCESSING";
  return {
    id: invoice.id, status, value: invoice.currency === "brl" ? invoice.total / 100 : null,
    dueDate: ymd(invoice.due_date ?? invoice.next_payment_attempt ?? invoice.period_end),
    paidAt: ymd(invoice.status_transitions.paid_at), billingType: null,
    invoiceUrl: billingLink(invoice.hosted_invoice_url), receiptUrl: null,
    bankSlipUrl: null, pixPayload: null, pixQrCode: null,
  };
}

export async function readStripeSubscriptionBilling(tenantId: string) {
  const { binding, attempt } = await adminDb.runTransaction(async tx => ({
    binding: await readBinding(tx, tenantId), attempt: (await tx.get(attemptRef(tenantId))).data() as Attempt | undefined,
  }));
  if (!binding) return null;
  const stripe = getStripeServer();
  const [subscription, invoices] = await Promise.all([
    stripe.subscriptions.retrieve(binding.subscriptionId, {
      expand: ["default_payment_method", "customer.invoice_settings.default_payment_method"],
    }),
    stripe.invoices.list({ customer: binding.customerId, subscription: binding.subscriptionId, limit: 24 }).catch(() => null),
  ]);
  assertProviderSubscription(subscription, binding);
  const customer = subscription.customer;
  const inherited = typeof customer === "object" && !customer.deleted ? customer.invoice_settings.default_payment_method : null;
  const method = subscription.default_payment_method || (!subscription.default_source ? inherited : null);
  const card = typeof method === "object" && method?.type === "card" ? method.card : null;
  const [item, ...others] = subscription.items.data;
  const price = item?.price;
  return {
    cardLastFour: card && /^\d{4}$/.test(card.last4) ? card.last4 : null,
    billingType: card ? "CREDIT_CARD" : null,
    nextDueDate: ymd(item?.current_period_end),
    canUpdateCard: canReplaceCard(subscription),
    cardUpdatePending: linkedAttempt(attempt, binding)?.state === "pending",
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    value: !others.length && !subscription.items.has_more && price?.currency === "brl" &&
      price.recurring?.interval === "month" && price.recurring.interval_count === 1 && price.unit_amount != null
      ? (price.unit_amount * (item.quantity ?? 1)) / 100 : null,
    payments: invoices?.data.filter(invoice => stripeObjectId(invoice.customer) === binding.customerId &&
      stripeObjectId(invoice.parent?.subscription_details?.subscription) === binding.subscriptionId && invoice.status !== "draft").map(toPayment) ?? null,
  };
}

function returnOrigin() {
  const url = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://cyprian.company");
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Origem de retorno inválida.");
  return url.origin;
}

function stripeReturnUrl(origin: string, tenantId: string, outcome: string) {
  const url = new URL("/cliente/assinatura", origin);
  url.search = new URLSearchParams({ tenantId, card: outcome }).toString();
  return url.toString();
}

export async function updateStripeSubscriptionCard(tenantId: string, action: CardAction, expectedSessionId?: string) {
  const ref = attemptRef(tenantId);
  const { binding, attempt } = await adminDb.runTransaction(async tx => {
    const current = await readBinding(tx, tenantId);
    if (!current && expectedSessionId) return { binding: null, attempt: null };
    if (!current) throw new StripeCardUpdateError(409, "A assinatura Stripe precisa estar vinculada à empresa.");
    const previous = linkedAttempt((await tx.get(ref)).data() as Attempt | undefined, current);
    if (action === "sync" || previous?.state === "pending") return { binding: current, attempt: previous };
    const next: Attempt = { id: randomUUID(), customerId: current.customerId, subscriptionId: current.subscriptionId,
      state: "pending", returnOrigin: returnOrigin() };
    tx.set(ref, next);
    return { binding: current, attempt: next };
  });
  if (!binding || !attempt || (expectedSessionId && attempt.sessionId !== expectedSessionId)) return { state: "none" } as const;
  if (attempt.state !== "pending") return { state: attempt.state };
  const attemptId = attempt.id;

  const stripe = getStripeServer();
  const subscription = await stripe.subscriptions.retrieve(binding.subscriptionId);
  assertProviderSubscription(subscription, binding);
  if (!canReplaceCard(subscription)) throw new StripeCardUpdateError(409, "Esta assinatura precisa de ajuda para alterar a forma de pagamento.");

  async function assertCurrent(tx: FirebaseFirestore.Transaction) {
    const current = (await tx.get(ref)).data() as Attempt | undefined;
    if (current?.id !== attemptId) throw new StripeCardUpdateError(409, "Já há outra tentativa em andamento. Consulte a assinatura.");
    return current;
  }

  if (!attempt.sessionId && action === "sync") return { state: "waiting" } as const;
  const metadata = { source: "cyprian_subscription_card", attemptId, tenantId, subscriptionId: binding.subscriptionId };
  const session = attempt.sessionId ? await stripe.checkout.sessions.retrieve(attempt.sessionId)
    : await stripe.checkout.sessions.create({
      mode: "setup", currency: subscription.currency, customer: binding.customerId, payment_method_types: ["card"], locale: "pt-BR",
      metadata, setup_intent_data: { metadata },
      success_url: stripeReturnUrl(attempt.returnOrigin, tenantId, "returned"),
      cancel_url: stripeReturnUrl(attempt.returnOrigin, tenantId, "cancelled"),
    }, { idempotencyKey: `cyprian-card-setup:${attemptId}` });
  if ((attempt.sessionId && session.id !== attempt.sessionId) || session.mode !== "setup" || stripeObjectId(session.customer) !== binding.customerId ||
      Object.entries(metadata).some(([key, value]) => session.metadata?.[key] !== value)) {
    throw new StripeCardUpdateError(409, "A confirmação não corresponde a esta tentativa. Fale com a Cyprian.");
  }
  if (!attempt.sessionId) await adminDb.runTransaction(async tx => {
    await assertCurrent(tx);
    tx.update(ref, { sessionId: session.id });
  });
  if (session.status === "expired") {
    await adminDb.runTransaction(async tx => {
      await assertCurrent(tx);
      tx.update(ref, { state: "expired" });
    });
    return { state: "expired" } as const;
  }
  if (session.status === "open") {
    if (action === "sync") return { state: "open" } as const;
    const checkoutUrl = stripeCardCheckoutUrl(session.url);
    if (!checkoutUrl) throw new Error("URL de checkout inválida.");
    return { state: "open", checkoutUrl } as const;
  }
  const intentId = stripeObjectId(session.setup_intent);
  if (session.status !== "complete" || !intentId) return { state: "waiting" } as const;
  const intent = await stripe.setupIntents.retrieve(intentId, { expand: ["payment_method"] });
  if (intent.status !== "succeeded") return { state: "waiting" } as const;
  const payment = intent.payment_method;
  if (intent.id !== intentId || stripeObjectId(intent.customer) !== binding.customerId ||
      Object.entries(metadata).some(([key, value]) => intent.metadata?.[key] !== value) ||
      !payment || typeof payment === "string" || payment.type !== "card" || stripeObjectId(payment.customer) !== binding.customerId) {
    throw new StripeCardUpdateError(409, "O cartão confirmado não corresponde a esta assinatura. Fale com a Cyprian.");
  }
  await adminDb.runTransaction(async tx => {
    await assertCurrent(tx);
    const current = await readBinding(tx, tenantId);
    if (current?.subscriptionId !== binding.subscriptionId || current.customerId !== binding.customerId) {
      throw new StripeCardUpdateError(409, "O vínculo da assinatura mudou. Consulte o faturamento.");
    }
  });
  // The setup session only saves a payment method. Apply it to this subscription explicitly.
  const updated = await stripe.subscriptions.update(binding.subscriptionId, { default_payment_method: payment.id },
    { idempotencyKey: `cyprian-card-apply:${attemptId}` });
  assertProviderSubscription(updated, binding);
  if (stripeObjectId(updated.default_payment_method) !== payment.id) return { state: "waiting" } as const;
  await adminDb.runTransaction(async tx => {
    const current = await assertCurrent(tx);
    if (current.state === "applied") return;
    tx.update(ref, { state: "applied", updatedAt: FieldValue.serverTimestamp() });
    tx.create(adminDb.collection("audit_logs").doc(), {
      type: "subscription_card_updated", tenantId, provider: "stripe", createdAt: FieldValue.serverTimestamp(),
    });
  });
  return { state: "applied" } as const;
}
