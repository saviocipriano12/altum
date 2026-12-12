"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Loader2, Plus, Send, Sparkles } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import {
  BUSINESS_ASK_CAPABILITIES, BUSINESS_QUESTION_LIMIT, appendBusinessTurn, businessAnswer, businessChatHistory,
  businessChatKey, restoreBusinessChat, restoreBusinessChatInput, type BusinessAnswer,
  type BusinessChatInput, type BusinessChatScope, type BusinessQuestion, type BusinessTurn,
} from "@/lib/client-business-chat";
import { hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { fetchInboxJson } from "@/lib/inbox-request";
import { AssistantAnswer } from "@/app/cliente/painel/components/assistant-answer";
import styles from "./business-chat.module.css";

const STARTER_QUESTIONS = [
  "O que preciso fazer hoje?",
  "Quais conversas precisam de resposta?",
  "Quais clientes podem virar venda agora?",
  "Quais campanhas trouxeram bons resultados?",
  "Onde estou perdendo vendas?",
  "Quem devo reativar esta semana?",
  "O que falta para a IA vender melhor?",
  "Quais campanhas merecem continuar, pausar ou ajustar?",
  "Quem devo reativar e com qual argumento comercial?",
];

const METRIC_LABELS: Record<string, string> = {
  leads: "Oportunidades", recentLeads: "Leads recentes", openChats: "Conversas abertas",
  pendingTasks: "Tarefas pendentes", overdueTasks: "Tarefas vencidas", kbDocs: "Itens da base de conhecimento",
  catalogDocs: "Produtos e serviços", aiHandoffs: "Encaminhamentos para a equipe", lowConfidence: "Respostas com baixa confiança",
  campaignSpend30d: "Investimento em 30 dias", paidFinance: "Recebido", pendingFinance: "Pendente",
};

const SOURCE_LABELS: Record<string, string> = {
  leads: "Clientes", chats: "Conversas", lead_tasks: "Retornos", appointments: "Agenda",
  kb_docs: "Base e ofertas", ai_logs: "Assistente", financeiro: "Financeiro",
  campaigns: "Campanhas", campaign_snapshots: "Campanhas", ecommerce_connections: "Lojas",
};

const emptyInput: BusinessChatInput = { draft: "", pending: null };

export default function PerguntarCyprianPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canAsk = hasModule("ai") && BUSINESS_ASK_CAPABILITIES.some(hasCapability);
  const scope = hasTeamWideCommercialAccess({ role: tenant?.tenantRole, capabilities: tenant?.capabilities ?? [] }) ? "company" : "personal";
  if (!tenant?.tenantId || !tenant.userId || !canAsk) {
    return <div className={"client-daily-page " + styles.page}>
      <header className={styles.heading}><h1>Perguntar à Cyprian</h1></header>
      <PanelCard className="mt-4 p-5">
        <h2 className="font-semibold">Acesso necessário</h2>
        <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Peça a um administrador da empresa para liberar a consulta aos dados da operação.</p>
        <Link href="/cliente/painel" className={styles.headerLink}>Voltar ao início</Link>
      </PanelCard>
    </div>;
  }
  const storageKey = businessChatKey(tenant.tenantId, tenant.userId, scope);
  return <BusinessChat key={storageKey} tenantId={tenant.tenantId} storageKey={storageKey} scope={scope}
    canManage={hasCapability("manage_ai")} canSeeReports={hasCapability("view_metrics") && hasModule("reports")} />;
}

