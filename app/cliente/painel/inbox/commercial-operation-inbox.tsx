"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, ChevronDown, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";

type OperationItem = {
  itemId: string;
  kind: "approval" | "fulfillment" | "fulfillment_notice" | "proposal_delivery" | "proposal_response" | "proposal_outcome" | "proposal_negotiation" | "proposal_question" | "delivery" |
    "case_work" | "observation" | "repair" | "commitment" | "handoff_notice";
  severity: "critical" | "high" | "normal";
  title: string;
  detail: string;
  recommendedAction: string;
  caseId: string | null;
  actionId: string | null;
  taskId: string | null;
  responseId?: string | null;
  outcomeReviewId?: string | null;
  negotiationReviewId?: string | null;
  answerReviewId?: string;
  proposedAnswer?: string;
  proposalSummary?: string | null;
  proposalValidUntil?: string | null;
  proposalOutcome?: "accepted" | "declined" | null;
  reviewRevision: string | null;
  proposalResponseClassification?: "accept" | "decline" | "question" | "negotiate" | "unrelated" | "unclear" | null;
  fulfillmentKind: "appointment" | "proposal" | null;
  offerName: string | null;
  suggestedValue: number | null;
  href: string | null;
};

type OperationResponse = { ok?: boolean; items?: OperationItem[]; appointmentTimeZone?: string | null;
  counts?: { total: number; critical: number; approvals: number; fulfillments: number; overdue: number } };

