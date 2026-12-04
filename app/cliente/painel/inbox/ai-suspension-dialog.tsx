"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./conversations.module.css";

export function AiSuspensionDialog({ mode, busy, error, blockers, onDismiss, onConfirm }: {
  mode: "pause" | "resume";
  busy: boolean;
  error: string | null;
  blockers: string[];
  onDismiss: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const pausing = mode === "pause";

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && (!pausing || reason.trim())) void onConfirm(reason.trim());
  }

  return (
    <dialog ref={dialog} aria-labelledby="inbox-ai-suspension-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 text-[var(--cliente-card-text)] shadow-xl backdrop:bg-slate-950/40">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <h2 id="inbox-ai-suspension-title" className="text-lg font-bold">{pausing ? "Pausar respostas da IA" : "Reativar respostas da IA"}</h2>
          <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{pausing
            ? "As novas respostas ficam com a equipe. As conversas continuam sendo registradas."
            : "A Cyprian verifica o plano e os canais antes de voltar a responder. As conversas que a equipe assumiu continuam com ela."}</p>
        </div>
        {pausing ? <label className="block text-sm font-semibold">
          Motivo da pausa
          <textarea required maxLength={500} rows={3} disabled={busy} value={reason}
            onChange={(event) => setReason(event.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm" />
        </label> : null}
        {error ? <div role="alert" className="space-y-2 text-sm text-red-600">
          <p>{error}</p>
          {blockers.length ? <ul className="list-disc space-y-1 pl-5">
            {blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
          </ul> : null}
        </div> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={styles.secondaryButton} onClick={onDismiss} disabled={busy}>Cancelar</button>
          <button type="submit" className={styles.primaryButton} disabled={busy || (pausing && !reason.trim())}>
            {pausing ? (busy ? "Pausando…" : "Confirmar pausa") : (busy ? "Verificando…" : "Verificar e reativar")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
