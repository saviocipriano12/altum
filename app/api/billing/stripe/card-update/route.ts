import { NextResponse } from "next/server";
import { getTenantMembershipForUser } from "@/lib/server/tenant";
import { requireFirebaseUser, SelfServiceAuthError } from "@/lib/server/self-service-auth";
import { updateStripeSubscriptionCard, StripeCardUpdateError } from "@/lib/server/stripe-card-update";
import { canManageClientBilling } from "@/lib/tenant-billing-access";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: Request) {
  try {
    const actor = await requireFirebaseUser(req);
    const body = await req.json().catch(() => null);
    const tenantId = body?.tenantId;
    const action = body?.action;
    if (typeof tenantId !== "string" || !/^[A-Za-z0-9_-]{1,180}$/.test(tenantId) || (action !== "open" && action !== "sync") ||
        Object.keys(body).some(key => key !== "tenantId" && key !== "action")) {
      return NextResponse.json({ error: "Selecione uma empresa para continuar." }, { status: 400, headers });
    }
    const membership = await getTenantMembershipForUser(actor.uid, tenantId);
    if (membership?.status !== "active" || !canManageClientBilling(membership.role)) {
      return NextResponse.json({ error: "A troca está disponível para quem administra a assinatura." }, { status: 403, headers });
    }
    return NextResponse.json(await updateStripeSubscriptionCard(tenantId, action), { headers });
  } catch (error) {
    if (error instanceof SelfServiceAuthError || error instanceof StripeCardUpdateError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    return NextResponse.json({ error: "A Stripe não pôde ser consultada agora. Tente novamente." }, { status: 503, headers });
  }
}
