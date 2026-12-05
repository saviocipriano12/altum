"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { signOut } from "firebase/auth";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { authedFetch } from "@/app/lib/authed-fetch";
import { auth } from "@/firebaseConfig";
import { CLIENT_MCP_CONSENT_PATH, clientLoginHref } from "@/lib/client-access";
import { confirmedCallback, consentError, consentIssuer, declinedCallback, readConsentRequest } from "@/lib/mcp/consent-request";
import { describeScope, MCP_WRITE_SCOPES, type Scope } from "@/lib/mcp/scope-catalog";
import access from "@/app/cliente/components/client-access.module.css";
import styles from "./consent.module.css";

type DecisionKind = "approved" | "declined" | "uncertain";
type Decision = { kind: DecisionKind; url?: string; expiresAt?: number };
type Problem = { message: string; restart?: boolean; signIn?: boolean };

const returnWindow = 10 * 60_000;

function existingDecision(key: string) {
  try {
    const value = sessionStorage.getItem(key);
    if (value === "approved" || value === "declined" || value === "uncertain") return value;
  } catch {
    // The current screen can still keep the decision in memory.
  }
  return null;
}

function rememberDecision(key: string, kind?: DecisionKind) {
  if (!key) return;
  try {
    if (kind) sessionStorage.setItem(key, kind);
    else sessionStorage.removeItem(key);
  } catch {
    // The current screen can still keep the decision in memory.
  }
}

export default function ClienteMcpAuthorizePage() {
  const search = useSearchParams();
  const query = search.toString();
  return <ConsentPage key={query} query={query} />;
}

