import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isPlatformPlanId } from "@/lib/platform-plans";
import { asaasCommercialApprovalId } from "@/lib/server/commercial-charge";

function id(value: unknown, optional = false): string {
  if (optional && (value == null || value === "")) return "";
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 180 || value.includes("/")) throw new Error("ASAAS_BINDING_ID_INVALID");
  return value;
}
function reference(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new Error("ASAAS_REFERENCE_INVALID");
  if (!value.startsWith("altum:")) return null;
  const parts = value.split(":");
  if (parts.length !== 3 || !isPlatformPlanId(parts[2])) throw new Error("ASAAS_REFERENCE_INVALID");
  return { tenantId: id(parts[1]), planId: parts[2] };
}

/** Resolve every local authority before any business write. Customer identity
 * may belong to a payer with several tenants; it cannot choose a first tenant.
 * A unique stored subscription or invoice takes precedence over that fallback. */
export async function resolveAsaasPaymentBinding(tx: FirebaseFirestore.Transaction, payment: Record<string, unknown>, chargeId: string) {
  if (id(payment.id) !== chargeId) throw new Error("ASAAS_CHARGE_CHANGED");
  const approvalId = asaasCommercialApprovalId(payment.externalReference);
  const declared = approvalId ? null : reference(payment.externalReference);
  const subscriptionId = id(payment.subscription, true), customerId = id(payment.customer, true);
  const [invoices, chargeLeads, subscriptionOwners, customerOwners, customerCheckouts] = await Promise.all([
    tx.get(adminDb.collection("financeiro").where("asaasChargeId", "==", chargeId).limit(2)),
    tx.get(adminDb.collection("leads").where("asaasChargeId", "==", chargeId).limit(2)),
    subscriptionId ? tx.get(adminDb.collection("tenants").where("asaasSubscriptionId", "==", subscriptionId).limit(2)) : null,
    customerId ? tx.get(adminDb.collection("tenants").where("asaasCustomerId", "==", customerId).limit(101)) : null,
    customerId ? tx.get(adminDb.collection("asaas_checkouts").where("asaasCustomerId", "==", customerId).limit(101)) : null,
  ]);
  if (invoices.size > 1 || chargeLeads.size > 1 || (subscriptionOwners?.size || 0) > 1) throw new Error("ASAAS_BINDING_AMBIGUOUS");
  if (customerOwners?.size === 101 || customerCheckouts?.size === 101) throw new Error("ASAAS_CUSTOMER_BINDING_REQUIRES_REVIEW");
  const invoice = invoices.empty ? null : invoices.docs[0], finance = invoice?.data() || null;
  if (approvalId && (!finance || finance.commercialAgentActionId !== approvalId ||
      finance.externalReference !== payment.externalReference || subscriptionId || finance.contractAutoBilling === true)) {
    throw new Error("ASAAS_COMMERCIAL_REFERENCE_UNBOUND");
  }
  const linkedLeadId = finance ? id(finance.leadId, true) : "";
  const linkedLead = linkedLeadId ? await tx.get(adminDb.collection("leads").doc(linkedLeadId)) : null;
  if (linkedLead && !linkedLead.exists) throw new Error("ASAAS_CUSTOMER_BINDING_MISSING");
  if (linkedLead && chargeLeads.docs.some(doc => doc.id !== linkedLead.id)) throw new Error("ASAAS_CUSTOMER_BINDING_AMBIGUOUS");
  const lead = linkedLead || (chargeLeads.empty ? null : chargeLeads.docs[0]), leadData = lead?.data() || null;
  const strong = [declared?.tenantId, subscriptionOwners?.docs[0]?.id, finance ? id(finance.tenantId) : null, leadData ? id(leadData.tenantId) : null].filter((v): v is string => Boolean(v));
  if (new Set(strong).size > 1) throw new Error("ASAAS_BINDING_OUTSIDE_TENANT");
  const checkoutTenantIds = [...new Set((customerCheckouts?.docs || []).map(doc => id(doc.data().tenantId)))];
  let tenantId = strong[0] || "";
  if (!tenantId) {
    // Preserve the legacy customer/checkout path only with a unique destination.
    const fallbackOwners = new Set([...(customerOwners?.docs || []).map(doc => doc.id), ...checkoutTenantIds]);
    if (checkoutTenantIds.length > 1 || fallbackOwners.size > 1) throw new Error("ASAAS_CUSTOMER_BINDING_AMBIGUOUS");
    tenantId = checkoutTenantIds[0] || "";
    if (!tenantId) return { unknown: true as const, invoices, chargeLeads };
  }
  const tenantRef = adminDb.collection("tenants").doc(tenantId), tenantSnap = await tx.get(tenantRef), tenant = tenantSnap.data();
  if (!tenant) throw new Error("ASAAS_TENANT_BINDING_MISSING");
  let selfService = declared || (subscriptionOwners?.size === 1 ? { tenantId, planId: String(tenant.platformPlan || "") } : null);
  // The merchant's platform payer is not the buyer of its commercial invoice.
  // Only a platform purpose may consult platform customer/subscription fields.
  if (!selfService && !invoice && !lead && checkoutTenantIds.includes(tenantId)) {
    const saved = (customerCheckouts?.docs || []).filter(doc => !tenant.asaasCheckoutId || tenant.asaasCheckoutId === doc.id);
    const destinations = new Set(saved.map(doc => id(doc.data().tenantId)));
    const plans = new Set(saved.map(doc => String(doc.data().planId || "")));
    if (destinations.size !== 1 || !destinations.has(tenantId) || plans.size !== 1) throw new Error("ASAAS_CHECKOUT_BINDING_AMBIGUOUS");
    selfService = { tenantId, planId: [...plans][0] };
  }
  const canonicalCustomer = selfService ? id(tenant.asaasCustomerId, true) : "", canonicalSubscription = selfService ? id(tenant.asaasSubscriptionId, true) : "";
  const platformHint = Boolean(selfService || finance?.contractAutoBilling === true);
  const previousPlatformGeneration = Boolean(selfService && subscriptionId && canonicalSubscription && canonicalSubscription !== subscriptionId);
  if (selfService && customerId && canonicalCustomer && canonicalCustomer !== customerId) throw new Error("ASAAS_CUSTOMER_BINDING_CHANGED");
  const legacyClientId = id(tenant.legacyClientId, true), contractId = legacyClientId || tenantId;
  if (legacyClientId && (platformHint || finance?.contractId)) {
    const aliases = await tx.get(adminDb.collection("tenants").where("legacyClientId", "==", legacyClientId).limit(2));
    if (aliases.size > 1 || aliases.docs.some(doc => doc.id !== tenantId)) throw new Error("ASAAS_CONTRACT_TENANT_AMBIGUOUS");
  }
  const invoiceContractId = finance ? id(finance.contractId, true) : "";
  const [contractSnap, financeContractSnap, entitlementSnap] = await Promise.all([
    tx.get(adminDb.collection("client_contracts").doc(contractId)),
    invoiceContractId && invoiceContractId !== contractId ? tx.get(adminDb.collection("client_contracts").doc(invoiceContractId)) : null,
    tx.get(adminDb.collection("tenant_entitlements").doc(tenantId)),
  ]);
  const assertContract = (snapshot: FirebaseFirestore.DocumentSnapshot, required: boolean, checkProvider: boolean) => {
    const row = snapshot.data();
    if (!row) { if (required) throw new Error("ASAAS_CONTRACT_BINDING_MISSING"); return; }
    const owner = id(row.tenantId, true), client = id(row.clientId, true);
    if (owner && owner !== tenantId || client && client !== contractId && client !== tenantId || !owner && snapshot.id !== contractId) throw new Error("ASAAS_CONTRACT_BINDING_OUTSIDE_TENANT");
    const customer = id(row.asaasCustomerId, true);
    if (checkProvider && customerId && customer && customerId !== customer) throw new Error("ASAAS_CONTRACT_CUSTOMER_CHANGED");
    const subscription = id(row.asaasSubscriptionId, true);
    if (checkProvider && subscriptionId && subscription && subscriptionId !== subscription && !previousPlatformGeneration) throw new Error("ASAAS_CONTRACT_SUBSCRIPTION_CHANGED");
  };
  if (platformHint) assertContract(contractSnap, false, true);
  if (invoiceContractId) assertContract(financeContractSnap || contractSnap, true, true);
  if (finance?.clientId && ![tenantId, contractId].includes(id(finance.clientId))) throw new Error("ASAAS_FINANCE_CLIENT_CHANGED");
  const financeSubscription = finance ? id(finance.asaasSubscriptionId, true) : "", financeCustomer = finance ? id(finance.asaasCustomerId, true) : "";
  if (subscriptionId && financeSubscription && subscriptionId !== financeSubscription && !previousPlatformGeneration) throw new Error("ASAAS_FINANCE_SUBSCRIPTION_CHANGED");
  if (customerId && financeCustomer && customerId !== financeCustomer) throw new Error("ASAAS_FINANCE_CUSTOMER_CHANGED");
  const leadCustomer = leadData ? id(leadData.asaasCustomerId, true) : "";
  if (customerId && leadCustomer && customerId !== leadCustomer) throw new Error("ASAAS_LEAD_CUSTOMER_CHANGED");
  if (selfService) {
    const contract = contractSnap.data();
    const knownCustomer = Boolean(customerId && (canonicalCustomer === customerId || contract?.asaasCustomerId === customerId));
    const knownSubscription = Boolean(subscriptionId && (canonicalSubscription === subscriptionId || contract?.asaasSubscriptionId === subscriptionId));
    const knownCheckout = Boolean(customerId && (customerCheckouts?.docs || []).some(doc => doc.data().tenantId === tenantId && (!tenant.asaasCheckoutId || tenant.asaasCheckoutId === doc.id)));
    const knownBillingInvoice = Boolean(invoice && finance?.contractAutoBilling === true);
    if (!knownCustomer && !knownSubscription && !knownCheckout && !knownBillingInvoice) throw new Error("ASAAS_PLATFORM_BINDING_UNPROVEN");
  }
  if (selfService && !isPlatformPlanId(selfService.planId)) throw new Error("ASAAS_PLATFORM_PLAN_INVALID");
  // A previous, unclaimed generation is ignored, never rebound. A subscription
  // claimed by another tenant already failed the strong-identity check above.
  const previousSubscription = Boolean(selfService && subscriptionId && canonicalSubscription && canonicalSubscription !== subscriptionId);
  const projectionId = `asaas_subscription_${chargeId}`;
  const projectionOnly = Boolean(selfService && invoice?.id === projectionId && !linkedLeadId);
  if (projectionOnly && finance && (finance.contractAutoBilling !== true || finance.asaasSubscriptionId && finance.asaasSubscriptionId !== subscriptionId)) throw new Error("ASAAS_PROJECTION_BINDING_CHANGED");
  return { unknown: false as const, tenantId, tenantRef, tenantSnap, tenant, contractId, contractSnap, entitlementSnap,
    invoices, chargeLeads, invoice, finance, lead, leadData, linkedLeadId, selfService, previousSubscription, subscriptionId, customerId, projectionId, projectionOnly };
}
