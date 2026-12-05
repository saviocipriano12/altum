"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronRight, Copy, RefreshCw } from "lucide-react";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { StateBadge } from "@/app/cliente/painel/components/ui";
import { authedFetch } from "@/app/lib/authed-fetch";
import { describeScope, MCP_WRITE_SCOPES } from "@/lib/mcp/scope-catalog";
import controls from "../canais/channels.module.css";
import styles from "./connections.module.css";
import {
  APPS, appAllowed, authorizedApp, hasAppRestriction, safeConnectionAddress,
  type AccessPolicy, type AssistantApp, type Connection, type ConnectionStatus, type WriteMode,
} from "./connection-model";

const MODES = [
  { id: "disabled", label: "Somente consulta", detail: "O aplicativo pode consultar os dados autorizados." },
  { id: "approval_required", label: "Aprovar antes", detail: "Ações sujeitas à política ficam para revisão antes da aplicação." },
  { id: "autonomous", label: "Permitir ações sem aprovação prévia", detail: "As ações contempladas pela política podem ser executadas dentro do acesso concedido." },
] as const;

class RequestError extends Error {
  constructor(readonly status: number) { super("Falha na consulta às conexões"); }
}

function date(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function connectionState(connection: Connection) {
  if (connection.status === "active") return { label: "Ativa", tone: "success" } as const;
  if (connection.status === "expired") return { label: "Acesso expirado", tone: "warning" } as const;
  return { label: "Encerrada", tone: "neutral" } as const;
}

function readyForRemote(status: ConnectionStatus | null) {
  return status?.capabilities?.remoteMcp === "ready_for_oauth_clients" && status.mcp.enabled;
}

function policyKey(policy: AccessPolicy) {
  return JSON.stringify([policy.enabled, policy.writeMode, policy.notes, [...policy.allowedClients].sort()]);
}

export function ConnectionWorkspace({ tenantId, view, onOpenConnect, onOpenConnections }: {
  tenantId: string;
  view: "connect" | "connections" | null;
  onOpenConnect: () => void;
  onOpenConnections: () => void;
}) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/mcp";
  const lifecycle = useRef<AbortController | null>(null);
  const pending = useRef<AbortSignal | null>(null);
  const guideHeading = useRef<HTMLHeadingElement>(null);
  const guideOpener = useRef<HTMLButtonElement | null>(null);
  const pickerHeading = useRef<HTMLHeadingElement>(null);
  const policyDetails = useRef<HTMLDetailsElement>(null);
  const revokeDialog = useRef<HTMLDialogElement>(null);
  const revokeOpener = useRef<HTMLButtonElement | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [editing, setEditing] = useState<{ original: string; value: AccessPolicy; restricted: boolean } | null>(null);
  const [policyConflict, setPolicyConflict] = useState(false);
  const [work, setWork] = useState<"read" | "check" | "save" | "revoke" | "">("read");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [stale, setStale] = useState(false);
  const [app, setApp] = useState<AssistantApp | null>(null);
  const [step, setStep] = useState<"address" | "confirm">("address");
  const [checked, setChecked] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [technicalCopyStatus, setTechnicalCopyStatus] = useState("");
  const [revocation, setRevocation] = useState<Connection | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const previouslyOpened = useRef(false);
  const open = Boolean(view);

  const read = useCallback(async (signal: AbortSignal) => {
    const response = await authedFetch(endpoint + "/status", {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
    });
    if (!response.ok) throw new RequestError(response.status);
    const next = await response.json() as ConnectionStatus;
    if (!next.ok || next.tenantId !== tenantId || !next.mcp || !Array.isArray(next.connections)) throw new Error("Invalid connection status");
    return next;
  }, [endpoint, tenantId]);

  const run = useCallback(async (signal: AbortSignal, action: typeof work, job: () => Promise<void>) => {
    if (signal.aborted || pending.current === signal) return;
    pending.current = signal;
    setWork(action);
    setProblem("");
    setNotice("");
    try {
      await job();
    } catch (caught) {
      if (!signal.aborted) {
        if (caught instanceof RequestError && [401, 403].includes(caught.status)) {
          setUnavailable(true);
          setStatus(null);
          setEditing(null);
          revokeDialog.current?.close();
        } else {
          setStale(true);
          setProblem(action === "revoke" ? "O encerramento ficou sem confirmação. Atualize a lista antes de repetir."
            : action === "save" ? "O salvamento ficou sem confirmação. Atualize a lista para conferir a política."
            : "Não foi possível consultar as conexões. Atualize para tentar novamente.");
        }
      }
    } finally {
      if (pending.current === signal) pending.current = null;
      if (!signal.aborted) setWork("");
    }
  }, []);

  const load = useCallback((signal: AbortSignal) => run(signal, "read", async () => {
    const next = await read(signal);
    if (signal.aborted) return;
    setStatus(next);
    setStale(false);
  }), [read, run]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    lifecycle.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load, open]);

  useEffect(() => {
    if (view !== "connect") return;
    if (app) {
      guideHeading.current?.focus({ preventScroll: true });
    } else if (previouslyOpened.current) {
      const focusTarget = guideOpener.current?.isConnected ? guideOpener.current : pickerHeading.current;
      focusTarget?.focus({ preventScroll: true });
    }
    previouslyOpened.current = Boolean(app);
  }, [app, step, view]);

  useEffect(() => {
    if (revocation && revokeDialog.current && !revokeDialog.current.open) revokeDialog.current.showModal();
  }, [revocation]);

  const address = safeConnectionAddress(status?.commands?.remoteServerUrl);
  const technical = safeConnectionAddress(status?.commands?.remoteServerUrl, true) ? status?.commands : null;
  const policy = editing?.value || status?.mcp;
  const restrictedApps = editing?.restricted ?? Boolean(policy && hasAppRestriction(policy));
  const emptyRestriction = restrictedApps && !policy?.allowedClients.length;
  const dirty = Boolean(editing && (policyKey(editing.value) !== editing.original || emptyRestriction));
  const usable = Boolean(readyForRemote(status) && address);
  const mayConnect = Boolean(!stale && usable && status && app && appAllowed(status.mcp, app.id));
  const connections = status?.connections || [];
  const displayed = showEnded ? connections : connections.filter(item => item.status !== "revoked");
  const matching = checked && app ? connections.filter(item => authorizedApp(item) === app.id) : [];
  const check = !checked ? null : matching.some(item => item.status === "active") ? "active"
    : matching.some(item => item.status === "expired") ? "expired" : matching.length ? "ended" : "waiting";

  function chooseApp(value: AssistantApp, trigger: HTMLButtonElement) {
    guideOpener.current = trigger;
    setStep("address");
    setChecked(false);
    setCopyStatus("");
    setApp(value);
  }

  async function copy(value: string, announce: (message: string) => void, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      announce(message);
    } catch {
      announce("A cópia automática falhou. Selecione o texto para copiar.");
    }
  }

  function checkApp() {
    const signal = lifecycle.current?.signal;
    if (!signal || !app) return;
    void run(signal, "check", async () => {
      const next = await read(signal);
      if (signal.aborted) return;
      setStatus(next);
      setStale(false);
      setChecked(true);
    });
  }

  function patchPolicy(patch: Partial<AccessPolicy>, restricted = restrictedApps) {
    if (!status || !policy) return;
    setEditing({ original: editing?.original || policyKey(status.mcp), value: { ...policy, ...patch }, restricted });
  }

  function savePolicy() {
    const signal = lifecycle.current?.signal;
    if (!signal || !editing || !dirty || emptyRestriction || policyConflict || stale) return;
    void run(signal, "save", async () => {
      const latest = await read(signal);
      if (signal.aborted) return;
      setStatus(latest);
      if (policyKey(latest.mcp) !== editing.original) {
        setPolicyConflict(true);
        setProblem("A política foi atualizada em outra sessão. Confira a versão salva antes de continuar.");
        return;
      }
      const response = await authedFetch(endpoint + "/status", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(editing.value),
        signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
      });
      if (!response.ok) throw new RequestError(response.status);
      const reply = await response.json() as Pick<ConnectionStatus, "ok" | "tenantId" | "mcp">;
      if (signal.aborted) return;
      if (!reply.ok || reply.tenantId !== tenantId || !reply.mcp) throw new Error("Policy confirmation is missing");
      setEditing(null);
      try {
        const confirmed = await read(signal);
        if (!signal.aborted) {
          setStatus(confirmed);
          setNotice("Política de acesso salva.");
        }
      } catch (caught) {
        if (signal.aborted) return;
        if (caught instanceof RequestError && [401, 403].includes(caught.status)) throw caught;
        setStatus({ ...latest, mcp: reply.mcp });
        setStale(true);
        setNotice("Política salva. Atualize a lista para conferir a disponibilidade.");
      }
    });
  }

  function revoke(connection: Connection) {
    const signal = lifecycle.current?.signal;
    if (!signal || stale || connection.status === "revoked") return;
    void run(signal, "revoke", async () => {
      try {
        const response = await authedFetch(endpoint + "/connections/" + encodeURIComponent(connection.id), {
          method: "DELETE", signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
        });
        if (!response.ok) throw new RequestError(response.status);
        const reply = await response.json() as { ok?: boolean; tenantId?: string; connectionId?: string };
        if (signal.aborted) return;
        if (!reply.ok || reply.tenantId !== tenantId || reply.connectionId !== connection.id) throw new Error("Revocation confirmation is missing");
        setStatus(previous => previous && ({ ...previous, connections: previous.connections.map(item => item.id === connection.id
          ? { ...item, status: "revoked" } : item) }));
        setNotice("A autorização selecionada foi encerrada.");
        setShowEnded(true);
      } finally {
        if (!signal.aborted) revokeDialog.current?.close();
      }
    });
  }

  if (!view) return null;

  if (unavailable) return <div className={controls.empty} role="alert">A consulta exige acesso de administração desta empresa.</div>;

  return <div className={styles.workspace}>
    <div className={styles.toolbar}>
      {status && !stale ? <StateBadge {...(usable ? { label: "Disponível para conectar", tone: "success" }
        : status.mcp.enabled ? { label: "Integração indisponível", tone: "warning" } : { label: "Conexões pausadas", tone: "neutral" })} /> : <span />}
      <button type="button" className={controls.secondary} disabled={Boolean(work)}
        onClick={() => { if (lifecycle.current) void load(lifecycle.current.signal); }}>
        <RefreshCw size={16} aria-hidden="true" /> {work === "read" ? "Consultando…" : "Atualizar"}
      </button>
    </div>
    {problem ? <p role="alert" className={controls.error}>{problem}</p> : null}
    {notice ? <p role="status" className={controls.notice}>{notice}</p> : null}
    {!status && work === "read" ? <p className={controls.empty} role="status">Consultando a configuração da empresa…</p> : null}

    {view === "connect" ? <>
      <div className={styles.guide} data-selected={Boolean(app) || undefined}>
        <section className={styles.appPicker} aria-labelledby="mcp-apps-title">
          <h2 id="mcp-apps-title" ref={pickerHeading} tabIndex={-1}>Escolha um aplicativo</h2>
          <ul className={styles.rows}>{APPS.map(item => (
            <li key={item.id}><button type="button" className={styles.row} aria-current={app?.id === item.id ? "true" : undefined}
              onClick={event => chooseApp(item, event.currentTarget)}>
              <span><strong>{item.name}</strong><small>{item.surface}</small></span>
              <ChevronRight size={17} aria-hidden="true" />
            </button></li>
          ))}</ul>
          <Link className={controls.textAction} href={"/cliente/painel/ia?" + new URLSearchParams({ tenantId })}>
            Abrir Assistente Cyprian <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        </section>
        {app ? <section className={styles.panel} aria-labelledby="mcp-app-guide-title">
          <button type="button" className={controls.textAction} onClick={() => setApp(null)}>
            <ArrowLeft size={16} aria-hidden="true" /> Voltar aos aplicativos
          </button>
          <h2 id="mcp-app-guide-title" ref={guideHeading} tabIndex={-1}>
            {step === "address" ? "Configurar " + app.name : "Conferir autorização"}
          </h2>
          {step === "address" ? <>
            <p className={styles.muted}>{app.surface}.</p>
            <ol className={styles.steps}>{app.steps.map(instruction => <li key={instruction}>{instruction}</li>)}</ol>
            {!mayConnect ? <div className={controls.empty}>
              <p>{stale || !status ? "Consulte a situação da empresa antes de conectar."
                : !status.mcp.enabled ? "As conexões estão pausadas para esta empresa."
                : !appAllowed(status.mcp, app.id) ? "Este aplicativo está fora da política de acesso da empresa."
                : "O endereço remoto está indisponível. A equipe de implantação pode conferir a configuração."}</p>
              {status && !stale && (!status.mcp.enabled || !appAllowed(status.mcp, app.id))
                ? <button type="button" className={controls.textAction} onClick={() => {
                  onOpenConnections();
                  window.requestAnimationFrame(() => { if (policyDetails.current) policyDetails.current.open = true; });
                }}>Revisar política de acesso</button>
                : status && !stale ? <ClienteHelp label="Falar com suporte" subject="Conexão com assistentes externos" /> : null}
            </div> : <>
              <Snippet label="Endereço da conexão" value={address} copyLabel="Copiar endereço"
                onCopy={() => void copy(address, setCopyStatus, "Endereço copiado.")} />
              <p role="status" className={styles.muted}>{copyStatus}</p>
              <button type="button" className={controls.primary} onClick={() => setStep("confirm")}>Ir para conferência</button>
            </>}
            {app.guide ? <a href={app.guide} target="_blank" rel="noreferrer" className={controls.textAction}>
              Ajuda de {app.name} <ArrowUpRight size={15} aria-hidden="true" />
            </a> : null}
          </> : <>
            <p>Inicie a autorização em {app.name}. Quando a Cyprian abrir, confira a empresa e as permissões apresentadas.</p>
            <p className={styles.muted}>Volte aqui depois de decidir no aplicativo. Sair deste guia deixa as autorizações existentes como estão.</p>
            <div className={styles.actions}>
              <button type="button" className={controls.primary} disabled={Boolean(work)} onClick={checkApp}>
                {work === "check" ? "Conferindo…" : "Conferir autorizações"}
              </button>
              <button type="button" className={controls.textAction} onClick={() => { setStep("address"); setChecked(false); }}>Rever o endereço</button>
            </div>
            {check && !stale ? <div role="status" className={controls.empty}>
              <p>{check === "active" ? "A Cyprian encontrou uma autorização ativa para este aplicativo."
                : check === "expired" ? "O acesso exibido expirou. Volte ao aplicativo e inicie uma nova conexão."
                : check === "ended" ? "A autorização encontrada está encerrada. Inicie uma nova conexão pelo aplicativo."
                : "Ainda não há uma autorização para este aplicativo. Se você cancelou, comece novamente nele. Se acabou de autorizar, tente conferir outra vez."}</p>
              {check !== "waiting" ? <button type="button" className={controls.textAction} onClick={onOpenConnections}>Ver conexões da empresa</button> : null}
            </div> : null}
          </>}
        </section> : null}
      </div>
      {status ? <details className={styles.disclosure}>
        <summary>Detalhes técnicos</summary>
        <div className={styles.disclosureBody}>
          <p className={styles.muted}>Para quem mantém o servidor ou configura uma integração local. Os exemplos usam caminhos fictícios.</p>
          <ul className={styles.diagnostics}>
            <li>Ambiente remoto {status.runtime?.routeEnabled ? "habilitado" : "indisponível"}</li>
            <li>Credencial do servidor {status.runtime?.contextSecretConfigured ? "configurada" : "pendente"}</li>
            <li>Integração local {status.runtime?.localReadEnabled ? "disponível para sua conta" : "indisponível para sua conta"}</li>
          </ul>
          <div className={styles.technical}>
            {[
              { label: "Demonstração com dados fictícios", value: status.commands?.demo },
              { label: "Codex local", value: technical?.codexLocal },
              { label: "Claude Desktop local", value: technical?.claudeDesktop },
            ].map(({ label, value }) => value ? <Snippet key={label} label={label} value={value}
              copyLabel={"Copiar configuração de " + label}
              onCopy={() => void copy(value, setTechnicalCopyStatus, "Configuração copiada.")} /> : null)}
            <Snippet label="Endereço do servidor remoto" value={technical?.remoteServerUrl} />
            <Snippet label="Endpoint de autorização" value={technical?.oauthAuthorizeUrl} />
            <Snippet label="Endpoint de troca de credenciais" value={technical?.oauthTokenUrl} />
            <Snippet label="Descoberta do servidor de autorização" value={technical?.discoveryAuthorizationServer} />
            <Snippet label="Descoberta do recurso protegido" value={technical?.discoveryProtectedResource} />
          </div>
          {technicalCopyStatus ? <p role="status" className={styles.muted}>{technicalCopyStatus}</p> : null}
        </div>
      </details> : null}
    </> : status ? <>
      <section className={styles.connections} aria-labelledby="mcp-connections-title">
        <div className={styles.toolbar}>
          <h2 id="mcp-connections-title" ref={listHeading} tabIndex={-1}>Autorizações da empresa</h2>
          {connections.some(item => item.status === "revoked") ? <label className={styles.check}>
            <input type="checkbox" checked={showEnded} onChange={event => setShowEnded(event.target.checked)} /> Incluir encerradas
          </label> : null}
        </div>
        {!usable ? <p className={styles.muted}>As autorizações registradas continuam visíveis enquanto o acesso remoto está indisponível.</p> : null}
        {displayed.length ? <ul className={styles.rows}>{displayed.map(item => (
          <li className={styles.connection} key={item.id}>
            <div className={styles.toolbar}>
              <div className={styles.identity}>
                <h3>{item.clientName}</h3>
                <StateBadge {...connectionState(item)} />
              </div>
              {item.status !== "revoked" ? <button type="button" className={controls.secondary} disabled={Boolean(work) || stale}
                aria-label={"Encerrar acesso de " + item.clientName} onClick={event => {
                  revokeOpener.current = event.currentTarget;
                  setRevocation(item);
                }}>Encerrar acesso</button> : null}
            </div>
            {date(item.createdAt) ? <small className={styles.muted}>Autorizada em {date(item.createdAt)}</small> : null}
            {date(item.revokedAt) ? <small className={styles.muted}>Encerrada em {date(item.revokedAt)}</small>
              : item.status !== "revoked" && date(item.expiresAt) ? <small className={styles.muted}>
                {item.status === "expired" ? "Expirou em " : "Acesso atual até "}{date(item.expiresAt)}
              </small> : null}
            {item.status === "expired" ? <button type="button" className={controls.textAction}
              onClick={event => {
                const provider = APPS.find(option => option.id === authorizedApp(item));
                if (provider) chooseApp(provider, event.currentTarget);
                onOpenConnect();
              }}>Como reconectar</button> : null}
            <details className={styles.grants}>
              <summary>Acesso concedido</summary>
              {item.scopes.length ? <p className={styles.muted}>
                {item.scopes.some(scope => MCP_WRITE_SCOPES.some(writeScope => writeScope === scope))
                  ? "Inclui permissões para ações. A política da empresa e os limites da conta se aplicam ao uso."
                  : "Permissões de consulta."}
              </p> : null}
              {item.scopes.length ? <ul>{[...new Set(item.scopes)].map(scope => <li key={scope}>{describeScope(scope)}</li>)}</ul>
                : <p className={styles.muted}>O serviço não informou as permissões.</p>}
            </details>
          </li>
        ))}</ul> : <div className={controls.empty}>
          <p>{connections.length ? "As autorizações registradas estão encerradas." : "Nenhum aplicativo autorizado nesta empresa."}</p>
        </div>}
      </section>
      {policy ? <details ref={policyDetails} className={styles.disclosure}>
        <summary>Política de acesso</summary>
        <div className={styles.disclosureBody}>
          <label className={styles.check}>
            <input type="checkbox" checked={policy.enabled} disabled={Boolean(work) || stale}
              onChange={event => patchPolicy({ enabled: event.target.checked })} /> Permitir conexões externas
          </label>
          <fieldset className={styles.policyGroup} disabled={Boolean(work) || stale}>
            <legend>O que os aplicativos podem fazer</legend>
            {MODES.map(mode => <label key={mode.id} className={styles.option}>
              <input type="radio" name="mcp-write-mode" value={mode.id} checked={policy.writeMode === mode.id}
                onChange={event => patchPolicy({ writeMode: event.target.value as WriteMode })} />
              <span><strong>{mode.label}</strong><small>{mode.detail}</small></span>
            </label>)}
          </fieldset>
          <fieldset className={styles.policyGroup} disabled={Boolean(work) || stale}>
            <legend>Aplicativos permitidos</legend>
            <label className={styles.check}>
              <input type="checkbox" checked={restrictedApps} onChange={event => patchPolicy({
                allowedClients: [],
              }, event.target.checked)} /> Restringir a aplicativos selecionados
            </label>
            {restrictedApps ? APPS.filter(option => option.id !== "other").map(option => (
              <label key={option.id} className={styles.check}>
                <input type="checkbox" checked={policy.allowedClients.includes(option.id)} onChange={event => {
                  const rest = policy.allowedClients.filter(id => id !== option.id);
                  const next = event.target.checked ? [...rest, option.id] : rest;
                  patchPolicy({ allowedClients: next });
                }} /> {option.name}
              </label>
            )) : <p className={styles.muted}>Qualquer aplicativo compatível pode pedir autorização. As permissões são decididas no consentimento.</p>}
            {emptyRestriction ? <p className={styles.muted}>Selecione pelo menos um aplicativo para salvar a restrição.</p> : null}
          </fieldset>
          <label className={styles.notes}>Anotações internas
            <textarea value={policy.notes} maxLength={800} disabled={Boolean(work) || stale}
              onChange={event => patchPolicy({ notes: event.target.value })} />
          </label>
          {dirty ? <div className={styles.actions}>
            <button type="button" className={controls.primary} disabled={Boolean(work) || stale || emptyRestriction || policyConflict}
              onClick={savePolicy}>{work === "save" ? "Salvando…" : "Salvar política"}</button>
            <button type="button" className={controls.textAction} disabled={Boolean(work)} onClick={() => { setEditing(null); setPolicyConflict(false); }}>
              {policyConflict ? "Usar versão salva" : "Descartar alterações"}
            </button>
          </div> : null}
        </div>
      </details> : null}
    </> : null}
    <dialog ref={revokeDialog} className={styles.dialog} aria-labelledby="mcp-end-title"
      onCancel={event => { if (work === "revoke") event.preventDefault(); }}
      onClose={() => {
        setRevocation(null);
        if (revokeOpener.current?.isConnected) revokeOpener.current.focus({ preventScroll: true });
        else listHeading.current?.focus({ preventScroll: true });
        revokeOpener.current = null;
      }}>
      {revocation ? <>
        <h2 id="mcp-end-title">Encerrar esta autorização?</h2>
        <strong>{revocation.clientName}</strong>
        <p>O aplicativo perde o acesso concedido por esta autorização. Para usar novamente, será preciso autorizar pelo aplicativo.</p>
        {work === "revoke" ? <p role="status">Aguardando confirmação…</p> : null}
        <div className={styles.actions}>
          <button type="button" className={controls.secondary} autoFocus disabled={work === "revoke"}
            onClick={() => revokeDialog.current?.close()}>Cancelar</button>
          <button type="button" className={controls.remove} disabled={Boolean(work) || stale}
            onClick={() => revoke(revocation)}>Encerrar autorização</button>
        </div>
      </> : null}
    </dialog>
  </div>;
}

function Snippet({ label, value, copyLabel, onCopy }: { label: string; value?: string; copyLabel?: string; onCopy?: () => void }) {
  if (!value) return null;
  return <div className={styles.snippet}>
    <strong>{label}</strong>
    <code>{value}</code>
    {onCopy ? <button type="button" className={controls.secondary} onClick={onCopy}>
      <Copy size={16} aria-hidden="true" /> {copyLabel || "Copiar"}
    </button> : null}
  </div>;
}
