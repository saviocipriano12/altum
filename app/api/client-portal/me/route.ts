import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { PortalAuthError, requirePortalRequestUser } from "@/app/lib/server/portal-auth";
import { canManageClientBilling } from "@/lib/tenant-billing-access";

function cleanDocId(value: unknown, max = 180) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function timestampToIso(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "toDate" in value && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const tenantId = String(searchParams.get("tenantId") || "").trim();
    const portalUser = await requirePortalRequestUser(req, {
      tenantId: tenantId || undefined,
    });

    const tenantSnap = await adminDb.collection("tenants").doc(portalUser.tenantId).get();
    const tenantData = tenantSnap.data() || {};
    const canManageBilling = canManageClientBilling(portalUser.tenantRole);

    return NextResponse.json({
      ok: true,
      portalUser: {
        uid: portalUser.uid,
        email: portalUser.email,
        name: portalUser.name,
        tenantId: portalUser.tenantId,
        tenantName: portalUser.tenantName,
        companyTimeZone: portalUser.companyTimeZone,
        tenantRole: portalUser.tenantRole,
        clientId: portalUser.clientId,
        clientName: portalUser.clientName,
        capabilities: portalUser.capabilities,
        // Esta rota é somente leitura. A oferta efetiva já foi resolvida em
        // requirePortalRequestUser; abrir o painel nunca pode regravar ou
        // substituir a configuração comercial feita pelo admin.
        entitlements: portalUser.entitlements,
      },
      client: { id: portalUser.tenantId, tenantId: portalUser.tenantId, name: portalUser.tenantName },
      billing: {
        status: cleanDocId(tenantData.billingStatus, 40) || "active",
        trialEndsAt: timestampToIso(tenantData.trialEndsAt),
        blockAt: timestampToIso(tenantData.billingBlockAt),
        accessEndsAt: timestampToIso(tenantData.accessEndsAt),
        ...(canManageBilling ? {
          provider: cleanDocId(tenantData.billingProvider, 40) || null,
          planId: cleanDocId(tenantData.platformPlan, 80) || null,
          pendingPlanId: cleanDocId(tenantData.pendingPlan, 80) || null,
          cancelAtPeriodEnd: Boolean(tenantData.cancelAtPeriodEnd),
          subscriptionId: cleanDocId(tenantData.asaasSubscriptionId, 180) || null,
        } : {}),
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof PortalAuthError) {
      return NextResponse.json(
        { error: error.message, code: error.code, tenantId: error.tenantId },
        { status: error.status }
      );
    }
    console.error("Erro ao carregar dados do portal:", error);
    return NextResponse.json({ error: "Falha ao carregar dados do portal." }, { status: 500 });
  }
}
