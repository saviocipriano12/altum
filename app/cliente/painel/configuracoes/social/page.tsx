"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, ExternalLink } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { StateBadge } from "@/app/cliente/painel/components/ui";
import {
  ambiguousCommentRules, canUseSocialChannel, mergeSocialPolicyEdits, needsCommentPriorityReview,
  newCommentOverlaps, overlappingCommentRules, socialDeliveryLabel, socialEventLabel, socialLogDate,
  socialLogState, type SocialChannel, type SocialPolicyPayload, type TenantSocialAutomationConfig,
} from "@/lib/social-response-policy";
import controls from "../canais/channels.module.css";
import styles from "./social-policy.module.css";

const PATH = "/cliente/painel/configuracoes/social";
const EVENTS = [
  { id: "mensagens", title: "Mensagens privadas recebidas", subtitle: "Instagram e Messenger" },
  { id: "instagram", title: "Comentários no Instagram", subtitle: "Resposta pública ou no Direct" },
  { id: "messenger", title: "Comentários no Facebook", subtitle: "Resposta pública no comentário" },
  { id: "seguidores", title: "Novo seguidor", subtitle: "Registro da interação, quando recebido" },
] as const;
type EventId = (typeof EVENTS)[number]["id"];
const DAYS = [[1, "Seg"], [2, "Ter"], [3, "Qua"], [4, "Qui"], [5, "Sex"], [6, "Sáb"], [0, "Dom"]] as const;

type ChannelState = { status: "loading" | "unavailable" | "read"; items: SocialChannel[] };
type Draft = Pick<TenantSocialAutomationConfig, "enabled" | "dmAutoReply" | "commentAutoReply" | "commentPrompt" | "activeHours"> & {
  optOut: string; pricing: string; purchase: string; scheduling: string;
};

function makeDraft(config: TenantSocialAutomationConfig): Draft {
  return {
    enabled: config.enabled, dmAutoReply: config.dmAutoReply, commentAutoReply: config.commentAutoReply,
    commentPrompt: config.commentPrompt, activeHours: config.activeHours, optOut: config.optOutKeywords.join(", "),
    pricing: config.commentIntentPricingKeywords.join(", "), purchase: config.commentIntentPurchaseKeywords.join(", "),
    scheduling: config.commentIntentSchedulingKeywords.join(", "),
  };
}

function asPatch(draft: Draft): Partial<TenantSocialAutomationConfig> {
  const { optOut, pricing, purchase, scheduling, ...fields } = draft;
  const words = (value: string) => value.split(",").map(word => word.trim()).filter(Boolean);
  return { ...fields, optOutKeywords: words(optOut), commentIntentPricingKeywords: words(pricing),
    commentIntentPurchaseKeywords: words(purchase), commentIntentSchedulingKeywords: words(scheduling) };
}

function validHours(hours: Draft["activeHours"]) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hours.days.length || !time.test(hours.start) || !time.test(hours.end) || !hours.timezone.trim()) return false;
  try { new Intl.DateTimeFormat("pt-BR", { timeZone: hours.timezone.trim() }); return true; }
  catch { return false; }
}

export default function SocialPolicyPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  const channelHref = "/cliente/painel/configuracoes/canais?" + new URLSearchParams({ tenantId: tenant.tenantId });
  if (!hasModule("social_automation")) return <div className={controls.page}>
    <header className={styles.title}><h1>Respostas nas redes sociais</h1></header>
    <p className={controls.notice}>As respostas sociais automáticas estão indisponíveis para esta empresa.</p>
    {hasCapability("manage_channels") ? <Link className={controls.textAction} href={channelHref}>Abrir canais da empresa</Link> : null}
  </div>;
  return <PolicyWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId])} tenantId={tenant.tenantId}
    canManage={hasCapability("manage_channels") || hasCapability("manage_automations")}
    canManageChannels={hasCapability("manage_channels")} canManageAi={hasCapability("manage_ai")} />;
}

