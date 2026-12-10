"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmButton, CrmInput, CrmNotice, CrmTextarea, formatCrmMoney } from "@/app/cliente/painel/components/crm-workspace";
import { fetchInboxJson } from "@/lib/inbox-request";
import styles from "./sales-workspace.module.css";

type ProposalDraftRecord = {
  id: string;
  revision?: number;
  deliveryRevision?: string | null;
  titulo?: string | null;
  leadName?: string;
  status?: string;
  valorTotal?: number | null;
  validade?: string | null;
  resumo?: string | null;
  source?: string;
  commercialDelivery?: { state?: string };
  commercialNegotiation?: { status?: string; supersededByProposalId?: string };
};

export function canEditProposalDraft(item: ProposalDraftRecord) {
  return Boolean(item.deliveryRevision) && (!item.status || item.status === "Rascunho") &&
    item.source !== "commercial_os" && !item.commercialDelivery?.state &&
    item.commercialNegotiation?.status !== "counterproposal_sent" && !item.commercialNegotiation?.supersededByProposalId;
}

const labels = { titulo: "Título da proposta", valorTotal: "Valor total (R$)", validade: "Validade", resumo: "Escopo e condições" };
type DraftField = keyof typeof labels;
type Draft = Record<DraftField, string>;
const fields = Object.keys(labels) as DraftField[];

function valuesOf(item: ProposalDraftRecord): Draft {
  return {
    titulo: item.titulo ?? "",
    valorTotal: item.valorTotal == null ? "" : String(item.valorTotal),
    validade: /^\d{4}-\d{2}-\d{2}$/.test(item.validade || "") ? item.validade! : "",
    resumo: item.resumo ?? "",
  };
}

function normalized(field: DraftField, value: string) {
  const trimmed = value.trim();
  return field === "valorTotal" && trimmed ? String(Number(trimmed)) : trimmed;
}

