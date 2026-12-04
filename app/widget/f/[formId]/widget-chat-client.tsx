"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, Send, ShieldCheck } from "lucide-react";
import {
  isCaptureFieldVisible,
  type CaptureFieldDefinition,
} from "@/lib/capture-form";
import { CaptureField, DynamicField, ReturnToSite } from "@/components/public-capture-fields";
import { fetchInboxJson } from "@/lib/inbox-request";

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
  sender: string;
  text: string;
  createdAt?: string | null;
};

function storageKey(formId: string) {
  return `altum_widget_chat_${formId}`;
}

function formatDate(value?: string | null) {
  if (!value) return "--:--";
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
  const [intakeStatus, setIntakeStatus] = useState<"editing" | "sending" | "unconfirmed" | "closed">("editing");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertainReply, setUncertainReply] = useState(false);
  const [chatId, setChatId] = useState("");
  const [token, setToken] = useState("");
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [identity, setIdentity] = useState({
    nome: "",
    email: "",
    telefone: "",
    empresa: "",
    mensagem: "",
  });
  const [customFields, setCustomFields] = useState<Record<string, string | number | boolean>>({});
  const [reply, setReply] = useState("");
  const questionPanel = useRef<HTMLFieldSetElement>(null);
  const startRequest = useRef<AbortController | null>(null);
  const messageRequest = useRef<AbortController | null>(null);
  const pendingMessage = useRef<{ text: string; startedAt: number; knownIds: Set<string> } | null>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const messagesPanel = useRef<HTMLDivElement>(null);
  const previousQuestion = useRef(0);

  useEffect(() => () => {
    startRequest.current?.abort();
    messageRequest.current?.abort();
  }, [formId]);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey(formId));
      if (!stored) {
        setBooting(false);
        return;
      }
      const parsed = JSON.parse(stored) as { chatId?: string; token?: string };
      if (parsed.chatId && parsed.token) {
        setChatId(parsed.chatId);
        setToken(parsed.token);
      }
    } catch {
      // ignore local parse failure
    } finally {
      setBooting(false);
    }
  }, [formId]);

  useEffect(() => {
    if (!chatId || !token) return;

    const controller = new AbortController();
    let loading = false;

    async function load() {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const { response, payload } = await fetchInboxJson<{ items?: MessageItem[] }>(signal =>
          fetch(`/api/public/chats/${encodeURIComponent(chatId)}/messages?token=${encodeURIComponent(token)}`, {
            cache: "no-store", signal: AbortSignal.any([signal, controller.signal]),
          }));
        if (controller.signal.aborted) return;
        if (response.ok && Array.isArray(payload.items)) {
          setMessages(payload.items);
          const previous = pendingMessage.current;
          if (previous && payload.items.some(item => item.sender === "client" && item.text === previous.text &&
            !previous.knownIds.has(item.id) && Date.parse(item.createdAt || "") >= previous.startedAt)) {
            pendingMessage.current = null;
            setReply("");
            setUncertainReply(false);
          }
        } else if (response.status === 404) {
          setChatId("");
          setToken("");
          setMessages([]);
          pendingMessage.current = null;
          setUncertainReply(false);
          try { localStorage.removeItem(storageKey(formId)); } catch { /* Storage can be disabled inside an embed. */ }
          setError("A conversa anterior não está mais disponível. Você pode iniciar outra.");
        }
      } catch {
        // A falha da consulta não altera as mensagens já apresentadas.
      } finally {
        loading = false;
      }
    }

    void load();
    const interval = window.setInterval(() => {
      void load();
    }, 4000);

    return () => {
      controller.abort();
      window.clearInterval(interval);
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

  useEffect(() => {
    const panel = messagesPanel.current;
    if (panel && (panel.scrollTop === 0 || panel.scrollHeight - panel.scrollTop - panel.clientHeight < 160)) {
      messagesEnd.current?.scrollIntoView({ block: "nearest" });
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

    const controller = new AbortController();
    startRequest.current = controller;
    setIntakeStatus("sending");
    try {
      const values = Object.fromEntries(visibleFields.map(field => [field.id, customFields[field.id]]));
      const { response, payload } = await fetchInboxJson<{ error?: string; chatId?: string; token?: string }>(signal =>
        fetch(`/api/public/forms/${encodeURIComponent(formId)}/chat/start`, {
          method: "POST",
          signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...identity, customFields: values, ...attributionParams }),
        }));
      if (controller.signal.aborted) return;
      if (response.status === 403 || response.status === 404) {
        setIntakeStatus("closed");
        return;
      }
      if (response.status >= 400 && response.status < 500) {
        setIntakeStatus("editing");
        setError(payload.error || "Falha ao iniciar conversa.");
        return;
      }
      if (!response.ok || !payload.chatId || !payload.token) throw new Error();

      setChatId(payload.chatId);
      setToken(payload.token);
      try {
        window.localStorage.setItem(storageKey(formId), JSON.stringify({ chatId: payload.chatId, token: payload.token }));
      } catch { /* The conversation is available during this session. */ }
      setIdentity((current) => ({ ...current, mensagem: "" }));
      setIntakeStatus("editing");
    } catch {
      if (!controller.signal.aborted) setIntakeStatus("unconfirmed");
    } finally {
      startRequest.current = null;
    }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (!chatId || !token || !reply.trim() || messageRequest.current || uncertainReply) return;

    const controller = new AbortController();
    messageRequest.current = controller;
    const text = reply.trim();
    pendingMessage.current = { text, startedAt: Date.now(), knownIds: new Set(messages.map(item => item.id)) };
    setSending(true);
    setError(null);

    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; ok?: boolean }>(signal =>
        fetch(`/api/public/chats/${encodeURIComponent(chatId)}/messages`, {
          method: "POST",
          signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, text }),
        }));
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        pendingMessage.current = null;
        setError(payload.error || "Falha ao enviar mensagem.");
        return;
      }
      if (!response.ok || !payload.ok) throw new Error();
      pendingMessage.current = null;
      setReply("");
    } catch {
      if (!controller.signal.aborted && pendingMessage.current) setUncertainReply(true);
    } finally {
      messageRequest.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  }

  if (booting) {
    return (
      <div className="flex min-h-52 items-center justify-center rounded-[28px] border border-white/10 bg-[#101010]">
        <Loader2 className="h-6 w-6 animate-spin text-blue-300" />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 w-full flex-col rounded-[24px] border border-white/10 bg-[#101010]">
      <header className="border-b border-white/10 px-4 py-4">
        <h1 className="text-lg font-semibold text-white">{title}</h1>
        <p className="mt-1 text-sm text-white/75">{description}</p>
        {greeting ? <p className="mt-2 text-sm text-white/65">{greeting}</p> : null}
      </header>

      {!hasConversation ? (
        intakeStatus === "closed" || intakeStatus === "unconfirmed" ? (
          <div role="status" className="space-y-3 p-4 text-sm">
            <h2 className="font-semibold">{intakeStatus === "closed" ? "Chat indisponível" : "Conversa sem confirmação"}</h2>
            <p>{intakeStatus === "closed" ? "O chat parou de receber contatos enquanto estava aberto." : "Seus dados continuam nesta página. Aguarde um retorno ou use outro canal do site antes de iniciar novamente."}</p>
            <ReturnToSite referrer={attributionParams.referrer} />
          </div>
        ) : (
          <form onSubmit={advance} className="min-w-0 space-y-4 p-4">
            <p role="status" className="text-sm text-white/70">Pergunta {index + 1} de {questions.length}</p>
            <fieldset ref={questionPanel} disabled={intakeStatus === "sending"} className="min-w-0">
              {question.field ? (
                <DynamicField field={question.field} value={customFields[question.key]}
                  onChange={value => setCustomFields(current => ({ ...current, [question.key]: value }))} />
              ) : question.key === "mensagem" ? (
                <label className="block space-y-2">
                  <span className="text-sm text-white/80">{question.label}</span>
                  <textarea value={identity.mensagem} rows={4} onChange={event => setIdentity(current => ({ ...current, mensagem: event.target.value }))}
                    className="w-full rounded-2xl border border-white/20 bg-black/30 px-3 py-3 text-base text-white focus-visible:outline-2 focus-visible:outline-blue-300" />
                </label>
              ) : (
                <CaptureField label={question.label} type={question.type} required={question.required} autoComplete={question.autoComplete}
                  value={identity[question.key as keyof typeof identity]}
                  onChange={value => setIdentity(current => ({ ...current, [question.key]: value }))} />
              )}
            </fieldset>
            <div className="flex flex-wrap gap-2">
              {index > 0 ? <button type="button" disabled={intakeStatus === "sending"}
                onClick={() => { setError(null); setQuestionIndex(index - 1); }}
                className="min-h-11 rounded-xl border border-white/20 px-4 text-sm font-medium">Voltar</button> : null}
              <button type="submit" disabled={intakeStatus === "sending"}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
                {intakeStatus === "sending" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : lastQuestion ? <ShieldCheck aria-hidden="true" className="h-4 w-4" /> : null}
                {intakeStatus === "sending" ? "Iniciando…" : lastQuestion ? startLabel || "Iniciar conversa" : "Continuar"}
              </button>
            </div>
          </form>
        )
      ) : (
        <>
          <div ref={messagesPanel} role="log" aria-label="Mensagens da conversa" className="max-h-[50dvh] flex-1 space-y-2 overflow-y-auto p-4">
            {messages.length === 0 ? (
              <p className="text-sm text-white/52">Conversa iniciada. Envie uma mensagem para continuar.</p>
            ) : (
              messages.map((message) => (
                <div
                  key={message.id}
                  className={`max-w-[84%] rounded-2xl px-3 py-2 text-sm ${
                    message.sender === "agent"
                      ? "ml-auto border border-blue-300/35 bg-blue-500/12"
                      : message.sender === "system"
                        ? "border border-amber-300/35 bg-amber-500/12"
                        : "border border-white/12 bg-white/[0.04]"
                  }`}
                >
                  <p className="whitespace-pre-wrap text-white/90">{message.text}</p>
                  <p className="mt-1 text-[10px] text-white/45">{formatDate(message.createdAt)}</p>
                </div>
              ))
            )}
            <div ref={messagesEnd} />
          </div>

          {uncertainReply ? <p role="status" className="px-4 pt-3 text-sm text-white/75">O envio ficou sem confirmação. Confira se a mensagem aparece na conversa antes de enviar outra.</p> : null}
          <form onSubmit={sendMessage} className="flex gap-2 border-t border-white/10 p-4">
            <input
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              aria-label="Mensagem"
              placeholder="Digite sua mensagem"
              disabled={sending || uncertainReply}
              className="min-w-0 flex-1 rounded-2xl border border-white/12 bg-black/30 px-3 py-3 text-sm text-white outline-none placeholder:text-white/35"
            />
            <button
              type="submit"
              aria-label="Enviar mensagem"
              disabled={sending || uncertainReply || !reply.trim()}
              className="inline-flex items-center justify-center rounded-2xl bg-blue-600 px-4 py-3 text-white transition hover:bg-blue-500 disabled:opacity-60"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </form>
        </>
      )}

      {error ? (
        <div role="alert" className="mx-4 mb-4 rounded-2xl border border-rose-300/25 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
          {error}
        </div>
      ) : null}
    </div>
  );
}
