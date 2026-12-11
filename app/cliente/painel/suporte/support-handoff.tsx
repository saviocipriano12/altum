"use client";

import { ArrowUpRight, Copy, Mail, MessageCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { auth } from "@/firebaseConfig";
import { authedFetch } from "@/app/lib/authed-fetch";
import {
  clientSupportContactLinks, redactSupportText, supportRequestHref, SUPPORT_HANDOFF_LIMIT, type SupportDeliveryState,
  type ClientSupportCase, type SupportCaseActivity, type SupportHandoffReceipt, type SupportRequestEntry, type SupportRequestPage,
  type SupportRequestUpdate, type SupportTeamReply,
  type SupportChargeReference,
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

async function saveRequest(tenantId: string, summary: string, send: boolean, signal: AbortSignal, charge?: SupportChargeReference) {
  const { response, payload } = await fetchInboxJson<Receipt & { error?: string }>((timeout) =>
    authedFetch(requestUrl(tenantId), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ summary, charge, ...(send ? { action: "submit" } : {}) }),
      signal: AbortSignal.any([signal, timeout]),
    }), 15_000);
  if (!response.ok || !payload.reference || !payload.message || (send && !payload.delivery)) {
    throw new Error(payload.error || "Não foi possível registrar seu pedido agora. Seu resumo continua disponível.");
  }
  return payload;
}

async function retryRequest(tenantId: string, reference: string, signal: AbortSignal) {
  const { response, payload } = await fetchInboxJson<Receipt & { error?: string }>((timeout) =>
    authedFetch(requestUrl(tenantId) + "&" + new URLSearchParams({ reference }), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retry" }), signal: AbortSignal.any([signal, timeout]),
    }), 15_000);
  if (!response.ok || payload.reference !== reference || !payload.delivery || typeof payload.message !== "string") {
    throw new Error(payload.error || "Não foi possível conferir o envio agora.");
  }
  return { reference: payload.reference, message: payload.message, delivery: payload.delivery };
}

