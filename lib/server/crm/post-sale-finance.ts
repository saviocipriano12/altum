import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { activityDateIso } from "@/lib/crm-activity";
import { commercialFinanceStatus, isPlatformSubscriptionFinance, type PostSaleFinanceReview, type SalesFinanceRecord } from "@/lib/client-commercial-finance";
import { isPaidFinanceStatus } from "@/lib/server/crm/finance-paid-occurrence";

type PostSaleCharge = SalesFinanceRecord & { updatedAt?: unknown; createdAt?: unknown; paymentPurpose?: string };

export async function readPostSaleFinanceReview(tenantId: string, leadId: string, tx?: FirebaseFirestore.Transaction): Promise<PostSaleFinanceReview | null> {
  const query = adminDb.collection("financeiro").where("tenantId", "==", tenantId).where("leadId", "==", leadId);
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const [rows, scope] = await Promise.all(tx ? [tx.get(query), tx.get(tenant)] : [query.get(), tenant.get()]);
  const subscription = scope.get("asaasSubscriptionId");
  const subscriptionId = typeof subscription === "string" ? subscription.trim().slice(0, 180) : null;
  const charges = rows.docs.map<PostSaleCharge>(doc => ({ ...doc.data(), id: doc.id })).filter(item => {
    const kind = typeof item.tipo === "string" ? item.tipo.trim().toLowerCase() : "";
    const isRevenue = kind === "receita" || (!kind && typeof item.asaasChargeId === "string" && item.asaasChargeId.trim() !== "");
    return isRevenue && item.paymentPurpose !== "platform_billing" && item.contractAutoBilling !== true &&
      !isPlatformSubscriptionFinance(item, subscriptionId);
  });

  const date = (item: PostSaleCharge) =>
    Date.parse(activityDateIso(item.updatedAt || item.createdAt) || "") || 0;
  const reversed = charges.map(item => ({ item, status: typeof item.status === "string" ? commercialFinanceStatus(item) : null }))
    .filter(row => row.status === "estorno_em_andamento" || row.status === "estornado")
    .sort((a, b) => date(b.item) - date(a.item) || b.item.id.localeCompare(a.item.id));
  const inProgress = reversed.find(row => row.status === "estorno_em_andamento");
  if (inProgress) return { recordId: inProgress.item.id, status: "estorno_em_andamento", blocksScheduling: true };
  const refunded = reversed[0]?.item;
  if (!refunded) return null;
  const paymentStillConfirmed = charges.some(item => isPaidFinanceStatus(item.status) && Number(item.valor) > 0);
  return { recordId: refunded.id, status: "estornado", blocksScheduling: !paymentStillConfirmed };
}
