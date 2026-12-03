import type Stripe from "stripe";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

export type StripeBindingRefs = {
  clientId?: unknown;
  tenantId?: unknown;
  subscriptionId?: unknown;
  customerId?: unknown;
  checkoutSessionId?: unknown;
};
export type StripeBinding = {
  contract: Record<string, unknown> & { id: string };
  clientId: string;
  tenantId: string;
  subscriptionId: string;
  customerId: string;
};

function id(value: unknown) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value !== value.trim() || value.length > 180 || value.includes("/")) {
    throw new Error("Vinculo Stripe invalido.");
  }
  return value;
}

export function stripeObjectId(value: unknown): string {
  return id(typeof value === "object" && value !== null && "id" in value ? value.id : value);
}

function agree(...values: unknown[]) {
  const ids = [...new Set(values.map(id).filter(Boolean))];
  if (ids.length > 1) throw new Error("Vinculos Stripe contraditorios.");
  return ids[0] || "";
}

export function stripeSubscriptionRefs(subscription: Stripe.Subscription, customerId?: unknown): StripeBindingRefs {
  return {
    clientId: subscription.metadata?.clientId,
    tenantId: subscription.metadata?.tenantId,
    subscriptionId: subscription.id,
    customerId: agree(stripeObjectId(subscription.customer), customerId),
  };
}

export function mergeStripeRefs(...refs: StripeBindingRefs[]): StripeBindingRefs {
  return Object.fromEntries((["clientId", "tenantId", "subscriptionId", "customerId", "checkoutSessionId"] as const).map(key => [key, agree(...refs.map(ref => ref[key]))]));
}

// Every selector is evidence to reconcile, never a priority that overrides another selector.
export async function resolveStripeBinding(tx: Transaction, input: StripeBindingRefs): Promise<StripeBinding | null> {
  const clientId = id(input.clientId), subscriptionId = id(input.subscriptionId), customerId = id(input.customerId), metadataTenantId = id(input.tenantId);
  const candidates = new Map<string, Record<string, unknown> & { id: string }>();
  let missingExplicitClient = false;
  if (clientId) {
    const doc = await tx.get(adminDb.collection("client_contracts").doc(clientId));
    if (doc.exists) candidates.set(doc.id, { ...doc.data(), id: doc.id });
    else missingExplicitClient = true;
  }
  for (const [field, value] of [["stripeSubscriptionId", subscriptionId], ["stripeCustomerId", customerId]] as const) {
    if (!value) continue;
    const rows = await tx.get(adminDb.collection("client_contracts").where(field, "==", value).limit(2));
    if (rows.size > 1) throw new Error("Vinculo Stripe ambiguo entre contratos.");
    for (const doc of rows.docs) candidates.set(doc.id, { ...doc.data(), id: doc.id });
  }
  if (!candidates.size) return null;
  if (missingExplicitClient || candidates.size !== 1) throw new Error("Vinculos Stripe apontam para contratos distintos.");
  const contract = [...candidates.values()][0], resolvedClientId = contract.id;
  agree(resolvedClientId, contract.clientId);
  const resolvedCustomerId = agree(customerId, contract.stripeCustomerId);
  const currentSubscriptionId = id(contract.stripeSubscriptionId);
  const replacement = Boolean(subscriptionId && currentSubscriptionId && subscriptionId !== currentSubscriptionId
    && id(input.checkoutSessionId) && id(input.checkoutSessionId) === id(contract.stripeCheckoutSessionId)
    && contract.platformAccessStatus === "pending" && customerId && customerId === id(contract.stripeCustomerId));
  const resolvedSubscriptionId = replacement ? subscriptionId : agree(subscriptionId, currentSubscriptionId);
  const linkedTenantId = agree(contract.tenantId, contract.legacyTenantId, metadataTenantId);
  const tenantRows = await tx.get(adminDb.collection("tenants").where("legacyClientId", "==", resolvedClientId).limit(2));
  if (tenantRows.size > 1) throw new Error("Vinculo Stripe ambiguo entre empresas.");
  const tenantId = agree(linkedTenantId, tenantRows.docs[0]?.id);
  if (tenantId) {
    const tenant = await tx.get(adminDb.collection("tenants").doc(tenantId));
    if (!tenant.exists) throw new Error("Empresa Stripe nao encontrada.");
    const data = tenant.data()!;
    agree(tenantId, data.tenantId);
    agree(resolvedClientId, data.legacyClientId);
    agree(resolvedCustomerId, data.stripeCustomerId);
    agree(replacement ? currentSubscriptionId : resolvedSubscriptionId, data.stripeSubscriptionId);
  }
  return { contract, clientId: resolvedClientId, tenantId, customerId: resolvedCustomerId, subscriptionId: resolvedSubscriptionId };
}

export function assertStripeFinanceIdentity(data: Record<string, unknown>, binding: StripeBinding, invoiceId: string) {
  for (const [field, expected] of Object.entries({
    tenantId: binding.tenantId, clientId: binding.clientId, contractId: binding.clientId,
    stripeCustomerId: binding.customerId, stripeSubscriptionId: binding.subscriptionId, stripeInvoiceId: invoiceId,
  })) {
    if (id(data[field]) !== expected) throw new Error("Financeiro Stripe existente exige reconciliacao de vinculos.");
  }
}
