import { adminDb } from "@/app/lib/server/firebase-admin";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";

export async function resolveCaptureFormOwner(tenantId: string, configuredUserId: string) {
  if (!configuredUserId || configuredUserId.includes("/")) return null;

  const member = await adminDb.collection("tenant_users").doc(`${tenantId}_${configuredUserId}`).get();
  const data = member.data();
  if (!data || data.tenantId !== tenantId || data.userId !== configuredUserId || data.status !== "active") return null;
  if (!["client_owner", "client_admin", "client_agent"].includes(data.role)) return null;

  const capabilities = getTenantCapabilities({
    role: data.role as TenantMembership["role"],
    status: "active",
    capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
    capabilitiesConfigured: Object.hasOwn(data, "capabilities"),
  });
  if (!capabilities.includes("edit_leads")) return null;

  const user = await adminDb.collection("users").doc(configuredUserId).get();
  if (!user.exists || user.get("status") === "blocked" || user.get("status") === "inactive") return null;
  const name = [user.get("name"), data.name].find((value) => typeof value === "string" && value.trim());
  const channels = (Array.isArray(data.allowedChannels) ? data.allowedChannels : String(data.allowedChannels || "").split(","))
    .map((value) => typeof value === "string" ? value.trim().toLowerCase() : "")
    .filter(Boolean);
  return {
    userId: configuredUserId,
    name: typeof name === "string" ? name.trim().slice(0, 140) : "Usuário",
    canRespondInSiteChat: capabilities.includes("respond_inbox") && (channels.length === 0 || channels.includes("site_chat")),
  };
}
