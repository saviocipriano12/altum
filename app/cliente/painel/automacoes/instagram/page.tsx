"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Instagram, Loader2, MessageCircle, Plus, Settings2, Sparkles, Trash2, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { fetchInboxJson } from "@/lib/inbox-request";
import { parseKeywordList } from "@/lib/server/social/config";
import { ambiguousCommentRules, mergeSocialPolicyEdits, newCommentOverlaps, needsCommentPriorityReview,
  socialLogDate, socialLogState, type SocialLog as Log, type SocialCommentRule as CommentRule, type TenantSocialAutomationConfig as Config } from "@/lib/social-response-policy";
type Channel = { id: string; type: string; status: string; displayName?: string; externalAccountId?: string; availableForInstagramRules?: boolean };
type Payload = { config?: Config; logs?: Log[]; channels?: Channel[]; error?: string };
type Media = { id: string; caption: string; mediaType: string; thumbnailUrl: string; permalink: string; timestamp: string };
type TemplateId = "dm" | "comment" | "pricing" | "scheduling";
type Template = { id: TemplateId; title: string; description: string; trigger: string; message: string; keywords: string };
type WizardState = { id: string; accountId?: string; template: Template; step: number; keywords: string; message: string; scope: "all" | "selected"; mediaIds: string[]; privateReply: boolean };
type MediaState = { key: string; items: Media[]; error: string; loading: boolean };

const TEMPLATES: Template[] = [
  { id: "dm", title: "Responder novas DMs", description: "Acolha mensagens e respostas aos stories no Direct.", trigger: "Nova mensagem iniciada pela pessoa", message: "Ola! Obrigado por chamar. Como posso ajudar voce hoje?", keywords: "" },
  { id: "comment", title: "Comentario vira conversa", description: "Escolha todos os posts ou uma publicacao e envie uma resposta privada.", trigger: "Novo comentario em post ou reel", message: "Obrigado pelo comentario, {{nome}}! Aqui estao os detalhes que voce pediu.", keywords: "" },
  { id: "pricing", title: "Vender por palavra-chave", description: "Entregue preco, link ou oferta a quem comentar a palavra escolhida.", trigger: "Comentario com palavra-chave", message: "Oi, {{nome}}! Vi seu interesse. Vou te passar os detalhes desta oferta por aqui.", keywords: "quero, preco, valor" },
  { id: "scheduling", title: "Agendar pelo comentario", description: "Converta pedidos de contato em proximo passo comercial.", trigger: "Comentario pedindo contato ou agenda", message: "Oi, {{nome}}! Vamos encontrar o melhor horario. Qual periodo funciona para voce?", keywords: "agendar, reuniao, horario" },
];

export default function InstagramAutomationPage() {
  const { tenant } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <InstagramAutomationWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId])} />;
}

