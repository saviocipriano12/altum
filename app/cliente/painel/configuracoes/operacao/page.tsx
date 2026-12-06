"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Loader2, Play } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, PageHeader, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { changedSettings } from "@/app/cliente/painel/configuracoes/empresa/company-settings";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";
import { ROUTING_CHANNELS, ROUTING_SCENARIOS, type RoutingChannel, type RoutingDraft, type RoutingPreview, type RoutingScenario } from "@/lib/inbox-routing-preview";
import type { InboxAssignmentReason, TenantOperator } from "@/lib/inbox-routing-policy";

type OperationForm = RoutingDraft & { firstResponseSlaMinutes: number };
type Team = { id: string; name: string };
type SettingsResponse = {
  error?: string;
  settings?: { businessHours?: string; timezone?: string; rules?: { inbox?: Partial<OperationForm> & { teams?: Team[] } } };
};

const defaults: OperationForm = {
  firstResponseSlaMinutes: 15, assignmentMode: "manual", autoAssignOnInbound: false,
  prioritizeHighPriority: true, preferOnlineAgents: true, strictChannelRouting: false,
  fallbackToAnyAgent: true, businessHoursOnly: false, defaultTeam: "comercial",
};
const modeLabels = { manual: "Manual", round_robin: "Rodízio da equipe", least_loaded: "Menor número de conversas" } as const;
const reasons: Record<InboxAssignmentReason, string> = {
  manual: "A regra está em modo manual.",
  outside_hours: "O atendimento automático segue o horário comercial.",
  no_operators: "Nenhum membro da equipe está habilitado para esta distribuição.",
  offline: "A equipe elegível está fora de serviço.",
  at_capacity: "A equipe elegível atingiu o limite de conversas.",
  channel: "A equipe elegível está sem cobertura para este canal.",
  team: "O time responsável está sem pessoas disponíveis e a alternativa está desativada.",
};
const availability: Record<TenantOperator["availability"], string> = {
  online: "Online", busy: "Ocupado", offline: "Fora de serviço",
};
const field = "client-input block min-h-11 w-full rounded-xl border px-3 py-2 text-base sm:text-sm";

function effectiveMode(form: OperationForm) {
  return form.autoAssignOnInbound ? form.assignmentMode : "manual";
}

function describeRule(form: OperationForm, teamName: string) {
  const mode = effectiveMode(form);
  if (mode === "manual") return "Novas conversas aguardam atribuição na fila da empresa.";
  const hours = form.businessHoursOnly ? "durante o horário comercial" : "a qualquer hora";
  return `${modeLabels[mode]} no time ${teamName}, ${hours}.`;
}

