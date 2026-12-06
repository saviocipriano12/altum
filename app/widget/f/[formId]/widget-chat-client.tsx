"use client";

import { type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, Loader2, MessageCircle, Send } from "lucide-react";
import {
  isCaptureFieldVisible,
  type CaptureFieldDefinition,
} from "@/lib/capture-form";
import { CaptureField, DynamicField, ReturnToSite } from "@/components/public-capture-fields";
import { fetchInboxJson } from "@/lib/inbox-request";
import styles from "./widget-chat.module.css";

type Props = {
  formId: string;
  title: string;
  description: string;
  greeting?: string;
  startLabel?: string;
  requirePhone?: boolean;
  requireEmail?: boolean;
  collectCompany?: boolean;
  collectMessage?: boolean;
  fields?: CaptureFieldDefinition[];
};

type MessageItem = {
  id: string;
  sender: "client" | "agent";
  author?: "assistant" | "service";
  text: string;
  createdAt?: string | null;
  requestId?: string;
};

type HistoryPage = { items?: MessageItem[]; olderCursor?: string | null; confirmedRequestId?: string };
type Reply = { text: string; requestId?: string };
type ContactFields = { nome: string; email: string; telefone: string; empresa: string; mensagem: string };
type StartAttempt = ContactFields & {
  requestId: string;
  customFields: Record<string, string | number | boolean>;
} & Record<string, unknown>;

function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function startKey(formId: string) {
  return `cyprian_site_start_${formId}`;
}

function saveStart(formId: string, attempt: StartAttempt | null) {
  try {
    if (attempt) sessionStorage.setItem(startKey(formId), JSON.stringify(attempt));
    else sessionStorage.removeItem(startKey(formId));
  } catch { /* A tentativa continua disponível até fechar a página. */ }
}

function replyKey(chatId: string) {
  return `cyprian_site_reply_${chatId}`;
}

function saveReply(chatId: string, draft: Reply) {
  try {
    if (draft.text) sessionStorage.setItem(replyKey(chatId), JSON.stringify(draft));
    else sessionStorage.removeItem(replyKey(chatId));
  } catch { /* A conversa continua utilizável sem armazenamento local. */ }
}

function historyRequest(chatId: string, token: string, signal: AbortSignal, { before, pending }: {
  before?: string; pending?: string;
} = {}) {
  const params = new URLSearchParams({ token, limit: "40" });
  if (before) params.set("before", before);
  if (pending) params.set("pending", pending);
  return fetch(`/api/public/chats/${encodeURIComponent(chatId)}/messages?${params}`, { cache: "no-store", signal });
}

function mergeMessages(first: MessageItem[], second: MessageItem[]) {
  const byId = new Map(first.map((item) => [item.id, item]));
  let changed = false;
  for (const item of second) {
    const previous = byId.get(item.id);
    if (previous?.createdAt === item.createdAt && previous?.text === item.text && previous?.sender === item.sender &&
        previous?.author === item.author && previous?.requestId === item.requestId) continue;
    byId.set(item.id, item);
    changed = true;
  }
  if (!changed) return first;
  return [...byId.values()].sort((left, right) => (left.createdAt || "").localeCompare(right.createdAt || ""));
}

function storageKey(formId: string) {
  return `altum_widget_chat_${formId}`;
}