function InstagramAutomationWorkspace() {
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_automations") || hasCapability("manage_channels");
  const [config, setConfig] = useState<Config | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("");
  const [mediaState, setMediaState] = useState<MediaState | null>(null);
  const [mediaRetry, setMediaRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkingProfile, setCheckingProfile] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [wizard, setWizard] = useState<WizardState | null>(null);
  const wizardTrigger = useRef<HTMLButtonElement | null>(null);
  const saveLock = useRef(false);

  const load = useCallback(async () => {
    if (!tenant?.tenantId) return;
    const { response, payload } = await fetchInboxJson<Payload>(signal => authedFetch(
      `/api/tenant/${encodeURIComponent(tenant.tenantId)}/social-automations`, { signal },
    ), 18_000);
    if (!response.ok || !payload.config) throw new Error(payload.error || "Nao foi possivel carregar a automacao.");
    setConfig(payload.config); setLogs(payload.logs || []); setChannels(payload.channels || []);
  }, [tenant?.tenantId]);

  useEffect(() => { void load().catch((caught) => setError(caught instanceof Error ? caught.message : "Falha ao carregar.")).finally(() => setLoading(false)); }, [load]);
  useEffect(() => {
    if (wizard || !wizardTrigger.current) return;
    const trigger = wizardTrigger.current;
    wizardTrigger.current = null;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, [wizard]);

  const profiles = useMemo(() => channels.filter((channel) => channel.type === "instagram"), [channels]);
  const instagram = channelId ? profiles.find(channel => channel.id === channelId)
    : profiles.find(channel => channel.availableForInstagramRules) ?? profiles[0];
  const accountId = instagram?.externalAccountId;
  const selectedId = instagram?.id;
  const account = selectedId && accountId ? { channelId: selectedId, accountId } : undefined;
  const accountReady = Boolean(account && instagram?.availableForInstagramRules);
  const wizardAccountReady = accountReady && wizard?.accountId === accountId;
  const mediaKey = wizardAccountReady && selectedId && accountId && wizard?.scope === "selected" && wizard.template.id !== "dm"
    ? JSON.stringify([selectedId, accountId]) : null;
  const currentMedia = mediaState?.key === mediaKey ? mediaState : null;
  const rules = (config?.commentRules ?? []).filter(rule => !rule.instagramAccount || rule.instagramAccount.channelId === selectedId
    || !profiles.some(profile => profile.id === rule.instagramAccount?.channelId));
  const activity = logs.filter(log => log.channelType === "instagram");
  const sent = activity.filter(log => log.status === "sent").length;
  const failed = activity.filter(log => log.status === "failed").length;
  const active = config?.enabled ? rules.filter(rule => rule.enabled &&
    (!rule.instagramAccount || (accountReady && rule.instagramAccount.channelId === selectedId && rule.instagramAccount.accountId === accountId))).length : 0;

  useEffect(() => {
    if (!mediaKey || !tenant?.tenantId || !selectedId || !accountId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ channelId: selectedId, accountId });
    setMediaState({ key: mediaKey, items: [], error: "", loading: true });
    void fetchInboxJson<{ media?: Media[]; error?: string }>(deadline => authedFetch(
      `/api/tenant/${encodeURIComponent(tenant.tenantId)}/social-automations/media?${query}`,
      { signal: AbortSignal.any([controller.signal, deadline]) },
    ), 15_000).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload.media)) throw new Error(payload.error || "Não foi possível carregar as publicações.");
      setMediaState({ key: mediaKey, items: payload.media, error: "", loading: false });
    }).catch(caught => {
      if (!controller.signal.aborted) setMediaState({
        key: mediaKey, items: [], loading: false,
        error: caught instanceof Error ? caught.message : "Não foi possível carregar as publicações.",
      });
    });
    return () => controller.abort();
  }, [tenant?.tenantId, mediaKey, selectedId, accountId, mediaRetry]);

  async function save(next: Config, successMessage: string, newRule?: CommentRule) {
    if (!tenant?.tenantId || !canManage || !config || saveLock.current) return false;
    saveLock.current = true;
    setSaving(true); setError(""); setNotice("");
    try {
      const endpoint = `/api/tenant/${encodeURIComponent(tenant.tenantId)}/social-automations`;
      const check = await authedFetch(endpoint, { signal: AbortSignal.timeout(18_000) });
      const saved = await check.json() as Payload;
      if (!check.ok || saved.config?.tenantId !== tenant.tenantId) throw new Error("Não foi possível conferir a ordem atual das regras.");
      if (saved.channels) setChannels(saved.channels);
      if (newRule && saved.config.commentRules.some(rule => JSON.stringify(rule) === JSON.stringify(newRule))) {
        setConfig(saved.config);
        setNotice(saved.config.enabled ? successMessage : "Regra salva. As respostas sociais continuam pausadas.");
        return true;
      }
      if (newRule?.instagramAccount && !saved.channels?.some(channel => channel.availableForInstagramRules &&
        channel.id === newRule.instagramAccount?.channelId && channel.externalAccountId === newRule.instagramAccount.accountId)) {
        throw new Error("Reconecte a conta selecionada. O texto da regra continua aqui.");
      }
      if (newRule?.instagramAccount && newRule.mediaIds.length) {
        const { channelId, accountId } = newRule.instagramAccount;
        const params = new URLSearchParams({ channelId, accountId });
        const confirmed = await fetchInboxJson<{ media?: Media[] }>(signal => authedFetch(`${endpoint}/media?${params}`, { signal }), 15_000);
        if (!confirmed.response.ok || !Array.isArray(confirmed.payload.media)) {
          throw new Error("Não foi possível conferir as publicações. Aguarde e tente novamente.");
        }
        if (newRule.mediaIds.some(id => !confirmed.payload.media?.some(item => item.id === id))) {
          setWizard(current => current ? { ...current, step: 1, mediaIds: [] } : null);
          setMediaRetry(value => value + 1);
          throw new Error("Uma publicação deixou de aparecer na conta. Confira a seleção para publicar.");
        }
      }
      const merged = mergeSocialPolicyEdits(config, saved.config, next);
      if (!merged) throw new Error("As regras mudaram em outra edição. Confira a configuração atual antes de publicar.");
      if (needsCommentPriorityReview(saved.config, merged) && ambiguousCommentRules(merged.commentRules)) {
        throw new Error("Há regras com a mesma identificação. Revise as regras existentes antes de habilitar outra.");
      }
      const priorities = newCommentOverlaps(saved.config, merged);
      if (priorities.length && !window.confirm(
        `“${priorities[0].first.name}” vem antes de “${priorities[0].later.name}” quando as duas combinam com o comentário. Salvar com essa ordem?`
      )) return false;
      const response = await authedFetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(22_000), body: JSON.stringify(merged) });
      const payload = await response.json() as Payload;
      if (!response.ok || payload.config?.tenantId !== tenant.tenantId) throw new Error(payload.error || "Não foi possível confirmar a publicação.");
      if (newRule && !payload.config.commentRules.some(rule => rule.id === newRule.id)) {
        throw new Error("A regra não aparece na configuração salva. Revise o limite de regras antes de repetir.");
      }
      setConfig(payload.config); setNotice(payload.config.enabled ? successMessage : "Regra salva. As respostas sociais continuam pausadas."); return true;
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Nao foi possivel publicar."); return false; }
    finally { saveLock.current = false; setSaving(false); }
  }

  function chooseProfile(id: string) {
    if (saving) return;
    setChannelId(id);
    setMediaState(null);
    setMediaRetry(value => value + 1);
    setWizard(current => current ? { ...current, mediaIds: [], accountId: profiles.find(profile => profile.id === id)?.externalAccountId } : null);
    setError("");
  }

  async function checkProfile() {
    if (checkingProfile || saving) return;
    setCheckingProfile(true);
    setError("");
    try { await load(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Não foi possível conferir a conexão."); }
    finally { setCheckingProfile(false); }
  }

  function openTemplate(template: Template, trigger: HTMLButtonElement) {
    wizardTrigger.current = trigger;
    setError("");
    setMediaState(null);
    if (selectedId) setChannelId(selectedId);
    setWizard({ id: crypto.randomUUID(), accountId, template, step: 1, keywords: template.keywords,
      message: template.message, scope: "all", mediaIds: [], privateReply: template.id !== "dm" });
  }

  async function publish() {
    if (!config || !wizard) return;
    if (wizard.scope === "selected" && wizard.mediaIds.length === 0) { setError("Escolha ao menos uma publicacao."); return; }
    if (wizard.template.id === "dm") {
      if (await save({ ...config, dmAutoReply: true }, "Encaminhamento de mensagens para o Assistente habilitado.")) setWizard(null);
      return;
    }
    if (!account || !wizardAccountReady) { setError("Confirme uma conta de Instagram conectada antes de publicar."); return; }
    if (config.commentRules.length >= 30) { setError("Há 30 regras cadastradas. Remova uma regra antes de criar outra."); return; }
    if (wizard.scope === "selected" && wizard.mediaIds.some(id => !currentMedia?.items.some(item => item.id === id))) {
      setError("Revise as publicações selecionadas para esta conta.");
      return;
    }
    const rule: CommentRule = {
      id: wizard.id,
      name: wizard.template.title,
      enabled: true,
      mediaIds: wizard.scope === "selected" ? wizard.mediaIds : [],
      keywords: parseKeywordList(wizard.keywords, []),
      message: wizard.message.trim(),
      privateReply: wizard.privateReply,
      instagramAccount: account,
    };
    if (await save({ ...config, commentRules: [...config.commentRules, rule] }, `Regra “${wizard.template.title}” salva.`, rule)) setWizard(null);
  }

  async function toggleRule(id: string) { if (config) await save({ ...config, commentRules: config.commentRules.map((rule) => rule.id === id ? { ...rule, enabled: !rule.enabled } : rule) }, "Automacao atualizada."); }
  async function removeRule(id: string) {
    const rule = config?.commentRules.find(item => item.id === id);
    if (config && rule && window.confirm(`Remover a regra “${rule.name}”?`)) {
      await save({ ...config, commentRules: config.commentRules.filter(item => item.id !== id) }, "Regra removida.");
    }
  }

  if (loading) return <div className="grid min-h-[24vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-fuchsia-600" /></div>;
  if (!config) return <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
    <p role="alert">{error || "Automação indisponível."}</p>
    <button type="button" className="min-h-11 font-semibold underline" disabled={checkingProfile} onClick={() => void checkProfile()}>Tentar novamente</button>
  </div>;

  const channelSettings = `/cliente/painel/configuracoes/canais?${new URLSearchParams({ tenantId: config.tenantId, ...(selectedId ? { channelId: selectedId } : {}) })}`;

  return (
    <div className="space-y-5" data-tour-key="instagram-content">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Automações do Instagram</h1>
          <p className="mt-1 text-sm text-[var(--cliente-text-muted)]">Escolha a conta e decida como responder aos comentários.</p>
        </div>
        {canManage ? <button type="button" onClick={event => openTemplate(TEMPLATES[1], event.currentTarget)}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--cliente-primary)] px-4 text-sm font-semibold text-white">
          <Plus className="h-4 w-4" /> Nova automação
        </button> : null}
      </header>
      {!wizard && error ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
      {notice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p> : null}
      <section className="grid items-center gap-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          <ProfileSelect profiles={profiles} selectedId={selectedId} onChange={chooseProfile} disabled={saving} />
          <p className="mt-1 text-xs text-[var(--cliente-text-muted)]" role="status">
            {accountReady ? "Conta disponível para novas regras." : instagram ? "A conta precisa de revisão antes de publicar." : "Conecte uma conta do Instagram para publicar."}
          </p>
        </div>
        {!accountReady && canManage ? <Link href={channelSettings} className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)]">Revisar conexão</Link> : null}
      </section>
      <section className="grid grid-cols-3 gap-2 sm:gap-3" aria-label="Resumo das automações">
        <Stat label="Regras ativas" value={String(active)} />
        <Stat label="Envios recentes" value={String(sent)} />
        <Stat label="Falhas recentes" value={String(failed)} />
      </section>
      <section id="regras-comentarios" className="grid scroll-mt-20 gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <article className="min-w-0 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Regras de comentário</h2>
            {!config.enabled ? <span className="text-xs text-[var(--cliente-text-muted)]">Respostas sociais pausadas</span> : null}
          </div>
          <div className="mt-3 space-y-2">
            {rules.length ? rules.map(rule => {
              const usable = !rule.instagramAccount ||
                (accountReady && rule.instagramAccount.channelId === selectedId && rule.instagramAccount.accountId === accountId);
              const target = rule.instagramAccount ? (usable ? instagram?.displayName || "Conta selecionada" : "Conta original indisponível") : "Canais sociais da empresa";
              return <AutomationRow key={rule.id} title={rule.name}
                description={`${target} · ${rule.mediaIds.length ? `${rule.mediaIds.length} publicação(ões)` : "Todas as publicações"} · ${rule.privateReply ? "Direct no Instagram" : "Comentário público"}`}
                active={rule.enabled} state={!rule.enabled ? "Desligada" : !config.enabled ? "Pausada" : usable ? "Ativa" : "Conta indisponível"}
                onToggle={() => void toggleRule(rule.id)} onRemove={() => void removeRule(rule.id)}
                disabled={!canManage || saving} toggleDisabled={!rule.enabled && !usable} />;
            }) : <p className="rounded-xl bg-[var(--cliente-panel-soft)] p-3 text-sm text-[var(--cliente-text-muted)]">Nenhuma regra de comentário para esta conta.</p>}
          </div>
          <Link className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)]"
            href={`/cliente/painel/configuracoes/social?${new URLSearchParams({ tenantId: config.tenantId, secao: "instagram" })}`}>
            Conferir política e prioridade das respostas
          </Link>
        </article>
        <article className="min-w-0 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:p-5">
          <h2 className="font-semibold">Atividade recente do Instagram</h2>
          <div className="mt-3 space-y-2">
            {activity.slice(0, 6).map(log => <div key={log.id} className="rounded-xl bg-[var(--cliente-panel-soft)] p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <p className="min-w-0 break-words text-sm font-medium">{log.actorName || "Interação do Instagram"}</p>
                <span className="text-xs font-semibold">{socialLogState(log).label}</span>
              </div>
              <p className="mt-1 text-xs text-[var(--cliente-text-muted)]">{socialLogDate(log.updatedAt)}</p>
            </div>)}
            {!activity.length ? <p className="text-sm text-[var(--cliente-text-muted)]">Nenhuma interação recente no Instagram.</p> : null}
          </div>
        </article>
      </section>
      {canManage ? <section className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 sm:p-5">
        <h2 className="font-semibold">Comece por um modelo</h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {TEMPLATES.map(template => <button type="button" key={template.id} onClick={event => openTemplate(template, event.currentTarget)}
            className="min-h-11 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-3 text-left hover:border-[var(--cliente-primary)]">
            <span className="block text-sm font-semibold">{template.title}</span>
            <span className="mt-1 block text-xs text-[var(--cliente-text-muted)]">{template.description}</span>
          </button>)}
        </div>
      </section> : null}
      <details className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
        <summary className="cursor-pointer text-sm font-semibold"><Settings2 className="mr-2 inline h-4 w-4" /> Ajustes locais do Instagram</summary>
        <p className="mt-3 text-sm text-[var(--cliente-text-muted)]">Conhecimento único da empresa para Instagram, WhatsApp e Assistente.</p>
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          <Link href={channelSettings} className="inline-flex min-h-11 items-center font-semibold">Gerenciar conta</Link>
          <Link href="/cliente/painel/conhecimento" className="inline-flex min-h-11 items-center font-semibold">Revisar conhecimento da IA</Link>
        </div>
      </details>
      {wizard ? <Wizard value={wizard} profiles={profiles} selectedId={selectedId} accountReady={wizardAccountReady}
        needsAccountSelection={accountReady && !wizardAccountReady}
        accountLabel={instagram?.displayName || "Conta do Instagram"} settingsHref={channelSettings}
        checkingProfile={checkingProfile} onSelectProfile={chooseProfile} onCheckProfile={() => void checkProfile()}
        media={currentMedia?.items ?? []} mediaLoading={Boolean(mediaKey && (!currentMedia || currentMedia.loading))}
        mediaError={currentMedia?.error || ""} onRetryMedia={() => setMediaRetry(value => value + 1)}
        saving={saving} error={error} onChange={setWizard} onClose={() => setWizard(null)} onPublish={() => void publish()} /> : null}
    </div>
  );
}

