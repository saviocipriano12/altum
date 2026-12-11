import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { whatsappDeliveryCheck, WhatsAppDeliveryCheckError } from "@/lib/server/integrations/whatsapp-delivery-check";

type Scope = { params: Promise<{ tenantId: string; channelId: string }> };

async function authorize(req: Request, scope: Scope) {
  const [{ tenantId, channelId }, user] = await Promise.all([scope.params, requireRequestUser(req)]);
  if (!commercialRecordId(tenantId) || !commercialRecordId(channelId)) throw new WhatsAppDeliveryCheckError("Número inválido.", 400);
  const membership = await assertTenantAccess(user.uid, tenantId);
  assertTenantCapability(membership, "manage_channels");
  assertTenantCapability(membership, "respond_inbox");
  await Promise.all([assertTenantModule(tenantId, "whatsapp"), assertTenantModule(tenantId, "inbox")]);
  return { tenantId, channelId, membership, userId: user.uid };
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof WhatsAppDeliveryCheckError) return json({ error: error.message }, error.status);
  if (error instanceof TenantAccessError) return json({ error: error.message }, 403);
  console.error("WhatsApp delivery check failed", error instanceof Error ? error.name : "unknown_error");
  return json({ error: "Não foi possível consultar o teste. Tente novamente." }, 502);
}

export async function GET(req: Request, scope: Scope) {
  try {
    return json(await whatsappDeliveryCheck(await authorize(req, scope), "read"));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request, scope: Scope) {
  try {
    const context = await authorize(req, scope);
    const body = await req.json().catch(() => null);
    if (body?.action !== "start" && body?.action !== "check") throw new WhatsAppDeliveryCheckError("Ação inválida.", 400);
    return json(await whatsappDeliveryCheck(context, body.action));
  } catch (error) {
    return failure(error);
  }
}