function PolicyWorkspace({ tenantId, canManage, canManageChannels, canManageAi }: {
  tenantId: string; canManage: boolean; canManageChannels: boolean; canManageAi: boolean;
}) {
  const search = useSearchParams();
  const inScope = !search.get("tenantId") || search.get("tenantId") === tenantId;
  const currentView = inScope ? search.get("secao") : null;
  const event = EVENTS.find(item => item.id === currentView);
  const specialView = currentView === "limites" || currentView === "historico";
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId);
  const request = useRef<AbortController | null>(null);
  const channelVersion = useRef(0);
  const lock = useRef(false);
  const detail = useRef<HTMLHeadingElement>(null);
  const lastEventTrigger = useRef<HTMLButtonElement | null>(null);
  const [payload, setPayload] = useState<SocialPolicyPayload | null>(null);
  const [baseline, setBaseline] = useState<TenantSocialAutomationConfig | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [channels, setChannels] = useState<ChannelState>({ status: "loading", items: [] });
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const saved = payload?.config;
  const dirty = !!baseline && !!draft && JSON.stringify(makeDraft(baseline)) !== JSON.stringify(draft);
  const channelHref = "/cliente/painel/configuracoes/canais?" + new URLSearchParams({ tenantId });
  const automationEditor = "/cliente/painel/automacoes/instagram?" + new URLSearchParams({ tenantId }) + "#regras-comentarios";
  const assistantHref = "/cliente/painel/ia?" + new URLSearchParams({ tenantId });
  const configuredRules = saved?.commentRules || [];
  const overlaps = overlappingCommentRules(configuredRules);
  const ambiguous = ambiguousCommentRules(configuredRules);
  const ready = channels.items.filter(canUseSocialChannel);
  const accountRows = channels.status === "read" ? channels.items : payload?.channels || [];
  const eventChannels = event ? accountRows.filter(item => event.id === "mensagens" || item.type === event.id) : [];

  const readPolicy = useCallback(async (signal: AbortSignal) => {
    const response = await authedFetch(endpoint + "/social-automations", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
    });
    const data = await response.json().catch(() => null) as SocialPolicyPayload | null;
    if (!response.ok || !data?.config || data.config.tenantId !== tenantId) throw new Error("Não foi possível consultar as regras sociais.");
    return { ...data, config: data.config };
  }, [endpoint, tenantId]);

  const readChannels = useCallback(async (signal: AbortSignal) => {
    const version = ++channelVersion.current;
    setChannels(current => ({ ...current, status: "loading" }));
    try {
      const response = await authedFetch(endpoint + "/channels", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]),
      });
      const result = await response.json().catch(() => null) as { items?: SocialChannel[] } | null;
      if (!response.ok || !Array.isArray(result?.items)) throw new Error();
      if (!signal.aborted && version === channelVersion.current) {
        setChannels({ status: "read", items: result.items.filter(item => item.type === "instagram" || item.type === "messenger") });
      }
    } catch {
      if (!signal.aborted && version === channelVersion.current) setChannels({ status: "unavailable", items: [] });
    }
  }, [endpoint]);

  const run = useCallback(async (name: string, work: (signal: AbortSignal) => Promise<void>) => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setError("");
    setNotice("");
    setBusy(name);
    try { await work(signal); }
    catch (caught) {
      if (!signal.aborted) setError(caught instanceof DOMException && caught.name === "TimeoutError"
        ? "A resposta demorou. Confira se há alterações salvas antes de repetir."
        : caught instanceof Error ? caught.message : "Não foi possível concluir a ação.");
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy("");
    }
  }, []);

  const readWorkspace = useCallback((reset: boolean) => run("read", async signal => {
    void readChannels(signal);
    const next = await readPolicy(signal);
    if (signal.aborted) return;
    setPayload(next);
    if (reset) {
      setBaseline(next.config);
      setDraft(makeDraft(next.config));
      setConflict(false);
    }
  }), [readChannels, readPolicy, run]);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    void readChannels(controller.signal);
    void readPolicy(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setPayload(next);
      setBaseline(next.config);
      setDraft(makeDraft(next.config));
    }).catch(() => { if (!controller.signal.aborted) setError("Não foi possível consultar as regras sociais."); });
    return () => controller.abort();
  }, [readChannels, readPolicy]);

  useEffect(() => {
    if (event) detail.current?.focus({ preventScroll: true });
    else if (!specialView && lastEventTrigger.current?.isConnected) {
      lastEventTrigger.current.focus({ preventScroll: true });
      lastEventTrigger.current = null;
    }
  }, [event, saved, specialView]);

  function navigate(section = "") {
    if (busy === "save") return;
    const url = new URL(window.location.href);
    if (url.pathname !== PATH || (url.searchParams.has("tenantId") && url.searchParams.get("tenantId") !== tenantId)) return;
    url.searchParams.set("tenantId", tenantId);
    if (section) url.searchParams.set("secao", section);
    else url.searchParams.delete("secao");
    window.history.pushState(null, "", url);
  }

  function edit(fields: Partial<Draft>) {
    setDraft(current => current ? { ...current, ...fields } : current);
    setNotice("");
  }

  function save() {
    if (!canManage || !baseline || !draft || !dirty || busy || conflict) return;
    if (!validHours(draft.activeHours)) {
      setNotice("");
      setError("Confira o fuso, os horários e selecione pelo menos um dia antes de salvar.");
      navigate("limites");
      return;
    }
    return run("save", async signal => {
      const latest = await readPolicy(signal);
      if (signal.aborted) return;
      const next = mergeSocialPolicyEdits(baseline, latest.config, asPatch(draft));
      if (!next) {
        setPayload(latest);
        setConflict(true);
        throw new Error("Outra edição foi salva neste ajuste. Revise suas alterações antes de carregar a versão atual.");
      }
      if (needsCommentPriorityReview(latest.config, next) && ambiguousCommentRules(next.commentRules)) {
        throw new Error("Há regras de comentário com a mesma identificação. Revise-as em Automações do Instagram antes de ativar.");
      }
      const priorities = newCommentOverlaps(latest.config, next);
      if (priorities.length && !window.confirm(
        `Duas regras podem combinar com o mesmo comentário. “${priorities[0].first.name}” tem prioridade sobre “${priorities[0].later.name}” quando as duas se aplicam. Salvar com essa ordem?`
      )) return;
      const response = await authedFetch(endpoint + "/social-automations", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(22_000)]), body: JSON.stringify(next),
      });
      const data = await response.json().catch(() => null) as SocialPolicyPayload | null;
      if (signal.aborted) return;
      if (!response.ok || data?.config?.tenantId !== tenantId) throw new Error("Não foi possível confirmar o salvamento. Suas alterações continuam nesta tela.");
      setPayload({ ...latest, config: data.config });
      setBaseline(data.config);
      setDraft(makeDraft(data.config));
      setNotice("Ajustes salvos.");
    });
  }

  function stateFor(id: EventId) {
    if (!saved) return { label: "Consultando", tone: "neutral" as const };
    if (id === "seguidores") return { label: "Sem envio automático", tone: "neutral" as const };
    if (!saved.enabled) return { label: "Pausada", tone: "neutral" as const };
    const enabled = configuredRules.some(rule => rule.enabled && (id !== "messenger" || (!rule.instagramAccount && !rule.mediaIds.length)));
    if (id === "mensagens" ? !saved.dmAutoReply : !saved.commentAutoReply && !enabled) {
      return { label: "Desligada", tone: "neutral" as const };
    }
    if (id !== "mensagens" && ambiguous) return { label: "Prioridade a revisar", tone: "warning" as const };
    if (channels.status !== "read") return {
      label: channels.status === "loading" ? "Conferindo canais" : "Canal a confirmar", tone: "info" as const,
    };
    const relevant = (item: SocialChannel) => id === "mensagens" || item.type === id;
    if (!ready.some(relevant)) return { label: accountRows.some(relevant) ? "Canal precisa de atenção" : "Aguardando canal", tone: "warning" as const };
    return { label: "Configurada", tone: "success" as const };
  }

  function originFor(id: EventId) {
    if (id === "mensagens") return "Assistente · conversa privada";
    if (id === "seguidores") return "Registro social";
    if (configuredRules.some(rule => rule.enabled && (id !== "messenger" || (!rule.instagramAccount && !rule.mediaIds.length)))) return "Regras de comentário por prioridade";
    return "Resposta pública padrão";
  }

  const history = (payload?.logs || []).filter(log => filter === "all" ||
    (filter === "public" && socialDeliveryLabel(log) === "Resposta pública") ||
    (filter === "private" && (log.eventType === "dm" || log.acceptedReply?.mode === "private_comment")));

  return <div className={`${controls.page} ${styles.page}`}>
    <header className={styles.title}>
      <h1>Respostas nas redes sociais</h1>
      {saved ? <StateBadge label={saved.enabled ? "Respostas habilitadas" : "Respostas pausadas"}
        tone={saved.enabled ? "info" : "neutral"} /> : null}
    </header>
    <nav className={styles.tabs} aria-label="Respostas sociais">
      <button type="button" disabled={busy === "save"} aria-current={!specialView ? "page" : undefined} onClick={() => navigate()}>Regras por evento</button>
      <button type="button" disabled={busy === "save"} aria-current={currentView === "limites" ? "page" : undefined}
        onClick={() => navigate("limites")}>Horários e exceções</button>
      {canManage ? <button type="button" disabled={busy === "save"} aria-current={currentView === "historico" ? "page" : undefined}
        onClick={() => navigate("historico")}>Histórico</button> : null}
    </nav>
    {error ? <p role="alert" className={controls.error}>{error}</p> : null}
    {notice ? <p role="status" className={controls.notice}>{notice}</p> : null}
    {!payload || !draft || !saved ? (
      error ? <div><button type="button" className={controls.secondary} disabled={Boolean(busy)}
        onClick={() => void readWorkspace(true)}>Tentar novamente</button></div>
        : <p className={controls.empty} role="status">Buscando as regras e os eventos recentes…</p>
    ) : <>
      {dirty && canManage ? <div className={`${controls.notice} ${styles.saveBar}`} role="group" aria-label="Alterações a salvar">
        <span>Alterações a salvar</span>
        <button type="button" disabled={Boolean(busy) || conflict} className={controls.primary} onClick={() => void save()}>
          {busy === "save" ? "Salvando…" : "Salvar ajustes"}
        </button>
        <button type="button" disabled={Boolean(busy)} className={controls.secondary}
          onClick={() => {
            if (conflict) {
              if (window.confirm("Descartar este rascunho e carregar os ajustes atuais?")) void readWorkspace(true);
            } else {
              if (baseline) setDraft(makeDraft(baseline));
              setError("");
              setNotice("");
            }
          }}>{conflict ? "Descartar e atualizar" : "Descartar"}</button>
      </div> : null}
      {!specialView || (currentView === "historico" && !canManage) ? <div className={styles.layout} data-detail={Boolean(event) || undefined}>
        <section className={styles.matrix} aria-labelledby="social-events-title">
          <h2 className="sr-only" id="social-events-title">Como cada evento é tratado</h2>
          <ul className={styles.rows}>{EVENTS.map(item => <li key={item.id}>
            <button type="button" className={styles.eventRow} aria-current={event?.id === item.id ? "true" : undefined}
              onClick={click => { lastEventTrigger.current = click.currentTarget; navigate(item.id); }} disabled={busy === "save"}>
              <span><strong>{item.title}</strong><small>{originFor(item.id)}</small></span>
              <span className={styles.rowState}><StateBadge {...stateFor(item.id)} /></span>
              <ChevronRight aria-hidden="true" size={16} className={styles.chevron} />
            </button>
          </li>)}</ul>
          {channels.status === "read" && ready.length === 0 ? <p className={controls.notice}>Conecte ou revise um canal social para habilitar respostas automáticas.</p> : null}
          {channels.status === "unavailable" ? <div className={controls.empty}>
            <p>Não foi possível conferir a situação dos canais.</p>
            <button type="button" className={controls.secondary} disabled={Boolean(busy)}
              onClick={() => { const signal = request.current?.signal; if (signal && !signal.aborted) void readChannels(signal); }}>
              Conferir canais novamente
            </button>
          </div> : null}
          {canManageChannels ? <Link href={channelHref} className={controls.textAction}>Abrir canais da empresa</Link> : null}
        </section>
        {event ? <section className={`${styles.panel} ${styles.detail}`} aria-labelledby="social-detail-title">
          <button type="button" className={controls.textAction} disabled={busy === "save"} onClick={() => navigate()}>
            <ArrowLeft size={16} aria-hidden="true" /> Lista de eventos
          </button>
          <header><h2 id="social-detail-title" tabIndex={-1} ref={detail}>{event.title}</h2><p className={styles.secondary}>{event.subtitle}</p></header>
          {event.id !== "seguidores" && channels.status === "read" && !eventChannels.some(canUseSocialChannel) ?
            <div className={controls.notice}>
              <p>Este evento precisa de um canal social pronto para responder.</p>
              {canManageChannels ? <Link href={channelHref} className={controls.textAction}>Revisar canais disponíveis</Link> :
                <p>Peça à administração da empresa para revisar os canais.</p>}
            </div> : null}
          {event.id === "mensagens" ? <div className={`${styles.group} ${styles.settings}`}>
            <p className={styles.secondary}>Quando a pessoa envia uma mensagem, a conversa fica no atendimento. A regra pode encaminhar a mensagem ao Assistente.</p>
            <label className={styles.toggle}><input type="checkbox" checked={draft.dmAutoReply} disabled={!canManage || busy === "save"}
              onChange={event => edit({ dmAutoReply: event.currentTarget.checked })} /> Encaminhar mensagens recebidas à IA</label>
            <p className={styles.secondary}>Se a IA estiver pausada na conversa ou a conversa estiver com um atendente, o Assistente deixa a resposta com a equipe.</p>
            {canManageAi ? <div><Link href={assistantHref} className={controls.textAction}>Abrir configuração do Assistente</Link></div> : null}
          </div> : event.id === "seguidores" ? <p className={styles.secondary}>
            A Cyprian registra o evento quando a rede o disponibiliza. O envio automático começa por uma mensagem recebida ou um comentário elegível.
          </p> : <>
            <p className={styles.secondary}>Se mais de uma regra combinar com a publicação e o texto, vale a primeira regra habilitada na ordem abaixo. O horário e o pedido para parar ainda podem impedir o envio.</p>
            {event.id === "messenger" ? <p className={styles.secondary}>Regras sem publicações selecionadas também podem se aplicar ao Facebook.</p> : null}
            {ambiguous ? <p className={controls.error} role="alert">Há regras com a mesma identificação. Revise a lista de Automações do Instagram antes de ativar novas respostas.</p>
              : overlaps.length ? <p className={controls.notice}>Algumas regras podem atender ao mesmo comentário. Confira a prioridade na lista.</p> : null}
            <RuleList rules={configuredRules} overlaps={overlaps} messenger={event.id === "messenger"} />
            <div><Link href={automationEditor} className={controls.textAction}>Abrir regras de comentário
              <ExternalLink size={16} aria-hidden="true" /></Link></div>
            <div className={styles.settings}>
              <label className={styles.toggle}><input type="checkbox" checked={draft.commentAutoReply}
                disabled={!canManage || busy === "save"} onChange={event => edit({ commentAutoReply: event.currentTarget.checked })} />
                Usar resposta pública padrão quando nenhuma regra combinar
              </label>
              <details className={controls.advanced}>
                <summary>Instruções da resposta pública padrão</summary>
                <label>Orientação para o comentário
                  <textarea value={draft.commentPrompt} maxLength={800} disabled={!canManage || busy === "save"}
                    onChange={event => edit({ commentPrompt: event.currentTarget.value })} />
                </label>
              </details>
            </div>
            <p className={styles.secondary}>A pausa da IA em Conversas vale para mensagens recebidas ali. Para suspender as respostas a comentários, pause as regras sociais.</p>
          </>}
          {event.id !== "seguidores" && eventChannels.length ? <details className={controls.advanced}>
            <summary>Canais deste evento</summary>
            {eventChannels.map(item => <ChannelRow
              key={item.id} item={item} tenantId={tenantId} verified={channels.status === "read"} canManage={canManageChannels} />)}
          </details> : null}
        </section> : null}
      </div> : currentView === "limites" ? <section className={styles.panel} aria-labelledby="social-limits-title">
        <header><h2 id="social-limits-title">Horários e exceções</h2></header>
        <div className={styles.settings}>
          <label className={styles.toggle}><input type="checkbox" checked={draft.enabled} disabled={!canManage || busy === "save"}
            onChange={event => edit({ enabled: event.currentTarget.checked })} /> Habilitar respostas sociais</label>
          <p className={styles.secondary}>A pausa abrange as regras sociais de comentários e o encaminhamento de novas mensagens à IA. O atendimento humano continua em Conversas.</p>
          <div className={styles.schedule}>
            <label>Fuso horário <input value={draft.activeHours.timezone} placeholder="America/Sao_Paulo" maxLength={80}
              disabled={!canManage || busy === "save"} onChange={event => edit({ activeHours: { ...draft.activeHours, timezone: event.currentTarget.value } })} /></label>
            <label>Início <input type="time" value={draft.activeHours.start} disabled={!canManage || busy === "save"}
              onChange={event => edit({ activeHours: { ...draft.activeHours, start: event.currentTarget.value } })} /></label>
            <label>Fim <input type="time" value={draft.activeHours.end} disabled={!canManage || busy === "save"}
              onChange={event => edit({ activeHours: { ...draft.activeHours, end: event.currentTarget.value } })} /></label>
          </div>
          <p className={styles.secondary}>Horários iguais liberam o dia inteiro nos dias selecionados.</p>
          <fieldset className={styles.days}><legend>Dias ativos</legend>
            {DAYS.map(([day, label]) => <label key={day}><input type="checkbox" checked={draft.activeHours.days.includes(day)}
              disabled={!canManage || busy === "save"} onChange={event => {
                const days = event.currentTarget.checked ? [...draft.activeHours.days, day].sort((a, b) => a - b)
                  : draft.activeHours.days.filter(value => value !== day);
                edit({ activeHours: { ...draft.activeHours, days } });
              }} /> {label}</label>)}
          </fieldset>
          <label>Palavras para parar respostas
            <textarea value={draft.optOut} disabled={!canManage || busy === "save"} placeholder="parar, stop, sair"
              onChange={event => edit({ optOut: event.currentTarget.value })} />
          </label>
          <p className={styles.secondary}>Separe por vírgulas. A Cyprian registra o pedido de parada para o perfil social.</p>
          <details className={controls.advanced}>
            <summary>Palavras que ajudam a identificar interesse comercial</summary>
            <div className={styles.settings}>
              <label>Preço <textarea value={draft.pricing} disabled={!canManage || busy === "save"}
                onChange={event => edit({ pricing: event.currentTarget.value })} /></label>
              <label>Compra <textarea value={draft.purchase} disabled={!canManage || busy === "save"}
                onChange={event => edit({ purchase: event.currentTarget.value })} /></label>
              <label>Agendamento <textarea value={draft.scheduling} disabled={!canManage || busy === "save"}
                onChange={event => edit({ scheduling: event.currentTarget.value })} /></label>
            </div>
          </details>
        </div>
      </section> : <section className={styles.panel} aria-labelledby="social-history-title">
        <header className={controls.actions}>
          <h2 id="social-history-title">Interações recentes</h2>
          <button type="button" className={controls.secondary} disabled={Boolean(busy)}
            onClick={() => void readWorkspace(!dirty)}>Atualizar histórico</button>
        </header>
        <div className={styles.settings}>
          <div><label htmlFor="social-history-filter">Visibilidade</label>
            <select id="social-history-filter" value={filter} onChange={event => setFilter(event.currentTarget.value)}>
              <option value="all">Todas as interações</option>
              <option value="public">Respostas públicas</option>
              <option value="private">Mensagens privadas</option>
            </select>
          </div>
          {history.length ? <ul className={styles.rows}>{history.map(log => <li key={log.id}>
            <details className={styles.logRow}>
              <summary><strong>{log.actorName || "Perfil social"}</strong><small>
                {socialDeliveryLabel(log) || socialEventLabel(log.eventType)} · {log.channelType === "instagram" ? "Instagram" : log.channelType === "messenger" ? "Messenger" : "Canal social"} · {socialLogDate(log.updatedAt)}
              </small></summary>
              <div className={styles.logContent}>
                <div><StateBadge {...socialLogState(log)} /></div>
                {log.automationRuleName ? <p className={styles.secondary}>Origem da regra · {log.automationRuleName}</p> : null}
                {log.text ? <p>{log.text}</p> : null}
                {log.responseText ? <div className={controls.notice}>
                  <strong>{socialDeliveryLabel(log) || "Resposta registrada · visibilidade indisponível"}</strong><p>{log.responseText}</p>
                </div> : null}
                {log.chatId ? <Link href={`/cliente/painel/inbox?${new URLSearchParams({ tenantId, chatId: log.chatId })}`}
                  className={controls.textAction}>Ver conversa</Link> : null}
              </div>
            </details>
          </li>)}</ul> : <p className={styles.secondary}>Nenhuma interação recente para este filtro.</p>}
        </div>
      </section>}
    </>}
  </div>;
}