function ProfileSelect({ profiles, selectedId, onChange, disabled }: {
  profiles: Channel[]; selectedId?: string; onChange: (id: string) => void; disabled?: boolean;
}) {
  return (
    <label className="block text-xs font-semibold">
      Conta do Instagram
      <select value={selectedId ?? ""} disabled={disabled || !profiles.length} onChange={event => onChange(event.target.value)}
        className="mt-1 min-h-11 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-sm">
        <option value="" disabled>{profiles.length ? "Escolha uma conta" : "Nenhuma conta disponível"}</option>
        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.displayName || profile.externalAccountId || "Perfil do Instagram"}</option>)}
      </select>
    </label>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
    <p className="text-xs text-[var(--cliente-text-muted)]">{label}</p><p className="mt-1 text-xl font-semibold">{value}</p>
  </div>;
}

function AutomationRow({ title, description, active, state, onToggle, onRemove, disabled, toggleDisabled }: {
  title: string; description: string; active: boolean; state: string; onToggle: () => void; onRemove: () => void; disabled: boolean; toggleDisabled: boolean;
}) {
  return <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cliente-border)] p-3">
    <div className="min-w-0">
      <p className="break-words text-sm font-semibold">{title}</p>
      <p className="mt-1 text-xs text-[var(--cliente-text-muted)]">{description}</p>
      <p className="mt-1 text-xs font-medium">{state}</p>
    </div>
    <div className="flex items-center gap-2">
      <button type="button" onClick={onRemove} disabled={disabled} aria-label={`Remover ${title}`}
        className="grid h-11 w-11 place-items-center rounded-lg text-red-700 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
      <button type="button" onClick={onToggle} disabled={disabled || toggleDisabled}
        className="min-h-11 rounded-lg border border-[var(--cliente-border)] px-3 text-xs font-semibold disabled:opacity-50"
        aria-label={`${active ? "Desligar" : "Ligar"} ${title}`}>{active ? "Desligar" : "Ligar"}</button>
    </div>
  </div>;
}