function RoutingSimulation({ tenantId, draft }: { tenantId: string; draft: OperationForm }) {
  const [channel, setChannel] = useState<RoutingChannel>("whatsapp");
  const [scenario, setScenario] = useState<RoutingScenario>("current");
  const [preview, setPreview] = useState<{ forInput: string; result: RoutingPreview } | null>(null);
  const [error, setError] = useState<{ forInput: string; message: string } | null>(null);
  const [pending, setPending] = useState(false);
  const input = JSON.stringify({ draft, channel, scenario });
  const current = preview?.forInput === input ? preview.result : null;

  async function simulate(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    setPreview(null);
    try {
      const { response, payload } = await fetchInboxJson<RoutingPreview & { error?: string }>(signal =>
        authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/settings/inbox-preview`, {
          method: "POST", signal, headers: { "Content-Type": "application/json" }, body: input,
        }));
      if (!response.ok) throw new Error(payload.error || "Não foi possível simular a distribuição.");
      setPreview({ forInput: input, result: payload });
    } catch (failure) {
      setError({ forInput: input, message: failure instanceof Error ? failure.message : "Tente simular novamente." });
    } finally {
      setPending(false);
    }
  }

  return (
    <PanelCard className="min-w-0 rounded-2xl p-4 sm:p-5">
      <h2 className="text-base font-semibold">Simular distribuição</h2>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">
        Confira o destino de uma conversa nova em um canal compartilhado, sem responsável definido.
      </p>
      <form className="mt-4 space-y-3" onSubmit={simulate}>
        <label className="block space-y-1 text-sm font-medium">
          Canal
          <select aria-label="Canal" className={field} value={channel} onChange={event => setChannel(event.target.value as RoutingChannel)}>
            {Object.entries(ROUTING_CHANNELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="block space-y-1 text-sm font-medium">
          Cenário
          <select aria-label="Cenário" className={field} value={scenario} onChange={event => setScenario(event.target.value as RoutingScenario)}>
            {Object.entries(ROUTING_SCENARIOS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <ClientActionButton type="submit" disabled={pending} className="w-full rounded-xl sm:w-auto">
          {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          {pending ? "Calculando…" : "Simular regra"}
        </ClientActionButton>
      </form>
      {error?.forInput === input && <p role="alert" className="mt-3 text-sm text-[var(--cliente-danger)]">{error.message}</p>}
      {current && (
        <div className="mt-4 space-y-3">
          <div role="status" className="space-y-1 rounded-xl bg-[var(--cliente-surface-muted)] p-3.5">
            <p className="text-xs font-semibold text-[var(--cliente-card-text-muted)]">Resultado da simulação</p>
            {current.result ? (
              <>
                <p className="break-words font-semibold">{current.result.operator}</p>
                <p className="text-sm text-[var(--cliente-card-text-muted)]">
                  {current.result.team} · {current.result.open} {current.result.open === 1 ? "conversa aberta" : "conversas abertas"}
                  {current.result.limit ? ` de ${current.result.limit}` : ""}
                  {current.result.reserved > 0 && ` · ${current.result.reserved} em atribuição`}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold">Fila da empresa · Sem responsável</p>
                {current.reason && <p className="text-sm text-[var(--cliente-card-text-muted)]">{reasons[current.reason]}</p>}
                <Link href={commercialHref("inbox", { tenantId, inboxQueue: "unassigned" })} className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold underline-offset-4 hover:underline">
                  Ver fila sem responsável <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </>
            )}
          </div>
          {current.team.length > 0 && <details>
            <summary className="cursor-pointer py-2 text-sm font-semibold">Disponibilidade e capacidade</summary>
            {scenario === "at_capacity" && <p className="pb-2 text-xs text-[var(--cliente-card-text-muted)]">Nesta simulação, pessoas sem limite cadastrado continuam com capacidade disponível.</p>}
            <ul className="divide-y divide-[var(--cliente-border)]">
              {current.team.map((person, index) => (
                <li key={`${person.name}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="break-words font-medium">{person.name}</span>
                  <span className="text-xs text-[var(--cliente-card-text-muted)]">
                    {availability[person.availability]} · {person.open}{person.limit ? ` de ${person.limit}` : " sem limite"}
                    {person.reserved > 0 && ` · ${person.reserved} em atribuição`}
                  </span>
                </li>
              ))}
            </ul>
          </details>}
        </div>
      )}
    </PanelCard>
  );
}

