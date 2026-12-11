"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronRight, ClipboardList, RefreshCw, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import type { CommercialOperationInbox as InboxData, CommercialOperationItem as Item } from "@/lib/server/commercial-os/operation-inbox";
import type { getProposalOutcomeContext } from "@/lib/server/commercial-os/proposal-outcome-review";
import { CrmButton, CrmInput, CrmLinkButton, CrmSelect, CrmTextarea, formatCrmMoney } from "../components/crm-workspace";
import { useProposalAcceptanceReceipt } from "./use-proposal-acceptance-receipt";
import styles from "./operation-inbox.module.css";

type OperationBody = { operation: string } & Record<string, unknown>;
type ActionDecision = { decision?: "approved" | "rejected"; reviewerName?: string };
type OperationResult = ActionDecision & { error?: string; code?: string; status?: string; available?: boolean; proposalId?: string };
type Feedback = { message: string; error?: boolean; closed?: boolean; proposalHref?: string };
type Source = Pick<Item, "sourceMessageId" | "sourceText" | "href">;
type OutcomeContext = Awaited<ReturnType<typeof getProposalOutcomeContext>>;
type Classification = NonNullable<Item["proposalResponseClassification"]>;
const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const classifications: Record<Classification, string> = {
  accept: "Possível aceite", decline: "Recusa", question: "Pergunta", negotiate: "Negociação",
  unrelated: "Outro assunto", unclear: "Não está claro",
};

function decisionFeedback({ decision, reviewerName }: ActionDecision): Feedback {
  const label = decision === "approved" ? "Envio autorizado" : "Envio recusado";
  return { message: `${label}${reviewerName ? ` por ${reviewerName}` : ""}.`, closed: true };
}

function ItemMeta({ item }: { item: Item }) {
  return (
    <span className={styles.rowMeta}>
      {item.contactName ? <span>{item.contactName}</span> : null}
      {item.assigneeName ? <span>Responsável: {item.assigneeName}</span> : null}
      {item.dueAtMs ? <span>Prazo: {dateFormat.format(item.dueAtMs)}</span> : null}
      {item.severity === "critical" ? <span>Urgente</span> : null}
    </span>
  );
}

