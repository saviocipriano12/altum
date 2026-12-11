"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, PageHeader, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { isTenantReadiness, tenantReadinessUrl, useTenantReadiness, type TenantReadinessPayload } from "@/app/cliente/painel/hooks/use-tenant-readiness";
import { authedFetch } from "@/app/lib/authed-fetch";
import { clientReadinessTaskHref, whatsappDeliveryTestHref } from "@/lib/client-readiness-navigation";
import { getClientRouteAccessRule } from "@/lib/client-route-access";
import { clientSettingsHref } from "@/lib/client-settings-index";
import { fetchInboxJson } from "@/lib/inbox-request";
import type { TenantGoLiveCriterion, TenantGoLiveValidation, TenantOnboardingStep } from "@/lib/server/tenant-readiness";

const criterionText: Record<string, { title: string; action: string; instruction: string }> = {
  channel_connected: { title: "Canal de atendimento", action: "Configurar canais", instruction: "Conecte um canal que possa receber mensagens e responder clientes." },
  ai_enabled: { title: "Atendimento com IA", action: "Abrir Assistente Cyprian", instruction: "Revise o assistente antes de habilitar o atendimento com IA." },
  knowledge_minimum: { title: "Conhecimento do assistente", action: "Revisar conhecimento", instruction: "Publique informações que o assistente pode usar para responder clientes." },
  owner_handoff: { title: "Responsáveis pelo atendimento", action: "Revisar responsáveis", instruction: "Defina quem acompanha a operação, quem assume as conversas da IA e a equipe padrão." },
  usage_cost_limits: { title: "Limites de uso da IA", action: "Revisar limites", instruction: "Revise o orçamento mensal e o limite de atendimentos com IA." },
  company_profile: { title: "Dados da empresa", action: "Editar dados da empresa", instruction: "Revise o perfil comercial e o contato principal." },
  operation_rules: { title: "Distribuição e prazo de resposta", action: "Configurar atendimento", instruction: "Defina a equipe padrão e o prazo para a primeira resposta." },
  team_coverage: { title: "Equipe de atendimento", action: "Abrir equipe", instruction: "Confira as pessoas disponíveis para assumir conversas e retornos." },
};

const formatDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" });
const rowLink = "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]";
const primaryLink = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--cliente-primary)] px-4 text-sm font-semibold text-[var(--cliente-on-primary)] hover:bg-[var(--cliente-primary-hover)]";

type Feedback = { error?: boolean; text: string };
type Operation = { kind: "validation" } | { kind: "step"; id: string };

function validationText(validation?: TenantGoLiveValidation) {
  if (!validation || validation.status === "not_checked") return "Nenhuma verificação registrada.";
  const date = Date.parse(validation.checkedAt || validation.approvedAt || "");
  const person = validation.checkedByName || validation.approvedByName;
  const result = validation.status === "approved" ? "Verificação aprovada" : "Verificação com pendências";
  return `${result}${Number.isFinite(date) ? ` em ${formatDate.format(date)}` : ""}${person ? ` por ${person}` : ""}.`;
}

