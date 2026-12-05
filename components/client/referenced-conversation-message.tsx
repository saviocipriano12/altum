"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { fetchInboxJson } from "@/lib/inbox-request";
import { selectReferencedMessage, referencedMessageChanged, isConversationMessageId } from "@/lib/conversation-source-link";

/** Kept separate from the paginated timeline: a direct lookup cannot fill its gaps. */
export function ReferencedConversationMessage<T extends { id: string; generation?: string; revision?: string }>({ tenantId, chatId, messageId, generation, expectedRevision, renderMessage, onClose }: {
  tenantId: string; chatId: string; messageId: string; generation?: string | null; expectedRevision?: string | null; renderMessage: (message: T) => ReactNode; onClose: () => void;
}) {
  const [item, setItem] = useState<T | null>(null), [busy, setBusy] = useState(true), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const message = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (item && document.activeElement === panel.current) message.current?.focus({ preventScroll: true });
  }, [item]);
  useEffect(() => {
    const request = new AbortController();
    setItem(null); setBusy(true); setError("");
    void (async () => {
      try {
        // Validate before creating a request; URL input never becomes a path segment.
        if (!isConversationMessageId(messageId)) throw new Error("Referência de mensagem inválida.");
        const { response, payload } = await fetchInboxJson<{ items?: T[] }>(signal => authedFetch(
          `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/messages?id=${encodeURIComponent(messageId)}`, { signal: AbortSignal.any([signal, request.signal]) }), 15000);
        if (!response.ok) throw new Error(response.status === 403 ? "Você não tem acesso a esta mensagem." : "Não foi possível abrir a mensagem.");
        const result = selectReferencedMessage(payload, messageId, generation);
        if (!request.signal.aborted) setItem(result);
      } catch (error) { if (!request.signal.aborted) setError(error instanceof Error ? error.message : "Não foi possível abrir a mensagem."); }
      finally { if (!request.signal.aborted) setBusy(false); }
    })();
    return () => request.abort();
  }, [tenantId, chatId, messageId, generation, attempt]);
  return <section ref={panel} tabIndex={-1} aria-label="Mensagem vinculada ao CRM"
    onKeyDown={event => {
      if (event.key === "Escape" && [panel.current, message.current].includes(event.target as HTMLElement)) onClose();
    }} className="max-h-[45%] shrink-0 overflow-y-auto border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
    <div className="mb-3 flex items-center justify-between gap-3 text-xs">
      <p className="font-semibold text-[var(--cliente-primary)]">Mensagem vinculada ao CRM</p>
      <button type="button" onClick={onClose} className="min-h-11 font-semibold">Fechar mensagem</button>
    </div>
    {busy ? <p role="status" className="text-xs">Abrindo mensagem…</p> : null}
    {error ? <div className="space-y-2 text-xs"><p role="alert">{error}</p><button type="button" onClick={() => {
      panel.current?.focus({ preventScroll: true });
      setAttempt(value => value + 1);
    }} className="min-h-11 font-semibold underline">Tentar novamente</button></div> : null}
    {item && referencedMessageChanged(item.revision, expectedRevision) ? <p role="status" className="mb-2 text-xs text-amber-700">Esta mensagem foi atualizada após o registro no CRM. Confira o conteúdo atual antes de usar a informação.</p> : null}
    {item && <article ref={message} tabIndex={-1} aria-label="Mensagem de origem">{renderMessage(item)}</article>}
  </section>;
}
