import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { stripeObjectId } from "@/lib/server/stripe-payment-binding";

export type StripeResourceClaim = { cursorId: string; resourceType: "invoice" | "subscription"; resourceId: string; token: string };

/** The nonce orders local refresh attempts, never provider business events.
 * A delayed API response cannot commit after another refresh supersedes it.
 * Event.created and arrival time are not resource versions. */
async function claimRefresh(resourceType: StripeResourceClaim["resourceType"], resourceId: string): Promise<StripeResourceClaim> {
  if (!stripeObjectId(resourceId)) throw new Error("STRIPE_REFRESH_RESOURCE_INVALID");
  const cursorId = createHash("sha256").update(JSON.stringify([resourceType, resourceId])).digest("hex"), token = randomUUID();
  const ref = adminDb.collection("stripe_resource_sync").doc(cursorId);
  await adminDb.runTransaction(async tx => {
    const previous = (await tx.get(ref)).data();
    if (previous && (previous.protocolVersion !== 1 || previous.resourceType !== resourceType || previous.resourceId !== resourceId)) throw new Error("STRIPE_REFRESH_CURSOR_REQUIRES_REVIEW");
    tx.set(ref, { protocolVersion: 1, resourceType, resourceId, currentToken: token, status: "refreshing", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
  return { cursorId, resourceType, resourceId, token };
}

export async function refreshStripeInvoice(stripe: Stripe, resourceId: string) {
  const claim = await claimRefresh("invoice", resourceId), invoice = await stripe.invoices.retrieve(resourceId);
  if (invoice.id !== resourceId) throw new Error("STRIPE_REFRESH_RESOURCE_CHANGED");
  return { invoice, claim };
}

export async function refreshStripeSubscription(stripe: Stripe, resourceId: string) {
  const claim = await claimRefresh("subscription", resourceId), subscription = await stripe.subscriptions.retrieve(resourceId);
  if (subscription.id !== resourceId) throw new Error("STRIPE_REFRESH_RESOURCE_CHANGED");
  return { subscription, claim };
}

export async function assertStripeResourceClaims(tx: FirebaseFirestore.Transaction, claims: StripeResourceClaim[]) {
  for (const claim of claims) {
    const row = (await tx.get(adminDb.collection("stripe_resource_sync").doc(claim.cursorId))).data();
    if (row?.protocolVersion !== 1 || row.resourceType !== claim.resourceType || row.resourceId !== claim.resourceId || row.currentToken !== claim.token || row.status !== "refreshing") throw new Error("STRIPE_RESOURCE_REFRESH_SUPERSEDED");
  }
}

export function completeStripeResourceClaims(tx: FirebaseFirestore.Transaction, claims: StripeResourceClaim[]) {
  for (const claim of claims) tx.update(adminDb.collection("stripe_resource_sync").doc(claim.cursorId), {
    status: "committed", appliedToken: claim.token, appliedAt: FieldValue.serverTimestamp(),
  });
}
