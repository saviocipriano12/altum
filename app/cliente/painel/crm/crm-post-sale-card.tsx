"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmBadge, CrmButton, CrmInput, CrmLinkButton } from "@/app/cliente/painel/components/crm-workspace";
import { hasPostSaleAutomation, isPostSaleWon, latestPostSaleOrder, openPostSaleTask, postSaleOrderNeedsReview, postSaleOrderState,
  type PostSaleAction, type PostSaleOrder, type PostSaleTask } from "@/lib/crm-post-sale";
import { presentCrmOrderPayment } from "@/lib/crm-order-payment";
import { postSaleFinanceReviewMessage, type PostSaleFinanceReview } from "@/lib/client-commercial-finance";
import { fetchInboxJson } from "@/lib/inbox-request";
import { formatLocalCalendarTime, localDateTimeInput, parseLocalDateTime } from "@/lib/local-calendar-time";

type Props = {
  tenantId: string; leadId: string; won: boolean; owner: string; canOperate: boolean; ready: boolean; checkedAt: number;
  focusOnOpen: boolean; stageLabel: string; taskOwnerLabel?: string;
  financeReview?: PostSaleFinanceReview | null; financeReviewHref?: string;
  tasks?: PostSaleTask[]; actions?: PostSaleAction[]; order?: PostSaleOrder; orderLabel?: string;
  agendaHref: (taskId?: string) => string; conversationHref: string; onRefresh: () => void;
};

type SaleSnapshot = {
  lead?: { id?: string; pipelineStage?: string; stage?: string }; orders?: PostSaleOrder[]; ecommerceActions?: PostSaleAction[];
  postSaleFinance?: PostSaleFinanceReview | null;
};

