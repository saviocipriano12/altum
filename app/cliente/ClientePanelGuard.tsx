"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { onAuthStateChanged, type User } from "firebase/auth";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { auth } from "@/firebaseConfig";
import { ClienteAppOpening } from "@/app/cliente/components/cliente-app-opening";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientAccessShell } from "@/app/cliente/components/client-access-shell";
import accessStyles from "@/app/cliente/components/client-access.module.css";
import { fetchInboxJson } from "@/lib/inbox-request";
import {
  getTenantModuleForClientPath,
  TENANT_MODULE_CATALOG,
  type TenantEntitlementsSnapshot,
  type TenantLimitId,
  type TenantModuleId,
} from "@/lib/tenant-entitlements";
import { billingDashboardHref, getClientBillingRedirect } from "@/lib/client-billing-redirect";
import { CLIENT_MCP_CONSENT_PATH, clientLoginHref, clientVerificationHref } from "@/lib/client-access";
import { getClientRouteAccessRule } from "@/lib/client-route-access";
import { retainProposalDraftsForUser } from "@/lib/proposal-create-draft";
import { forgetActiveWorkspace, readActiveWorkspace, workspaceAccessRecoveryHref, workspaceChooserHref, writeActiveWorkspace } from "@/lib/client-workspaces";

type TenantSession = {
  userId: string;
  tenantId: string;
  tenantName?: string;
  companyTimeZone?: string;
  tenantRole?: string;
  capabilities?: string[];
  entitlements?: TenantEntitlementsSnapshot;
  clientId?: string;
  clientName?: string;
  userName?: string;
  userEmail?: string;
  billingStatus?: string;
  billingProvider?: string | null;
  platformPlan?: string | null;
  pendingPlan?: string | null;
  trialEndsAt?: string | null;
  billingBlockAt?: string | null;
  accessEndsAt?: string | null;
  cancelAtPeriodEnd?: boolean;
  subscriptionId?: string | null;
};

type MeResponse = {
  portalUser?: {
    name?: string;
    email?: string;
    tenantId?: string;
    tenantName?: string;
    companyTimeZone?: string;
    tenantRole?: string;
    clientId?: string;
    clientName?: string;
    capabilities?: string[];
    entitlements?: TenantEntitlementsSnapshot;
  };
  error?: string;
  code?: string;
  tenantId?: string;
  billing?: {
    status?: string;
    provider?: string | null;
    planId?: string | null;
    pendingPlanId?: string | null;
    trialEndsAt?: string | null;
    blockAt?: string | null;
    accessEndsAt?: string | null;
    cancelAtPeriodEnd?: boolean;
    subscriptionId?: string | null;
  };
};

const PUBLIC_CLIENT_ROUTES = new Set([
  "/cliente/login",
  "/cliente/assinatura",
  "/cliente/empresas",
  "/cliente/verificar-email",
  "/cliente/esqueci-senha",
  "/cliente/redefinir-senha",
  "/cliente/acao-email",
]);

type AccessFailure = "authentication" | "connection" | "workspace" | "blocked";
const SESSION_REFRESH_MS = 60_000;
let cachedTenantSession: TenantSession | null = null;
let verifiedTenantAt = 0;

function clearTenantSession() {
  cachedTenantSession = null;
  verifiedTenantAt = 0;
}

function matchingTenantSession(userId: string | undefined, tenantHint: string) {
  return cachedTenantSession && cachedTenantSession.userId === userId &&
    (!tenantHint || tenantHint === cachedTenantSession.tenantId) ? cachedTenantSession : null;
}

const ClienteTenantContext = createContext<{
  tenant: TenantSession | null;
  hasCapability: (capability: string) => boolean;
  hasModule: (moduleId: TenantModuleId) => boolean;
  getLimit: (limitId: TenantLimitId) => number;
}>({
  tenant: null,
  hasCapability: () => false,
  hasModule: () => false,
  getLimit: () => 0,
});

export function useClienteTenant() {
  return useContext(ClienteTenantContext);
}

