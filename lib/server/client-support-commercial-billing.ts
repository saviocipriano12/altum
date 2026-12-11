import "server-only";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { PortalRequestUser } from "@/app/lib/server/portal-auth";
import type { SupportChargeReference, SupportReply } from "@/lib/client-support";
import { commercialFinanceStatus, isProjectedProposalRevenue } from "@/lib/client-commercial-finance";
import { evaluateCommercialAgentSla } from "@/lib/commercial-agent-action";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { chargeExecutionAction, chargeSourceMatches } from "@/lib/server/commercial-charge";
import { readCommercialFinanceRecord } from "@/lib/server/commercial-finance-record";
import { assertTenantAccess, assertTenantRole, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const guide = {
  topic: "commercial_billing",
  text: "Em Vendas, abra Cobranças. No registro ou na fila de emissão, use Pedir ajuda com esta cobrança para conferir a situação.",
  destination: "commercial_billing",
} as const;
const denied = {
  topic: "commercial_billing",
  text: "Peça a quem administra sua empresa para revisar seu acesso às cobranças em Vendas.",
  offerHandoff: true,
} as const;
const unavailable = {
  ...guide,
  text: "Esta cobrança está indisponível para seu acesso. Abra Cobranças para selecionar um registro que você possa consultar.",
  offerHandoff: true,
} as const;

async function readCharge(user: PortalRequestUser, charge: SupportChargeReference) {
  const { uid, tenantId } = user;
  const membership = await assertTenantAccess(uid, tenantId);
  assertTenantRole(membership, "client_viewer");
  await assertTenantModule(tenantId, "crm");
  const readFinance = (recordId: string) => readCommercialFinanceRecord({ membership, userId: uid, tenantId, recordId });
  if (charge.kind === "finance") {
    const finance = await readFinance(charge.id);
    return finance?.tipo === "Receita" && finance.contractAutoBilling !== true ? { charge, finance, review: null } : null;
  }
  const review = (await adminDb.collection("commercial_agent_actions").doc(charge.id).get()).data();
  const leadId = commercialRecordId(review?.leadId);
  if (review?.tenantId !== tenantId || review.type !== "review_charge" || !leadId) return null;
  const lead = await adminDb.collection("leads").doc(leadId).get();
  if (lead.get("tenantId") !== tenantId || !chargeSourceMatches(lead, review.sourceLeadGeneration)) return null;
  assertAssignedCommercialRecordAccess(membership, uid, lead.data()!);
  const budgetId = commercialRecordId(review.payload?.budgetId);
  if (budgetId) {
    const proposal = await adminDb.collection("orcamentos").doc(budgetId).get();
    if (proposal.get("tenantId") !== tenantId || proposal.get("leadId") !== leadId ||
      !chargeSourceMatches(proposal, review.sourceBudgetGeneration)) return null;
  }
  const receiptId = review.status === "executed" ? commercialRecordId(review.executionResult?.financeId) : null;
  if (receiptId) {
    const finance = await readFinance(receiptId);
    if (finance?.tipo === "Receita" && finance.contractAutoBilling !== true &&
      finance.leadId === leadId && finance.commercialAgentActionId === charge.id) {
      return { charge: { kind: "finance", id: receiptId } as const, finance, review: null };
    }
  }
  return { charge, finance: null, review };
}

export async function verifiedSupportCharge(user: PortalRequestUser, context: SupportChargeReference | null) {
  if (!context || !user.entitlements.modules.crm) return null;
  try {
    return (await readCharge(user, context))?.charge || null;
  } catch (error) {
    if (error instanceof TenantAccessError) return null;
    throw error;
  }
}

function describeReview(review: FirebaseFirestore.DocumentData) {
  const state = chargeExecutionAction(review);
  if (state === "reconcile") return "A emissão está em verificação. Na fila de emissão, use Conferir emissão para consultar a mesma cobrança antes de preparar outra.";
  if (state === "issue") return "A cobrança está aprovada para emissão. Use Revisar emissão para conferir os dados e confirmar o envio do link.";
  if (state === "wait") return "A emissão está em andamento. Na fila de emissão, use Atualizar situação para conferir o resultado.";
  if (review.status === "pending_approval") {
    const expired = evaluateCommercialAgentSla({
      type: "review_charge", status: "pending_approval", createdAt: review.createdAt, dueAt: review.dueAt, expiresAt: review.expiresAt,
    }).state === "expired";
    return expired ? "O prazo da aprovação expirou. Abra a proposta vinculada para conferir se é preciso preparar uma nova revisão."
      : "A cobrança ainda aguarda aprovação. Quem pode liberar cobranças encontra essa revisão na fila de emissão.";
  }
  if (review.status === "executed") return "A revisão consta como emitida. Não consegui encontrar o recebimento vinculado. A equipe pode ajudar a localizar o lançamento.";
  return "Essa revisão foi encerrada. Abra a proposta ou a fila de emissão para conferir os registros atuais.";
}

function describeFinance(finance: FirebaseFirestore.DocumentData & { id: string }) {
  const status = commercialFinanceStatus({
    status: typeof finance.status === "string" ? finance.status : undefined,
    asaasChargeId: finance.asaasChargeId, asaasEvent: finance.asaasEvent,
  });
  if (status === "pago") {
    if (!finance.asaasChargeId) return "O recebimento foi marcado como pago manualmente. Abra a cobrança para conferir o registro.";
    if (finance.asaasEvent === "PAYMENT_CONFIRMED") {
      return "O pagamento consta como confirmado. Abra a cobrança para acompanhar o recebimento.";
    }
    return "O pagamento consta como recebido na Cyprian. Abra a cobrança para conferir o recebimento.";
  }
  if (status === "estorno_em_andamento") return "O estorno está em andamento. Abra a cobrança para acompanhar a situação registrada.";
  if (status === "estornado") return "O pagamento consta como estornado. Abra a cobrança para ver o registro.";
  if (status === "cancelado") return "A cobrança consta como cancelada. Abra o registro para conferir a situação.";
  if (status === "vencido") return "A cobrança consta como vencida. Abra o registro para conferir o vencimento e as opções disponíveis.";
  if (status === "pendente") {
    if (finance.asaasChargeId) return "O link de pagamento foi emitido. A Cyprian ainda aguarda a confirmação do recebimento.";
    if (finance.commercialAgentActionId) return "O valor a receber está vinculado a uma emissão. Abra a cobrança e acompanhe a confirmação na fila de emissão.";
    if (isProjectedProposalRevenue(finance)) return "O valor a receber veio da proposta aprovada. Abra o lançamento para encontrar a proposta e conferir as opções de cobrança.";
    return "O lançamento manual está pendente. Abra a cobrança para conferir o recebimento.";
  }
  return "O lançamento existe, mas a situação do pagamento ainda está indisponível para conferência. Você pode pedir ajuda à equipe.";
}

export async function diagnoseSupportCommercialCharge(
  user: PortalRequestUser, charge: SupportChargeReference | null, unresolved: boolean,
): Promise<SupportReply> {
  if (!user.entitlements.modules.crm) return denied;
  if (!charge) return { ...guide, offerHandoff: unresolved };
  try {
    const current = await readCharge(user, charge);
    if (!current) return unavailable;
    const text = current.finance ? describeFinance(current.finance) : current.review ? describeReview(current.review) : unavailable.text;
    return { ...guide, charge: current.charge, offerHandoff: unresolved || current.review?.status === "execution_failed" ||
      current.review?.status === "executed", text };
  } catch (error) {
    if (error instanceof TenantAccessError) return unavailable;
    console.warn("Consulta de cobrança no suporte da Cyprian", error instanceof Error ? error.name : "erro inesperado");
    return { ...guide, offerHandoff: true, text: "Não consegui conferir a cobrança agora. Tente consultar novamente ou peça ajuda à equipe." };
  }
}
