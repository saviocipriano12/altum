import { getTenantBillingAccessDenial } from "@/lib/tenant-billing-access";
import { DecodedIdToken } from "firebase-admin/auth";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import {
  TenantAccessError,
  assertTenantAccess,
  getDefaultTenantMembershipForUser,
  getTenantMembershipForUser,
  getTenantCapabilities,
  getTenantSettings,
  isTenantBillingBlocked,
  readTenantSnapshot,
  type TenantCapability,
} from "@/lib/server/tenant";
import { getTenantEntitlements } from "@/lib/server/tenant-entitlements";
import type { TenantEntitlementsSnapshot } from "@/lib/tenant-entitlements";
import { resolveCompanyTimeZone } from "@/lib/company-time-zone";

export type PortalUserStatus = "active" | "blocked";
export type PortalTenantRole =
  | "agency_owner"
  | "agency_admin"
  | "agency_agent"
  | "client_owner"
  | "client_admin"
  | "client_agent"
  | "client_viewer"
  | "client";

export type PortalUserDoc = {
  uid: string;
  email: string;
  name?: string;
  clientId?: string;
  tenantId?: string;
  clientName?: string;
  tenantName?: string;
  role?: PortalTenantRole;
  status: PortalUserStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
};

export type PortalRequestUser = {
  uid: string;
  email: string;
  name: string;
  tenantId: string;
  tenantName: string;
  companyTimeZone: string;
  tenantRole: PortalTenantRole;
  clientId: string;
  clientName: string;
  status: PortalUserStatus;
  capabilities: TenantCapability[];
  entitlements: TenantEntitlementsSnapshot;
  token: DecodedIdToken;
};

export class PortalAuthError extends Error {
  status: number;
  code: string;
  tenantId?: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!authHeader) return null;

  const [scheme, token] = authHeader.split(" ");
  if (!scheme || !token || scheme.toLowerCase() !== "bearer") return null;
  return token;
}

function normalizeStatus(value: unknown): PortalUserStatus {
  return value === "blocked" ? "blocked" : "active";
}

function isResourceExhausted(error: unknown) {
  if (typeof error !== "object" || !error) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code || "") : "";
  const details = "details" in error ? String((error as { details?: unknown }).details || "") : "";
  const message = "message" in error ? String((error as { message?: unknown }).message || "") : "";
  return code === "8" || details.includes("Quota exceeded") || message.includes("RESOURCE_EXHAUSTED");
}

function quotaExceededError() {
  return new PortalAuthError(
    429,
    "firebase_quota_exceeded",
    "A cota do Firebase/Firestore foi excedida. Aguarde a liberacao da cota ou ative billing no Firebase."
  );
}

function normalizePortalRole(value: unknown): PortalTenantRole {
  if (
    value === "agency_owner" ||
    value === "agency_admin" ||
    value === "agency_agent" ||
    value === "client_owner" ||
    value === "client_admin" ||
    value === "client_agent" ||
    value === "client_viewer" ||
    value === "client"
  ) {
    return value;
  }
  return "client_viewer";
}

export function isPortalRole(value: unknown): value is PortalTenantRole {
  return (
    value === "agency_owner" ||
    value === "agency_admin" ||
    value === "agency_agent" ||
    value === "client_owner" ||
    value === "client_admin" ||
    value === "client_agent" ||
    value === "client_viewer" ||
    value === "client"
  );
}

async function buildPortalUserFromMembershipUnchecked(
  decoded: DecodedIdToken,
  membership: Awaited<ReturnType<typeof getDefaultTenantMembershipForUser>>,
  personalName: string | undefined,
  readTenant: typeof readTenantSnapshot,
) {
  if (!membership) return null;
  if (membership.status !== "active") {
    throw new PortalAuthError(403, "blocked_portal_user", "Usuario do portal bloqueado.");
  }

  if (!isPortalRole(membership.role)) {
    throw new PortalAuthError(403, "forbidden_portal_role", "Perfil sem acesso ao painel do cliente.");
  }

  const tenantSnap = await readTenant(membership.tenantId).catch((error) => {
    if (isResourceExhausted(error)) throw quotaExceededError();
    throw error;
  });
  const tenantData = tenantSnap.exists ? (tenantSnap.data() as Record<string, unknown>) : {};
  if (tenantData.signupSource === "self_service" && !decoded.email_verified) {
    throw new PortalAuthError(403, "email_not_verified", "Confirme seu e-mail antes de acessar a plataforma.");
  }
  const billingDenial = getTenantBillingAccessDenial(tenantData);
  if (billingDenial) throw new PortalAuthError(billingDenial.status, billingDenial.code, billingDenial.message);
  const [settings, entitlements] = await Promise.all([
    getTenantSettings(membership.tenantId).catch((error) => {
      console.warn("Falha ao carregar configuracoes do tenant no portal:", membership.tenantId, error);
      return null;
    }),
    getTenantEntitlements(membership.tenantId),
  ]);

  const tenantName =
    (typeof settings?.name === "string" ? settings.name : "") ||
    (typeof tenantData.name === "string" ? String(tenantData.name) : "") ||
    "Cliente";

  return {
    uid: decoded.uid,
    email: decoded.email || "",
    name: personalName || decoded.name || "Cliente",
    tenantId: membership.tenantId,
    tenantName,
    companyTimeZone: resolveCompanyTimeZone(settings?.timezone),
    tenantRole: normalizePortalRole(membership.role),
    clientId: membership.tenantId,
    clientName: tenantName,
    status: "active" as const,
    capabilities: getTenantCapabilities(membership),
    entitlements,
    token: decoded,
  };
}

