"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { appointmentNoticeTitle, readAppointmentCustomerNoticeKind, type AppointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";
import { normalizeAppointmentNoticeProof, sameAppointmentNoticeProof, type AppointmentNoticeProof } from "@/lib/appointment-notice-proof";
import type { AppointmentCustomerReview } from "@/lib/appointment-request";
import { fetchInboxJson, retryInitialInboxRead } from "@/lib/inbox-request";
import styles from "./conversations.module.css";

type NoticeText = { text: string; proof: AppointmentNoticeProof };

export function AppointmentConfirmationDraft({ tenantId, appointmentId, chatId, composerText, composerProof, initialNoticeKind, needsRefresh, disabled, disabledHint, requiresTemplate, onUse }: {
  tenantId: string;
  appointmentId: string;
  chatId: string;
  composerText: string;
  composerProof?: AppointmentNoticeProof;
  initialNoticeKind?: AppointmentCustomerNoticeKind | null;
  needsRefresh?: boolean;
  disabled: boolean;
  disabledHint?: string;
  requiresTemplate: boolean;
  onUse: (draft: string, proof: AppointmentNoticeProof, previous?: NoticeText) => boolean;
}) {
  const [noticeKind, setNoticeKind] = useState<AppointmentCustomerNoticeKind>(initialNoticeKind ?? "confirmation");
  const title = appointmentNoticeTitle[noticeKind];
  const meetingChange = noticeKind !== "confirmation";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [review, setReview] = useState<AppointmentCustomerReview | null>(null);
  const [replacement, setReplacement] = useState<{current: NoticeText; next: NoticeText} | null>(null);
  const request = useRef<AbortController | null>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const inserted = composerProof?.appointmentId === appointmentId && Boolean(composerText.trim());

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (disabled || requiresTemplate) request.current?.abort();
  }, [disabled, requiresTemplate]);
  useEffect(() => {
    if (review) reviewPanel.current?.focus();
  }, [review]);

  function replaceDraft() {
    if (disabled || requiresTemplate || !replacement) return;
    const {current, next} = replacement;
    const applied = onUse(next.text, next.proof, current);
    setReplacement(null);
    setChecked(applied);
    if (!applied) setError("O texto mudou enquanto você conferia a reunião. Confira novamente para manter suas alterações.");
  }

  async function prepareDraft(reviewedCustomerRevision?: string) {
    if (disabled || requiresTemplate || request.current) return;
    const previous = inserted && composerProof ? {text: composerText, proof: composerProof} : undefined;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    setChecked(false);
    setReplacement(null);
    try {
      const query = new URLSearchParams({chatId});
      if (reviewedCustomerRevision) query.set("reviewedCustomerRevision", reviewedCustomerRevision);
      const path = "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(appointmentId) + "/confirmation-draft?" + query;
      const read = () => fetchInboxJson<{
        appointmentId?: string; chatId?: string; draft?: string; proof?: AppointmentNoticeProof; noticeKind?: AppointmentCustomerNoticeKind;
        customerReview?: AppointmentCustomerReview; error?: string;
      }>((deadline) => authedFetch(path, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, deadline]),
      }), 15000);
      const { response, payload } = await retryInitialInboxRead(read, controller.signal);
      if (controller.signal.aborted) return;
      const sameSource = payload.chatId === chatId && payload.appointmentId === appointmentId;
      const actualKind = readAppointmentCustomerNoticeKind(payload.noticeKind);
      if (sameSource && actualKind) setNoticeKind(actualKind);
      if (response.status === 409 && sameSource && payload.customerReview) {
        setReview(payload.customerReview);
        return;
      }
      const proof = normalizeAppointmentNoticeProof(payload.proof);
      if (!response.ok || !payload.draft || !sameSource || proof?.appointmentId !== appointmentId) {
        throw new Error(payload.error || "Não foi possível conferir o aviso da reunião.");
      }
      setReview(null);
      if (previous) {
        if (sameAppointmentNoticeProof(previous.proof, proof)) setChecked(onUse(previous.text, proof, previous));
        else setReplacement({current: previous, next: {text: payload.draft, proof}});
      } else {
        if (onUse(payload.draft, proof)) setChecked(true);
        else setError("Seu texto foi mantido. Deixe o campo vazio para inserir o aviso.");
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Não foi possível preparar o aviso.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  return (
    <aside className={styles.suggestion} aria-label={title}>
      <div>
        <strong>{title}</strong>
        {!requiresTemplate && !replacement && !review && (
          <button type="button" className={styles.secondaryButton} disabled={disabled || loading}
            onClick={() => void prepareDraft()}>
            {loading ? "Conferindo…" : inserted ? meetingChange ? "Conferir aviso" : "Conferir horário" : "Usar rascunho"}
          </button>
        )}
      </div>
      {requiresTemplate ? <p>Use um modelo aprovado do WhatsApp para avisar o cliente.</p>
        : disabled && disabledHint ? <span className={styles.hint}>{disabledHint}</span>
        : needsRefresh && !review && !replacement && !error ? <p role="alert">A reunião ou as mensagens mudaram. Confira antes de enviar.</p>
        : checked && inserted ? <p role="status">{meetingChange ? "Aviso conferido." : "Horário conferido."} Revise o texto antes de enviar.</p>
        : !review && !replacement && !error ? <span className={styles.hint}>{meetingChange ? "Revise o aviso antes de enviar." : "Confira o horário antes de enviar."}</span> : null}
      {error && <p role="status">{error} <Link className="underline" href={commercialHref("agenda", {tenantId, appointmentId, view: "appointments"})}>Ver na Agenda</Link></p>}
      {review && !requiresTemplate && <section ref={reviewPanel} tabIndex={-1} aria-label="Respostas recentes do cliente"
        className="max-h-[min(44dvh,18rem)] space-y-2 overflow-y-auto text-sm">
        <p className="font-semibold">O cliente respondeu. Confira antes de preparar o aviso.</p>
        {review.messages.map(message => <blockquote key={message.id} className="break-words border-l-2 border-[var(--cliente-border)] pl-2">{message.text}</blockquote>)}
        <div className="flex flex-wrap items-center gap-2">
          <a className="inline-flex min-h-11 items-center underline" href={review.conversationHref} target="_blank" rel="noopener noreferrer">Abrir conversa</a>
          <button type="button" className={styles.secondaryButton} disabled={disabled || loading}
            onClick={() => void prepareDraft(review.revision)}>{loading ? "Conferindo…" : "Conferi as respostas"}</button>
        </div>
      </section>}
      {replacement && !requiresTemplate && <section aria-label="Novo rascunho" className="max-h-[min(44dvh,18rem)] space-y-2 overflow-y-auto">
        <p role="status">O aviso mudou. Confira o novo rascunho antes de substituir o texto no campo.</p>
        <p className="whitespace-pre-wrap break-words">{replacement.next.text}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={disabled} className={styles.secondaryButton} onClick={replaceDraft}>Substituir rascunho</button>
          <button type="button" className={styles.secondaryButton} onClick={() => setReplacement(null)}>Voltar</button>
        </div>
      </section>}
    </aside>
  );
}