export function useClienteCapability(capability: string) {
  const { hasCapability } = useClienteTenant();
  return hasCapability(capability);
}

export default function ClientePanelGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedTenantId = String(searchParams.get("tenantId") || "").trim();
  const [tenant, setTenant] = useState<TenantSession | null>(() => {
    const uid = auth.currentUser?.uid;
    return matchingTenantSession(uid, requestedTenantId || (uid ? readActiveWorkspace(uid) : ""));
  });
  const [loading, setLoading] = useState(() => !tenant);
  const [loadError, setLoadError] = useState<AccessFailure | null>(null);
  const [consentWorkspaceUnavailable, setConsentWorkspaceUnavailable] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const currentQuery = searchParams.toString();
  const isPublicClientRoute = PUBLIC_CLIENT_ROUTES.has(pathname);
  const isConsent = pathname === CLIENT_MCP_CONSENT_PATH;

  const buildClienteLoginHref = useCallback(() => {
    const hash = typeof window === "undefined" ? "" : window.location.hash;
    const nextPath = pathname + (currentQuery ? `?${currentQuery}` : "") + hash;
    return clientLoginHref(nextPath, requestedTenantId);
  }, [currentQuery, pathname, requestedTenantId]);
  const loginHrefRef = useRef(buildClienteLoginHref());

  useEffect(() => {
    loginHrefRef.current = buildClienteLoginHref();
  }, [buildClienteLoginHref]);

  useEffect(() => {
    if (isPublicClientRoute) {
      setLoading(false);
      return;
    }

    let active = true;
    let request: AbortController | null = null;
    let authResolved = false;
    let lastFailure: AccessFailure | null = null;
    const authTimer = window.setTimeout(() => {
      if (active && !authResolved) {
        setTenant(null);
        setLoadError("authentication");
        setLoading(false);
      }
    }, 12_000);
    const currentHint = (user: User) => requestedTenantId || readActiveWorkspace(user.uid);
    const currentPath = () => window.location.pathname + window.location.search + window.location.hash;

    function discardSession() {
      clearTenantSession();
      setTenant(null);
    }

    function fail(kind: AccessFailure) {
      discardSession();
      lastFailure = kind;
      setLoadError(kind);
    }

    async function confirmAccess(user: User, background: boolean) {
      request?.abort();
      const run = new AbortController();
      request = run;
      const isCurrent = () => active && request === run && !run.signal.aborted && auth.currentUser?.uid === user.uid;
      const tenantHint = currentHint(user);
      if (!background) {
        setLoading(true);
        setLoadError(null);
        setConsentWorkspaceUnavailable(false);
      }
      try {
        const endpoint = tenantHint
          ? `/api/client-portal/me?tenantId=${encodeURIComponent(tenantHint)}`
          : "/api/client-portal/me";
        const { response, payload } = await fetchInboxJson<MeResponse>(signal =>
          authedFetch(endpoint, { signal: AbortSignal.any([signal, run.signal]), cache: "no-store" }), 20_000);
        if (!isCurrent()) return;

        if (tenantHint && payload.tenantId && payload.tenantId !== tenantHint) {
          if (isConsent) {
            setTenant(null);
            setConsentWorkspaceUnavailable(true);
          } else {
            fail("workspace");
          }
          return;
        }
        const billingHref = getClientBillingRedirect(payload, response.status, currentPath());
        if (billingHref) {
          if (isConsent) {
            setTenant(null);
            setConsentWorkspaceUnavailable(true);
          } else {
            discardSession();
            router.replace(billingHref);
          }
          return;
        }
        if (response.status === 403 && payload.code === "email_not_verified") {
          discardSession();
          router.replace(clientVerificationHref(currentPath(), tenantHint));
          return;
        }
        const returnedTenant = payload.portalUser?.tenantId;
        const differentCompany = Boolean(tenantHint && returnedTenant !== tenantHint);
        if (isConsent && (response.status === 403 || (response.ok && differentCompany))) {
          setTenant(null);
          setConsentWorkspaceUnavailable(true);
          return;
        }
        if (!response.ok) {
          if (response.status >= 500 && background) {
            lastFailure = "connection";
            return;
          }
          const recoveryHref = workspaceAccessRecoveryHref(response.status, payload.code, tenantHint);
          if (recoveryHref) {
            discardSession();
            if (tenantHint) forgetActiveWorkspace(user.uid, tenantHint);
            router.replace(recoveryHref);
          } else if (response.status === 401) {
            discardSession();
            router.replace(clientLoginHref(currentPath(), tenantHint, "session-expired"));
          } else {
            fail(response.status === 403 ? "blocked" : "connection");
          }
          return;
        }
        const portalUser = payload.portalUser;
        if (!portalUser?.tenantId || differentCompany) {
          fail("workspace");
          return;
        }

        const nextTenant: TenantSession = {
          userId: user.uid,
          tenantId: portalUser.tenantId,
          tenantName: portalUser.tenantName,
          companyTimeZone: portalUser.companyTimeZone,
          tenantRole: portalUser.tenantRole,
          capabilities: portalUser.capabilities || [],
          entitlements: portalUser.entitlements,
          clientId: portalUser.clientId,
          clientName: portalUser.clientName,
          userName: portalUser.name,
          userEmail: portalUser.email,
          billingStatus: payload.billing?.status,
          billingProvider: payload.billing?.provider,
          platformPlan: payload.billing?.planId,
          pendingPlan: payload.billing?.pendingPlanId,
          trialEndsAt: payload.billing?.trialEndsAt,
          billingBlockAt: payload.billing?.blockAt,
          accessEndsAt: payload.billing?.accessEndsAt,
          cancelAtPeriodEnd: payload.billing?.cancelAtPeriodEnd,
          subscriptionId: payload.billing?.subscriptionId,
        };

        lastFailure = null;
        if (!isConsent) {
          cachedTenantSession = nextTenant;
          verifiedTenantAt = Date.now();
          writeActiveWorkspace(user.uid, nextTenant.tenantId);
        }
        setTenant(nextTenant);
      } catch {
        if (!isCurrent()) return;
        if (background) lastFailure = "connection";
        else fail("connection");
      } finally {
        if (isCurrent()) {
          request = null;
          setLoading(false);
        }
      }
    }

    const unsub = onAuthStateChanged(auth, user => {
      if (!active) return;
      try { retainProposalDraftsForUser(sessionStorage, user?.uid); }
      catch { /* Restricted storage should not interrupt authentication. */ }
      authResolved = true;
      window.clearTimeout(authTimer);
      request?.abort();
      request = null;
      if (!user) {
        discardSession();
        setLoading(false);
        router.replace(loginHrefRef.current);
        return;
      }

      const previous = !isConsent && retryCount === 0 ? matchingTenantSession(user.uid, currentHint(user)) : null;
      if (previous) {
        setTenant(previous);
        setLoadError(null);
        setLoading(false);
        if (Date.now() - verifiedTenantAt >= SESSION_REFRESH_MS) void confirmAccess(user, true);
      } else {
        setTenant(null);
        void confirmAccess(user, false);
      }
    });

    function refreshOnResume() {
      const user = auth.currentUser;
      if (!user || !authResolved || request || isConsent || document.visibilityState !== "visible" || navigator.onLine === false) return;
      const previous = matchingTenantSession(user.uid, currentHint(user));
      if (previous && Date.now() - verifiedTenantAt >= SESSION_REFRESH_MS) void confirmAccess(user, true);
      else if (!previous && lastFailure === "connection") void confirmAccess(user, false);
    }
    document.addEventListener("visibilitychange", refreshOnResume);
    window.addEventListener("online", refreshOnResume);
    return () => {
      active = false;
      window.clearTimeout(authTimer);
      request?.abort();
      unsub();
      document.removeEventListener("visibilitychange", refreshOnResume);
      window.removeEventListener("online", refreshOnResume);
    };
  }, [isConsent, isPublicClientRoute, requestedTenantId, retryCount, router]);

  function retryAccess() {
    setLoading(true);
    setLoadError(null);
    setRetryCount(value => value + 1);
  }

  if (isPublicClientRoute) return <>{children}</>;
  if (isConsent && consentWorkspaceUnavailable && !loading && auth.currentUser) return <>{children}</>;

  if (loadError) {
    const messages: Record<AccessFailure, [string, string]> = {
      authentication: ["Sua sessão está demorando para abrir", "Tente novamente ou volte ao login para continuar."],
      connection: ["Não foi possível abrir sua conta", "Confira a conexão e tente novamente. Ao voltar ao login, a Cyprian lembra onde você estava."],
      workspace: ["Não foi possível confirmar esta empresa", "Tente novamente ou escolha a empresa em que você quer trabalhar."],
      blocked: ["Acesso à conta indisponível", "Confirme se entrou com o e-mail do convite ou peça a quem administra a empresa para revisar seu acesso."],
    };
    const [title, description] = messages[loadError];
    return <ClientAccessShell title={title} description={description}>
      <div className={accessStyles.stack}>
        {loadError !== "blocked" && <button type="button" onClick={retryAccess} className={accessStyles.primary}>Tentar novamente</button>}
        {loadError === "workspace" && <Link href={workspaceChooserHref()} className={accessStyles.secondary}>Escolher empresa</Link>}
        <Link href={buildClienteLoginHref()} className={accessStyles.secondary}>Voltar ao login</Link>
      </div>
    </ClientAccessShell>;
  }

  if (loading || !tenant || tenant.userId !== auth.currentUser?.uid ||
    (requestedTenantId && tenant.tenantId !== requestedTenantId)) {
    return <ClienteAppOpening />;
  }

  const requiredModule = getTenantModuleForClientPath(pathname);
  const moduleAvailable = !requiredModule || Boolean(tenant.entitlements?.modules?.[requiredModule]);
  const routeAccessRule = getClientRouteAccessRule(pathname);
  const deniedRoute = routeAccessRule && !tenant.capabilities?.includes(routeAccessRule.capability) ? routeAccessRule : null;
  if (!moduleAvailable || deniedRoute) {
    const moduleDefinition = TENANT_MODULE_CATALOG.find(item => item.id === requiredModule);
    const title = !moduleAvailable ? "Recurso fora do plano" : deniedRoute?.title || "Acesso restrito";
    const description = !moduleAvailable
      ? `${moduleDefinition?.label || "Este recurso"} precisa ser habilitado no plano de ${tenant.tenantName || "sua empresa"}.`
      : deniedRoute?.description;

    return <ClientAccessShell title={title} description={description}>
      <div className={accessStyles.stack}>
        <Link href={billingDashboardHref(null, tenant.tenantId)} className={accessStyles.primary}>Voltar ao início</Link>
        {moduleAvailable && deniedRoute?.offerAccountLink && (
          <Link href={`/cliente/painel/conta?${new URLSearchParams({ tenantId: tenant.tenantId })}`}
            className={accessStyles.secondary}>Minha conta</Link>
        )}
        <button type="button" onClick={retryAccess} className={accessStyles.secondary}>Conferir acesso</button>
      </div>
    </ClientAccessShell>;
  }

  return (
    <ClienteTenantContext.Provider
      value={{
        tenant,
        hasCapability: (capability: string) => Boolean((tenant.capabilities || []).includes(capability)),
        hasModule: (moduleId: TenantModuleId) => Boolean(tenant.entitlements?.modules?.[moduleId]),
        getLimit: (limitId: TenantLimitId) => Number(tenant.entitlements?.limits?.[limitId] || 0),
      }}
    >
      <div key={JSON.stringify([tenant.userId, tenant.tenantId])} data-tenant-id={tenant.tenantId}>{children}</div>
    </ClienteTenantContext.Provider>
  );
}
