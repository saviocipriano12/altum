"use client";

import { ArrowUpRight, Copy, Mail, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import {
  clientSupportContactLinks, redactSupportText, SUPPORT_HANDOFF_LIMIT, type SupportDeliveryState,
  type SupportHandoffReceipt, type SupportRequestEntry,
} from "@/lib/client-support";
import { fetchInboxJson } from "@/lib/inbox-request";

type Receipt = SupportHandoffReceipt & { delivery?: SupportDeliveryState };
type HandoffDraft = { summary: string; receipt: Receipt | null };
const deliveryLabel: Record<SupportDeliveryState, string> = {
  sent: "Encaminhado ao suporte",
  pending: "Envio em verificação",
  review: "Envio sem confirmação",
};
const secondary = "min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium disabled:opacity-50";
const primary = "min-h-11 rounded-lg bg-[var(--cliente-primary)] px-3 text-sm font-semibold text-[var(--cliente-on-primary)] disabled:opacity-50";

function requestUrl(tenantId: string) {
  return `/api/client-portal/support/handoff?tenantId=${encodeURIComponent(tenantId)}`;
}

async function saveRequest(tenantId: string, summary: string, send: boolean, signal: AbortSignal) {
  const { response, payload } = await fetchInboxJson<Receipt & { error?: string }>((timeout) =>
    authedFetch(requestUrl(tenantId), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(send ? { summary, action: "submit" } : { summary }),
      signal: AbortSignal.any([signal, timeout]),
    }), 15_000);
  if (!response.ok || !payload.reference || !payload.message || (send && !payload.delivery)) {
    throw new Error(payload.error || "Não foi possível registrar seu pedido agora. Seu resumo continua disponível.");
  }
  return payload;
}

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

