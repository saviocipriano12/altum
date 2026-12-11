import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { isPlatformSubscriptionFinance } from "@/lib/client-commercial-finance";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { assertLeadCommercialAccess, canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import type { TenantMembership } from "@/lib/server/tenant";

export async function readCommercialFinanceRecord(
  input: { membership: TenantMembership; userId: string; tenantId: string; recordId: string },
): Promise<(FirebaseFirestore.DocumentData & { id: string }) | null> {
  const { membership, userId, tenantId, recordId } = input;
  const record = (await adminDb.collection("financeiro").doc(recordId).get()).data();
  if (!record || record.tenantId !== tenantId) return null;
  const leadId = commercialRecordId(record.leadId);
  if (leadId) await assertLeadCommercialAccess({ membership, userId, tenantId, leadId });
  else if ((record.leadId != null && record.leadId !== "") ||
    !canAccessAssignedCommercialRecord(membership, userId, { assignedTo: resolveCommercialAssigneeId(record) })) return null;
  const subscription = (await adminDb.collection("tenants").doc(tenantId).get()).get("asaasSubscriptionId");
  const subscriptionId = typeof subscription === "string" ? subscription.trim().slice(0, 180) : null;
  const item: FirebaseFirestore.DocumentData & { id: string } = { ...record, id: recordId };
  return isPlatformSubscriptionFinance(item, subscriptionId) ? null : item;
}