async function buildPortalUserFromMembership(
  decoded: DecodedIdToken,
  membership: Awaited<ReturnType<typeof getDefaultTenantMembershipForUser>>,
  personalName: string | undefined,
  readTenant: typeof readTenantSnapshot,
) {
  try { return await buildPortalUserFromMembershipUnchecked(decoded, membership, personalName, readTenant); }
  catch (error) {
    if (error instanceof PortalAuthError) error.tenantId = membership?.tenantId;
    throw error;
  }
}

export async function requirePortalIdentity(req: Request) {
  const token = getBearerToken(req);
  if (!token) {
    throw new PortalAuthError(401, "missing_token", "Token de autenticacao ausente.");
  }

  let decoded: DecodedIdToken;
  try {
    try {
      decoded = await adminAuth.verifyIdToken(token, true);
    } catch (error: unknown) {
      const code =
        typeof error === "object" && error && "code" in error
          ? String((error as { code?: unknown }).code || "")
          : "";
      const message =
        typeof error === "object" && error && "message" in error
          ? String((error as { message?: unknown }).message || "")
          : "";

      const allowCredentialFallback =
        code === "app/invalid-credential" ||
        code === "auth/insufficient-permission" ||
        message.includes("Credential implementation provided") ||
        message.includes("insufficient permission") ||
        message.includes("Failed to determine service account");

      if (!allowCredentialFallback) {
        throw error;
      }

      decoded = await adminAuth.verifyIdToken(token);
    }
  } catch {
    throw new PortalAuthError(401, "invalid_token", "Token de autenticacao invalido.");
  }

  // O bloqueio global prevalece sobre membership e compatibilidade legada.
  // Ausencia de perfil global conserva o contrato legado; nao cria autoridade.
  const globalUserSnap = await adminDb.collection("users").doc(decoded.uid).get().catch((error) => {
    if (isResourceExhausted(error)) throw quotaExceededError();
    throw error;
  });
  if (globalUserSnap.exists && normalizeStatus(globalUserSnap.data()?.status) !== "active") {
    throw new PortalAuthError(403, "blocked_portal_user", "Usuario do portal bloqueado.");
  }
  const savedName = globalUserSnap.get("clientProfileName");
  const personalName = typeof savedName === "string" ? savedName : undefined;
  return { decoded, personalName };
}

function createPortalTenantReader(): typeof readTenantSnapshot {
  const snapshots = new Map<string, ReturnType<typeof readTenantSnapshot>>();
  return tenantId => {
    const snapshot = snapshots.get(tenantId) ?? readTenantSnapshot(tenantId);
    snapshots.set(tenantId, snapshot);
    return snapshot;
  };
}

type PortalRequestOptions = { tenantId?: string };

export function requirePortalRequestUser(req: Request, options?: PortalRequestOptions): Promise<PortalRequestUser> {
  return resolvePortalRequestUser(req, options, createPortalTenantReader());
}

export async function requirePortalRequestContext(req: Request, options?: PortalRequestOptions) {
  const readTenant = createPortalTenantReader();
  const portalUser = await resolvePortalRequestUser(req, options, readTenant);
  const tenantData = (await readTenant(portalUser.tenantId)).data() ?? {};
  return { portalUser, tenantData };
}

