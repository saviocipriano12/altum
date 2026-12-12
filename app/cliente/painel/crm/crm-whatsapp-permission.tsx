"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmBadge, CrmButton, CrmSelect } from "@/app/cliente/painel/components/crm-workspace";
import { WHATSAPP_PERMISSION_SOURCES, type WhatsAppCampaignPermission } from "@/lib/whatsapp-campaign-permission";
import styles from "./customers.module.css";

const permissionLabel: Record<WhatsAppCampaignPermission["status"], string> = {
  no_phone: "Telefone indisponível",
  unrecorded: "Sem autorização registrada",
  allowed: "Recebimento autorizado",
  blocked: "Recebimento bloqueado",
};

const blockOriginText: Record<NonNullable<WhatsAppCampaignPermission["blockOrigin"]>, string> = {
  whatsapp: "O contato pediu pelo WhatsApp para parar de receber mensagens.",
  import: "O número foi marcado na importação para ficar fora das campanhas.",
  crm: "A equipe registrou uma recusa no CRM para este número.",
  contact: "Uma restrição geral de contato também impede campanhas para este número.",
  phone: "Este número tem uma restrição de campanhas registrada na empresa.",
};

const acceptanceOriginText: Record<NonNullable<WhatsAppCampaignPermission["acceptanceOrigin"]>, string> = {
  whatsapp: "Aceite registrado em uma conversa no WhatsApp.",
  form: "Aceite registrado por formulário.",
  other: "Aceite registrado por outro canal.",
  import: "Aceite registrado na importação do contato.",
};

type Decision = "allowed" | "blocked" | "reauthorized";
type Response = WhatsAppCampaignPermission & { error?: string };

