"use client";

import { useEffect, useRef, useState } from "react";
import { requestPostSaleConversation } from "@/lib/post-sale-conversation-request";
import type { PostSaleDraftProof } from "@/lib/post-sale-draft-proof";
import styles from "./conversations.module.css";

export function PostSaleDraft({ tenantId, taskId, chatId, disabled, onUse }: {
  tenantId: string; taskId: string; chatId: string; disabled: boolean; onUse: (draft: string, proof: PostSaleDraftProof) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function prepareDraft() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const { draft, proof } = await requestPostSaleConversation({ tenantId, taskId, chatId, signal: controller.signal });
      if (draft && proof && !controller.signal.aborted) onUse(draft, proof);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Não foi possível preparar o retorno.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }

  return (
    <aside className={styles.suggestion} aria-label="Retorno pós-entrega">
      <div>
        <strong>Retorno pós-entrega</strong>
        <button type="button" className={styles.secondaryButton} disabled={disabled || loading}
          onClick={() => void prepareDraft()}>
          {loading ? "Verificando…" : "Usar rascunho"}
        </button>
      </div>
      {error ? <p role="status">{error}</p> : <span className={styles.hint}>Revise antes de enviar.</span>}
    </aside>
  );
}
