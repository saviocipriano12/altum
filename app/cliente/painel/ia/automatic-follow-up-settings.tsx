"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton } from "@/app/cliente/painel/components/ui";

import { readAutomaticReturnPolicy, readAutomaticReturnSettings, readAutomaticReturnTemplates,
  type AutomaticReturnPolicy as Policy, type AutomaticReturnTemplate as Template, type AutomaticReturnSettings as Settings } from "@/lib/client-automatic-follow-up";
import { scheduledFollowUpAgendaHref } from "@/lib/scheduled-follow-up-agenda";

const inputClass = "block w-full min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-base sm:text-sm";

export default function AutomaticFollowUpSettings({ tenantId }: { tenantId: string }) {
  return <AutomaticReturnWorkspace key={tenantId} tenantId={tenantId} />;
}

function AutomaticReturnWorkspace({ tenantId }: { tenantId: string }) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/automatic-follow-up";
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [review, setReview] = useState<Policy | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const reviewMode = useRef(false);
  const writing = useRef(false);
  const active = useRef(true);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [templateError, setTemplateError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const channelId = draft?.channelId || "";
  const enabled = draft?.enabled === true;
  const selectedTemplate = templates.find(template => template.id === draft?.templateId);

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    if (!open || writing.current) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const response = await authedFetch(endpoint, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          if ([401, 403].includes(response.status) && !controller.signal.aborted) { setSettings(null); setDraft(null); }
          throw new Error(data?.error || "Não foi possível carregar a regra.");
        }
        const parsed = readAutomaticReturnSettings(data);
        if (!parsed) throw new Error("A resposta da regra veio incompleta. Tente atualizar.");
        if (!controller.signal.aborted) {
          setSettings(parsed);
          if (reviewMode.current) setReview(parsed.policy);
          else setDraft(current => current ?? parsed.policy);
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Não foi possível carregar a regra.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [open, endpoint, reload]);

  useEffect(() => {
    setTemplates([]);
    setTemplateError("");
    setLoadingTemplates(false);
    if (!open || !enabled || !channelId) return;
    const controller = new AbortController();
    setLoadingTemplates(true);
    void (async () => {
      try {
        const response = await authedFetch(endpoint + "?" + new URLSearchParams({ channelId }),
          { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(data?.error || "Não foi possível carregar os modelos.");
        const parsed = readAutomaticReturnTemplates(data?.templates);
        if (!parsed) throw new Error("A lista de modelos veio incompleta. Tente novamente.");
        if (!controller.signal.aborted) setTemplates(parsed);
      } catch (error) {
        if (!controller.signal.aborted) setTemplateError(error instanceof Error ? error.message : "Não foi possível carregar os modelos.");
      } finally {
        if (!controller.signal.aborted) setLoadingTemplates(false);
      }
    })();
    return () => controller.abort();
  }, [open, enabled, channelId, endpoint, reload]);

  function update(patch: Partial<Policy>) {
    setDraft(current => current ? { ...current, ...patch } : current);
    setError("");
    setNotice("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || loading || saving || needsReview || writing.current) return;
    writing.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    let uncertain = true;
    try {
      const response = await authedFetch(endpoint, { method: "POST", headers: {"Content-Type": "application/json"},
        signal: AbortSignal.timeout(20_000), body: JSON.stringify({ ...draft, expectedRevision: draft.revision }) });
      const data = await response.json().catch(() => null);
      uncertain = response.status === 409 || response.status >= 500 || response.ok;
      if (!response.ok) {
        if ([401, 403].includes(response.status) && active.current) { setSettings(null); setDraft(null); }
        throw new Error(data?.error || "Não foi possível salvar a regra.");
      }
      const policy = readAutomaticReturnPolicy(data?.policy);
      if (!policy) throw new Error("Não foi possível confirmar a regra salva.");
      if (active.current) {
        setDraft(policy);
        setSettings(current => current ? { ...current, policy } : current);
        setNotice(policy.enabled ? "Retomada automática ativada." : "Retomada automática desativada.");
      }
    } catch (error) {
      if (active.current) {
        reviewMode.current = uncertain; setNeedsReview(uncertain); setReview(null);
        setError(uncertain ? "Não foi possível confirmar esta alteração. Confira a regra salva antes de tentar novamente. Seus ajustes continuam aqui."
          : error instanceof Error ? error.message : "Não foi possível salvar a regra.");
      }
    } finally {
      writing.current = false;
      if (active.current) setSaving(false);
    }
  }

  return <details onToggle={event => setOpen(event.currentTarget.open)}
    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5">
    <summary className="cursor-pointer py-1 text-sm font-semibold">Retomada automática
      {settings && <span className="ml-2 text-xs font-normal text-[var(--cliente-card-text-muted)]">{settings.policy.enabled ? "Ativada" : "Desativada"}</span>}
    </summary>
    {open && <div className="mt-2 space-y-3 text-sm" aria-busy={loading || saving}>
      <p>Quando a IA responder em uma oportunidade da etapa escolhida, a Cyprian pode enviar um retorno se o cliente ficar em silêncio.</p>
      <p className="text-[var(--cliente-card-text-muted)]">A regra passa a acompanhar as próximas respostas da IA.</p>
      {loading && <p role="status">Carregando regra…</p>}
      {error && <p role="alert">{error}</p>}
      {(error || needsReview) && !review && <ClientActionButton type="button" variant="secondary" disabled={loading || saving}
        onClick={() => setReload(count => count + 1)}>{needsReview ? "Conferir regra salva" : "Atualizar regra"}</ClientActionButton>}
      {review && <section aria-label="Regra salva na plataforma" className="rounded-lg border border-[var(--cliente-border)] p-3 space-y-2">
        <h3 className="font-semibold">Regra salva na plataforma</h3>
        <p>{review.enabled ? `Ativada · ${settings?.stages.find(stage => stage.id === review.stageId)?.label || "Etapa indisponível"} · ${review.hours} horas` : "Desativada"}</p>
        {review.enabled && review.siteText && <p className="whitespace-pre-wrap break-words">{review.siteText}</p>}
        {review.enabled && review.channelId && <p>WhatsApp · {settings?.channels.find(channel => channel.id === review.channelId)?.label || "Número indisponível"}</p>}
        <div className="flex flex-wrap gap-2">
          <ClientActionButton type="button" variant="secondary" onClick={() => { setDraft(review); reviewMode.current = false; setNeedsReview(false); setReview(null); setError(""); setNotice("Regra salva carregada. Confira os campos antes de alterar."); }}>Usar regra salva</ClientActionButton>
          <ClientActionButton type="button" variant="secondary" onClick={() => { setDraft(current => current ? { ...current, revision: review.revision } : current); reviewMode.current = false; setNeedsReview(false); setReview(null); setError(""); setNotice("Seus ajustes foram mantidos. Revise e salve quando estiver pronto."); }}>Manter meus ajustes</ClientActionButton>
        </div>
      </section>}
      {notice && <p role="status">{notice}</p>}
      {settings && draft && <form onSubmit={save} className="max-w-xl space-y-3">
        <fieldset disabled={loading || saving || needsReview} className="space-y-3">
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={draft.enabled} disabled={loading || saving}
            onChange={event => update({ enabled: event.target.checked })} />
          Ativar retomada automática
        </label>
        {enabled && <fieldset disabled={loading || saving} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">Etapa do funil
              <select required className={inputClass} value={draft.stageId} onChange={event => update({ stageId: event.target.value })}>
                <option value="">Escolher etapa</option>
                {settings.stages.map(stage => <option value={stage.id} key={stage.id}>{stage.label}</option>)}
              </select>
            </label>
            <label className="block">Tempo sem resposta
              <select className={inputClass} value={draft.hours} onChange={event => update({ hours: event.target.value === "48" ? 48 : 24 })}>
                <option value="24">24 horas</option><option value="48">48 horas</option>
              </select>
            </label>
          </div>
          {!settings.stages.length && <p>Não há etapas abertas disponíveis. Revise o funil antes de ativar a retomada.</p>}
          <details>
          <summary className="min-h-11 cursor-pointer py-2 font-medium">Chat do site {draft.siteText.trim() ? "· mensagem configurada" : "· opcional"}</summary>
          <label className="block">Mensagem no chat do site
            <textarea className={inputClass} rows={3} maxLength={1024} value={draft.siteText}
              onChange={event => update({ siteText: event.target.value })} />
          </label>
          {draft.siteText.trim() && <section aria-label="Prévia da mensagem no site" className="rounded-lg bg-[var(--cliente-surface-muted)] p-3"><h3 className="mb-1 text-xs font-semibold">Prévia no chat do site</h3><p className="whitespace-pre-wrap break-words">{draft.siteText}</p></section>}
          </details>
          <label className="block">Número do WhatsApp
            <select className={inputClass} value={draft.channelId} onChange={event => update({ channelId: event.target.value, templateId: "" })}>
              <option value="">Desativado no WhatsApp</option>
              {settings.channels.map(channel => <option value={channel.id} key={channel.id}>{channel.label}</option>)}
            </select>
          </label>
          <p className="text-[var(--cliente-card-text-muted)]">Nesta regra, o WhatsApp usa um número oficial conectado e um modelo aprovado com apenas texto, sem campos variáveis.</p>
          {!settings.channels.length && <p>Nenhum WhatsApp compatível está conectado. Confira os canais da empresa com quem administra as conexões.</p>}
          {channelId && <>
            {templateError && <><p role="alert">{templateError}</p><ClientActionButton type="button" variant="secondary" onClick={() => setReload(count => count + 1)}>Consultar modelos novamente</ClientActionButton></>}
            <label className="block">Modelo aprovado
              <select required className={inputClass} value={draft.templateId} disabled={loadingTemplates}
                onChange={event => update({ templateId: event.target.value })}>
                <option value="">{loadingTemplates ? "Consultando modelos…" : "Escolher modelo"}</option>
                {templates.map(template => <option value={template.id} key={template.id}>{template.templateName}</option>)}
              </select>
            </label>
            {!loadingTemplates && !templateError && !templates.length && <p>Nenhum modelo compatível está disponível para este número.</p>}
            {selectedTemplate && <section aria-label="Prévia da mensagem no WhatsApp" className="rounded-lg bg-[var(--cliente-surface-muted)] p-3"><h3 className="mb-1 text-xs font-semibold">Prévia no WhatsApp</h3><p className="whitespace-pre-wrap break-words">{selectedTemplate.displayText}</p></section>}
          </>}
          <details><summary className="min-h-11 cursor-pointer py-2 font-medium">Quando a Cyprian interrompe o retorno?</summary>
            <p>A Cyprian interrompe o envio se o cliente responder, a equipe assumir, a regra for desativada ou já houver um pedido de reunião ou um horário marcado. Também respeita pedidos de tempo e sinais claros de encerramento, como uma despedida ou uma proposta recusada.</p>
          </details>
        </fieldset>}
        </fieldset>
        <ClientActionButton type="submit" variant="primary" disabled={saving || loading || needsReview ||
          enabled && (!settings.stages.some(stage => stage.id === draft.stageId) || (!draft.siteText.trim() && !channelId) || Boolean(channelId && (!selectedTemplate || loadingTemplates)))}>
          {saving ? "Salvando…" : "Salvar regra de retomada"}
        </ClientActionButton>
        <Link href={scheduledFollowUpAgendaHref(tenantId)} className="inline-flex min-h-11 items-center font-medium underline">Acompanhar retornos na Agenda</Link>
      </form>}
    </div>}
  </details>;
}
