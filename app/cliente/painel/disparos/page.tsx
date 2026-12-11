"use client";

import { campaignImportBatchTag, type CampaignImportedAudience } from "@/lib/campaign-imported-audience";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileText,
  Filter,
  Image as ImageIcon,
  Loader2,
  GitBranch,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
  Video,
  Wand2,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { getCampaignDispatchAttempt, acknowledgeCampaignDispatch } from "@/lib/campaign-dispatch-attempt";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  EmptyState,
  PanelCard,
  SectionHeader,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import { CampaignRunResultsDrawer } from "./campaign-run-results-drawer";
import { campaignAudienceExclusionRows, campaignRunFromQuery, campaignRunHref, scheduledCampaignsHref, type CampaignAudienceExclusions, type CampaignRecoverySource } from "@/lib/campaign-run-results";

type CampaignStatus = "draft" | "active" | "paused";
type DeliveryMode = "text" | "template";
type Step = "remetente" | "publico" | "conteudo" | "revisao";
type BuilderMode = "simple" | "flow";
type Workspace = "overview" | "builder";
type AudienceBehavior = "all" | "no_response" | "inactive" | "proposal_stalled" | "new_inbound";

type AutomationFlowNodeType = "send" | "condition" | "ai" | "media" | "meeting" | "human" | "end";

type AutomationFlowNode = {
  id: string;
  type: AutomationFlowNodeType;
  label: string;
  description: string;
  x: number;
  y: number;
  message?: string;
  condition?: string;
  nextAction?: string;
};

type AutomationFlowEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
};

type AutomationFlow = {
  enabled: boolean;
  objective: string;
  nodes: AutomationFlowNode[];
  edges: AutomationFlowEdge[];
};

type UploadedCampaignMedia = {
  type: "image" | "video" | "document";
  link?: string;
  filename?: string;
  contentType?: string;
  size?: number;
  storagePath?: string;
};

type Channel = {
  id: string;
  type: string;
  provider?: string;
  source?: string;
  displayName?: string;
  phoneNumber?: string;
  phoneNumberId?: string;
  status?: string;
  connectionStatus?: string;
  outboundReady?: boolean;
  metadata?: Record<string, string>;
  wabaId?: string;
};

type ChannelCapability = {
  kind: "meta_template" | "freeform" | "unavailable";
  title: string;
  description: string;
};

type Campaign = {
  id: string;
  name: string;
  status: CampaignStatus;
  channelId: string;
  deliveryMode: DeliveryMode;
  messageTemplate: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  headerMedia: null | {
    type: "image" | "video" | "document";
    link?: string;
    id?: string;
    filename?: string;
    contentType?: string;
    size?: number;
    storagePath?: string;
  };
  aiFollowup: {
    offerName: string;
    offerSummary: string;
    exampleUrl: string;
    exampleLabel: string;
    responseTriggers: string[];
    nextStep: string;
    handoffRule: string;
    notes: string;
  };
  automationFlow: AutomationFlow;
  maxRecipients: number;
  scheduledAt: string | null;
  sendRatePerMinute: number;
  executionStatus: "idle" | "scheduled" | "queued" | "running" | "paused" | "completed" | "failed";
  recovery?: CampaignRecoverySource;
  deliveryMetrics?: {
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    responded: number;
    converted: number;
  };
  filters: {
    importedAudience?: CampaignImportedAudience | null;
    stageIds: string[];
    ownerIds: string[];
    sources: string[];
    tags: string[];
    heat: string[];
    behavior: AudienceBehavior;
    behaviorWindowDays: number;
  };
  lastRunAt?: string | null;
  lastRunSummary?: {
    sent: number;
    skipped: number;
    failed: number;
    totalMatched: number;
  } | null;
};

type Preview = {
  reviewToken: string;
  summary: CampaignAudienceExclusions & {
    totalLeads: number;
    matchedFilters: number;
    selectedByLimit: number;
    maxRecipients: number;
    estimatedSend: number;
    truncatedByLimit: boolean;
  };
  sample: Array<{ leadId: string; nome: string; telefone: string; stage: string; origem: string; blockedByConsent?: boolean; missingConsent?: boolean; blockedByFrequency?: boolean; duplicatePhone?: boolean }>;
};

type ReviewedDispatch = {
  campaignId: string;
  draft: string;
  saved: string;
};

type Run = {
  id: string;
  campaignId: string;
  campaignName: string;
  createdAt?: string | null;
  status?: string;
  scheduledAt?: string | null;
  summary: { sent: number; skipped: number; failed: number; pending?: number; totalMatched: number };
};

type WhatsAppTemplate = {
  id?: string | null;
  name: string;
  language: string;
  status: string;
  category: string;
  components: Array<Record<string, unknown>>;
};

type TemplateMeta = {
  channel?: {
    id: string;
    source?: string;
    provider?: string;
    displayName?: string;
    phoneNumber?: string;
    phoneNumberId?: string;
  };
  summary?: {
    total: number;
    approved: number;
    pending: number;
    rejected: number;
  };
  wabaId?: string;
};

type AudienceImportSummary = {
  whatsAppOptOutsRecorded?: number;
  totalRows: number;
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  importBatchTag: string;
  sourceLabel: string;
};

function createDefaultAutomationFlow(): AutomationFlow {
  return {
    enabled: false,
    objective: "Converter interessados em reuniao qualificada ou venda assistida pela IA.",
    nodes: [
      {
        id: "send_intro",
        type: "send",
        label: "Disparo inicial",
        description: "Mensagem/template enviado para a base escolhida.",
        x: 24,
        y: 42,
        message: "Enviar a mensagem principal e aguardar resposta.",
      },
      {
        id: "reply_interest",
        type: "condition",
        label: "Se responder interesse",
        description: "Ex.: quero ver, manda exemplo, tenho interesse.",
        x: 310,
        y: 42,
        condition: "Lead pediu para ver, entender preco, exemplo ou proximo passo.",
      },
      {
        id: "ai_qualifies",
        type: "ai",
        label: "IA qualifica",
        description: "A IA entende necessidade, envia exemplo e conduz sem repetir perguntas.",
        x: 596,
        y: 42,
        nextAction: "Enviar exemplo, confirmar contexto e oferecer diagnostico ou reuniao.",
      },
      {
        id: "book_meeting",
        type: "meeting",
        label: "Agenda ou proposta",
        description: "Quando estiver pronto, marcar reuniao ou gerar oportunidade.",
        x: 882,
        y: 42,
        nextAction: "Criar reuniao qualificada, brief comercial e aviso para o vendedor.",
      },
      {
        id: "handoff_human",
        type: "human",
        label: "Humano assume",
        description: "Se pedir humano, contrato, objecao forte ou preco fechado.",
        x: 596,
        y: 230,
        condition: "Pedir atendimento humano, contrato, negociacao ou proposta formal.",
      },
    ],
    edges: [
      { id: "edge_intro_interest", from: "send_intro", to: "reply_interest", label: "respondeu" },
      { id: "edge_interest_ai", from: "reply_interest", to: "ai_qualifies", label: "interesse" },
      { id: "edge_ai_meeting", from: "ai_qualifies", to: "book_meeting", label: "qualificado" },
      { id: "edge_ai_human", from: "ai_qualifies", to: "handoff_human", label: "precisa humano" },
    ],
  };
}

function createDiagnosticAutomationFlow(): AutomationFlow {
  return {
    enabled: true,
    objective: "Transformar uma resposta fria em diagnostico rapido e reuniao qualificada.",
    nodes: [
      {
        id: "initial_reply",
        type: "send",
        label: "Lead respondeu",
        description: "Entrada depois do disparo inicial.",
        x: 24,
        y: 70,
        message: "Reconhecer a resposta e conectar com a oferta em uma frase.",
      },
      {
        id: "diagnose",
        type: "ai",
        label: "Diagnostico curto",
        description: "A IA faz no maximo duas perguntas novas e evita repetir o que ja sabe.",
        x: 300,
        y: 70,
        nextAction: "Entender objetivo, urgencia e canal de captacao antes de sugerir caminho.",
      },
      {
        id: "send_example",
        type: "media",
        label: "Enviar exemplo",
        description: "Quando o lead pedir para ver, a IA envia o material configurado na campanha.",
        x: 576,
        y: 70,
        message: "Enviar link/exemplo e explicar por que aquilo resolve o problema do lead.",
      },
      {
        id: "book_or_handoff",
        type: "meeting",
        label: "Agendar ou proposta",
        description: "Se houver fit, converter para reuniao, proposta ou venda assistida.",
        x: 852,
        y: 70,
        nextAction: "Oferecer dois horarios ou solicitar confirmacao para proposta.",
      },
      {
        id: "human_needed",
        type: "human",
        label: "Humano assume",
        description: "Se pedir preco fechado, contrato, desconto ou falar com pessoa.",
        x: 576,
        y: 260,
        condition: "Pedir humano, preco especifico, contrato, objecao forte ou negociacao.",
      },
    ],
    edges: [
      { id: "edge_initial_diagnose", from: "initial_reply", to: "diagnose", label: "resposta" },
      { id: "edge_diagnose_example", from: "diagnose", to: "send_example", label: "quer ver" },
      { id: "edge_example_book", from: "send_example", to: "book_or_handoff", label: "fit" },
      { id: "edge_diagnose_human", from: "diagnose", to: "human_needed", label: "humano" },
    ],
  };
}

function createDirectSalesAutomationFlow(): AutomationFlow {
  return {
    enabled: true,
    objective: "Levar o lead que respondeu com interesse direto ate fechamento, pagamento ou handoff comercial.",
    nodes: [
      {
        id: "interest",
        type: "condition",
        label: "Interesse claro",
        description: "O lead pediu preco, exemplo, proposta ou quer entender como contratar.",
        x: 24,
        y: 80,
        condition: "Quero, preco, proposta, contratar, como funciona, me chama.",
      },
      {
        id: "recommend",
        type: "ai",
        label: "Recomendacao",
        description: "A IA recomenda um caminho simples e nao abre muitas alternativas.",
        x: 300,
        y: 80,
        nextAction: "Explicar pacote ideal, beneficio direto e pedir confirmacao do proximo passo.",
      },
      {
        id: "close",
        type: "meeting",
        label: "Fechar passo",
        description: "Converter para venda, proposta, checkout ou reuniao de fechamento.",
        x: 576,
        y: 80,
        nextAction: "Enviar link de pagamento/proposta ou marcar reuniao qualificada.",
      },
      {
        id: "objection",
        type: "human",
        label: "Objecao forte",
        description: "Quando houver negociacao sensivel, humano entra com contexto completo.",
        x: 300,
        y: 260,
        condition: "Desconto, inseguranca, prazo apertado, comparacao com concorrente ou contrato.",
      },
      {
        id: "done",
        type: "end",
        label: "Objetivo registrado",
        description: "CRM, historico e proximo passo ficam atualizados.",
        x: 852,
        y: 80,
        nextAction: "Registrar conversao, reuniao ou tarefa no CRM.",
      },
    ],
    edges: [
      { id: "edge_interest_recommend", from: "interest", to: "recommend", label: "interesse" },
      { id: "edge_recommend_close", from: "recommend", to: "close", label: "aceitou" },
      { id: "edge_recommend_objection", from: "recommend", to: "objection", label: "objecao" },
      { id: "edge_close_done", from: "close", to: "done", label: "registrar" },
    ],
  };
}

const STEPS: Array<{ id: Step; label: string; icon: typeof Smartphone }> = [
  { id: "remetente", label: "Número", icon: Smartphone },
  { id: "publico", label: "Público", icon: Users },
  { id: "conteudo", label: "Mensagem", icon: MessageCircle },
  { id: "revisao", label: "Revisar", icon: ShieldCheck },
];

type CampaignStarter = {
  id: "reactivate" | "offer" | "proposal";
  title: string;
  name: string;
  behavior: AudienceBehavior;
  behaviorWindowDays: number;
  summary: string;
};

const CAMPAIGN_STARTERS: CampaignStarter[] = [
  {
    id: "reactivate",
    title: "Reativar contatos",
    name: "Reativação de contatos sem resposta",
    behavior: "no_response",
    behaviorWindowDays: 7,
    summary: "Falar novamente com quem não respondeu nos últimos 7 dias.",
  },
  {
    id: "offer",
    title: "Apresentar uma oferta",
    name: "Apresentação de oferta",
    behavior: "all",
    behaviorWindowDays: 3,
    summary: "Escolher o público ideal e apresentar uma oferta com modelo aprovado.",
  },
  {
    id: "proposal",
    title: "Destravar propostas",
    name: "Follow-up de propostas paradas",
    behavior: "proposal_stalled",
    behaviorWindowDays: 7,
    summary: "Retomar oportunidades com proposta parada há mais de 7 dias.",
  },
];

function emptyCampaign(): Campaign {
  return {
    id: "",
    name: "Novo disparo",
    status: "draft",
    channelId: "",
    deliveryMode: "text",
    messageTemplate: "Ola, {nome}! Tudo bem? Temos uma novidade que pode fazer sentido para voce.",
    templateName: "",
    languageCode: "pt_BR",
    bodyParams: ["{nome}"],
    headerMedia: null,
    aiFollowup: {
      offerName: "Landing page comercial",
      offerSummary: "Estrutura para captar pelo Google ou Meta e levar o lead para uma conversa qualificada no WhatsApp.",
      exampleUrl: "",
      exampleLabel: "Exemplo de landing page",
      responseTriggers: ["quero ver", "manda exemplo", "como fica", "tenho interesse", "pode mostrar"],
      nextStep: "Enviar o exemplo, explicar o valor em uma frase e oferecer diagnostico ou reuniao qualificada.",
      handoffRule: "Chamar humano quando o lead pedir proposta, preco fechado, contrato ou quiser falar com uma pessoa.",
      notes: "",
    },
    automationFlow: createDefaultAutomationFlow(),
    maxRecipients: 50,
    scheduledAt: null,
    sendRatePerMinute: 20,
    executionStatus: "idle",
    filters: { importedAudience: null, stageIds: [], ownerIds: [], sources: [], tags: [], heat: [], behavior: "all", behaviorWindowDays: 3 },
  };
}

function hydrateCampaign(source: Partial<Campaign>): Campaign {
  const fallback = emptyCampaign();
  return {
    ...fallback,
    ...source,
    name: typeof source.name === "string" ? source.name : fallback.name,
    channelId: typeof source.channelId === "string" ? source.channelId : fallback.channelId,
    deliveryMode: source.deliveryMode === "template" ? "template" : source.deliveryMode === "text" ? "text" : fallback.deliveryMode,
    messageTemplate: typeof source.messageTemplate === "string" ? source.messageTemplate : fallback.messageTemplate,
    templateName: typeof source.templateName === "string" ? source.templateName : fallback.templateName,
    languageCode: typeof source.languageCode === "string" ? source.languageCode : fallback.languageCode,
    bodyParams: Array.isArray(source.bodyParams) ? source.bodyParams.filter((item): item is string => typeof item === "string") : fallback.bodyParams,
    aiFollowup: { ...fallback.aiFollowup, ...(source.aiFollowup || {}) },
    automationFlow: source.automationFlow && typeof source.automationFlow === "object" ? source.automationFlow : fallback.automationFlow,
    filters: { ...fallback.filters, ...(source.filters || {}) },
  };
}

function campaignDraft(campaign: Campaign) {
  const {
    name, status, channelId, deliveryMode, messageTemplate, templateName, languageCode,
    bodyParams, headerMedia, aiFollowup, automationFlow, maxRecipients, scheduledAt,
    sendRatePerMinute, filters,
  } = campaign;
  return {
    name, status, channelId, deliveryMode, messageTemplate, templateName, languageCode,
    bodyParams, headerMedia, aiFollowup, automationFlow, maxRecipients, scheduledAt,
    sendRatePerMinute, filters,
  };
}

function draftSignature(campaign: Campaign) {
  return JSON.stringify(campaignDraft(campaign), (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
  });
}

function isOfficialChannel(channel?: Channel | null) {
  if (!channel) return false;
  // Keep this in sync with isOfficialWhatsAppProvider on the server. A visual
  // "official" badge must never promise a Meta template catalogue that the API
  // will reject for this provider.
  return ["meta_whatsapp", "whatsapp_cloud_api", "whatsapp_business_cloud_api"].includes(
    String(channel.provider || "").trim().toLowerCase()
  );
}

function canSendFromChannel(channel?: Channel | null) {
  return channel?.outboundReady ?? channel?.status === "active";
}

function getChannelCapability(channel?: Channel | null): ChannelCapability {
  if (!canSendFromChannel(channel)) {
    return {
      kind: "unavailable",
      title: "Precisa de atenção",
      description: "Finalize a conexão antes de usar este número em uma campanha.",
    };
  }
  if (isOfficialChannel(channel)) {
    return {
      kind: "meta_template",
      title: "Modelos aprovados pela Meta",
      description: "Para iniciar conversas, escolha um modelo já aprovado para este número.",
    };
  }
  return {
    kind: "freeform",
    title: "Mensagem livre",
    description: "Escreva uma mensagem personalizada e adicione mídia quando fizer sentido.",
  };
}

