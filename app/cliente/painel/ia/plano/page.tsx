"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { PanelCard, SectionHeader, StateBadge } from "@/app/cliente/painel/components/ui";
import { commercialOfferSteps, commercialSegments, type CommercialHandoffDestination, type CommercialSetup, type CommercialSetupState } from "@/lib/commercial-operating-plan";

const emptyForm: CommercialSetup = {
  name: "Atendimento comercial", segment: "retail", entry: "agent", handoffUserId: "",
  responseMode: "review", shopify: false, knowledge: [], offers: [], intake: [], clarification: "",
};
const emptyDestination: CommercialHandoffDestination = { userId: "", channelId: "", phone: "" };
const field = "mt-1 block w-full min-w-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm";
const button = "inline-flex min-h-10 items-center rounded-xl border border-[var(--cliente-border)] px-3 py-2 text-sm font-semibold disabled:opacity-50";
const primary = `${button} bg-[var(--cliente-primary)] text-white`;
const roles: Record<string, string> = {
  sales: "Atendimento comercial", handoff: "Equipe de atendimento", knowledge: "Base de conhecimento",
  offers: "Produtos e serviços", catalog: "Catálogo Shopify", scheduling: "Agendamento", proposal: "Propostas",
};

function Setup({ tenantId }: { tenantId: string }) {
  const url = `/api/tenant/${encodeURIComponent(tenantId)}/commercial-operations/setup`;
  const [state, setState] = useState<CommercialSetupState | null>(null);
  const [form, setForm] = useState<CommercialSetup>(emptyForm);
  const [editing, setEditing] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acknowledge, setAcknowledge] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [destination, setDestination] = useState<CommercialHandoffDestination>(emptyDestination);

  const load = useCallback(async (signal?: AbortSignal) => {
    const res = await authedFetch(url, { signal, cache: "no-store" });
    const data = await res.json() as CommercialSetupState & { error?: string };
    if (!res.ok) throw new Error(data.error || "Não foi possível carregar o plano.");
    if (signal?.aborted || data.tenantId !== tenantId) return;
    setState(data);
    setForm(data.draft?.form ?? emptyForm);
    setEditing(!data.activePlan || Boolean(data.draft));
    setDirty(false);
    setAcknowledge(false);
    setDestination(data.handoffNotification.destination ?? emptyDestination);
  }, [tenantId, url]);

  useEffect(() => {
    const request = new AbortController();
    void load(request.signal).catch(() => {
      if (!request.signal.aborted) setError("Não foi possível carregar o plano. Tente atualizar.");
    });
    return () => request.abort();
  }, [load]);

  function update(patch: Partial<CommercialSetup>) {
    setForm((current) => ({ ...current, ...patch }));
    setDirty(true);
    setAcknowledge(false);
    setNotice("");
  }

  async function change(body: Record<string, unknown>, success: string) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response = await authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) });
      const payload = await response.json() as { error?: string; review?: CommercialSetupState["review"] };
      if (!response.ok) {
        setError(payload.error || "Não foi possível aplicar a alteração.");
        if (payload.review) setState((current) => current && { ...current, review: payload.review! });
        return;
      }
      setNotice(success);
      await load();
    } catch {
      setError("Atualize o plano para conferir se a alteração foi registrada.");
    } finally { setBusy(false); }
  }

  async function reload() {
    if (dirty && !window.confirm("Atualizar o plano salvo e descartar as alterações deste formulário?")) return;
    setBusy(true);
    setError("");
    try { await load(); }
    catch { setError("Não foi possível atualizar o plano."); }
    finally { setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || busy) return;
    void change({ action: "save", versionId: crypto.randomUUID(), draftRevision: state.draft?.revision ?? 0, form },
      "Rascunho salvo. Confira a revisão antes de ativar.");
  }

  const candidate = state?.draft?.plan ?? state?.activePlan;
  function activate() {
    if (!state || !candidate || dirty || busy || !acknowledge || !state.review?.ready) return;
    setAcknowledge(false);
    void change({ action: "activate", activationId: crypto.randomUUID(), versionId: candidate.versionId,
      activeRevision: state.activeRevision, draftRevision: state.draft?.revision, acknowledge: true },
    "Plano ativo. A empresa está usando o novo atendimento.");
  }

  async function saveNotification(next: CommercialHandoffDestination | null) {
    if (!state || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "handoff_notification", revision: state.handoffNotification.revision, destination: next }) });
      const payload = await response.json() as { revision?: number; error?: string };
      if (!response.ok || typeof payload.revision !== "number") {
        setError(payload.error || "Não foi possível salvar o aviso.");
        return;
      }
      const revision = payload.revision;
      const saved = next ? { ...next, phone: next.phone.replace(/\D/g, "") } : null;
      setState((current) => current && ({ ...current, handoffNotification: { ...current.handoffNotification, revision, destination: saved } }));
      setDestination(saved ?? emptyDestination);
      setNotice(saved ? "WhatsApp do aviso salvo." : "Aviso pelo WhatsApp desativado.");
    } catch {
      setError("Atualize o plano para conferir a configuração do aviso.");
    } finally { setBusy(false); }
  }

  return <>
    <div className="flex flex-wrap items-center gap-3">
      <Link href="/cliente/painel/ia" className={button}>Voltar ao Assistente Cyprian</Link>
      <button type="button" className={button} disabled={busy} onClick={() => void reload()}>Atualizar plano</button>
    </div>
    {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
    {notice ? <p role="status" className="text-sm font-semibold">{notice}</p> : null}
    {state ? <PanelCard className="space-y-3">
      <h2 className="text-lg font-bold">Aviso de transferência pelo WhatsApp</h2>
      <p className="text-sm">Quando a Cyprian transferir uma conversa para esta pessoa, ela recebe o pedido do cliente e o link para atender.</p>
      <form onSubmit={(event) => { event.preventDefault(); void saveNotification(destination); }}>
        <fieldset disabled={busy} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <label>Quem recebe o aviso<select className={field} required value={destination.userId}
              onChange={(event) => setDestination({ ...destination, userId: event.target.value })}>
              <option value="">Selecione uma pessoa</option>
              {state.people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>WhatsApp do vendedor<input className={field} required type="tel" maxLength={32}
              placeholder="+55 31 90000-0000" value={destination.phone}
              onChange={(event) => setDestination({ ...destination, phone: event.target.value })} /></label>
            <label>Canal de envio por QR<select className={field} required value={destination.channelId}
              onChange={(event) => setDestination({ ...destination, channelId: event.target.value })}>
              <option value="">Selecione o canal</option>
              {state.handoffNotification.channels.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
          </div>
          {!state.handoffNotification.channels.length ? <p className="text-sm">Conecte um <Link className="underline" href="/cliente/painel/configuracoes/canais">WhatsApp compartilhado por QR</Link> para enviar os avisos.</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={button} disabled={!destination.userId || !destination.phone || !destination.channelId}>
              Salvar aviso
            </button>
            {state.handoffNotification.destination ? <button type="button" className={button} onClick={() => void saveNotification(null)}>Desativar aviso</button> : null}
          </div>
        </fieldset>
      </form>
    </PanelCard> : null}
    {!state ? <p>{error ? "Carregue o plano para continuar." : "Carregando plano…"}</p>
      : state.execution ? <PanelCard className="space-y-3">
        <StateBadge label={state.execution === "active" ? "Primeira ativação concluída" : "IA pausada"} tone={state.execution === "active" ? "success" : "warning"} />
        {state.activePlan ? <h2 className="text-lg font-bold">{state.activePlan.name} · revisão {state.activeRevision}</h2> : null}
        <Link href="/cliente/painel/inbox" className={button}>Abrir Conversas</Link>
      </PanelCard> : <>
        {!editing ? <button type="button" className={button} onClick={() => setEditing(true)}>Preparar outro plano</button> : null}
        {editing ? <form onSubmit={save}>
          <fieldset disabled={busy} className="space-y-4">
            <PanelCard className="space-y-4">
              <h2 className="text-lg font-bold">Como a equipe atende</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <label>Nome do plano<input className={field} required maxLength={160} value={form.name} onChange={(event) => update({ name: event.target.value })} /></label>
                <label>Tipo de empresa<select className={field} value={form.segment} onChange={(event) => update({ segment: event.target.value as CommercialSetup["segment"] })}>
                  {commercialSegments.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select></label>
                <label>Quem recebe a primeira mensagem<select className={field} value={form.entry} onChange={(event) => update({ entry: event.target.value as CommercialSetup["entry"] })}>
                  <option value="agent">Agente de atendimento</option><option value="human">Pessoa da equipe</option>
                </select></label>
                <label>Pessoa para receber transferências<select className={field} required={form.entry === "human"} value={form.handoffUserId}
                  onChange={(event) => update({ handoffUserId: event.target.value })}>
                  <option value="">Selecione uma pessoa</option>{state.people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select></label>
                <label>Envio de respostas<select className={field} value={form.responseMode} onChange={(event) => update({ responseMode: event.target.value as CommercialSetup["responseMode"] })}>
                  <option value="review">Com aprovação da equipe</option><option value="automatic">Automático, conforme o plano</option>
                </select></label>
              </div>
            </PanelCard>
            <PanelCard className="space-y-4">
              <h2 className="text-lg font-bold">Fontes para responder e vender</h2>
              <label className="flex items-start gap-2"><input type="checkbox" checked={form.shopify} onChange={(event) => update({ shopify: event.target.checked })} /> Consultar produtos, variantes e fotos na Shopify</label>
              <details className="rounded-xl border border-[var(--cliente-border)] p-3">
                <summary className="cursor-pointer font-semibold">Conhecimento e ofertas · {form.knowledge.length + form.offers.length} vinculadas</summary>
                <div className="mt-3 max-h-72 space-y-3 overflow-y-auto">
                  {!state.sources.length ? <p>Cadastre fontes na <Link href="/cliente/painel/conhecimento" className="underline">Base de conhecimento</Link> ou em <Link href="/cliente/painel/produtos-servicos" className="underline">Produtos e serviços</Link>.</p> : null}
                  {state.sources.map((source) => {
                    if (source.type === "catalog") {
                      const offer = form.offers.find(({ documentId }) => documentId === source.id);
                      return <div key={source.id}>
                        <label className="flex items-start gap-2"><input type="checkbox" checked={Boolean(offer)}
                          onChange={(event) => update({ offers: event.target.checked
                            ? [...form.offers, { documentId: source.id, allowedNextSteps: [] }]
                            : form.offers.filter(({ documentId }) => documentId !== source.id) })} /> {source.name}</label>
                        {offer ? <div className="ml-5 mt-1 flex flex-wrap gap-3">
                          {commercialOfferSteps.map(({ id, label }) => <label key={id} className="flex items-center gap-1 text-sm">
                            <input type="checkbox" checked={offer.allowedNextSteps.includes(id)} onChange={(event) =>
                              update({ offers: form.offers.map((item) => item.documentId === source.id ? { ...item,
                                allowedNextSteps: event.target.checked ? [...item.allowedNextSteps, id] : item.allowedNextSteps.filter((step) => step !== id) } : item) })} />
                            {label}
                          </label>)}
                        </div> : null}
                      </div>;
                    }
                    return <label key={source.id} className="flex items-start gap-2"><input type="checkbox"
                      checked={form.knowledge.some(({ documentId }) => documentId === source.id)} onChange={(event) => update({
                        knowledge: event.target.checked ? [...form.knowledge, { documentId: source.id, type: source.type as "faq" | "policy" }]
                          : form.knowledge.filter(({ documentId }) => documentId !== source.id),
                      })} /> {source.name}</label>;
                  })}
                </div>
              </details>
              {form.knowledge.some((item) => !state.sources.some(({ id }) => id === item.documentId)) ||
                form.offers.some((item) => !state.sources.some(({ id }) => id === item.documentId)) ?
                <button type="button" className={button} onClick={() => update({
                  knowledge: form.knowledge.filter((item) => state.sources.some(({ id }) => id === item.documentId)),
                  offers: form.offers.filter((item) => state.sources.some(({ id }) => id === item.documentId)),
                })}>Remover fontes indisponíveis</button> : null}
            </PanelCard>
            <PanelCard className="space-y-3">
              <h2 className="text-lg font-bold">Perguntas durante o atendimento</h2>
              {form.intake.map((item, index) => <div key={index} className="grid items-end gap-2 sm:grid-cols-[1fr_2fr_auto]">
                <label>Dado a registrar<input required className={field} maxLength={160} value={item.label} onChange={(event) => update({
                  intake: form.intake.map((row, at) => at === index ? { ...row, label: event.target.value } : row),
                })} /></label>
                <label>Pergunta<input required className={field} maxLength={240} value={item.question} onChange={(event) => update({
                  intake: form.intake.map((row, at) => at === index ? { ...row, question: event.target.value } : row),
                })} /></label>
                <button type="button" className={button} onClick={() => update({ intake: form.intake.filter((_, at) => at !== index) })}>Remover pergunta</button>
              </div>)}
              <button type="button" className={button} disabled={form.intake.length >= 40} onClick={() => update({ intake: [...form.intake, { label: "", question: "" }] })}>Adicionar pergunta</button>
              <label className="block">Pergunta para esclarecer um pedido<input className={field} maxLength={240}
                value={form.clarification} onChange={(event) => update({ clarification: event.target.value })} placeholder="Qual produto você está procurando?" /></label>
            </PanelCard>
            <button type="submit" className={primary} disabled={Boolean(state.draft) && !dirty}>{busy ? "Salvando…" : "Salvar rascunho"}</button>
          </fieldset>
        </form> : null}
        {candidate && !dirty ? <PanelCard className="space-y-3">
          <h2 className="text-lg font-bold">Revisão para ativar</h2>
          <p className="font-semibold">{candidate.name}</p>
          <p className="text-sm">{candidate.roles.map((role) => roles[role] || role).join(", ")}</p>
          {state.review?.ready ? <>
            <p className="text-sm">A ativação troca o atendimento da empresa para este plano.</p>
            <label className="flex items-start gap-2"><input type="checkbox" checked={acknowledge} disabled={busy}
              onChange={(event) => setAcknowledge(event.target.checked)} /> Conferi o plano e quero iniciar o atendimento com ele.</label>
            <button type="button" className={primary} disabled={busy || !acknowledge} onClick={activate}>Ativar atendimento</button>
          </> : <><p className="font-semibold">Pendências de ativação</p>
            <ul className="list-disc space-y-1 pl-5 text-sm">{state.review?.blockers.map((blocker) =>
              <li key={`${blocker.code}:${blocker.detail}`}>{blocker.detail}</li>)}</ul>
          </>}
        </PanelCard> : null}
      </>}
  </>;
}

export default function OperatingPlanPage() {
  const { tenant, hasCapability } = useClienteTenant();
  return <div className="client-daily-page space-y-5">
    <SectionHeader title="Plano de atendimento" subtitle="Defina quem atende, quais fontes usar e como a equipe acompanha os envios." />
    {tenant?.tenantId && hasCapability("manage_ai") ? <Setup key={`${tenant.tenantId}:${tenant.userId}`} tenantId={tenant.tenantId} />
      : <p>A configuração do plano está disponível para gestores do atendimento.</p>}
  </div>;
}
