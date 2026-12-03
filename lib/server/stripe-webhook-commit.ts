import "server-only";
import type Stripe from "stripe";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { prepareStripeFinanceSync, prepareStripeSubscriptionSync } from "@/lib/server/stripe-billing";
import type { StripeBindingRefs } from "@/lib/server/stripe-payment-binding";

import { assertStripeResourceClaims, completeStripeResourceClaims, type StripeResourceClaim } from "@/lib/server/stripe-resource-refresh";

/** Every plan completes its reads before any plan writes. Completion and
 * financial/access facts share one commit under the current ingress claim. */
export async function commitStripeWebhookEvent(input: {
  eventId: string;
  eventType: string;
  payloadHash: string;
  claimToken: string;
  invoice?: Stripe.Invoice;
  subscription?: Stripe.Subscription;
  customerId?: string;
  checkoutSessionId?: string;
  originRefs?: StripeBindingRefs;
  resourceClaims?: StripeResourceClaim[];
}) {
  const receiptRef = adminDb.collection("stripe_webhook_events").doc(input.eventId);
  return adminDb.runTransaction(async tx => {
    const receipt = (await tx.get(receiptRef)).data();
    if (receipt?.status !== "processing" || receipt.payloadHash !== input.payloadHash || receipt.claimToken !== input.claimToken) {
      throw new Error("STRIPE_CLAIM_CHANGED");
    }
    const claims = input.resourceClaims || [];
    const resources = [...(input.invoice ? [{ resourceType: "invoice", resourceId: input.invoice.id }] : []), ...(input.subscription ? [{ resourceType: "subscription", resourceId: input.subscription.id }] : [])];
    if (claims.length !== resources.length || resources.some(resource => !claims.some(claim => claim.resourceType === resource.resourceType && claim.resourceId === resource.resourceId))) throw new Error("STRIPE_CURRENT_RESOURCE_UNPROVEN");
    await assertStripeResourceClaims(tx, claims);
    const finance = input.invoice ? await prepareStripeFinanceSync(tx, { invoice: input.invoice, subscription: input.subscription, eventType: input.eventType, originRefs: input.originRefs }) : null;
    const subscription = input.subscription ? await prepareStripeSubscriptionSync(tx, { subscription: input.subscription, customerId: input.customerId, eventType: input.eventType, checkoutSessionId: input.checkoutSessionId, originRefs: input.originRefs }) : null;
    if (finance && !finance.result.found || subscription && !subscription.result.found) throw new Error("STRIPE_LOCAL_BINDING_PENDING");
    finance?.apply();
    subscription?.apply();
    completeStripeResourceClaims(tx, claims);
    tx.set(receiptRef, { status: "completed", effects: { finance: finance?.result || null, subscription: subscription?.result || null }, processedAt: FieldValue.serverTimestamp(), completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), completedClaimToken: input.claimToken, claimToken: FieldValue.delete(), lockUntil: FieldValue.delete(), error: FieldValue.delete() }, { merge: true });
    return { stripeOutcome: true, financeResult: finance?.result || null, subscriptionResult: subscription?.result || null };
  });
}
