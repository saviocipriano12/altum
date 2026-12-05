import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { certifyAndEnableCommercialOs } from "@/lib/server/commercial-os/activation-readiness";
import { commercialSetupRequest, getCommercialSetupState, saveCommercialSetup } from "@/lib/server/commercial-os/setup";
import { configureHandoffDestination } from "@/lib/server/commercial-os/handoff-destination";

type Context = { params: Promise<{ tenantId: string }> };

async function authorize(req: Request, context: Context) {
  const user = await requireRequestUser(req);
  const { tenantId } = await context.params;
  const membership = await assertTenantAccess(user.uid, tenantId);
  assertTenantCapability(membership, "manage_ai");
  await assertTenantModule(membership.tenantId, "ai");
  return { tenantId: membership.tenantId, userId: user.uid };
}

const noStore = { headers: { "Cache-Control": "no-store" } };

function failed(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message, code: error.code },
      { status: error instanceof RouteAuthError ? error.status : 403, ...noStore });
  }
  const code = error instanceof Error ? error.message : "";
  if (["stale_draft_revision", "stale_plan_revision", "activation_id_conflict",
    "plan_version_conflict", "commercial_os_already_activated", "stale_handoff_destination"].includes(code)) {
    return NextResponse.json({ error: "O plano mudou. Atualize os dados antes de continuar.", code }, { status: 409, ...noStore });
  }
  const known: Record<string, string> = {
    source_unavailable: "Uma fonte selecionada ficou indisponível. Atualize a lista e revise as fontes.",
    entry_assignment_missing: "Escolha uma pessoa para iniciar os atendimentos.",
    human_assignment_unavailable: "Selecione uma pessoa ativa com permissão para responder conversas.",
    duplicate_knowledge_source: "Selecione cada fonte de conhecimento uma vez.",
    duplicate_offer_source: "Selecione cada oferta uma vez.",
    invalid_offer_next_steps: "Revise as próximas ações de cada oferta.",
    activation_evidence_incomplete: "A revisão ficou incompleta. A Cyprian precisa conferir os cadastros da operação.",
    invalid_handoff_phone: "Informe o WhatsApp com país e DDD, por exemplo +55 31 90000-0000.",
    handoff_channel_unavailable: "Selecione um WhatsApp compartilhado por QR com número diferente do vendedor.",
  };
  if (known[code]) return NextResponse.json({ error: known[code], code }, { status: 422, ...noStore });
  console.error("Falha no plano comercial:", error);
  return NextResponse.json({ error: "Não foi possível carregar ou alterar o plano. Tente novamente." }, { status: 500, ...noStore });
}

export async function GET(req: Request, context: Context) {
  try {
    const { tenantId } = await authorize(req, context);
    return NextResponse.json(await getCommercialSetupState(tenantId), noStore);
  } catch (error) { return failed(error); }
}

export async function POST(req: Request, context: Context) {
  try {
    const { tenantId, userId } = await authorize(req, context);
    const parsed = commercialSetupRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Revise os dados e termine as perguntas com ponto de interrogação." },
      { status: 400, ...noStore });
    const input = parsed.data;
    if (input.action === "handoff_notification") {
      return NextResponse.json(await configureHandoffDestination({ tenantId, actorId: userId,
        revision: input.revision, destination: input.destination }), noStore);
    }
    if (input.action === "save") {
      const result = await saveCommercialSetup(tenantId, userId, input);
      return NextResponse.json({ status: result.status, draftRevision: result.revision, versionId: result.plan.versionId }, noStore);
    }
    if (input.activeRevision === 0 && input.draftRevision === undefined) return failed(new Error("stale_plan_revision"));
    const result = await certifyAndEnableCommercialOs({ tenantId, requestedBy: userId, activationId: input.activationId,
      expectedPlanRevision: input.activeRevision + (input.draftRevision === undefined ? 0 : 1),
      firstActivation: { versionId: input.versionId, draftRevision: input.draftRevision } });
    if (result.status === "blocked") return NextResponse.json({
      error: "Resolva as pendências antes de ativar o plano.", review: { ready: false, blockers: result.report.blockers },
    }, { status: 422, ...noStore });
    if (!result.certificateId) return failed(new Error("commercial_os_already_activated"));
    return NextResponse.json({ status: "active", versionId: result.report.planVersionId, activeRevision: result.report.planRevision }, noStore);
  } catch (error) { return failed(error); }
}
