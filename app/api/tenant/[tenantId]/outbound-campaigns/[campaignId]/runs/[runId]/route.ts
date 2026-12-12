import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { getCampaignRunResults } from "@/lib/server/campaign-run-results";
import { prepareCampaignRecovery } from "@/lib/server/outbound-campaigns";
import { CampaignRecoveryError, CampaignRunCancellationError, cancelScheduledCampaignRun } from "@/lib/server/campaign-run-admission";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { hasTenantModule } from "@/lib/tenant-entitlements";

export async function GET(request: Request, context: { params: Promise<{ tenantId: string; campaignId: string; runId: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const user = await requireRequestUser(request);
    const scope = await context.params;
    const membership = await assertTenantAccess(user.uid, scope.tenantId);
    const entitlements = await assertTenantModule(scope.tenantId, "marketing");
    assertTenantCapability(membership, "manage_automations");

    const result = await getCampaignRunResults(scope, {
      responseViewer: hasTenantModule(entitlements, "inbox") ? membership : undefined,
    });
    if (!result) return NextResponse.json({ error: "Envio não encontrado." }, { status: 404, headers });
    return NextResponse.json(result, { headers });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: "Seu perfil não tem acesso aos destinatários desta campanha." }, { status: 403, headers });
    }
    console.error("Falha ao consultar destinatários do disparo", error);
    return NextResponse.json({ error: "Não foi possível consultar os destinatários." }, { status: 500, headers });
  }
}

export async function POST(request: Request, context: { params: Promise<{ tenantId: string; campaignId: string; runId: string }> }) {
  try {
    const user = await requireRequestUser(request);
    const scope = await context.params;
    const membership = await assertTenantAccess(user.uid, scope.tenantId);
    await assertTenantModule(scope.tenantId, "marketing");
    assertTenantCapability(membership, "manage_automations");
    const draft = await prepareCampaignRecovery({ ...scope, actor: { id: user.uid, name: user.name } });
    return NextResponse.json({ ...scope, draft });
  } catch (error) {
    if (error instanceof CampaignRecoveryError || error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: "Seu perfil não pode preparar a recuperação desta campanha." }, { status: 403 });
    }
    console.error("Falha ao preparar a recuperação do disparo", error);
    return NextResponse.json({ error: "Não foi possível preparar a recuperação." }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string; campaignId: string; runId: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const user = await requireRequestUser(request);
    const scope = await context.params;
    const membership = await assertTenantAccess(user.uid, scope.tenantId);
    await assertTenantModule(scope.tenantId, "marketing");
    assertTenantCapability(membership, "manage_automations");
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || !("action" in body) || body.action !== "cancel_scheduled") {
      return NextResponse.json({ error: "Ação inválida." }, { status: 400, headers });
    }
    return NextResponse.json(await cancelScheduledCampaignRun({ ...scope, actor: { id: user.uid, name: user.name } }), { headers });
  } catch (error) {
    if (error instanceof CampaignRunCancellationError || error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: "Seu perfil não pode cancelar este agendamento." }, { status: 403, headers });
    }
    console.error("Falha ao cancelar agendamento de disparo:", error);
    return NextResponse.json({ error: "Não foi possível confirmar o cancelamento. Atualize o resultado antes de tentar novamente." }, { status: 500, headers });
  }
}
