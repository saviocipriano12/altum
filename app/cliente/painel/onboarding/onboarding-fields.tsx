"use client";

import { useId, useState, type ReactNode } from "react";
import { ArrowRight, Instagram, MessageCircle, Store } from "lucide-react";
import { BUSINESS_PROFILES, type BusinessProfileId } from "@/lib/business-profiles";
import type { SalesMotion } from "@/lib/sales-journey";
import type { ProductOnboardingState } from "@/lib/server/product-onboarding";
import type { TenantModuleId } from "@/lib/tenant-entitlements";
import styles from "./onboarding.module.css";

type Props = {
  state: ProductOnboardingState;
  update: (change: (previous: ProductOnboardingState) => ProductOnboardingState) => void;
  interpret: () => void;
  interpreting: boolean;
};

export function Field({ label, value, change, rows, hint, limit, type = "text" }: {
  label: string; value: string; change: (value: string) => void; rows?: number; hint?: string; limit?: number; type?: "text" | "url";
}) {
  const id = useId();
  const description = hint ? `${id}-hint` : undefined;
  return <div className={styles.field}>
    <label htmlFor={id}>{label}</label>
    {hint && <small id={description}>{hint}</small>}
    {rows ? <textarea id={id} aria-describedby={description} value={value} rows={rows} maxLength={limit} onChange={event => change(event.target.value)} />
      : <input id={id} aria-describedby={description} value={value} type={type} maxLength={limit} onChange={event => change(event.target.value)} />}
  </div>;
}

function Optional({ title, children }: { title: string; children: ReactNode }) {
  return <details className={styles.optional}><summary>{title}</summary><div className={styles.optionalFields}>{children}</div></details>;
}

