import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { hasCertifiedCommercialOsExecution } from "@/lib/server/commercial-os/activation-readiness";
import { runProposalDeliveryJob } from "@/lib/server/commercial-os/proposal-delivery-job";
import { approveProposalDelivery } from "@/lib/server/commercial-os/proposal-delivery-review";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const known: Record<string, { status: number; message: string }> = {
  invalid_proposal_delivery_revision: { status: 400, message: "Atualize a proposta antes de enviar." },
  proposal_delivery_not_found: { status: 404, message: "Proposta não encontrada." },
  stale_proposal_delivery_review: { status: 409, message: "A proposta mudou. Revise o conteúdo novamente." },
  proposal_delivery_source_not_supported: { status: 409, message: "Esta proposta ainda não possui origem comprovável para envio." },
  stale_proposal_delivery_source: { status: 409, message: "O atendimento ou a oferta mudou. Reabra a conversa antes de enviar." },
  proposal_delivery_reviewer_not_owner: { status: 403, message: "A proposta pertence ao responsável por este atendimento." },
  proposal_delivery_content_invalid: { status: 400, message: "Confira o conteúdo, a validade e o fuso horário da empresa antes de enviar." },
  proposal_validity_expired: { status: 409, message: "A validade desta proposta terminou. Revise a validade antes de enviar." },
};

export async function POST(req: Request,
  context: { params: Promise<{ tenantId: string; budgetId: string }> }) {
  try {
    const actor = await requireRequestUser(req), { tenantId, budgetId } = await context.params;
    const membership = await assertTenantAccess(actor.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantCapability(membership, "manage_commercial");
    if (!await hasCertifiedCommercialOsExecution(tenantId)) {
      return NextResponse.json({ error: "O novo motor comercial ainda não está certificado para esta empresa.",
        code: "commercial_os_not_exclusive_executor" }, { status: 409 });
    }
    const body = await req.json() as { expectedRevision?: unknown };
    if (typeof body.expectedRevision !== "string") {
      return NextResponse.json({ error: "Atualize a proposta antes de enviar.",
        code: "invalid_proposal_delivery_revision" }, { status: 400 });
    }
    const approval = await approveProposalDelivery({ tenantId, proposalId: budgetId,
      expectedRevision: body.expectedRevision, reviewerId: actor.uid,
      reviewerName: actor.name || actor.email || actor.uid });
    const delivery = await runProposalDeliveryJob({ jobId: approval.jobId });
    return NextResponse.json({ ok: true, approval, delivery });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    if (error instanceof Error && known[error.message]) {
      const item = known[error.message];
      return NextResponse.json({ error: item.message, code: error.message }, { status: item.status });
    }
    console.error("Erro ao aprovar e enviar proposta:", error);
    return NextResponse.json({ error: "Não foi possível aprovar e enviar a proposta." }, { status: 500 });
  }
}
