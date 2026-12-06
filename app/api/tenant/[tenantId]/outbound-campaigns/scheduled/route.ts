import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { listScheduledCampaignRuns } from "@/lib/server/campaign-run-results";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const user = await requireRequestUser(request);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "marketing");
    assertTenantCapability(membership, "manage_automations");

    return NextResponse.json({ tenantId, items: await listScheduledCampaignRuns(tenantId) }, { headers });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: "Seu perfil não tem acesso aos agendamentos desta empresa." }, { status: 403, headers });
    }
    console.error("Falha ao consultar agendamentos de WhatsApp:", error);
    return NextResponse.json({ error: "Não foi possível consultar os agendamentos. Tente novamente." }, { status: 500, headers });
  }
}
