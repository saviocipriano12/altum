"use client";

import { useEffect, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton } from "@/app/cliente/painel/components/ui";

type Policy = {
  revision: string | null; enabled: boolean; stageId: string; hours: 24 | 48;
  siteText: string; channelId: string; templateId: string;
};
type Option = { id: string; label: string };
type Template = { id: string; templateName: string; displayText: string };
type Settings = { policy: Policy; stages: Option[]; channels: Option[] };

const inputClass = "block w-full min-h-11 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-sm";

export default function AutomaticFollowUpSettings({ tenantId }: { tenantId: string }) {
  const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/automatic-follow-up";
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Policy | null>(null);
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

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const response = await authedFetch(endpoint, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) {
          setSettings(data);
          setDraft(data.policy);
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
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setTemplates(data.templates || []);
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
    if (!draft || loading || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await authedFetch(endpoint, { method: "POST", headers: {"Content-Type": "application/json"},
        signal: AbortSignal.timeout(20_000), body: JSON.stringify({ ...draft, expectedRevision: draft.revision }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setDraft(data.policy);
      setNotice(data.policy.enabled ? "Retomada automática ativada." : "Retomada automática desativada.");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Não foi possível salvar a regra.");
    } finally {
      setSaving(false);
    }
  }

  return <details onToggle={event => setOpen(event.currentTarget.open)}
    className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5">
    <summary className="cursor-pointer py-1 text-sm font-semibold">Retomada automática</summary>
    {open && <div className="mt-2 space-y-3 text-sm" aria-busy={loading || saving}>
      <p>Quando a IA responder em uma oportunidade da etapa escolhida, a Cyprian pode enviar um retorno se o cliente ficar em silêncio.</p>
      {loading && <p role="status">Carregando regra…</p>}
      {error && <p role="alert">{error}</p>}
      {error && <ClientActionButton type="button" variant="secondary" disabled={loading || saving}
        onClick={() => setReload(count => count + 1)}>Atualizar regra</ClientActionButton>}
      {notice && <p role="status">{notice}</p>}
      {settings && draft && <form onSubmit={save} className="max-w-xl space-y-3">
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
          <label className="block">Mensagem no chat do site
            <textarea className={inputClass} rows={3} maxLength={1024} value={draft.siteText}
              onChange={event => update({ siteText: event.target.value })} />
          </label>
          <label className="block">Número do WhatsApp
            <select className={inputClass} value={draft.channelId} onChange={event => update({ channelId: event.target.value, templateId: "" })}>
              <option value="">Desativado no WhatsApp</option>
              {settings.channels.map(channel => <option value={channel.id} key={channel.id}>{channel.label}</option>)}
            </select>
          </label>
          {channelId && <>
            {templateError && <p role="alert">{templateError}</p>}
            <label className="block">Modelo aprovado
              <select required className={inputClass} value={draft.templateId} disabled={loadingTemplates}
                onChange={event => update({ templateId: event.target.value })}>
                <option value="">{loadingTemplates ? "Consultando modelos…" : "Escolher modelo"}</option>
                {templates.map(template => <option value={template.id} key={template.id}>{template.templateName}</option>)}
              </select>
            </label>
            {selectedTemplate && <p className="whitespace-pre-wrap break-words">{selectedTemplate.displayText}</p>}
          </>}
          <p>Os retornos aparecem na Agenda. A Cyprian interrompe o envio se o cliente responder, a equipe assumir, a regra for desativada ou já houver um pedido de reunião ou um horário marcado.</p>
          <p>A Cyprian também respeita pedidos de tempo e sinais claros de encerramento, como uma despedida ou uma proposta recusada.</p>
        </fieldset>}
        <ClientActionButton type="submit" variant="primary" disabled={saving || loading ||
          enabled && (!draft.stageId || (!draft.siteText.trim() && !channelId) || Boolean(channelId && (!selectedTemplate || loadingTemplates)))}>
          {saving ? "Salvando…" : "Salvar regra de retomada"}
        </ClientActionButton>
      </form>}
    </div>}
  </details>;
}
