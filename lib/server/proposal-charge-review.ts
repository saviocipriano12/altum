import { randomUUID } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { activeSalesChargeReview } from "@/lib/client-commercial-finance";
import { commercialAgentActionPolicy, evaluateCommercialAgentSla, type CommercialAgentActionStatus } from "@/lib/commercial-agent-action";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { recordCommercialAgentAction, type RecordCommercialAgentActionInput } from "@/lib/server/commercial-agent-actions";
import { chargeSourceMatches, isChargeableProposal, sameChargeAmount } from "@/lib/server/commercial-charge";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";

export function proposalChargeReviewQuery(tenantId: string, leadId: string, budgetId: string) {
  return adminDb.collection("commercial_agent_actions").where("tenantId", "==", tenantId)
    .where("type", "==", "review_charge").where("leadId", "==", leadId).where("payload.budgetId", "==", budgetId);
}

export async function prepareProposalChargeReview(input: RecordCommercialAgentActionInput & {
  type: "review_charge"; amount: number; budgetId: string; userId: string;
}) {
  const { tenantId, leadId, budgetId, userId, amount } = input;
  const budgetRef = adminDb.collection("orcamentos").doc(budgetId);
  const leadRef = adminDb.collection("leads").doc(leadId);
  const dedupeKey = "proposal-charge:" + randomUUID();
  return adminDb.runTransaction(async tx => {
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId, capability: "manage_commercial", module: "crm" });
    const [proposal, lead] = await tx.getAll(budgetRef, leadRef);
    const proposalData = proposal.data();
    const customer = lead.data();
    if (!proposalData || proposalData.tenantId !== tenantId || proposalData.leadId !== leadId ||
      !customer || customer.tenantId !== tenantId || !chargeSourceMatches(lead, proposalData.sourceLeadGeneration)) {
      throw new RouteAuthError(404, "charge_proposal_unavailable", "Proposta indisponível para este cliente.");
    }
    assertAssignedCommercialRecordAccess(membership, userId, customer);
    if (!isChargeableProposal(proposalData, { tenantId, leadId, amount })) {
      throw new RouteAuthError(409, "charge_budget_not_current", "Confira a proposta vigente e o valor aprovado antes de preparar a cobrança.");
    }

    const [reviews, ledger] = await Promise.all([
      tx.get(proposalChargeReviewQuery(tenantId, leadId, budgetId)),
      tx.get(adminDb.collection("financeiro").where("tenantId", "==", tenantId).where("orcamentoId", "==", budgetId).limit(2)),
    ]);
    const candidates = reviews.docs.filter(doc => {
      const row = doc.data();
      if (!chargeSourceMatches(lead, row.sourceLeadGeneration) || !chargeSourceMatches(proposal, row.sourceBudgetGeneration)) return false;
      if (row.status === "executed") return true;
      return activeSalesChargeReview(row) && evaluateCommercialAgentSla({
        type: "review_charge", status: row.status, createdAt: row.createdAt, dueAt: row.dueAt, expiresAt: row.expiresAt,
      }).state !== "expired";
    });
    const finance = ledger.docs[0]?.data();
    const unavailable = () => new RouteAuthError(409, "charge_finance_outdated", "Confira o lançamento vinculado a esta proposta antes de preparar outra cobrança.");
    if (ledger.size > 1 || (!finance && proposalData.source === "commercial_os") ||
      (finance?.leadId && finance.leadId !== leadId) || (finance && !sameChargeAmount(finance.valor, amount))) {
      throw unavailable();
    }
    const assignedReviewId = finance?.commercialAgentActionId;
    const boundReview = assignedReviewId ? candidates.find(doc => doc.id === assignedReviewId) : undefined;
    if (!boundReview && (assignedReviewId || finance?.asaasChargeId || (finance && finance.status !== "pendente"))) {
      throw unavailable();
    }
    if (!boundReview && candidates.length > 1) {
      throw new RouteAuthError(409, "charge_multiple_reviews", "Já existem revisões para esta proposta. Confira as cobranças vinculadas antes de continuar.");
    }
    const current = boundReview || candidates[0];
    if (current) {
      return { reused: true, action: {
        id: current.id, status: current.get("status") as CommercialAgentActionStatus, policy: commercialAgentActionPolicy("review_charge"),
      } };
    }

    const action = await recordCommercialAgentAction({
      ...input, dedupeKey, chargeSource: { lead: lead.createTime!, proposal: proposal.createTime! },
    }, tx);
    // Serialize preparations for the same proposal even when the first query is empty.
    tx.update(budgetRef, { chargePreparationActionId: action.id });
    return { reused: false, action };
  });
}
