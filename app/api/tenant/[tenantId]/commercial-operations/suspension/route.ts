import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { commercialOsActivationRefs, suspendCommercialOsExecution } from "@/lib/server/commercial-os/activation-readiness";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";

type Context = { params: Promise<{ tenantId: string }> };

async function authorizedScope(req: Request, context: Context) {
  const user = await requireRequestUser(req);
  const { tenantId } = await context.params;
  const membership = await assertTenantAccess(user.uid, tenantId);
  assertTenantCapability(membership, "manage_ai");
  return { tenantId: membership.tenantId, userId: user.uid };
}

function errorResponse(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message, code: error.code },
      { status: error instanceof RouteAuthError ? error.status : 403 });
  }
  if (error instanceof Error && error.message === "invalid_commercial_os_suspension") {
    return NextResponse.json({ error: "Informe a autorização atual e o motivo da suspensão." }, { status: 400 });
  }
  if (error instanceof Error && ["stale_commercial_os_certificate", "commercial_os_suspension_id_conflict"].includes(error.message)) {
    return NextResponse.json({ error: "A autorização mudou. Atualize o status antes de continuar.", code: error.message },
      { status: 409 });
  }
  console.error("Falha ao processar a suspensão da IA:", error);
  return NextResponse.json({ error: "Não foi possível consultar ou suspender a IA." }, { status: 500 });
}

export async function GET(req: Request, context: Context) {
  try {
    const { tenantId } = await authorizedScope(req, context);
    const activation = (await commercialOsActivationRefs(adminDb, tenantId).headRef.get()).data();
    const status = activation?.tenantId === tenantId ? activation.status : null;
    return NextResponse.json({ status,
      certificateId: status === "active" ? activation?.certificateId ?? null : null },
    { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}

export async function POST(req: Request, context: Context) {
  try {
    const { tenantId, userId } = await authorizedScope(req, context);
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (typeof body?.suspensionId !== "string" || typeof body.expectedCertificateId !== "string" ||
        typeof body.reason !== "string") throw new Error("invalid_commercial_os_suspension");
    const result = await suspendCommercialOsExecution({ tenantId, requestedBy: userId,
      suspensionId: body.suspensionId.trim(), expectedCertificateId: body.expectedCertificateId.trim(),
      reason: body.reason.trim() });
    return NextResponse.json(result);
  } catch (error) { return errorResponse(error); }
}
