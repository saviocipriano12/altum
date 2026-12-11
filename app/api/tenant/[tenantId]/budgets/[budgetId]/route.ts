import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { commitProposalMutation, processProposalMutation } from "@/lib/server/crm/proposal-mutation";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { proposalDeliveryRevision } from "@/lib/server/commercial-os/proposal-delivery-review";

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
      commercialRevision: budget.commercialRevision ? { kind: budget.commercialRevision.kind, baseProposalId: budget.commercialRevision.baseProposalId } : undefined,
      commercialNegotiation: budget.commercialNegotiation ? {
        status: budget.commercialNegotiation.status,
        supersededByProposalId: budget.commercialNegotiation.supersededByProposalId,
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
