"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Instagram, Loader2, MessageCircle, Plus, Settings2, Sparkles, Trash2, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ambiguousCommentRules, mergeSocialPolicyEdits, newCommentOverlaps, needsCommentPriorityReview,
  type SocialCommentRule as CommentRule, type TenantSocialAutomationConfig as Config } from "@/lib/social-response-policy";
type Log = { id: string; status?: string; actorName?: string; updatedAt?: string };
type Channel = { id: string; type: string; status: string; displayName?: string };
type Payload = { config?: Config; logs?: Log[]; channels?: Channel[]; error?: string };
type Media = { id: string; caption: string; mediaType: string; thumbnailUrl: string; permalink: string; timestamp: string };
type TemplateId = "dm" | "comment" | "pricing" | "scheduling";
type Template = { id: TemplateId; title: string; description: string; trigger: string; message: string; keywords: string };
type WizardState = { template: Template; step: number; keywords: string; message: string; scope: "all" | "selected"; mediaIds: string[]; privateReply: boolean };

const TEMPLATES: Template[] = [
  { id: "dm", title: "Responder novas DMs", description: "Acolha mensagens e respostas aos stories no Direct.", trigger: "Nova mensagem iniciada pela pessoa", message: "Ola! Obrigado por chamar. Como posso ajudar voce hoje?", keywords: "" },
  { id: "comment", title: "Comentario vira conversa", description: "Escolha todos os posts ou uma publicacao e envie uma resposta privada.", trigger: "Novo comentario em post ou reel", message: "Obrigado pelo comentario, {{nome}}! Aqui estao os detalhes que voce pediu.", keywords: "" },
  { id: "pricing", title: "Vender por palavra-chave", description: "Entregue preco, link ou oferta a quem comentar a palavra escolhida.", trigger: "Comentario com palavra-chave", message: "Oi, {{nome}}! Vi seu interesse. Vou te passar os detalhes desta oferta por aqui.", keywords: "quero, preco, valor" },
  { id: "scheduling", title: "Agendar pelo comentario", description: "Converta pedidos de contato em proximo passo comercial.", trigger: "Comentario pedindo contato ou agenda", message: "Oi, {{nome}}! Vamos encontrar o melhor horario. Qual periodo funciona para voce?", keywords: "agendar, reuniao, horario" },
];