function ConsentPage({ query }: { query: string }) {
  const router = useRouter();
  const { tenant, hasCapability } = useClienteTenant();
  const heading = useRef<HTMLHeadingElement>(null);
  const operation = useRef(false);
  const decisionKey = useRef("");
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [returnExpired, setReturnExpired] = useState(false);
  const [issuer, setIssuer] = useState("");
  const { request, target, issue } = readConsentRequest(new URLSearchParams(query));
  const tenantId = tenant?.tenantId;
  const requestedTenantId = request?.data.tenantId;
  const companyMatches = !requestedTenantId || requestedTenantId === tenantId;
  const canAuthorize = Boolean(tenantId && companyMatches && hasCapability("manage_settings"));
  const requestPath = CLIENT_MCP_CONSENT_PATH + (query ? "?" + query : "");
  const signIn = clientLoginHref(requestPath, requestedTenantId);
  const settings = "/cliente/painel/configuracoes/mcp?" + new URLSearchParams({
    ...(tenantId && { tenantId }), secao: "connections",
  });

  useEffect(() => {
    let current = true;

    async function recover() {
      try {
        if (query && window.crypto.subtle) {
          const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(query));
          if (!current) return;
          decisionKey.current = "cyprian.mcp-consent." + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
          const remembered = existingDecision(decisionKey.current);
          if (remembered) setDecision({ kind: remembered });
        }
      } catch {
        // The browser can continue without restoring a prior decision.
      } finally {
        if (current) setReady(true);
      }
    }

    void recover();
    return () => { current = false; };
  }, [query]);

  useEffect(() => {
    if (!decision) return;
    heading.current?.focus({ preventScroll: false });
    if (!decision.expiresAt) return;
    const wait = Math.max(0, decision.expiresAt - Date.now());
    const timer = window.setTimeout(() => setReturnExpired(true), wait);
    return () => window.clearTimeout(timer);
  }, [decision]);

  const preparingDecline = Boolean(decision?.kind === "declined" && target && !issuer);

  useEffect(() => {
    if (!preparingDecline) return;
    const scope = new AbortController();
    async function prepareReturn() {
      let next = window.location.origin;
      try {
        const response = await fetch("/.well-known/oauth-authorization-server", {
          cache: "no-store", signal: AbortSignal.any([scope.signal, AbortSignal.timeout(4_000)]),
        });
        if (response.ok) next = consentIssuer((await response.json()).issuer) || next;
      } catch {
        // The current origin is the fallback for deployments without separate discovery metadata.
      }
      if (!scope.signal.aborted) setIssuer(next);
    }
    void prepareReturn();
    return () => scope.abort();
  }, [preparingDecline]);

  function finish(value: Decision) {
    rememberDecision(decisionKey.current, value.kind);
    setProblem(null);
    setDecision(value);
  }

  async function authorize() {
    if (!request || !tenantId || !canAuthorize || !ready || operation.current || decision || problem?.restart) return;
    if (!tenant || auth.currentUser?.uid !== tenant.userId) {
      setProblem({ message: "A conta atual mudou. Entre novamente para revisar o pedido.", signIn: true });
      return;
    }
    operation.current = true;
    setPending(true);
    setProblem(null);
    rememberDecision(decisionKey.current, "uncertain");
    const startedAt = Date.now();

    try {
      const response = await authedFetch("/api/mcp/oauth/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(18_000),
        body: JSON.stringify({ ...request.data, tenantId, scope: [
          ...request.scopes, ...(request.offline ? ["offline_access"] : []),
        ].join(" ") }),
      });
      const payload = await response.json().catch(() => null) as { ok?: boolean; code?: string; redirectTo?: string } | null;

      if (!response.ok) {
        if ([400, 401, 403, 404, 410, 422].includes(response.status)) {
          rememberDecision(decisionKey.current);
          setProblem(consentError(response.status, payload?.code));
        } else {
          finish({ kind: "uncertain" });
        }
        return;
      }
      if (payload?.ok !== true) {
        finish({ kind: "uncertain" });
        return;
      }
      const url = confirmedCallback(payload.redirectTo, request);
      finish({ kind: "approved", ...(url && { url, expiresAt: startedAt + returnWindow }) });
    } catch {
      finish({ kind: "uncertain" });
    } finally {
      operation.current = false;
      setPending(false);
    }
  }

  function decline() {
    if (!ready || operation.current || decision) return;
    finish({ kind: "declined" });
  }

  async function changeAccount() {
    if (operation.current || switching) return;
    setSwitching(true);
    try {
      await signOut(auth);
      router.replace(signIn);
    } catch {
      setProblem({ message: "A troca de conta falhou. Tente novamente." });
      setSwitching(false);
    }
  }

  const actionScopes = request?.scopes.filter(scope => MCP_WRITE_SCOPES.includes(scope)) || [];
  const readingScopes = request?.scopes.filter(scope => !MCP_WRITE_SCOPES.includes(scope)) || [];
  const userEmail = tenant?.userEmail || auth.currentUser?.email;
  const userName = tenant?.userName || auth.currentUser?.displayName;
  const title = decision?.kind === "approved" ? "Permissões aprovadas"
    : decision?.kind === "declined" ? "Pedido recusado"
    : decision?.kind === "uncertain" ? "Autorização sem confirmação" : "Autorizar aplicativo";
  const inactive = pending || switching || !ready;
  const deniedUrl = decision?.kind === "declined" && target && issuer ? declinedCallback(target, issuer) : null;
  const returnUrl = decision?.kind === "approved" && !returnExpired ? decision.url : deniedUrl;

  return <main className={access.shell} data-altum-surface="auth">
    <header className={access.toolbar}>
      <Link href="/cliente/painel" className={access.brand}><ShieldCheck size={21} aria-hidden="true" /> Cyprian</Link>
      <ClienteHelp />
    </header>
    <div className={styles.content}>
      <section className={styles.surface} aria-labelledby="mcp-consent-heading">
        <header className={styles.intro}>
          <h1 id="mcp-consent-heading" ref={heading} tabIndex={-1}>{title}</h1>
          {decision ? <p>
            {decision.kind === "approved" ? returnUrl ? "Volte ao aplicativo para concluir a conexão."
              : "Confira a conexão no aplicativo. Se ele pedir outra autorização, inicie um novo pedido por lá."
              : decision.kind === "declined" ? "Este pedido foi recusado. Autorizações anteriores continuam como estavam."
              : "A Cyprian ficou sem resposta sobre o pedido. Confira o aplicativo de origem antes de iniciar outra conexão."}
          </p> : null}
        </header>

        <dl className={styles.summary}>
          <div><dt>Aplicativo</dt><dd>{target?.clientName || "Aplicativo não identificado"}</dd>
            {target?.audience ? <dd className={styles.secondary}>{target.audience}</dd> : null}
          </div>
          <div><dt>Empresa</dt><dd>{tenant && companyMatches ? tenant.tenantName || "Empresa selecionada" : "Empresa do pedido indisponível"}</dd></div>
          <div><dt>Conta conectada</dt><dd>{userName || userEmail || "Sua conta Cyprian"}</dd>
            {userName && userEmail ? <dd className={styles.secondary}>{userEmail}</dd> : null}
            {!decision ? <dd><button type="button" className={styles.textAction} disabled={inactive}
              onClick={() => void changeAccount()}>{switching ? "Trocando conta…" : "Trocar conta"}</button></dd> : null}
          </div>
        </dl>

        {!decision && !canAuthorize ? <p className={styles.message}>
          {tenant && companyMatches ? "Peça a quem administra esta empresa para revisar e autorizar o aplicativo."
            : "Este pedido aponta para uma empresa que a conta atual não pode acessar. Troque de conta ou confirme a empresa no aplicativo."}
        </p> : null}
        {!decision && issue ? <p role="alert" className={styles.message}>
          {issue === "scope" ? "O pedido contém permissões inválidas. Inicie uma nova conexão no aplicativo."
            : "O pedido está incompleto ou é inválido. Volte ao aplicativo para iniciar uma nova conexão."}
        </p> : null}

        {!decision && request && canAuthorize ? <section className={styles.permissions} aria-labelledby="mcp-permissions-heading">
          <h2 id="mcp-permissions-heading">Permissões solicitadas</h2>
          <PermissionList title="Consultas" scopes={readingScopes} />
          {actionScopes.length ? <PermissionList title="Ações" scopes={actionScopes} /> : null}
          {actionScopes.length ? <p className={styles.secondary}>As ações seguem a política da empresa e o acesso da sua conta.</p> : null}
          {request.offline ? <p className={styles.secondary}>O aplicativo solicita manter a conexão ativa para poder renovar o acesso.</p> : null}
        </section> : null}

        {problem ? <p role="alert" className={styles.message}>{problem.message}</p> : null}

        {decision ? <div className={styles.resultActions}>
          {preparingDecline ? <p role="status" className={styles.secondary}>Preparando o retorno ao aplicativo…</p> : null}
          {returnUrl ? <a className={styles.primary} href={returnUrl} referrerPolicy="no-referrer"
            onClick={event => {
              if (decision.kind === "approved" && decision.expiresAt && Date.now() >= decision.expiresAt) {
                event.preventDefault();
                setReturnExpired(true);
              }
            }}>Voltar ao aplicativo <ArrowUpRight size={16} aria-hidden="true" /></a> : null}
          {tenantId && hasCapability("manage_settings")
            ? <Link href={settings} className={styles.secondaryAction}>Ver conexões da empresa</Link>
            : <Link href="/cliente/painel" className={styles.secondaryAction}>Voltar à Cyprian</Link>}
        </div> : <div className={styles.actions}>
          <button type="button" className={styles.secondaryAction} onClick={decline} disabled={inactive}>Recusar</button>
          <button type="button" className={styles.primary}
            disabled={inactive || !request || !canAuthorize || problem?.restart || problem?.signIn}
            onClick={() => void authorize()}>{pending ? "Verificando…" : "Autorizar aplicativo"}</button>
          {problem?.signIn ? <button type="button" className={styles.textAction} disabled={switching}
            onClick={() => void changeAccount()}>Entrar novamente</button> : null}
          {pending ? <span className="sr-only" role="status">Aguardando a confirmação da Cyprian.</span> : null}
        </div>}
        {!decision && tenantId && hasCapability("manage_settings") ? <footer className={styles.footer}>
          <Link href={settings} className={styles.textAction}>Ver conexões da empresa</Link>
        </footer> : null}
      </section>
    </div>
  </main>;
}

function PermissionList({ title, scopes }: { title: string; scopes: Scope[] }) {
  return <div className={styles.permissionGroup}>
    <h3>{title}</h3>
    <ul>{scopes.map(scope => <li key={scope}>{describeScope(scope)}</li>)}</ul>
  </div>;
}
