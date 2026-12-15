"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent, type MouseEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { scopeConversationSourceHref } from "@/lib/conversation-source-link";
import { crmQualificationFields, type CrmQualificationFieldKey } from "@/lib/crm-qualification-fields";
import { crmQualificationSourceHref, type CommercialEvidenceFact as Evidence } from "@/lib/crm-field-evidence";
import { CommercialEvidenceFact, CommercialEvidenceOrigin } from "./commercial-evidence-fact";

type Review = { revision: string; fields: Record<string, string>; manualFields: string[] };
type SourceNavigation = NonNullable<ComponentProps<typeof CommercialEvidenceFact>["onSourceNavigate"]>;
const buttonClass = "inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold disabled:opacity-50";
const secondaryButton = `${buttonClass} border border-[var(--cliente-border)] text-[var(--cliente-card-text)]`;

export function CommercialQualificationReview({ tenantId, leadId, canEdit, onSaved, onEditingChange, evidence, returnTo, onConversationSource, statusLabel }: {
  tenantId: string; leadId: string; canEdit: boolean; onSaved: () => Promise<void>;
  onEditingChange?: (editing: boolean) => void; evidence: Evidence[]; returnTo?: string;
  onConversationSource?: (href: string, event: Parameters<SourceNavigation>[0]) => void;
  statusLabel?: string;
}) {
  const titleId = useId();
  const [opened, setOpened] = useState(false);
  const [focusField, setFocusField] = useState<CrmQualificationFieldKey | null>(null);
  const [busy, setBusy] = useState<"read" | "save" | null>(null);
  const [snapshot, setSnapshot] = useState<Review | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [releaseFields, setReleaseFields] = useState<string[]>([]);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const fieldInput = useRef<HTMLInputElement>(null);
  const focusNextField = useRef(false);
  const restoreFocus = useRef(false);
  const editingCallback = useRef(onEditingChange);
  editingCallback.current = onEditingChange;
  useEffect(() => () => {
    request.current?.abort();
    editingCallback.current?.(false);
  }, []);
  useLayoutEffect(() => {
    if (opened && !busy && snapshot && focusNextField.current) {
      fieldInput.current?.focus();
      focusNextField.current = false;
    }
    if (!opened && restoreFocus.current) {
      (opener.current?.isConnected ? opener.current : toggle.current)?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [opened, busy, snapshot, focusField]);

  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}/qualification`;
  const changed = snapshot ? Object.fromEntries(Object.entries(fields)
    .filter(([key, value]) => value.trim() !== snapshot.fields[key])
    .map(([key, value]) => [key, value.trim()])) : {};
  const hasChanges = Object.keys(changed).length > 0 || releaseFields.length > 0;
  const shownFields = focusField ? crmQualificationFields.filter(field => field.key === focusField) : crmQualificationFields;
  const currentFact = focusField && snapshot
    ? evidence.find(item => item.key === focusField && item.value === snapshot.fields[focusField] &&
      (!snapshot.manualFields.includes(focusField) || item.sourceLabel === "Registrado pela equipe"))
    : undefined;

  function openReview(event: MouseEvent<HTMLButtonElement>, key: CrmQualificationFieldKey | null = null) {
    opener.current = event.currentTarget;
    focusNextField.current = true;
    setFocusField(key);
    void readReview();
  }

  async function readReview(isRefresh = false) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOpened(true);
    editingCallback.current?.(true);
    setBusy("read");
    setError("");
    setNotice("");
    try {
      const response = await authedFetch(endpoint, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      const result = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok || !result?.revision || !result.fields || !Array.isArray(result.manualFields)) {
        throw new Error(result?.error || "Não foi possível carregar a qualificação.");
      }
      const latest = result as Review;
      setSnapshot(latest);
      setFields({ ...latest.fields, ...(isRefresh ? changed : {}) });
      setConflicts(isRefresh ? Object.keys(changed).filter(key =>
        latest.fields[key] !== snapshot?.fields[key] && latest.fields[key] !== changed[key]) : []);
      setReleaseFields([]);
      setRefreshNeeded(false);
      if (isRefresh) setNotice(releaseFields.length
        ? "Dados atuais carregados. Confira também as opções de atualização pela IA."
        : "Dados atuais carregados. Sua edição foi mantida.");
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof Error && failure.name === "TimeoutError"
        ? "A qualificação demorou para carregar. Tente novamente."
        : failure instanceof Error && !(failure instanceof TypeError) ? failure.message : "Não foi possível carregar a qualificação.");
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  function closeReview() {
    request.current?.abort();
    request.current = null;
    restoreFocus.current = true;
    focusNextField.current = false;
    setOpened(false);
    setBusy(null);
    setSnapshot(null);
    setFields({});
    setReleaseFields([]);
    setConflicts([]);
    setRefreshNeeded(false);
    setError("");
    setNotice("");
    editingCallback.current?.(false);
  }

  async function saveReview(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || !snapshot || !hasChanges || request.current || refreshNeeded || conflicts.length) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const response = await authedFetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: snapshot.revision, fields: changed, releaseFields }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      const result = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (response.status === 409 && result?.code === "qualification_changed") {
        setRefreshNeeded(true);
        setError("A ficha mudou enquanto você editava. Confira os dados atuais para salvar sua correção.");
        return;
      }
      if (!response.ok || !result?.eventId) throw new Error(result?.error || "Não foi possível confirmar o salvamento. Sua edição foi mantida.");
      await onSaved();
      if (controller.signal.aborted) return;
      closeReview();
      setNotice("Qualificação atualizada.");
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof Error && (failure.name === "TimeoutError" || failure instanceof TypeError)
        ? "Não foi possível confirmar o salvamento. Sua edição foi mantida."
        : failure instanceof Error ? failure.message : "Não foi possível salvar a qualificação.");
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  function changeField(key: string, value: string) {
    setFields(current => ({ ...current, [key]: value }));
    setReleaseFields(current => current.filter(field => field !== key));
  }

  function resolveConflict(key: string, keepEdit: boolean) {
    if (!keepEdit && snapshot) changeField(key, snapshot.fields[key]);
    setConflicts(current => current.filter(field => field !== key));
  }

  return <section aria-labelledby={titleId} className={onConversationSource ? "min-w-0" : "min-w-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2"}>
    <div className={onConversationSource
      ? `flex justify-end ${canEdit ? "min-h-11" : ""}`
      : "flex min-h-11 items-center justify-between gap-2"}>
      <h3 id={titleId} className={onConversationSource ? "sr-only" : "text-[.95rem] font-semibold text-[var(--cliente-card-text)]"}>Qualificação</h3>
      {canEdit ? <button ref={toggle} type="button" disabled={busy === "save"} aria-expanded={opened}
        className={`${buttonClass} text-[var(--cliente-primary)]`}
        onClick={event => opened ? closeReview() : openReview(event)}>{opened ? "Cancelar" : onConversationSource ? "Editar dados" : "Editar"}</button> : null}
    </div>
    {statusLabel && !opened ? <p className="mb-2 text-sm text-[var(--cliente-card-text-soft)]">{statusLabel}</p> : null}
    {notice ? <p role="status" className="mb-2 text-xs text-[var(--cliente-card-text-soft)]">{notice}</p> : null}
    {opened ? <form onSubmit={saveReview} className="space-y-3 pb-2" aria-busy={Boolean(busy)}>
      {busy === "read" ? <p role="status" className="text-sm text-[var(--cliente-card-text-soft)]">Carregando dados…</p> : null}
      {error ? <p role="alert" className="text-sm text-[var(--cliente-card-text)]">{error}</p> : null}
      {!busy && (refreshNeeded || !snapshot) ? <button type="button" onClick={() => void readReview(refreshNeeded)} className={secondaryButton}>
        {refreshNeeded ? "Conferir dados atuais" : "Tentar carregar novamente"}
      </button> : null}
      {snapshot ? <>
        {focusField ? <div className="rounded-lg bg-[var(--cliente-panel-soft)] p-2.5 text-sm text-[var(--cliente-card-text)]">
          <p className="break-words"><span className="font-semibold">Valor atual</span> · {snapshot.fields[focusField] || "Em branco"}</p>
          {currentFact ? <CommercialEvidenceOrigin fact={currentFact} /> : null}
        </div> : null}
        <p className="text-sm text-[var(--cliente-card-text-soft)]">A IA preserva as correções da equipe. Deixe o campo vazio para retirar o valor.</p>
        <fieldset disabled={Boolean(busy) || refreshNeeded} className={`grid min-w-0 gap-3 ${focusField ? "" : "sm:grid-cols-2"}`}>
          {shownFields.map((field, index) => <div key={field.key} className="min-w-0 text-sm text-[var(--cliente-card-text)]">
            <label className="block">
              {field.label}
              <input ref={index === 0 ? fieldInput : undefined} value={fields[field.key] || ""} maxLength={320}
                inputMode={field.key === "email_para_minuta" ? "email" : undefined}
                onChange={event => changeField(field.key, event.target.value)}
                className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2" />
            </label>
            {conflicts.includes(field.key) ? <div className="mt-2 rounded-lg border border-[var(--cliente-border)] p-2" role="group" aria-label={`Revisar alteração em ${field.label}`}>
              <p className="break-words text-xs">Valor atual na ficha: {snapshot.fields[field.key] || "Em branco"}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={secondaryButton} onClick={() => resolveConflict(field.key, false)}>Usar valor atual</button>
                <button type="button" className={secondaryButton} onClick={() => resolveConflict(field.key, true)}>Manter minha edição</button>
              </div>
            </div> : null}
            {snapshot.manualFields.includes(field.key) ? <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2 text-xs">
              <input type="checkbox" checked={releaseFields.includes(field.key)} disabled={Object.hasOwn(changed, field.key)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setReleaseFields(current => checked ? [...current, field.key] : current.filter(key => key !== field.key));
                }} />
              Permitir atualização pela IA
            </label> : null}
          </div>)}
        </fieldset>
        {shownFields.some(field => snapshot.manualFields.includes(field.key)) ? <p className="text-xs text-[var(--cliente-card-text-soft)]">Ao permitir atualização, o valor atual permanece até uma nova mensagem trazer informação confirmada.</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={Boolean(busy) || !hasChanges || refreshNeeded || conflicts.length > 0}
            className={`${buttonClass} bg-[var(--cliente-primary)] text-[var(--cliente-on-primary)]`}>{busy === "save" ? "Salvando…" : focusField ? "Salvar correção" : "Salvar qualificação"}</button>
          {focusField ? <button type="button" disabled={Boolean(busy)} onClick={() => {
            focusNextField.current = true;
            setFocusField(null);
          }} className={secondaryButton}>Editar todos os campos</button> : null}
        </div>
      </> : null}
    </form> : null}
    <div hidden={opened}>
      {evidence.length ? <ul aria-label="Dados de qualificação" className="divide-y divide-[var(--cliente-border)]">
        {evidence.map(fact => {
          const sourceHref = onConversationSource ? scopeConversationSourceHref(fact.conversationHref, tenantId)
            : returnTo ? crmQualificationSourceHref(fact, { tenantId, leadId, returnTo }) : null;
          return <CommercialEvidenceFact key={fact.key} fact={fact} sourceHref={sourceHref}
            onSourceNavigate={onConversationSource && sourceHref ? event => onConversationSource(sourceHref, event) : undefined}
            actionSlot={canEdit ? <button type="button" aria-label={`Corrigir ${fact.label}`}
              onClick={event => openReview(event, fact.key)}
              className="inline-flex min-h-11 items-center rounded-lg px-2 text-xs font-semibold text-[var(--cliente-card-text)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
              Corrigir
            </button> : null} />;
        })}
      </ul> : <p className="pb-2 text-sm text-[var(--cliente-card-text-soft)]">Nenhum dado de qualificação registrado.</p>}
    </div>
  </section>;
}