function formatDate(value?: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export default function WidgetChatClient({
  formId,
  title,
  description,
  greeting,
  startLabel,
  requirePhone,
  requireEmail,
  collectCompany,
  collectMessage,
  fields = [],
}: Props) {
  const searchParams = useSearchParams();
  const [booting, setBooting] = useState(true);
  const [intakeStatus, setIntakeStatus] = useState<"editing" | "sending" | "retrying" | "unconfirmed" | "closed">("editing");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chatId, setChatId] = useState("");
  const [token, setToken] = useState("");
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [history, setHistory] = useState<"loading" | "ready" | "unavailable">("loading");
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [identity, setIdentity] = useState<ContactFields>({
    nome: "",
    email: "",
    telefone: "",
    empresa: "",
    mensagem: "",
  });
  const [customFields, setCustomFields] = useState<Record<string, string | number | boolean>>({});
  const [reply, setReply] = useState<Reply>({ text: "" });
  const currentReply = useRef<Reply>({ text: "" });
  const questionPanel = useRef<HTMLFieldSetElement>(null);
  const startRequest = useRef<AbortController | null>(null);
  const pendingStart = useRef<StartAttempt | null>(null);
  const messageRequest = useRef<AbortController | null>(null);
  const olderRequest = useRef<AbortController | null>(null);
  const historyInitialized = useRef(false);
  const refreshHistory = useRef<(() => void) | null>(null);
  const followLatest = useRef(true);
  const restoreScroll = useRef<{ height: number; top: number } | null>(null);
  const messagesPanel = useRef<HTMLDivElement>(null);
  const previousQuestion = useRef(0);

  useEffect(() => () => {
    startRequest.current?.abort();
    messageRequest.current?.abort();
    olderRequest.current?.abort();
  }, [formId]);

  useEffect(() => {
    try {
      let stored: string | null = null;
      try { stored = localStorage.getItem(storageKey(formId)); } catch { /* An embed may only allow tab-scoped storage. */ }
      stored ||= sessionStorage.getItem(storageKey(formId));
      const parsed = stored ? JSON.parse(stored) as { chatId?: string; token?: string } : null;
      if (parsed?.chatId && parsed.token) {
        setChatId(parsed.chatId);
        setToken(parsed.token);
        saveStart(formId, null);
        const savedReply = JSON.parse(sessionStorage.getItem(replyKey(parsed.chatId)) || "null") as Reply | null;
        if (savedReply && typeof savedReply.text === "string") {
          const recovered = {
            text: savedReply.text.slice(0, 4000),
            requestId: typeof savedReply.requestId === "string" && /^[a-z0-9-]{24,48}$/i.test(savedReply.requestId) ? savedReply.requestId : undefined,
          };
          currentReply.current = recovered;
          setReply(recovered);
        }
        setBooting(false);
        return;
      }
    } catch {
      // A tentativa em andamento usa o armazenamento da aba.
    }
    try {
      const raw = sessionStorage.getItem(startKey(formId));
      const attempt = raw && raw.length < 80000 ? JSON.parse(raw) as StartAttempt : null;
      if (attempt && /^[a-f0-9]{32}$/.test(attempt.requestId) && [attempt.nome, attempt.email, attempt.telefone, attempt.empresa, attempt.mensagem].every(value => typeof value === "string")) {
        pendingStart.current = attempt;
        setIdentity({ nome: attempt.nome, email: attempt.email, telefone: attempt.telefone, empresa: attempt.empresa, mensagem: attempt.mensagem });
        setCustomFields(Object.fromEntries(Object.entries(attempt.customFields || {}).filter(([, value]) =>
          typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        )));
        setIntakeStatus("unconfirmed");
      }
    } catch { /* Um rascunho inválido não impede uma nova conversa. */ }
    finally { setBooting(false); }
  }, [formId]);

  useEffect(() => {
    if (!chatId || !token) return;

    const controller = new AbortController();
    let loading = false;

    async function load() {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const { response, payload } = await fetchInboxJson<HistoryPage>(signal =>
          historyRequest(chatId, token, AbortSignal.any([signal, controller.signal]), { pending: currentReply.current.requestId }), 12000);
        if (controller.signal.aborted) return;
        if (response.ok && Array.isArray(payload.items)) {
          const items = payload.items;
          setMessages(current => mergeMessages(current, items));
          if (!historyInitialized.current) {
            setOlderCursor(payload.olderCursor || null);
            historyInitialized.current = true;
          }
          setHistory("ready");
          const pendingId = currentReply.current.requestId;
          if (pendingId && (payload.confirmedRequestId === pendingId || items.some(item => item.requestId === pendingId))) {
            const empty = { text: "" };
            currentReply.current = empty;
            setReply(empty);
            saveReply(chatId, empty);
            setError(null);
          }
        } else if (response.status === 404) {
          setChatId("");
          setToken("");
          setMessages([]);
          setOlderCursor(null);
          setHistory("loading");
          currentReply.current = { text: "" };
          setReply(currentReply.current);
          olderRequest.current?.abort();
          setLoadingOlder(false);
          setOlderError(false);
          historyInitialized.current = false;
          followLatest.current = true;
          setAwayFromLatest(false);
          saveReply(chatId, { text: "" });
          try { localStorage.removeItem(storageKey(formId)); } catch { /* Storage can be disabled inside an embed. */ }
          try { sessionStorage.removeItem(storageKey(formId)); } catch { /* Storage can be disabled inside an embed. */ }
          setError("A conversa anterior não está mais disponível. Você pode iniciar outra.");
        } else {
          setHistory("unavailable");
        }
      } catch {
        if (!controller.signal.aborted) setHistory("unavailable");
      } finally {
        loading = false;
      }
    }

    function refreshWhenVisible() {
      if (document.visibilityState !== "hidden") void load();
    }

    refreshHistory.current = refreshWhenVisible;
    refreshWhenVisible();
    const interval = window.setInterval(refreshWhenVisible, 5000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);

    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
      refreshHistory.current = null;
    };
  }, [chatId, formId, token]);

  const hasConversation = useMemo(() => Boolean(chatId && token), [chatId, token]);
  const visibleFields = useMemo(
    () => fields.filter((field) => isCaptureFieldVisible(field, customFields)),
    [customFields, fields]
  );
  const questions: Array<{ key: string; label: string; required: boolean; type?: string; autoComplete?: string; field?: CaptureFieldDefinition }> = [
    { key: "nome", label: "Nome", required: true, autoComplete: "name" },
    { key: "telefone", label: "Telefone", required: Boolean(requirePhone), type: "tel", autoComplete: "tel" },
    { key: "email", label: "E-mail", required: Boolean(requireEmail), type: "email", autoComplete: "email" },
    ...(collectCompany !== false ? [{ key: "empresa", label: "Empresa", required: false, autoComplete: "organization" }] : []),
    ...visibleFields.map(field => ({ key: field.id, label: field.label, required: field.required, field })),
    ...(collectMessage !== false ? [{ key: "mensagem", label: "Como podemos ajudar?", required: false }] : []),
  ];
  const index = Math.min(questionIndex, questions.length - 1);
  const question = questions[index];
  const lastQuestion = index === questions.length - 1;

  useEffect(() => {
    if (previousQuestion.current !== index) {
      questionPanel.current?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    }
    previousQuestion.current = index;
  }, [index]);

  useLayoutEffect(() => {
    const panel = messagesPanel.current;
    if (!panel) return;
    if (restoreScroll.current) {
      panel.scrollTop = restoreScroll.current.top + panel.scrollHeight - restoreScroll.current.height;
      restoreScroll.current = null;
    } else if (followLatest.current) {
      panel.scrollTop = panel.scrollHeight;
    }
  }, [messages]);
  const attributionParams = useMemo(
    () => ({
      utmSource: searchParams.get("utm_source") || "",
      utmMedium: searchParams.get("utm_medium") || "",
      utmCampaign: searchParams.get("utm_campaign") || "",
      utmTerm: searchParams.get("utm_term") || "",
      utmContent: searchParams.get("utm_content") || "",
      gclid: searchParams.get("gclid") || "",
      fbclid: searchParams.get("fbclid") || "",
      landingPage: typeof window !== "undefined" ? window.location.href : "",
      referrer: typeof document !== "undefined" ? document.referrer : "",
    }),
    [searchParams]
  );

  async function advance(event: FormEvent) {
    event.preventDefault();
    if (startRequest.current || intakeStatus !== "editing") return;
    const value = question.field ? customFields[question.key] : identity[question.key as keyof typeof identity];
    if (question.required && (typeof value === "boolean" ? !value : !String(value ?? "").trim())) {
      setError(`Preencha ${question.label} para continuar.`);
      questionPanel.current?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
      return;
    }
    setError(null);
    if (!lastQuestion) {
      setQuestionIndex(index + 1);
      return;
    }

    await openConversation({
      ...identity, customFields: Object.fromEntries(visibleFields.map(field => [field.id, customFields[field.id]])),
      ...attributionParams, requestId: newRequestId(),
    });
  }

  async function openConversation(attempt: StartAttempt, retrying = false) {
    if (startRequest.current) return;
    const controller = new AbortController();
    startRequest.current = controller;
    pendingStart.current = attempt;
    saveStart(formId, attempt);
    setError(null);
    setIntakeStatus(retrying ? "retrying" : "sending");
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; chatId?: string; token?: string }>(signal =>
        fetch(`/api/public/forms/${encodeURIComponent(formId)}/chat/start`, {
          method: "POST",
          signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(attempt),
        }), 15000);
      if (controller.signal.aborted) return;
      if (response.status === 403 || response.status === 404) {
        pendingStart.current = null;
        saveStart(formId, null);
        setIntakeStatus("closed");
        return;
      }
      if (response.status === 429) {
        setError("Aguarde alguns minutos antes de tentar novamente.");
        setIntakeStatus("unconfirmed");
        return;
      }
      if (response.status >= 400 && response.status < 500) {
        pendingStart.current = null;
        saveStart(formId, null);
        setQuestionIndex(0);
        setIntakeStatus("editing");
        setError(payload.error || "Falha ao iniciar conversa.");
        return;
      }
      if (!response.ok || !payload.chatId || !payload.token) throw new Error();

      setChatId(payload.chatId);
      setToken(payload.token);
      const savedSession = JSON.stringify({ chatId: payload.chatId, token: payload.token });
      try {
        localStorage.setItem(storageKey(formId), savedSession);
      } catch {
        try { sessionStorage.setItem(storageKey(formId), savedSession); } catch { /* A conversa continua aberta nesta página. */ }
      }
      pendingStart.current = null;
      saveStart(formId, null);
      setIdentity((current) => ({ ...current, mensagem: "" }));
      setIntakeStatus("editing");
    } catch {
      if (!controller.signal.aborted) setIntakeStatus("unconfirmed");
    } finally {
      startRequest.current = null;
    }
  }

  async function loadOlderMessages() {
    if (!olderCursor || olderRequest.current) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderError(false);
    setLoadingOlder(true);
    try {
      const { response, payload } = await fetchInboxJson<HistoryPage>(signal =>
        historyRequest(chatId, token, AbortSignal.any([signal, controller.signal]), { before: olderCursor }), 12000);
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload.items)) throw new Error();
      const panel = messagesPanel.current;
      if (panel) restoreScroll.current = { height: panel.scrollHeight, top: panel.scrollTop };
      const items = payload.items;
      setMessages(current => mergeMessages(items, current));
      setOlderCursor(payload.olderCursor || null);
    } catch {
      if (!controller.signal.aborted) setOlderError(true);
    } finally {
      olderRequest.current = null;
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }

  function changeReply(draft: Reply) {
    currentReply.current = draft;
    setReply(draft);
    saveReply(chatId, draft);
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (!chatId || !token || !currentReply.current.text.trim() || messageRequest.current) return;

    const controller = new AbortController();
    messageRequest.current = controller;
    const text = currentReply.current.text.trim();
    const requestId = currentReply.current.requestId || newRequestId();
    changeReply({ text, requestId });
    setSending(true);
    setError(null);

    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; ok?: boolean; messageId?: string }>(signal =>
        fetch(`/api/public/chats/${encodeURIComponent(chatId)}/messages`, {
          method: "POST",
          signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, text, requestId }),
        }), 12000);
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        if (currentReply.current.requestId === requestId) {
          if (response.status === 400 || response.status === 409) changeReply({ text });
          setError(response.status === 429 ? "Aguarde alguns minutos antes de tentar novamente." : payload.error || "Falha ao enviar mensagem.");
        }
        return;
      }
      if (!response.ok || !payload.ok) throw new Error();
      if (currentReply.current.requestId === requestId) changeReply({ text: "" });
      followLatest.current = true;
      setAwayFromLatest(false);
      const messageId = payload.messageId;
      if (messageId) setMessages(current => current.some(item => item.id === messageId)
        ? current : mergeMessages(current, [{ id: messageId, sender: "client", text, createdAt: new Date().toISOString(), requestId }]));
      refreshHistory.current?.();
    } catch {
      // O rascunho conserva a identificação para a próxima tentativa.
    } finally {
      messageRequest.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  }

  if (booting) {
    return (
      <div className={`${styles.widget} ${styles.boot}`} role="status">
        <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />
        <span>Carregando atendimento…</span>
      </div>
    );
  }

  return (
    <div className={`${styles.widget} ${hasConversation ? styles.conversation : ""}`}>
      <header className={styles.header}>
        <span className={styles.headerIcon}><MessageCircle aria-hidden="true" size={21} /></span>
        <div>
          <h1>{title}</h1>
          {description && !hasConversation ? <p>{description}</p> : null}
        </div>
      </header>

      {!hasConversation ? (
        <div className={styles.intake}>
          {intakeStatus === "closed" || intakeStatus === "unconfirmed" || intakeStatus === "retrying" ? (
            <div role="status" className={styles.notice}>
              <h2>{intakeStatus === "closed" ? "Chat indisponível" : "Conversa sem confirmação"}</h2>
              <p>{intakeStatus === "closed" ? "Use outro canal de atendimento do site." : "Seus dados foram mantidos. Tente abrir a conversa novamente."}</p>
              {intakeStatus !== "closed" ? <button type="button" className={styles.primary} disabled={intakeStatus === "retrying"}
                onClick={() => { if (pendingStart.current) void openConversation(pendingStart.current, true); }}>
                {intakeStatus === "retrying" ? "Abrindo conversa…" : "Tentar abrir novamente"}
              </button> : null}
              {error ? <p role="alert" className={styles.error}>{error}</p> : null}
              <ReturnToSite referrer={attributionParams.referrer} />
            </div>
          ) : (
          <form onSubmit={advance} className={styles.questions}>
            {greeting && index === 0 ? <p className={styles.greeting}>{greeting}</p> : null}
            <div className={styles.progress}>
              <p role="status">Pergunta {index + 1} de {questions.length}</p>
              {!question.required ? <span>Opcional</span> : null}
              <progress aria-label="Progresso do formulário" max={questions.length} value={index + 1} />
            </div>
            <fieldset ref={questionPanel} disabled={intakeStatus === "sending"} className={styles.fields}>
              {question.field ? (
                <DynamicField field={question.field} value={customFields[question.key]}
                  onChange={value => setCustomFields(current => ({ ...current, [question.key]: value }))} />
              ) : question.key === "mensagem" ? (
                <label className="block space-y-2">
                  <span className="text-sm text-white/80">{question.label}</span>
                  <textarea value={identity.mensagem} rows={4} onChange={event => setIdentity(current => ({ ...current, mensagem: event.target.value }))}
                    className="w-full" />
                </label>
              ) : (
                <CaptureField label={question.label} type={question.type} required={question.required} autoComplete={question.autoComplete}
                  value={identity[question.key as keyof typeof identity]}
                  onChange={value => setIdentity(current => ({ ...current, [question.key]: value }))} />
              )}
            </fieldset>
            {error ? <p role="alert" className={styles.error}>{error}</p> : null}
            <div className={styles.actions}>
              {index > 0 ? <button type="button" disabled={intakeStatus === "sending"}
                onClick={() => { setError(null); setQuestionIndex(index - 1); }}
                className={styles.secondary}>Voltar</button> : null}
              <button type="submit" disabled={intakeStatus === "sending"}
                className={styles.primary}>
                {intakeStatus === "sending" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                {intakeStatus === "sending" ? "Iniciando…" : lastQuestion ? startLabel || "Iniciar conversa" : "Continuar"}
              </button>
            </div>
          </form>
          )}
        </div>
      ) : (
        <>
          {history === "unavailable" ? <div className={styles.historyStatus} role="status">
            <span>As mensagens podem estar desatualizadas.</span>
            <button type="button" onClick={() => refreshHistory.current?.()}>Atualizar</button>
          </div> : null}
          <div className={styles.historyContainer}>
            <div ref={messagesPanel} className={styles.history} onScroll={(event) => {
              const panel = event.currentTarget;
              const atLatest = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 64;
              followLatest.current = atLatest;
              setAwayFromLatest(!atLatest);
            }}>
              {olderCursor ? <div className={styles.older}>
                <button type="button" disabled={loadingOlder} onClick={loadOlderMessages}>
                  <ArrowUp aria-hidden="true" size={15} /> {loadingOlder ? "Carregando…" : "Mensagens anteriores"}
                </button>
                {olderError ? <p role="status">Falha ao carregar. Tente novamente.</p> : null}
              </div> : null}
              {history === "loading" ? <p className={styles.empty} role="status">Carregando mensagens…</p> : null}
              {history === "ready" && messages.length === 0 ? <p className={styles.empty}>Envie uma mensagem para começar.</p> : null}
              <div role="log" aria-label="Mensagens da conversa" className={styles.messages}>
                {messages.map((message) => <div key={message.id} className={styles.bubble} data-sender={message.sender}>
                  {message.sender === "agent" ? <span className={styles.messageAuthor}>
                    {message.author === "assistant" ? "Assistente virtual" : "Atendimento"}
                  </span> : null}
                  <p>{message.text}</p>
                  {message.createdAt ? <time dateTime={message.createdAt}>{formatDate(message.createdAt)}</time> : null}
                </div>)}
              </div>
            </div>
            {awayFromLatest ? <button type="button" className={styles.jump} onClick={() => {
              const panel = messagesPanel.current;
              if (panel) panel.scrollTop = panel.scrollHeight;
              followLatest.current = true;
              setAwayFromLatest(false);
            }}><ArrowDown aria-hidden="true" size={15} /> Últimas mensagens</button> : null}
          </div>
          <form onSubmit={sendMessage} className={styles.composer} aria-busy={sending}>
            {reply.requestId && !sending ? <p className={styles.pending} role="status">Envio sem confirmação. Toque em tentar novamente.</p> : null}
            {error ? <p role="alert" className={styles.error}>{error}</p> : null}
            <div className={styles.composeRow}>
            <textarea
              value={reply.text}
              onChange={(event) => changeReply({ text: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && matchMedia("(pointer: fine)").matches) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              aria-label="Mensagem"
              placeholder="Digite sua mensagem"
              readOnly={sending || Boolean(reply.requestId)}
              rows={1}
              maxLength={4000}
            />
            <button
              type="submit"
              aria-label={reply.requestId && !sending ? "Tentar enviar novamente" : "Enviar mensagem"}
              disabled={sending || !reply.text.trim()}
              className={styles.primary}
            >
              {sending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                : reply.requestId ? "Tentar novamente" : <Send aria-hidden="true" size={18} />}
            </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