export function CrmPostSaleCard({ tenantId, leadId, won, owner, canOperate, ready, checkedAt, tasks = [], actions = [],
  focusOnOpen, stageLabel, taskOwnerLabel, financeReview, financeReviewHref, order, orderLabel, agendaHref, conversationHref, onRefresh }: Props) {
  const id = useId();
  const [draft, setDraft] = useState<{ title: string; due: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState<PostSaleTask | null>(null);
  const [observation, setObservation] = useState<{ checkedAt: number; needsReview: boolean; automation: boolean } | null>(null);
  const write = useRef<AbortController | null>(null);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const receipt = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editing = Boolean(draft);
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => { if (editing) document.getElementById(`${id}-title`)?.focus(); }, [editing, id]);
  useEffect(() => { if (notice) receipt.current?.focus({ preventScroll: true }); }, [notice]);
  useEffect(() => {
    if (!focusOnOpen) return;
    const frame = window.requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusOnOpen]);

  const trackedTask = confirmed && (tasks.find(task => task.id === confirmed.id) || confirmed);
  const pending = openPostSaleTask(tasks) || (trackedTask && openPostSaleTask([trackedTask]));
  const scheduledTaskId = pending?.id || trackedTask?.id;
  const orderNeedsReview = postSaleOrderNeedsReview(order);
  const payment = order ? presentCrmOrderPayment(order) : null;
  const orderState = order ? postSaleOrderState(order) : null;
  const delivery = orderState && ["fulfillment_pending", "shipped", "delivered", "cancelled"].includes(orderState) ? orderLabel : null;
  const trackingHref = order?.trackingUrl?.startsWith("https://") && !["cancelled", "refunded"].includes(orderState || "") ? order.trackingUrl : null;
  const currentObservation = observation?.checkedAt === checkedAt ? observation : null;
  const automation = currentObservation?.automation || hasPostSaleAutomation(actions);
  const review = currentObservation?.needsReview;
  const financeMessage = financeReview ? postSaleFinanceReviewMessage(financeReview) : null;
  const canSchedule = ready && won && canOperate && !financeReview?.blocksScheduling && !orderNeedsReview && !pending && !automation && !review;
  const leadUrl = `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(leadId)}`;

  function openDraft() {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    const title = orderState === "delivered" ? "Confirmar recebimento com o cliente"
      : order ? "Acompanhar a entrega do pedido" : "Combinar os próximos passos com o cliente";
    setDraft({ title, due: localDateTimeInput(tomorrow) });
    setNotice("");
    setError("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !canSchedule || write.current) return;
    const due = parseLocalDateTime(draft.due);
    const title = draft.title.trim();
    if (!title || !due || due.getTime() <= Date.now()) {
      setError("Preencha o título e escolha uma data e hora futuras no fuso do aparelho.");
      return;
    }
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setError("");
    const signalFor = (signal: AbortSignal) => AbortSignal.any([signal, controller.signal]);
    try {
      const [snapshot, existing] = await Promise.all([
        fetchInboxJson<SaleSnapshot>(signal => authedFetch(leadUrl, { signal: signalFor(signal) }), 15_000),
        fetchInboxJson<{ items?: PostSaleTask[]; leadId?: string; tenantId?: string }>(
          signal => authedFetch(`${leadUrl}/tasks`, { signal: signalFor(signal) }), 15_000),
      ]);
      if (controller.signal.aborted) return;
      const lead = snapshot.payload.lead;
      if (!snapshot.response.ok || lead?.id !== leadId || !existing.response.ok || !Array.isArray(existing.payload.items)
        || existing.payload.leadId !== leadId || existing.payload.tenantId !== tenantId) {
        throw Error("Não foi possível conferir a venda e os acompanhamentos existentes. Tente novamente.");
      }
      const duplicate = openPostSaleTask(existing.payload.items);
      const automationPending = hasPostSaleAutomation(snapshot.payload.ecommerceActions || []);
      const latestFinance = snapshot.payload.postSaleFinance;
      const needsReview = !isPostSaleWon(lead.pipelineStage || lead.stage)
        || postSaleOrderNeedsReview(latestPostSaleOrder(snapshot.payload.orders || [])) || latestFinance?.blocksScheduling === true;
      if (duplicate || automationPending || needsReview) {
        if (duplicate) setConfirmed(duplicate);
        setObservation({ checkedAt, automation: automationPending, needsReview });
        setNotice(latestFinance?.blocksScheduling ? postSaleFinanceReviewMessage(latestFinance)
          : needsReview ? "A situação da venda mudou. Revise o acompanhamento na ficha." : "Já há um acompanhamento para este cliente. Confira antes de agendar outro.");
        onRefresh();
        return;
      }

      const values = { title, dueAt: due.toISOString(), type: "pos_venda" };
      const signature = JSON.stringify(values);
      if (attempt.current?.signature !== signature) attempt.current = { signature, id: crypto.randomUUID() };
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; taskId?: string; task?: PostSaleTask; deduped?: boolean; error?: string; code?: string }>(
        signal => authedFetch(`${leadUrl}/tasks`, {
          method: "POST", signal: signalFor(signal), headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...values, requestId: attempt.current?.id }),
        }), 20_000);
      if (controller.signal.aborted) return;
      if (response.status === 409 && (payload.code === "post_sale_needs_review" || payload.code === "post_sale_finance_review" || payload.code === "post_sale_automation_pending")) {
        const pendingAutomation = payload.code === "post_sale_automation_pending";
        setObservation({ checkedAt, automation: pendingAutomation, needsReview: !pendingAutomation });
        setNotice(payload.error || "A situação da venda mudou. Abra a ficha atualizada.");
        onRefresh();
        return;
      }
      if (!response.ok || payload.ok !== true || !payload.taskId) {
        throw Error(payload.error || "Não conseguimos confirmar a tarefa. Repita com os mesmos dados para conferir a tentativa.");
      }
      setConfirmed({ ...values, id: payload.taskId, status: "pending", ...(payload.task?.id === payload.taskId ? payload.task : {}) });
      setDraft(null);
      setNotice(payload.deduped ? "Acompanhamento já registrado. Confira na Agenda." : "Acompanhamento agendado.");
      onRefresh();
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && failure.name !== "AbortError" && failure.name !== "TimeoutError" && !(failure instanceof TypeError)
          ? failure.message : "Não conseguimos confirmar a tarefa. Repita com os mesmos dados para conferir a tentativa.");
      }
    } finally {
      write.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!focusOnOpen && !won && !pending && !automation && !review && !order) return null;

  return <section aria-labelledby={`${id}-label`} className="min-w-0 space-y-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
    <h3 id={`${id}-label`} ref={heading} tabIndex={focusOnOpen ? -1 : undefined} className="text-sm font-bold">
      {won || focusOnOpen ? "Pós-venda" : order ? "Pedido e pagamento" : "Acompanhamento para revisar"}
    </h3>
    {focusOnOpen && !won ? <p className="text-sm text-[var(--cliente-card-text-soft)]">
      Etapa atual: <strong>{stageLabel}</strong>. O agendamento de pós-venda fica disponível quando a oportunidade estiver ganha.
    </p> : null}
    {financeReview ? <div className="space-y-2 text-sm">
      <CrmBadge tone={financeReview.blocksScheduling ? "orange" : "neutral"}>
        {financeReview.status === "estorno_em_andamento" ? "Estorno em andamento" : "Estornado"}
      </CrmBadge>
      <p>{financeMessage}</p>
      {financeReviewHref ? <CrmLinkButton href={financeReviewHref}>Ver cobrança</CrmLinkButton> : null}
    </div> : null}
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      {won ? <div className="min-w-0"><dt className="text-xs text-[var(--cliente-card-text-soft)]">Responsável pela ficha</dt><dd className="mt-0.5 break-words font-semibold">{owner}</dd></div> : null}
      {order && payment ? <div className="min-w-0"><dt className="text-xs text-[var(--cliente-card-text-soft)]">Pedido {order.orderNumber || order.id.slice(-8)}</dt>
        <dd className="mt-1 flex flex-wrap items-center gap-1.5"><CrmBadge tone={payment.tone}>{payment.label}</CrmBadge>
          {delivery ? <CrmBadge tone={orderState === "cancelled" ? "red" : "neutral"}>{delivery}</CrmBadge> : null}</dd></div> : null}
    </dl>
    {orderNeedsReview || (review && !financeReview?.blocksScheduling) || (!won && pending) ? <p className="text-sm text-[var(--cliente-card-text-soft)]">
      {orderNeedsReview ? "Confira o pagamento e a situação do pedido antes de agendar o pós-venda." : "Confira as tarefas de pós-venda na Agenda antes de entrar em contato."}
    </p> : null}
    {pending ? <p className="break-words text-sm">
      <strong>{pending.title || "Acompanhamento registrado"}</strong>
      <span className="block text-xs text-[var(--cliente-card-text-soft)]">{formatLocalCalendarTime(pending.dueAt)}</span>
      {taskOwnerLabel ? <span className="block text-xs text-[var(--cliente-card-text-soft)]">{taskOwnerLabel}</span> : null}
    </p> : null}
    {automation ? <p className="text-sm text-[var(--cliente-card-text-soft)]">Já existe uma ação de pós-venda na fila da loja.</p> : null}
    {notice && notice !== financeMessage ? <p ref={receipt} tabIndex={-1} role="status" className="text-sm font-semibold">{notice}</p> : null}
    {canSchedule && !draft ? <CrmButton id={`${id}-trigger`} type="button" tone="primary" onClick={openDraft}>Agendar acompanhamento</CrmButton> : null}
    {canSchedule && draft ? <form className="space-y-3" onSubmit={save}>
      <div><label htmlFor={`${id}-title`} className="text-xs font-semibold">Tarefa</label>
        <CrmInput id={`${id}-title`} className="w-full min-w-0" value={draft.title} required maxLength={180} disabled={busy}
          onChange={event => setDraft({ ...draft, title: event.target.value })} /></div>
      <div className="min-w-0"><label htmlFor={`${id}-date`} className="text-xs font-semibold">Data e hora no seu fuso</label>
        <CrmInput id={`${id}-date`} className="w-full min-w-0" type="datetime-local" value={draft.due} required disabled={busy}
          onChange={event => setDraft({ ...draft, due: event.target.value })} /></div>
      <p className="text-xs text-[var(--cliente-card-text-soft)]">A tarefa será criada em seu nome na Agenda.</p>
      {error ? <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <CrmButton type="submit" tone="primary" disabled={busy}>{busy ? "Conferindo e salvando…" : "Salvar acompanhamento"}</CrmButton>
        <CrmButton type="button" disabled={busy} onClick={() => {
          setDraft(null);
          window.requestAnimationFrame(() => document.getElementById(`${id}-trigger`)?.focus());
        }}>Cancelar</CrmButton>
      </div>
    </form> : null}
    {(scheduledTaskId || trackingHref || orderNeedsReview || review || automation) ? <div className="flex flex-wrap gap-2">
      {scheduledTaskId || review ? <CrmLinkButton href={agendaHref(scheduledTaskId)}>{pending ? "Ver ou ajustar na Agenda" : scheduledTaskId ? "Ver tarefa na Agenda" : "Revisar tarefas na Agenda"}</CrmLinkButton> : null}
      {trackingHref ? <a href={trackingHref} target="_blank" rel="noreferrer"
        className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-[var(--cliente-primary)] hover:underline">Acompanhar entrega</a> : null}
      {automation || orderNeedsReview ? <CrmLinkButton href={conversationHref}>Abrir conversa do cliente</CrmLinkButton> : null}
    </div> : null}
  </section>;
}
