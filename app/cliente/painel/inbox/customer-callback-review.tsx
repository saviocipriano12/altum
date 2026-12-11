"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref } from "@/lib/client-commercial-navigation";
import type { InboxHandoffSource } from "@/lib/inbox-handoff-context";
import type { CustomerCallbackReview as Review } from "@/lib/server/crm/customer-callback-review";
import styles from "./conversations.module.css";

type Result = { status: "confirmed" | "dismissed"; taskId: string | null; leadId: string };

function formatTime(dueAt: string, timeZone: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeStyle: "short", timeZone }).format(new Date(dueAt));
}

export default function CustomerCallbackReview({ tenantId, chatId, inboundAt, outboundAt, showSource, onReviewed }: {
  tenantId: string; chatId: string; inboundAt?: number; outboundAt?: number;
  showSource: (source: InboxHandoffSource) => void; onReviewed: () => void;
}) {
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/callback-review`;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [review, setReview] = useState<Review | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const read = useCallback(async () => {
    if (submitting.current || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await authedFetch(endpoint, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      const payload = await response.json();
      if (!controller.signal.aborted && response.ok) setReview(payload.review);
      if (!controller.signal.aborted && [401, 403, 404].includes(response.status)) setReview(null);
    } catch {
      // Keep the last known request visible. Saving always revalidates it.
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [endpoint]);

  useEffect(() => {
    void read();
    // The assistant may register its proposal just after the reply becomes visible.
    const timer = window.setTimeout(() => { if (!document.hidden) void read(); }, 6000);
    const onFocus = () => { if (!document.hidden) void read(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [read, inboundAt, outboundAt]);

  useEffect(() => () => request.current?.abort(), []);

  async function decide(choice: "confirm" | "dismiss") {
    if (!review || submitting.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    setError("");
    let refresh = false;
    try {
      const response = await authedFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: review.id, choice, expectedTaskRevision: review.existingTask?.revision || null }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      const payload = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        refresh = response.status === 409;
        if ([401, 403, 404].includes(response.status)) setReview(null);
        throw new Error(payload.error || "Não foi possível salvar a revisão.");
      }
      setResult(payload);
      setReview(null);
      onReviewed();
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && failure.name !== "TimeoutError" ? failure.message
          : "Não foi possível confirmar a revisão. Tente novamente.");
      }
    } finally {
      if (request.current === controller) request.current = null;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
    if (refresh) await read();
  }

  const changesExisting = Boolean(review?.existingTask && review.existingTask.dueAt !== review.dueAt);
  return <>
    {review && <button type="button" className={`${styles.scheduledFollowUpTrigger} ${styles.callbackReviewTrigger}`}
      aria-haspopup="dialog" aria-controls={id} onClick={() => {
        setError(""); setResult(null);
        dialog.current?.showModal();
        void read();
      }}>
      <CalendarClock size={15} aria-hidden="true" />
      <span>Revisar retorno</span>
    </button>}
    <dialog ref={dialog} id={id} aria-labelledby={id + "-title"} className={styles.connectDialog}
      onCancel={(event) => { if (busy) event.preventDefault(); }}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold" id={id + "-title"}>Retorno solicitado pelo cliente</h2>
        <button type="button" aria-label="Fechar revisão" disabled={busy}
          className={`${styles.iconButton} min-h-11 min-w-11`} onClick={() => dialog.current?.close()}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="space-y-3 text-sm" aria-busy={busy}>
        {error && <p role="alert">{error}</p>}
        {result ? <>
          <p role="status">{result.status === "confirmed" ? "Retorno salvo na Agenda." : "Solicitação dispensada."}</p>
          {result.taskId && <Link className={`${styles.primaryButton} min-h-11`}
            href={commercialHref("agenda", { tenantId, leadId: result.leadId, taskId: result.taskId, view: "returns", calendar: "list",
              returnTo: commercialHref("inbox", { tenantId, chatId }) })}>Abrir na Agenda</Link>}
        </> : review ? <>
          <div>
            <p className="font-semibold">{formatTime(review.dueAt, review.timeZone)}</p>
            <p className="text-xs text-[var(--cliente-card-text-soft)]">Horário da empresa</p>
          </div>
          {changesExisting && <p>{review.existingTask?.dueAt
            ? `O retorno atual está previsto para ${formatTime(review.existingTask.dueAt, review.timeZone)}.`
            : "Já existe uma tarefa de retorno para esta conversa."}</p>}
          <p>Ao confirmar, a equipe terá uma tarefa na Agenda. Você entra em contato pelo canal da conversa.</p>
          <button type="button" disabled={busy} className="min-h-11 font-semibold underline underline-offset-4" onClick={() => {
            dialog.current?.close();
            showSource(review.source);
          }}>Ver pedido na conversa</button>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${styles.primaryButton} min-h-11`} disabled={busy}
              onClick={() => void decide("confirm")}>{busy ? "Salvando…" : changesExisting ? "Atualizar horário" : "Salvar na Agenda"}</button>
            <button type="button" className={`${styles.secondaryButton} min-h-11`} disabled={busy}
              onClick={() => void decide("dismiss")}>Dispensar sugestão</button>
          </div>
        </> : <p role="status">Este pedido deixou de estar disponível para revisão.</p>}
      </div>
    </dialog>
  </>;
}