function Wizard({ value, profiles, selectedId, accountReady, needsAccountSelection, accountLabel, settingsHref, checkingProfile, onSelectProfile, onCheckProfile,
  media, mediaLoading, mediaError, onRetryMedia, saving, error, onChange, onClose, onPublish }: {
  value: WizardState;
  profiles: Channel[];
  selectedId?: string;
  accountReady: boolean;
  needsAccountSelection: boolean;
  accountLabel: string;
  settingsHref: string;
  checkingProfile: boolean;
  onSelectProfile: (id: string) => void;
  onCheckProfile: () => void;
  media: Media[];
  mediaLoading: boolean;
  mediaError: string;
  onRetryMedia: () => void;
  saving: boolean;
  error: string;
  onChange: (value: WizardState) => void;
  onClose: () => void;
  onPublish: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const needsMedia = value.template.id !== "dm";
  const validTrigger = !needsMedia || value.scope === "all" || value.mediaIds.length > 0;
  const canAdvance = value.step === 1 ? validTrigger : !needsMedia || Boolean(value.message.trim());

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} aria-label="Criar automação" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }} className="fixed inset-0 m-auto max-h-[92vh] w-[calc(100%_-_2rem)] max-w-5xl overflow-auto rounded-[26px] bg-white text-slate-950 shadow-xl backdrop:bg-slate-950/60">
    <header className="flex items-start justify-between border-b border-slate-100 p-5 sm:p-6">
      <div><p className="text-xs font-semibold text-slate-600">Etapa {value.step} de 3</p>
        <h2 className="mt-1 text-xl font-semibold">{value.template.title}</h2></div>
      <button type="button" onClick={onClose} disabled={saving} aria-label="Fechar" className="grid h-11 w-11 place-items-center">
        <X className="h-5 w-5" />
      </button>
    </header>
    <div className={needsMedia ? "grid lg:grid-cols-[1fr_340px]" : ""}>
      <div className="p-5 sm:p-7">
        {error ? <p className="mb-4 text-sm text-red-700" role="alert">{error}</p> : null}
        {needsMedia ? <div className="mb-5 space-y-2">
          <ProfileSelect profiles={profiles} selectedId={selectedId} onChange={id => {
            if (value.step !== 1) onChange({ ...value, step: 1 });
            onSelectProfile(id);
          }} disabled={saving || checkingProfile} />
          {!accountReady ? (
            <div className="flex flex-wrap items-center gap-x-3 text-xs">
              <p>{needsAccountSelection ? "Confirme o perfil para vincular este rascunho." : "A conta precisa estar conectada para publicar."}</p>
              {needsAccountSelection && selectedId ? <button type="button" className="min-h-11 font-semibold underline"
                disabled={saving} onClick={() => {
                  onChange({ ...value, step: 1 });
                  onSelectProfile(selectedId);
                }}>Usar esta conta</button> : (
                <>
                  <Link href={settingsHref} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center font-semibold underline">Revisar conexão em outra aba</Link>
                  <button type="button" className="min-h-11 font-semibold underline" disabled={checkingProfile || saving}
                    onClick={onCheckProfile}>{checkingProfile ? "Verificando…" : "Verificar conexão"}</button>
                </>
              )}
            </div>
          ) : null}
        </div> : null}
        {value.step === 1 ? <StepTrigger value={value} media={media} mediaLoading={mediaLoading}
          mediaError={mediaError} onRetryMedia={onRetryMedia} onChange={onChange} />
          : value.step === 2 && !needsMedia ? <>
            <h3 className="font-semibold">Quem responde às mensagens?</h3>
            <p className="mt-3 text-sm leading-6">Este ajuste é compartilhado pelo Direct e pelo Messenger da empresa. O Assistente segue a política social e o estado da conversa.</p>
            <Link href="/cliente/painel/ia" className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)]">
              Configurar o Assistente
            </Link>
          </> : value.step === 2 ? <>
            <label className="block font-semibold">Qual mensagem a pessoa receberá?
              <textarea value={value.message} onChange={event => onChange({ ...value, message: event.target.value })} rows={7} maxLength={900}
                className="mt-5 w-full rounded-2xl border border-slate-200 p-4 text-sm font-normal leading-6" />
            </label>
            <p className="mt-2 text-right text-xs text-slate-600">{value.message.length}/900</p>
          </> : <>
            <h3 className="font-semibold">Revise a regra</h3>
            <div className="mt-5 space-y-3">
              <Review icon={<Sparkles className="h-4 w-4" />} label="Modelo" value={value.template.title} />
              {needsMedia ? <Review icon={<Instagram className="h-4 w-4" />} label="Conta" value={accountLabel} /> : null}
              {needsMedia ? <Review icon={<Instagram className="h-4 w-4" />} label="Publicações"
                value={value.scope === "all" ? "Todas desta conta" : `${value.mediaIds.length} selecionada(s)`} /> : null}
              <Review icon={<MessageCircle className="h-4 w-4" />} label="Destino"
                value={!needsMedia ? "Encaminhamento ao Assistente" : value.privateReply ? "Resposta privada no Direct" : "Resposta pública no comentário"} />
              {needsMedia ? <Review icon={<CheckCircle2 className="h-4 w-4" />} label="Mensagem" value={value.message} /> : null}
            </div>
          </>}
        <div className="mt-8 flex flex-wrap justify-between gap-2">
          <button type="button" disabled={saving} onClick={() => value.step === 1 ? onClose() : onChange({ ...value, step: value.step - 1 })}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold">
            <ArrowLeft className="h-4 w-4" /> {value.step === 1 ? "Cancelar" : "Voltar"}
          </button>
          {value.step < 3 ? <button type="button" disabled={!canAdvance || saving} onClick={() => onChange({ ...value, step: value.step + 1 })}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white disabled:opacity-50">
            Próximo <ArrowRight className="h-4 w-4" />
          </button> : <button type="button" onClick={onPublish} disabled={saving || checkingProfile || (needsMedia && !accountReady)}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Publicar
          </button>}
        </div>
      </div>
      {needsMedia ? <aside className="border-t border-slate-100 bg-slate-50 p-6 lg:border-l lg:border-t-0">
        <p className="text-sm font-semibold text-slate-700">{value.privateReply ? "Prévia da resposta privada" : "Prévia do comentário público"}</p>
        <p className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm leading-6">
          {value.message || "Sua mensagem aparecerá aqui."}
        </p>
      </aside> : null}
    </div>
  </dialog>;
}

