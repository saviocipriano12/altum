import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { commitProposalMutation, processProposalMutation } from "@/lib/server/crm/proposal-mutation";
import { assertAssignedCommercialRecordAccess, readChatCommercialAccess } from "@/lib/server/commercial-access";
import { proposalDeliveryRevision } from "@/lib/server/commercial-os/proposal-delivery-review";
import { proposalDeliveryDigest } from "@/lib/server/commercial-os/proposal-delivery-contract";
import { isVisibleCommercialMessage } from "@/lib/server/commercial-os/handoff-evidence";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { conversationMessageReference } from "@/lib/server/crm/observation-receipt-identity";
import type { ProposalVersionLink } from "@/lib/commercial-proposal-status";

async function readProposalVersions(budgetId: string, budget: FirebaseFirestore.DocumentData): Promise<ProposalVersionLink[]> {
  const revision = budget.commercialRevision;
  const negotiation = budget.commercialNegotiation;
  const previousId = revision?.kind === "counterproposal" ? commercialRecordId(revision.baseProposalId) : null;
  const replacementId = commercialRecordId(negotiation?.supersededByProposalId);
  const draftId = !replacementId && negotiation?.status === "draft_created"
    ? commercialRecordId(negotiation.draftProposalId) : null;
  const nextId = replacementId || draftId;
  if (previousId && previousId === nextId) return [];
  const candidates = [
    ...(previousId && previousId !== budgetId ? [{ id: previousId, relation: "previous" as const }] : []),
    ...(nextId && nextId !== budgetId ? [{ id: nextId, relation: replacementId ? "replacement" as const : "draft" as const }] : []),
  ];
  if (!candidates.length) return [];
  const snapshots = await adminDb.getAll(...candidates.map(item => adminDb.collection("orcamentos").doc(item.id)));
  return snapshots.flatMap((snapshot, index) => {
    const item = snapshot.data(), { relation } = candidates[index];
    if (!item || item.tenantId !== budget.tenantId || item.leadId !== budget.leadId || item.deletedAt ||
      (item.commercialCaseId && budget.commercialCaseId && item.commercialCaseId !== budget.commercialCaseId)) return [];
    const linked = relation === "previous"
      ? item.commercialNegotiation?.supersededByProposalId === budgetId ||
        (item.commercialNegotiation?.status === "draft_created" && item.commercialNegotiation?.draftProposalId === budgetId)
      : item.commercialRevision?.kind === "counterproposal" && item.commercialRevision?.baseProposalId === budgetId;
    if (!linked || (relation === "draft" && item.status !== "Rascunho")) return [];
    const relatedReview = relation === "previous" ? item.commercialNegotiation?.negotiationReviewId : item.commercialRevision?.negotiationReviewId;
    const selectedReview = relation === "previous" ? revision?.negotiationReviewId : negotiation?.negotiationReviewId;
    if (relatedReview && selectedReview && relatedReview !== selectedReview) return [];
    return [{
      id: snapshot.id, relation,
      titulo: typeof item.titulo === "string" ? item.titulo : undefined,
      valorTotal: typeof item.valorTotal === "number" && Number.isFinite(item.valorTotal) ? item.valorTotal : undefined,
      status: typeof item.status === "string" ? item.status : undefined,
      validade: typeof item.validade === "string" ? item.validade : undefined,
      commercialNegotiation: {
        status: item.commercialNegotiation?.status === "counterproposal_sent" ? "counterproposal_sent" : undefined,
        supersededByProposalId: commercialRecordId(item.commercialNegotiation?.supersededByProposalId) ?? undefined,
      },
    }];
  });
}

