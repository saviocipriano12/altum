import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { sendManualContractReminderByClientId } from "@/lib/server/contract-billing";
import { getStripeServer, stripeInvoiceRefs } from "@/lib/server/stripe-billing";
import { mergeStripeRefs, stripeObjectId, stripeSubscriptionRefs } from "@/lib/server/stripe-payment-binding";
import { commitStripeWebhookEvent } from "@/lib/server/stripe-webhook-commit";
import { updateStripeSubscriptionCard } from "@/lib/server/stripe-card-update";

import { refreshStripeInvoice, refreshStripeSubscription } from "@/lib/server/stripe-resource-refresh";

export const runtime = "nodejs";

function clean(value: unknown, max = 240) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  return value;
}

async function claimEvent(input: { eventId: string; eventType: string; livemode: boolean; payloadHash: string; claimToken: string }) {
  const ref = adminDb.collection("stripe_webhook_events").doc(input.eventId);
  return adminDb.runTransaction(async tx => {
    const snapshot = await tx.get(ref), current = snapshot.data() || {};
    if (current.payloadHash && current.payloadHash !== input.payloadHash) throw new Error("STRIPE_EVENT_CONTENT_CHANGED");
    if (current.status === "completed" && current.payloadHash) {
      if (!current.processedAt || !current.completedAt) throw new Error("STRIPE_COMPLETION_PROOF_REQUIRES_REVIEW");
      return "duplicate";
    }
    // The previous handler wrote processedAt only after its business calls.
    // Preserve those legacy terminal receipts; a bare eventId is not terminal.
    if (current.processedAt && !current.payloadHash) {
      if (current.type !== input.eventType || current.livemode !== input.livemode) throw new Error("STRIPE_LEGACY_RECEIPT_REQUIRES_REVIEW");
      return "duplicate";
    }
    if (current.status === "completed") throw new Error("STRIPE_COMPLETION_PROOF_REQUIRES_REVIEW");
    if (current.status === "processing" && Number(current.lockUntil) > Date.now()) return "busy";
    tx.set(ref, { eventId: input.eventId, type: input.eventType, livemode: input.livemode, payloadHash: input.payloadHash, payloadHashScope: "event_except_delivery_counter_v1", claimToken: input.claimToken, status: "processing", lockUntil: Date.now() + 120_000, attempts: FieldValue.increment(1), createdAt: current.createdAt || FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return "claimed";
  });
}

export async function POST(req: Request) {
  const webhookSecret = clean(process.env.STRIPE_WEBHOOK_SECRET, 400);
  if (!webhookSecret) return NextResponse.json({ error: "STRIPE_WEBHOOK_SECRET nao configurada." }, { status: 503 });
  const signature = clean(req.headers.get("stripe-signature"), 2000);
  if (!signature) return NextResponse.json({ error: "Assinatura Stripe ausente." }, { status: 400 });
  let claimed = false, eventId = "", claimToken = "";
  try {
    const stripe = getStripeServer(), event = stripe.webhooks.constructEvent(await req.text(), signature, webhookSecret);
    eventId = stripeObjectId(event.id);
    if (!eventId) throw new Error("STRIPE_EVENT_ID_INVALID");
    // Delivery telemetry is not a different financial fact. All other signed
    // fields, including data and account/context, remain part of the identity.
    const eventFacts = Object.fromEntries(Object.entries(event).filter(([key]) => key !== "pending_webhooks"));
    const payloadHash = createHash("sha256").update(JSON.stringify(canonical(eventFacts))).digest("hex");
    claimToken = randomUUID();
    const admission = await claimEvent({ eventId, eventType: event.type, livemode: event.livemode === true, payloadHash, claimToken });
    if (admission === "duplicate") return NextResponse.json({ received: true, duplicate: true });
    if (admission === "busy") return NextResponse.json({ error: "Evento em processamento. Tente novamente." }, { status: 503 });
    claimed = true;
    const input: Parameters<typeof commitStripeWebhookEvent>[0] = { eventId, eventType: event.type, payloadHash, claimToken, resourceClaims: [] };
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object, subscriptionId = stripeObjectId(session.subscription), customerId = stripeObjectId(session.customer);
        if (session.mode === "setup" && session.metadata?.source === "cyprian_subscription_card") {
          const tenantId = session.metadata.tenantId;
          if (/^[A-Za-z0-9_-]{1,180}$/.test(tenantId) && stripeObjectId(session.id)) {
            const result = await updateStripeSubscriptionCard(tenantId, "sync", session.id);
            if (result.state === "waiting" || result.state === "open") throw new Error("STRIPE_CARD_UPDATE_PENDING");
          }
          break;
        }
        if (!subscriptionId && session.mode === "subscription") throw new Error("STRIPE_SUBSCRIPTION_PENDING");
        if (subscriptionId) {
          const refreshed = await refreshStripeSubscription(stripe, subscriptionId);
          input.subscription = refreshed.subscription; input.resourceClaims!.push(refreshed.claim);
          input.customerId = customerId;
          input.checkoutSessionId = stripeObjectId(session.id);
          input.originRefs = mergeStripeRefs({ clientId: session.metadata?.clientId, tenantId: session.metadata?.tenantId, customerId, subscriptionId }, { clientId: session.client_reference_id });
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      {
        const source = event.data.object, refreshed = await refreshStripeSubscription(stripe, stripeObjectId(source.id));
        input.subscription = refreshed.subscription;
        input.resourceClaims!.push(refreshed.claim);
        input.originRefs = mergeStripeRefs(stripeSubscriptionRefs(source), stripeSubscriptionRefs(refreshed.subscription));
        input.customerId = stripeObjectId(refreshed.subscription.customer);
        break;
      }
      case "invoice.finalized":
      case "invoice.paid":
      case "invoice.payment_failed": {
        const source = event.data.object, refreshed = await refreshStripeInvoice(stripe, stripeObjectId(source.id));
        const invoice = refreshed.invoice, refs = mergeStripeRefs(stripeInvoiceRefs(source), stripeInvoiceRefs(invoice));
        const subscriptionId = stripeObjectId(refs.subscriptionId);
        input.invoice = invoice;
        input.resourceClaims!.push(refreshed.claim);
        input.originRefs = refs;
        input.customerId = stripeObjectId(invoice.customer);
        if (subscriptionId) {
          const current = await refreshStripeSubscription(stripe, subscriptionId);
          input.subscription = current.subscription; input.resourceClaims!.push(current.claim);
        }
        break;
      }
      default:
        break;
    }
    const result = await commitStripeWebhookEvent(input);
    if (event.type === "invoice.payment_failed" && result.financeResult?.found && result.financeResult.status === "atrasado") {
      const finance = result.financeResult;
      await sendManualContractReminderByClientId({ clientId: finance.clientId, tenantId: finance.tenantId, actorId: "stripe_webhook", actorName: "Stripe Webhook", reminderKind: "overdue_blocked" }).catch(error => {
        console.error("[Webhook Stripe] falha ao enviar lembrete de cobranca:", { clientId: finance.clientId, error });
      });
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("[Webhook Stripe] erro:", error);
    if (claimed) {
      const ref = adminDb.collection("stripe_webhook_events").doc(eventId);
      await adminDb.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        // An acknowledgement lost after commit cannot undo completion. An
        // expired worker also cannot downgrade a newer worker's claim.
        if (current?.status === "completed" || current?.claimToken !== claimToken) return;
        tx.set(ref, { status: "failed", lockUntil: FieldValue.delete(), error: error instanceof Error ? error.message.slice(0, 500) : "unknown", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }).catch(() => undefined);
    }
    return NextResponse.json({ error: "Falha ao processar webhook Stripe." }, { status: error instanceof Error && error.message === "STRIPE_RESOURCE_REFRESH_SUPERSEDED" ? 503 : 400 });
  }
}