export function CommercialOperationInbox({ tenantId, canOperate }: { tenantId: string; canOperate: boolean }) {
  const [data, setData] = useState<OperationResponse | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [reviewing, setReviewing] = useState<string | null>(null), [reason, setReason] = useState("");
  const [startAt, setStartAt] = useState(""), [endAt, setEndAt] = useState("");
  const [availability, setAvailability] = useState<{ key: string; available: boolean } | null>(null);
  const [proposalValue, setProposalValue] = useState(""), [validUntil, setValidUntil] = useState("");
  const [summary, setSummary] = useState("");
  const [responseClassification, setResponseClassification] = useState<
    "accept" | "decline" | "question" | "negotiate" | "unrelated" | "unclear">("unclear");
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations?limit=80`,
        { cache: "no-store" });
      const payload = await response.json() as OperationResponse & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Falha ao carregar pendências.");
      setData(payload);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao carregar pendências."); }
    finally { setLoading(false); }
  }, [tenantId]);
  useEffect(() => { void load(); }, [load]);
  const appointmentTimeZone = data?.appointmentTimeZone;
  const availabilityKey = (item: OperationItem) => JSON.stringify([item.itemId, item.reviewRevision, appointmentTimeZone, startAt, endAt]);

  async function review(item: OperationItem, decision: "approved" | "rejected") {
    if (!item.caseId || !item.actionId || reason.trim().length < 3) return;
    setSaving(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_action", caseId: item.caseId, actionId: item.actionId,
          decisionId: `inbox-${crypto.randomUUID()}`, decision, reason: reason.trim(),
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível registrar a revisão.");
      setReviewing(null); setReason(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível registrar a revisão."); }
    finally { setSaving(false); }
  }

  async function checkAppointment(item: OperationItem) {
    if (!item.caseId || !item.taskId || !item.reviewRevision || !startAt || !endAt || !appointmentTimeZone) return;
    const key = availabilityKey(item);
    setSaving(true); setError(""); setAvailability(null);
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "check_fulfillment_appointment", caseId: item.caseId, taskId: item.taskId, expectedRevision: item.reviewRevision,
          confirmation: { kind: "appointment", startAt, endAt, timeZone: appointmentTimeZone },
        }),
      });
      const payload = await response.json() as { available?: boolean; error?: string };
      if (!response.ok || typeof payload.available !== "boolean") throw new Error(payload.error || "Não foi possível consultar a agenda.");
      setAvailability({ key, available: payload.available });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível consultar a agenda."); }
    finally { setSaving(false); }
  }

  async function reviewFulfillment(item: OperationItem, decision: "confirm" | "reject") {
    if (!item.caseId || !item.taskId || !item.reviewRevision || reason.trim().length < 3) return;
    if (decision === "confirm" && item.fulfillmentKind === "appointment" && (!startAt || !endAt || !appointmentTimeZone)) return;
    if (decision === "confirm" && item.fulfillmentKind === "proposal" &&
        !proposalValue && item.suggestedValue === null) return;
    setSaving(true); setError("");
    try {
      const confirmation = decision === "reject" ? undefined : item.fulfillmentKind === "appointment"
        ? { kind: "appointment", startAt, endAt, timeZone: appointmentTimeZone }
        : { kind: "proposal", totalValue: proposalValue ? Number(proposalValue) : item.suggestedValue,
          validUntil: validUntil || null, summary: summary.trim() || null };
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_fulfillment", caseId: item.caseId, taskId: item.taskId,
          expectedRevision: item.reviewRevision, decision, reason: reason.trim(), confirmation,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível confirmar esta etapa.");
      setReviewing(null); setReason(""); setStartAt(""); setEndAt(""); setProposalValue("");
      setValidUntil(""); setSummary(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível confirmar esta etapa."); }
    finally { setSaving(false); }
  }

  async function reviewProposalResponse(item: OperationItem) {
    if (!item.responseId || !item.reviewRevision || reason.trim().length < 3) return;
    setSaving(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_proposal_response", responseId: item.responseId,
          expectedRevision: item.reviewRevision, decisionId: `proposal-response-${crypto.randomUUID()}`,
          classification: responseClassification, reason: reason.trim(),
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível concluir a revisão.");
      setReviewing(null); setReason(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível concluir a revisão."); }
    finally { setSaving(false); }
  }

  async function reviewProposalOutcome(item: OperationItem, decision: "confirm" | "dismiss") {
    if (!item.outcomeReviewId || !item.reviewRevision || reason.trim().length < 3) return;
    setSaving(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_proposal_outcome", outcomeReviewId: item.outcomeReviewId,
          expectedRevision: item.reviewRevision, decisionId: `proposal-outcome-${crypto.randomUUID()}`,
          decision, reason: reason.trim(),
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível aplicar a decisão comercial.");
      setReviewing(null); setReason(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível aplicar a decisão comercial."); }
    finally { setSaving(false); }
  }

  async function reviewProposalNegotiation(item: OperationItem, decision: "create_draft" | "dismiss") {
    if (!item.negotiationReviewId || !item.reviewRevision || reason.trim().length < 3) return;
    if (decision === "create_draft" && (!proposalValue || !summary.trim())) return;
    setSaving(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_proposal_negotiation", negotiationReviewId: item.negotiationReviewId,
          expectedRevision: item.reviewRevision, decisionId: `proposal-negotiation-${crypto.randomUUID()}`,
          decision, reason: reason.trim(), totalValue: proposalValue ? Number(proposalValue) : undefined,
          validUntil: validUntil || null, summary: summary.trim() || undefined,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível preparar a contraproposta.");
      setReviewing(null); setReason(""); setProposalValue(""); setValidUntil(""); setSummary(""); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível preparar a contraproposta."); }
    finally { setSaving(false); }
  }

  async function reviewQuestion(item: OperationItem, decision: "send" | "resolve") {
    if (!item.answerReviewId || !item.reviewRevision) return;
    setSaving(true);
    setError("");
    try {
      const response = await authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          operation: "review_proposal_question", answerReviewId: item.answerReviewId,
          expectedRevision: item.reviewRevision, decisionId: crypto.randomUUID(), decision,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Não foi possível concluir a revisão.");
      setReviewing(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível concluir a revisão.");
    } finally { setSaving(false); }
  }

  if (!loading && !error && !data?.counts?.total) return null;
  return <details className="group rounded-[22px] border border-amber-300/40 bg-amber-50/70 p-3 text-slate-900 shadow-sm dark:border-amber-300/20 dark:bg-amber-950/20 dark:text-slate-100">
    <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-amber-500/15 text-amber-700 dark:text-amber-300">
          {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <AlertTriangle className="h-5 w-5" />}
        </span>
        <div className="min-w-0"><p className="text-sm font-black">Pendências que precisam de uma pessoa</p>
          <p className="truncate text-xs text-slate-600 dark:text-slate-300">{error || (loading ? "Conferindo a operação…" :
            `${data?.counts?.total || 0} pendência(s) · ${data?.counts?.critical || 0} crítica(s) · ${data?.counts?.approvals || 0} aprovação(ões) · ${data?.counts?.fulfillments || 0} confirmação(ões)`)}</p></div>
      </div>
      <ChevronDown className="h-5 w-5 shrink-0 transition group-open:rotate-180" />
    </summary>
    <div className="mt-3 border-t border-amber-300/30 pt-3">
      <div className="mb-3 flex items-center justify-between gap-3"><p className="text-xs text-slate-600 dark:text-slate-300">A Cyprian não continua sozinha quando falta prova ou autorização.</p>
        <button type="button" onClick={() => void load()} disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-amber-300/50 bg-white/70 px-3 py-2 text-xs font-bold disabled:opacity-50 dark:bg-slate-950/30">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />Atualizar</button></div>
      {error ? <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300">{error}</p> : null}
      <div className="space-y-2">{(data?.items || []).map((item) => <article key={item.itemId}
        className="rounded-2xl border border-amber-200/70 bg-white/85 p-3 dark:border-white/10 dark:bg-slate-950/35">
        <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-black">{item.title}</p>
          <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.detail}</p>
          <p className="mt-1 text-xs font-semibold text-slate-800 dark:text-slate-100">{item.recommendedAction}</p></div>
          <span className={`rounded-full px-2 py-1 text-[10px] font-black uppercase ${item.severity === "critical" ? "bg-red-500/12 text-red-700 dark:text-red-300" : item.severity === "high" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-blue-500/10 text-blue-700 dark:text-blue-300"}`}>
            {item.severity === "critical" ? "crítica" : item.severity === "high" ? "alta" : "revisão"}</span></div>
        <div className="mt-3 flex flex-wrap gap-2">{item.href ? <Link href={item.href}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Abrir conversa</Link> : null}
          {item.kind === "approval" && canOperate ? <button type="button" onClick={() => { setReviewing(item.itemId); setReason(""); }}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white"><ShieldCheck className="h-3.5 w-3.5" />Revisar ação</button> : null}
          {item.kind === "fulfillment" && canOperate ? <button type="button" onClick={() => {
            setReviewing(item.itemId); setReason(""); setStartAt(""); setEndAt("");
            setProposalValue(item.suggestedValue === null ? "" : String(item.suggestedValue));
            setValidUntil(""); setSummary("");
          }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white">
            <ShieldCheck className="h-3.5 w-3.5" />Confirmar e avisar</button> : null}
          {item.kind === "proposal_response" && canOperate ? <button type="button" onClick={() => {
            setReviewing(item.itemId); setReason("");
            setResponseClassification(item.proposalResponseClassification || "unclear");
          }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white">
            <ShieldCheck className="h-3.5 w-3.5" />Revisar resposta</button> : null}
          {item.kind === "proposal_outcome" && canOperate && item.reviewRevision ? <button type="button" onClick={() => {
            setReviewing(item.itemId); setReason("");
          }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white">
            <ShieldCheck className="h-3.5 w-3.5" />Decidir resultado</button> : null}
          {item.kind === "proposal_question" && canOperate && item.reviewRevision ? <button type="button"
            onClick={() => setReviewing(item.itemId)}
            className="rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white">Revisar pergunta</button> : null}
          {item.kind === "proposal_negotiation" && canOperate ? <button type="button" onClick={() => {
            setReviewing(item.itemId); setReason("");
            setProposalValue(item.suggestedValue === null ? "" : String(item.suggestedValue));
            setValidUntil(item.proposalValidUntil || ""); setSummary(item.proposalSummary || "");
          }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 text-xs font-bold text-white">
            <ShieldCheck className="h-3.5 w-3.5" />Preparar contraproposta</button> : null}</div>
        {reviewing === item.itemId && item.kind === "proposal_question" ? <div className="mt-3 rounded-xl bg-slate-100/80 p-3 dark:bg-white/5">
          {item.proposedAnswer ? <p className="whitespace-pre-wrap break-words text-sm">{item.proposedAnswer}</p> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {item.proposedAnswer ? <button type="button" disabled={saving}
              onClick={() => void reviewQuestion(item, "send")}
              className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Autorizar envio</button> : null}
            <button type="button" disabled={saving} onClick={() => void reviewQuestion(item, "resolve")}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Concluir sem enviar</button>
            <button type="button" disabled={saving} onClick={() => setReviewing(null)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button>
          </div>
        </div> : reviewing === item.itemId ? <div className="mt-3 rounded-xl bg-slate-100/80 p-3 dark:bg-white/5">
          {item.kind === "fulfillment" ? <p className="mb-3 rounded-xl bg-blue-500/10 px-3 py-2 text-xs leading-5 text-blue-800 dark:text-blue-200">
            Ao confirmar, a Cyprian registra esta etapa e prepara um aviso vinculado exatamente ao registro salvo.
            Propostas continuam como rascunho até o envio final pela equipe.
          </p> : null}
          {item.kind === "fulfillment" && item.fulfillmentKind === "appointment" ? <div className="mb-3 grid gap-2 sm:grid-cols-2">
            <p className="text-xs text-slate-600 dark:text-slate-300 sm:col-span-2">
              {appointmentTimeZone ? `Horário da empresa (${appointmentTimeZone})` : "Confira o fuso nas configurações da empresa."}
            </p>
            <label className="text-xs font-bold">Início<input type="datetime-local" value={startAt}
              onChange={(event) => setStartAt(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
            <label className="text-xs font-bold">Fim<input type="datetime-local" value={endAt}
              onChange={(event) => setEndAt(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <button type="button" disabled={saving || !startAt || !endAt || !appointmentTimeZone}
                onClick={() => void checkAppointment(item)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold disabled:opacity-50 dark:border-white/10">
                Consultar agenda
              </button>
              <span role="status" className="text-xs">{availability?.key === availabilityKey(item)
                ? availability.available ? "Horário livre na última consulta." : "Horário ocupado para você ou para o cliente."
                : ""}</span>
            </div>
          </div> : null}
          {item.kind === "fulfillment" && item.fulfillmentKind === "proposal" ? <div className="mb-3 grid gap-2 sm:grid-cols-2">
            <label className="text-xs font-bold">Valor<input type="number" min="0" step="0.01" value={proposalValue}
              onChange={(event) => setProposalValue(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
            <label className="text-xs font-bold">Validade<input type="date" value={validUntil}
              onChange={(event) => setValidUntil(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
            <label className="text-xs font-bold sm:col-span-2">Resumo revisado<textarea value={summary}
              onChange={(event) => setSummary(event.target.value)} maxLength={4000}
              className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
          </div> : null}
          {item.kind === "proposal_response" ? <div className="mb-3 space-y-2">
            <p className="rounded-xl bg-blue-500/10 px-3 py-2 text-xs leading-5 text-blue-800 dark:text-blue-200">
              Esta revisão confirma apenas o entendimento da mensagem. Ela não aprova a proposta, não move a venda e não gera cobrança.
            </p>
            <label className="block text-xs font-bold">Como você interpreta a resposta?<select
              value={responseClassification} onChange={(event) => setResponseClassification(event.target.value as typeof responseClassification)}
              className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950">
              <option value="accept">Possível aceite</option><option value="decline">Recusa</option>
              <option value="question">Pergunta</option><option value="negotiate">Negociação</option>
              <option value="unrelated">Outro assunto</option><option value="unclear">Não está claro</option>
            </select></label>
          </div> : null}
          {item.kind === "proposal_outcome" ? <p className="mb-3 rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
            {item.proposalOutcome === "accepted"
              ? "Confirmar marcará a proposta como Aprovado e executará os efeitos comerciais configurados, inclusive o registro financeiro pendente existente."
              : "Confirmar marcará a proposta como Perdido e aplicará a etapa correspondente do funil. Descartar mantém a negociação aberta."}
          </p> : null}
          {item.kind === "proposal_negotiation" ? <div className="mb-3 space-y-3">
            <p className="rounded-xl bg-blue-500/10 px-3 py-2 text-xs leading-5 text-blue-800 dark:text-blue-200">
              Os dados abaixo serão uma nova proposta em rascunho. A proposta já enviada continuará preservada e nada será enviado agora.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-xs font-bold">Novo valor<input type="number" min="0" step="0.01" value={proposalValue}
                onChange={(event) => setProposalValue(event.target.value)}
                className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
              <label className="text-xs font-bold">Nova validade<input type="date" value={validUntil}
                onChange={(event) => setValidUntil(event.target.value)}
                className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
              <label className="text-xs font-bold sm:col-span-2">Escopo revisado<textarea value={summary}
                onChange={(event) => setSummary(event.target.value)} maxLength={4000}
                className="mt-2 min-h-24 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-white/10 dark:bg-slate-950" /></label>
            </div>
          </div> : null}
          <label className="text-xs font-bold">Motivo da decisão<textarea value={reason} onChange={(event) => setReason(event.target.value)}
            placeholder="Ex.: conteúdo, produto e destinatário conferidos" maxLength={500}
            className="mt-2 min-h-20 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm outline-none focus:border-blue-500 dark:border-white/10 dark:bg-slate-950" /></label>
          {item.kind === "approval" ? <div className="mt-2 flex flex-wrap gap-2"><button type="button" disabled={saving || reason.trim().length < 3}
            onClick={() => void review(item, "approved")}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Aprovar</button>
            <button type="button" disabled={saving || reason.trim().length < 3} onClick={() => void review(item, "rejected")}
              className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><X className="h-3.5 w-3.5" />Rejeitar</button>
            <button type="button" disabled={saving} onClick={() => { setReviewing(null); setReason(""); }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button></div>
          : item.kind === "fulfillment" ? <div className="mt-2 flex flex-wrap gap-2"><button type="button"
            disabled={saving || reason.trim().length < 3 || item.fulfillmentKind === "appointment" &&
              (!startAt || !endAt || !appointmentTimeZone || availability?.key === availabilityKey(item) && !availability.available) ||
              item.fulfillmentKind === "proposal" && !proposalValue && item.suggestedValue === null}
            onClick={() => void reviewFulfillment(item, "confirm")}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Confirmar e avisar</button>
            <button type="button" disabled={saving || reason.trim().length < 3}
              onClick={() => void reviewFulfillment(item, "reject")}
              className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><X className="h-3.5 w-3.5" />Rejeitar</button>
            <button type="button" disabled={saving} onClick={() => { setReviewing(null); setReason(""); }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button></div>
          : item.kind === "proposal_response" ? <div className="mt-2 flex flex-wrap gap-2"><button type="button"
            disabled={saving || reason.trim().length < 3} onClick={() => void reviewProposalResponse(item)}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Salvar revisão</button>
            <button type="button" disabled={saving} onClick={() => { setReviewing(null); setReason(""); }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button></div>
          : item.kind === "proposal_negotiation" ? <div className="mt-2 flex flex-wrap gap-2"><button type="button"
            disabled={saving || reason.trim().length < 3 || !proposalValue || !summary.trim()}
            onClick={() => void reviewProposalNegotiation(item, "create_draft")}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Criar novo rascunho</button>
            <button type="button" disabled={saving || reason.trim().length < 3}
              onClick={() => void reviewProposalNegotiation(item, "dismiss")}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">
              Manter sem contraproposta</button>
            <button type="button" disabled={saving} onClick={() => { setReviewing(null); setReason(""); }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button></div>
          : <div className="mt-2 flex flex-wrap gap-2"><button type="button"
            disabled={saving || reason.trim().length < 3} onClick={() => void reviewProposalOutcome(item, "confirm")}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {item.proposalOutcome === "accepted" ? "Confirmar aprovação" : "Confirmar perda"}</button>
            <button type="button" disabled={saving || reason.trim().length < 3}
              onClick={() => void reviewProposalOutcome(item, "dismiss")}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">
              Manter negociação</button>
            <button type="button" disabled={saving} onClick={() => { setReviewing(null); setReason(""); }}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold dark:border-white/10">Cancelar</button></div>}
        </div> : null}
      </article>)}</div>
    </div>
  </details>;
}