async function readDeliveryMessage(budgetId: string, budget: FirebaseFirestore.DocumentData, scope: Pick<
  Parameters<typeof readChatCommercialAccess>[0], "membership" | "userId" | "tenantId"
>) {
  const delivery = budget.commercialDelivery;
  if (budget.source !== "commercial_os" || (delivery?.state !== "sent" && delivery?.state !== "delivered")) return;
  const chatId = commercialRecordId(delivery.chatId), caseId = commercialRecordId(budget.commercialCaseId);
  const actionId = commercialRecordId(delivery.actionId), approvalId = commercialRecordId(delivery.approvalId);
  if (!chatId || !caseId || !actionId || !approvalId || delivery.caseId !== caseId) return;
  const messageId = proposalDeliveryDigest(scope.tenantId, caseId, actionId, "outbound");
  if (delivery.messageId !== messageId) return;

  try {
    await assertTenantModule(scope.tenantId, "inbox");
    const { chat, snapshot: chatSnapshot } = await readChatCommercialAccess({ ...scope, chatId });
    if (chat.leadId !== budget.leadId || chat.isGroup) return;
    const [snapshot, approvalSnapshot] = await adminDb.getAll(adminDb.collection("messages").doc(messageId),
      adminDb.collection("commercial_os_proposal_delivery_approvals_v1").doc(approvalId));
    const message = snapshot.data(), approval = approvalSnapshot.data();
    const created = snapshot.createTime;
    const reference = conversationMessageReference(messageId, created);
    const state = message?.deliveryStatus || message?.status;
    if (!reference || !created || !chatSnapshot.createTime || created.toMillis() < chatSnapshot.createTime.toMillis() ||
      (delivery.messageGeneration != null && delivery.messageGeneration !== reference.generation) ||
      !isVisibleCommercialMessage(message) || message.tenantId !== scope.tenantId || message.chatId !== chatId ||
      message.sender !== "agent" || message.source !== "commercial_os" || message.commercialCaseId !== caseId ||
      message.commercialActionId !== actionId || !["sent", "delivered", "read"].includes(state) ||
      approval?.tenantId !== scope.tenantId || approval.proposalId !== budgetId || approval.leadId !== budget.leadId ||
      approval.chatId !== chatId || approval.caseId !== caseId || approval.approvalId !== approvalId ||
      approval.status !== "approved" || !approval.contentHash || approval.contentHash !== delivery.contentHash ||
      typeof approval.deliveryText !== "string" || !approval.deliveryText || approval.deliveryText !== message.text) return;
    return { chatId, messageId, generation: reference.generation, state: state === "sent" ? "sent" as const : "delivered" as const };
  } catch (error) {
    if (!(error instanceof TenantAccessError)) console.warn("Falha ao consultar a mensagem de envio da proposta.");
  }
}

export async function GET(req: Request, context: { params: Promise<{ tenantId: string; budgetId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, budgetId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantCapability(membership, "manage_commercial");
    const snapshot = await adminDb.collection("orcamentos").doc(budgetId).get();
    const budget = snapshot.data();
    if (!budget || budget.tenantId !== tenantId || typeof budget.leadId !== "string" ||
        !budget.leadId || budget.leadId.includes("/")) {
      return NextResponse.json({ error: "Proposta indisponível." }, { status: 404 });
    }
    const lead = (await adminDb.collection("leads").doc(budget.leadId).get()).data();
    if (!lead || lead.tenantId !== tenantId) {
      return NextResponse.json({ error: "Proposta indisponível." }, { status: 404 });
    }
    assertAssignedCommercialRecordAccess(membership, user.uid, lead);
    const [deliveryMessage, versionLinks] = await Promise.all([
      readDeliveryMessage(budgetId, budget, { membership, userId: user.uid, tenantId }),
      readProposalVersions(budgetId, budget).catch(() => {
        console.warn("Falha ao consultar as versões vinculadas da proposta.");
        return null;
      }),
    ]);
    return NextResponse.json({ item: {
      id: snapshot.id,
      revision: Number(budget.revision || 0),
      deliveryRevision: proposalDeliveryRevision(snapshot),
      titulo: budget.titulo,
      leadName: budget.leadName,
      leadId: budget.leadId,
      status: budget.status,
      valorTotal: budget.valorTotal,
      validade: budget.validade,
      resumo: budget.resumo,
      source: budget.source,
      updatedAt: budget.updatedAt,
      commercialDelivery: budget.commercialDelivery?.state ? { state: budget.commercialDelivery.state } : undefined,
      deliveryMessage,
      versionLinks,
      commercialRevision: budget.commercialRevision ? { kind: budget.commercialRevision.kind, baseProposalId: budget.commercialRevision.baseProposalId } : undefined,
      commercialNegotiation: budget.commercialNegotiation ? {
        status: budget.commercialNegotiation.status,
        supersededByProposalId: budget.commercialNegotiation.supersededByProposalId,
        draftProposalId: budget.commercialNegotiation.draftProposalId,
      } : undefined,
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao consultar proposta do tenant:", error);
    return NextResponse.json({ error: "Falha ao consultar proposta." }, { status: 500 });
  }
}

export async function PATCH(req: Request, context: { params: Promise<{ tenantId: string; budgetId: string }> }) {
  try {
    const user = await requireRequestUser(req), { tenantId, budgetId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm"); assertTenantCapability(membership, "manage_commercial");
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Alteracao de proposta invalida." }, { status: 400 });
    const result = await commitProposalMutation({ tenantId, budgetId, body, membership, actorId: user.uid, actorName: user.name });
    if (result.mutationId) await processProposalMutation(result.mutationId, tenantId).catch(error => console.error("Proposta gravada; efeitos permanecem registrados para verificacao:", error));
    return NextResponse.json({ ok: true, tenantId, budgetId, ...result, completionMeaning: "internal_records_committed_not_external_delivery" });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao atualizar proposta do tenant:", error);
    return NextResponse.json({ error: "Falha ao atualizar proposta." }, { status: 500 });
  }
}