export default function ClienteGoLivePage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const search = useSearchParams();
  const tenantId = tenant?.tenantId || "";
  const { readiness, loading, failed, checkedAt, refresh, receiveSnapshot } = useTenantReadiness(tenantId, {
    userId: tenant?.userId,
    refreshOnMount: true,
  });
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const requestPending = useRef(false);
  const canValidate = hasCapability("manage_settings");
  const preparationStatus = readiness?.setup?.status;
  const preparationHref = canValidate && preparationStatus
    ? clientReadinessTaskHref("/cliente/painel/onboarding", tenantId) : null;
  const preparationLabel = preparationStatus === "ready" ? "Ver preparação"
    : preparationStatus === "in_progress" ? "Continuar preparação" : "Preparar empresa";
  const canUseInbox = hasModule("inbox");
  const itemFromLink = search.get("item");
  const criteria = [...(readiness?.checklist || [])].sort((a, b) =>
    Number(b.critical && b.blocking) - Number(a.critical && a.blocking) ||
    Number(b.status !== "ready") - Number(a.status !== "ready"));
  const blockers = criteria.filter(item => item.critical && item.blocking);
  const activation = readiness?.activation;
  const validation = activation?.validation;
  const approved = activation?.status === "approved";
  const firstBlocker = blockers[0];
  const firstAction = blockers.flatMap(item => {
    const href = taskHref(item);
    return href ? [{ item, href }] : [];
  })[0];
  const whatsappTest = readiness?.whatsappDeliveryTest;
  const manualSteps = readiness?.onboarding?.steps?.filter(step => step.mode === "manual") || [];

  function taskHref(item: { href: string; id: string }) {
    const href = clientReadinessTaskHref(item.href, tenantId, item.id);
    if (!href) return null;
    const route = getClientRouteAccessRule(href.split(/[?#]/, 1)[0]);
    if (route && !hasCapability(route.capability)) return null;
    if (["ai_enabled", "knowledge_minimum", "usage_cost_limits"].includes(item.id) && !hasModule("ai")) return null;
    return href;
  }

  async function mutate(step?: TenantOnboardingStep) {
    if (!tenantId || !canValidate || requestPending.current || loading || failed ||
      (!step && activation?.gateStatus !== "open")) return;
    requestPending.current = true;
    setOperation(step ? { kind: "step", id: step.id } : { kind: "validation" });
    setFeedback(null);
    try {
      const path = step ? `/api/tenant/${encodeURIComponent(tenantId)}/onboarding` : tenantReadinessUrl(tenantId);
      const { response, payload } = await fetchInboxJson<Partial<TenantReadinessPayload>>(signal =>
        authedFetch(path, {
          method: "POST",
          signal,
          ...(step ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stepId: step.id, done: !step.done }),
          } : {}),
        }), 20_000);

      if (!step && isTenantReadiness(payload, tenantId) && (response.ok || response.status === 409)) {
        receiveSnapshot(payload);
        setFeedback(response.ok && payload.activation.status === "approved"
          ? { text: "A verificação foi registrada." }
          : { error: true, text: "A situação da empresa mudou. Confira as pendências antes de verificar de novo." });
        return;
      }
      if (!step || !response.ok || payload?.ok !== true || payload.tenantId !== tenantId) throw new Error("Unconfirmed update");
      const result = await refresh();
      setFeedback(result?.failed
        ? { error: true, text: "A etapa foi salva. Atualize o status para conferir o resultado." }
        : { text: step.done ? "A etapa foi reaberta." : "A etapa foi concluída." });
    } catch {
      await refresh();
      setFeedback({
        error: true,
        text: step ? "Não foi possível confirmar a atualização da etapa. Confira o estado atual antes de repetir."
          : "Não foi possível confirmar a verificação. Confira o registro atual antes de repetir.",
      });
    } finally {
      requestPending.current = false;
      setOperation(null);
    }
  }

  const status = failed ? { title: "Atualização indisponível", tone: "warning" as const }
    : approved ? { title: "Verificação aprovada", tone: "success" as const }
    : activation?.gateStatus === "open" ? { title: "Pronta para verificar", tone: "neutral" as const }
    : { title: "Pendências de implantação", tone: "warning" as const };

  return (
    <div className="client-daily-page mx-auto max-w-5xl space-y-4">
      <PageHeader title="Implantação" subtitle="Confira se a empresa está pronta para atender com o Assistente Cyprian."
        actions={<>
          {preparationHref && <Link href={preparationHref} className={rowLink}>{preparationLabel} <ArrowUpRight size={15} aria-hidden="true" /></Link>}
          <ClientActionButton disabled={loading || operation !== null} onClick={() => { setFeedback(null); void refresh(); }}>
            <RefreshCw size={15} aria-hidden="true" /> {loading ? "Atualizando…" : "Atualizar status"}
          </ClientActionButton>
        </>} />

      {feedback && <p role={feedback.error ? "alert" : "status"} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 py-3 text-sm text-[var(--cliente-text)]">{feedback.text}</p>}
      {failed && <p role="alert" className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-3 text-sm text-[var(--cliente-text)]">
        Não foi possível conferir a implantação. {checkedAt && `A lista mostra a consulta de ${formatDate.format(checkedAt)}. `}Use Atualizar status para tentar de novo.
      </p>}
      {loading && !readiness && <p role="status" className="flex items-center gap-2 px-1 py-3 text-sm text-[var(--cliente-text-muted)]">
        <Loader2 size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> Conferindo a implantação…
      </p>}

      {readiness && <>
        <PanelCard className="p-4 sm:p-5">
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <StateBadge label={status.title} tone={status.tone} />
              <h2 className="mt-2 text-[17px] font-semibold text-[var(--cliente-text)]">
                {failed ? "Confira o status antes de verificar"
                  : blockers.length ? `${blockers.length} ${blockers.length === 1 ? "item para resolver" : "itens para resolver"}`
                  : approved ? "A implantação está aprovada"
                  : "Os requisitos foram atendidos"}
              </h2>
              <p className="mt-1 text-sm text-[var(--cliente-text-muted)]">
                {validationText(validation)}
                {!failed && blockers.length > 0 && validation?.status === "approved" ? " Novas pendências exigem outra verificação." : ""}
              </p>
            </div>
            {!failed && firstAction && <Link className={primaryLink} href={firstAction.href}>
              {firstAction.item.id === "channel_connected"
                ? readiness.summary.configuredMessagingChannels > 0 ? "Revisar conexão" : "Conectar um canal"
                : criterionText[firstAction.item.id]?.action || "Resolver pendência"}
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>}
            {!failed && activation?.gateStatus === "open" && <ClientActionButton tone="primary" disabled={loading || operation !== null || !canValidate}
              onClick={() => void mutate()}>
              {operation?.kind === "validation" ? "Verificando…" : approved ? "Verificar novamente" : "Registrar verificação"}
            </ClientActionButton>}
          </div>
        </PanelCard>

        {!failed && whatsappTest && canUseInbox && hasModule("whatsapp") && <PanelCard className="p-4 sm:p-5">
          <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold">Teste de mensagens no WhatsApp</h2>
              <p className="mt-1 text-sm text-[var(--cliente-text-muted)]">{whatsappTest.verifiedAt
                ? `Entrada e entrega confirmadas em ${formatDate.format(new Date(whatsappTest.verifiedAt))}.`
                : "O número está configurado. Faça uma troca de mensagens antes do primeiro atendimento."}</p>
            </div>
            {hasCapability("manage_channels") && hasCapability("respond_inbox") &&
              <Link className={rowLink} href={whatsappDeliveryTestHref(tenantId, whatsappTest.channelId)}>
                {whatsappTest.verifiedAt ? "Ver teste do WhatsApp" : "Testar número conectado"}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Link>}
          </div>
        </PanelCard>}

        {!failed && canUseInbox && blockers.length > 0 && firstBlocker?.id !== "channel_connected" && readiness.summary.operationalChannels > 0 &&
          <p className="px-1 text-sm text-[var(--cliente-text-muted)]">
            A configuração dos canais de atendimento está pronta. <Link href={`/cliente/painel/inbox?${new URLSearchParams({ tenantId })}`} className="font-semibold text-[var(--cliente-primary)] underline underline-offset-4">Abrir Conversas</Link>
          </p>}

        <section aria-labelledby="implantacao-requisitos" className="overflow-hidden rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)]">
          <h2 id="implantacao-requisitos" className="border-b border-[var(--cliente-border)] px-4 py-3 text-sm font-semibold sm:px-5">Requisitos da implantação</h2>
          <ul className="divide-y divide-[var(--cliente-border)]">
            {criteria.map(item => <CriterionRow key={item.id} item={item} href={taskHref(item)} selected={itemFromLink === item.id} />)}
          </ul>
        </section>

        {manualSteps.length > 0 && <Disclosure title="Confirmações da equipe" open={manualSteps.some(step => itemFromLink === step.id)}>
          <ul className="divide-y divide-[var(--cliente-border)]">
            {manualSteps.map(step => {
              const href = taskHref(step);
              return <li key={step.id} id={`implantacao-${step.id}`} className="scroll-mt-28 space-y-2 py-3">
                <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold">{step.title}</h3>
                  <StateBadge label={step.done ? "Concluída" : "Pendente"} tone={step.done ? "success" : "neutral"} /></div>
                <p className="text-sm text-[var(--cliente-text-muted)]">{step.description}</p>
                <p className="text-xs leading-relaxed text-[var(--cliente-text-muted)]">{step.evidence}</p>
                {step.doneAt && Number.isFinite(Date.parse(step.doneAt)) && <p className="text-xs text-[var(--cliente-text-muted)]">
                  Registro em {formatDate.format(Date.parse(step.doneAt))}{step.doneByName ? ` por ${step.doneByName}` : ""}.
                </p>}
                <div className="flex flex-wrap items-center gap-2">
                  <ClientActionButton disabled={loading || failed || operation !== null || !canValidate} onClick={() => void mutate(step)}>
                    {operation?.kind === "step" && operation.id === step.id ? "Salvando…" : step.done ? "Reabrir etapa" : "Confirmar etapa"}
                  </ClientActionButton>
                  {href && <Link href={href} className={rowLink}>Abrir configuração <ArrowUpRight size={14} aria-hidden="true" /></Link>}
                </div>
              </li>;
            })}
          </ul>
        </Disclosure>}

        <Disclosure title="Dados da verificação">
          <VerificationDetails readiness={readiness} checkedAt={checkedAt} />
          <p className="mt-3 text-sm text-[var(--cliente-text-muted)]">Depois da configuração, acompanhe os primeiros atendimentos. Revise os prazos, as conversas que precisaram de uma pessoa e o uso da IA na primeira semana.</p>
        </Disclosure>
        {((readiness.modules?.length || 0) > 0 || (readiness.insights?.length || 0) > 0) && <Disclosure title="Módulos e alertas">
          <ul className="divide-y divide-[var(--cliente-border)]">
            {readiness.modules?.map(item => {
              const href = taskHref(item);
              return <li key={item.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold">{item.title}</h3><StateBadge label={item.badge} tone={item.tone} /></div>
                <p className="mt-1 text-sm text-[var(--cliente-text-muted)]">{item.description}</p>
                {href && <Link className={rowLink} href={href}>Abrir módulo <ArrowUpRight size={14} aria-hidden="true" /></Link>}
              </li>;
            })}
            {readiness.insights?.map(item => <li key={item.id} className="py-3"><h3 className="text-sm font-semibold">{item.title}</h3><p className="mt-1 text-sm text-[var(--cliente-text-muted)]">{item.description}</p></li>)}
          </ul>
        </Disclosure>}
      </>}
      {search.get("from") !== "settings" && <Link className={rowLink} href={clientSettingsHref(tenantId, null, "atendimento-integracoes")}>Voltar às configurações</Link>}
    </div>
  );
}

function CriterionRow({ item, href, selected }: { item: TenantGoLiveCriterion; href: string | null; selected: boolean }) {
  const title = criterionText[item.id];
  const blocking = item.critical && item.blocking;
  const label = blocking ? "Precisa de ação" : item.status === "ready" ? "Conferido" : "Melhoria sugerida";
  return <li id={`implantacao-${item.id}`} className="scroll-mt-28 px-4 sm:px-5">
    <details open={selected || undefined} className="group min-w-0 py-3">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 basis-40 text-sm font-semibold text-[var(--cliente-text)]">{title?.title || item.title}</span>
        <StateBadge label={label} tone={blocking ? "warning" : item.status === "ready" ? "success" : "neutral"} />
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-[var(--cliente-text-muted)] group-open:rotate-180" />
      </summary>
      <div className="space-y-2 pb-1 pt-2 text-sm text-[var(--cliente-text-muted)]">
        <p>{title?.instruction || item.description}</p>
        <p className="text-xs leading-relaxed">{item.evidence}</p>
        <p className="text-xs leading-relaxed">{item.target}</p>
        {href ? <Link href={href} className={rowLink}>{title?.action || "Abrir configuração"} <ArrowUpRight size={14} aria-hidden="true" /></Link>
          : <p className="text-xs">Para ajustar este item, fale com quem administra o recurso na sua empresa.</p>}
      </div>
    </details>
  </li>;
}

function Disclosure({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return <details open={open || undefined} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 sm:px-5">
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">{title}</summary>
    <div className="border-t border-[var(--cliente-border)] py-3">{children}</div>
  </details>;
}

function VerificationDetails({ readiness, checkedAt }: { readiness: TenantReadinessPayload; checkedAt: number | null }) {
  const { summary, settings, onboarding } = readiness;
  const pairs = [
    ["Consulta mais recente", checkedAt ? formatDate.format(checkedAt) : "—"],
    ["Índice de prontidão", summary.readinessScore === undefined ? "—" : `${summary.readinessScore}%`],
    ["Canais prontos", summary.operationalChannels],
    ["Pessoas ativas", summary.activeUsers],
    ["Documentos para a IA", `${summary.knowledgeDocs || 0} de ${summary.knowledgeDocsMinimum || 0}`],
    ["Atendimentos com IA no mês", summary.aiMonthlyRuns],
    ["Custo estimado da IA no mês", usd.format(summary.aiMonthlyCostUsd || 0)],
    ["Orçamento mensal da IA", usd.format(summary.aiMonthlyBudgetUsd || 0)],
    ["Limite mensal de atendimentos com IA", summary.aiMonthlyUsageCap || "Pendente"],
    ["Contato para repasse", settings?.ai?.responsiblePhone || "Pendente"],
    ["Responsável pela operação", settings?.responsibleName || "Pendente"],
    ["Prazo para primeira resposta", settings?.inboxRules?.defaultResponseSlaMinutes ? `${settings.inboxRules.defaultResponseSlaMinutes} min` : "Pendente"],
    ["Etapas confirmadas", onboarding ? `${onboarding.completed} de ${onboarding.total}` : "—"],
  ];
  return <dl className="divide-y divide-[var(--cliente-border)]">
    {pairs.map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
      <dt className="text-[var(--cliente-text-muted)]">{label}</dt><dd className="break-all font-medium tabular-nums">{value ?? "—"}</dd>
    </div>)}
  </dl>;
}
