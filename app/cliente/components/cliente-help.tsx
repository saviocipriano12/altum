"use client";

import { useId, useRef } from "react";
import { CircleHelp, Mail, MessageCircle, X } from "lucide-react";

const supportMessage = "Olá, preciso de ajuda com a plataforma Cyprian.";
const whatsappUrl = `https://wa.me/5531972545430?text=${encodeURIComponent(supportMessage)}`;
export const SUPPORT_EMAIL = "suporte.altum@gmail.com";

export function ClienteHelp({ compact = false }: { compact?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label="Ajuda"
        title="Ajuda"
        onClick={() => dialog.current?.showModal()}
        className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-medium text-[var(--cliente-text-muted,#334155)] hover:bg-[var(--cliente-surface-hover,#f1f5f9)] ${compact ? "min-w-11" : "px-3"}`}
      >
        <CircleHelp size={18} aria-hidden="true" />
        {!compact && "Ajuda"}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-[var(--cliente-border,#cbd5e1)] bg-[var(--cliente-card,#fff)] p-5 text-[var(--cliente-text,#0f172a)] shadow-xl backdrop:bg-slate-950/50 sm:p-6"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="text-lg font-semibold">Ajuda da Cyprian</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Fechar ajuda"
            className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-[var(--cliente-surface-hover,#f1f5f9)]">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="mb-4 text-sm text-[var(--cliente-text-muted,#334155)]">
          Fale com nossa equipe. Inclua uma descrição do problema e o nome da tela.
        </p>
        <div className="grid gap-2">
          <a href={whatsappUrl} target="_blank" rel="noopener noreferrer"
            className="flex min-h-11 items-center gap-3 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800">
            <MessageCircle size={18} aria-hidden="true" /> Abrir WhatsApp em nova aba
          </a>
          <a href={`mailto:${SUPPORT_EMAIL}?subject=Ajuda%20com%20a%20Cyprian`}
            className="flex min-h-11 items-center gap-3 rounded-lg border border-[var(--cliente-border,#cbd5e1)] px-3 py-2 text-sm font-semibold hover:bg-[var(--cliente-surface-hover,#f1f5f9)]">
            <Mail size={18} aria-hidden="true" /> Abrir aplicativo de e-mail
          </a>
        </div>
        <p className="mt-4 break-words text-sm text-[var(--cliente-text-muted,#334155)]">
          {SUPPORT_EMAIL}
        </p>
      </dialog>
    </>
  );
}