export function CompanyFields({ state, update, interpret, interpreting }: Props) {
  const company = state.company;
  const patch = (value: Partial<typeof company>) => update(previous => ({ ...previous, company: { ...previous.company, ...value } }));
  return <div className={styles.stack}>
    <Field label="Nome da empresa" value={company.name} change={name => patch({ name })} limit={180} />
    <Field label="Segmento" value={company.segment} change={segment => patch({ segment })} hint="Por exemplo, serviços de beleza ou comércio de roupas." limit={120} />
    <Optional title="Adicionar detalhes da empresa">
      <Field label="Descrição da empresa" value={company.description} change={description => patch({ description })} rows={3} limit={1200} />
      <label className={styles.field}><span>Modelo de negócio</span>
        <select value={company.businessProfileId} onChange={event => patch({ businessProfileId: event.target.value as BusinessProfileId })}>
          {Object.values(BUSINESS_PROFILES).map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
        </select>
      </label>
      <div className={styles.fieldsPair}>
        <Field label="Região atendida" value={company.location} change={location => patch({ location })} limit={240} />
        <Field label="Público principal" value={company.audience} change={audience => patch({ audience })} limit={500} />
        <Field label="Site" value={company.website} type="url" change={website => patch({ website })} limit={300} />
        <Field label="Instagram" value={company.instagram} change={instagram => patch({ instagram })} limit={120} />
        <Field label="Horário de atendimento" value={company.businessHours} change={businessHours => patch({ businessHours })} limit={300} />
        <Field label="Tom de voz" value={company.toneOfVoice} change={toneOfVoice => patch({ toneOfVoice })} limit={180} />
      </div>
    </Optional>
    <Optional title="Preencher com ajuda da IA">
      <Field label="Conte como sua empresa vende" value={state.sales.operationNarrative} change={operationNarrative =>
        update(previous => ({ ...previous, sales: { ...previous.sales, operationNarrative } }))}
        hint="Explique o que vende, como chegam os clientes e como a venda é concluída. Você poderá revisar as sugestões." rows={4} limit={2400} />
      <button type="button" className={styles.secondary} onClick={interpret} disabled={interpreting || state.sales.operationNarrative.trim().length < 30}>
        {interpreting ? "Analisando…" : "Sugerir respostas"}
      </button>
    </Optional>
  </div>;
}

const offers = [["products", "Produtos"], ["services", "Serviços"], ["both", "Produtos e serviços"]] as const;
export function OfferFields({ state, update }: Pick<Props, "state" | "update">) {
  const offer = state.offer;
  const patch = (value: Partial<typeof offer>) => update(previous => ({ ...previous, offer: { ...previous.offer, ...value } }));
  return <div className={styles.stack}>
    <fieldset className={styles.choices}>
      <legend>O que sua empresa vende?</legend>
      {offers.map(([id, label]) => <label key={id}><input type="radio" name="offering-type" checked={offer.offeringType === id} onChange={() => patch({ offeringType: id })} />{label}</label>)}
    </fieldset>
    <Field label="Principais ofertas" value={offer.summary} change={summary => patch({ summary })} rows={3} limit={1000}
      hint="Resuma os produtos ou serviços que sua equipe oferece com mais frequência." />
    <Optional title="Adicionar condições comerciais">
      <Field label="Formas de pagamento" value={offer.paymentMethods} change={paymentMethods => patch({ paymentMethods })} limit={500} />
      <Field label="Entrega ou prazo de execução" value={offer.deliveryPolicy} change={deliveryPolicy => patch({ deliveryPolicy })} limit={700} />
      <Field label="Trocas e cancelamentos" value={offer.exchangePolicy} change={exchangePolicy => patch({ exchangePolicy })} limit={700} />
      <Field label="Garantias" value={offer.warrantyPolicy} change={warrantyPolicy => patch({ warrantyPolicy })} limit={700} />
    </Optional>
  </div>;
}

export const salesMotions = {
  assisted_purchase: "Compra depois de conversar com a equipe",
  direct_checkout: "Recebe um link ou instruções e paga",
  appointment: "Escolhe um horário e agenda",
  store_visit: "Marca uma visita presencial",
  consultative: "Recebe uma proposta ou orientação comercial",
  digital_delivery: "Paga e recebe acesso ao produto digital",
} satisfies Record<SalesMotion, string>;

function LinesField({ label, value, change }: { label: string; value: string[]; change: (items: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  return <Field label={label} rows={3} value={text} change={next => {
    setText(next);
    change(next.split(/[\n;]/).map(item => item.trim()).filter(Boolean));
  }} />;
}

export function SalesFields({ state, update }: Pick<Props, "state" | "update">) {
  const sales = state.sales;
  const patch = (value: Partial<typeof sales>) => update(previous => ({ ...previous, sales: { ...previous.sales, ...value } }));
  return <div className={styles.stack}>
    <label className={styles.field}><span>Como o cliente conclui a compra?</span>
      <select value={sales.salesMotion} onChange={event => patch({ salesMotion: event.target.value as SalesMotion })}>
        {Object.entries(salesMotions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <Optional title="Adicionar detalhes de venda e atendimento">
      <label className={styles.field}><span>Papel da IA no atendimento</span>
        <select value={sales.serviceStyle} onChange={event => patch({ serviceStyle: event.target.value as typeof sales.serviceStyle })}>
          <option value="human">A equipe responde e a IA apoia</option>
          <option value="ai_assisted">A IA responde e pede ajuda à equipe</option>
          <option value="ai_first">A IA conduz a maior parte do atendimento</option>
        </select>
      </label>
      <div className={styles.fieldsPair}>
        <Field label="Ciclo de venda" value={sales.salesCycle} change={salesCycle => patch({ salesCycle })} limit={80} />
        <Field label="Ticket médio" value={sales.averageTicket} change={averageTicket => patch({ averageTicket })} limit={80} />
        <LinesField label="Onde chegam os contatos" value={sales.leadSources} change={leadSources => patch({ leadSources })} />
        <LinesField label="Objetivos comerciais" value={sales.goals} change={goals => patch({ goals })} />
      </div>
      <Field label="Como a venda funciona" value={sales.operationNarrative} change={operationNarrative => patch({ operationNarrative })} rows={4} limit={2400} />
      <LinesField label="Perguntas frequentes" value={sales.commonQuestions} change={commonQuestions => patch({ commonQuestions })} />
      <LinesField label="Regras especiais" value={sales.specialRules} change={specialRules => patch({ specialRules })} />
    </Optional>
  </div>;
}

export type SetupMessagingChannel = { id: string; type: string; readyForMessaging: boolean };

export type SetupConnections = {
  channels: SetupMessagingChannel[];
  commerceConnections: Array<{ status: string; connectionStatus: string }>;
  modules: Record<TenantModuleId, boolean>;
  imports: { catalogItems: number; knowledgeDocs: number };
};

function commerceConnectionReady(item: { status: string; connectionStatus: string }) {
  return !["inactive", "disabled", "paused", "error", "failed", "disconnected", "blocked"].includes(item.status) &&
    ["ready", "connected"].includes(item.connectionStatus);
}

const SETUP_CHANNELS_PATH = "/cliente/painel/configuracoes/canais";
const messagingProviders = [
  { type: "whatsapp", name: "WhatsApp", module: "whatsapp", icon: MessageCircle },
  { type: "instagram", name: "Instagram", module: "instagram", icon: Instagram },
  { type: "messenger", name: "Messenger", module: "inbox", icon: MessageCircle },
] as const;

type ChannelTask = {
  name: string;
  icon: typeof MessageCircle;
  ready: boolean;
  href: string;
  status: string;
  action: string;
};

export function availableSetupChannels(snapshot: SetupConnections) {
  return snapshot.channels.filter(channel =>
    messagingProviders.some(provider => provider.type === channel.type && snapshot.modules[provider.module]));
}

export function setupChannelUrl(channels: SetupMessagingChannel[], provider?: string) {
  if (channels.length === 1) return SETUP_CHANNELS_PATH + "?" + new URLSearchParams({ channelId: channels[0].id });
  if (channels.length === 0 && provider) return SETUP_CHANNELS_PATH + "?" + new URLSearchParams({ connect: provider });
  return SETUP_CHANNELS_PATH;
}

export function ChannelTasks({ snapshot, canConnect, visit }: { snapshot: SetupConnections; canConnect: boolean; visit: (href: string) => void }) {
  if (!canConnect) return <p className={styles.muted}>Quem gerencia os canais da empresa pode fazer a conexão em Configurações.</p>;
  const providers = messagingProviders.filter(provider => snapshot.modules[provider.module]);
  const options = providers.map<ChannelTask>(({ type, name, icon }) => {
    const channels = snapshot.channels.filter(channel => channel.type === type);
    const ready = channels.some(channel => channel.readyForMessaging);
    return {
      name, icon, ready, href: setupChannelUrl(channels, type),
      status: ready ? "Pronto para atender" : channels.length ? "Conexão precisa de revisão" : "Aguardando conexão",
      action: ready ? "Gerenciar" : channels.length ? "Revisar" : "Conectar",
    };
  });
  if (snapshot.modules.commerce) {
    const ready = snapshot.commerceConnections.some(connection =>
      commerceConnectionReady(connection) || (connection.status === "active" && !connection.connectionStatus));
    options.push({ name: "Loja virtual", icon: Store, ready, href: "/cliente/painel/configuracoes/integracoes",
      status: ready ? "Conectada" : "Aguardando conexão", action: ready ? "Gerenciar" : "Conectar" });
  }
  return options.length ? <ul className={styles.tasks}>{options.map(({ name, ready, status, action, href, icon: Icon }) => <li key={name}>
    <Icon size={19} aria-hidden="true" />
    <div><strong>{name}</strong><p data-ready={ready || undefined}>{status}</p></div>
    <button type="button" className={styles.textAction} aria-label={`${action} ${name}`} onClick={() => visit(href)}>
      {action} <ArrowRight size={15} aria-hidden="true" />
    </button>
  </li>)}</ul> : <p className={styles.muted}>Sua empresa pode continuar a preparação. Os canais disponíveis ficam em Configurações.</p>;
}

export function ImportTasks({ snapshot, canConnect, canImportContacts, canManageKnowledge, visit }: {
  snapshot: SetupConnections; canConnect: boolean; canImportContacts: boolean; canManageKnowledge: boolean; visit: (href: string) => void;
}) {
  const options = [
    { name: "Contatos", detail: "Traga a carteira atual por planilha.", href: "/cliente/painel/crm?view=list&acao=importar#crm-importar", action: "Abrir importação", enabled: snapshot.modules.crm && canImportContacts },
    { name: "Catálogo", detail: snapshot.imports.catalogItems ? `${snapshot.imports.catalogItems} no catálogo` : "Cadastre produtos e serviços em lote.", href: "/cliente/painel/produtos-servicos/importar", action: "Importar catálogo", enabled: snapshot.modules.commerce && canManageKnowledge },
    { name: "Base de conhecimento", detail: snapshot.imports.knowledgeDocs ? `${snapshot.imports.knowledgeDocs} documentos na base` : "Adicione conteúdo de atendimento.", href: "/cliente/painel/conhecimento", action: "Abrir base", enabled: snapshot.modules.ai && canManageKnowledge },
    { name: "Loja virtual", detail: "Integre produtos e pedidos da sua loja.", href: "/cliente/painel/configuracoes/integracoes", action: "Ver integrações", enabled: snapshot.modules.commerce && canConnect },
  ].filter(option => option.enabled);
  return options.length ? <ul className={styles.tasks}>{options.map(({ name, detail, href, action }) => <li key={name}>
    <div><strong>{name}</strong><p>{detail}</p></div>
    <button type="button" className={styles.textAction} onClick={() => visit(href)}>{action} <ArrowRight size={15} aria-hidden="true" /></button>
  </li>)}</ul> : <p className={styles.muted}>As opções de importação aparecem conforme os recursos disponíveis na sua empresa.</p>;
}