async function resolvePortalRequestUser(
  req: Request,
  options: PortalRequestOptions | undefined,
  readTenant: typeof readTenantSnapshot,
): Promise<PortalRequestUser> {
  const { decoded, personalName } = await requirePortalIdentity(req);
  const requestedTenantId = String(options?.tenantId || "").trim();
  if (requestedTenantId.length > 180 || requestedTenantId.includes("/")) {
    throw new PortalAuthError(403, "portal_user_not_found", "Acesso a esta empresa não encontrado.");
  }
  if (requestedTenantId) {
    try {
      // A abertura "como Altum" usa um tenant específico. assertTenantAccess
      // inclui administradores globais da agência, sem exigir que o admin tenha
      // um vínculo individual gravado para cada cliente.
      const requestedMembership = await assertTenantAccess(decoded.uid, requestedTenantId, readTenant);
      const requestedPortalUser = await buildPortalUserFromMembership(decoded, requestedMembership, personalName, readTenant);
      if (requestedPortalUser) {
        return requestedPortalUser;
      }
    } catch (error) {
      if (isResourceExhausted(error)) throw quotaExceededError();
      if (error instanceof TenantAccessError && error.code === "tenant_billing_blocked") {
        // The access check already established the relationship with this tenant.
        const tenant = (await readTenant(requestedTenantId)).data() ?? {};
        if (tenant.signupSource === "self_service" && !decoded.email_verified) {
          throw new PortalAuthError(403, "email_not_verified", "Confirme seu e-mail antes de acessar a plataforma.");
        }
        const denial = getTenantBillingAccessDenial(tenant);
        const portalError = new PortalAuthError(denial?.status ?? 403, denial?.code ?? "tenant_billing_blocked",
          denial?.message ?? "Confira a situação da assinatura antes de entrar nesta empresa.");
        portalError.tenantId = requestedTenantId;
        throw portalError;
      }
      // Usuários sem vínculo explícito seguem para a compatibilidade do portal
      // legado, preservando a abertura para clientes cadastrados antes do tenant.
      if (!(error instanceof TenantAccessError) || error.code !== "tenant_access_denied") throw error;
      const explicitMembership = await getTenantMembershipForUser(decoded.uid, requestedTenantId);
      if (explicitMembership && explicitMembership.status !== "active") {
        throw new PortalAuthError(403, "workspace_membership_blocked", "Seu acesso a esta empresa está indisponível.");
      }
    }
  }

  const membership = requestedTenantId ? null : await getDefaultTenantMembershipForUser(decoded.uid).catch((error) => {
    if (isResourceExhausted(error)) throw quotaExceededError();
    throw error;
  });
  if (membership) {
    const portalUser = await buildPortalUserFromMembership(decoded, membership, personalName, readTenant);
    if (portalUser) return portalUser;
  }

  const portalRef = adminDb.collection("client_portal_users").doc(decoded.uid);
  const portalSnap = await portalRef.get().catch((error) => {
    if (isResourceExhausted(error)) throw quotaExceededError();
    throw error;
  });
  if (!portalSnap.exists) {
    throw new PortalAuthError(403, "portal_user_not_found", "Acesso ao portal nao encontrado.");
  }

  const portalData = portalSnap.data() as Partial<PortalUserDoc>;
  const status = normalizeStatus(portalData.status);
  if (status !== "active") {
    throw new PortalAuthError(403, "blocked_portal_user", "Usuario do portal bloqueado.");
  }

  const tenantId = String(portalData.tenantId || portalData.clientId || "").trim();
  if (!tenantId) {
    throw new PortalAuthError(403, "portal_tenant_missing", "Tenant do portal nao configurado.");
  }
  if (requestedTenantId && tenantId !== requestedTenantId) {
    throw new PortalAuthError(403, "portal_user_not_found", "Acesso a esta empresa nao encontrado.");
  }
  if (!requestedTenantId) {
    const explicitMembership = await getTenantMembershipForUser(decoded.uid, tenantId);
    if (explicitMembership && explicitMembership.status !== "active") {
      throw new PortalAuthError(403, "workspace_membership_blocked", "Seu acesso a esta empresa está indisponível.");
    }
  }

  const billingBlocked = await isTenantBillingBlocked(tenantId, readTenant).catch((error) => {
    if (isResourceExhausted(error)) throw quotaExceededError();
    throw error;
  });
  if (billingBlocked) {
    const error = new PortalAuthError(403, "tenant_billing_blocked", "Acesso ao portal pausado por pendencia financeira.");
    error.tenantId = tenantId;
    throw error;
  }
  const [entitlements, settings] = await Promise.all([
    getTenantEntitlements(tenantId),
    getTenantSettings(tenantId),
  ]);

  return {
    uid: decoded.uid,
    email: (decoded.email_verified ? decoded.email : "") || portalData.email || decoded.email || "",
    name: personalName || portalData.name || decoded.name || "Cliente",
    tenantId,
    tenantName: portalData.tenantName || portalData.clientName || "Cliente",
    companyTimeZone: resolveCompanyTimeZone(settings?.timezone),
    tenantRole: normalizePortalRole(portalData.role),
    clientId: String(portalData.clientId || tenantId),
    clientName: portalData.clientName || portalData.tenantName || "Cliente",
    status,
    capabilities: getTenantCapabilities({
      role: normalizePortalRole(portalData.role),
      status,
      capabilities: [],
    }),
    entitlements,
    token: decoded,
  };
}