function ReviewFields({ item, timeZone, busy, outcomeVerified, submit }: {
  item: Item;
  timeZone: string | null;
  busy: boolean;
  outcomeVerified: boolean;
  submit: (body: OperationBody, message: string) => Promise<OperationResult | null>;
}) {
  const [reason, setReason] = useState("");
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [value, setValue] = useState(item.suggestedValue != null ? String(item.suggestedValue) : "");
  const [validUntil, setValidUntil] = useState(item.proposalValidUntil || "");
  const [summary, setSummary] = useState(item.proposalSummary || "");
  const [classification, setClassification] = useState<Classification>(item.proposalResponseClassification || "unclear");
  const [availability, setAvailability] = useState<{ key: string; available: boolean } | null>(null);

  const expectedRevision = item.reviewRevision;
  const revision = { expectedRevision };
  const note = { ...revision, reason: reason.trim() };
  const lacksReason = note.reason.length < 3;

  if (!expectedRevision) return null;
  if (item.kind === "proposal_question" && item.answerReviewId) {
    const body = { ...revision, operation: "review_proposal_question", answerReviewId: item.answerReviewId };
    return <div className={styles.actions}>
      {item.proposedAnswer?.trim() ? <CrmButton type="button" tone="primary" disabled={busy}
        onClick={() => void submit({ ...body, decision: "send" }, "Envio da resposta autorizado.")}>Autorizar envio</CrmButton> : null}
      <CrmButton type="button" disabled={busy}
        onClick={() => void submit({ ...body, decision: "resolve" }, "Revisão concluída.")}>Concluir sem enviar</CrmButton>
    </div>;
  }

  const question = item.kind === "proposal_response";
  const outcome = item.kind === "proposal_outcome";
  const negotiation = item.kind === "proposal_negotiation";
  const fulfillment = item.kind === "fulfillment";
  const appointment = fulfillment && item.fulfillmentKind === "appointment";
  const proposal = (fulfillment && item.fulfillmentKind === "proposal") || negotiation;
  const approval = item.kind === "approval";
  const ids = { caseId: item.caseId, taskId: item.taskId };
  const parsedValue = value.trim() ? Number(value) : null;
  const proposalTerms = { totalValue: parsedValue, validUntil: validUntil || null, summary: summary.trim() || null };
  const proposedTime = { kind: "appointment", startAt, endAt, timeZone };
  const validTimes = Boolean(timeZone && startAt && endAt && endAt > startAt);
  const timeKey = JSON.stringify([startAt, endAt, timeZone]);
  const checkedTime = availability?.key === timeKey ? availability.available : null;
  const validProposal = parsedValue !== null && Number.isFinite(parsedValue) && parsedValue >= 0 && Boolean(proposalTerms.summary);
  const reviewableContent = item.requiresMediaPreview ? Boolean(item.suggestedMediaUrl) : Boolean(item.proposedAnswer?.trim());

  let primary: { label: string; result: string; body: OperationBody; invalid?: boolean };
  let secondary: { label: string; result: string; body: OperationBody } | undefined;
  if (approval && item.caseId && item.actionId) {
    const body = { ...note, operation: "review_action", caseId: item.caseId, actionId: item.actionId };
    primary = { label: "Autorizar envio", result: "Envio autorizado.", body: { ...body, decision: "approved" }, invalid: !reviewableContent };
    secondary = { label: "Recusar envio", result: "Envio recusado.", body: { ...body, decision: "rejected" } };
  } else if ((appointment || proposal) && fulfillment && item.caseId && item.taskId) {
    const body = { ...note, ...ids, operation: "review_fulfillment" };
    primary = { label: appointment ? "Agendar e avisar cliente" : "Criar rascunho e avisar cliente",
      result: appointment ? "Reunião agendada. Acompanhe o aviso ao cliente pela fila." : "Rascunho criado. Acompanhe o aviso ao cliente pela fila.",
      body: { ...body, decision: "confirm", confirmation: appointment ? proposedTime : { kind: "proposal", ...proposalTerms } },
      invalid: appointment ? !validTimes || checkedTime === false : !validProposal };
    secondary = { label: "Recusar solicitação", result: "Solicitação recusada.", body: { ...body, decision: "reject" } };
  } else if (question && item.responseId) {
    primary = { label: "Salvar interpretação", result: "Interpretação registrada.",
      body: { ...note, operation: "review_proposal_response", responseId: item.responseId, classification } };
  } else if (outcome && item.outcomeReviewId) {
    const accepted = item.proposalOutcome === "accepted";
    const body = { ...note, operation: "review_proposal_outcome", outcomeReviewId: item.outcomeReviewId };
    primary = { label: accepted ? "Registrar aceite" : "Registrar recusa",
      result: accepted ? "Aceite registrado. O valor ficou a receber." : "Proposta marcada como perdida.",
      body: { ...body, decision: "confirm" }, invalid: !outcomeVerified };
    secondary = { label: "Manter negociação", result: "Negociação mantida.", body: { ...body, decision: "dismiss" } };
  } else if (negotiation && item.negotiationReviewId) {
    const body = { ...note, operation: "review_proposal_negotiation", negotiationReviewId: item.negotiationReviewId };
    primary = { label: "Criar rascunho da contraproposta", result: "Rascunho da contraproposta criado.",
      body: { ...body, ...proposalTerms, decision: "create_draft" }, invalid: !validProposal };
    secondary = { label: "Concluir sem contraproposta", result: "Revisão concluída.", body: { ...body, decision: "dismiss" } };
  } else {
    return null;
  }

  async function checkAppointment() {
    setAvailability(null);
    const result = await submit({ ...revision, ...ids, operation: "check_fulfillment_appointment", confirmation: proposedTime }, "");
    if (typeof result?.available === "boolean") setAvailability({ key: timeKey, available: result.available });
  }

  return (
    <div className={styles.form}>
      {appointment ? <div className={styles.form}>
        <p className={styles.muted}>{timeZone ? `Horário da empresa (${timeZone})` : "Configure o fuso horário da empresa para agendar."}</p>
        <div className={styles.twoFields}>
          <label>Início<CrmInput type="datetime-local" value={startAt} onChange={event => setStartAt(event.target.value)} /></label>
          <label>Fim<CrmInput type="datetime-local" value={endAt} onChange={event => setEndAt(event.target.value)} /></label>
        </div>
        {startAt && endAt && endAt <= startAt ? <p className={styles.muted}>Escolha um horário de fim após o início.</p> : null}
        <div className={styles.actions}>
          <CrmButton type="button" disabled={busy || !validTimes} onClick={() => void checkAppointment()}>Consultar agenda</CrmButton>
          {checkedTime !== null ? <span role="status" className={styles.muted}>
            {checkedTime ? "Horário livre na última consulta." : "Horário ocupado para você ou para o cliente."}
          </span> : null}
        </div>
      </div> : null}
      {proposal ? <>
        <div className={styles.twoFields}>
          <label>Valor (R$)<CrmInput type="number" min="0" step="0.01" value={value} onChange={event => setValue(event.target.value)} /></label>
          <label>Validade<CrmInput type="date" value={validUntil} onChange={event => setValidUntil(event.target.value)} /></label>
        </div>
        <label>Escopo revisado<CrmTextarea value={summary} maxLength={4000} rows={3} onChange={event => setSummary(event.target.value)} /></label>
      </> : null}
      {question ? <label>Como você interpreta a resposta?
        <CrmSelect value={classification} onChange={event => setClassification(event.target.value as Classification)}>
          {Object.entries(classifications).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </CrmSelect>
      </label> : null}
      <label>Motivo da decisão
        <CrmTextarea value={reason} maxLength={500} rows={2} onChange={event => setReason(event.target.value)} />
      </label>
      <div className={styles.actions}>
        <CrmButton type="button" tone="primary" disabled={busy || lacksReason || primary.invalid}
          onClick={() => void submit(primary.body, primary.result)}>{primary.label}</CrmButton>
        {secondary ? <CrmButton type="button" disabled={busy || lacksReason}
          onClick={() => void submit(secondary.body, secondary.result)}>{secondary.label}</CrmButton> : null}
        {busy ? <span role="status" className={styles.muted}>Aguarde…</span> : null}
      </div>
    </div>
  );
}

function ReviewContext({ item, outcome, close }: { item: Item; outcome?: OutcomeContext; close: () => void }) {
  const sourceText = outcome?.message || item.sourceText;
  const sourceHref = outcome?.href || item.href;
  return (
    <div className={styles.evidence}>
      {outcome ? <section className={styles.evidenceBlock} aria-label="Proposta enviada">
        <h4>Proposta enviada</h4>
        <p><strong>{outcome.proposal.title}</strong> · {formatCrmMoney(outcome.proposal.totalValue)}</p>
        {outcome.proposal.validUntil ? <p className={styles.muted}>Válida até <time dateTime={outcome.proposal.validUntil}>
          {outcome.proposal.validUntil.split("-").reverse().join("/")}</time></p> : null}
        <details><summary>Ver escopo da proposta</summary><p>{outcome.proposal.summary}</p></details>
      </section> : null}
      <section className={styles.evidenceBlock}>
        <h4>{sourceText ? "Mensagem do cliente" : "Contexto disponível"}</h4>
        {sourceText ? <blockquote>{sourceText}</blockquote> : <p>{item.detail}</p>}
        {sourceHref ? <Link href={sourceHref} className={styles.sourceLink} onClick={close}>
          {outcome?.href || item.sourceMessageId ? "Abrir mensagem na conversa" : "Abrir conversa"} <ArrowUpRight size={14} aria-hidden="true" />
        </Link> : null}
      </section>
      <section className={styles.evidenceBlock}>
        <h4>{item.proposedAnswer || item.requiresMediaPreview ? "Conteúdo sugerido" : "Próximo passo"}</h4>
        {item.proposedAnswer?.trim() ? <blockquote>{item.proposedAnswer}</blockquote> : null}
        {item.suggestedMediaUrl ? <a href={item.suggestedMediaUrl} target="_blank" rel="noopener noreferrer"
          className={styles.sourceLink}>Conferir imagem em nova aba <ArrowUpRight size={14} aria-hidden="true" /></a> : null}
        {item.kind === "approval" && (item.requiresMediaPreview ? !item.suggestedMediaUrl : !item.proposedAnswer?.trim())
          ? <p>O conteúdo está indisponível para conferência. Abra a conversa para verificar antes de responder.</p>
          : <p className={styles.muted}>{outcome && item.proposalOutcome === "accepted"
            ? "O aceite registra o valor a receber. A cobrança e o pagamento são acompanhados em Propostas e cobranças."
            : item.recommendedAction}</p>}
      </section>
    </div>
  );
}

export function CommercialOperationInbox({ tenantId, userId, canOperate }: { tenantId: string; userId: string; canOperate: boolean }) {
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`;
  const acceptance = useProposalAcceptanceReceipt(tenantId, userId);
  const dialogId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const report = useRef<HTMLHeadingElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const currentRead = useRef<AbortController | null>(null);
  const selectedItem = useRef<Item | null>(null);
  const attemptIds = useRef(new Map<string, string>());
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<InboxData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Item | null>(null);
  const [source, setSource] = useState<{ item: Item; value: Source } | null>(null);
  const [outcome, setOutcome] = useState<{ item: Item; value?: OutcomeContext; error?: string } | null>(null);
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});

  const load = useCallback(async () => {
    currentRead.current?.abort();
    const read = new AbortController();
    currentRead.current = read;
    const target = selectedItem.current;
    const query = new URLSearchParams({ limit: "80" });
    if (target?.kind === "approval" && target.caseId && target.actionId) {
      query.set("reviewCaseId", target.caseId);
      query.set("reviewActionId", target.actionId);
    }
    if (target?.kind === "proposal_outcome" && target.outcomeReviewId && target.reviewRevision) {
      query.set("outcomeReviewId", target.outcomeReviewId);
      query.set("outcomeRevision", target.reviewRevision);
    }
    setLoading(true);
    try {
      const { response, payload } = await fetchInboxJson<InboxData & OperationResult & {
        reviewedAction?: ActionDecision; actionSource?: Source; outcomeContext?: OutcomeContext; outcomeError?: string;
      }>(signal =>
        authedFetch(`${endpoint}?${query}`, { cache: "no-store", signal: AbortSignal.any([signal, read.signal]) }));
      if (!response.ok || !Array.isArray(payload.items)) throw new Error(payload.error || "Não foi possível carregar as pendências.");
      if (read.signal.aborted) return;
      setData(payload);
      setError("");
      if (target && target === selectedItem.current) {
        if (payload.actionSource) setSource({ item: target, value: payload.actionSource });
        if (target.kind === "proposal_outcome") setOutcome({ item: target, value: payload.outcomeContext, error: payload.outcomeError });
        if (payload.reviewedAction?.decision) {
          const result = decisionFeedback(payload.reviewedAction);
          setFeedback(previous => ({ ...previous, [target.itemId]: result }));
        }
      }
    } catch (cause) {
      if (!read.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Não foi possível carregar as pendências.");
        if (target === selectedItem.current && target?.kind === "proposal_outcome") setOutcome(null);
      }
    } finally {
      if (!read.signal.aborted) setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    if (!canOperate) return;
    void load();
    return () => currentRead.current?.abort();
  }, [canOperate, load]);

  useEffect(() => {
    if (!open) return;
    function refreshVisible() {
      if (document.visibilityState === "visible") void load();
    }
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [load, open]);

  const message = selected ? feedback[selected.itemId] : undefined;
  const currentOutcome = outcome?.item === selected ? outcome : null;
  const latest = data?.items.find(item => item.itemId === selected?.itemId);
  const changed = Boolean(latest && selected && latest.reviewRevision !== selected.reviewRevision);
  const disappeared = !error && Boolean(selected && data?.coverageComplete && !latest);
  const checkingSelected = Boolean(acceptance.pending && acceptance.pending.outcomeReviewId === selected?.outcomeReviewId);
  const recovered = acceptance.receipt?.status === "registered" ? acceptance.receipt : null;
  const outcomeCompleted = selected?.kind === "proposal_outcome" && Boolean(message?.proposalHref || checkingSelected && recovered);
  const recoverNotice = acceptance.pending ? <div className={styles.feedback}>
    <p role="status">{recovered ? "Aceite registrado. Abra a proposta para conferir o recebimento."
      : acceptance.loading || saving ? "Conferindo o registro do aceite…"
        : acceptance.receipt?.status === "processing" ? "A decisão foi recebida e a proposta ainda está sendo atualizada."
          : acceptance.error ? "A consulta do aceite falhou. Você ainda pode conferir esta tentativa."
            : acceptance.receipt?.status === "needs_review" ? "A proposta mudou e precisa de nova conferência na conversa."
            : "Ainda não há um aceite confirmado para esta tentativa."}</p>
    <div className={styles.actions}>
      {recovered ? <CrmLinkButton tone="primary" href={commercialHref("proposals", {
        tenantId, leadId: recovered.leadId, recordId: recovered.proposalId,
      })}>Abrir proposta e cobrança <ArrowUpRight size={14} aria-hidden="true" /></CrmLinkButton> :
        <CrmButton type="button" disabled={acceptance.loading || saving} onClick={() => void acceptance.check()}>Conferir aceite</CrmButton>}
      <CrmButton type="button" tone="subtle" disabled={saving} onClick={() => acceptance.remember(null)}>Dispensar aviso</CrmButton>
    </div>
  </div> : null;

  function reveal(button: HTMLButtonElement) {
    if (dialog.current?.open) return;
    launcher.current = button;
    dialog.current?.showModal();
    setOpen(true);
    void load();
  }

  function select(item: Item | null) {
    selectedItem.current = item;
    setSelected(item);
    setSource(null);
    setOutcome(null);
    if (item?.kind === "approval" || item?.kind === "proposal_outcome" && item.reviewRevision) void load();
    requestAnimationFrame(() => {
      if (item) report.current?.focus();
      else title.current?.focus();
    });
  }

  async function submit(item: Item, body: OperationBody, success: string) {
    if (busy.current || !canOperate) return null;
    busy.current = true;
    setSaving(true);
    const key = JSON.stringify(body);
    const outcomeReviewId = item.kind === "proposal_outcome" && item.proposalOutcome === "accepted" && body.decision === "confirm"
      ? commercialRecordId(item.outcomeReviewId) : null;
    const trackedDecisionId = outcomeReviewId && acceptance.pending?.outcomeReviewId === outcomeReviewId ? acceptance.pending.decisionId : null;
    const decisionId = trackedDecisionId || attemptIds.current.get(key) || `inbox-${crypto.randomUUID()}`;
    const availabilityCheck = body.operation === "check_fulfillment_appointment";
    if (!availabilityCheck) attemptIds.current.set(key, decisionId);
    if (outcomeReviewId) acceptance.remember({ outcomeReviewId, decisionId });
    function show(result: Feedback) {
      setFeedback(previous => ({ ...previous, [item.itemId]: result }));
    }
    show({ message: "" });
    try {
      const { response, payload } = await fetchInboxJson<OperationResult>(signal => authedFetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify(availabilityCheck ? body : { ...body, decisionId }),
      }));
      if (!response.ok) {
        if (payload.code === "action_already_reviewed" && payload.decision) {
          show(decisionFeedback(payload));
          return null;
        }
        show({ message: payload.error || "Não foi possível registrar a decisão.", error: true });
        if (outcomeReviewId) void acceptance.check();
        return null;
      }
      attemptIds.current.delete(key);
      if (payload.status === "needs_human_answer") {
        show({ message: "A resposta precisa ser revisada na conversa antes do envio.", error: true });
      } else if (!availabilityCheck) {
        const proposalId = payload.status === "applied" && item.kind === "proposal_outcome" &&
          item.proposalOutcome === "accepted" && body.decision === "confirm" ? commercialRecordId(payload.proposalId) : null;
        const leadId = proposalId && outcome?.item === item ? outcome.value?.leadId : null;
        const proposalHref = proposalId ? commercialHref("proposals", { tenantId, leadId, recordId: proposalId,
          returnTo: item.chatId && leadId ? commercialHref("inbox", { tenantId, leadId, chatId: item.chatId }) : null }) : undefined;
        if (outcomeReviewId && !proposalHref) {
          void acceptance.check();
          return payload;
        }
        show({ message: success, closed: true, proposalHref });
        if (outcomeReviewId && proposalHref) {
          if (selectedItem.current === item && dialog.current?.open) acceptance.remember(null);
          else void acceptance.check();
        }
      }
      return payload;
    } catch (cause) {
      if (outcomeReviewId) void acceptance.check();
      else show({ message: cause instanceof Error ? cause.message : "Não foi possível registrar a decisão.", error: true });
      return null;
    } finally {
      busy.current = false;
      setSaving(false);
      if (!availabilityCheck) void load();
    }
  }

  const count = data?.items.length ?? 0;
  if (!canOperate || !open && !error && !count && !acceptance.pending && data?.coverageComplete !== false) return null;
  return (
    <>
      {!open ? recoverNotice : null}
      <div className={styles.launcher}>
        <CrmButton type="button" onClick={event => reveal(event.currentTarget)} aria-haspopup="dialog" aria-controls={dialogId}>
          <ClipboardList size={16} aria-hidden="true" /> Pendências
          {count ? <span className={styles.count}>{count}{data?.coverageComplete ? "" : "+"}</span> : null}
        </CrmButton>
      </div>
      <dialog ref={dialog} id={dialogId} className={styles.dialog} aria-labelledby={`${dialogId}-title`} onClose={() => {
        setOpen(false);
        selectedItem.current = null;
        setSelected(null);
        if (launcher.current?.isConnected) launcher.current.focus();
      }}>
        <header className={styles.header}>
          <h2 tabIndex={-1} ref={title} id={`${dialogId}-title`}>Pendências em Conversas</h2>
          <div className={styles.headerControls}>
            <CrmButton type="button" tone="subtle" disabled={loading} aria-label="Atualizar pendências" onClick={() => void load()}>
              <RefreshCw size={16} aria-hidden="true" />
            </CrmButton>
            <CrmButton type="button" tone="subtle" aria-label="Fechar pendências" onClick={() => dialog.current?.close()} autoFocus>
              <X size={19} aria-hidden="true" />
            </CrmButton>
          </div>
        </header>
        <div className={styles.columns} data-detail={Boolean(selected)}>
          <section className={styles.queue} aria-label="Fila de pendências" aria-busy={loading}>
            <div className={styles.listHeader}>
              <h3>{count ? `${count}${data?.coverageComplete ? "" : "+"} em análise` : "Fila"}</h3>
            </div>
            {error && !selected ? <p role="alert" className={styles.queueMessage}>{error}</p> : null}
            {data && !data.coverageComplete ? <p className={`${styles.queueMessage} ${styles.muted}`}>Exibindo parte da fila.</p> : null}
            {loading && !data ? <p role="status" className={styles.queueMessage}>Carregando pendências…</p> : null}
            {data?.coverageComplete && !count && !error ? <p className={styles.queueMessage}>Nenhuma pendência em aberto.</p> : null}
            <ul>{data?.items.map(item => <li key={item.itemId}>
              <button type="button" className={styles.item} aria-current={item.itemId === selected?.itemId || undefined} onClick={() => select(item)}>
                <span className={styles.itemTitle}><strong>{item.title}</strong><ChevronRight size={16} aria-hidden="true" /></span>
                <ItemMeta item={item} />
              </button>
            </li>)}</ul>
          </section>
          <section className={styles.detail} aria-label="Detalhes da pendência">
            {!checkingSelected ? recoverNotice : null}
            {selected ? <>
              <div className={styles.mobileBack}>
                <CrmButton type="button" tone="subtle" onClick={() => select(null)}><ArrowLeft size={16} aria-hidden="true" /> Voltar às pendências</CrmButton>
              </div>
              <div className={styles.detailHeading}>
                <h3 ref={report} tabIndex={-1}>{outcomeCompleted ? "Aceite da proposta" : selected.title}</h3>
                <ItemMeta item={selected} />
              </div>
              {!outcomeCompleted ? <ReviewContext item={source?.item === selected ? { ...selected, ...source.value } : selected} outcome={currentOutcome?.value}
                close={() => dialog.current?.close()} /> : null}
              {checkingSelected ? recoverNotice : null}
              {error ? <p role="alert" className={styles.feedback} data-tone="error">{error}</p> : null}
              {!message?.closed && !checkingSelected && currentOutcome?.error ? <p role="alert" className={styles.feedback} data-tone="error">{currentOutcome.error}</p> : null}
              {loading && selected.kind === "proposal_outcome" && !currentOutcome?.value && !message?.closed && selected.reviewRevision
                ? <p role="status" className={styles.muted}>Conferindo a proposta e a resposta do cliente…</p> : null}
              {message?.message && !(checkingSelected && recovered) ? <p role={message.error ? "alert" : "status"} className={styles.feedback}
                data-tone={message.error ? "error" : undefined}>{message.message}</p> : null}
              {message?.proposalHref ? <div className={styles.actions}>
                <CrmLinkButton href={message.proposalHref} tone="primary">
                  Abrir proposta e cobrança <ArrowUpRight size={14} aria-hidden="true" />
                </CrmLinkButton>
              </div> : null}
              {!message?.closed && !(checkingSelected && recovered) && (disappeared || changed) ? <div className={styles.feedback} role="status">
                {changed ? "Esta pendência mudou enquanto você a revisava." : "Esta pendência saiu da fila. Atualize para conferir."}
                <CrmButton type="button" onClick={() => latest ? select(latest) : select(null)}>
                  {latest ? "Revisar versão atual" : "Voltar à fila"}
                </CrmButton>
              </div> : null}
              {!message?.closed && !disappeared && !changed && !(checkingSelected && (recovered || acceptance.receipt?.status === "processing")) ? (
                <ReviewFields key={`${selected.itemId}:${selected.reviewRevision}`} item={selected} timeZone={data?.appointmentTimeZone ?? null}
                  busy={saving} outcomeVerified={Boolean(currentOutcome?.value && !loading && !error)}
                  submit={(body, result) => submit(selected, body, result)} />
              ) : null}
            </> : <p className={styles.muted}>Selecione uma pendência para ver os detalhes.</p>}
          </section>
        </div>
      </dialog>
    </>
  );
}