export function CrmWhatsAppPermission({ tenantId, leadId, canEdit }: {
  tenantId: string;
  leadId: string;
  canEdit: boolean;
}) {
  const url = `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}/whatsapp-permission`;
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const prompt = useRef<HTMLLegendElement>(null);
  const [permission, setPermission] = useState<WhatsAppCampaignPermission | null>(null);
  const [readError, setReadError] = useState("");
  const [readVersion, setReadVersion] = useState(0);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [source, setSource] = useState("");
  const [confirmedAfterRefusal, setConfirmedAfterRefusal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    authedFetch(url, { cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]) })
      .then(async response => {
        const data = await response.json() as Response;
        if (!response.ok) throw new Error(data.error);
        if (!abort.signal.aborted) setPermission(data);
      }).catch(() => {
        if (!abort.signal.aborted) setReadError("Não foi possível consultar a autorização.");
      });
    return () => abort.abort();
  }, [url, readVersion]);

  useEffect(() => {
    if (decision) prompt.current?.focus();
  }, [decision]);

  const refresh = useCallback(() => {
    setPermission(null);
    setReadError("");
    setReadVersion(version => version + 1);
  }, []);

  useEffect(() => {
    function refreshOnReturn() {
      if (document.visibilityState === "visible" && !decision && !saving) refresh();
    }
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => document.removeEventListener("visibilitychange", refreshOnReturn);
  }, [decision, refresh, saving]);

  function start(next: Decision) {
    setSaveError("");
    setSource("");
    setConfirmedAfterRefusal(false);
    setDecision(next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!permission?.phone || !decision || saving || !canConfirm) return;
    setSaving(true);
    setSaveError("");
    try {
      const response = await authedFetch(url, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision, phone: permission.phone, source,
          ...(decision === "reauthorized" ? { confirmedAfterRefusal, refusalId: permission.manualRefusalId } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await response.json() as Response;
      if (!response.ok) {
        if (response.status === 404) {
          setDecision(null);
          setPermission(null);
          setReadError(data.error || "Contato indisponível.");
          title.current?.focus();
          return;
        }
        if (response.status === 409) {
          setDecision(null);
          refresh();
          title.current?.focus();
        }
        throw new Error(data.error || "Não foi possível confirmar a alteração. Tente novamente.");
      }
      setPermission(data);
      setDecision(null);
      title.current?.focus();
    } catch (error) {
      setSaveError(error instanceof Error && error.name === "Error"
        ? error.message : "Não foi possível confirmar a alteração. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  const canRecord = canEdit && (permission?.status === "unrecorded" || permission?.status === "allowed");
  const canReauthorize = canEdit && permission?.status === "blocked" && Boolean(permission.manualRefusalId);
  const canConfirm = decision === "blocked" || Boolean(source && (decision !== "reauthorized" || confirmedAfterRefusal));
  const reauthorizing = decision === "reauthorized";
  const originText = permission?.status === "blocked" && permission.blockOrigin
    ? blockOriginText[permission.blockOrigin]
    : permission?.status === "allowed" && permission.acceptanceOrigin
      ? acceptanceOriginText[permission.acceptanceOrigin] : null;
  return (
    <section className={styles.profileDataGroup} aria-labelledby={id}>
      <div className={styles.profileHeadingLine}>
        <h3 id={id} ref={title} tabIndex={-1} className={styles.profileTitle}>Campanhas de WhatsApp</h3>
        {permission ? <span role="status"><CrmBadge tone={permission.status === "allowed" ? "green" : "neutral"}>{permissionLabel[permission.status]}</CrmBadge></span> : null}
      </div>
      {readError ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm">{readError}</p><CrmButton type="button" onClick={refresh}>Tentar novamente</CrmButton></div> : null}
      {!permission && !readError ? <p role="status" className="text-sm text-[var(--cliente-card-text-soft)]">Consultando autorização…</p> : null}
      {permission?.status === "no_phone" ? <p className="text-sm text-[var(--cliente-card-text-soft)]">Cadastre um telefone válido na ficha.</p> : null}
      {originText ? <p className="text-sm text-[var(--cliente-card-text-soft)]">{originText}</p> : null}
      {saveError ? <p role="alert" className="text-sm text-[var(--cliente-danger)]">{saveError}</p> : null}
      {canRecord && !decision ? (
        <div className="flex flex-wrap gap-2">
          {permission.status === "unrecorded" ? <CrmButton type="button" onClick={() => start("allowed")}>Registrar aceite</CrmButton> : null}
          <CrmButton type="button" onClick={() => start("blocked")}>Registrar recusa</CrmButton>
        </div>
      ) : null}
      {canReauthorize && !decision ? (
        <div><CrmButton type="button" onClick={() => start("reauthorized")}>Registrar novo aceite</CrmButton></div>
      ) : null}
      {(canRecord || canReauthorize) && decision ? (
        <form onSubmit={save}>
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <legend ref={prompt} tabIndex={-1} className="mb-2 text-sm font-semibold">
              {reauthorizing ? "A pessoa voltou a autorizar campanhas?"
                : decision === "allowed" ? "Onde a pessoa autorizou campanhas?" : "Bloquear campanhas para este número?"}
            </legend>
            {decision !== "blocked" ? (
              <>
                <CrmSelect aria-label="Origem da autorização" value={source} onChange={event => setSource(event.target.value)} required>
                  <option value="">Selecione a origem</option>
                  {WHATSAPP_PERMISSION_SOURCES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </CrmSelect>
                {reauthorizing ? (
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                    <input type="checkbox" checked={confirmedAfterRefusal} onChange={event => setConfirmedAfterRefusal(event.target.checked)}
                      className="size-4 shrink-0 accent-[var(--cliente-selection)]" required />
                    A pessoa autorizou este número depois da recusa.
                  </label>
                ) : null}
              </>
            ) : <p className="text-sm text-[var(--cliente-card-text-soft)]">A recusa vale para os disparos desta empresa, incluindo os agendados.</p>}
            <div className="flex flex-wrap gap-2">
              <CrmButton type="submit" tone={decision === "blocked" ? "danger" : "primary"} disabled={!canConfirm}>
                {saving ? "Registrando…" : reauthorizing ? "Confirmar novo aceite"
                  : decision === "allowed" ? "Confirmar aceite" : "Confirmar recusa"}
              </CrmButton>
              <CrmButton type="button" onClick={() => { setDecision(null); setSaveError(""); title.current?.focus(); }}>Cancelar</CrmButton>
            </div>
          </fieldset>
        </form>
      ) : null}
    </section>
  );
}
