"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, Plus } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { completeInboxOpportunityAttempt, inboxOpportunityRequest, readInboxOpportunityAttempt, saveInboxOpportunityAttempt,
  type InboxOpportunityAttempt } from "@/lib/inbox-opportunity-attempt";
import styles from "./conversations.module.css";

type Option = { id: string; title: string };
function failureMessage(error: unknown, fallback: string) {
  return error instanceof Error && !["TypeError", "SyntaxError", "SecurityError", "QuotaExceededError"].includes(error.name) ? error.message : fallback;
}
type Choices = { options: Option[]; sourceLeadId?: string | null; sourceRevision?: string | null; ownerUserId?: string } & (
  | { kind: "standard"; revision: string; relationship: boolean }
  | { kind: "managed"; expectedLeadId: string | null; expectedRouteVersion: number; expectedCaseVersion: number });

export function ConversationOpportunitySwitch({ tenantId, chatId, userId, leadId, managed, unlinked, relationship = false, onChange }: {
  tenantId: string; chatId: string; userId: string; leadId?: string; managed: boolean; unlinked: boolean; relationship?: boolean; onChange: () => Promise<void>;
}) {
  const scope = { tenantId, chatId, userId }, fieldId = useId();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(unlinked);
  const [pending, setPending] = useState<InboxOpportunityAttempt | null>(null);
  const lifetime = useRef<AbortController | null>(null), inFlight = useRef(false), trigger = useRef<HTMLButtonElement>(null);
  const selectField = useRef<HTMLSelectElement>(null), titleField = useRef<HTMLInputElement>(null), createTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    try { setPending(readInboxOpportunityAttempt(sessionStorage, { tenantId, chatId, userId })); }
    catch (error) { setMessage(failureMessage(error, "Não foi possível conferir a alteração anterior neste navegador.")); }
    return () => { controller.abort(); lifetime.current = null; };
  }, [tenantId, chatId, userId]);

  const path = `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}`;
  async function read<T>(url: string, signal: AbortSignal) {
    return fetchInboxJson<T & { error?: string }>(timeout => authedFetch(url, { cache: "no-store", signal: AbortSignal.any([signal, timeout]) }));
  }
  async function loadChoices(signal: AbortSignal, selectedId = "") {
    if (managed) {
      const result = await read<{ current: Omit<Extract<Choices, { kind: "managed" }>, "options" | "kind">; options: Option[] }>(`${path}/commercial-opportunity`, signal);
      if (!result.response.ok) throw new Error(result.payload.error || "Não foi possível consultar as oportunidades deste cliente.");
      if (!signal.aborted) setChoices({ kind: "managed", ...result.payload.current, options: result.payload.options });
    } else {
      if (!leadId) throw new Error("Abra a ficha do cliente para conferir o vínculo da conversa.");
      const [context, listing] = await Promise.all([
        read<{ revision: string; lead: { id: string }; selection?: { mode?: string } | null }>(`${path}/commercial-context`, signal),
        read<{ sourceRevision: string; sourceOwnerUserId?: string | null; items: Option[] }>(`/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}/opportunities`, signal),
      ]);
      if (!context.response.ok || !listing.response.ok) throw new Error(context.payload.error || listing.payload.error || "Não foi possível consultar as oportunidades deste cliente.");
      if (context.payload.lead.id !== leadId) throw new Error("A oportunidade da conversa mudou. Atualize a ficha e tente novamente.");
      const support = context.payload.selection?.mode === "relationship";
      if (!signal.aborted) setChoices({ kind: "standard", revision: context.payload.revision, relationship: support, sourceLeadId: leadId,
        sourceRevision: listing.payload.sourceRevision, ownerUserId: listing.payload.sourceOwnerUserId || undefined, options: listing.payload.items.filter(item => support || item.id !== leadId) });
    }
    if (!signal.aborted) {
      setSelected(selectedId); setCreating(false);
      requestAnimationFrame(() => {
        if (!signal.aborted) (selectedId ? selectField.current : unlinked ? titleField.current : selectField.current || createTrigger.current)?.focus();
      });
    }
  }
  async function showChoices() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage("");
    try {
      const previous = readInboxOpportunityAttempt(sessionStorage, scope);
      if (previous) { setPending(previous); setMessage("Há uma alteração sem confirmação. Retome o mesmo pedido antes de iniciar outro."); return; }
      await loadChoices(signal);
      if (!signal.aborted && unlinked) setCreating(true);
    } catch (error) { if (!signal.aborted) setMessage(failureMessage(error, "Não foi possível consultar as oportunidades deste cliente.")); }
    finally { inFlight.current = false; if (!signal.aborted) setBusy(false); }
  }
  async function perform(value: InboxOpportunityAttempt) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage("");
    let accepted: "creation" | "selection" | null = null;
    let sent = false;
    try {
      const attempt = saveInboxOpportunityAttempt(sessionStorage, scope, value);
      setPending(attempt);
      const request = inboxOpportunityRequest(scope, attempt);
      sent = true;
      const { response, payload } = await fetchInboxJson<{ error?: string; opportunityId?: string; selectionId?: string; isCurrent?: boolean; status?: string }>(timeout =>
        authedFetch(request.url, { method: request.method, signal: AbortSignal.any([signal, timeout]), headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body) }));
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status < 500 && response.status !== 408) { completeInboxOpportunityAttempt(sessionStorage, scope, attempt); setPending(null); }
        setMessage(payload.error || "Não foi possível confirmar a alteração. Tente novamente com o mesmo pedido.");
        if (response.status === 409) { setChoices(null); await onChange(); }
        return;
      }
      const isCreation = attempt.kind === "creation" || attempt.kind === "managed" && !!attempt.createTitle;
      if (isCreation ? !payload.opportunityId : attempt.kind === "selection" || attempt.kind === "relationship" ? !payload.selectionId : !["switched", "duplicate"].includes(payload.status || ""))
        throw new Error("A alteração está sem confirmação. Retome o mesmo pedido para conferir.");
      completeInboxOpportunityAttempt(sessionStorage, scope, attempt); setPending(null);
      accepted = isCreation ? "creation" : "selection";
      if (isCreation) {
        setNewTitle("");
        await loadChoices(signal, payload.opportunityId);
        if (!signal.aborted) setMessage("Oportunidade criada. Confira a escolha e vincule ao atendimento.");
      } else {
        setChoices(null);
        setMessage(payload.isCurrent === false ? "O pedido anterior foi confirmado, mas a conversa mudou depois. Confira a oportunidade atual."
          : attempt.kind === "relationship" ? "As próximas mensagens serão tratadas como suporte, sem alterar a compra anterior."
          : attempt.kind === "managed" && attempt.targetLeadId === null ? "A conversa continua com a equipe, sem oportunidade vinculada."
          : "Oportunidade vinculada às próximas mensagens.");
        await onChange();
      }
    } catch (error) {
      if (!signal.aborted) setMessage(accepted === "creation" ? "Oportunidade criada. Abra a lista novamente para conferir o vínculo."
        : accepted === "selection" ? "O vínculo foi salvo. Atualize a conversa para conferir."
        : failureMessage(error, sent ? "A alteração está sem confirmação. Retome o mesmo pedido para conferir."
          : "Não foi possível preparar a alteração neste navegador. Nenhum pedido foi enviado."));
    } finally { inFlight.current = false; if (!signal.aborted) setBusy(false); }
  }
  function selectOpportunity(targetLeadId: string | null) {
    if (!choices || busy || pending) return;
    const requestId = crypto.randomUUID();
    if (choices.kind === "standard") {
      if (targetLeadId) void perform({ kind: "selection", requestId, revision: choices.revision, leadId: targetLeadId });
      else void perform({ kind: "relationship", requestId, revision: choices.revision });
    }
    else void perform({ kind: "managed", requestId, expectedLeadId: choices.expectedLeadId, expectedRouteVersion: choices.expectedRouteVersion,
      expectedCaseVersion: choices.expectedCaseVersion, targetLeadId });
  }
  function createOpportunity() {
    if (!choices || busy || pending || !newTitle.trim()) return;
    const requestId = crypto.randomUUID(), title = newTitle.trim();
    if (choices.sourceLeadId && choices.sourceRevision) void perform({ kind: "creation", requestId, sourceLeadId: choices.sourceLeadId,
      sourceRevision: choices.sourceRevision, title, ...(choices.ownerUserId ? { ownerUserId: choices.ownerUserId } : {}) });
    else if (choices.kind === "managed" && choices.expectedLeadId === null) void perform({ kind: "managed", requestId, targetLeadId: null,
      expectedLeadId: null, expectedRouteVersion: choices.expectedRouteVersion, expectedCaseVersion: choices.expectedCaseVersion, createTitle: title });
  }
  const canCreate = choices && (!!choices.sourceLeadId && !!choices.sourceRevision || choices.kind === "managed" && choices.expectedLeadId === null);
  return <div className={styles.opportunitySwitch}>
    {!choices && !pending ? <button ref={trigger} type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void showChoices()}>
      <ArrowLeftRight size={14} aria-hidden="true" /> {busy ? "Carregando…" : unlinked || relationship ? "Vincular uma oportunidade" : "Trocar oportunidade"}
    </button> : null}
    {pending && (!busy || !choices) ? <div className={styles.opportunityRecovery}>
      <p>{busy ? "Confirmando a alteração…" : "Confira a alteração que ficou sem confirmação."}</p>
      <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void perform(pending)}>{busy ? "Conferindo…" : "Retomar alteração"}</button>
    </div> : choices ? <div className={styles.opportunityChoices}>
      {choices.options.length ? <>
        <label htmlFor={`${fieldId}-select`}>Oportunidade para este atendimento</label>
        <select ref={selectField} id={`${fieldId}-select`} value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
          <option value="">Selecione uma oportunidade</option>
          {choices.options.map(option => <option key={option.id} value={option.id}>{option.title}</option>)}
        </select>
        <p className={styles.hint}>A escolha vale para as próximas mensagens.{managed ? " O atendimento continua com a equipe." : ""}</p>
        <button type="button" className={styles.primaryButton} disabled={!selected || busy} onClick={() => selectOpportunity(selected)}>{busy ? "Vinculando…" : "Vincular oportunidade"}</button>
      </> : <p className={styles.hint}>Nenhuma outra oportunidade cadastrada para este cliente.</p>}
      {canCreate ? creating ? <form className={styles.opportunityForm} onSubmit={event => { event.preventDefault(); createOpportunity(); }}>
        <label htmlFor={`${fieldId}-title`}>Nova oportunidade</label>
        <input ref={titleField} id={`${fieldId}-title`} value={newTitle} onChange={event => setNewTitle(event.target.value)} maxLength={180} disabled={busy}
          placeholder="Ex.: Renovação do contrato" autoComplete="off" />
        <button type="submit" className={styles.secondaryButton} disabled={!newTitle.trim() || busy}>{busy ? "Criando…" : "Criar oportunidade"}</button>
      </form> : <button ref={createTrigger} type="button" className={styles.textButton} disabled={busy} onClick={() => {
        setCreating(true); requestAnimationFrame(() => titleField.current?.focus());
      }}><Plus size={14} aria-hidden="true" /> Nova oportunidade</button> : null}
      {choices.kind === "managed" && choices.expectedLeadId ? <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
        if (window.confirm("Manter a conversa com a equipe e desvincular esta oportunidade?")) selectOpportunity(null);
      }}>Manter conversa sem oportunidade</button> : null}
      {choices.kind === "standard" && !choices.relationship ? <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
        if (window.confirm("Tratar as próximas mensagens como suporte, sem alterar a oportunidade atual? A IA continua respeitando suas configurações e pausas.")) selectOpportunity(null);
      }}>Atender sem negociação</button> : null}
      <button type="button" className={styles.textButton} disabled={busy} onClick={() => { setChoices(null); setMessage(""); requestAnimationFrame(() => trigger.current?.focus()); }}>Fechar</button>
    </div> : null}
    {message ? <p className={`${styles.hint} ${styles.opportunityStatus}`} role="status">{message}</p> : null}
  </div>;
}
