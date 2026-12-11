"use client";

import { useEffect, useRef, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson, retryInitialInboxRead } from "@/lib/inbox-request";
import styles from "./conversations.module.css";

export function AppointmentConfirmationDraft({ tenantId, appointmentId, chatId, composerText, disabled, disabledHint, requiresTemplate, onUse }: {
  tenantId: string;
  appointmentId: string;
  chatId: string;
  composerText: string;
  disabled: boolean;
  disabledHint?: string;
  requiresTemplate: boolean;
  onUse: (draft: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [insertedDraft, setInsertedDraft] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const inserted = insertedDraft === composerText;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (disabled || requiresTemplate) request.current?.abort();
  }, [disabled, requiresTemplate]);

  async function prepareDraft() {
    if (disabled || requiresTemplate || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const path = "/api/tenant/" + encodeURIComponent(tenantId) + "/appointments/" + encodeURIComponent(appointmentId)
        + "/confirmation-draft?chatId=" + encodeURIComponent(chatId);
      const read = () => fetchInboxJson<{
        appointmentId?: string; chatId?: string; draft?: string; error?: string;
      }>((deadline) => authedFetch(path, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, deadline]),
      }), 15000);
      const { response, payload } = await retryInitialInboxRead(read, controller.signal);
      if (!response.ok || !payload.draft || payload.chatId !== chatId || payload.appointmentId !== appointmentId) {
        throw new Error(payload.error || "Não foi possível conferir o horário da reunião.");
      }
      if (!controller.signal.aborted) {
        setInsertedDraft(payload.draft);
        onUse(payload.draft);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Não foi possível preparar a confirmação.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  return (
    <aside className={styles.suggestion} aria-label="Confirmação de reunião">
      <div>
        <strong>Confirmação de reunião</strong>
        {!requiresTemplate && !inserted && (
          <button type="button" className={styles.secondaryButton} disabled={disabled || loading}
            onClick={() => void prepareDraft()}>
            {loading ? "Conferindo horário…" : "Usar rascunho"}
          </button>
        )}
      </div>
      {requiresTemplate ? <p>Use um modelo aprovado do WhatsApp para avisar o cliente.</p>
        : inserted ? <p role="status">{insertedDraft?.split("\n", 1)[0]}</p>
        : disabled && disabledHint ? <span className={styles.hint}>{disabledHint}</span>
        : error ? <p role="status">{error}</p> : <span className={styles.hint}>Confira o horário antes de enviar.</span>}
    </aside>
  );
}