function BusinessChat({ tenantId, storageKey, scope, canManage, canSeeReports }: {
  tenantId: string; storageKey: string; scope: BusinessChatScope; canManage: boolean; canSeeReports: boolean;
}) {
  const [turns, setTurns] = useState<BusinessTurn[]>([]);
  const [{ pending, draft }, setComposer] = useState<BusinessChatInput>(emptyInput);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const latestAnswer = turns.at(-1)?.answer;
  const suggestions = latestAnswer?.suggestedQuestions.length ? latestAnswer.suggestedQuestions : STARTER_QUESTIONS;
  const empty = !turns.length && !pending;
  const inputKey = `${storageKey}:input`;

  useEffect(() => {
    try {
      const history = restoreBusinessChat(localStorage.getItem(storageKey), scope);
      setTurns(history);
      const savedInput = restoreBusinessChatInput(sessionStorage.getItem(inputKey));
      const question = savedInput.pending;
      if (question && history.some(turn => turn.id === question.id)) {
        sessionStorage.removeItem(inputKey);
      } else {
        setComposer(savedInput);
        if (question) setError("A consulta foi interrompida. Você pode tentar novamente ou editar a pergunta.");
      }
    } catch {
      setStorageUnavailable(true);
    }
    setReady(true);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope, storageKey, inputKey]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pending, loading]);

  function persist(next: BusinessTurn[]) {
    setTurns(next);
    try {
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch {
      setStorageUnavailable(true);
    }
  }

  function persistInput(next: BusinessChatInput) {
    setComposer(next);
    try {
      if (next.pending || next.draft) sessionStorage.setItem(inputKey, JSON.stringify(next));
      else sessionStorage.removeItem(inputKey);
    } catch {
      setStorageUnavailable(true);
    }
  }

  async function ask(item: BusinessQuestion) {
    if (!ready || denied || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    persistInput({ draft: "", pending: item });
    setError("");
    setLoading(true);
    try {
      const { response, payload } = await fetchInboxJson<unknown>(signal => authedFetch(
        "/api/tenant/" + encodeURIComponent(tenantId) + "/business-insights/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([signal, controller.signal]),
          body: JSON.stringify({ question: item.question, history: businessChatHistory(turns) }),
        }), 25_000);
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setDenied(true);
        persist([]);
        persistInput(emptyInput);
        setComposer({ draft: item.question, pending: null });
        setError("O acesso à consulta mudou. Atualize a página para conferir suas permissões.");
        return;
      }
      const answer = response.ok ? businessAnswer(payload, scope) : null;
      if (!answer) {
        setError("Não foi possível obter uma resposta. Sua pergunta continua aqui.");
        return;
      }
      persist(appendBusinessTurn(turns, { ...item, answer }));
      persistInput(emptyInput);
    } catch {
      if (!controller.signal.aborted) setError("A consulta não foi concluída. Sua pergunta continua aqui.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!ready || denied || request.current || pending || !question) return;
    const id = globalThis.crypto?.randomUUID?.() || String(Date.now());
    void ask({ id, question });
  }

  function restoreQuestion() {
    if (!pending) return;
    request.current?.abort();
    request.current = null;
    persistInput({ draft: pending.question, pending: null });
    setError("");
    setLoading(false);
    requestAnimationFrame(() => input.current?.focus());
  }

  function startNew() {
    if (loading || empty && !draft) return;
    if (!window.confirm("Iniciar outra conversa? O histórico desta consulta será apagado deste navegador.")) return;
    persist([]);
    persistInput(emptyInput);
    setError("");
    input.current?.focus();
  }

  function chooseQuestion(question: string) {
    persistInput({ draft: question, pending: null });
    input.current?.focus();
  }

  return <div className={"client-daily-page " + styles.page}>
    <header className={styles.heading}>
      <div>
        <h1>Perguntar à Cyprian</h1>
        <p>{scope === "personal" ? "Minha carteira" : "Visão da empresa"}</p>
      </div>
      <div className={styles.actions}>
        {canManage ? <Link href={"/cliente/painel/ia?tenantId=" + encodeURIComponent(tenantId)} className={styles.headerLink}>Configurar Assistente</Link> : null}
        {canSeeReports ? <Link href={"/cliente/painel/relatorios?tenantId=" + encodeURIComponent(tenantId)} className={styles.headerLink}>Relatórios <ArrowUpRight size={15} aria-hidden="true" /></Link> : null}
      </div>
    </header>

    <PanelCard className={styles.chat}>
      <div className={styles.chatTop}>
        <span className={styles.chatName}><Sparkles size={17} aria-hidden="true" /> Conversa</span>
        <ClientActionButton type="button" onClick={startNew} disabled={loading || denied || (empty && !draft)}>
          <Plus size={15} aria-hidden="true" /> Nova conversa
        </ClientActionButton>
      </div>

      {empty ? <div className={styles.empty}>
        <h2>{ready ? "O que você quer entender sobre a operação?" : "Abrindo conversa…"}</h2>
        <p>Você pode perguntar sobre clientes, conversas, agenda, propostas e campanhas.</p>
      </div> : <div className={"client-scrollbar " + styles.log} ref={log} role="log" aria-label="Histórico da conversa" tabIndex={0}>
        {turns.map(turn => <div key={turn.id} className={styles.turn}>
          <p className={styles.question}><span className="sr-only">Você</span>{turn.question}</p>
          <Answer answer={turn.answer} />
        </div>)}
        {pending ? <p className={styles.question}><span className="sr-only">Você</span>{pending.question}</p> : null}
      </div>}

      {error || loading ? <div className={styles.feedback}>
        {loading ? <p role="status"><Loader2 size={16} className="animate-spin" aria-hidden="true" /> Consultando os dados da operação…</p> : <p role="alert">{error}</p>}
        {pending ? <div className={styles.actions}>
          {!loading ? <ClientActionButton type="button" disabled={denied} onClick={() => void ask(pending)}>Tentar novamente</ClientActionButton> : null}
          <ClientActionButton type="button" tone="ghost" onClick={restoreQuestion}>{loading ? "Cancelar consulta" : "Editar pergunta"}</ClientActionButton>
        </div> : null}
      </div> : null}

      <form onSubmit={submit} className={styles.composer}>
        <label htmlFor="cyprian-business-question">Sua pergunta</label>
        <textarea id="cyprian-business-question" ref={input} rows={2} maxLength={BUSINESS_QUESTION_LIMIT} value={draft}
          onChange={event => persistInput({ draft: event.target.value, pending: null })} disabled={!ready || Boolean(pending) || denied}
          onKeyDown={event => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Ex.: quais conversas precisam de resposta?" />
        <div className={styles.composerFooter}>
          <p className="text-xs text-[var(--cliente-card-text-muted)]">{draft.length >= 450 ? draft.length + " / " + BUSINESS_QUESTION_LIMIT : ""}</p>
          <ClientActionButton type="submit" tone="ai" disabled={!ready || denied || Boolean(pending) || !draft.trim()}>
            <Send size={15} aria-hidden="true" /> Enviar pergunta
          </ClientActionButton>
        </div>
        {storageUnavailable ? <p className="text-xs text-[var(--cliente-card-text-muted)]">A conversa fica disponível enquanto esta aba estiver aberta.</p> : null}
      </form>
    </PanelCard>

    {ready && !denied && !pending ? <section className={styles.suggestions} aria-label="Sugestões de perguntas">
      {empty ? <div>{suggestions.slice(0, 3).map(item => <button key={item} type="button" onClick={() => chooseQuestion(item)}>{item}</button>)}</div> : null}
      <details>
        <summary>{empty ? "Mais sugestões" : "Próximas perguntas"}</summary>
        <div>{suggestions.slice(empty ? 3 : 0).map(item => <button key={item} type="button" onClick={() => chooseQuestion(item)}>{item}</button>)}</div>
      </details>
    </section> : null}
  </div>;
}

function Answer({ answer }: { answer: BusinessAnswer }) {
  const metrics = Object.entries(answer.metrics).filter(([key]) => Object.hasOwn(METRIC_LABELS, key));
  const sources = [...new Map(answer.sources.map(source => [JSON.stringify([source.collection, source.period]), source])).values()];
  return <article className={styles.answer} aria-label="Resposta da Cyprian">
    {answer.title ? <h3>{answer.title}</h3> : null}
    {answer.mode === "verified_fallback" ? <div className="mb-2">
      <StateBadge label="Leitura dos registros" tone="neutral" />
      <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">A IA está temporariamente indisponível. A resposta usa os dados consultados.</p>
    </div> : null}
    <AssistantAnswer text={answer.text} />
    {sources.length || metrics.length || answer.asOf ? <details className={styles.evidence}>
      <summary>Dados usados na resposta</summary>
      {answer.asOf ? <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">Consulta em {new Date(answer.asOf).toLocaleString("pt-BR")}</p> : null}
      {sources.length ? <ul className={styles.sources}>{sources.map(source => <li key={source.collection + ":" + (source.period || "")}>
        {Object.hasOwn(SOURCE_LABELS, source.collection) ? SOURCE_LABELS[source.collection] : source.collection.replaceAll("_", " ")}{source.period ? " · " + source.period : ""}
      </li>)}</ul> : null}
      {metrics.length ? <dl className={styles.facts}>{metrics.map(([key, value]) => <div key={key}>
        <dt>{METRIC_LABELS[key]}</dt><dd>{value.toLocaleString("pt-BR", /finance|spend/i.test(key) ? { style: "currency", currency: "BRL" } : undefined)}</dd>
      </div>)}</dl> : null}
    </details> : null}
  </article>;
}
