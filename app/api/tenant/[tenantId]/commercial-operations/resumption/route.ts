import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import {
  certifyAndEnableCommercialOs, type CommercialOsReadinessBlocker,
} from "@/lib/server/commercial-os/activation-readiness";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const readinessMessages: Record<CommercialOsReadinessBlocker["code"], string> = {
  runtime_disabled: "A Cyprian precisa liberar a execução da IA neste ambiente.",
  model_unavailable: "A Cyprian precisa configurar o serviço de IA neste ambiente.",
  plan_not_active: "Publique o plano de atendimento da empresa.",
  entry_assignment_missing: "Escolha quem recebe os novos atendimentos no plano.",
  entry_assignment_invalid: "Revise a permissão de quem recebe os novos atendimentos.",
  agent_missing: "Atribua um colaborador de IA a uma função no plano.",
  human_handoff_missing: "Cadastre uma pessoa ativa para receber os atendimentos transferidos.",
  human_assignment_unavailable: "Revise os responsáveis do plano e as permissões para responder conversas.",
  channel_not_operational: "Verifique a conexão do WhatsApp e confirme que ele pode enviar e receber mensagens.",
  whatsapp_connection_unverified: "Em Canais, atualize o status do WhatsApp por QR e confira se ele está vinculado à Cyprian.",
  knowledge_source_unavailable: "Revise as fontes de conhecimento selecionadas no plano.",
  offer_source_unavailable: "Revise as ofertas selecionadas no plano.",
  offer_source_missing: "Vincule uma base de produtos, imóveis ou serviços ao plano.",
  offer_next_step_unavailable: "Revise os responsáveis e links usados depois da consulta a uma oferta.",
  catalog_connection_unavailable: "Conecte a loja Shopify usada no atendimento.",
  catalog_connection_ambiguous: "Verifique qual loja Shopify deve fornecer o catálogo do atendimento.",
};

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 &&
    value === value.trim() && !value.includes("/");
}

const changed = "A pausa ou o plano de atendimento mudou. Confira o estado atual e tente novamente.";

export async function POST(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    assertTenantCapability(membership, "manage_ai");
    await assertTenantModule(membership.tenantId, "ai");
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!validId(body?.activationId) || !validId(body.expectedSuspensionId) ||
        typeof body.expectedPlanRevision !== "number" || !Number.isSafeInteger(body.expectedPlanRevision) ||
        body.expectedPlanRevision < 1) {
      return NextResponse.json({ error: "Confira a pausa e o plano de atendimento antes de reativar." }, { status: 400 });
    }
    const result = await certifyAndEnableCommercialOs({ tenantId: membership.tenantId, requestedBy: user.uid,
      activationId: body.activationId, expectedSuspensionId: body.expectedSuspensionId,
      expectedPlanRevision: body.expectedPlanRevision });
    if (result.status === "blocked") {
      return NextResponse.json({ error: "A IA continua pausada. Resolva estas pendências para reativar.",
        blockers: [...new Set(result.report.blockers.map(({ code }) => readinessMessages[code]))] }, { status: 422 });
    }
    if (!result.certificateId) return NextResponse.json({ error: changed }, { status: 409 });
    return NextResponse.json({ status: "active", certificateId: result.certificateId });
  } catch (error) {
    if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code },
        { status: error instanceof RouteAuthError ? error.status : 403 });
    }
    if (error instanceof Error && ["stale_commercial_os_suspension", "stale_plan_revision",
      "active_plan_missing", "activation_id_conflict"].includes(error.message)) {
      return NextResponse.json({ error: changed }, { status: 409 });
    }
    console.error("Falha ao processar a reativação da IA:", error);
    return NextResponse.json({ error: "Não foi possível confirmar a reativação da IA." }, { status: 500 });
  }
}