function formatDate(value?: string | null) {
  if (!value) return "Ainda nao enviado";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Ainda nao enviado";
  return date.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatDateTimeLocal(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function splitList(value: string) {
  return Array.from(new Set(value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean))).slice(0, 20);
}

function audienceBehaviorLabel(filters: Campaign["filters"]) {
  if (filters.behavior === "no_response") return `Sem resposta ha ${filters.behaviorWindowDays} dias`;
  if (filters.behavior === "proposal_stalled") return `Propostas paradas ha ${filters.behaviorWindowDays} dias`;
  if (filters.behavior === "inactive") return `Base inativa ha ${filters.behaviorWindowDays} dias`;
  if (filters.behavior === "new_inbound") return `Entradas dos ultimos ${filters.behaviorWindowDays} dias`;
  return "Base filtrada";
}

function inferUploadType(file: File): "image" | "video" | "document" | null {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf" || mime.startsWith("text/") || mime.includes("document")) return "document";
  return null;
}

function uploadLimitFor(type: "image" | "video" | "document") {
  if (type === "image") return 12 * 1024 * 1024;
  if (type === "video") return 64 * 1024 * 1024;
  return 24 * 1024 * 1024;
}

function safeUploadName(value: string) {
  return value.trim().replace(/[^\w.\- ]+/g, "_").slice(0, 180) || `arquivo-${Date.now()}`;
}

function csvEscape(value: string) {
  const text = String(value || "").trim();
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

function hasAudienceHeader(line: string) {
  const normalized = line
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_");
  return ["telefone", "phone", "whatsapp", "celular", "numero", "nome", "name", "email", "empresa"].some((token) =>
    normalized.includes(token)
  );
}

function normalizeAudienceFileContent(content: string) {
  const trimmed = content.trim();
  if (!trimmed) throw new Error("Arquivo vazio.");

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const firstLine = lines[0] || "";
  if (hasAudienceHeader(firstLine)) return trimmed;

  const rows = lines.map((line) => {
    const phoneMatch = line.match(/\+?\d[\d\s().-]{7,}\d/);
    const phone = phoneMatch?.[0] || line;
    const name = phoneMatch ? line.replace(phoneMatch[0], "").replace(/[;,|-]+/g, " ").trim() : "";
    return `${csvEscape(phone)},${csvEscape(name)}`;
  });

  return ["telefone,nome", ...rows].join("\n");
}

async function readAudienceFileContent(file: File) {
  const extension = file.name.split(".").pop()?.toLowerCase() || "";

  if (extension === "xlsx" || extension === "xls") {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });
    const sheetName = workbook.SheetNames.find((name) => {
      const sheet = workbook.Sheets[name];
      return sheet && XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false }).length > 0;
    });
    if (!sheetName) throw new Error("A planilha não possui uma aba com contatos.");

    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName], {
      FS: ",",
      RS: "\n",
      blankrows: false,
    });
    return normalizeAudienceFileContent(csv);
  }

  return normalizeAudienceFileContent(await file.text());
}

function getTemplateBody(template: WhatsAppTemplate | undefined) {
  const body = template?.components.find((component) => String(component.type || "").toUpperCase() === "BODY");
  return String(body?.text || "").trim();
}

function getTemplateVariableCount(template: WhatsAppTemplate | undefined) {
  const body = getTemplateBody(template);
  let highest = 0;
  for (const match of body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
    highest = Math.max(highest, Number(match[1] || 0));
  }
  return highest;
}

function getTemplateVariableIndexes(template: WhatsAppTemplate | undefined) {
  const body = getTemplateBody(template);
  return Array.from(new Set(Array.from(body.matchAll(/\{\{\s*(\d+)\s*\}\}/g), (match) => Number(match[1]))))
    .filter((index) => index > 0)
    .sort((a, b) => a - b);
}

function getTemplateHeaderMediaType(template: WhatsAppTemplate | undefined): "image" | "video" | "document" | null {
  const header = template?.components.find((component) => String(component.type || "").toUpperCase() === "HEADER");
  const format = String(header?.format || "").toUpperCase();
  if (format === "IMAGE") return "image";
  if (format === "VIDEO") return "video";
  if (format === "DOCUMENT") return "document";
  return null;
}

function buildDefaultBodyParams(count: number, current: string[]) {
  if (count <= 0) return [];
  const defaults = ["{nome}", "{empresa}", "{origem}", "{telefone}", "{stage}"];
  return Array.from({ length: count }, (_, index) => current[index] || defaults[index] || "");
}

function renderTemplateBodyPreview(template: WhatsAppTemplate | undefined, params: string[]) {
  const body = getTemplateBody(template);
  if (!body) return "";
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_placeholder, rawIndex: string) => {
    const index = Number(rawIndex) - 1;
    return params[index] || `{variavel ${rawIndex}}`;
  });
}

function getTemplateHeaderText(template: WhatsAppTemplate | undefined) {
  const header = template?.components.find((component) => String(component.type || "").toUpperCase() === "HEADER");
  return String(header?.text || "").trim();
}

function getTemplateFooter(template: WhatsAppTemplate | undefined) {
  const footer = template?.components.find((component) => String(component.type || "").toUpperCase() === "FOOTER");
  return String(footer?.text || "").trim();
}

function getTemplateButtons(template: WhatsAppTemplate | undefined) {
  const buttons = template?.components.find((component) => String(component.type || "").toUpperCase() === "BUTTONS")?.buttons;
  return Array.isArray(buttons)
    ? buttons.map((button) => String((button as Record<string, unknown>).text || "").trim()).filter(Boolean)
    : [];
}

function humanizeTemplateError(message: string) {
  const normalized = message.toLowerCase();
  if (normalized.includes("credencial da meta expirada") || normalized.includes("token has expired")) {
    return "A credencial da Meta desse numero expirou. Atualize a credencial em Configuracoes > Canais, salve o numero e volte para selecionar o template.";
  }
  if (normalized.includes("waba id") || normalized.includes("whatsapp business account")) {
    return "Informe o ID da conta WhatsApp (WABA) em Configuracoes > Canais. Os templates aprovados ficam no WABA, nao apenas no numero.";
  }
  if (normalized.includes("permiss")) {
    return "A credencial da Meta nao tem permissao para ler templates. Use uma credencial com whatsapp_business_management e whatsapp_business_messaging.";
  }
  return message;
}

export default function BulkMessagingPage() {
  return (
    <Suspense fallback={<p role="status" className="p-4 text-sm">Carregando disparos…</p>}>
      <BulkMessagingWorkspace />
    </Suspense>
  );
}

