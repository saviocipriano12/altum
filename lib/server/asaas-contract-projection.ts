import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";

/** Resolve an existing contract using the same direct/legacy key as payments. */
export async function readAsaasProjectionContract(
  tx: FirebaseFirestore.Transaction,
  tenantId: string,
  tenant: FirebaseFirestore.DocumentData,
) {
  const legacyClientId = String(tenant.legacyClientId || "").trim();
  const contractId = legacyClientId || tenantId;
  if (!contractId || contractId.includes("/") || contractId.length > 180) throw new Error("ASAAS_CONTRACT_BINDING_INVALID");

  if (legacyClientId) {
    const tenants = adminDb.collection("tenants");
    const [aliases, direct] = await Promise.all([
      tx.get(tenants.where("legacyClientId", "==", legacyClientId).limit(2)),
      tx.get(tenants.doc(contractId)),
    ]);
    if (aliases.size !== 1 || aliases.docs[0].id !== tenantId || (direct.exists && direct.id !== tenantId)) {
      throw new Error("ASAAS_CONTRACT_TENANT_AMBIGUOUS");
    }
  }

  const snapshot = await tx.get(adminDb.collection("client_contracts").doc(contractId));
  const contract = snapshot.data();
  if (!contract) return snapshot;
  if ((contract.tenantId && contract.tenantId !== tenantId)
    || (contract.clientId && ![tenantId, contractId].includes(contract.clientId))) {
    throw new Error("ASAAS_CONTRACT_BINDING_OUTSIDE_TENANT");
  }
  if ((tenant.asaasCustomerId && contract.asaasCustomerId && contract.asaasCustomerId !== tenant.asaasCustomerId)
    || (tenant.asaasSubscriptionId && contract.asaasSubscriptionId && contract.asaasSubscriptionId !== tenant.asaasSubscriptionId)) {
    throw new Error("ASAAS_CONTRACT_PROVIDER_BINDING_CHANGED");
  }
  return snapshot;
}