function StepTrigger({ value, media, mediaLoading, mediaError, onRetryMedia, onChange }: {
  value: WizardState; media: Media[]; mediaLoading: boolean; mediaError: string;
  onRetryMedia: () => void; onChange: (value: WizardState) => void;
}) {
  if (value.template.id === "dm") return <><h3 className="font-semibold">Quando deve acontecer?</h3>
    <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm">{value.template.trigger}</p></>;
  return (
    <>
      <h3 className="font-semibold">Em quais publicações?</h3>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Choice selected={value.scope === "all"} title="Todas desta conta"
          onClick={() => onChange({ ...value, scope: "all", mediaIds: [] })} />
        <Choice selected={value.scope === "selected"} title="Somente as escolhidas"
          onClick={() => onChange({ ...value, scope: "selected" })} />
      </div>
      {value.scope === "selected" ? (
        <div className="mt-4">
          <p className="text-xs font-semibold">Escolha uma ou mais publicações</p>
          {mediaLoading ? <p role="status" className="mt-2 text-sm">Buscando publicações…</p> : mediaError ? (
            <p role="alert" className="mt-2 text-sm text-red-800">{mediaError}{" "}
              <button type="button" onClick={onRetryMedia} className="min-h-11 font-semibold underline">Tentar novamente</button>
            </p>
          ) : media.length ? (
            <div className="mt-2 grid max-h-64 grid-cols-2 gap-2 overflow-auto sm:grid-cols-3">
              {media.map(item => {
                const selected = value.mediaIds.includes(item.id);
                return <button type="button" key={item.id} aria-pressed={selected}
                  onClick={() => onChange({ ...value, mediaIds: selected ? value.mediaIds.filter(id => id !== item.id) : [...value.mediaIds, item.id] })}
                  className={`min-w-0 overflow-hidden rounded-xl border-2 text-left ${selected ? "border-emerald-600 bg-emerald-50" : "border-slate-200"}`}>
                  {item.thumbnailUrl ? <div className="h-20 bg-slate-100 bg-cover bg-center" style={{ backgroundImage: `url("${item.thumbnailUrl.replace(/["\\]/g, "")}")` }} /> : null}
                  <span className="line-clamp-2 break-words px-2 pt-2 text-xs font-semibold">{item.caption || item.mediaType || "Publicação"}</span>
                  <span className="block px-2 pb-2 text-[11px] text-slate-600">{socialLogDate(item.timestamp)}</span>
                </button>;
              })}
            </div>
          ) : <p className="mt-2 text-sm text-slate-600">Nenhuma publicação disponível para esta seleção.</p>}
        </div>
      ) : null}
      <label className="mt-4 block text-xs font-semibold">Palavras que ativam (opcional)
        <input value={value.keywords} onChange={event => onChange({ ...value, keywords: event.target.value })}
          placeholder="Ex. quero, catálogo, preço" className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal" />
      </label>
      <label className="mt-3 flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={value.privateReply} onChange={event => onChange({ ...value, privateReply: event.target.checked })} />
        Enviar no Direct em vez de responder no comentário
      </label>
    </>
  );
}

function Choice({ selected, title, onClick }: { selected: boolean; title: string; onClick: () => void }) {
  return <button type="button" aria-pressed={selected} onClick={onClick}
    className={`min-h-11 rounded-xl border-2 px-3 text-left text-sm font-medium ${selected ? "border-emerald-600 bg-emerald-50" : "border-slate-200"}`}>
    {title}
  </button>;
}

function Review({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) { return <div className="flex gap-3 rounded-2xl bg-slate-50 p-4"><span className="mt-0.5 text-fuchsia-600">{icon}</span><div><p className="text-xs font-black text-slate-500">{label}</p><p className="mt-1 text-sm leading-6">{value}</p></div></div>; }
