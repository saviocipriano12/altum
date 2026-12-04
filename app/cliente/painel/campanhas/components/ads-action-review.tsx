"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { ClientActionButton } from "@/app/cliente/painel/components/ui";

export function AdsActionReview({ platform, account, details, busy, error, approvalsHref, sent, uncertain, onClose, onSubmit }: {
  platform: "Meta Ads" | "Google Ads";
  account: string;
  details: { target: string; before: string; after: string };
  busy: boolean;
  error: string | null;
  approvalsHref: string;
  sent: boolean;
  uncertain: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} aria-labelledby="ads-review-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-[var(--cliente-card-text)] backdrop:bg-slate-950/45 sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-dvh sm:w-[26rem] sm:rounded-none">
    <h2 id="ads-review-title" className="text-xl font-semibold">Revisar mudança no {platform}</h2>
    <p className="mt-2 break-words text-sm text-[var(--cliente-card-text-muted)]">{account}</p>
    <p className="mt-4 break-words font-semibold">{details.target}</p>
    <dl className="mt-3 divide-y divide-[var(--cliente-border)] rounded-xl border border-[var(--cliente-border)] px-3 text-sm">
      <div className="grid grid-cols-2 gap-2 py-3"><dt>Antes</dt><dd className="break-words font-medium">{details.before}</dd></div>
      <div className="grid grid-cols-2 gap-2 py-3"><dt>Depois, se aplicada</dt><dd className="break-words font-medium">{details.after}</dd></div>
    </dl>
    {sent ? <p role="status" className="mt-4 text-sm font-semibold">Rascunho enviado. Aguardando aprovação.</p>
      : <p className="mt-4 text-sm text-[var(--cliente-card-text-muted)]">O envio cria um rascunho para aprovação. A mudança no {platform} requer uma etapa de aplicação.</p>}
    {error ? <p role="alert" className="mt-4 rounded-lg border border-[var(--cliente-border)] p-3 text-sm">{error}</p> : null}
    <div className="mt-5 flex flex-wrap gap-2">
      <ClientActionButton type="button" onClick={onClose} disabled={busy} autoFocus>{sent || uncertain ? "Fechar" : "Voltar"}</ClientActionButton>
      {sent || uncertain ? <Link href={approvalsHref} className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold underline">Abrir aprovações</Link>
        : <ClientActionButton type="button" tone="primary" onClick={onSubmit} disabled={busy}>
          {busy ? <><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Conferindo e enviando…</> : "Enviar para aprovação"}
        </ClientActionButton>}
    </div>
  </dialog>;
}