export function ProposalDraftEditor({ tenantId, item, onClose, onSaved }: {
  tenantId: string;
  item: ProposalDraftRecord;
  onClose: (refresh: boolean) => void;
  onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const [base, setBase] = useState(item);
  const [draft, setDraft] = useState(() => valuesOf(item));
  const [latest, setLatest] = useState<ProposalDraftRecord | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const initial = valuesOf(base);
  const changed = fields.filter(field => normalized(field, draft[field]) !== normalized(field, initial[field]));
  const current = latest && valuesOf(latest);
  const overlap = current ? changed.filter(field =>
    normalized(field, current[field]) !== normalized(field, initial[field]) &&
    normalized(field, current[field]) !== normalized(field, draft[field])) : [];
  const needsRefresh = Boolean(latest || needsCheck || base.deliveryRevision !== item.deliveryRevision);
  const url = `/api/tenant/${encodeURIComponent(tenantId)}/budgets/${encodeURIComponent(item.id)}`;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, []);

  function close() {
    if (running.current) return;
    dialog.current?.close();
    onClose(needsRefresh);
  }

  async function readCurrent() {
    setChecking(true);
    try {
      const { response, payload } = await fetchInboxJson<{ item?: ProposalDraftRecord; error?: string }>(
        signal => authedFetch(url, { signal, cache: "no-store" }));
      if (!response.ok || payload.item?.id !== item.id || !payload.item.deliveryRevision) {
        throw new Error(payload.error || "Não foi possível conferir a versão atual.");
      }
      if (payload.item.deliveryRevision === base.deliveryRevision) {
        setNote("A versão conferida ainda é a mesma. Você pode revisar e tentar salvar novamente.");
      } else {
        setLatest(payload.item);
        setNote("");
      }
      setNeedsCheck(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Não foi possível conferir a versão atual.");
      setNeedsCheck(true);
    } finally {
      setChecking(false);
    }
  }

  function reviewLatest() {
    if (!latest || !current || !canEditProposalDraft(latest)) return;
    setDraft({ ...current, ...Object.fromEntries(changed.map(field => [field, draft[field]])) });
    setBase(latest);
    setLatest(null);
    setError("");
    setNote("Revise os campos e salve quando estiver pronto.");
    window.requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>(`[name="${changed[0] || "titulo"}"]`)?.focus());
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || latest || needsCheck || !changed.length || !draft.titulo.trim()) return;
    running.current = true;
    setSaving(true);
    setError("");
    setNote("");
    const patch = Object.fromEntries(changed.map(field => {
      const value = normalized(field, draft[field]);
      return [field, field === "valorTotal" ? (value ? Number(value) : null) : value];
    }));
    try {
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; error?: string; code?: string }>(signal => authedFetch(url, {
        method: "PATCH", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...patch, intent: "edit_draft", expectedRevision: base.revision ?? 0,
          expectedDocumentRevision: base.deliveryRevision }),
      }));
      if (response.status === 409 && payload.code === "STALE_PROPOSAL_REVISION") {
        setNeedsCheck(true);
        await readCurrent();
        return;
      }
      if (response.status >= 500) throw new Error("Resposta de gravação indisponível.");
      if (!response.ok || !payload.ok) {
        setError(payload.error || "Não foi possível salvar o rascunho.");
        return;
      }
      dialog.current?.close();
      onSaved();
    } catch {
      setNeedsCheck(true);
      setError("Não foi possível confirmar o salvamento. Confira a versão atual antes de tentar de novo.");
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  const locked = saving || checking || needsCheck || Boolean(latest);

  return <dialog ref={dialog} className={`${styles.review} ${styles.draftEditor}`} aria-labelledby="proposal-draft-title"
    onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => event.stopPropagation()}>
    <form onSubmit={save}>
      <header className={styles.draftHeader}>
        <h2 id="proposal-draft-title" className={styles.detailTitle}>Editar rascunho</h2>
        {item.leadName ? <p className={styles.muted}>{item.leadName}</p> : null}
      </header>
      <div className={styles.draftFields}>
        <div>
          {error ? <div role="alert"><CrmNotice tone="red">{error}</CrmNotice></div> : null}
          {note ? <p role="status" className={styles.muted}>{note}</p> : null}
          {latest && current ? <section className={styles.draftConflict} aria-labelledby="proposal-draft-conflict">
            <h3 id="proposal-draft-conflict" role="status">A proposta mudou enquanto você editava.</h3>
            {canEditProposalDraft(latest) ? <>
              <p>Confira a versão atual. Você pode levar suas alterações para ela e revisar antes de salvar.</p>
              {overlap.length ? <dl>
                {overlap.map(field => <div key={field}><dt>{labels[field]} na versão atual</dt>
                  <dd>{field === "valorTotal" && current[field] ? formatCrmMoney(Number(current[field])) : current[field] || "Em branco"}</dd>
                </div>)}
              </dl> : null}
              <CrmButton type="button" onClick={reviewLatest}>Revisar sobre a versão atual</CrmButton>
            </> : <p>A versão atual saiu de rascunho ou passou a ter revisão pela operação comercial. Feche o formulário para consultar a proposta.</p>}
          </section> : null}
          {needsCheck ? <CrmButton type="button" disabled={checking} onClick={() => { setError(""); void readCurrent(); }}>
            {checking ? "Conferindo versão…" : "Conferir versão atual"}
          </CrmButton> : null}
        </div>
        <fieldset disabled={locked} className={styles.draftFields}>
          <label>{labels.titulo}
            <CrmInput name="titulo" autoFocus required maxLength={180} value={draft.titulo}
              onChange={event => setDraft(previous => ({ ...previous, titulo: event.target.value }))} />
          </label>
          <div className={styles.draftTerms}>
            <label>{labels.valorTotal}
              <CrmInput name="valorTotal" type="number" inputMode="decimal" min="0" max="1000000000" step="0.01" value={draft.valorTotal}
                onChange={event => setDraft(previous => ({ ...previous, valorTotal: event.target.value }))} />
            </label>
            <label>{labels.validade}
              <CrmInput name="validade" type="date" max="9999-12-31" value={draft.validade}
                onChange={event => setDraft(previous => ({ ...previous, validade: event.target.value }))} />
            </label>
          </div>
          <label>{labels.resumo}
            <CrmTextarea name="resumo" maxLength={4000} rows={4} value={draft.resumo}
              onChange={event => setDraft(previous => ({ ...previous, resumo: event.target.value }))} />
          </label>
        </fieldset>
      </div>
      <footer className={styles.draftFooter}>
        <CrmButton type="button" disabled={saving} onClick={close}>Cancelar</CrmButton>
        <CrmButton type="submit" tone="primary" disabled={locked || !changed.length || !draft.titulo.trim()}>
          {saving ? "Salvando…" : "Salvar rascunho"}
        </CrmButton>
      </footer>
    </form>
  </dialog>;
}