function RoutingSettings({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/settings`;
  const [saved, setSaved] = useState<OperationForm | null>(null);
  const [form, setForm] = useState<OperationForm>(defaults);
  const [teamOptions, setTeamOptions] = useState<Team[]>([]);
  const [hours, setHours] = useState({ businessHours: "Seg-Sex 09:00-18:00", timezone: "America/Sao_Paulo" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const reviewRef = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async (controller: AbortController) => {
    setLoading(true);
    setError("");
    try {
      const { response, payload } = await fetchInboxJson<SettingsResponse>(signal =>
        authedFetch(endpoint, { signal: AbortSignal.any([signal, controller.signal]) }));
      if (controller.signal.aborted) return;
      if (!response.ok || !payload.settings) throw new Error(payload.error || "Não foi possível carregar as regras.");
      const inbox = payload.settings.rules?.inbox;
      const mode = inbox?.assignmentMode;
      const active: OperationForm = {
        assignmentMode: mode === "round_robin" || mode === "least_loaded" ? mode : "manual",
        autoAssignOnInbound: inbox?.autoAssignOnInbound === true,
        prioritizeHighPriority: inbox?.prioritizeHighPriority !== false,
        preferOnlineAgents: inbox?.preferOnlineAgents !== false,
        strictChannelRouting: inbox?.strictChannelRouting === true,
        fallbackToAnyAgent: inbox?.fallbackToAnyAgent !== false,
        businessHoursOnly: inbox?.businessHoursOnly === true,
        defaultTeam: inbox?.defaultTeam || defaults.defaultTeam,
        firstResponseSlaMinutes: inbox?.firstResponseSlaMinutes ?? defaults.firstResponseSlaMinutes,
      };
      setForm(active);
      setSaved(active);
      setTeamOptions(inbox?.teams || []);
      setHours({ businessHours: payload.settings.businessHours || "Seg-Sex 09:00-18:00",
        timezone: payload.settings.timezone || "America/Sao_Paulo" });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Não foi possível carregar as regras.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [endpoint]);

  const loadController = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    void load(controller);
  }, [load]);

  useEffect(() => {
    reload();
    return () => loadController.current?.abort();
  }, [reload]);
  useEffect(() => {
    if (!reviewing || !reviewRef.current) return;
    reviewRef.current.scrollIntoView({ block: "center" });
    reviewRef.current.focus({ preventScroll: true });
  }, [reviewing]);

  const teams = [...new Map([{ id: "comercial", name: "Comercial" }, ...teamOptions].map(team => [team.id, team])).values()];
  if (form.defaultTeam && !teams.some(team => team.id === form.defaultTeam)) teams.push({ id: form.defaultTeam, name: form.defaultTeam });
  const teamName = (id: string) => teams.find(team => team.id === id)?.name || id;
  const changes = saved ? changedSettings(saved, form) : {};
  const dirty = Object.keys(changes).length > 0;

  function edit(patch: Partial<OperationForm>) {
    setForm(previous => ({ ...previous, ...patch }));
    setReviewing(false);
    setNotice("");
    setError("");
  }

  async function save() {
    if (saving || !canManage || !reviewing || !dirty) return;
    setError("");
    setNotice("");
    setSaving(true);
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string }>(signal => authedFetch(endpoint, {
        method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: { inbox: changes } }),
      }));
      if (!response.ok) throw new Error(payload.error || "Não foi possível salvar a regra.");
      setSaved(form);
      setReviewing(false);
      setNotice("Regra de atendimento salva.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível confirmar a gravação.");
    } finally {
      setSaving(false);
    }
  }

  const preferences: Array<{ key: "preferOnlineAgents" | "prioritizeHighPriority" | "strictChannelRouting" | "fallbackToAnyAgent"; label: string }> = [
    { key: "preferOnlineAgents", label: "Dar preferência a quem está online" },
    { key: "prioritizeHighPriority", label: "Priorizar quem está online no empate de conversas urgentes" },
    { key: "strictChannelRouting", label: "Restringir a quem pode atender o canal" },
    { key: "fallbackToAnyAgent", label: "Buscar em outro time quando o time responsável estiver indisponível" },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title="Distribuição de atendimento" subtitle="Defina como as novas conversas chegam à equipe." />
      {loading ? <p role="status" className="flex items-center gap-2 p-4 text-sm"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando regras…</p> :
        !saved ? <PanelCard className="space-y-3 p-4"><p role="alert">{error}</p><ClientActionButton onClick={reload}>Tentar novamente</ClientActionButton></PanelCard> : (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <StateBadge label="Regra ativa" tone="neutral" />
              <p>{describeRule(saved, teamName(saved.defaultTeam))}</p>
            </div>
            <section className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
              <PanelCard className="min-w-0 space-y-4 rounded-2xl p-4 sm:p-5">
                <h2 className="text-base font-semibold">Regras de entrada</h2>
                <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (dirty && canManage) setReviewing(true); }}>
                  <fieldset className="space-y-4" disabled={saving || !canManage}>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-sm font-medium">
                        Como distribuir
                        <select aria-label="Como distribuir" className={field} value={effectiveMode(form)} onChange={event => {
                          const assignmentMode = event.target.value as OperationForm["assignmentMode"];
                          edit({ assignmentMode, autoAssignOnInbound: assignmentMode !== "manual" });
                        }}>
                          {Object.entries(modeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>
                      <label className="block space-y-1 text-sm font-medium">
                        Time padrão
                        <select aria-label="Time padrão" className={field} value={form.defaultTeam} onChange={event => edit({ defaultTeam: event.target.value })}>
                          {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-sm font-medium">
                        Quando distribuir
                        <select aria-label="Quando distribuir" className={field} value={String(form.businessHoursOnly)} onChange={event => edit({ businessHoursOnly: event.target.value === "true" })}>
                          <option value="false">A qualquer hora</option>
                          <option value="true">Só no horário comercial</option>
                        </select>
                      </label>
                      <label className="block space-y-1 text-sm font-medium">
                        Prazo para primeira resposta (min)
                        <input className={field} type="number" min={5} max={1440} required value={form.firstResponseSlaMinutes}
                          onChange={event => edit({ firstResponseSlaMinutes: event.target.valueAsNumber || 0 })} />
                      </label>
                    </div>
                    {form.businessHoursOnly && <p className="text-sm text-[var(--cliente-card-text-muted)]">
                      {hours.businessHours} · {hours.timezone}
                    </p>}
                    <details className="border-t border-[var(--cliente-border)] pt-2">
                      <summary className="cursor-pointer py-2 text-sm font-semibold">Preferências da equipe e de canal</summary>
                      {preferences.map(({ key, label }) => (
                        <label key={key} className="flex min-h-11 items-center gap-3 py-1.5 text-sm">
                          <input className="h-4 w-4 shrink-0 accent-[var(--cliente-accent)]" type="checkbox"
                            checked={form[key]} onChange={event => edit({ [key]: event.target.checked })} />
                          {label}
                        </label>
                      ))}
                    </details>
                  </fieldset>
                  <p className="text-sm text-[var(--cliente-card-text-muted)]">
                    Quando a regra não encontra um atendente, a conversa fica sem responsável na fila da empresa.
                  </p>
                  {!reviewing && <ClientActionButton type="submit" variant="primary" disabled={!canManage || !dirty} className="w-full rounded-xl sm:w-auto">
                    Revisar alterações
                  </ClientActionButton>}
                  {reviewing && (
                    <div className="space-y-2 rounded-xl bg-[var(--cliente-surface-muted)] p-3.5">
                      <h3 tabIndex={-1} ref={reviewRef} className="font-semibold">Confirmar nova regra</h3>
                      <p className="text-sm">{describeRule(form, teamName(form.defaultTeam))}</p>
                      <p className="text-sm text-[var(--cliente-card-text-muted)]">
                        A regra vale para as próximas distribuições. Para transferir um atendimento em andamento, abra a conversa.
                      </p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <ClientActionButton type="button" variant="primary" disabled={saving} onClick={() => void save()}>
                          {saving ? "Salvando…" : "Aplicar regra"}
                        </ClientActionButton>
                        <ClientActionButton type="button" variant="ghost" disabled={saving} onClick={() => setReviewing(false)}>Voltar à edição</ClientActionButton>
                      </div>
                    </div>
                  )}
                </form>
                {error && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p>}
                {notice && <p role="status" className="text-sm text-[var(--cliente-success)]">{notice}</p>}
              </PanelCard>
              {canManage && <RoutingSimulation tenantId={tenantId} draft={form} />}
            </section>
            <Link href={`/cliente/painel/configuracoes/usuarios?${new URLSearchParams({ tenantId })}`}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold underline-offset-4 hover:underline">
              Ajustar disponibilidade e limites da equipe <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </>
        )}
    </div>
  );
}

export default function ClienteOperacaoPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <RoutingSettings key={tenant.tenantId} tenantId={tenant.tenantId} canManage={hasCapability("manage_settings")} />;
}
