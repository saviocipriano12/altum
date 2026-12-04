import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isPortalRole, PortalAuthError, requirePortalIdentity } from "@/app/lib/server/portal-auth";
import { listTenantMembershipsForUser } from "@/lib/server/tenant";
import { getTenantBillingAccessDenial } from "@/lib/tenant-billing-access";

const noStore = { "Cache-Control": "private, no-store" };

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 180 && !id.includes("/");
}

function name(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 180) : "";
}

export async function GET(req: Request) {
  try {
    const { decoded } = await requirePortalIdentity(req);
    const [memberships, legacySnapshot] = await Promise.all([
      listTenantMembershipsForUser(decoded.uid),
      adminDb.collection("client_portal_users").doc(decoded.uid).get(),
    ]);
    const membershipsById = new Map<string, { role: string; default: boolean; legacyName?: string }>();
    const explicit = new Set<string>();
    for (const membership of memberships) {
      if (membership.userId !== decoded.uid || !validId(membership.tenantId)) continue;
      explicit.add(membership.tenantId);
      if (membership.status !== "active" || !isPortalRole(membership.role)) continue;
      membershipsById.set(membership.tenantId, { role: membership.role, default: membership.isDefault });
    }
    const legacy = legacySnapshot.data();
    const legacyKey = legacy?.tenantId || legacy?.clientId;
    const legacyId = typeof legacyKey === "string" ? legacyKey.trim() : "";
    if (legacy && legacy.status !== "blocked" && validId(legacyId) && !explicit.has(legacyId)) {
      membershipsById.set(legacyId, { role: "client_viewer", default: !membershipsById.size,
        legacyName: name(legacy.tenantName) || name(legacy.clientName) || "Minha empresa" });
    }
    const entries = [...membershipsById];
    if (!entries.length) return NextResponse.json({ workspaces: [] }, { headers: noStore });

    const [companies, settings] = await Promise.all([
      adminDb.getAll(...entries.map(([id]) => adminDb.collection("tenants").doc(id))),
      adminDb.getAll(...entries.map(([id]) => adminDb.collection("tenant_settings").doc(id))),
    ]);
    const workspaces = entries.flatMap(([id, membership], index) => {
      const company = companies[index].data();
      if (!company && !membership.legacyName) return [];
      const billing = getTenantBillingAccessDenial(company ?? {});
      return [{
        id,
        name: name(settings[index].get("name")) || name(company?.name) || membership.legacyName || "Minha empresa",
        role: membership.role,
        default: membership.default,
        access: company?.signupSource === "self_service" && !decoded.email_verified ? "verify_email"
          : billing ? "billing" : "available",
        billingReason: billing?.code ?? null,
        canManageBilling: membership.role === "client_owner" || membership.role === "client_admin",
      }];
    }).sort((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name, "pt-BR"));
    return NextResponse.json({ workspaces }, { headers: noStore });
  } catch (error) {
    if (error instanceof PortalAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: noStore });
    }
    console.error("Falha ao carregar as empresas do portal:", error);
    return NextResponse.json({ error: "Não foi possível consultar suas empresas." }, { status: 500, headers: noStore });
  }
}