export function SupportHandoff({ tenantId, userId, initialSummary, onRequested }: {
  tenantId: string; userId: string; initialSummary: string; onRequested: () => void;
}) {
  const key = JSON.stringify(["cyprian-support-handoff", tenantId, userId]);
  const [draft, setDraft] = useState<HandoffDraft>({ summary: initialSummary, receipt: null });
  const [restored, setRestored] = useState(false);
  const [action, setAction] = useState<"send" | "prepare" | null>(null);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const busy = action !== null;

  useEffect(() => {
    const saved = readDraft(key, initialSummary);
    setDraft(saved);
    if (saved.receipt?.delivery === "review") setContactsOpen(true);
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
  const delivery = ready?.delivery;
  const outbound = ready?.message || summary;
  const contact = clientSupportContactLinks(ready ? `Suporte Cyprian · ${ready.reference}` : "Ajuda com a Cyprian",
    outbound || "Olá, preciso de ajuda com a Cyprian.");

  async function prepare(send: boolean) {
    if (!summary || (!send && ready) || delivery === "sent" || delivery === "review" ||
        request.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    request.current = controller;
    setAction(send ? "send" : "prepare");
    setError("");
    setMessage("");
    try {
      const payload = await saveRequest(tenantId, summary, send, controller.signal);
      if (controller.signal.aborted || auth.currentUser?.uid !== userId) return;
      setDraft({ summary, receipt: payload });
      if (send) {
        if (payload.delivery === "review") setContactsOpen(true);
        onRequested();
      }
      else setMessage(`Protocolo ${payload.reference} preparado. Escolha por onde enviar a mensagem.`);
    } catch (issue) {
      if (!controller.signal.aborted) {
        if (send) {
          setContactsOpen(true);
          onRequested();
        }
        setError(issue instanceof Error && issue.name === "Error" ? issue.message
          : "A resposta demorou. Seu resumo continua disponível para tentar novamente.");
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setAction(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void prepare(true);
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
      <p>Revise o resumo antes de enviar. A equipe pode responder pelo e-mail da sua conta.</p>
    </div>
    <form onSubmit={submit} className="grid gap-2">
      <label className="grid gap-1 text-sm font-semibold">
        {ready ? "Mensagem para o suporte" : "Resumo para o suporte"}
        <textarea ref={textArea} value={ready?.message ?? draft.summary} readOnly={Boolean(ready)} disabled={busy}
          onChange={(event) => { setDraft({ summary: event.target.value, receipt: null }); setError(""); }}
          rows={6} maxLength={ready ? undefined : SUPPORT_HANDOFF_LIMIT} placeholder="Conte o que aconteceu"
          className="w-full resize-y rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base font-normal" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {delivery === "sent" || delivery === "review" ? null : (
          <button type="submit" disabled={busy || !summary} className={primary}>
            {action === "send" ? "Enviando…" : delivery === "pending" ? "Verificar ou tentar novamente" : "Enviar pedido"}
          </button>
        )}
        {ready && !delivery ? <button type="button" disabled={busy} className={secondary}
          onClick={() => {
            setDraft({ summary: draft.summary, receipt: null });
            setMessage("");
            textArea.current?.focus();
          }}>Editar resumo</button> : null}
        {delivery === "sent" || delivery === "review" ? <button type="button" className={secondary} onClick={() => {
          setDraft({ summary: "", receipt: null });
          setMessage("");
          setError("");
          textArea.current?.focus();
        }}>Novo pedido</button> : null}
      </div>
      {error && <p role="alert">{error}</p>}
      <p role="status" className={delivery || message ? "" : "sr-only"}>
        {message || (delivery && ready ? `${deliveryLabel[delivery]}. Protocolo ${ready.reference}.` : "")}
      </p>
    </form>
    {delivery === "sent" ? null : <details open={contactsOpen} onToggle={event => setContactsOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Outras formas de contato</summary>
      <div className="flex flex-wrap gap-2">
        {!ready ? <button type="button" disabled={!summary || busy} onClick={() => void prepare(false)} className={secondary}>
          {action === "prepare" ? "Preparando…" : "Preparar atendimento"}
        </button> : null}
        <button type="button" onClick={() => void copy()} disabled={!outbound || busy}
          className={`inline-flex items-center gap-1.5 ${secondary}`}>
          <Copy size={15} aria-hidden="true" /> Copiar resumo
        </button>
        <a href={contact.whatsappUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium">
          <MessageCircle size={16} aria-hidden="true" /> Abrir WhatsApp <ArrowUpRight size={14} aria-hidden="true" />
        </a>
        <a href={contact.emailUrl} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-medium">
          <Mail size={16} aria-hidden="true" /> Abrir e-mail
        </a>
      </div>
    </details>}
  </section>;
}

export function SupportRequestHistory({ tenantId, revision }: { tenantId: string; revision: number }) {
  const [expanded, setExpanded] = useState(false);
  const [entries, setEntries] = useState<SupportRequestEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const write = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const { response, payload } = await fetchInboxJson<{ requests?: SupportRequestEntry[]; error?: string }>((timeout) =>
          authedFetch(requestUrl(tenantId), { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(payload.requests)) throw new Error(payload.error || "Não foi possível consultar seus pedidos agora.");
        setEntries(payload.requests);
      } catch {
        if (!controller.signal.aborted) setError("Não foi possível consultar seus pedidos agora.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [expanded, refresh, revision, tenantId]);

  useEffect(() => () => write.current?.abort(), []);

  async function retry(entry: SupportRequestEntry) {
    if (write.current) return;
    const controller = new AbortController();
    write.current = controller;
    setRetrying(entry.reference);
    setError("");
    try {
      await saveRequest(tenantId, entry.summary, true, controller.signal);
      if (!controller.signal.aborted) setRefresh(current => current + 1);
    } catch (issue) {
      if (!controller.signal.aborted) setError(issue instanceof Error && issue.name === "Error" ? issue.message : "Não foi possível conferir o envio agora.");
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setRetrying("");
    }
  }

  return <details onToggle={event => setExpanded(event.currentTarget.open)}
    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4">
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Meus pedidos ao suporte</summary>
    <div className="grid gap-3 pb-3 text-sm">
      {loading ? <p role="status">Consultando seus pedidos…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!loading && !error && entries?.length === 0 ? <p>Nenhum pedido aberto por aqui.</p> : null}
      {entries?.length ? <ul className="divide-y divide-[var(--cliente-border)]">{entries.map(entry => (
        <li key={entry.reference} className="grid gap-2 py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <strong>{entry.reference}</strong>
            <span>{deliveryLabel[entry.delivery]}</span>
          </div>
          {entry.requestedAt ? <time dateTime={entry.requestedAt} className="text-[var(--cliente-text-muted)]">
            {new Date(entry.requestedAt).toLocaleDateString("pt-BR")}
          </time> : null}
          <details>
            <summary className="cursor-pointer py-2">Ver relato</summary>
            <p className="whitespace-pre-wrap break-words">{entry.summary}</p>
          </details>
          {entry.delivery === "pending" ? <button type="button" disabled={Boolean(retrying)}
            className={`justify-self-start ${secondary}`} onClick={() => void retry(entry)}>
            {retrying === entry.reference ? "Conferindo…" : "Verificar ou tentar novamente"}
          </button> : null}
          {entry.delivery === "review" ? <a className={`inline-flex items-center justify-self-start ${secondary}`}
            href={clientSupportContactLinks(`Suporte Cyprian · ${entry.reference}`, entry.message).emailUrl}>
            Conferir pelo e-mail
          </a> : null}
        </li>
      ))}</ul> : null}
      <button type="button" disabled={loading} onClick={() => setRefresh(current => current + 1)}
        className={`justify-self-start ${secondary}`}>Atualizar pedidos</button>
    </div>
  </details>;
}