function dateTime(value?: string) {
  if (!value) return "Sem registro";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Sem registro" : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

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
  const [media, setMedia] = useState<Media[]>([]);
  const [mediaLoaded, setMediaLoaded] = useState(false);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [wizard, setWizard] = useState<WizardState | null>(null);
  const wizardTrigger = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    if (!tenant?.tenantId) return;
    const response = await authedFetch(`/api/tenant/${tenant.tenantId}/social-automations`);
    const payload = await response.json() as Payload;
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

  const instagram = useMemo(() => channels.find((channel) => channel.type === "instagram"), [channels]);
  const sent = logs.filter((log) => log.status === "sent").length;
  const failed = logs.filter((log) => log.status === "failed").length;
  const active = config?.enabled ? Number(config.dmAutoReply) + config.commentRules.filter(rule => rule.enabled).length : 0;

  async function save(next: Config, successMessage: string) {
    if (!tenant?.tenantId || !canManage || !config || saving) return false;
    setSaving(true); setError(""); setNotice("");
    try {
      const endpoint = `/api/tenant/${encodeURIComponent(tenant.tenantId)}/social-automations`;
      const check = await authedFetch(endpoint, { signal: AbortSignal.timeout(18_000) });
      const saved = await check.json() as Payload;
      if (!check.ok || saved.config?.tenantId !== tenant.tenantId) throw new Error("Não foi possível conferir a ordem atual das regras.");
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
      setConfig(payload.config); setNotice(payload.config.enabled ? successMessage : "Regra salva. As respostas sociais continuam pausadas."); return true;
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Nao foi possivel publicar."); return false; }
    finally { setSaving(false); }
  }

  async function loadMedia() {
    if (!tenant?.tenantId || mediaLoaded || mediaLoading) return;
    setMediaLoading(true); setError("");
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/social-automations/media`);
      const payload = await response.json() as { media?: Media[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Nao foi possivel carregar as publicacoes.");
      setMedia(payload.media || []); setMediaLoaded(true);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Falha ao carregar publicacoes."); }
    finally { setMediaLoading(false); }
  }

  function openTemplate(template: Template, trigger: HTMLButtonElement) {
    wizardTrigger.current = trigger;
    setError("");
    setWizard({ template, step: 1, keywords: template.keywords, message: template.message, scope: "all", mediaIds: [], privateReply: template.id !== "dm" });
    if (template.id !== "dm") void loadMedia();
  }

  async function publish() {
    if (!config || !wizard) return;
    if (wizard.scope === "selected" && wizard.mediaIds.length === 0) { setError("Escolha ao menos uma publicacao."); return; }
    const keywords = wizard.keywords.split(",").map((word) => word.trim().toLowerCase()).filter(Boolean);
    if (wizard.template.id === "dm") {
      if (await save({ ...config, dmAutoReply: true }, "Encaminhamento de mensagens para o Assistente habilitado.")) setWizard(null);
      return;
    }
    const rule: CommentRule = {
      id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `rule_${Date.now()}`,
      name: wizard.template.title,
      enabled: true,
      mediaIds: wizard.scope === "selected" ? wizard.mediaIds : [],
      keywords,
      message: wizard.message,
      privateReply: wizard.privateReply,
    };
    if (await save({ ...config, commentRules: [...(config.commentRules || []), rule] }, `Regra “${wizard.template.title}” salva.`)) setWizard(null);
  }

  async function toggleDm() { if (config) await save({ ...config, dmAutoReply: !config.dmAutoReply }, "Regra atualizada."); }
  async function toggleRule(id: string) { if (config) await save({ ...config, commentRules: config.commentRules.map((rule) => rule.id === id ? { ...rule, enabled: !rule.enabled } : rule) }, "Automacao atualizada."); }
  async function removeRule(id: string) { if (config) await save({ ...config, commentRules: config.commentRules.filter((rule) => rule.id !== id) }, "Automacao removida."); }

  if (loading) return <div className="grid min-h-[24vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-fuchsia-600" /></div>;
  if (!config) return <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700">{error || "Automacao indisponivel."}</div>;

  return <div className="space-y-5" data-tour-key="instagram-content">
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><p className="text-xs font-black uppercase tracking-[0.15em] text-fuchsia-600">Instagram</p><h1 className="mt-1 text-2xl font-black">Automacoes</h1><p className="mt-1 text-sm text-[var(--cliente-text-muted)]">Escolha o gatilho, a publicacao e a mensagem. A Cyprian cuida do restante.</p></div><button onClick={event => openTemplate(TEMPLATES[1], event.currentTarget)} disabled={!canManage} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-black text-white disabled:opacity-50"><Plus className="h-4 w-4" /> Nova automacao</button></header>
    {error ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-700">{error}</p> : null}
    {notice ? <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-bold text-emerald-800">{notice}</p> : null}
    <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)]"
      href={`/cliente/painel/configuracoes/social?${new URLSearchParams({ tenantId: config.tenantId, secao: "instagram" })}`}>
      Conferir política e prioridade das respostas
    </Link>
    <section className="grid gap-3 sm:grid-cols-4"><Stat label="Conta conectada" value={instagram?.status === "active" ? (instagram.displayName || "Ativa") : "Pendente"} good={instagram?.status === "active"} /><Stat label="Automacoes ativas" value={String(active)} good={active > 0} /><Stat label="Respostas enviadas" value={String(sent)} good={sent > 0} /><Stat label="Falhas recentes" value={String(failed)} /></section>
    <section className="rounded-[24px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5"><div className="flex items-center justify-between gap-4"><div><h2 className="font-black">Comece por um modelo</h2><p className="mt-1 text-sm text-[var(--cliente-text-muted)]">Nada e publicado antes da sua confirmacao.</p></div><span className="rounded-full bg-fuchsia-50 px-3 py-1 text-xs font-black text-fuchsia-700">Instagram</span></div><div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{TEMPLATES.map((template) => <button key={template.id} onClick={event => openTemplate(template, event.currentTarget)} disabled={!canManage} className="group rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4 text-left transition hover:-translate-y-0.5 hover:border-fuchsia-300 disabled:opacity-50"><span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-pink-100 text-pink-600"><Instagram className="h-4 w-4" /></span><p className="mt-4 text-sm font-black">{template.title}</p><p className="mt-2 text-xs leading-5 text-[var(--cliente-text-muted)]">{template.description}</p><span className="mt-4 inline-flex items-center gap-1 text-xs font-black text-fuchsia-700">Usar modelo <ArrowRight className="h-3.5 w-3.5" /></span></button>)}</div></section>
    <section id="regras-comentarios" className="scroll-mt-16 grid gap-4 lg:grid-cols-[1.1fr_0.9fr]"><article className="rounded-[24px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5"><h2 className="font-black">Em operacao</h2><div className="mt-4 space-y-3"><AutomationRow title="Responder mensagens no Direct" description="Responde somente depois que a pessoa inicia a conversa." active={config.dmAutoReply} onToggle={() => void toggleDm()} disabled={!canManage || saving} />{config.commentRules.map((rule) => <AutomationRow key={rule.id} title={rule.name} description={`${rule.mediaIds.length ? `${rule.mediaIds.length} publicacao(oes)` : "Todos os posts e reels"}${rule.keywords.length ? ` · palavras: ${rule.keywords.join(", ")}` : ""}`} active={rule.enabled} onToggle={() => void toggleRule(rule.id)} onRemove={() => void removeRule(rule.id)} disabled={!canManage || saving} />)}{!config.commentRules.length ? <p className="rounded-xl bg-[var(--cliente-panel-soft)] p-4 text-sm text-[var(--cliente-text-muted)]">Crie uma automacao de comentario para escolher um post, reel ou todos.</p> : null}</div><div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900"><strong>Novo seguidor:</strong> a Meta nao permite iniciar uma DM apenas porque uma pessoa seguiu o perfil. A alternativa oficial e usar comentario, resposta ao story ou uma mensagem iniciada pela pessoa.</div></article><article className="rounded-[24px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-5"><h2 className="font-black">Atividade recente</h2><div className="mt-4 space-y-2">{logs.slice(0, 6).map((log) => <div key={log.id} className="rounded-xl bg-[var(--cliente-panel-soft)] p-3"><div className="flex justify-between gap-3"><p className="text-sm font-bold">{log.actorName || "Interacao do Instagram"}</p><span className={`text-[10px] font-black uppercase ${log.status === "failed" ? "text-red-600" : "text-emerald-600"}`}>{log.status || "processado"}</span></div><p className="mt-1 text-xs text-[var(--cliente-text-muted)]">{dateTime(log.updatedAt)}</p></div>)}{!logs.length ? <p className="rounded-xl bg-[var(--cliente-panel-soft)] p-4 text-sm text-[var(--cliente-text-muted)]">As primeiras interacoes aparecerao aqui.</p> : null}</div></article></section>
    <details className="rounded-[20px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4"><summary className="cursor-pointer text-sm font-black"><Settings2 className="mr-2 inline h-4 w-4" /> Ajustes locais do Instagram</summary><p className="mt-3 text-xs text-[var(--cliente-text-muted)]">Conhecimento unico da empresa: Instagram, WhatsApp e Assistente usam a mesma base aprovada.</p><div className="mt-4 flex flex-wrap gap-3 text-sm"><Link href="/cliente/painel/configuracoes/canais" prefetch className="rounded-xl border border-[var(--cliente-border)] px-4 py-2 font-bold">Gerenciar conta conectada</Link><Link href="/cliente/painel/conhecimento" prefetch className="rounded-xl border border-[var(--cliente-border)] px-4 py-2 font-bold">Revisar conhecimento da IA</Link></div></details>
    {wizard ? <Wizard value={wizard} media={media} mediaLoading={mediaLoading} saving={saving} error={error} onChange={setWizard} onClose={() => setWizard(null)} onPublish={() => void publish()} /> : null}
  </div>;
}

function Stat({ label, value, good = false }: { label: string; value: string; good?: boolean }) { return <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4"><p className="text-xs font-bold text-[var(--cliente-text-muted)]">{label}</p><p className={`mt-2 text-xl font-black ${good ? "text-emerald-600" : ""}`}>{value}</p></div>; }
function AutomationRow({ title, description, active, onToggle, onRemove, disabled }: { title: string; description: string; active: boolean; onToggle: () => void; onRemove?: () => void; disabled: boolean }) { return <div className="flex items-center justify-between gap-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4"><div><p className="text-sm font-black">{title}</p><p className="mt-1 text-xs text-[var(--cliente-text-muted)]">{description}</p></div><div className="flex items-center gap-2">{onRemove ? <button onClick={onRemove} disabled={disabled} className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remover ${title}`}><Trash2 className="h-4 w-4" /></button> : null}<button onClick={onToggle} disabled={disabled} className={`relative h-7 w-12 rounded-full transition ${active ? "bg-emerald-500" : "bg-slate-300"}`} aria-label={`${active ? "Desligar" : "Ligar"} ${title}`}><span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition ${active ? "left-6" : "left-1"}`} /></button></div></div>; }

function Wizard({ value, media, mediaLoading, saving, error, onChange, onClose, onPublish }: {
  value: WizardState;
  media: Media[];
  mediaLoading: boolean;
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
        {value.step === 1 ? <StepTrigger value={value} media={media} mediaLoading={mediaLoading} onChange={onChange} />
          : value.step === 2 && !needsMedia ? <>
            <h3 className="font-semibold">Quem responde às mensagens?</h3>
            <p className="mt-3 text-sm leading-6">As mensagens recebidas são encaminhadas ao Assistente conforme a política social e o estado da conversa.</p>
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
              {needsMedia ? <Review icon={<Instagram className="h-4 w-4" />} label="Publicações"
                value={value.scope === "all" ? "Todas" : `${value.mediaIds.length} selecionada(s)`} /> : null}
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
          </button> : <button type="button" onClick={onPublish} disabled={saving}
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

function StepTrigger({ value, media, mediaLoading, onChange }: { value: WizardState; media: Media[]; mediaLoading: boolean; onChange: (value: WizardState) => void }) {
  if (value.template.id === "dm") return <><h3 className="font-black">Quando deve acontecer?</h3><div className="mt-5 rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-4 text-sm font-bold">{value.template.trigger}</div></>;
  return <><h3 className="font-black">Em quais publicacoes?</h3><div className="mt-5 grid gap-3 sm:grid-cols-2"><Choice selected={value.scope === "all"} title="Todos os posts e reels" onClick={() => onChange({ ...value, scope: "all", mediaIds: [] })} /><Choice selected={value.scope === "selected"} title="Somente as escolhidas" onClick={() => onChange({ ...value, scope: "selected" })} /></div>{value.scope === "selected" ? <div className="mt-5"><p className="text-xs font-black">Escolha uma ou mais publicacoes</p>{mediaLoading ? <div className="mt-4 flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Buscando no Instagram...</div> : <div className="mt-3 grid max-h-64 grid-cols-2 gap-3 overflow-auto sm:grid-cols-3">{media.map((item) => { const selected = value.mediaIds.includes(item.id); return <button key={item.id} onClick={() => onChange({ ...value, mediaIds: selected ? value.mediaIds.filter((id) => id !== item.id) : [...value.mediaIds, item.id] })} className={`overflow-hidden rounded-xl border-2 text-left ${selected ? "border-emerald-500 bg-emerald-50" : "border-slate-200"}`}><div className="h-24 bg-slate-100 bg-cover bg-center" style={item.thumbnailUrl ? { backgroundImage: `url("${item.thumbnailUrl.replace(/["\\]/g, "")}")` } : undefined} /><p className="line-clamp-2 p-2 text-[11px] font-bold">{item.caption || item.mediaType || "Publicacao"}</p></button>; })}{!media.length ? <p className="col-span-full rounded-xl bg-slate-50 p-4 text-sm text-slate-500">Nenhuma publicacao foi retornada. Confira a permissao de conteudo da conta Meta.</p> : null}</div>}</div> : null}<label className="mt-5 block text-xs font-black">Palavras que ativam (opcional)</label><input value={value.keywords} onChange={(event) => onChange({ ...value, keywords: event.target.value })} placeholder="Ex.: quero, catalogo, preco" className="mt-2 h-12 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-fuchsia-400" /><label className="mt-4 flex items-start gap-3 rounded-xl bg-fuchsia-50 p-4 text-sm"><input type="checkbox" checked={value.privateReply} onChange={(event) => onChange({ ...value, privateReply: event.target.checked })} className="mt-1" /><span><strong>Enviar no Direct</strong><br /><span className="text-xs text-slate-600">A Meta permite uma resposta privada ao comentario dentro da janela oficial.</span></span></label></>;
}

function Choice({ selected, title, onClick }: { selected: boolean; title: string; onClick: () => void }) { return <button onClick={onClick} className={`flex items-center gap-3 rounded-2xl border-2 p-4 text-left text-sm font-bold ${selected ? "border-emerald-400 bg-emerald-50" : "border-slate-200"}`}><span className={`h-4 w-4 rounded-full border-4 ${selected ? "border-emerald-500" : "border-slate-300"}`} />{title}</button>; }
function Review({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) { return <div className="flex gap-3 rounded-2xl bg-slate-50 p-4"><span className="mt-0.5 text-fuchsia-600">{icon}</span><div><p className="text-xs font-black text-slate-500">{label}</p><p className="mt-1 text-sm leading-6">{value}</p></div></div>; }
