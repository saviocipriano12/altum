import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { commitManualFinanceMutation, FinanceMutationConflict, processFinancePaidOccurrence } from "@/lib/server/crm/finance-paid-occurrence";
import { processFinanceStageTransition } from "@/lib/server/crm/finance-stage-transition";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertAssignedCommercialRecordAccess, assertLeadCommercialAccess } from "@/lib/server/commercial-access";

type Body = {
  status?: string;
  expectedStatus?: string;
  dataPagamento?: string | null;
  meioPagamento?: string | null;
  descricao?: string;
  categoria?: string;
};

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ tenantId: string; financeId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, financeId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantCapability(membership, "manage_commercial");

    const ref = adminDb.collection("financeiro").doc(financeId);
    const snap = await ref.get();
    if (!snap.exists) {
      return NextResponse.json({ error: "Lancamento nao encontrado." }, { status: 404 });
    }

    const current = snap.data() as Record<string, unknown>;
    if (String(current.tenantId || "") !== tenantId) {
      return NextResponse.json({ error: "Lancamento fora do tenant informado." }, { status: 403 });
    }
    if (current.leadId != null && typeof current.leadId !== "string") {
      throw new TenantAccessError("finance_lead_invalid", "Vinculo comercial do lancamento invalido.");
    }
    const accessLeadId = clean(current.leadId, 160);
    if (accessLeadId) await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId: accessLeadId });
    else assertAssignedCommercialRecordAccess(membership, user.uid, { assignedTo: resolveCommercialAssigneeId(current) });

    const body = (await req.json()) as Body;
    if (body.expectedStatus !== undefined && body.expectedStatus !== clean(current.status, 50)) {
      return NextResponse.json({ error: "O lançamento mudou. Confira a situação atual antes de alterar.", code: "FINANCE_MUTATION_CONFLICT" }, { status: 409 });
    }
    const patch: Record<string, unknown> = {
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: user.uid,
      updatedByName: user.name,
    };
    const changes: string[] = [];

    const status = clean(body.status, 50);
    if (body.status !== undefined && status && status !== clean(current.status, 50)) {
      patch.status = status;
      if (status === "pago" && !clean(body.dataPagamento || current.dataPagamento, 40)) {
        patch.dataPagamento = new Date().toISOString().slice(0, 10);
      }
      changes.push(`status: ${status}`);
    }

    const dataPagamento = clean(body.dataPagamento, 40);
    if (body.dataPagamento !== undefined && dataPagamento !== clean(current.dataPagamento, 40)) {
      patch.dataPagamento = dataPagamento || null;
      changes.push("data de pagamento atualizada");
    }

    const meioPagamento = clean(body.meioPagamento, 60);
    if (body.meioPagamento !== undefined && meioPagamento !== clean(current.meioPagamento, 60)) {
      patch.meioPagamento = meioPagamento || null;
      changes.push("meio de pagamento atualizado");
    }

    const descricao = clean(body.descricao, 180);
    if (body.descricao !== undefined && descricao !== clean(current.descricao, 180)) {
      patch.descricao = descricao;
      changes.push("descricao atualizada");
    }

    const categoria = clean(body.categoria, 120);
    if (body.categoria !== undefined && categoria !== clean(current.categoria, 120)) {
      patch.categoria = categoria;
      changes.push("categoria atualizada");
    }

    if (changes.length === 0) {
      return NextResponse.json({ ok: true, tenantId, financeId, unchanged: true });
    }

    const mutation = await commitManualFinanceMutation({ tenantId, financeId, expectedVersion: snap.updateTime!, patch, changes,
      actorId: user.uid, actorName: user.name });
    if (mutation.financeStageTransitionId) await processFinanceStageTransition(mutation.financeStageTransitionId, tenantId);
    if (mutation.financePaidOccurrenceId) await processFinancePaidOccurrence(mutation.financePaidOccurrenceId, tenantId);

    return NextResponse.json({ ok: true, tenantId, financeId });
  } catch (error) {
    if (error instanceof FinanceMutationConflict) return NextResponse.json({ error: error.message, code: "FINANCE_MUTATION_CONFLICT" }, { status: 409 });
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao atualizar financeiro do tenant:", error);
    return NextResponse.json({ error: "Falha ao atualizar lancamento." }, { status: 500 });
  }
}

