"use client";

import Link from "next/link";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { ArrowLeft, Building2, ChevronRight, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { authedFetch } from "@/app/lib/authed-fetch";
import { auth } from "@/firebaseConfig";
import { clientVerificationHref } from "@/lib/client-access";
import { workspaceChooserHref, workspaceReturnHref } from "@/lib/client-workspaces";
import styles from "./workspaces.module.css";

type Workspace = {
  id: string;
  name: string;
  role: string;
  access: "available" | "billing" | "verify_email";
  billingReason: string | null;
  canManageBilling: boolean;
};
type State = { kind: "loading" | "signed_out" } | { kind: "error"; message: string } | { kind: "ready"; companies: Workspace[] };
const roleLabels: Partial<Record<string, string>> = {
  client_owner: "Responsável pela empresa", client_admin: "Administrador",
  client_agent: "Atendente", client_viewer: "Somente leitura",
};

function openWorkspace(company: Workspace) {
  if (company.access === "verify_email") {
    const pendingWorkspace = `/cliente/painel?tenantId=${encodeURIComponent(company.id)}`;
    return { label: "Confirmar e-mail", href: clientVerificationHref(pendingWorkspace, company.id) };
  }
  if (company.access === "billing") {
    if (!company.canManageBilling) return null;
    const query = new URLSearchParams({ tenantId: company.id });
    if (company.billingReason) query.set("reason", company.billingReason);
    return { label: "Ver faturamento", href: `/cliente/assinatura?${query}` };
  }
  return { label: "Abrir empresa", href: `/cliente/painel?tenantId=${encodeURIComponent(company.id)}` };
}

export default function EmpresasPage() {
  const query = useSearchParams();
  const current = query.get("atual");
  const back = workspaceReturnHref(query.get("voltar"), current);
  const accessUnavailable = query.get("acesso") === "indisponivel";
  const chooserHref = workspaceChooserHref(current, back);
  const loginHref = `/cliente/login?${new URLSearchParams({ next: chooserHref })}`;
  const [state, setState] = useState<State>({ kind: "loading" });
  const [search, setSearch] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [exitError, setExitError] = useState("");

  useEffect(() => {
    let request: AbortController | null = null;
    let observing = true;
    const unsubscribe = onAuthStateChanged(auth, async user => {
      if (!observing) return;
      request?.abort();
      if (!user) {
        setState({ kind: "signed_out" });
        return;
      }
      const currentRequest = new AbortController();
      request = currentRequest;
      setState({ kind: "loading" });
      try {
        const response = await authedFetch("/api/client-portal/workspaces", {
          cache: "no-store", signal: AbortSignal.any([currentRequest.signal, AbortSignal.timeout(20_000)]),
        });
        if (currentRequest.signal.aborted || auth.currentUser?.uid !== user.uid) return;
        if (response.status === 401) {
          await signOut(auth);
          return;
        }
        const payload = await response.json() as { workspaces?: Workspace[]; code?: string };
        if (currentRequest.signal.aborted || auth.currentUser?.uid !== user.uid) return;
        if (!response.ok || !Array.isArray(payload.workspaces)) {
          setState({ kind: "error", message: payload.code === "blocked_portal_user"
            ? "Seu acesso à Cyprian está indisponível. Fale com o suporte se precisar de ajuda."
            : "Não foi possível consultar suas empresas. Tente novamente." });
          return;
        }
        setState({ kind: "ready", companies: payload.workspaces });
      } catch {
        if (!currentRequest.signal.aborted && auth.currentUser?.uid === user.uid) {
          setState({ kind: "error", message: "Não foi possível consultar suas empresas. Confira a conexão e tente novamente." });
        }
      }
    });
    return () => { observing = false; request?.abort(); unsubscribe(); };
  }, [attempt]);

  async function exitAccount() {
    try { await signOut(auth); window.location.assign(loginHref); }
    catch { setExitError("Não foi possível sair da conta. Tente novamente."); }
  }

  const companies = state.kind === "ready" ? state.companies : [];
  const searchTerm = search.trim().toLocaleLowerCase("pt-BR");
  const matching = companies
    .filter(company => company.name.toLocaleLowerCase("pt-BR").includes(searchTerm))
    .sort((a, b) => Number(b.id === current) - Number(a.id === current)
      || Number(b.access === "available") - Number(a.access === "available"));
  return (
    <main className={styles.page}>
      <div className={styles.toolbar}>
        {back ? <Link href={back} prefetch={false} className={styles.textAction}><ArrowLeft size={17} aria-hidden="true" /> Voltar</Link> : <span />}
        <div className={styles.actions}>
          {state.kind === "ready" || state.kind === "error" ? <button type="button" className={styles.textAction} onClick={() => void exitAccount()}>Sair da conta</button> : null}
          <ClienteHelp />
        </div>
      </div>
      <header className={styles.header}>
        <h1>Escolher empresa</h1>
        <p>Selecione a empresa em que você quer trabalhar.</p>
      </header>

      {exitError ? <p role="alert" className={styles.panel}>{exitError}</p> : null}
      {accessUnavailable && state.kind === "ready" ? <p role="status" className={styles.accessNotice}>
        Seu acesso à empresa solicitada está indisponível.
      </p> : null}
      {state.kind === "loading" ? <p role="status" className={styles.panel}>Carregando suas empresas…</p> : null}
      {state.kind === "signed_out" ? <div className={styles.panel}>
        <p>Entre na Cyprian para ver suas empresas.</p><Link href={loginHref} className={styles.primary}>Entrar na Cyprian</Link>
      </div> : null}
      {state.kind === "error" ? <div className={styles.panel}>
        <p role="alert">{state.message}</p><button type="button" className={styles.textAction} onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
      </div> : null}
      {state.kind === "ready" ? (
        companies.length ? <section className={styles.panel} aria-label="Suas empresas">
          {companies.length > 6 ? <label className={styles.search}>
            <Search size={16} aria-hidden="true" /><span className="sr-only">Buscar empresa</span>
            <input type="search" placeholder="Buscar empresa" value={search} onChange={event => setSearch(event.target.value)} />
          </label> : null}
          {matching.length ? <ul className={styles.list}>{matching.map(company => {
            const action = openWorkspace(company);
            return <li key={company.id} className={styles.company} data-current={company.id === current || undefined}>
              <span className={styles.icon}><Building2 size={18} aria-hidden="true" /></span>
              <div className={styles.identity}>
                <h2>{company.name}</h2>
                <p>{roleLabels[company.role] || "Membro da empresa"}{company.id === current ? " · Empresa atual" : ""}</p>
                {company.access === "billing" ? <p className={styles.attention}>{company.canManageBilling ? "Acesso operacional pausado" : "Acesso pausado. Fale com quem administra a assinatura."}</p> : null}
              </div>
              {action ? <Link href={action.href} prefetch={false} className={styles.companyAction} aria-label={`${action.label} · ${company.name}`}>
                {action.label} <ChevronRight size={17} aria-hidden="true" />
              </Link> : null}
            </li>;
          })}</ul> : <p role="status">Nenhuma empresa encontrada.</p>}
        </section> : <div className={styles.panel}>
          <p>Nenhuma empresa está disponível para esta conta.</p>
          <ClienteHelp label="Falar com suporte" />
        </div>
      ) : null}
    </main>
  );
}