function BulkMessagingWorkspace() {
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_automations");
  const router = useRouter();
  const params = useSearchParams();
  const linkedRun = tenant && canManage ? campaignRunFromQuery(params, tenant.tenantId) : null;
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [templateMeta, setTemplateMeta] = useState<TemplateMeta | null>(null);
  const [templateError, setTemplateError] = useState("");
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [templateRefreshKey, setTemplateRefreshKey] = useState(0);
  const [editor, setEditor] = useState<Campaign>(emptyCampaign);
  const [selectedId, setSelectedId] = useState("");
  const [runSelection, setRunSelection] = useState<{ tenantId: string; userId: string; run: Run } | null>(null);
  const [step, setStep] = useState<Step>("remetente");
  const [builderMode, setBuilderMode] = useState<BuilderMode>("simple");
  const [workspace, setWorkspace] = useState<Workspace>("overview");
  const [selectedStarter, setSelectedStarter] = useState<CampaignStarter | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [review, setReview] = useState<ReviewedDispatch | null>(null);
  const [confirming, setConfirming] = useState(false);
  const action = useRef(false);
  const hydratedDraft = useRef<{ id: string; signature: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<"save" | "preview" | "send" | "delete" | "media" | "audience" | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [audienceImport, setAudienceImport] = useState<AudienceImportSummary | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (silent = false) => {
    if (!tenant?.tenantId) return;
    if (!silent) setLoading(true);
    if (!silent) setError("");
    try {
      const [campaignRes, channelRes] = await Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns`),
        authedFetch(`/api/tenant/${tenant.tenantId}/channels`),
      ]);
      const campaignPayload = (await campaignRes.json()) as { items?: Campaign[]; runs?: Run[]; error?: string };
      const channelPayload = (await channelRes.json()) as { items?: Channel[]; error?: string };
      if (!campaignRes.ok) throw new Error(campaignPayload.error || "Falha ao carregar disparos.");
      if (!channelRes.ok) throw new Error(channelPayload.error || "Falha ao carregar numeros conectados.");
      const nextCampaigns = campaignPayload.items || [];
      const nextChannels = (channelPayload.items || []).filter((item) => item.type === "whatsapp");
      setCampaigns(nextCampaigns);
      setRuns(campaignPayload.runs || []);
      setChannels(nextChannels);
      setSelectedId((current) => current || nextCampaigns[0]?.id || "");
    } catch (loadError) {
      if (!silent) setError(loadError instanceof Error ? loadError.message : "Falha ao carregar a central de disparos.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void load();
  }, [load]);
  const reloadCampaignsAfterCancellation = useCallback(() => void load(true), [load]);

  useEffect(() => {
    if (!selectedId) {
      hydratedDraft.current = null;
      return;
    }
    const selected = campaigns.find((item) => item.id === selectedId);
    if (!selected) return;
    const next = hydrateCampaign(selected);
    const previous = hydratedDraft.current;
    const signature = draftSignature(next);
    hydratedDraft.current = { id: next.id, signature };
    if (previous?.id !== next.id) {
      setEditor(next);
      setPreview(null);
      setConfirming(false);
      setAudienceImport(null);
      return;
    }
    setEditor(current => draftSignature(current) === previous.signature
      ? next : { ...next, ...campaignDraft(current) });
    if (previous.signature !== signature) {
      setPreview(null);
      setConfirming(false);
    }
  }, [campaigns, selectedId]);

  const selectedChannel = channels.find((item) => item.id === editor.channelId) || null;
  const officialChannel = isOfficialChannel(selectedChannel);
  const readyChannels = channels.filter(canSendFromChannel);
  const riskLevel = editor.maxRecipients > 250 ? "alto" : editor.maxRecipients > 100 ? "medio" : "baixo";
  const selectedTemplate = templates.find(
    (template) => template.name === editor.templateName && template.language === editor.languageCode && template.status === "approved"
  );
  const requiredHeaderMedia = getTemplateHeaderMediaType(selectedTemplate);
  const reviewed = Boolean(review && preview && editor.id === review.campaignId && draftSignature(editor) === review.draft);
  const sendLabel = editor.scheduledAt ? "Agendar" : "Enviar agora";
  const recoveryStarted = Boolean(editor.recovery && editor.executionStatus !== "idle");
  const invalidSetup = recoveryStarted
    ? "A recuperação já foi iniciada. Confira o último envio."
    : !canSendFromChannel(selectedChannel)
    ? "Selecione um número de WhatsApp conectado."
    : officialChannel && (editor.deliveryMode !== "template" || !selectedTemplate)
      ? "Escolha um modelo aprovado para este número."
      : editor.deliveryMode === "template" && getTemplateVariableIndexes(selectedTemplate).some(index => !editor.bodyParams[index - 1]?.trim())
        ? "Preencha todos os valores do modelo antes de enviar."
        : editor.deliveryMode === "template" && requiredHeaderMedia && editor.headerMedia?.type !== requiredHeaderMedia
          ? `Anexe a mídia do cabeçalho (${requiredHeaderMedia}).`
          : editor.deliveryMode === "text" && !editor.messageTemplate.trim()
            ? "Escreva a mensagem do disparo."
            : editor.scheduledAt && !(new Date(editor.scheduledAt).getTime() > Date.now())
              ? "Escolha um horário futuro ou deixe o agendamento em branco."
              : "";

  const currentReview = useRef({ tenantId: tenant?.tenantId, signature: draftSignature(editor), campaignId: editor.id });
  useEffect(() => {
    currentReview.current = { tenantId: tenant?.tenantId, signature: draftSignature(editor), campaignId: editor.id };
  }, [tenant?.tenantId, editor]);

  const readiness = useMemo(() => {
    const name = editor.name || "";
    const templateName = editor.templateName || "";
    const message = editor.messageTemplate || "";
    const followup = editor.aiFollowup || emptyCampaign().aiFollowup;
    const checks = [
      Boolean(name.trim()),
      Boolean(editor.channelId),
      editor.deliveryMode === "template" ? Boolean(templateName.trim()) : message.trim().length >= 10,
      editor.deliveryMode !== "template" || !requiredHeaderMedia || editor.headerMedia?.type === requiredHeaderMedia,
      Boolean(followup.offerName.trim() || followup.exampleUrl.trim() || followup.nextStep.trim()),
      editor.maxRecipients > 0,
      Boolean(preview),
    ];
    return Math.round((checks.filter(Boolean).length / checks.length) * 100);
  }, [editor, preview, requiredHeaderMedia]);

  const totals = useMemo(
    () => ({
      sent: runs.reduce((sum, item) => sum + item.summary.sent, 0),
      failed: runs.reduce((sum, item) => sum + item.summary.failed, 0),
      active: campaigns.filter((item) => item.status === "active").length,
    }),
    [campaigns, runs]
  );
  const hasActiveQueue = campaigns.some((item) =>
    ["scheduled", "queued", "running"].includes(item.executionStatus)
  );

  useEffect(() => {
    if (!tenant?.tenantId || !canManage || !hasActiveQueue) return;
    let mounted = true;
    const tick = async () => {
      await authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns/process`, {
        method: "POST",
      }).catch(() => null);
      if (mounted) await load(true);
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 45_000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [canManage, hasActiveQueue, load, tenant?.tenantId]);

  useEffect(() => {
    if (!tenant?.tenantId || !editor.channelId || !officialChannel) {
      setTemplates([]);
      setTemplateMeta(null);
      setTemplateError("");
      return;
    }
    let mounted = true;
    setLoadingTemplates(true);
    setTemplateError("");
    authedFetch(`/api/tenant/${tenant.tenantId}/whatsapp-templates?channelId=${encodeURIComponent(editor.channelId)}`)
      .then(async (response) => {
        const payload = (await response.json()) as {
          templates?: WhatsAppTemplate[];
          channel?: TemplateMeta["channel"];
          summary?: TemplateMeta["summary"];
          wabaId?: string;
          error?: string;
        };
        if (!response.ok) throw new Error(payload.error || "Falha ao consultar templates.");
        if (mounted) {
          setTemplates((payload.templates || []).filter((item) => item.status === "approved"));
          setTemplateMeta({ channel: payload.channel, summary: payload.summary, wabaId: payload.wabaId });
        }
      })
      .catch((templateError) => {
        if (mounted) {
          setTemplates([]);
          setTemplateMeta(null);
          setTemplateError(humanizeTemplateError(templateError instanceof Error ? templateError.message : "Falha ao consultar templates."));
        }
      })
      .finally(() => {
        if (mounted) setLoadingTemplates(false);
      });
    return () => {
      mounted = false;
    };
  }, [editor.channelId, officialChannel, templateRefreshKey, tenant?.tenantId]);

  function createNew(starter?: CampaignStarter) {
    // A campanha deve iniciar no canal oficial sempre que ele existir. Antes,
    // a primeira conexao ativa (frequentemente um WhatsApp normal) era escolhida
    // por ordem de cadastro e, por isso, o catalogo de templates nem era consultado.
    const firstChannel =
      readyChannels.find((channel) => isOfficialChannel(channel)) ||
      readyChannels[0] ||
      channels.find((channel) => isOfficialChannel(channel)) ||
      channels[0];
    const next = emptyCampaign();
    if (starter) {
      next.name = starter.name;
      next.filters.behavior = starter.behavior;
      next.filters.behaviorWindowDays = starter.behaviorWindowDays;
    }
    if (firstChannel) {
      next.channelId = firstChannel.id;
      next.deliveryMode = isOfficialChannel(firstChannel) ? "template" : "text";
    }
    setEditor(next);
    setSelectedId("");
    setPreview(null);
    setAudienceImport(null);
    setStep(starter ? "publico" : "remetente");
    setSelectedStarter(starter || null);
    setWorkspace("builder");
    setNotice("");
    setError("");
  }

  function chooseChannel(channel: Channel) {
    setEditor((current) => ({
      ...current,
      channelId: channel.id,
      deliveryMode: isOfficialChannel(channel) ? "template" : "text",
    }));
    setPreview(null);
  }

  function moveStep(direction: -1 | 1) {
    const current = STEPS.findIndex((item) => item.id === step);
    const next = STEPS[Math.max(0, Math.min(STEPS.length - 1, current + direction))];
    if (next) setStep(next.id);
  }

  async function importAudienceFile(file: File) {
    if (!tenant?.tenantId || !canManage || working || action.current) return;
    const original = currentReview.current;
    action.current = true;
    setWorking("audience");
    setPreview(null);
    setReview(null);
    setConfirming(false);
    setAudienceImport(null);
    setError("");
    setNotice("");
    try {
      const content = await readAudienceFileContent(file);
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          csvContent: content,
          defaultChannel: "whatsapp",
          defaultSourceLabel: `Disparo em massa - ${file.name}`.slice(0, 120),
          defaultPipelineStage: "captado",
        }),
      });
      const payload = (await response.json()) as { summary?: AudienceImportSummary; error?: string };
      if (!response.ok || !payload.summary) throw new Error(payload.error || "Falha ao importar contatos.");

      const summary = payload.summary;
      const batchTag = campaignImportBatchTag(summary.importBatchTag);
      if (currentReview.current.tenantId !== original.tenantId) return;
      if (currentReview.current.signature !== original.signature || currentReview.current.campaignId !== original.campaignId) {
        setNotice("A importação atualizou o CRM. A seleção deste disparo foi mantida.");
        return;
      }
      setAudienceImport(summary);
      if (!batchTag || !Number.isInteger(summary.processed) || summary.processed < 1) {
        setError("Nenhum contato desta lista ficou disponível para seleção. Confira a importação antes de trocar o público.");
        return;
      }
      setEditor((current) => ({
        ...current,
        filters: {
          importedAudience: { batchTag, label: file.name.trim().slice(0, 120) },
          stageIds: [],
          ownerIds: [],
          sources: [],
          heat: [],
          tags: [],
          behavior: "all",
          behaviorWindowDays: 3,
        },
      }));
      setNotice("Lista selecionada. Confira quantos números podem receber antes de enviar.");
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Falha ao importar contatos.");
    } finally {
      action.current = false;
      setWorking(null);
    }
  }

  async function persistCampaign(tenantId: string, campaign: Campaign) {
    const path = "/api/tenant/" + tenantId + "/outbound-campaigns" + (campaign.id ? "/" + campaign.id : "");
    const response = await authedFetch(path, {
      method: campaign.id ? "PATCH" : "POST",
      signal: AbortSignal.timeout(25000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(campaignDraft(campaign)),
    });
    const payload = (await response.json()) as { campaignId?: string; error?: string };
    const campaignId = campaign.id || payload.campaignId;
    if (!response.ok || !campaignId) throw new Error(payload.error || "Falha ao salvar disparo.");
    return campaignId;
  }

  async function loadPreview(tenantId: string, campaignId: string) {
    const response = await authedFetch("/api/tenant/" + tenantId + "/outbound-campaigns/" + campaignId + "/preview", {
      method: "POST", signal: AbortSignal.timeout(25000),
    });
    const payload = (await response.json()) as Preview & { tenantId?: string; campaignId?: string; campaign?: Partial<Campaign>; error?: string };
    if (!response.ok || !payload.summary || !payload.campaign || payload.tenantId !== tenantId || payload.campaignId !== campaignId ||
      typeof payload.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(payload.reviewToken)) {
      throw new Error(payload.error || "Não foi possível conferir a campanha e o público.");
    }
    return { campaign: hydrateCampaign({ ...payload.campaign, id: campaignId }), preview: { summary: payload.summary, sample: payload.sample || [], reviewToken: payload.reviewToken } };
  }

  function applyReviewedAudience(result: Awaited<ReturnType<typeof loadPreview>>) {
    const signature = draftSignature(result.campaign);
    hydratedDraft.current = { id: result.campaign.id, signature };
    setCampaigns(current => current.some(item => item.id === result.campaign.id)
      ? current.map(item => item.id === result.campaign.id ? result.campaign : item)
      : [result.campaign, ...current]);
    setSelectedId(result.campaign.id);
    setEditor(result.campaign);
    setPreview(result.preview);
    setReview({ campaignId: result.campaign.id, draft: signature, saved: signature });
  }

  async function save() {
    if (!tenant?.tenantId || !canManage || working || action.current) return;
    action.current = true;
    setWorking("save");
    setError("");
    setNotice("");
    setPreview(null);
    setConfirming(false);
    try {
      const campaignId = await persistCampaign(tenant.tenantId, editor);
      await load(true);
      setSelectedId(campaignId);
      setNotice(editor.id ? "Disparo atualizado." : "Disparo salvo como rascunho.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Falha ao salvar disparo.");
    } finally {
      action.current = false;
      setWorking(null);
    }
  }

  async function simulate() {
    if (!tenant?.tenantId || !canManage || working || action.current) return;
    if (invalidSetup) { setError(invalidSetup); return; }
    const tenantId = tenant.tenantId;
    const before = draftSignature(editor);
    action.current = true;
    setWorking("preview");
    setError("");
    setNotice("");
    setPreview(null);
    setConfirming(false);
    try {
      const saved = campaigns.find(item => item.id === editor.id);
      const campaignId = saved && draftSignature(hydrateCampaign(saved)) === before
        ? editor.id : await persistCampaign(tenantId, editor);
      const result = await loadPreview(tenantId, campaignId);
      if (currentReview.current.tenantId !== tenantId || currentReview.current.signature !== before || currentReview.current.campaignId !== editor.id) return;
      applyReviewedAudience(result);
      setStep("revisao");
      const estimated = result.preview.summary.estimatedSend;
      setNotice(`${estimated} ${estimated === 1 ? "contato apto" : "contatos aptos"} para receber. Confira o público antes de confirmar.`);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Falha ao simular o público.");
    } finally {
      action.current = false;
      setWorking(null);
    }
  }

  async function dispatch() {
    if (!tenant?.tenantId || !editor.id || !reviewed || !review || !preview || !confirming || !canManage || working || action.current) return;
    if (invalidSetup) { setError(invalidSetup); setConfirming(false); return; }
    const tenantId = tenant.tenantId;
    action.current = true;
    setWorking("send");
    setError("");
    try {
      const [fresh, channelResponse] = await Promise.all([
        loadPreview(tenantId, editor.id),
        authedFetch("/api/tenant/" + tenantId + "/channels", { signal: AbortSignal.timeout(25000) }),
      ]);
      const channelPayload = (await channelResponse.json()) as { items?: Channel[] };
      const channel = channelPayload.items?.find(item => item.id === fresh.campaign.channelId);
      if (!channelResponse.ok || !channel || !canSendFromChannel(channel) || isOfficialChannel(channel) !== officialChannel ||
        channel.phoneNumberId !== selectedChannel?.phoneNumberId || channel.phoneNumber !== selectedChannel?.phoneNumber) {
        if (channelResponse.ok && channelPayload.items) setChannels(channelPayload.items.filter(item => item.type === "whatsapp"));
        setPreview(null);
        throw new Error("O número remetente mudou ou perdeu a conexão. Confira a configuração e simule novamente.");
      }
      if (officialChannel) {
        const templatesResponse = await authedFetch("/api/tenant/" + tenantId + "/whatsapp-templates?channelId=" + encodeURIComponent(channel.id), { signal: AbortSignal.timeout(25000) });
        const templatesPayload = (await templatesResponse.json()) as { templates?: WhatsAppTemplate[] };
        const approved = templatesPayload.templates?.find(item => item.name === fresh.campaign.templateName &&
          item.language === fresh.campaign.languageCode && item.status === "approved");
        if (!templatesResponse.ok || !approved || JSON.stringify(approved.components) !== JSON.stringify(selectedTemplate?.components)) {
          setPreview(null);
          setTemplateRefreshKey(current => current + 1);
          throw new Error("O modelo mudou ou não está mais aprovado. Confira a mensagem e simule novamente.");
        }
      }
      if (currentReview.current.tenantId !== tenantId || currentReview.current.campaignId !== editor.id ||
        currentReview.current.signature !== review.draft || (editor.scheduledAt && !(new Date(editor.scheduledAt).getTime() > Date.now()))) {
        setPreview(null);
        throw new Error("A configuração mudou ou o horário já passou. Revise antes de enviar.");
      }
      if (draftSignature(fresh.campaign) !== review.saved || fresh.preview.reviewToken !== preview.reviewToken) {
        applyReviewedAudience(fresh);
        setNotice("");
        throw new Error("A campanha ou o público mudou. Confira a nova simulação e confirme novamente.");
      }
      if (!fresh.preview.summary.estimatedSend) throw new Error("A simulação atual não encontrou destinatários aptos.");

      const scope = [tenantId, tenant.userId, editor.id];
      const attempt = getCampaignDispatchAttempt(window.localStorage, scope, editor.scheduledAt || null, () => crypto.randomUUID());
      let response: Response;
      let payload: { tenantId?: string; campaignId?: string; runId?: string; replayed?: boolean; queued?: number; error?: string; code?: string };
      try {
        response = await authedFetch("/api/tenant/" + tenantId + "/outbound-campaigns/" + editor.id + "/dispatch", {
          method: "POST",
          signal: AbortSignal.timeout(25000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scheduledAt: attempt.scheduledAt, clientRequestId: attempt.id, reviewToken: preview.reviewToken }),
        });
        payload = await response.json();
      } catch {
        throw new Error("O envio ficou sem confirmação. Confira os resultados da campanha ou repita a confirmação para consultar a mesma tentativa.");
      }
      if (!response.ok) {
        if (response.status === 409 && payload.code === "CAMPAIGN_REVIEW_CHANGED") {
          setPreview(null);
          setReview(null);
        }
        if (payload.code === "CAMPAIGN_RUN_CANCELLATION_UNAVAILABLE") {
          acknowledgeCampaignDispatch(window.localStorage, scope, attempt.id);
          setPreview(null);
          setReview(null);
          void load(true);
        }
        throw new Error(payload.error || "Falha ao iniciar disparo.");
      }
      if (typeof payload.runId !== "string" || !payload.runId || payload.tenantId !== tenantId || payload.campaignId !== editor.id) {
        throw new Error("A confirmação ficou incompleta. Uma nova tentativa usará a mesma identificação.");
      }
      const acknowledged = acknowledgeCampaignDispatch(window.localStorage, scope, attempt.id);
      setPreview(null);
      await load(true);
      setNotice(
        payload.replayed ? "Este disparo já estava registrado. A execução original foi localizada."
          : editor.scheduledAt
          ? (payload.queued || 0) + " contatos agendados."
          : (payload.queued || 0) + " contatos colocados na fila.",
      );
      if (!acknowledged) setNotice("Disparo confirmado. Uma nova tentativa consultará a mesma execução.");
    } catch (dispatchError) {
      setError(dispatchError instanceof Error ? dispatchError.message : "Falha ao iniciar disparo.");
    } finally {
      action.current = false;
      setWorking(null);
      setConfirming(false);
    }
  }

  async function toggleCampaignPause() {
    if (!tenant?.tenantId || !editor.id || !canManage) return;
    const pausing = editor.status !== "paused";
    setWorking("save");
    setError("");
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns/${editor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...editor, status: pausing ? "paused" : "active" }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Falha ao alterar disparo.");
      await load();
      setNotice(pausing ? "Disparo pausado. Nenhum novo lote sera enviado." : "Disparo retomado.");
    } catch (pauseError) {
      setError(pauseError instanceof Error ? pauseError.message : "Falha ao alterar disparo.");
    } finally {
      setWorking(null);
    }
  }

  async function remove() {
    if (!tenant?.tenantId || !editor.id || !canManage) return;
    if (!window.confirm(`Apagar definitivamente "${editor.name}"?`)) return;
    setWorking("delete");
    setError("");
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns/${editor.id}`, {
        method: "DELETE",
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Falha ao apagar disparo.");
      setEditor(emptyCampaign());
      setSelectedId("");
      setPreview(null);
      await load();
      setNotice("Disparo apagado.");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Falha ao apagar disparo.");
    } finally {
      setWorking(null);
    }
  }

  async function uploadMedia(file: File) {
    if (!tenant?.tenantId || !canManage) return;
    setWorking("media");
    setError("");
    setNotice("");
    setUploadProgress(0);
    try {
      const type = inferUploadType(file);
      if (!type) {
        throw new Error("Envie uma imagem, video, PDF ou documento compativel.");
      }
      const maxBytes = uploadLimitFor(type);
      if (!file.size || file.size > maxBytes) {
        throw new Error(`Arquivo acima do limite de ${Math.round(maxBytes / 1024 / 1024)} MB.`);
      }

      let media: UploadedCampaignMedia | null = null;

      setUploadProgress(15);
      const form = new FormData();
      form.append("file", file);
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns/media`, {
        method: "POST",
        body: form,
      });
      setUploadProgress(80);
      let payload: { media?: UploadedCampaignMedia; error?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        payload = {};
      }
      if (!response.ok || !payload.media?.link) {
        throw new Error(payload.error || "Falha ao subir arquivo pelo servidor.");
      }
      media = payload.media;
      setUploadProgress(100);

      setEditor((current) => ({
        ...current,
        headerMedia: {
          type: media?.type || type,
          link: media?.link,
          filename: media?.filename || safeUploadName(file.name),
          contentType: media?.contentType || file.type || "application/octet-stream",
          size: media?.size || file.size,
          storagePath: media?.storagePath,
        },
      }));
      setPreview(null);
      setNotice(`${file.name} anexado ao disparo.`);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Falha ao subir arquivo.");
    } finally {
      setWorking(null);
      window.setTimeout(() => setUploadProgress(null), 450);
    }
  }

  if (loading) {
    return <div className="flex min-h-[45vh] items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[var(--cliente-primary)]" /></div>;
  }

  const channelsHref = hasCapability("manage_channels") && tenant
    ? `/cliente/painel/configuracoes/canais?tenantId=${encodeURIComponent(tenant.tenantId)}`
    : undefined;
  const showRun = canManage && tenant ? (run: Run) => setRunSelection({ tenantId: tenant.tenantId, userId: tenant.userId, run }) : undefined;
  const selectedRun = tenant && runSelection?.tenantId === tenant.tenantId && runSelection.userId === tenant.userId
    ? runSelection.run : null;
  const drawerRun = linkedRun || (selectedRun ? { campaignId: selectedRun.campaignId, runId: selectedRun.id } : null);
  const savedEditor = drawerRun && workspace === "builder" ? campaigns.find(campaign => campaign.id === editor.id) : null;
  const canOpenRecovery = workspace === "overview" || (savedEditor && draftSignature(hydrateCampaign(savedEditor)) === draftSignature(editor));
  function closeRun() {
    setRunSelection(null);
    if (linkedRun && tenant) router.replace(campaignRunHref(tenant.tenantId), { scroll: false });
  }
  function openRecoveryDraft(source: Record<string, unknown>) {
    const draft = hydrateCampaign(source as Partial<Campaign>);
    hydratedDraft.current = { id: draft.id, signature: draftSignature(draft) };
    setCampaigns(current => current.some(item => item.id === draft.id)
      ? current.map(item => item.id === draft.id ? draft : item)
      : [draft, ...current]);
    setSelectedId(draft.id);
    setSelectedStarter(null);
    setEditor(draft);
    setPreview(null);
    setReview(null);
    setConfirming(false);
    setAudienceImport(null);
    setWorkspace("builder");
    setStep("publico");
    closeRun();
    setError("");
    setNotice(draft.executionStatus === "idle" ? "Rascunho de recuperação pronto para simular." : "");
  }
  const runPanel = canManage && tenant && drawerRun ? (
    <CampaignRunResultsDrawer
      key={JSON.stringify([tenant.tenantId, tenant.userId, drawerRun.campaignId, drawerRun.runId])}
      tenantId={tenant.tenantId}
      campaignId={drawerRun.campaignId}
      runId={drawerRun.runId}
      campaignName={linkedRun ? "" : selectedRun?.campaignName || ""}
      date={!linkedRun && selectedRun?.createdAt ? formatDate(selectedRun.createdAt) : undefined}
      onClose={closeRun}
      onOpenRecovery={canOpenRecovery ? openRecoveryDraft : undefined}
      onCancelled={reloadCampaignsAfterCancellation}
    />
  ) : null;

  if (workspace === "overview") {
    return (
      <>
        <CampaignOverview
          campaigns={campaigns}
          runs={runs}
          totals={totals}
          readyChannels={readyChannels.length}
          connectHref={readyChannels.length ? undefined : channelsHref}
          schedulesHref={showRun && tenant ? scheduledCampaignsHref(tenant.tenantId) : undefined}
          canManage={canManage}
          onOpenRun={showRun}
          onCreate={() => createNew()}
          onStart={createNew}
          onOpen={(campaignId) => {
            setSelectedId(campaignId);
            setSelectedStarter(null);
            setWorkspace("builder");
          }}
        />
        {runPanel}
      </>
    );
  }

  const latestRun = runs.find(run => run.campaignId === editor.id);
  return (
    <div className="space-y-5 pb-24 lg:pb-8">
      <SectionHeader
        title={editor.recovery ? "Recuperar disparo" : editor.id ? "Editar campanha" : "Criar campanha"}
        subtitle={editor.recovery ? undefined : "Escolha quem deve receber e qual conversa você quer começar."}
        action={
          <div className="flex flex-wrap gap-2">
            <ClientActionButton tone="secondary" onClick={() => setWorkspace("overview")}>
              <ArrowLeft className="h-4 w-4" /> Campanhas
            </ClientActionButton>
            {showRun && latestRun ? <ClientActionButton tone="secondary" onClick={() => showRun(latestRun)}>Ver último envio</ClientActionButton> : null}
          </div>
        }
      />

      {error ? <Feedback tone="error" text={error} /> : null}
      {notice ? <Feedback tone="success" text={notice} /> : null}

      <CampaignComposer
        editor={editor}
        channels={channels}
        selectedChannel={selectedChannel}
        official={officialChannel}
        templates={templates}
        templateMeta={templateMeta}
        templateError={templateError}
        loadingTemplates={loadingTemplates}
        uploading={working === "media"}
        uploadProgress={uploadProgress}
        importing={working === "audience"}
        importSummary={audienceImport}
        preview={preview}
        canManage={canManage}
        working={working}
        onChooseChannel={chooseChannel}
        channelsHref={channelsHref}
        onRefreshChannels={() => void load(true)}
        onImportFile={(file) => void importAudienceFile(file)}
        onRefreshTemplates={() => setTemplateRefreshKey((current) => current + 1)}
        onUpload={uploadMedia}
        onChange={(patch) => { setEditor((current) => ({ ...current, ...patch })); setPreview(null); }}
        onSave={() => void save()}
        onSimulate={() => void simulate()}
        step={step}
        onStep={setStep}
        invalidSetup={invalidSetup}
        confirming={confirming && reviewed}
        reviewed={reviewed}
        sendLabel={sendLabel}
        onReview={() => setConfirming(true)}
        onCancelReview={() => setConfirming(false)}
        onDispatch={() => void dispatch()}
      />

      {runPanel}
      {false ? (
        <>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_310px]">
        <aside className="hidden">
          <PanelCard className="overflow-hidden p-0">
            <div className="border-b border-[var(--cliente-border)] p-4">
              <p className="text-sm font-bold text-[var(--cliente-card-text)]">Seus disparos</p>
              <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{campaigns.length} salvos</p>
            </div>
            <div className="max-h-[620px] divide-y divide-[var(--cliente-border)] overflow-y-auto">
              {campaigns.map((campaign) => (
                <button
                  key={campaign.id}
                  type="button"
                  onClick={() => setSelectedId(campaign.id)}
                  className={`w-full p-4 text-left transition hover:bg-[var(--cliente-surface-hover)] ${
                    selectedId === campaign.id ? "bg-[var(--cliente-primary-soft)]" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="line-clamp-2 text-sm font-semibold text-[var(--cliente-card-text)]">{campaign.name}</p>
                    <MoreHorizontal className="h-4 w-4 shrink-0 text-[var(--cliente-card-text-soft)]" />
                  </div>
                  <p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">{formatDate(campaign.lastRunAt)}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <StateBadge
                      label={campaign.status === "paused" ? "pausado" : campaign.status === "active" ? "ativo" : "rascunho"}
                      tone={campaign.status === "active" ? "success" : campaign.status === "paused" ? "warning" : "neutral"}
                    />
                    <span className="text-xs font-semibold text-[var(--cliente-card-text-muted)]">
                      {campaign.deliveryMetrics?.read || 0} lidos
                    </span>
                  </div>
                </button>
              ))}
              {!campaigns.length ? (
                <div className="p-4">
                  <EmptyState title="Nenhum disparo" description="Crie o primeiro envio segmentado." />
                </div>
              ) : null}
            </div>
          </PanelCard>
        </aside>

        <main className="order-1 min-w-0 xl:order-2">
          <PanelCard className="overflow-hidden p-0">
            <div className="border-b border-[var(--cliente-border)] px-4 py-4 md:px-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  value={editor.name}
                  onChange={(event) => setEditor((current) => ({ ...current, name: event.target.value }))}
                  className="min-w-0 flex-1 border-0 bg-transparent text-xl font-extrabold text-[var(--cliente-card-text)] outline-none placeholder:text-[var(--cliente-card-text-soft)]"
                  placeholder="Nome do disparo"
                />
                <StateBadge label={`${readiness}% pronto`} tone={readiness >= 80 ? "success" : "warning"} />
              </div>
              {selectedStarter ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-blue-200 bg-blue-50 px-4 py-3">
                  <div>
                    <p className="text-sm font-extrabold text-blue-950">Objetivo: {selectedStarter?.title}</p>
                    <p className="mt-1 text-xs text-blue-800">{selectedStarter?.summary}</p>
                  </div>
                  <button type="button" onClick={() => setWorkspace("overview")} className="text-xs font-bold text-blue-700 underline underline-offset-4">Trocar objetivo</button>
                </div>
              ) : null}
              <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-1">
                {[
                  { id: "simple" as BuilderMode, label: "Disparo simples", icon: MessageCircle },
                  { id: "flow" as BuilderMode, label: "Fluxo visual", icon: GitBranch },
                ].map((item) => {
                  const Icon = item.icon;
                  const active = builderMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setBuilderMode(item.id);
                        if (item.id === "flow") {
                          setEditor((current) => ({
                            ...current,
                            automationFlow: { ...(current.automationFlow || createDefaultAutomationFlow()), enabled: true },
                          }));
                        }
                      }}
                      className={`inline-flex flex-1 items-center justify-center gap-2 rounded-[14px] px-3 py-2 text-sm font-black transition sm:flex-none ${
                        active ? "bg-white text-[var(--cliente-primary)] shadow-sm" : "text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {builderMode === "simple" ? (
              <div className="flex overflow-x-auto border-b border-[var(--cliente-border)] px-2 md:px-4">
                {STEPS.map((item, index) => {
                  const Icon = item.icon;
                  const active = step === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStep(item.id)}
                      className={`flex min-w-max items-center gap-2 border-b-2 px-3 py-4 text-sm font-semibold transition md:px-4 ${
                        active
                          ? "border-[var(--cliente-primary)] text-[var(--cliente-primary)]"
                          : "border-transparent text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"
                      }`}
                    >
                      <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] ${active ? "bg-[var(--cliente-primary)] text-white" : "bg-[var(--cliente-surface-muted)]"}`}>
                        {active ? <Icon className="h-3.5 w-3.5" /> : index + 1}
                      </span>
                      {item.label}
                    </button>
                  );
                })}
              </div>
            ) : null}

            <div className="p-4 md:p-6">
              {builderMode === "flow" ? (
                <FlowBuilder
                  flow={editor.automationFlow || createDefaultAutomationFlow()}
                  onChange={(automationFlow) => { setEditor((current) => ({ ...current, automationFlow })); setPreview(null); }}
                />
              ) : null}
              {builderMode === "simple" && step === "remetente" ? (
                <SenderStep channels={channels} selectedId={editor.channelId} onSelect={chooseChannel} />
              ) : null}
              {builderMode === "simple" && step === "publico" ? (
                <AudienceStep
                  editor={editor}
                  importing={working === "audience"}
                  importSummary={audienceImport}
                  onImportFile={(file) => void importAudienceFile(file)}
                  onChange={(patch) => { setEditor((current) => ({ ...current, ...patch })); setPreview(null); }}
                />
              ) : null}
              {builderMode === "simple" && step === "conteudo" ? (
                <ContentStep
                  editor={editor}
                  official={officialChannel}
                  templates={templates}
                  templateMeta={templateMeta}
                  templateError={templateError}
                  loadingTemplates={loadingTemplates}
                  onRefreshTemplates={() => setTemplateRefreshKey((current) => current + 1)}
                  uploading={working === "media"}
                  uploadProgress={uploadProgress}
                  onUpload={uploadMedia}
                  onChange={(patch) => { setEditor((current) => ({ ...current, ...patch })); setPreview(null); }}
                />
              ) : null}
              {builderMode === "simple" && step === "revisao" ? (
                <ReviewStep editor={editor} channel={selectedChannel} preview={preview} riskLevel={riskLevel} />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-4 md:px-6">
              <div className="flex gap-2">
                {builderMode === "simple" && step !== "remetente" ? (
                  <ClientActionButton tone="secondary" onClick={() => moveStep(-1)} disabled={Boolean(working)}>
                    <ArrowLeft className="h-4 w-4" /> Anterior
                  </ClientActionButton>
                ) : null}
                {editor.id ? (
                  <ClientActionButton tone="danger" onClick={() => void remove()} disabled={Boolean(working)}>
                    {working === "delete" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    <span className="hidden sm:inline">Apagar</span>
                  </ClientActionButton>
                ) : null}
                {editor.id && ["scheduled", "queued", "running", "paused"].includes(editor.executionStatus) ? (
                  <ClientActionButton tone={editor.status === "paused" ? "success" : "secondary"} onClick={() => void toggleCampaignPause()} disabled={Boolean(working)}>
                    {editor.status === "paused" ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                    {editor.status === "paused" ? "Retomar" : "Pausar"}
                  </ClientActionButton>
                ) : null}
                <ClientActionButton tone="secondary" onClick={() => void save()} disabled={Boolean(working) || !canManage}>
                  {working === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Salvar
                </ClientActionButton>
              </div>
              <div className="flex gap-2">
                {builderMode === "simple" && step !== "revisao" ? (
                  <ClientActionButton tone="primary" onClick={() => moveStep(1)} disabled={Boolean(working)}>
                    Continuar <ChevronRight className="h-4 w-4" />
                  </ClientActionButton>
                ) : (
                  <>
                    <ClientActionButton tone="secondary" onClick={() => void simulate()} disabled={Boolean(working) || !editor.channelId || !canManage}>
                      {working === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Filter className="h-4 w-4" />} Simular público
                    </ClientActionButton>
                    <ClientActionButton tone="success" onClick={() => void dispatch()} disabled={Boolean(working) || !preview || !editor.id || !canManage}>
                      {working === "send" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} {editor.scheduledAt ? "Agendar" : "Enviar agora"}
                    </ClientActionButton>
                  </>
                )}
              </div>
            </div>
          </PanelCard>
        </main>

        <aside className="order-3">
          <PhonePreview
            editor={editor}
            official={officialChannel}
            templatePreview={renderTemplateBodyPreview(selectedTemplate, editor.bodyParams)}
            requiredHeaderMedia={requiredHeaderMedia}
          />
          <div className="mt-4">
            <PanelCard className="p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]">
                  <ShieldCheck className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-sm font-bold text-[var(--cliente-card-text)]">Protecao da conta</p>
                  <p className="text-xs text-[var(--cliente-card-text-soft)]">Opt-out e telefones invalidos sao ignorados.</p>
                </div>
              </div>
            </PanelCard>
          </div>
        </aside>
      </div>

      <PanelCard className="p-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-base font-bold text-[var(--cliente-card-text)]">Historico recente</p>
            <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">Resultado real das ultimas execucoes.</p>
          </div>
          <Clock3 className="h-5 w-5 text-[var(--cliente-card-text-soft)]" />
        </div>
        <div className="mt-4 divide-y divide-[var(--cliente-border)]">
          {runs.slice(0, 8).map((run) => (
            <div key={run.id} className="grid gap-2 py-3 text-sm sm:grid-cols-[1fr_auto_auto_auto] sm:items-center sm:gap-5">
              <div>
                <p className="font-semibold text-[var(--cliente-card-text)]">{run.campaignName}</p>
                <p className="text-xs text-[var(--cliente-card-text-soft)]">{formatDate(run.createdAt)}</p>
              </div>
              <span className="text-emerald-600">{run.summary.sent} enviados</span>
              <span className="text-amber-600">{run.summary.skipped} ignorados</span>
              <span className="text-rose-600">{run.summary.failed} falhas</span>
            </div>
          ))}
          {!runs.length ? <p className="py-6 text-center text-sm text-[var(--cliente-card-text-soft)]">Nenhum envio executado ainda.</p> : null}
        </div>
      </PanelCard>
        </>
      ) : null}
    </div>
  );
}

function CampaignOverview({
  campaigns,
  runs,
  totals,
  readyChannels,
  connectHref,
  schedulesHref,
  canManage,
  onCreate,
  onStart,
  onOpen,
  onOpenRun,
}: {
  campaigns: Campaign[];
  runs: Run[];
  totals: { sent: number; failed: number; active: number };
  readyChannels: number;
  connectHref?: string;
  schedulesHref?: string;
  canManage: boolean;
  onCreate: () => void;
  onStart: (starter: CampaignStarter) => void;
  onOpen: (campaignId: string) => void;
  onOpenRun?: (run: Run) => void;
}) {
  const recentCampaigns = campaigns.slice(0, 6);
  const hasCampaigns = Boolean(campaigns.length);

  return (
    <>
      <MobileCampaignOverview campaigns={campaigns} runs={runs} totals={totals} readyChannels={readyChannels} connectHref={connectHref} schedulesHref={schedulesHref} canManage={canManage} onCreate={onCreate} onOpen={onOpen} onOpenRun={onOpenRun} />
      <div className="hidden space-y-6 pb-24 lg:block lg:pb-8">
      <SectionHeader
        title="Disparos de WhatsApp"
        action={canManage ? <div className="flex flex-wrap gap-2">
          {schedulesHref ? <CampaignSchedulesLink href={schedulesHref} /> : null}
          <ClientActionButton tone="primary" onClick={onCreate}><Plus className="h-4 w-4" /> Nova campanha</ClientActionButton>
        </div> : null}
      />

      <dl className="grid grid-cols-4 divide-x divide-[var(--cliente-border)] rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] py-3">
        <OverviewMetric label="Enviados" value={totals.sent} />
        <OverviewMetric label="Campanhas ativas" value={totals.active} />
        <OverviewMetric label="Falhas" value={totals.failed} />
        <OverviewMetric label="Números prontos" value={readyChannels} />
      </dl>
      {connectHref ? <CampaignConnectionNotice href={connectHref} /> : null}

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        <PanelCard className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cliente-border)] px-5 py-4">
            <div><p className="text-base font-extrabold text-[var(--cliente-card-text)]">Suas campanhas</p><p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Acompanhe o que está em andamento e retome rascunhos.</p></div>
            <span className="rounded-full bg-[var(--cliente-surface-muted)] px-2.5 py-1 text-xs font-bold text-[var(--cliente-card-text-soft)]">{campaigns.length} no total</span>
          </div>
          {hasCampaigns ? <div className="divide-y divide-[var(--cliente-border)]">{recentCampaigns.map((campaign) => (
            <button key={campaign.id} type="button" onClick={() => onOpen(campaign.id)} className="grid w-full gap-3 px-5 py-4 text-left transition hover:bg-[var(--cliente-surface-hover)] sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
              <div className="min-w-0"><p className="truncate text-sm font-bold text-[var(--cliente-card-text)]">{campaign.name}</p><p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{campaign.templateName ? `Modelo ${campaign.templateName}` : "Mensagem livre"} · {formatDate(campaign.lastRunAt)}</p></div>
              <StateBadge label={campaign.status === "active" ? "em operação" : campaign.status === "paused" ? "pausada" : "rascunho"} tone={campaign.status === "active" ? "success" : campaign.status === "paused" ? "warning" : "neutral"} />
              <span className="text-xs font-bold text-[var(--cliente-card-text-soft)]">{campaign.deliveryMetrics?.responded || 0} respostas</span>
            </button>
          ))}</div> : <div className="p-8"><EmptyState title="Sua primeira campanha começa aqui" description="Use um modelo aprovado para iniciar conversas com o público certo." /></div>}
        </PanelCard>
        <PanelCard className="p-5">
          <h2 className="text-base font-bold text-[var(--cliente-card-text)]">Últimos resultados</h2>
          <div className="mt-4"><RecentCampaignResults runs={runs} onOpenRun={onOpenRun} /></div>
        </PanelCard>
      </section>
      {canManage ? (
        <section aria-label="Atalhos para criar campanha" className="grid gap-3 md:grid-cols-3">
          {CAMPAIGN_STARTERS.map((starter) => {
            const Icon = starter.id === "reactivate" ? Clock3 : starter.id === "proposal" ? GitBranch : Send;
            return (
              <button key={starter.id} type="button" onClick={() => onStart(starter)}
                className="flex items-start gap-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 text-left hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cliente-primary)]">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]"><Icon aria-hidden="true" className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">{starter.title}</span>
                  <span className="mt-1 block text-xs leading-5 text-[var(--cliente-card-text-soft)]">{starter.summary}</span>
                </span>
                <ChevronRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-[var(--cliente-card-text-soft)]" />
              </button>
            );
          })}
        </section>
      ) : null}
      </div>
    </>
  );
}

function CampaignSchedulesLink({ href }: { href: string }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[13px] font-medium hover:bg-[var(--cliente-surface-hover)] lg:min-h-9">
      <Clock3 size={16} aria-hidden="true" /> Agendamentos
    </Link>
  );
}

function MobileCampaignOverview({ campaigns, runs, totals, readyChannels, connectHref, schedulesHref, canManage, onCreate, onOpen, onOpenRun }: {
  campaigns: Campaign[];
  runs: Run[];
  totals: { sent: number; failed: number; active: number };
  readyChannels: number;
  connectHref?: string;
  schedulesHref?: string;
  canManage: boolean;
  onCreate: () => void;
  onOpen: (campaignId: string) => void;
  onOpenRun?: (run: Run) => void;
}) {
  return (
    <section className="-mx-3 min-h-[100dvh] bg-[var(--cliente-bg)] pb-[calc(env(safe-area-inset-bottom)+5.5rem)] lg:hidden">
      <header className="border-b border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 pb-4 pt-3">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--cliente-card-text)]">Disparos</h1>
          {canManage && <ClientActionButton tone="primary" onClick={onCreate}><Plus aria-hidden="true" className="h-4 w-4" /> Nova</ClientActionButton>}
        </div>
        {schedulesHref ? <div className="mt-3"><CampaignSchedulesLink href={schedulesHref} /></div> : null}
        <dl className="mt-4 grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-[var(--cliente-primary-soft)] p-3"><dt className="text-xs">Enviados</dt><dd className="text-xl font-bold">{totals.sent}</dd></div>
          <div className="rounded-xl bg-[var(--cliente-success-soft)] p-3"><dt className="text-xs">Ativas</dt><dd className="text-xl font-bold">{totals.active}</dd></div>
          <div className="rounded-xl bg-[var(--cliente-surface-muted)] p-3"><dt className="text-xs">Números</dt><dd className="text-xl font-bold">{readyChannels}</dd></div>
        </dl>
      </header>
      {connectHref ? <div className="px-4 pt-3"><CampaignConnectionNotice href={connectHref} /></div> : null}
      <h2 className="px-4 py-4 text-sm font-semibold text-[var(--cliente-card-text)]">Suas campanhas</h2>
      <div className="divide-y divide-[var(--cliente-border)] border-y border-[var(--cliente-border)] bg-[var(--cliente-card)]">
        {campaigns.slice(0, 12).map(campaign => (
          <button key={campaign.id} type="button" onClick={() => onOpen(campaign.id)} className="flex w-full items-center gap-3 px-4 py-4 text-left active:bg-[var(--cliente-surface-muted)]">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]"><MessageCircle aria-hidden="true" className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{campaign.name}</span>
              <span className="mt-1 block truncate text-xs text-[var(--cliente-card-text-soft)]">{campaign.templateName ? `Modelo ${campaign.templateName}` : "Mensagem livre"} · {campaign.deliveryMetrics?.responded || 0} respostas</span>
            </span>
            <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--cliente-card-text-soft)]" />
          </button>
        ))}
        {!campaigns.length && <p className="p-5 text-sm text-[var(--cliente-card-text-soft)]">Nenhuma campanha criada.</p>}
      </div>
      {runs.length > 0 && (
        <section className="space-y-3 px-4 py-5" aria-label="Últimos resultados">
          <h2 className="text-sm font-semibold text-[var(--cliente-card-text)]">Últimos resultados</h2>
          <RecentCampaignResults runs={runs} onOpenRun={onOpenRun} />
        </section>
      )}
    </section>
  );
}

function CampaignConnectionNotice({ href }: { href: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2">
      <p className="text-sm text-[var(--cliente-card-text-soft)]">Para enviar, conecte um número de WhatsApp.</p>
      <Link href={href} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-[var(--cliente-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cliente-primary)]">
        Conectar WhatsApp <ChevronRight aria-hidden="true" className="h-4 w-4" />
      </Link>
    </div>
  );
}

function RecentCampaignResults({ runs, onOpenRun }: { runs: Run[]; onOpenRun?: (run: Run) => void }) {
  const [visible, setVisible] = useState(4);
  if (!runs.length) {
    return <p className="rounded-2xl bg-[var(--cliente-surface-muted)] p-4 text-sm text-[var(--cliente-card-text-soft)]">Quando sua campanha for enviada, os resultados aparecem aqui.</p>;
  }
  return (
    <div className="space-y-3">
      {runs.slice(0, visible).map(run => (
        <article key={run.id} className="rounded-2xl bg-[var(--cliente-surface-muted)] p-3">
          <p className="break-words text-sm font-bold text-[var(--cliente-card-text)]">{run.campaignName}</p>
          {run.status === "cancelled" ? (
            <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Cancelado · {formatDate(run.createdAt)}</p>
          ) : run.status === "scheduled" && run.scheduledAt ? (
            <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Agendado para {formatDate(run.scheduledAt)}</p>
          ) : (
            <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
              {run.summary.sent} {run.summary.sent === 1 ? "enviado" : "enviados"} · {run.summary.skipped} {run.summary.skipped === 1 ? "ignorado" : "ignorados"} · {run.summary.failed} {run.summary.failed === 1 ? "falha" : "falhas"}
              {typeof run.summary.pending === "number" ? ` · ${run.summary.pending} ${run.summary.pending === 1 ? "pendente" : "pendentes"}` : ""} · {formatDate(run.createdAt)}
            </p>
          )}
          {onOpenRun ? (
            <ClientActionButton type="button" tone="secondary" className="mt-2" aria-label={`Ver destinatários de ${run.campaignName}, ${formatDate(run.createdAt)}`} onClick={() => onOpenRun(run)}>
              Ver destinatários <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </ClientActionButton>
          ) : null}
        </article>
      ))}
      {runs.length > visible ? <ClientActionButton type="button" tone="secondary" onClick={() => setVisible(current => current + 4)}>
        Mostrar mais envios
      </ClientActionButton> : null}
    </div>
  );
}

function OverviewMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="px-4 py-1">
      <dt className="text-xs text-[var(--cliente-card-text-soft)]">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-[var(--cliente-card-text)]">{value}</dd>
    </div>
  );
}

function ImportStat({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className={`rounded-[16px] border bg-white px-3 py-2 ${danger ? "border-rose-200 text-rose-700" : "border-emerald-200 text-emerald-800"}`}>
      <p className="text-[11px] font-bold uppercase tracking-wide opacity-70">{label}</p>
      <p className="mt-1 text-lg font-black">{value}</p>
    </div>
  );
}

function Feedback({ tone, text }: { tone: "error" | "success"; text: string }) {
  const Icon = tone === "error" ? AlertTriangle : CheckCircle2;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-center gap-2 rounded-[16px] border px-4 py-3 text-sm ${tone === "error" ? "border-rose-300/30 bg-rose-500/10 text-rose-700" : "border-emerald-300/30 bg-emerald-500/10 text-emerald-700"}`}>
      <Icon className="h-4 w-4 shrink-0" /> {text}
    </div>
  );
}

function CampaignComposer({
  editor,
  channels,
  selectedChannel,
  official,
  templates,
  templateMeta,
  templateError,
  loadingTemplates,
  uploading,
  uploadProgress,
  importing,
  importSummary,
  preview,
  canManage,
  working,
  onChooseChannel,
  channelsHref,
  onRefreshChannels,
  onImportFile,
  onRefreshTemplates,
  onUpload,
  onChange,
  onSave,
  onSimulate,
  step,
  onStep,
  invalidSetup,
  reviewed,
  confirming,
  sendLabel,
  onReview,
  onCancelReview,
  onDispatch,
}: {
  editor: Campaign;
  channels: Channel[];
  selectedChannel: Channel | null;
  official: boolean;
  templates: WhatsAppTemplate[];
  templateMeta: TemplateMeta | null;
  templateError: string;
  loadingTemplates: boolean;
  uploading: boolean;
  uploadProgress: number | null;
  importing: boolean;
  importSummary: AudienceImportSummary | null;
  preview: Preview | null;
  canManage: boolean;
  working: string | null;
  onChooseChannel: (channel: Channel) => void;
  channelsHref?: string;
  onRefreshChannels: () => void;
  onImportFile: (file: File) => void;
  onRefreshTemplates: () => void;
  onUpload: (file: File) => void;
  onChange: (patch: Partial<Campaign>) => void;
  onSave: () => void;
  onSimulate: () => void;
  step: Step;
  onStep: (step: Step) => void;
  invalidSetup: string;
  reviewed: boolean;
  confirming: boolean;
  sendLabel: string;
  onReview: () => void;
  onCancelReview: () => void;
  onDispatch: () => void;
}) {
  const capability = getChannelCapability(selectedChannel);
  const selectedTemplate = templates.find((template) => template.name === editor.templateName && template.language === editor.languageCode);
  const requiredHeaderMedia = getTemplateHeaderMediaType(selectedTemplate);
  const readyToReview = !invalidSetup;
  const estimatedSend = preview?.summary.estimatedSend ?? 0;
  const selectedStep = Math.max(0, STEPS.findIndex(item => item.id === step));
  const mobileStep = (section: Step) => step === section ? "" : "hidden lg:block ";
  const confirmation = useRef<HTMLParagraphElement>(null);
  const templatePreview = renderTemplateBodyPreview(selectedTemplate, editor.bodyParams);
  useEffect(() => {
    if (confirming) confirmation.current?.focus();
  }, [confirming]);

  return (
    <div className="mx-auto grid max-w-7xl items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(250px,310px)]">
      <PanelCard className="min-w-0 overflow-hidden p-0 shadow-[0_18px_55px_rgba(25,45,85,.08)]">
        <div className="border-b border-[var(--cliente-border)] bg-[var(--cliente-card)] px-5 py-7 md:px-8 md:py-8">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold tracking-tight text-[var(--cliente-card-text)] md:text-3xl">Campanha de WhatsApp</h2>
            </div>
            <div className="rounded-2xl border border-white/80 bg-white/80 px-4 py-3 shadow-sm">
              <p className="text-xs font-semibold text-slate-500">Seu WhatsApp</p>
              <p className="mt-1 flex items-center gap-2 text-sm font-bold text-slate-800"><MessageCircle className="h-4 w-4 text-emerald-500" />{selectedChannel?.displayName || "Escolha um número"}</p>
              <p className="mt-1 text-[11px] font-semibold text-slate-500">{capability.title}</p>
            </div>
          </div>
          <label className="mt-6 block max-w-xl">
            <span className="text-xs font-bold text-slate-600">Como você quer chamar esta campanha?</span>
            <input value={editor.name} disabled={Boolean(working)} onChange={(event) => onChange({ name: event.target.value })} className="mt-2 w-full border-0 border-b-2 border-[var(--cliente-border)] bg-transparent px-0 py-2 text-lg font-bold text-[var(--cliente-card-text)] outline-none transition placeholder:text-[var(--cliente-card-text-soft)] focus:border-[var(--cliente-primary)]" placeholder="Ex.: Retomada de propostas de outubro" />
          </label>
        </div>

        <dl className="flex flex-wrap gap-x-6 gap-y-2 border-b border-[var(--cliente-border)] px-5 py-3 text-sm" aria-label="Resumo do disparo">
          <div><dt className="font-semibold">Remetente</dt><dd>{selectedChannel?.displayName || selectedChannel?.phoneNumber || "Não selecionado"}</dd></div>
          <div><dt className="font-semibold">Público</dt><dd>{reviewed ? `${estimatedSend} ${estimatedSend === 1 ? "apto" : "aptos"}` : editor.recovery ? "Falhas do envio original" : "Limite de " + editor.maxRecipients + " · falta simular"}</dd></div>
        </dl>
        <nav aria-label="Etapas do disparo" className="flex flex-wrap gap-1 px-4 pt-4 lg:hidden">
          {STEPS.map(item => (
            <ClientActionButton key={item.id} tone={item.id === step ? "primary" : "secondary"} aria-current={item.id === step ? "step" : undefined}
              disabled={Boolean(working)} onClick={() => onStep(item.id)}>
              {item.label}
            </ClientActionButton>
          ))}
        </nav>
        <fieldset disabled={Boolean(working)} className="min-w-0 divide-y divide-[var(--cliente-border)]">
          <section className={mobileStep("remetente") + "px-5 py-7 md:px-8 md:py-8"}>
            <h3 className="mb-4 text-xl font-bold text-slate-950">Número remetente</h3>
            <div className="grid gap-3 md:grid-cols-2">
              {channels.map((channel) => {
                const channelCapability = getChannelCapability(channel);
                const selected = channel.id === editor.channelId;
                const isUnavailable = channelCapability.kind === "unavailable";
                const Icon = channelCapability.kind === "meta_template" ? CheckCircle2 : channelCapability.kind === "freeform" ? MessageCircle : AlertTriangle;
                const tone = channelCapability.kind === "meta_template" ? "border-blue-500 bg-blue-50" : channelCapability.kind === "freeform" ? "border-emerald-400 bg-emerald-50" : "border-amber-300 bg-amber-50";
                return (
                  <button key={channel.id} type="button" onClick={() => onChooseChannel(channel)} disabled={isUnavailable} className={`rounded-2xl border p-4 text-left transition ${selected ? `${tone} ring-2 ring-offset-1 ${channelCapability.kind === "meta_template" ? "ring-blue-200" : "ring-emerald-100"}` : "border-slate-200 bg-white hover:border-slate-300"} ${isUnavailable ? "cursor-not-allowed opacity-60" : "hover:-translate-y-0.5"}`}>
                    <div className="flex items-start gap-3"><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${channelCapability.kind === "meta_template" ? "bg-blue-600 text-white" : channelCapability.kind === "freeform" ? "bg-emerald-500 text-white" : "bg-amber-100 text-amber-700"}`}><Icon className="h-5 w-5" /></span><div className="min-w-0"><div className="flex items-center gap-2"><p className="truncate text-sm font-extrabold text-slate-900">{channel.displayName || "WhatsApp"}</p>{selected ? <Check className="h-4 w-4 text-emerald-600" /> : null}</div><p className="mt-1 text-xs font-bold text-slate-600">{channelCapability.title}</p><p className="mt-1 text-xs leading-5 text-slate-500">{channelCapability.description}</p></div></div>
                  </button>
                );
              })}
            </div>
            {!channels.length ? <EmptyState title="Nenhum WhatsApp conectado" description="Conecte um número para criar a primeira campanha." /> : null}
            {capability.kind === "unavailable" && (
              <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
                {channelsHref
                  ? <Link className="inline-flex min-h-11 items-center font-semibold text-blue-800 underline" href={channelsHref} target="_blank" rel="noopener noreferrer">Abrir canais em outra aba</Link>
                  : <p>Peça à administração da empresa para verificar a conexão.</p>}
                <ClientActionButton tone="secondary" onClick={onRefreshChannels}>Atualizar números</ClientActionButton>
              </div>
            )}
            <div className={`mt-5 flex gap-3 rounded-2xl border p-4 ${capability.kind === "meta_template" ? "border-blue-200 bg-blue-50" : capability.kind === "freeform" ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${capability.kind === "meta_template" ? "bg-blue-600 text-white" : capability.kind === "freeform" ? "bg-emerald-500 text-white" : "bg-amber-100 text-amber-700"}`}>{capability.kind === "meta_template" ? <CheckCircle2 className="h-4 w-4" /> : capability.kind === "freeform" ? <MessageCircle className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}</span>
              <div><p className="text-sm font-extrabold text-slate-900">{capability.title}</p><p className="mt-1 text-sm leading-5 text-slate-600">{capability.description}</p></div>
            </div>
            <ChannelHealthNotice capability={capability} loading={loadingTemplates} error={templateError} templateCount={templates.length} />
          </section>

          <section className={mobileStep("publico") + "px-5 py-7 md:px-8 md:py-8"}>
            <h3 className="mb-4 text-xl font-bold text-slate-950">Público e agendamento</h3>
            <AudienceStep editor={editor} importing={importing} importSummary={importSummary} onImportFile={onImportFile} onChange={onChange} />
          </section>

          <section className={mobileStep("conteudo") + "px-5 py-7 md:px-8 md:py-8"}>
            <div className="mb-4"><h3 className="mt-1 text-xl font-extrabold text-slate-950">{official ? "Escolha um modelo aprovado" : "Escreva a mensagem que inicia a conversa"}</h3><p className="mt-1 text-sm text-slate-600">{official ? "Estes são os modelos aprovados para o número e a conta Meta selecionados." : "Este número conversa como WhatsApp comum: use uma mensagem direta e personalizada."}</p></div>
            <ContentStep editor={editor} official={official} templates={templates} templateMeta={templateMeta} templateError={templateError} loadingTemplates={loadingTemplates} onRefreshTemplates={onRefreshTemplates} uploading={uploading} uploadProgress={uploadProgress} onUpload={onUpload} onChange={onChange} />
          </section>

          <section className={mobileStep("revisao") + "bg-slate-50/80 px-5 py-7 md:px-8 md:py-8"}>
            <h3 className="text-xl font-bold text-slate-950">Revisar o disparo</h3>
            {editor.filters.importedAudience && <p className="mt-2 break-words text-sm text-[var(--cliente-card-text-soft)]">
              Lista selecionada · {editor.filters.importedAudience.label || "Lista importada"}
            </p>}
            {invalidSetup && <p className="mt-2 text-sm font-medium text-amber-900">{invalidSetup}</p>}
            <details className="mt-4 rounded-xl border border-[var(--cliente-border)] bg-white p-3 xl:hidden">
              <summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold">Ver prévia da mensagem</summary>
              <PhonePreview editor={editor} official={official} templatePreview={templatePreview} requiredHeaderMedia={requiredHeaderMedia} />
            </details>
            {preview && <PreflightResult preview={preview} />}
            {confirming && (
              <div className="mt-4 space-y-3 rounded-xl border border-[var(--cliente-border)] bg-white p-4" aria-label="Confirmar disparo">
                <p ref={confirmation} tabIndex={-1} className="text-sm font-semibold">
                  {editor.scheduledAt ? "Agendar para " + formatDate(editor.scheduledAt) : "Enviar agora"} · até {estimatedSend} contatos
                </p>
                <div className="flex flex-wrap gap-2">
                  <ClientActionButton tone="success" onClick={onDispatch} disabled={Boolean(working) || !readyToReview}>
                    {working === "send" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                    {editor.scheduledAt ? "Confirmar agendamento" : "Confirmar envio"}
                  </ClientActionButton>
                  <ClientActionButton tone="secondary" onClick={onCancelReview} disabled={Boolean(working)}>Voltar à revisão</ClientActionButton>
                </div>
              </div>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              <ClientActionButton tone="secondary" onClick={onSimulate} disabled={Boolean(working) || !readyToReview || !canManage}>
                {working === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />} Conferir público
              </ClientActionButton>
              <ClientActionButton tone="success" onClick={onReview} disabled={Boolean(working) || confirming || !reviewed || !estimatedSend || !readyToReview || !canManage}>
                <Send aria-hidden="true" className="h-4 w-4" /> {sendLabel}{reviewed ? " · " + estimatedSend : ""}
              </ClientActionButton>
            </div>
          </section>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--cliente-border)] p-4">
          {selectedStep > 0 && <ClientActionButton className="lg:hidden" tone="secondary" onClick={() => onStep(STEPS[selectedStep - 1].id)} disabled={Boolean(working)}>Anterior</ClientActionButton>}
          <ClientActionButton tone="secondary" onClick={onSave} disabled={Boolean(working) || !canManage}><Save className="h-4 w-4" /> Salvar rascunho</ClientActionButton>
          {selectedStep < STEPS.length - 1 && <ClientActionButton className="lg:hidden" tone="primary" onClick={() => onStep(STEPS[selectedStep + 1].id)} disabled={Boolean(working)}>Continuar</ClientActionButton>}
        </div>
      </PanelCard>
      <aside className="hidden xl:sticky xl:top-[86px] xl:block">
        <PhonePreview editor={editor} official={official} templatePreview={templatePreview} requiredHeaderMedia={requiredHeaderMedia} />
      </aside>
    </div>
  );
}

function ChannelHealthNotice({ capability, loading, error, templateCount }: { capability: ChannelCapability; loading: boolean; error: string; templateCount: number }) {
  if (capability.kind === "freeform") {
    return <div className="mt-3 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">Canal pronto para mensagem livre. A Cyprian aplica as proteções de envio antes de disparar.</div>;
  }
  if (capability.kind === "unavailable") {
    return <a href="/cliente/painel/configuracoes/canais" className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800">Corrigir conexão deste número <ChevronRight className="h-4 w-4" /></a>;
  }
  if (loading) {
    return <div className="mt-3 flex items-center gap-2 rounded-xl bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-800"><Loader2 className="h-4 w-4 animate-spin" /> Validando a conexão com a Meta e buscando os modelos aprovados…</div>;
  }
  if (error) {
    return <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3"><p className="text-sm font-bold text-rose-800">A Cyprian não conseguiu validar os modelos deste número.</p><p className="mt-1 text-xs leading-5 text-rose-700">{error}</p><a href="/cliente/painel/configuracoes/canais" className="mt-2 inline-flex text-sm font-bold text-blue-700 underline underline-offset-4">Corrigir conexão Meta</a></div>;
  }
  if (!templateCount) {
    return <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Este número está conectado, mas ainda não há modelos aprovados disponíveis para usar.</div>;
  }
  return <div className="mt-3 flex items-center gap-2 rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-800"><CheckCircle2 className="h-4 w-4" /> Conexão Meta validada: {templateCount} {templateCount === 1 ? "modelo aprovado disponível" : "modelos aprovados disponíveis"}.</div>;
}

function PreflightResult({ preview }: { preview: Preview }) {
  const { summary } = preview;
  const hasRecipients = summary.estimatedSend > 0;
  const protections = campaignAudienceExclusionRows(summary);
  const excluded = summary.selectedByLimit - summary.estimatedSend;
  return (
    <div className="mt-5 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 text-[var(--cliente-card-text)] sm:p-5">
      <div role="status">
        <p className="text-lg font-bold">{hasRecipients ? `${summary.estimatedSend} ${summary.estimatedSend === 1 ? "número pronto" : "números prontos"} para receber` : "Nenhum número pronto para receber"}</p>
        <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
          {summary.truncatedByLimit ? `Foram revisados ${summary.selectedByLimit} de ${summary.matchedFilters} cadastros pelo limite da campanha.` : `${summary.selectedByLimit} ${summary.selectedByLimit === 1 ? "cadastro revisado" : "cadastros revisados"}.`}
        {!hasRecipients && summary.missingConsent > 0 ? " Na etapa Público, importe a autorização de quem aceitou receber campanhas por WhatsApp." : null}
        {!hasRecipients && !summary.missingConsent ? " Revise os filtros ou os dados dos contatos." : null}
        </p>
      </div>
      {excluded > 0 ? (
        <details className="mt-3 border-t border-[var(--cliente-border)] pt-3">
          <summary className="cursor-pointer py-1 text-sm font-semibold">{excluded} {excluded === 1 ? "cadastro ficou de fora" : "cadastros ficaram de fora"}</summary>
          <ul className="mt-2 space-y-1 text-sm text-[var(--cliente-card-text-soft)]">
            {protections.map(({ label, value }) => <li key={label} className="flex justify-between gap-3"><span>{label}</span><span className="tabular-nums">{value}</span></li>)}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function SenderStep({ channels, selectedId, onSelect }: { channels: Channel[]; selectedId: string; onSelect: (channel: Channel) => void }) {
  return (
    <div>
      <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">Qual numero vai enviar?</h3>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">Cada disparo fica vinculado ao numero escolhido e preserva esse contexto nas respostas.</p>
      <div className="mt-5 grid gap-3 md:grid-cols-2">
        {channels.map((channel) => {
          const selected = channel.id === selectedId;
          const official = isOfficialChannel(channel);
          const ready = canSendFromChannel(channel);
          const agencyManaged = channel.source === "agency_env" || channel.metadata?.source === "agency_env";
          return (
            <button
              key={channel.id}
              type="button"
              onClick={() => onSelect(channel)}
              className={`relative overflow-hidden rounded-[18px] border p-4 text-left transition hover:-translate-y-0.5 ${
                selected ? "border-emerald-500 bg-emerald-500/8 shadow-sm" : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]"
              }`}
            >
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-white"><MessageCircle className="h-5 w-5" /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="truncate text-sm font-bold text-[var(--cliente-card-text)]">{channel.displayName || "WhatsApp"}</p>
                    {selected ? <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white"><Check className="h-3 w-3" /></span> : null}
                  </div>
                  <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{channel.phoneNumber || "Numero conectado"}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <StateBadge label={official ? "API oficial" : "WhatsApp normal"} tone={official ? "info" : "success"} />
                    {agencyManaged ? <StateBadge label="Conta Cyprian" tone="neutral" /> : null}
                    <StateBadge label={ready ? "pronto" : "revisar conexao"} tone={ready ? "success" : "warning"} />
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
      {!channels.length ? <EmptyState title="Nenhum WhatsApp conectado" description="Conecte um numero em Configuracoes > Canais antes de criar o disparo." /> : null}
    </div>
  );
}

function AudienceStep({
  editor,
  importing,
  importSummary,
  onImportFile,
  onChange,
}: {
  editor: Campaign;
  importing: boolean;
  importSummary: AudienceImportSummary | null;
  onImportFile: (file: File) => void;
  onChange: (patch: Partial<Campaign>) => void;
}) {
  const scheduleField = (
    <div className="mt-5 max-w-xs">
      <Field label="Data e hora do envio" hint="Deixe em branco para enviar agora. O horário segue o fuso deste aparelho.">
        <input type="datetime-local" value={formatDateTimeLocal(editor.scheduledAt)} onChange={(event) => {
          const date = new Date(event.target.value);
          onChange({ scheduledAt: Number.isFinite(date.getTime()) ? date.toISOString() : null });
        }} className="client-input" />
      </Field>
    </div>
  );
  if (editor.recovery) return (
    <div>
      <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">Falhas do envio original</h3>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">A simulação verifica novamente a falha, o telefone, o consentimento e o intervalo entre envios.</p>
      {scheduleField}
    </div>
  );
  const changeFilter = (key: "stageIds" | "ownerIds" | "sources" | "tags" | "heat", value: string) =>
    onChange({ filters: { ...editor.filters, [key]: splitList(value) } });
  const journeys: Array<{ id: AudienceBehavior; label: string; description: string; days: number }> = [
    { id: "no_response", label: "Reativar sem resposta", description: "Recebeu contato e nao respondeu", days: 3 },
    { id: "proposal_stalled", label: "Proposta parada", description: "Negociacao sem atividade recente", days: 3 },
    { id: "inactive", label: "Base inativa", description: "Sem conversa ou atividade", days: 30 },
    { id: "new_inbound", label: "Entradas recentes", description: "Chamaram nos ultimos dias", days: 7 },
    { id: "all", label: "Base filtrada", description: "Usa apenas os filtros abaixo", days: 3 },
  ];
  const selectJourney = (journey: (typeof journeys)[number]) =>
    onChange({
      filters: {
        ...editor.filters,
        behavior: journey.id,
        behaviorWindowDays: journey.days,
      },
    });
  return (
    <div>
      <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">Quem deve receber?</h3>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">Escolha o público. A revisão inclui apenas números autorizados a receber campanhas por WhatsApp.</p>

      {editor.filters.importedAudience && (
        <div className="mt-4 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4" aria-label="Lista selecionada" role="region">
          <p className="text-xs font-semibold text-[var(--cliente-card-text-soft)]">Lista selecionada</p>
          <p className="mt-0.5 break-words text-sm font-bold text-[var(--cliente-card-text)]">{editor.filters.importedAudience.label || "Lista importada"}</p>
          <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">Os filtros abaixo refinam esta lista.</p>
          <button type="button" disabled={importing}
            onClick={() => onChange({ filters: { ...editor.filters, importedAudience: null } })}
            className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-card-text)] underline underline-offset-4">
            Usar a base do CRM
          </button>
        </div>
      )}
      <div className="mt-5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-black text-[var(--cliente-card-text)]">Jornada de publico</p>
          <span className="text-xs font-semibold text-[var(--cliente-card-text-soft)]">Sugestões prontas</span>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {journeys.map((journey) => {
            const active = editor.filters.behavior === journey.id;
            return (
              <button
                key={journey.id}
                type="button"
                onClick={() => selectJourney(journey)}
                className={`rounded-[16px] border p-3 text-left transition ${active ? "border-[var(--cliente-primary)] bg-blue-500/8 shadow-sm" : "border-[var(--cliente-border)] bg-white hover:border-blue-300"}`}
              >
                <p className="text-xs font-black text-[var(--cliente-card-text)]">{journey.label}</p>
                <p className="mt-1 text-[11px] leading-4 text-[var(--cliente-card-text-soft)]">{journey.description}</p>
              </button>
            );
          })}
        </div>
        {editor.filters.behavior !== "all" ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-[16px] border border-blue-200 bg-blue-500/6 p-3">
            <div className="min-w-0"><p className="text-sm font-semibold text-[var(--cliente-card-text)]">Há quanto tempo?</p><p className="mt-0.5 text-xs text-[var(--cliente-card-text-soft)]">Defina quando alguém entra neste público.</p></div>
            <div className="flex items-center gap-1.5">
              {[3, 7, 14, 30].map((days) => (
                <button key={days} type="button" onClick={() => onChange({ filters: { ...editor.filters, behaviorWindowDays: days } })} className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${editor.filters.behaviorWindowDays === days ? "bg-[var(--cliente-primary)] text-white" : "bg-white text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"}`}>{days}d</button>
              ))}
            </div>
            <input
              id="audience-window-days"
              type="number"
              min={editor.filters.behavior === "no_response" ? 3 : 1}
              max={365}
              value={editor.filters.behaviorWindowDays}
              onChange={(event) => onChange({ filters: { ...editor.filters, behaviorWindowDays: Math.max(editor.filters.behavior === "no_response" ? 3 : 1, Math.min(365, Number(event.target.value) || 1)) } })}
              className="client-input w-24 text-center"
            />
            <span className="text-xs text-[var(--cliente-card-text-soft)]">dias. Reativação respeita pelo menos 72h entre campanhas para o mesmo contato.</span>
          </div>
        ) : null}
      </div>

      <details className="mt-5 rounded-[18px] border border-[var(--cliente-border)] bg-white p-4">
        <summary className="cursor-pointer list-none text-sm font-bold text-[var(--cliente-card-text)]">Tenho uma lista pronta ou quero refinar este público <span className="ml-1 text-xs font-normal text-[var(--cliente-card-text-soft)]">opcional</span></summary>
        <div className="mt-4 rounded-[18px] border border-dashed border-emerald-300 bg-emerald-500/8 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-bold text-[var(--cliente-card-text)]">Importar contatos</p>
              <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Use Excel, CSV ou TXT. Na coluna <code>consent_whatsapp</code>, escreva <strong>sim</strong> para quem autorizou campanhas e <strong>não</strong> para quem recusou. Uma lista só de números atualiza o CRM sem registrar autorizações.</p>
              <a className="mt-2 inline-block text-xs font-semibold text-[var(--cliente-card-text)] underline underline-offset-4"
                href="data:text/csv;charset=utf-8,nome%3Btelefone%3Bconsent_whatsapp%0D%0A" download="cyprian-contatos.csv">Baixar planilha modelo</a>
            </div>
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-white"><FileText className="h-4 w-4" />{importing ? "Lendo lista..." : "Escolher lista"}<input type="file" accept=".csv,.txt,.xls,.xlsx,text/csv,text/plain,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" disabled={importing} onChange={(event) => { const file = event.target.files?.[0]; if (file) onImportFile(file); event.currentTarget.value = ""; }} /></label>
          </div>
          {importSummary ? <div className="mt-3 grid gap-2 sm:grid-cols-4"><ImportStat label="Linhas processadas" value={importSummary.processed} /><ImportStat label="Novos" value={importSummary.created} /><ImportStat label="Atualizados" value={importSummary.updated} /><ImportStat label="Ignorados" value={importSummary.skipped + importSummary.errors} danger={importSummary.errors > 0} /></div> : null}
          {importSummary && !!importSummary.whatsAppOptOutsRecorded ? (
            <p role="status" className="mt-3 text-sm text-[var(--cliente-card-text)]">
              {importSummary.whatsAppOptOutsRecorded === 1 ? "1 número bloqueado para campanhas." : `${importSummary.whatsAppOptOutsRecorded} números bloqueados para campanhas.`}
            </p>
          ) : null}
        </div>
        <div className="mt-4 rounded-2xl bg-[var(--cliente-surface-muted)] p-4">
          <p className="text-sm font-bold text-[var(--cliente-card-text)]">Limitar esta campanha</p>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Comece com uma quantidade menor para acompanhar a resposta.</p>
          <div className="mt-3 flex items-center gap-3"><input type="range" min={1} max={500} step={1} value={editor.maxRecipients} onChange={(event) => onChange({ maxRecipients: Number(event.target.value) })} className="w-40 accent-[var(--cliente-primary)]" /><input type="number" min={1} max={500} value={editor.maxRecipients} onChange={(event) => onChange({ maxRecipients: Math.max(1, Math.min(500, Number(event.target.value))) })} className="client-input w-20 text-center" /></div>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field label="Temperatura" hint="Ex.: quente, morno"><input value={editor.filters.heat.join(", ")} onChange={(event) => changeFilter("heat", event.target.value)} className="client-input" placeholder="quente, morno" /></Field>
          <Field label="Etiquetas" hint="Separe por vírgula"><input value={editor.filters.tags.join(", ")} onChange={(event) => changeFilter("tags", event.target.value)} className="client-input" placeholder="cliente, proposta enviada" /></Field>
          <Field label="Origem" hint="Meta, Google, indicação..."><input value={editor.filters.sources.join(", ")} onChange={(event) => changeFilter("sources", event.target.value)} className="client-input" placeholder="instagram, google_ads" /></Field>
          <Field label="Etapa do funil" hint="Ex.: novo_lead, proposta"><input value={editor.filters.stageIds.join(", ")} onChange={(event) => changeFilter("stageIds", event.target.value)} className="client-input" placeholder="novo_lead, proposta" /></Field>
          <Field label="Ritmo de envio" hint="Contatos por minuto"><input type="number" min={1} max={120} value={editor.sendRatePerMinute} onChange={(event) => onChange({ sendRatePerMinute: Math.max(1, Math.min(120, Number(event.target.value))) })} className="client-input" /></Field>
        </div>
      </details>
      {scheduleField}
      <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">O total de pessoas aptas é confirmado antes do envio. A Cyprian já protege contatos que não podem receber esta campanha.</p>
    </div>
  );
}

function flowNodeTone(type: AutomationFlowNodeType) {
  if (type === "send") return "border-emerald-300 bg-emerald-50 text-emerald-900";
  if (type === "condition") return "border-amber-300 bg-amber-50 text-amber-900";
  if (type === "ai") return "border-violet-300 bg-violet-50 text-violet-900";
  if (type === "media") return "border-sky-300 bg-sky-50 text-sky-900";
  if (type === "meeting") return "border-blue-300 bg-blue-50 text-blue-900";
  if (type === "human") return "border-rose-300 bg-rose-50 text-rose-900";
  return "border-slate-300 bg-slate-50 text-slate-900";
}

function flowNodeIcon(type: AutomationFlowNodeType) {
  if (type === "send") return Send;
  if (type === "condition") return GitBranch;
  if (type === "ai") return Wand2;
  if (type === "media") return ImageIcon;
  if (type === "meeting") return Clock3;
  if (type === "human") return Users;
  return CheckCircle2;
}

function flowNodeLabel(type: AutomationFlowNodeType) {
  if (type === "send") return "Mensagem";
  if (type === "condition") return "Condicao";
  if (type === "ai") return "IA";
  if (type === "media") return "Arquivo";
  if (type === "meeting") return "Reuniao";
  if (type === "human") return "Humano";
  return "Fim";
}

function FlowBuilder({ flow, onChange }: { flow: AutomationFlow; onChange: (flow: AutomationFlow) => void }) {
  const updateFlow = (patch: Partial<AutomationFlow>) => onChange({ ...flow, ...patch, enabled: true });
  const updateNode = (nodeId: string, patch: Partial<AutomationFlowNode>) =>
    updateFlow({
      nodes: flow.nodes.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)),
    });
  const addNode = (type: AutomationFlowNodeType) => {
    let suffix = flow.nodes.length + 1;
    while (flow.nodes.some((node) => node.id === `${type}_${suffix}`)) suffix += 1;
    const id = `${type}_${suffix}`;
    const last = flow.nodes[flow.nodes.length - 1];
    const nextNode: AutomationFlowNode = {
      id,
      type,
      label: flowNodeLabel(type),
      description:
        type === "condition"
          ? "Defina o que o lead precisa responder para seguir por este caminho."
          : type === "media"
            ? "Arquivo, exemplo, video ou documento que a IA pode usar na conversa."
            : type === "human"
              ? "Ponto em que a IA para de responder e avisa o time."
              : "Proximo passo do fluxo.",
      x: Math.min(930, (last?.x || 24) + 210),
      y: last?.y || 42,
    };
    updateFlow({
      nodes: [...flow.nodes, nextNode],
      edges: last ? [...flow.edges, { id: `edge_${last.id}_${id}`, from: last.id, to: id, label: "proximo" }] : flow.edges,
    });
  };
  const removeNode = (nodeId: string) => {
    if (flow.nodes.length <= 1) return;
    updateFlow({
      nodes: flow.nodes.filter((node) => node.id !== nodeId),
      edges: flow.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
    });
  };
  const addEdgeFrom = (from: string, to: string) => {
    if (!from || !to || from === to || flow.edges.some((edge) => edge.from === from && edge.to === to)) return;
    let suffix = flow.edges.length + 1;
    while (flow.edges.some((edge) => edge.id === `edge_${from}_${to}_${suffix}`)) suffix += 1;
    updateFlow({ edges: [...flow.edges, { id: `edge_${from}_${to}_${suffix}`, from, to, label: "regra" }] });
  };
  const nodeById = new Map(flow.nodes.map((node) => [node.id, node]));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">Fluxo visual do disparo</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--cliente-card-text-soft)]">
            Desenhe o caminho que a IA deve seguir depois do envio: resposta do lead, material enviado, qualificacao, reuniao e handoff.
          </p>
        </div>
        <StateBadge label="arraste os blocos" tone="info" />
      </div>

      <Field label="Objetivo do fluxo" hint="A IA usa isso como norte quando o lead responder.">
        <textarea
          value={flow.objective}
          onChange={(event) => updateFlow({ objective: event.target.value })}
          className="client-input min-h-20 resize-y"
          placeholder="Levar o lead ate uma reuniao qualificada ou venda assistida."
        />
      </Field>

      <div className="grid gap-3 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 md:grid-cols-2">
        <button
          type="button"
          onClick={() => onChange(createDiagnosticAutomationFlow())}
          className="rounded-[16px] border border-emerald-200 bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-300"
        >
          <p className="text-sm font-black text-[var(--cliente-card-text)]">Modelo: diagnostico e reuniao</p>
          <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Bom para prospeccao, exemplo de LP, consultoria e qualificacao antes da proposta.</p>
        </button>
        <button
          type="button"
          onClick={() => onChange(createDirectSalesAutomationFlow())}
          className="rounded-[16px] border border-blue-200 bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-blue-300"
        >
          <p className="text-sm font-black text-[var(--cliente-card-text)]">Modelo: venda direta</p>
          <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">Bom quando a resposta ja indica interesse, preco, proposta ou contratacao.</p>
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {(["condition", "ai", "media", "meeting", "human", "end"] as AutomationFlowNodeType[]).map((type) => {
          const Icon = flowNodeIcon(type);
          return (
            <button
              key={type}
              type="button"
              onClick={() => addNode(type)}
              className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-white px-3 py-2 text-xs font-black text-[var(--cliente-card-text)] shadow-sm transition hover:-translate-y-0.5"
            >
              <Icon className="h-3.5 w-3.5" />
              Adicionar {flowNodeLabel(type)}
            </button>
          );
        })}
      </div>

      <div className="relative h-[520px] overflow-auto rounded-[24px] border border-[var(--cliente-border)] bg-[linear-gradient(#e8eef7_1px,transparent_1px),linear-gradient(90deg,#e8eef7_1px,transparent_1px)] bg-[size:28px_28px] p-4">
        <div className="relative h-[470px] min-w-[1120px]">
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <defs>
              <marker id="flow-arrow" markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4">
                <path d="M0,0 L8,4 L0,8 z" fill="#2563eb" />
              </marker>
            </defs>
            {flow.edges.map((edge) => {
              const from = nodeById.get(edge.from);
              const to = nodeById.get(edge.to);
              if (!from || !to) return null;
              const x1 = from.x + 210;
              const y1 = from.y + 58;
              const x2 = to.x;
              const y2 = to.y + 58;
              const mid = Math.max(x1 + 30, (x1 + x2) / 2);
              return (
                <g key={edge.id}>
                  <path
                    d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    markerEnd="url(#flow-arrow)"
                    stroke="#2563eb"
                    strokeWidth="2.5"
                  />
                  {edge.label ? (
                    <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8} fill="#1d4ed8" fontSize="11" fontWeight="800">
                      {edge.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>

          {flow.nodes.map((node) => {
            const Icon = flowNodeIcon(node.type);
            return (
              <div
                key={node.id}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", node.id);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  const from = event.dataTransfer.getData("text/plain");
                  addEdgeFrom(from, node.id);
                }}
                onDragEnd={(event) => {
                  const board = event.currentTarget.parentElement?.getBoundingClientRect();
                  if (!board) return;
                  const x = Math.max(8, Math.min(980, event.clientX - board.left - 105));
                  const y = Math.max(8, Math.min(360, event.clientY - board.top - 34));
                  updateNode(node.id, { x, y });
                }}
                style={{ left: node.x, top: node.y }}
                className={`absolute w-[230px] rounded-[20px] border p-3 shadow-sm ${flowNodeTone(node.type)}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/75">
                      <Icon className="h-4 w-4" />
                    </span>
                    <input
                      value={node.label}
                      onChange={(event) => updateNode(node.id, { label: event.target.value })}
                      className="min-w-0 flex-1 border-0 bg-transparent text-sm font-black outline-none"
                    />
                  </div>
                  <button type="button" onClick={() => removeNode(node.id)} className="rounded-full bg-white/70 p-1 text-rose-600">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  value={node.description}
                  onChange={(event) => updateNode(node.id, { description: event.target.value })}
                  className="mt-2 h-16 w-full resize-none rounded-[14px] border border-white/80 bg-white/70 p-2 text-xs leading-5 outline-none"
                />
                <textarea
                  value={node.condition || node.message || node.nextAction || ""}
                  onChange={(event) =>
                    updateNode(
                      node.id,
                      node.type === "condition" || node.type === "human"
                        ? { condition: event.target.value }
                        : node.type === "send" || node.type === "media"
                          ? { message: event.target.value }
                          : { nextAction: event.target.value }
                    )
                  }
                  className="mt-2 h-16 w-full resize-none rounded-[14px] border border-white/80 bg-white/80 p-2 text-xs leading-5 outline-none"
                  placeholder="Regra, mensagem ou acao..."
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-[18px] border border-violet-200 bg-violet-500/8 p-4">
        <p className="text-sm font-black text-[var(--cliente-card-text)]">Como a IA vai usar isso</p>
        <p className="mt-1 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
          Quando o lead responder, a Cyprian le este fluxo junto com a campanha. Os blocos viram orientacao pratica para decidir resposta, material,
          proximo passo, reuniao ou handoff humano.
        </p>
      </div>
    </div>
  );
}

function ContentStep({
  editor,
  official,
  templates,
  templateMeta,
  templateError,
  loadingTemplates,
  onRefreshTemplates,
  uploading,
  uploadProgress,
  onUpload,
  onChange,
}: {
  editor: Campaign;
  official: boolean;
  templates: WhatsAppTemplate[];
  templateMeta: TemplateMeta | null;
  templateError: string;
  loadingTemplates: boolean;
  onRefreshTemplates: () => void;
  uploading: boolean;
  uploadProgress: number | null;
  onUpload: (file: File) => void;
  onChange: (patch: Partial<Campaign>) => void;
}) {
  const [templateSearch, setTemplateSearch] = useState("");
  const selectedTemplate = templates.find(
    (template) => template.name === editor.templateName && template.language === editor.languageCode
  );
  const selectedVariableCount = getTemplateVariableCount(selectedTemplate);
  const selectedPreview = renderTemplateBodyPreview(selectedTemplate, editor.bodyParams);
  const requiredHeaderMedia = getTemplateHeaderMediaType(selectedTemplate);
  const selectedHeader = getTemplateHeaderText(selectedTemplate);
  const selectedFooter = getTemplateFooter(selectedTemplate);
  const selectedButtons = getTemplateButtons(selectedTemplate);
  const variableIndexes = getTemplateVariableIndexes(selectedTemplate);
  const matchingTemplates = templates
    .filter((template) => {
      const searchable = `${template.name} ${template.language} ${template.category} ${getTemplateBody(template)}`.toLowerCase();
      return searchable.includes(templateSearch.trim().toLowerCase());
    })
    .slice(0, 24);

  function selectTemplate(nextTemplate: WhatsAppTemplate) {
    const variableCount = getTemplateVariableCount(nextTemplate);
    onChange({
      templateName: nextTemplate.name,
      languageCode: nextTemplate.language || "pt_BR",
      deliveryMode: "template",
      bodyParams: buildDefaultBodyParams(variableCount, editor.bodyParams),
      headerMedia:
        editor.headerMedia && getTemplateHeaderMediaType(nextTemplate) && editor.headerMedia.type !== getTemplateHeaderMediaType(nextTemplate)
          ? null
          : editor.headerMedia,
    });
  }

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">O que sera enviado?</h3>
          <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
            {official
              ? "A API oficial exige um template aprovado pela Meta para iniciar conversas."
              : "WhatsApp normal permite mensagem livre, personalizada e com midia dentro de uma cadencia responsavel."}
          </p>
        </div>
        <StateBadge label={official ? "template Meta" : "texto livre"} tone={official ? "info" : "success"} />
      </div>
      <div className="mt-5">
        {official ? (
          <div className="space-y-4">
            <div className="rounded-[18px] border border-blue-200 bg-blue-500/8 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-[var(--cliente-card-text)]">
                    {loadingTemplates ? "Consultando templates na Meta..." : "Templates Meta do remetente"}
                  </p>
                  <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                    {templateMeta?.channel?.displayName || "Numero API oficial"}{" "}
                    {templateMeta?.channel?.phoneNumber ? `- ${templateMeta.channel.phoneNumber}` : ""}
                  </p>
                </div>
                <StateBadge
                  label={loadingTemplates ? "carregando" : `${templates.length} aprovados`}
                  tone={templates.length ? "success" : "info"}
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-blue-200/70 pt-3">
                <p className="text-xs text-[var(--cliente-card-text-soft)]">Catálogo lido diretamente do WABA deste número.</p>
                <button
                  type="button"
                  onClick={onRefreshTemplates}
                  disabled={loadingTemplates}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 transition hover:text-blue-900 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingTemplates ? "animate-spin" : ""}`} />
                  Atualizar modelos
                </button>
              </div>
              {templateError ? (
                <div className="mt-3 rounded-[14px] border border-rose-300/40 bg-white/75 px-3 py-2 text-xs font-semibold text-rose-700">
                  <p>{templateError}</p>
                  <a href="/cliente/painel/configuracoes/canais" className="mt-2 inline-flex text-blue-700 underline underline-offset-4">
                    Corrigir canal agora
                  </a>
                </div>
              ) : null}
              {!loadingTemplates && !templateError && !templates.length ? (
                <p className="mt-3 rounded-[14px] border border-amber-300/40 bg-white/70 px-3 py-2 text-xs font-semibold text-amber-700">
                  Nenhum template aprovado apareceu para este numero. O template precisa estar aprovado no mesmo WABA do remetente selecionado.
                </p>
              ) : null}
            </div>

            <div className="space-y-4">
              <div>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-[var(--cliente-card-text)]">Escolha o modelo</p>
                    <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Apenas modelos aprovados aparecem aqui.</p>
                  </div>
                  <span className="text-xs font-semibold text-[var(--cliente-card-text-soft)]">{templates.length} disponíveis</span>
                </div>
                <label className="relative mt-3 block">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--cliente-card-text-soft)]" />
                  <input value={templateSearch} onChange={(event) => setTemplateSearch(event.target.value)} className="client-input pl-10" placeholder="Buscar por nome, idioma ou texto do modelo" disabled={loadingTemplates} />
                </label>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {matchingTemplates.map((template) => {
                    const active = template.name === editor.templateName && template.language === editor.languageCode;
                    const body = getTemplateBody(template);
                    const media = getTemplateHeaderMediaType(template);
                    return (
                      <button key={`${template.name}_${template.language}`} type="button" onClick={() => selectTemplate(template)} className={`rounded-[16px] border p-3 text-left transition ${active ? "border-[var(--cliente-primary)] bg-[var(--cliente-primary-soft)] shadow-sm" : "border-[var(--cliente-border)] bg-white hover:border-blue-300 hover:bg-blue-50/40"}`}>
                        <div className="flex items-start justify-between gap-2">
                          <p className="line-clamp-1 text-sm font-bold text-[var(--cliente-card-text)]">{template.name}</p>
                          {active ? <Check className="h-4 w-4 shrink-0 text-[var(--cliente-primary)]" /> : null}
                        </div>
                        <p className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">{template.category} · {template.language}</p>
                        <p className="mt-2 line-clamp-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{body || "Modelo sem texto no corpo"}</p>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-bold text-[var(--cliente-card-text-soft)]">
                          {getTemplateVariableCount(template) ? <span className="rounded-full bg-[var(--cliente-surface-muted)] px-2 py-1">{getTemplateVariableCount(template)} variável(is)</span> : null}
                          {media ? <span className="rounded-full bg-amber-100 px-2 py-1 text-amber-800">exige {media}</span> : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {!loadingTemplates && templateSearch && !matchingTemplates.length ? <p className="mt-3 text-sm text-[var(--cliente-card-text-soft)]">Nenhum modelo aprovado corresponde à busca.</p> : null}
                {!loadingTemplates && matchingTemplates.length === 24 ? <p className="mt-3 text-xs text-[var(--cliente-card-text-soft)]">Mostrando os primeiros 24 resultados. Refine a busca para encontrar outro modelo.</p> : null}
              </div>
              {selectedTemplate ? (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-3"><p className="text-xs font-bold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Modelo selecionado</p><p className="mt-1 text-sm font-semibold text-[var(--cliente-card-text)]">{selectedTemplate.name}</p></div>
                  <div className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-3"><p className="text-xs font-bold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Idioma aprovado</p><p className="mt-1 text-sm font-semibold text-[var(--cliente-card-text)]">{selectedTemplate.language}</p></div>
                </div>
              ) : null}
              {selectedVariableCount ? (
                <div className="rounded-[18px] border border-[var(--cliente-border)] bg-white p-4">
                  <p className="text-sm font-bold text-[var(--cliente-card-text)]">Personalize a mensagem</p>
                  <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Cada campo substitui a variável correspondente no modelo escolhido.</p>
                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    {variableIndexes.map((variableIndex) => (
                      <Field key={variableIndex} label={`Variável {{${variableIndex}}}`} hint="Use dados do contato, como {nome}">
                        <input value={editor.bodyParams[variableIndex - 1] || ""} onChange={(event) => { const next = buildDefaultBodyParams(selectedVariableCount, editor.bodyParams); next[variableIndex - 1] = event.target.value; onChange({ bodyParams: next }); }} className="client-input" placeholder={variableIndex === 1 ? "{nome}" : "Valor da variável"} />
                      </Field>
                    ))}
                  </div>
                </div>
              ) : null}
              {selectedTemplate ? (
                <div className="md:col-span-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Prévia do modelo aprovado</p>
                    <StateBadge label={selectedTemplate.category.toLowerCase()} tone="info" />
                  </div>
                  {selectedHeader ? <p className="mt-3 text-sm font-bold text-[var(--cliente-card-text)]">{selectedHeader}</p> : null}
                  {selectedPreview ? <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[var(--cliente-card-text)]">{selectedPreview}</p> : <p className="mt-2 text-sm text-[var(--cliente-card-text-soft)]">Este modelo não possui texto no corpo.</p>}
                  {selectedFooter ? <p className="mt-3 text-xs text-[var(--cliente-card-text-soft)]">{selectedFooter}</p> : null}
                  {selectedButtons.length ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {selectedButtons.map((button) => <span key={button} className="rounded-full border border-blue-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700">{button}</span>)}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {requiredHeaderMedia ? (
                <div className="md:col-span-2 rounded-[18px] border border-amber-300/50 bg-amber-500/10 p-4">
                  <p className="text-sm font-bold text-amber-800">
                    Este template exige {requiredHeaderMedia === "image" ? "imagem" : requiredHeaderMedia === "video" ? "video" : "documento"} no cabecalho.
                  </p>
                  <p className="mt-1 text-sm text-amber-800/80">
                    A midia usada para aprovar o modelo na Meta nao e enviada automaticamente. Anexe aqui a midia real deste disparo.
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-[18px] border border-emerald-300/40 bg-emerald-500/8 p-4">
              <p className="text-sm font-bold text-emerald-800">WhatsApp normal conectado</p>
              <p className="mt-1 text-sm text-emerald-800/80">
                Este canal envia como uma conversa comum: escreva qualquer mensagem, use variaveis e anexe imagem, video ou documento se quiser.
              </p>
            </div>
            <Field label="Mensagem livre" hint="Use {nome}, {empresa}, {telefone}, {stage} e {origem}.">
              <textarea
                value={editor.messageTemplate}
                onChange={(event) => onChange({ messageTemplate: event.target.value, deliveryMode: "text" })}
                className="client-input min-h-52 resize-y text-[15px] leading-6"
                placeholder={"Oi, {nome}! Tudo bem?\n\nVi que seu escritorio pode ganhar mais presenca no Google com uma landing page simples e direta para WhatsApp.\n\nPosso te mostrar um exemplo?"}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-4">
              {["{nome}", "{empresa}", "{telefone}", "{origem}"].map((token) => (
                <button
                  key={token}
                  type="button"
                  onClick={() => onChange({ messageTemplate: `${editor.messageTemplate}${editor.messageTemplate.endsWith(" ") || !editor.messageTemplate ? "" : " "}${token}`, deliveryMode: "text" })}
                  className="rounded-[14px] border border-[var(--cliente-border)] bg-white px-3 py-2 text-xs font-bold text-[var(--cliente-card-text)] transition hover:border-emerald-300 hover:bg-emerald-50"
                >
                  Inserir {token}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {editor.headerMedia ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-emerald-300/40 bg-emerald-500/8 p-4">
          <div className="flex min-w-0 items-center gap-3">
            {editor.headerMedia.type === "image" ? <ImageIcon className="h-5 w-5 text-emerald-600" /> : editor.headerMedia.type === "video" ? <Video className="h-5 w-5 text-emerald-600" /> : <FileText className="h-5 w-5 text-emerald-600" />}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[var(--cliente-card-text)]">{editor.headerMedia.filename || "Arquivo anexado"}</p>
              <p className="text-xs text-[var(--cliente-card-text-soft)]">{official ? "Cabecalho do template" : "Enviado com a mensagem"}</p>
            </div>
          </div>
          <button type="button" onClick={() => onChange({ headerMedia: null })} className="text-sm font-semibold text-rose-600">Remover</button>
        </div>
      ) : (
        <label className="mt-4 flex cursor-pointer items-center justify-center gap-3 rounded-[18px] border border-dashed border-[var(--cliente-border-strong)] bg-[var(--cliente-surface-muted)] px-4 py-7 text-center transition hover:bg-[var(--cliente-surface-hover)]">
          {uploading ? <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-primary)]" /> : <ImageIcon className="h-5 w-5 text-[var(--cliente-primary)]" />}
          <span>
            <span className="block text-sm font-semibold text-[var(--cliente-card-text)]">{uploading ? "Enviando arquivo..." : "Adicionar imagem, video ou documento"}</span>
            <span className="mt-1 block text-xs text-[var(--cliente-card-text-soft)]">
              {uploading && uploadProgress !== null
                ? `${uploadProgress}% enviado pelo servidor seguro da Cyprian.`
                : "Upload seguro. Imagens ate 12 MB, videos ate 64 MB e documentos ate 24 MB."}
            </span>
          </span>
          <input
            type="file"
            accept="image/*,video/*,.pdf,.doc,.docx,.txt"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onUpload(file);
              event.currentTarget.value = "";
            }}
          />
        </label>
      )}
      <AiFollowupEditor editor={editor} onChange={onChange} />
    </div>
  );
}

function AiFollowupEditor({ editor, onChange }: { editor: Campaign; onChange: (patch: Partial<Campaign>) => void }) {
  const update = (patch: Partial<Campaign["aiFollowup"]>) =>
    onChange({ aiFollowup: { ...editor.aiFollowup, ...patch } });

  return (
    <details className="mt-5 rounded-[22px] border border-violet-200 bg-violet-500/8 p-4 md:p-5">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-base font-extrabold text-[var(--cliente-card-text)]">O que acontece quando alguém responder?</p>
          <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
            Opcional: prepare a Cyprian para continuar a conversa comercial.
          </p>
        </div>
        <StateBadge label="configurar IA" tone="info" />
      </summary>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Field label="Oferta principal" hint="Ex.: Landing page para advogados">
          <input
            value={editor.aiFollowup.offerName}
            onChange={(event) => update({ offerName: event.target.value })}
            className="client-input"
            placeholder="Landing page para advogados"
          />
        </Field>
        <Field label="Link que a IA pode enviar" hint="Exemplo, portfolio, proposta ou material">
          <input
            value={editor.aiFollowup.exampleUrl}
            onChange={(event) => update({ exampleUrl: event.target.value })}
            className="client-input"
            placeholder="https://cyprian.company/portfolio/advogado3"
          />
        </Field>
        <Field label="Nome do material" hint="Como a IA deve chamar o link">
          <input
            value={editor.aiFollowup.exampleLabel}
            onChange={(event) => update({ exampleLabel: event.target.value })}
            className="client-input"
            placeholder="Exemplo de landing page"
          />
        </Field>
        <Field label="Gatilhos de resposta" hint="Separe por virgula">
          <input
            value={editor.aiFollowup.responseTriggers.join(", ")}
            onChange={(event) => update({ responseTriggers: splitList(event.target.value) })}
            className="client-input"
            placeholder="quero ver, manda exemplo, como fica"
          />
        </Field>
        <div className="md:col-span-2">
          <Field label="Promessa da oferta" hint="A leitura que a IA deve usar em uma frase">
            <textarea
              value={editor.aiFollowup.offerSummary}
              onChange={(event) => update({ offerSummary: event.target.value })}
              className="client-input min-h-24 resize-y"
              placeholder="Criar uma LP objetiva para captar interessados no Google e levar direto para WhatsApp."
            />
          </Field>
        </div>
        <div className="md:col-span-2">
          <Field label="Proximo passo da IA" hint="O que fazer depois que o lead demonstrar interesse">
            <textarea
              value={editor.aiFollowup.nextStep}
              onChange={(event) => update({ nextStep: event.target.value })}
              className="client-input min-h-24 resize-y"
              placeholder="Enviar o exemplo, explicar o valor e oferecer diagnostico ou reuniao qualificada."
            />
          </Field>
        </div>
        <Field label="Quando chamar humano" hint="Regra simples de handoff">
          <textarea
            value={editor.aiFollowup.handoffRule}
            onChange={(event) => update({ handoffRule: event.target.value })}
            className="client-input min-h-24 resize-y"
            placeholder="Quando pedir proposta, preco fechado, contrato ou atendimento humano."
          />
        </Field>
        <Field label="Observacoes para a IA" hint="Objecoes, tom e detalhes importantes">
          <textarea
            value={editor.aiFollowup.notes}
            onChange={(event) => update({ notes: event.target.value })}
            className="client-input min-h-24 resize-y"
            placeholder="Ser direto, nao prometer resultado garantido e focar em captacao pelo Google."
          />
        </Field>
      </div>
    </details>
  );
}

function ReviewStep({ editor, channel, preview, riskLevel }: { editor: Campaign; channel: Channel | null; preview: Preview | null; riskLevel: string }) {
  const checks = [
    { label: "Numero remetente", value: channel?.displayName || "Nao escolhido", done: Boolean(channel) },
    { label: "Jornada", value: audienceBehaviorLabel(editor.filters), done: true },
    ...(editor.filters.importedAudience ? [{ label: "Lista selecionada", value: editor.filters.importedAudience.label || "Lista importada", done: true }] : []),
    { label: "Publico encontrado", value: preview ? `${preview.summary.matchedFilters} contatos na selecao` : "Simulacao pendente", done: Boolean(preview) },
    { label: "Publico apto", value: preview ? `${preview.summary.estimatedSend} contatos` : "Simulacao pendente", done: Boolean(preview) },
    { label: "Conteudo", value: editor.deliveryMode === "template" ? editor.templateName || "Template pendente" : `${editor.messageTemplate.length} caracteres`, done: editor.deliveryMode === "template" ? Boolean(editor.templateName) : editor.messageTemplate.length > 9 },
    { label: "IA no retorno", value: editor.aiFollowup.offerName || editor.aiFollowup.exampleUrl || "Contexto nao definido", done: Boolean(editor.aiFollowup.offerName || editor.aiFollowup.exampleUrl || editor.aiFollowup.nextStep) },
    {
      label: "Fluxo visual",
      value: editor.automationFlow?.enabled
        ? `${editor.automationFlow.nodes.length} etapas guiando a IA`
        : "Opcional, mas recomendado para respostas e handoff",
      done: Boolean(editor.automationFlow?.enabled && editor.automationFlow.nodes.length),
    },
  ];
  return (
    <div>
      <h3 className="text-lg font-bold text-[var(--cliente-card-text)]">Ultima revisao</h3>
      <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">O envio so e liberado depois da simulacao da base.</p>
      <div className="mt-5 divide-y divide-[var(--cliente-border)] rounded-[18px] border border-[var(--cliente-border)]">
        {checks.map((item) => (
          <div key={item.label} className="flex items-center justify-between gap-4 p-4">
            <div>
              <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{item.label}</p>
              <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{item.value}</p>
            </div>
            {item.done ? <CheckCircle2 className="h-5 w-5 text-emerald-500" /> : <ChevronRight className="h-5 w-5 text-amber-500" />}
          </div>
        ))}
      </div>
      {editor.deliveryMetrics ? (
        <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
          <DeliveryStat label="Enviados" value={editor.deliveryMetrics.sent} />
          <DeliveryStat label="Entregues" value={editor.deliveryMetrics.delivered} />
          <DeliveryStat label="Lidos" value={editor.deliveryMetrics.read} />
          <DeliveryStat label="Respostas" value={editor.deliveryMetrics.responded} />
          <DeliveryStat label="Conversoes" value={editor.deliveryMetrics.converted} />
          <DeliveryStat label="Falhas" value={editor.deliveryMetrics.failed} danger />
        </div>
      ) : null}
      <div className={`mt-4 rounded-[18px] border p-4 ${riskLevel === "alto" ? "border-rose-300/40 bg-rose-500/8" : riskLevel === "medio" ? "border-amber-300/40 bg-amber-500/8" : "border-emerald-300/40 bg-emerald-500/8"}`}>
        <p className="text-sm font-bold text-[var(--cliente-card-text)]">Risco operacional: {riskLevel}</p>
        <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">Limite atual de {editor.maxRecipients} contatos. A Cyprian respeita opt-out, intervalo de campanha, telefones validos e o remetente selecionado.</p>
      </div>
    </div>
  );
}

function DeliveryStat({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="rounded-[14px] bg-[var(--cliente-surface-muted)] p-3 text-center">
      <p className={`text-lg font-extrabold ${danger ? "text-rose-600" : "text-[var(--cliente-card-text)]"}`}>{value}</p>
      <p className="mt-1 text-[10px] font-semibold text-[var(--cliente-card-text-soft)]">{label}</p>
    </div>
  );
}

function PhonePreview({
  editor,
  official,
  templatePreview,
  requiredHeaderMedia,
}: {
  editor: Campaign;
  official: boolean;
  templatePreview?: string;
  requiredHeaderMedia: "image" | "video" | "document" | null;
}) {
  const text = official
    ? editor.templateName
      ? templatePreview || `Template ${editor.templateName}\n${editor.bodyParams.join(" | ")}`
      : "Escolha um template aprovado para visualizar."
    : editor.messageTemplate || "Sua mensagem aparece aqui.";
  const mediaLabel = editor.headerMedia
    ? editor.headerMedia.type === "image"
      ? "Imagem anexada"
      : editor.headerMedia.type === "video"
        ? "Video anexado"
        : "Documento anexado"
    : requiredHeaderMedia
      ? `${requiredHeaderMedia === "image" ? "Imagem" : requiredHeaderMedia === "video" ? "Video" : "Documento"} pendente`
      : "";
  return (
    <div className="mx-auto max-w-[310px] overflow-hidden rounded-[28px] border-[6px] border-slate-900 bg-[#efeae2] shadow-xl">
      <div className="flex items-center gap-3 bg-[#075e54] px-4 py-3 text-white">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20"><MessageCircle className="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">Previa do WhatsApp</p>
          <p className="text-[11px] text-white/70">mensagem comercial</p>
        </div>
      </div>
      <div className="min-h-[330px] bg-[radial-gradient(circle_at_25%_25%,rgba(255,255,255,.36)_1px,transparent_1px)] bg-[length:18px_18px] p-4 pt-20">
        <div className="ml-auto max-w-[88%] rounded-lg rounded-tr-none bg-[#d9fdd3] p-3 shadow-sm">
          {mediaLabel ? (
            <div className={`mb-2 rounded-md border px-2 py-2 text-[11px] font-semibold ${
              editor.headerMedia ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-800"
            }`}>
              {mediaLabel}
            </div>
          ) : null}
          <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-slate-800">{text}</p>
          <p className="mt-1 text-right text-[10px] text-slate-500">agora ok</p>
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-semibold text-[var(--cliente-card-text)]">{label}</span>
      {hint ? <span className="ml-2 text-xs text-[var(--cliente-card-text-soft)]">{hint}</span> : null}
      <span className="mt-2 block">{children}</span>
    </label>
  );
}