async function loadRequestPage(tenantId: string, signal: AbortSignal, cursor?: string) {
  const query = cursor ? "&" + new URLSearchParams({ cursor }) : "";
  const { response, payload } = await fetchInboxJson<SupportRequestPage & { error?: string }>((timeout) =>
    authedFetch(requestUrl(tenantId) + query, { signal: AbortSignal.any([signal, timeout]) }), 15_000);
  if (!response.ok || !Array.isArray(payload.requests)) throw new Error(payload.error || "Não foi possível consultar seus pedidos agora.");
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

export function SupportHandoff({ tenantId, userId, initialSummary, onRequested, charge, originScope = [], fixedSummary = false }: {
  tenantId: string; userId: string; initialSummary: string; onRequested?: () => void; charge?: SupportChargeReference;
  originScope?: readonly string[]; fixedSummary?: boolean;
}) {
  const key = JSON.stringify(["cyprian-support-handoff", tenantId, userId,
    ...(charge ? [charge.kind, charge.id] : originScope), ...(fixedSummary ? [initialSummary] : [])]);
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

  const summary = fixedSummary ? initialSummary : redactSupportText(draft.summary.trim());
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
      const payload = send && delivery === "pending" && ready
        ? await retryRequest(tenantId, ready.reference, controller.signal)
        : await saveRequest(tenantId, summary, send, controller.signal, charge);
      if (controller.signal.aborted || auth.currentUser?.uid !== userId) return;
      setDraft({ summary, receipt: payload });
      if (send) {
        if (payload.delivery === "review") setContactsOpen(true);
        onRequested?.();
      }
      else setMessage(`Protocolo ${payload.reference} preparado. Escolha por onde enviar a mensagem.`);
    } catch (issue) {
      if (!controller.signal.aborted) {
        if (send) {
          setContactsOpen(true);
          onRequested?.();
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
      <p>{fixedSummary ? "A equipe vai orientar a troca pelo protocolo. Mantenha os dados do cartão fora das mensagens."
        : "Revise o resumo antes de enviar. A equipe pode responder pelo e-mail da sua conta."}</p>
      {charge && !ready && <p>O pedido inclui a referência da cobrança consultada.</p>}
    </div>
    <form onSubmit={submit} className="grid gap-2">
      <label className="grid gap-1 text-sm font-semibold">
        {ready ? "Mensagem para o suporte" : fixedSummary ? "Pedido de troca de cartão" : "Resumo para o suporte"}
        <textarea ref={textArea} value={ready?.message ?? (fixedSummary ? initialSummary : draft.summary)}
          readOnly={fixedSummary || Boolean(ready)} disabled={busy}
          onChange={(event) => { setDraft({ summary: event.target.value, receipt: null }); setError(""); }}
          rows={fixedSummary && !ready ? 3 : 6} maxLength={ready ? undefined : SUPPORT_HANDOFF_LIMIT} placeholder="Conte o que aconteceu"
          className="w-full resize-y rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base font-normal" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {delivery === "sent" || delivery === "review" ? null : (
          <button type="submit" disabled={busy || !summary} className={primary}>
            {action === "send" ? "Enviando…" : delivery === "pending" ? "Verificar ou tentar novamente" : "Enviar pedido"}
          </button>
        )}
        {ready && !delivery && !fixedSummary ? <button type="button" disabled={busy} className={secondary}
          onClick={() => {
            setDraft({ summary: draft.summary, receipt: null });
            setMessage("");
            textArea.current?.focus();
          }}>Editar resumo</button> : null}
        {!fixedSummary && (delivery === "sent" || delivery === "review") ? <button type="button" className={secondary} onClick={() => {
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
    {fixedSummary && ready && delivery === "sent" ? <Link href={supportRequestHref(tenantId, ready.reference)}
      className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold underline">Acompanhar protocolo</Link> : null}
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

function SupportRequestDetails({ entry, tenantId, userId }: {
  entry: SupportRequestEntry; tenantId: string; userId: string;
}) {
  const [opened, setOpened] = useState(false);
  return <details onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary className="min-h-11 cursor-pointer py-3">{entry.delivery === "sent" ? "Ver conversa do pedido" : "Ver relato"}</summary>
    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{entry.summary}</p>
    {opened && entry.delivery === "sent" ? <SupportRequestUpdates reference={entry.reference} tenantId={tenantId} userId={userId} /> : null}
  </details>;
}

export function SupportRequestUpdates({ tenantId, userId, reference, direct = false, focusedReplyId }: {
  tenantId: string; userId: string; reference: string; direct?: boolean; focusedReplyId?: string;
}) {
  const storageKey = JSON.stringify(["cyprian-support-update", tenantId, userId, reference]);
  const url = requestUrl(tenantId) + "&reference=" + encodeURIComponent(reference);
  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(storageKey)?.slice(0, SUPPORT_HANDOFF_LIMIT) || ""; }
    catch { return ""; }
  });
  const activityUrl = focusedReplyId ? url + "&reply=" + encodeURIComponent(focusedReplyId) : url;
  const [updates, setUpdates] = useState<SupportCaseActivity["updates"] | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [highlightedReply, setHighlightedReply] = useState<SupportTeamReply | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [sendError, setSendError] = useState("");
  const [contactSummary, setContactSummary] = useState("");
  const [sending, setSending] = useState("");
  const [message, setMessage] = useState("");
  const write = useRef<AbortController | null>(null);
  const older = useRef<AbortController | null>(null);

  function changeDraft(value: string) {
    setDraft(value);
    try {
      if (value) sessionStorage.setItem(storageKey, redactSupportText(value));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The draft is still available while this page is open. */ }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoadError("");
      try {
        const { response, payload } = await fetchInboxJson<ClientSupportCase & { error?: string }>((timeout) =>
          authedFetch(activityUrl, { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
        if (!response.ok || !Array.isArray(payload.updates)) {
          if (!controller.signal.aborted) {
            setReport(null);
            setHighlightedReply(null);
            setLoadError(response.status === 404 ? "Pedido não encontrado nesta conta." : "Não foi possível consultar as mensagens deste pedido.");
          }
          return;
        }
        if (!controller.signal.aborted) {
          setUpdates(payload.updates);
          setCursor(payload.nextUpdateCursor);
          setReport(payload.report);
          setHighlightedReply(payload.highlightedReply);
        }
      } catch {
        if (!controller.signal.aborted) setLoadError("Não foi possível consultar as mensagens deste pedido.");
      }
    }
    void load();
    return () => controller.abort();
  }, [activityUrl, reload]);

  useEffect(() => () => { write.current?.abort(); older.current?.abort(); }, []);

  async function loadOlder() {
    if (!cursor || older.current || write.current) return;
    const controller = new AbortController();
    older.current = controller;
    setLoadingOlder(true);
    setLoadError("");
    try {
      const { response, payload } = await fetchInboxJson<SupportCaseActivity>((timeout) =>
        authedFetch(url + "&updateCursor=" + encodeURIComponent(cursor),
          { signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
      if (!response.ok || !Array.isArray(payload.updates)) throw new Error();
      if (!controller.signal.aborted) {
        setUpdates(current => {
          const items = current || [];
          const present = new Set(items.map(item => item.id));
          return [...items, ...payload.updates.filter(item => !present.has(item.id))];
        });
        setCursor(payload.nextUpdateCursor);
      }
    } catch {
      if (!controller.signal.aborted) setLoadError("Não foi possível carregar as mensagens anteriores.");
    } finally {
      if (older.current === controller) older.current = null;
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }

  function refreshActivity() {
    if (older.current || write.current) return;
    setUpdates(null);
    setCursor(null);
    setLoadError("");
    setReload(current => current + 1);
  }

  async function send(summary: string, updateId?: string) {
    if (!summary.trim() || write.current || older.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    write.current = controller;
    setSending(updateId || "draft");
    setSendError("");
    setContactSummary("");
    setMessage("");
    try {
      const { response, payload } = await fetchInboxJson<{ update?: SupportRequestUpdate; error?: string }>((timeout) =>
        authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "submit", summary }), signal: AbortSignal.any([controller.signal, timeout]) }), 15_000);
      if (controller.signal.aborted) return;
      const update = payload.update;
      if (response.status === 503) setContactSummary(redactSupportText(summary));
      if (!response.ok || !update) throw new Error(payload.error || "Não foi possível confirmar o complemento.");
      setUpdates(current => {
        const items = current || [];
        return items.some(item => item.id === update.id)
          ? items.map(item => item.id === update.id ? update : item)
          : [update, ...items];
      });
      if (!updateId) changeDraft("");
      setMessage(update.delivery === "sent" ? "Complemento encaminhado ao suporte." : deliveryLabel[update.delivery] + ".");
    } catch (error) {
      if (!controller.signal.aborted) {
        setSendError(error instanceof Error && error.name === "Error" && error.message
          ? error.message : "Não foi possível confirmar o envio. Tente novamente com o mesmo texto.");
      }
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setSending("");
    }
  }

  const visibleUpdates = highlightedReply ? updates?.filter(update => update.id !== highlightedReply.id) : updates;

  return <div className={direct ? "grid min-w-0 gap-4" : "mt-4 grid min-w-0 gap-3 border-t border-[var(--cliente-border)] pt-4"}>
    {highlightedReply ? <section aria-label="Resposta da equipe" className="grid gap-2 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-surface-hover)] p-4">
      <h2 className="font-semibold">Resposta da equipe</h2>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{highlightedReply.summary}</p>
      {highlightedReply.requestedAt ? <time className="text-xs text-[var(--cliente-text-muted)]" dateTime={highlightedReply.requestedAt}>
        {new Date(highlightedReply.requestedAt).toLocaleDateString("pt-BR")}
      </time> : null}
    </section> : null}
    {direct && report ? <details className="min-w-0">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Ver relato original</summary>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{report}</p>
    </details> : null}
    {loadError ? <div className="grid gap-2">
      <p role="alert">{loadError}</p>
    </div> : updates === null ? <p role="status">Consultando mensagens…</p> : null}
    {visibleUpdates?.length ? <div className="grid gap-2">
      <p className="font-semibold">{highlightedReply ? "Outras mensagens do pedido" : "Mensagens do pedido"}</p>
      <ul className="grid gap-2">{visibleUpdates.map(update => <li key={update.id}
        className="grid min-w-0 gap-1 rounded-lg border border-[var(--cliente-border)] p-3">
        <p className="font-semibold">{update.source === "team" ? "Equipe Cyprian" : "Você"}</p>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{update.summary}</p>
        <div className="flex flex-wrap gap-x-2 text-xs text-[var(--cliente-text-muted)]">
          {update.source !== "team" ? <span>{deliveryLabel[update.delivery]}</span> : null}
          {update.requestedAt ? <time dateTime={update.requestedAt}>{new Date(update.requestedAt).toLocaleDateString("pt-BR")}</time> : null}
        </div>
        {update.source !== "team" && update.delivery === "pending" ? <button type="button" disabled={Boolean(sending) || loadingOlder} className={`mt-1 justify-self-start ${secondary}`}
          onClick={() => void send(update.summary, update.id)}>{sending === update.id ? "Conferindo…" : "Verificar envio do complemento"}</button> : null}
        {update.source !== "team" && update.delivery === "review" ? <a className={`mt-1 inline-flex items-center justify-self-start ${secondary}`}
          href={clientSupportContactLinks(`Suporte Cyprian · ${reference}`, `Olá, podem conferir o complemento ao protocolo ${reference}?\n\n${update.summary}`).emailUrl}>
          Conferir pelo e-mail
        </a> : null}
      </li>)}</ul>
    </div> : null}
    <div className="flex flex-wrap gap-2">
      {cursor ? <button type="button" disabled={Boolean(sending) || loadingOlder} className={secondary}
        onClick={() => void loadOlder()}>{loadingOlder ? "Consultando…" : "Ver mensagens anteriores"}</button> : null}
      <button type="button" disabled={Boolean(sending) || loadingOlder || (updates === null && !loadError)}
        className={secondary} onClick={refreshActivity}>Atualizar conversa</button>
    </div>
    {!direct || report !== null ? <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void send(draft); }}>
      <label htmlFor={`support-update-${reference}`} className="font-semibold">Adicionar informação ao pedido</label>
      <p id={`support-update-help-${reference}`} className="text-[var(--cliente-text-muted)]">As respostas publicadas pela equipe aparecem neste pedido.</p>
      <textarea id={`support-update-${reference}`} rows={3} maxLength={SUPPORT_HANDOFF_LIMIT} value={draft}
        aria-describedby={`support-update-help-${reference}`}
        readOnly={Boolean(sending)} onChange={event => changeDraft(event.currentTarget.value)}
        className="min-w-0 w-full rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base" />
      <button type="submit" disabled={!draft.trim() || Boolean(sending) || loadingOlder || (updates === null && !loadError)} className={`justify-self-start ${primary}`}>
        {sending === "draft" ? "Enviando…" : "Enviar complemento"}
      </button>
      {sendError ? <p role="alert">{sendError}</p> : null}
      {contactSummary ? <a className={`inline-flex items-center justify-self-start ${secondary}`}
        href={clientSupportContactLinks(`Suporte Cyprian · ${reference}`, `Complemento ao protocolo ${reference}\n\n${contactSummary}`).emailUrl}>
        Abrir e-mail com o complemento
      </a> : null}
      {message ? <p role="status">{message}</p> : null}
    </form> : null}
  </div>;
}

export function SupportRequestHistory({ tenantId, userId, revision, initiallyOpen = false }: {
  tenantId: string; userId: string; revision: number; initiallyOpen?: boolean;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [entries, setEntries] = useState<SupportRequestEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const nextPage = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    async function load() {
      nextPage.current?.abort();
      nextPage.current = null;
      setMoreLoading(false);
      setNextCursor(null);
      setLoading(true);
      setError("");
      try {
        const payload = await loadRequestPage(tenantId, controller.signal);
        if (controller.signal.aborted) return;
        setEntries(payload.requests);
        setNextCursor(payload.nextCursor);
      } catch {
        if (!controller.signal.aborted) setError("Não foi possível consultar seus pedidos agora.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => {
      controller.abort();
      nextPage.current?.abort();
    };
  }, [expanded, refresh, revision, tenantId]);

  useEffect(() => () => write.current?.abort(), []);

  async function retry(entry: SupportRequestEntry) {
    if (write.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    write.current = controller;
    setRetrying(entry.reference);
    setError("");
    try {
      const receipt = await retryRequest(tenantId, entry.reference, controller.signal);
      if (!controller.signal.aborted) setEntries(current => current?.map(item => item.reference === receipt.reference
        ? { ...item, delivery: receipt.delivery } : item) ?? null);
    } catch (issue) {
      if (!controller.signal.aborted) setError(issue instanceof Error && issue.name === "Error" ? issue.message : "Não foi possível conferir o envio agora.");
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setRetrying("");
    }
  }

  async function loadMore() {
    if (!nextCursor || nextPage.current || auth.currentUser?.uid !== userId) return;
    const controller = new AbortController();
    nextPage.current = controller;
    setMoreLoading(true);
    setError("");
    try {
      const payload = await loadRequestPage(tenantId, controller.signal, nextCursor);
      if (controller.signal.aborted) return;
      setEntries(current => {
        const entries = current ?? [];
        const existing = new Set(entries.map(item => item.reference));
        return [...entries, ...payload.requests.filter(item => !existing.has(item.reference))];
      });
      setNextCursor(payload.nextCursor);
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível consultar os pedidos anteriores agora.");
    } finally {
      if (nextPage.current === controller) {
        nextPage.current = null;
        if (!controller.signal.aborted) setMoreLoading(false);
      }
    }
  }

  return <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}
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
            <span aria-live="polite">{entry.lastTeamReplyAt ? "Com resposta da equipe" : deliveryLabel[entry.delivery]}</span>
          </div>
          {entry.requestedAt ? <time dateTime={entry.requestedAt} className="text-[var(--cliente-text-muted)]">
            {new Date(entry.requestedAt).toLocaleDateString("pt-BR")}
          </time> : null}
          <SupportRequestDetails entry={entry} tenantId={tenantId} userId={userId} />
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
      <div className="flex flex-wrap gap-2">
        {nextCursor ? <button type="button" disabled={moreLoading || loading} onClick={() => void loadMore()}
          className={secondary}>{moreLoading ? "Consultando…" : "Ver pedidos anteriores"}</button> : null}
        <button type="button" disabled={loading || moreLoading || Boolean(retrying)} onClick={() => setRefresh(current => current + 1)}
          className={secondary}>Atualizar pedidos</button>
      </div>
    </div>
  </details>;
}
