"use client";

import { ArrowUpRight, Copy, Mail, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import { clientSupportContactLinks, redactSupportText, SUPPORT_HANDOFF_LIMIT, type SupportHandoffReceipt } from "@/lib/client-support";
import { fetchInboxJson } from "@/lib/inbox-request";

type HandoffDraft = { summary: string; receipt: SupportHandoffReceipt | null };

function readDraft(key: string, origin: string): HandoffDraft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null");
    if (value?.origin === origin && typeof value.summary === "string") {
      const receipt = value.receipt;
      return {
        summary: value.summary.slice(0, SUPPORT_HANDOFF_LIMIT),
        receipt: typeof receipt?.message === "string" && /^CY-[A-F0-9]{12}$/.test(receipt.reference) ? receipt : null,
      };
    }
  } catch { /* The conversation provides the fallback draft. */ }
  return { summary: origin, receipt: null };
}

export function SupportHandoff({ tenantId, userId, initialSummary }: {
  tenantId: string; userId: string; initialSummary: string;
}) {
  const key = JSON.stringify(["cyprian-support-handoff", tenantId, userId]);
  const [draft, setDraft] = useState<HandoffDraft>({ summary: initialSummary, receipt: null });
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(readDraft(key, initialSummary));
    setRestored(true);
    return () => request.current?.abort();
  }, [key, initialSummary]);

  useEffect(() => {
    if (!restored) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({ ...draft, origin: initialSummary, summary: redactSupportText(draft.summary) }));
    } catch { /* The handoff is available when local storage is disabled. */ }
  }, [draft, initialSummary, key, restored]);

  const summary = redactSupportText(draft.summary.trim());
  const ready = draft.receipt;
  const outbound = ready?.message || summary;
  const contact = clientSupportContactLinks(ready ? `Suporte Cyprian · ${ready.reference}` : "Ajuda com a Cyprian",
    outbound || "Olá, preciso de ajuda com a Cyprian.");

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary || ready || request.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { response, payload } = await fetchInboxJson<SupportHandoffReceipt & { error?: string }>((timeout) =>
        authedFetch(`/api/client-portal/support/handoff?tenantId=${encodeURIComponent(tenantId)}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ summary }), signal: AbortSignal.any([controller.signal, timeout]),
        }), 15_000);
      if (controller.signal.aborted || auth.currentUser?.uid !== userId) return;
      if (!response.ok || !payload.reference || !payload.message) {
        setError(payload.error || "Não foi possível preparar o atendimento agora. Você pode usar o resumo nos canais de suporte.");
        return;
      }
      setDraft({ summary, receipt: payload });
      setMessage(`Protocolo ${payload.reference} preparado. Escolha por onde enviar a mensagem.`);
    } catch {
      if (!controller.signal.aborted) setError("A resposta demorou. Seu resumo continua disponível para enviar ou tentar novamente.");
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(outbound);
      setMessage("Resumo copiado.");
    } catch {
      if (!ready) setDraft({ summary, receipt: null });
      requestAnimationFrame(() => {
        textArea.current?.focus();
        textArea.current?.select();
      });
      setMessage("Resumo selecionado. Use o comando Copiar do seu dispositivo.");
    }
  }

  return <section className="grid gap-3">
    <div>
      <h3>Falar com uma pessoa</h3>
      <p>Revise o resumo da conversa antes de levar o caso ao suporte.</p>
    </div>
    <form onSubmit={prepare} className="grid gap-2">
      <label className="grid gap-1 text-sm font-semibold">
        {ready ? "Mensagem para o suporte" : "Resumo para o suporte"}
        <textarea ref={textArea} value={ready?.message ?? draft.summary} readOnly={Boolean(ready)} disabled={busy}
          onChange={(event) => { setDraft({ summary: event.target.value, receipt: null }); setError(""); }}
          rows={7} maxLength={ready ? undefined : SUPPORT_HANDOFF_LIMIT}
          className="w-full resize-y rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base font-normal" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {ready
          ? <button key="edit" type="button" className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-sm"
            onClick={(event) => {
              event.preventDefault();
              setDraft({ summary: draft.summary, receipt: null });
              setMessage("");
              textArea.current?.focus();
            }}>Editar resumo</button>
          : <button key="prepare" type="submit" disabled={busy || !summary} className="min-h-11 rounded-lg bg-[var(--cliente-primary)] px-3 text-sm font-semibold text-[var(--cliente-on-primary)] disabled:opacity-50">
            {busy ? "Preparando…" : "Preparar atendimento"}
          </button>}
        <button type="button" onClick={() => void copy()} disabled={!outbound || busy}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] px-3 text-sm disabled:opacity-50">
          <Copy size={15} aria-hidden="true" /> Copiar resumo
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <p role="status" className={message ? "" : "sr-only"}>{message}</p>
    </form>
    <div className="flex flex-wrap gap-2">
      {!busy ? <>
        <a href={contact.whatsappUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium">
          <MessageCircle size={16} aria-hidden="true" /> Abrir WhatsApp <ArrowUpRight size={14} aria-hidden="true" />
        </a>
        <a href={contact.emailUrl} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium">
          <Mail size={16} aria-hidden="true" /> Abrir e-mail
        </a>
      </> : null}
    </div>
  </section>;
}