function RuleList({ rules, overlaps, messenger }: {
  rules: TenantSocialAutomationConfig["commentRules"]; overlaps: ReturnType<typeof overlappingCommentRules>; messenger: boolean;
}) {
  const enabled = rules.filter(rule => rule.enabled && (!messenger || (!rule.instagramAccount && rule.mediaIds.length === 0)));
  if (!enabled.length) return <p className={styles.secondary}>Nenhuma regra específica habilitada para esse recorte.</p>;
  return <ol className={styles.rows} aria-label="Regras habilitadas em ordem de prioridade">
    {enabled.map((rule, index) => {
      const higher = overlaps.find(pair => pair.later === rule && enabled.includes(pair.first));
      return <li key={`${rule.id}-${index}`} className={styles.ruleRow}>
        <span className={styles.ruleOrder}>{index + 1}.</span>
        <div><strong>{rule.name}</strong>
          <small>{rule.mediaIds.length ? `${rule.mediaIds.length} publicação(ões) selecionada(s)` : "Todas as publicações"} · {messenger || !rule.privateReply ? "Resposta pública" : "Resposta privada"}</small>
          <small>{rule.keywords.length ? `Palavras · ${rule.keywords.join(", ")}` : "Qualquer texto"}</small>
          {higher ? <small>{higher.fullyCovered ? `A regra “${higher.first.name}” cobre as mesmas condições.`
            : `Se também combinar, “${higher.first.name}” vem primeiro.`}</small> : null}
        </div>
      </li>;
    })}
  </ol>;
}

function ChannelRow({ item, tenantId, verified, canManage }: {
  item: SocialChannel; tenantId: string; verified: boolean; canManage: boolean;
}) {
  const name = item.displayName || (item.type === "instagram" ? "Instagram" : "Messenger");
  const ready = verified && canUseSocialChannel(item);
  const badge = verified ? ready ? "Canal apto" : "Precisa de atenção" : "Situação a confirmar";
  if (!canManage) return <div className={styles.channelLink}>{name} <StateBadge label={badge} tone="neutral" /></div>;
  return <Link className={styles.channelLink} href={`/cliente/painel/configuracoes/canais?${new URLSearchParams({ tenantId, channelId: item.id })}`}>
    {name}<StateBadge label={badge} tone={ready ? "success" : "warning"} />
  </Link>;
}
