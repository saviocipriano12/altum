import { randomUUID } from "node:crypto";
import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import type { ChatDispatchActor } from "@/lib/server/chat-dispatch";
import type { WhatsAppTemplateHeaderMedia } from "@/app/lib/server/whatsapp-channel";
import { evaluateWhatsAppBulkCompliance, hasWhatsAppCampaignPermission, readTimestampMs } from "@/lib/server/whatsapp-compliance";
import { campaignPhoneOptOutRef, readCampaignPhonePreference } from "@/lib/server/whatsapp-campaign-opt-out";
import { buildOutboundJobSchedule } from "@/lib/server/outbound-scheduling";
import { matchesGrowthSegmentCondition, normalizeGrowthSegmentConditions, type GrowthSegmentCondition } from "@/lib/server/growth/segment-engine";
import { admitCampaignRun, campaignBatchMatchesPlan, CampaignRecoveryError, CampaignReviewChangedError, readCampaignRecoveryPlan, type CampaignRunPlan } from "@/lib/server/campaign-run-admission";
import { deliverCampaignRecipient } from "@/lib/server/campaign-recipient-delivery";
import { campaignDeliveryId, CampaignRecipientBlockedError, CampaignRecipientPendingError, type CampaignPayload } from "@/lib/server/campaign-recipient-contract";
import { createChatOutboundFingerprint } from "@/lib/server/chat-outbound-idempotency";
import { normalizeOutboundTemplate } from "@/lib/server/chat-outbound-template";
import { confirmedCampaignFailureNumber, isCampaignComplianceBlockCode, readCampaignRecoverySource, type CampaignAudienceExclusions, type CampaignRecoverySource, type CampaignRecipientException } from "@/lib/campaign-run-results";
import { readCampaignImportedAudience, type CampaignImportedAudience } from "@/lib/campaign-imported-audience";

export type OutboundAudienceBehavior = "all" | "no_response" | "inactive" | "proposal_stalled" | "new_inbound";

export type OutboundCampaignFilters = {
  growthSegmentId?: string;
  importedAudience?: CampaignImportedAudience | null;
  stageIds: string[];
  ownerIds: string[];
  sources: string[];
  tags: string[];
  heat: string[];
  behavior: OutboundAudienceBehavior;
  behaviorWindowDays: number;
};

export type OutboundCampaignAiFollowup = {
  offerName: string;
  offerSummary: string;
  exampleUrl: string;
  exampleLabel: string;
  responseTriggers: string[];
  nextStep: string;
  handoffRule: string;
  notes: string;
};

export type OutboundCampaignAutomationFlowNode = {
  id: string;
  type: "send" | "condition" | "ai" | "media" | "meeting" | "human" | "end";
  label: string;
  description: string;
  x: number;
  y: number;
  message?: string;
  condition?: string;
  nextAction?: string;
};

export type OutboundCampaignAutomationFlowEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
};

export type OutboundCampaignAutomationFlow = {
  enabled: boolean;
  objective: string;
  nodes: OutboundCampaignAutomationFlowNode[];
  edges: OutboundCampaignAutomationFlowEdge[];
};

export type OutboundCampaignRecord = {
  id: string;
  tenantId: string;
  name: string;
  status: "draft" | "active" | "paused";
  channel: "whatsapp";
  channelId: string;
  deliveryMode: "text" | "template";
  messageTemplate: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  headerMedia: WhatsAppTemplateHeaderMedia | null;
  maxRecipients: number;
  scheduledAt: string | null;
  sendRatePerMinute: number;
  aiFollowup: OutboundCampaignAiFollowup;
  automationFlow: OutboundCampaignAutomationFlow;
  executionStatus: "idle" | "scheduled" | "queued" | "running" | "paused" | "completed" | "failed";
  activeRunId: string | null;
  filters: OutboundCampaignFilters;
  lastRunAt: string | null;
  recovery?: CampaignRecoverySource;
  lastRunSummary: {
    sent: number;
    skipped: number;
    failed: number;
    totalMatched: number;
  } | null;
  createdAt: string | null;
  updatedAt: string | null;
};

type OutboundLeadRow = {
  id: string;
  data: Record<string, unknown>;
};

type OutboundAudienceSummary = CampaignAudienceExclusions & {
  totalLeads: number;
  matchedFilters: number;
  selectedByLimit: number;
  maxRecipients: number;
  estimatedSend: number;
  truncatedByLimit: boolean;
};

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function normalizeComparableToken(value: string) {
  return clean(value, 240)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function cleanList(value: unknown, maxItem = 80, max = 20) {
  const source = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return Array.from(
    new Set(
      source
        .map((item) => clean(item, maxItem).toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, max);
}

function normalizeDeliveryMode(value: unknown) {
  return clean(value, 40).toLowerCase() === "template" ? "template" : "text";
}

function normalizeTemplateName(value: unknown) {
  return clean(value, 512)
    .replace(/\s+/g, "_")
    .toLowerCase();
}

function normalizeLanguageCode(value: unknown) {
  return clean(value, 24) || "pt_BR";
}

function normalizeBodyParams(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => clean(item, 500))
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeHeaderMedia(value: unknown): WhatsAppTemplateHeaderMedia | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const type = clean(raw.type, 40).toLowerCase();
  if (type !== "image" && type !== "video" && type !== "document") return null;
  const link = clean(raw.link, 1000);
  const id = clean(raw.id, 180);
  if (!link && !id) return null;
  return {
    type,
    ...(link ? { link } : {}),
    ...(id ? { id } : {}),
    ...(clean(raw.filename, 180) ? { filename: clean(raw.filename, 180) } : {}),
  };
}

function normalizeAiFollowup(value: unknown): OutboundCampaignAiFollowup {
  const source = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    offerName: clean(source.offerName, 160),
    offerSummary: clean(source.offerSummary, 700),
    exampleUrl: clean(source.exampleUrl, 1000),
    exampleLabel: clean(source.exampleLabel, 120),
    responseTriggers: cleanList(source.responseTriggers, 80, 20),
    nextStep: clean(source.nextStep, 260),
    handoffRule: clean(source.handoffRule, 360),
    notes: clean(source.notes, 900),
  };
}

function normalizeAutomationFlowNodeType(value: unknown): OutboundCampaignAutomationFlowNode["type"] {
  const type = clean(value, 40).toLowerCase();
  if (["send", "condition", "ai", "media", "meeting", "human", "end"].includes(type)) {
    return type as OutboundCampaignAutomationFlowNode["type"];
  }
  return "ai";
}

function normalizeAutomationFlow(value: unknown): OutboundCampaignAutomationFlow {
  const source = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const rawNodes = Array.isArray(source.nodes) ? source.nodes : [];
  const nodes = rawNodes
    .map((item, index) => {
      const raw = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
      const id = clean(raw.id, 100) || `node_${index + 1}`;
      return {
        id,
        type: normalizeAutomationFlowNodeType(raw.type),
        label: clean(raw.label, 120) || "Etapa",
        description: clean(raw.description, 700),
        x: Math.max(0, Math.min(1200, Number(raw.x || 0))),
        y: Math.max(0, Math.min(700, Number(raw.y || 0))),
        ...(clean(raw.message, 1000) ? { message: clean(raw.message, 1000) } : {}),
        ...(clean(raw.condition, 700) ? { condition: clean(raw.condition, 700) } : {}),
        ...(clean(raw.nextAction, 900) ? { nextAction: clean(raw.nextAction, 900) } : {}),
      };
    })
    .slice(0, 30);
  const validNodeIds = new Set(nodes.map((node) => node.id));
  const rawEdges = Array.isArray(source.edges) ? source.edges : [];
  const edges = rawEdges
    .map((item, index) => {
      const raw = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
      return {
        id: clean(raw.id, 120) || `edge_${index + 1}`,
        from: clean(raw.from, 100),
        to: clean(raw.to, 100),
        ...(clean(raw.label, 120) ? { label: clean(raw.label, 120) } : {}),
      };
    })
    .filter((edge) => edge.from && edge.to && validNodeIds.has(edge.from) && validNodeIds.has(edge.to))
    .slice(0, 60);

  return {
    enabled: Boolean(source.enabled && nodes.length),
    objective: clean(source.objective, 700),
    nodes,
    edges,
  };
}

function summarizeAutomationFlow(flow: OutboundCampaignAutomationFlow) {
  if (!flow.enabled || !flow.nodes.length) return "";
  const edgesByFrom = new Map<string, OutboundCampaignAutomationFlowEdge[]>();
  for (const edge of flow.edges) {
    edgesByFrom.set(edge.from, [...(edgesByFrom.get(edge.from) || []), edge]);
  }
  const nodeById = new Map(flow.nodes.map((node) => [node.id, node]));
  const nodeLines = flow.nodes.slice(0, 12).map((node) => {
    const nextLabels = (edgesByFrom.get(node.id) || [])
      .map((edge) => {
        const target = nodeById.get(edge.to);
        return target ? `${edge.label ? `${edge.label}: ` : ""}${target.label}` : "";
      })
      .filter(Boolean)
      .join("; ");
    const instruction = node.condition || node.nextAction || node.message || node.description;
    return `${node.label} (${node.type})${instruction ? ` - ${instruction}` : ""}${nextLabels ? ` -> ${nextLabels}` : ""}`;
  });
  return [`Objetivo do fluxo: ${flow.objective || "conduzir ate conversao ou reuniao"}`, ...nodeLines].join("\n").slice(0, 2200);
}

function enrichAiFollowupWithFlow(aiFollowup: OutboundCampaignAiFollowup, flow: OutboundCampaignAutomationFlow) {
  const flowSummary = summarizeAutomationFlow(flow);
  if (!flowSummary) return aiFollowup;
  return {
    ...aiFollowup,
    notes: [aiFollowup.notes, `Fluxo visual da campanha:\n${flowSummary}`].filter(Boolean).join("\n\n").slice(0, 3000),
  };
}

function toIso(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000).toISOString();
  }
  return null;
}

export function normalizeOutboundCampaignFilters(value: unknown): OutboundCampaignFilters {
  const filters = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const { audience, tags } = readCampaignImportedAudience(filters.importedAudience, cleanList(filters.tags, 40, 30));
  const behavior = clean(filters.behavior, 40).toLowerCase();
  const normalizedBehavior = (["no_response", "inactive", "proposal_stalled", "new_inbound"].includes(behavior)
    ? behavior
    : "all") as OutboundAudienceBehavior;
  return {
    growthSegmentId: clean(filters.growthSegmentId, 180),
    importedAudience: audience,
    stageIds: cleanList(filters.stageIds, 80, 20),
    ownerIds: cleanList(filters.ownerIds, 140, 20),
    sources: cleanList(filters.sources, 80, 20),
    tags,
    heat: cleanList(filters.heat, 40, 10),
    behavior: normalizedBehavior,
    behaviorWindowDays: Math.max(
      normalizedBehavior === "no_response" ? 3 : 1,
      Math.min(365, Number(filters.behaviorWindowDays || 3))
    ),
  };
}

export function normalizeOutboundCampaign(input: { id: string; data: Record<string, unknown> }): OutboundCampaignRecord {
  const status = clean(input.data.status, 20);
  const deliveryMode = normalizeDeliveryMode(input.data.deliveryMode);
  const recovery = readCampaignRecoverySource(input.data.recovery);
  return {
    id: input.id,
    tenantId: clean(input.data.tenantId, 140),
    name: clean(input.data.name, 160) || "Campanha outbound",
    status: status === "active" || status === "paused" ? status : "draft",
    channel: "whatsapp",
    channelId: clean(input.data.channelId, 180),
    deliveryMode,
    messageTemplate: clean(input.data.messageTemplate, 4000),
    templateName: normalizeTemplateName(input.data.templateName),
    languageCode: normalizeLanguageCode(input.data.languageCode),
    bodyParams: normalizeBodyParams(input.data.bodyParams),
    headerMedia: normalizeHeaderMedia(input.data.headerMedia),
    maxRecipients: Math.max(1, Math.min(500, Number(input.data.maxRecipients || 50))),
    scheduledAt: toIso(input.data.scheduledAt),
    sendRatePerMinute: Math.max(1, Math.min(120, Number(input.data.sendRatePerMinute || 20))),
    aiFollowup: normalizeAiFollowup(input.data.aiFollowup),
    automationFlow: normalizeAutomationFlow(input.data.automationFlow),
    executionStatus: (["scheduled", "queued", "running", "paused", "completed", "failed"].includes(clean(input.data.executionStatus, 20))
      ? clean(input.data.executionStatus, 20)
      : "idle") as OutboundCampaignRecord["executionStatus"],
    activeRunId: clean(input.data.activeRunId, 180) || null,
    filters: normalizeOutboundCampaignFilters(input.data.filters),
    ...(recovery ? { recovery } : {}),
    lastRunAt: toIso(input.data.lastRunAt),
    lastRunSummary:
      input.data.lastRunSummary && typeof input.data.lastRunSummary === "object"
        ? {
            sent: Number((input.data.lastRunSummary as Record<string, unknown>).sent || 0),
            skipped: Number((input.data.lastRunSummary as Record<string, unknown>).skipped || 0),
            failed: Number((input.data.lastRunSummary as Record<string, unknown>).failed || 0),
            totalMatched: Number((input.data.lastRunSummary as Record<string, unknown>).totalMatched || 0),
          }
        : null,
    createdAt: toIso(input.data.createdAt),
    updatedAt: toIso(input.data.updatedAt),
  };
}

export function buildOutboundCampaignPatch(input: {
  tenantId: string;
  name?: unknown;
  status?: unknown;
  channelId?: unknown;
  deliveryMode?: unknown;
  messageTemplate?: unknown;
  templateName?: unknown;
  languageCode?: unknown;
  bodyParams?: unknown;
  headerMedia?: unknown;
  maxRecipients?: unknown;
  scheduledAt?: unknown;
  sendRatePerMinute?: unknown;
  aiFollowup?: unknown;
  automationFlow?: unknown;
  filters?: unknown;
  actor: { id: string; name: string };
}) {
  const status = clean(input.status, 20);
  const deliveryMode = normalizeDeliveryMode(input.deliveryMode);
  const requestedSchedule =
    typeof input.scheduledAt === "string" && input.scheduledAt.trim()
      ? new Date(input.scheduledAt)
      : null;
  const scheduledAt =
    requestedSchedule && !Number.isNaN(requestedSchedule.getTime())
      ? requestedSchedule
      : null;
  return {
    tenantId: clean(input.tenantId, 140),
    name: clean(input.name, 160) || "Campanha outbound",
    status: status === "active" || status === "paused" ? status : "draft",
    channel: "whatsapp",
    channelId: clean(input.channelId, 180),
    deliveryMode,
    messageTemplate: clean(input.messageTemplate, 4000),
    templateName: normalizeTemplateName(input.templateName),
    languageCode: normalizeLanguageCode(input.languageCode),
    bodyParams: normalizeBodyParams(input.bodyParams),
    headerMedia: normalizeHeaderMedia(input.headerMedia),
    maxRecipients: Math.max(1, Math.min(500, Number(input.maxRecipients || 50))),
    scheduledAt,
    sendRatePerMinute: Math.max(1, Math.min(120, Number(input.sendRatePerMinute || 20))),
    aiFollowup: normalizeAiFollowup(input.aiFollowup),
    automationFlow: normalizeAutomationFlow(input.automationFlow),
    filters: normalizeOutboundCampaignFilters(input.filters),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: input.actor.id,
    updatedByName: input.actor.name,
  };
}

function interpolateTemplate(template: string, lead: Record<string, unknown>) {
  const stage = clean(lead.pipelineStage, 80) || clean(lead.stage, 80);
  const origin =
    clean(lead.origem, 120) ||
    clean(lead.sourceLabel, 120) ||
    clean(lead.source, 80) ||
    clean(lead.utmSource, 120);

  const replacements: Record<string, string> = {
    nome: clean(lead.nome, 160) || "Contato",
    empresa: clean(lead.empresa, 160),
    telefone: clean(lead.telefone, 40),
    email: clean(lead.email, 180),
    stage,
    origem: origin,
  };

  return template.replace(/\{(\w+)\}/g, (_, key: string) => replacements[key] || "");
}

function buildTemplateDisplayText(input: {
  campaignName?: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  headerMedia: WhatsAppTemplateHeaderMedia | null;
  aiFollowup?: OutboundCampaignAiFollowup;
}) {
  const offerName = clean(input.aiFollowup?.offerName, 180);
  const offerSummary = clean(input.aiFollowup?.offerSummary, 900);
  const nextStep = clean(input.aiFollowup?.nextStep, 260);
  const exampleUrl = clean(input.aiFollowup?.exampleUrl, 500);
  const exampleLabel = clean(input.aiFollowup?.exampleLabel, 120);

  return [
    `Template enviado: ${input.templateName}`,
    input.campaignName ? `Campanha: ${input.campaignName}` : "",
    offerName ? `Oferta: ${offerName}` : "",
    offerSummary ? `Mensagem: ${offerSummary}` : "",
    nextStep ? `Proximo passo: ${nextStep}` : "",
    exampleUrl ? `Exemplo: ${exampleLabel ? `${exampleLabel} - ` : ""}${exampleUrl}` : "",
    input.bodyParams.length ? `Variaveis: ${input.bodyParams.join(" | ")}` : "",
    input.headerMedia ? `Midia: ${input.headerMedia.type}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function interpolateBodyParams(params: string[], lead: Record<string, unknown>) {
  return params.map((param) => interpolateTemplate(param, lead));
}

function normalizeHeatToken(value: string) {
  const token = clean(value, 40).toLowerCase();
  if (!token) return "";
  if (token === "quente" || token === "hot") return "quente";
  if (token === "morno" || token === "warm") return "morno";
  if (token === "frio" || token === "cold") return "frio";
  return token;
}

function readLeadSource(lead: Record<string, unknown>) {
  return (
    clean(lead.origem, 120) ||
    clean(lead.sourceLabel, 120) ||
    clean(lead.source, 80) ||
    clean(lead.utmSource, 120)
  )
    .toLowerCase()
    .trim();
}

function readObject(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function leadTagTokens(lead: Record<string, unknown>) {
  const customFields = readObject(lead.customFields);
  return Array.from(
    new Set(
      [
        ...cleanList(lead.tags, 40, 50),
        clean(customFields.import_batch_tag, 80),
        clean(customFields.import_batch_id, 80),
      ]
        .map((tag) => normalizeComparableToken(tag))
        .filter(Boolean)
    )
  );
}

function latestTimestampMs(...values: unknown[]) {
  return Math.max(0, ...values.map((value) => readTimestampMs(value) || 0));
}

function readLeadInboundMs(lead: Record<string, unknown>) {
  const chat = readObject(lead.__outboundChat);
  return latestTimestampMs(
    lead.lastInboundAt,
    lead.lastClientMessageAt,
    lead.lastCustomerMessageAt,
    lead.lastMessageInboundAt,
    readObject(lead.lastInteraction).inboundAt,
    chat.lastInboundAt,
    chat.lastClientMessageAt,
    chat.lastCustomerMessageAt
  );
}

function readLeadOutboundMs(lead: Record<string, unknown>) {
  const chat = readObject(lead.__outboundChat);
  return latestTimestampMs(
    lead.lastOutboundAt,
    lead.lastAgentMessageAt,
    lead.lastMessageOutboundAt,
    lead.lastOutboundCampaignAt,
    readObject(lead.lastInteraction).outboundAt,
    chat.lastOutboundAt,
    chat.lastAgentMessageAt,
    chat.lastOutboundCampaignAt
  );
}

function readLeadActivityMs(lead: Record<string, unknown>) {
  const chat = readObject(lead.__outboundChat);
  return latestTimestampMs(
    readLeadInboundMs(lead),
    readLeadOutboundMs(lead),
    lead.lastMessageTime,
    lead.updatedAt,
    lead.createdAt,
    chat.lastMessageTime,
    chat.updatedAt,
    chat.createdAt
  );
}

function isProposalStage(value: string) {
  const stage = normalizeComparableToken(value);
  return ["proposta", "orcamento", "negociacao", "proposal", "quote"].some((token) => stage.includes(token));
}

export function matchesOutboundAudienceBehavior(
  lead: Record<string, unknown>,
  filters: OutboundCampaignFilters,
  nowMs = Date.now()
) {
  const windowMs = filters.behaviorWindowDays * 24 * 60 * 60 * 1000;
  const inboundMs = readLeadInboundMs(lead);
  const outboundMs = readLeadOutboundMs(lead);
  const activityMs = readLeadActivityMs(lead);
  const stage = clean(lead.pipelineStage, 80) || clean(lead.stage, 80);

  if (filters.behavior === "new_inbound") return inboundMs > 0 && nowMs - inboundMs <= windowMs;
  if (filters.behavior === "no_response") {
    return outboundMs > 0 && nowMs - outboundMs >= windowMs && (!inboundMs || inboundMs < outboundMs);
  }
  if (filters.behavior === "inactive") return activityMs > 0 && nowMs - activityMs >= windowMs;
  if (filters.behavior === "proposal_stalled") {
    return isProposalStage(stage) && activityMs > 0 && nowMs - activityMs >= windowMs;
  }
  return true;
}

function matchLeadFilters(lead: Record<string, unknown>, filters: OutboundCampaignFilters, nowMs = Date.now()) {
  const stage = normalizeComparableToken(clean(lead.pipelineStage, 80) || clean(lead.stage, 80));
  const ownerId = normalizeComparableToken(clean(lead.ownerId, 140));
  const source = normalizeComparableToken(readLeadSource(lead));
  const heat = normalizeComparableToken(normalizeHeatToken(clean(lead.heat, 40)));
  const filterStages = filters.stageIds.map((item) => normalizeComparableToken(item)).filter(Boolean);
  const filterOwnerIds = filters.ownerIds.map((item) => normalizeComparableToken(item)).filter(Boolean);
  const filterSources = filters.sources.map((item) => normalizeComparableToken(item)).filter(Boolean);
  const filterHeats = filters.heat.map((item) => normalizeComparableToken(normalizeHeatToken(item))).filter(Boolean);
  const tags = leadTagTokens(lead);
  const filterTags = filters.tags.map((item) => normalizeComparableToken(item)).filter(Boolean);

  if (filters.importedAudience) {
    const { batchTag } = filters.importedAudience;
    if (!batchTag || (!tags.includes(batchTag) && !(Array.isArray(lead.tags) && lead.tags.includes(batchTag)))) return false;
  }
  if (filterStages.length > 0 && !filterStages.includes(stage)) return false;
  if (filterOwnerIds.length > 0 && !filterOwnerIds.includes(ownerId)) return false;
  if (filterSources.length > 0 && !filterSources.includes(source)) return false;
  if (filterHeats.length > 0 && !filterHeats.includes(heat)) return false;
  if (filterTags.length > 0 && !filterTags.some((tag) => tags.includes(tag))) return false;
  return matchesOutboundAudienceBehavior(lead, filters, nowMs);
}

async function loadCampaignContext(input: { tenantId: string; campaignId: string }) {
  const campaignRef = adminDb.collection("outbound_campaigns").doc(input.campaignId);
  const campaignSnap = await campaignRef.get();
  if (!campaignSnap.exists) {
    throw new Error("Campanha outbound nao encontrada.");
  }

  const campaign = normalizeOutboundCampaign({
    id: campaignSnap.id,
    data: campaignSnap.data() as Record<string, unknown>,
  });

  if (campaign.tenantId !== input.tenantId) {
    throw new Error("Campanha fora do tenant informado.");
  }
  if (campaignSnap.get("recovery") != null && !campaign.recovery) {
    throw new CampaignRecoveryError("A origem da recuperação não pôde ser confirmada.");
  }

  return { campaignRef, campaign, campaignVersion: campaignSnap.updateTime! };
}

async function loadOutboundAudienceLeads(tenantId: string, batchTag?: string): Promise<OutboundLeadRow[]> {
  const tenantLeads = adminDb.collection("leads").where("tenantId", "==", tenantId);
  const [leadsSnap, chatsSnap, importedSnap] = await Promise.all([
    tenantLeads.limit(5000).get(),
    adminDb.collection("chats").where("tenantId", "==", tenantId).limit(1200).get(),
    // Keep the tenant-wide checks while including imported leads outside the general audience window.
    batchTag ? tenantLeads.where("tags", "array-contains", batchTag).get() : null,
  ]);
  const latestChatByLead = new Map<string, Record<string, unknown>>();

  for (const chatDoc of chatsSnap.docs) {
    const chat = chatDoc.data() as Record<string, unknown>;
    const leadId = clean(chat.leadId, 180);
    if (!leadId) continue;
    const previous = latestChatByLead.get(leadId);
    if (!previous || readLeadActivityMs(chat) >= readLeadActivityMs(previous)) {
      latestChatByLead.set(leadId, chat);
    }
  }

  const leadsById = new Map(leadsSnap.docs.map(doc => [doc.id, doc]));
  for (const doc of importedSnap?.docs || []) {
    if (!leadsById.has(doc.id)) leadsById.set(doc.id, doc);
  }

  return [...leadsById.values()].map((doc) => {
    const lead = doc.data() as Record<string, unknown>;
    const chat = latestChatByLead.get(doc.id);
    return {
      id: doc.id,
      data: chat ? { ...lead, __outboundChat: chat } : lead,
    };
  });
}

function buildAudienceSelection(input: {
  leads: OutboundLeadRow[];
  filters: OutboundCampaignFilters;
  maxRecipients: number;
  growthSegment?: { match: "all" | "any"; conditions: GrowthSegmentCondition[] } | null;
}) {
  const nowMs = Date.now();
  const filtered = input.leads.filter((item) => {
    if (!matchLeadFilters(item.data, input.filters, nowMs)) return false;
    if (!input.growthSegment) return true;
    const lead = { id: item.id, ...item.data };
    const results = input.growthSegment.conditions.map((condition) => matchesGrowthSegmentCondition(lead, condition));
    return input.growthSegment.match === "any" ? results.some(Boolean) : results.every(Boolean);
  });
  return {
    filtered,
    selected: filtered.slice(0, input.maxRecipients),
  };
}

async function loadGrowthSegmentForCampaign(tenantId: string, segmentId?: string) {
  const id = clean(segmentId, 180);
  if (!id) return null;
  const snap = await adminDb.collection("growth_segments").doc(id).get();
  if (!snap.exists) throw new Error("Segmento comercial nao encontrado.");
  const data = snap.data() as Record<string, unknown>;
  if (clean(data.tenantId, 180) !== tenantId || clean(data.status, 30) !== "active") throw new Error("Segmento comercial indisponivel para esta empresa.");
  const definition = data.definition && typeof data.definition === "object" ? data.definition as Record<string, unknown> : {};
  const match = clean(definition.match, 10);
  if (match !== "all" && match !== "any") throw new Error("Definicao do segmento comercial invalida.");
  return { match: match as "all" | "any", conditions: normalizeGrowthSegmentConditions(definition.conditions) };
}

async function loadFailedRecipients(tenantId: string, source: CampaignRecoverySource, plan: CampaignRunPlan) {
  const ids = plan.jobs.flatMap(job => job.leadIds);
  const receipts = await adminDb.getAll(...ids.map(id => adminDb.collection("outbound_campaign_deliveries")
    .doc(campaignDeliveryId(tenantId, source.sourceRunId, id))), {
    fieldMask: ["tenantId", "campaignId", "runId", "leadId", "status", "deliveryStatus", "deliveryErrorCode", "phone"],
  });
  const byId = new Map(receipts.map(doc => [doc.id, doc.data()]));
  const failed = new Map<string, string>();
  for (const id of ids) {
    const phone = confirmedCampaignFailureNumber(byId.get(campaignDeliveryId(tenantId, source.sourceRunId, id)),
      { tenantId, campaignId: source.sourceCampaignId, runId: source.sourceRunId, leadId: id });
    if (phone) failed.set(id, phone);
  }
  return failed;
}

export async function prepareCampaignRecovery(input: { tenantId: string; campaignId: string; runId: string; actor: ChatDispatchActor }) {
  const { tenantId, campaignId, runId, actor } = input;
  const recovery = readCampaignRecoverySource({ sourceCampaignId: campaignId, sourceRunId: runId });
  if (!recovery) throw new CampaignRecoveryError("Envio não encontrado.", 404);
  const runRef = adminDb.collection("outbound_campaign_runs").doc(runId);
  const source = (await runRef.get()).data();
  if (!source || source.tenantId !== tenantId || source.campaignId !== campaignId) {
    throw new CampaignRecoveryError("Envio não encontrado.", 404);
  }
  const plan = readCampaignRecoveryPlan(source, tenantId, recovery);
  if (!plan) throw new CampaignRecoveryError("A recuperação fica disponível para o envio original encerrado, quando houver falhas confirmadas.");
  const recoveryId = `campaign_recovery_${createChatOutboundFingerprint([tenantId, campaignId, runId])}`;
  const draftRef = adminDb.collection("outbound_campaigns").doc(recoveryId);
  const failed = source.recoveryRunId ? null : await loadFailedRecipients(tenantId, recovery, plan);
  return adminDb.runTransaction(async tx => {
    const [original, draft] = await Promise.all([tx.get(runRef), tx.get(draftRef)]);
    const current = original.data();
    if (!readCampaignRecoveryPlan(current, tenantId, recovery)) throw new CampaignRecoveryError("O envio original mudou. Atualize o histórico.");
    const record = draft.data();
    if (draft.exists) {
      const linked = readCampaignRecoverySource(record?.recovery);
      if (record?.tenantId !== tenantId || linked?.sourceRunId !== runId || linked.sourceCampaignId !== campaignId) {
        throw new CampaignRecoveryError("O rascunho de recuperação não pôde ser aberto.");
      }
      return normalizeOutboundCampaign({ id: draft.id, data: record });
    }
    if (current?.recoveryRunId) throw new CampaignRecoveryError("A recuperação deste envio já foi iniciada.");
    if (!failed?.size) throw new CampaignRecoveryError("O envio não tem falhas confirmadas para recuperar.");
    const draftData = {
      ...buildOutboundCampaignPatch({
        ...plan.campaign, tenantId, actor, name: `Recuperação · ${plan.campaign.name}`, status: "draft",
        scheduledAt: null, filters: {}, maxRecipients: failed.size,
      }),
      recovery, executionStatus: "idle", createdAt: FieldValue.serverTimestamp(), createdBy: actor.id, createdByName: actor.name,
      lastRunAt: null, lastRunSummary: null,
    };
    tx.create(draftRef, draftData);
    return normalizeOutboundCampaign({ id: recoveryId, data: draftData });
  });
}

async function loadRecoveryAudience(campaign: OutboundCampaignRecord, recovery: CampaignRecoverySource) {
  const source = (await adminDb.collection("outbound_campaign_runs").doc(recovery.sourceRunId).get()).data();
  const plan = readCampaignRecoveryPlan(source, campaign.tenantId, recovery);
  if (!plan) throw new CampaignRecoveryError("O envio original não está disponível para recuperação.");
  if (source?.recoveryRunId) throw new CampaignRecoveryError("A recuperação deste envio já foi iniciada. Confira o histórico.");
  const failed = await loadFailedRecipients(campaign.tenantId, recovery, plan);
  if (!failed.size) return [];
  const snapshots = await adminDb.getAll(...Array.from(failed.keys(), id => adminDb.collection("leads").doc(id)));
  return snapshots.flatMap(doc => {
    const data = doc.data();
    if (data?.tenantId !== campaign.tenantId || normalizePhone(clean(data.telefone, 40)) !== failed.get(doc.id)) return [];
    return [{ id: doc.id, data }];
  });
}

async function loadCampaignAudience(campaign: OutboundCampaignRecord, campaignVersion: Timestamp) {
  const recovery = campaign.recovery;
  const [tenantLeads, recoveryLeads, growthSegment] = await Promise.all([
    loadOutboundAudienceLeads(campaign.tenantId, recovery ? undefined : campaign.filters.importedAudience?.batchTag),
    recovery ? loadRecoveryAudience(campaign, recovery) : null,
    recovery ? null : loadGrowthSegmentForCampaign(campaign.tenantId, campaign.filters.growthSegmentId),
  ]);
  const leads = recoveryLeads ?? tenantLeads;
  const audience = recoveryLeads ? { filtered: leads, selected: leads.slice(0, campaign.maxRecipients) } : buildAudienceSelection({
    leads,
    filters: campaign.filters,
    maxRecipients: campaign.maxRecipients,
    growthSegment,
  });
  const nowMs = Date.now();
  const phoneBlocks = new Map<string, "opt_out" | "frequency_cap">();
  const phoneFor = (data: Record<string, unknown>) => {
    const raw = clean(data.telefone, 40);
    const phone = normalizePhone(raw);
    return !/@g\.us$/i.test(raw) && /^[1-9]\d{9,14}$/.test(phone) ? phone : "";
  };
  const candidates = audience.selected.map(item => ({
    ...item,
    phone: phoneFor(item.data),
    permission: hasWhatsAppCampaignPermission(item.data),
  }));
  const selectedPhones = new Set(candidates.map(item => item.phone).filter(Boolean));
  const representativeByPhone = new Map<string, { id: string; linked: boolean }>();
  for (const { id, data, phone, permission } of candidates) {
    if (!phone || !permission) continue;
    const chat = readObject(data.__outboundChat);
    const linked = chat.channel === "whatsapp" && chat.channelId === campaign.channelId
      && normalizePhone(clean(chat.contactPhone, 40)) === phone;
    const current = representativeByPhone.get(phone);
    if (!current || (linked && !current.linked)) representativeByPhone.set(phone, { id, linked });
  }
  for (const item of recoveryLeads ? [...tenantLeads, ...recoveryLeads] : tenantLeads) {
    const phone = phoneFor(item.data);
    if (!selectedPhones.has(phone) || phoneBlocks.get(phone) === "opt_out") continue;
    const chat = readObject(item.data.__outboundChat);
    const sameWhatsApp = chat.channel === "whatsapp" && normalizePhone(clean(chat.contactPhone, 40)) === phone;
    for (const record of sameWhatsApp ? [item.data, chat] : [item.data]) {
      const { code } = evaluateWhatsAppBulkCompliance(record, { nowMs });
      if (code === "opt_out" || code === "frequency_cap") phoneBlocks.set(phone, code);
      if (code === "opt_out") break;
    }
  }

  const optOutRefs = new Map([...selectedPhones].flatMap(phone => {
    if (phoneBlocks.get(phone) === "opt_out") return [];
    const ref = campaignPhoneOptOutRef(campaign.tenantId, phone);
    return ref ? [[ref.id, { phone, ref }] as const] : [];
  }));
  const reauthorizationByPhone = new Map<string, string>();
  if (optOutRefs.size) {
    const records = await adminDb.getAll(...[...optOutRefs.values()].map(({ ref }) => ref), { fieldMask: ["source", "blocked", "reauthorizationId"] });
    for (const record of records) {
      const match = optOutRefs.get(record.id);
      if (!match) continue;
      const preference = readCampaignPhonePreference(record);
      if (preference.blocked) phoneBlocks.set(match.phone, "opt_out");
      if (preference.reauthorizationId) reauthorizationByPhone.set(match.phone, preference.reauthorizationId);
    }
  }

  const eligiblePhones = new Map<string, string>();
  let blockedByConsent = 0;
  let missingConsent = 0;
  let blockedByFrequency = 0;
  let missingPhone = 0;
  let duplicatePhone = 0;

  const selected = candidates.map(item => {
    const { phone, id, permission } = item;
    const decision = phoneBlocks.get(phone) ?? (!phone ? "missing_phone" : !permission ? "missing_consent"
      : representativeByPhone.get(phone)?.id === id ? "allowed" : "duplicate_phone");
    switch (decision) {
      case "opt_out": blockedByConsent += 1; break;
      case "missing_consent": missingConsent += 1; break;
      case "frequency_cap": blockedByFrequency += 1; break;
      case "missing_phone": missingPhone += 1; break;
      case "duplicate_phone": duplicatePhone += 1; break;
      case "allowed": eligiblePhones.set(id, phone); break;
    }
    return { ...item, decision };
  });

  const summary: OutboundAudienceSummary = {
    totalLeads: leads.length,
    matchedFilters: audience.filtered.length,
    selectedByLimit: selected.length,
    maxRecipients: campaign.maxRecipients,
    estimatedSend: eligiblePhones.size,
    blockedByConsent,
    missingConsent,
    blockedByFrequency,
    missingPhone,
    duplicatePhone,
    truncatedByLimit: audience.filtered.length > selected.length,
  };

  const reviewToken = createChatOutboundFingerprint([
    "campaign-audience-review-v3", campaign.tenantId, campaign.id,
    campaignVersion.seconds, campaignVersion.nanoseconds, summary.matchedFilters,
    selected.map(({ id, phone, decision }) => {
      const reauthorizationId = reauthorizationByPhone.get(phone);
      return reauthorizationId ? [id, phone, decision, reauthorizationId] : [id, phone, decision];
    }),
  ]);
  return { selected, eligiblePhones, reauthorizationByPhone, summary, reviewToken };
}

export async function previewOutboundCampaign(input: { tenantId: string; campaignId: string }) {
  const { campaign, campaignVersion } = await loadCampaignContext(input);
  const { selected, summary, reviewToken } = await loadCampaignAudience(campaign, campaignVersion);

  const sample = selected.slice(0, 12).map((item) => ({
    leadId: item.id,
    nome: clean(item.data.nome, 160) || "Lead",
    telefone: item.phone,
    stage: clean(item.data.pipelineStage, 80) || clean(item.data.stage, 80),
    origem: readLeadSource(item.data),
    blockedByConsent: item.decision === "opt_out",
    missingConsent: item.decision === "missing_consent",
    blockedByFrequency: item.decision === "frequency_cap",
    duplicatePhone: item.decision === "duplicate_phone",
  }));

  return {
    campaign,
    summary,
    sample,
    reviewToken,
  };
}

function recipientPhoneFingerprint(tenantId: string, leadId: string, phone: string) {
  return createChatOutboundFingerprint(["campaign-reviewed-phone-v1", tenantId, leadId, phone]);
}

const CAMPAIGN_BATCH_LEASE_MS = 15 * 60_000;
const finishedBatchStatuses = ["completed", "completed_with_failures", "failed"];

export async function dispatchOutboundCampaign(input: {
  tenantId: string;
  campaignId: string;
  actor: ChatDispatchActor;
  leadIds?: string[];
  runId?: string;
  accumulate?: boolean;
  batchJobId?: string;
  batchClaimId?: string;
  batchLeaseUntil?: number;
}) {
  if (!input.runId || !input.batchJobId || !Array.isArray(input.leadIds) || !input.leadIds.length || input.leadIds.length > 120) throw new Error("Use uma execucao e lote persistentes para enviar a campanha.");
  const batchRef = adminDb.collection("outbound_campaign_jobs").doc(input.batchJobId);
  if (input.batchClaimId) {
    const batch = await batchRef.get();
    if (batch.get("status") !== "processing" || batch.get("batchClaimId") !== input.batchClaimId ||
      batch.get("tenantId") !== input.tenantId || batch.get("runId") !== input.runId || batch.get("campaignId") !== input.campaignId ||
      createChatOutboundFingerprint([batch.get("leadIds")]) !== createChatOutboundFingerprint([input.leadIds])) {
      throw new Error("O lote foi assumido por outra execução.");
    }
  }
  const { campaignRef } = await loadCampaignContext(input);
  const runRef = adminDb.collection("outbound_campaign_runs").doc(input.runId), run = await runRef.get();
  const plan = run.data()?.admissionPlan as CampaignRunPlan | undefined;
  if (run.data()?.tenantId !== input.tenantId || run.data()?.campaignId !== input.campaignId || run.data()?.status === "cancelled" ||
    run.data()?.admissionProtocol !== 1 || !plan ||
    run.data()?.admissionPlanHash !== createChatOutboundFingerprint([plan])) throw new Error("Execucao de campanha antiga ou sem manifesto exige revisao antes de enviar.");
  const campaign = plan.campaign;
  if (campaign.deliveryMode === "template" && !campaign.templateName.trim()) {
    throw new Error("A campanha precisa de um template Meta aprovado para ser enviada.");
  }

  if (campaign.deliveryMode === "text" && !campaign.messageTemplate.trim()) {
    throw new Error("A campanha precisa de uma mensagem para ser enviada.");
  }

  const reviewedPhones = new Map(plan.jobs.flatMap(job => job.leadIds)
    .map((id, index) => [id, plan.recipientPhoneFingerprints?.[index]] as const));
  if (input.leadIds.some(id => typeof id !== "string" || !reviewedPhones.has(id)) || new Set(input.leadIds).size !== input.leadIds.length) throw new Error("Lote contem destinatarios fora do manifesto aceito.");
  const snapshots = await Promise.all(input.leadIds.map(id => adminDb.collection("leads").doc(id).get()));
  const matchedLeads = snapshots.map(doc => ({ id: doc.id, data: doc.data()?.tenantId === input.tenantId ? doc.data()! : null }));

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  let pending = 0;
  const pendingLeadIds: string[] = [];
  const recipientExceptions: CampaignRecipientException[] = [];
  const errors: Array<{ leadId: string; leadName: string; message: string }> = [];

  for (const item of matchedLeads) {
    if (input.batchLeaseUntil && Date.now() >= input.batchLeaseUntil) throw new Error("Prazo de processamento do lote esgotado.");
    try {
      await deliverCampaignRecipient({ tenantId: input.tenantId, campaignId: input.campaignId, runId: input.runId, leadId: item.id, actor: input.actor, prepare: async () => {
      if (!item.data) throw new CampaignRecipientBlockedError("Contato removido ou fora da empresa.", "recipient_unavailable");
      const phone = normalizePhone(clean(item.data.telefone, 40));
      if (!phone) throw new CampaignRecipientBlockedError("Contato sem telefone valido.", "recipient_unavailable");
      const reviewedPhone = reviewedPhones.get(item.id);
      if (reviewedPhone && reviewedPhone !== recipientPhoneFingerprint(input.tenantId, item.id, phone)) {
        throw new CampaignRecipientBlockedError("O telefone do contato mudou após a revisão.", "reviewed_phone_changed");
      }
      const compliance = evaluateWhatsAppBulkCompliance(item.data, { requireCampaignPermission: true });
      if (!compliance.allowed) throw new CampaignRecipientBlockedError(compliance.reason, "compliance");
      const renderedBodyParams = interpolateBodyParams(campaign.bodyParams, item.data);
      const renderedMessage =
        campaign.deliveryMode === "template"
          ? buildTemplateDisplayText({
              campaignName: campaign.name,
              templateName: campaign.templateName,
              languageCode: campaign.languageCode,
              bodyParams: renderedBodyParams,
              headerMedia: campaign.headerMedia,
              aiFollowup: campaign.aiFollowup,
            })
          : interpolateTemplate(campaign.messageTemplate, item.data);
      const payload: CampaignPayload = campaign.deliveryMode === "template"
        ? { kind: "template", text: renderedMessage, template: normalizeOutboundTemplate({ templateName: campaign.templateName, languageCode: campaign.languageCode, bodyParams: renderedBodyParams, headerMedia: campaign.headerMedia }) }
        : campaign.headerMedia?.link ? { kind: "media", text: renderedMessage, source: { url: campaign.headerMedia.link, type: campaign.headerMedia.type, filename: campaign.headerMedia.filename || "Material" } }
          : { kind: "text", text: renderedMessage };
      return { campaignId: input.campaignId, runId: input.runId!, leadId: item.id, channelId: campaign.channelId, phone, payload,
        leadName: clean(item.data.nome, 160) || "Lead", leadSource: readLeadSource(item.data),
        context: { campaignName: campaign.name, channel: "whatsapp", outboundType: campaign.deliveryMode,
          templateName: campaign.deliveryMode === "template" ? campaign.templateName : null,
          templateLanguage: campaign.deliveryMode === "template" ? campaign.languageCode : null,
          templateParams: campaign.deliveryMode === "template" ? renderedBodyParams : [],
          templateHeaderMedia: campaign.deliveryMode === "template" ? campaign.headerMedia : null,
          aiFollowup: enrichAiFollowupWithFlow(campaign.aiFollowup, campaign.automationFlow), automationFlow: campaign.automationFlow } };
      } });
      sent += 1;
    } catch (error) {
      if (error instanceof CampaignRecipientPendingError) {
        pending += 1;
        pendingLeadIds.push(item.id);
      } else {
        const code = error instanceof CampaignRecipientBlockedError ? error.reasonCode : "";
        const skippedReason = code === "reviewed_phone_changed" ? "phone_changed"
          : code === "recovery_changed" ? "recovery_changed"
          : code === "recipient_unavailable" ? "contact_unavailable"
            : code === "compliance" ? "compliance" : null;
        if (skippedReason) {
          skipped += 1;
          recipientExceptions.push({ leadId: item.id, status: "skipped", reason: skippedReason });
        } else {
          failed += 1;
          recipientExceptions.push({ leadId: item.id, status: "failed", reason: "delivery_failed" });
        }
      }
      errors.push({
        leadId: item.id,
        leadName: clean(item.data?.nome, 160) || "Lead",
        message: error instanceof Error ? error.message : "Falha ao enviar campanha.",
      });
    }
  }

  const summary = {
    sent,
    skipped,
    failed,
    pending,
    totalMatched: plan.summary.totalMatched,
    selectedByLimit: matchedLeads.length,
  };

  const status = pending ? "delivery_pending" : failed ? (sent ? "completed_with_failures" : "failed") : "completed";
  const dispatchError = errors[0]?.message || "Falha ao enviar uma ou mais mensagens deste lote.";
  const batchStatus = await adminDb.runTransaction(async tx => {
    const [batch, currentRun, currentCampaign] = await Promise.all([tx.get(batchRef), tx.get(runRef), tx.get(campaignRef)]);
    if (batch.data()?.tenantId !== input.tenantId || batch.data()?.runId !== input.runId || batch.data()?.campaignId !== input.campaignId ||
      createChatOutboundFingerprint([batch.data()?.leadIds]) !== createChatOutboundFingerprint([input.leadIds]) ||
      currentRun.data()?.tenantId !== input.tenantId || currentCampaign.data()?.tenantId !== input.tenantId) throw new Error("Resumo de campanha fora do lote original.");
    if (["completed", "failed", "cancelled"].includes(String(currentRun.data()?.status))) return null;
    if (input.batchClaimId && (batch.get("status") !== "processing" || batch.get("batchClaimId") !== input.batchClaimId ||
      currentCampaign.get("activeRunId") !== input.runId)) return null;

    const completing = Boolean(input.batchClaimId && !pending && batch.get("completionCounted") !== true);
    const jobs = completing ? await tx.get(adminDb.collection("outbound_campaign_jobs").where("runId", "==", input.runId).limit(501)) : null;
    const finish = jobs !== null && jobs.size === currentRun.get("totalJobs") &&
      Number(currentRun.get("summary.pending") || 0) - Number(batch.get("dispatchSummary.pending") || 0) === 0 &&
      jobs.docs.every(job => job.get("tenantId") === input.tenantId && job.get("campaignId") === input.campaignId &&
        (job.id === batchRef.id || finishedBatchStatuses.includes(String(job.get("status")))));
    const previous = batch.data()?.dispatchSummary || {}, runPatch: Record<string, unknown> = { status: currentRun.data()?.status === "paused" ? "paused" : "running", updatedAt: FieldValue.serverTimestamp() };
    const campaignPatch: Record<string, unknown> = { executionStatus: currentCampaign.data()?.status === "paused" ? "paused" : "running", lastRunAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
    for (const key of ["sent", "skipped", "failed", "pending"] as const) {
      const delta = summary[key] - Number(previous[key] || 0);
      runPatch[`summary.${key}`] = FieldValue.increment(delta); campaignPatch[`lastRunSummary.${key}`] = FieldValue.increment(delta);
    }
    if (errors.length) runPatch.errors = FieldValue.arrayUnion(...errors.slice(0, 20));
    if (completing) runPatch.completedJobs = FieldValue.increment(1);
    if (finish) {
      const totalFailed = Number(currentRun.get("summary.failed") || 0) + failed - Number(previous.failed || 0);
      const totalSent = Number(currentRun.get("summary.sent") || 0) + sent - Number(previous.sent || 0);
      const finalStatus = totalFailed > 0 && totalSent === 0 ? "failed" : "completed";
      Object.assign(runPatch, { status: finalStatus, completedAt: FieldValue.serverTimestamp() });
      Object.assign(campaignPatch, { executionStatus: finalStatus, activeRunId: null });
    }
    tx.update(batchRef, { dispatchSummary: summary, pendingLeadIds, recipientExceptions, updatedAt: FieldValue.serverTimestamp(),
      ...(input.batchClaimId ? {
        status, batchClaimId: FieldValue.delete(), batchLeaseUntil: FieldValue.delete(),
        dueAt: new Date(),
        error: pending || failed ? dispatchError : FieldValue.delete(),
        ...(!pending ? { completedAt: FieldValue.serverTimestamp(), completionCounted: true } : {}),
      } : {}),
    });
    tx.update(runRef, runPatch);
    if (currentCampaign.data()?.activeRunId === input.runId) tx.update(campaignRef, campaignPatch);
    return input.batchClaimId ? status : null;
  });

  return { campaign, summary, runId: runRef.id, errors, batchStatus };
}

async function planOutboundCampaign(input: {
  tenantId: string;
  campaignId: string;
  scheduledAt?: Date | null;
  reviewToken?: string | null;
}) {
  if (!input.reviewToken) throw new CampaignReviewChangedError("Rode a simulação e revise os destinatários antes de confirmar.");
  const { campaign, campaignVersion } = await loadCampaignContext(input);
  const { summary, eligiblePhones, reauthorizationByPhone, reviewToken } = await loadCampaignAudience(campaign, campaignVersion);
  if (reviewToken !== input.reviewToken) throw new CampaignReviewChangedError();
  if (!campaign.channelId) throw new Error("Escolha o numero remetente antes de agendar.");
  if (campaign.deliveryMode === "template" && !campaign.templateName.trim()) {
    throw new Error("Escolha um template Meta aprovado.");
  }
  if (campaign.deliveryMode === "text" && !campaign.messageTemplate.trim()) {
    throw new Error("Escreva a mensagem do disparo.");
  }

  if (!eligiblePhones.size) throw new Error("Nenhum contato apto para receber este disparo.");

  const baseDate =
    input.scheduledAt ||
    (campaign.scheduledAt ? new Date(campaign.scheduledAt) : null) ||
    new Date();
  const safeBaseDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
  const jobs = buildOutboundJobSchedule({
    leadIds: Array.from(eligiblePhones.keys()),
    sendRatePerMinute: campaign.sendRatePerMinute,
    startsAt: safeBaseDate,
  });

  const reauthorizations = [...eligiblePhones].flatMap(([id, phone]) => {
    const authorization = reauthorizationByPhone.get(phone);
    return authorization ? [[id, authorization] as const] : [];
  });
  return {
    campaign,
    campaignVersion,
    queued: eligiblePhones.size,
    jobs: jobs.map(job => ({ leadIds: job.leadIds, dueAt: job.dueAt.toISOString() })),
    recipientPhoneFingerprints: jobs.flatMap(job => job.leadIds.map(id =>
      recipientPhoneFingerprint(input.tenantId, id, eligiblePhones.get(id)!))),
    ...(reauthorizations.length ? { recipientReauthorizations: Object.fromEntries(reauthorizations) } : {}),
    scheduledAt: safeBaseDate.toISOString(),
    audienceExclusions: {
      blockedByConsent: summary.blockedByConsent,
      missingConsent: summary.missingConsent,
      blockedByFrequency: summary.blockedByFrequency,
      missingPhone: summary.missingPhone,
      duplicatePhone: summary.duplicatePhone,
    },
    summary: {
      sent: 0,
      skipped: summary.selectedByLimit - eligiblePhones.size,
      failed: 0,
      totalMatched: summary.matchedFilters,
      selectedByLimit: summary.selectedByLimit,
    },
  };
}

export async function enqueueOutboundCampaign(input: {
  tenantId: string; campaignId: string; actor: ChatDispatchActor;
  scheduledAt?: Date | null; clientRequestId?: string | null;
  reviewToken?: string | null;
}) {
  return admitCampaignRun({ ...input, plan: () => planOutboundCampaign(input) });
}

/** Reconcile matching outbox and recipient records without dispatching a message. */
async function reconcileOutboundCampaignBatch(ref: FirebaseFirestore.DocumentReference) {
  return adminDb.runTransaction(async tx => {
    const batch = (await tx.get(ref)).data();
    if (!batch || batch.status !== "delivery_pending" || Number(readTimestampMs(batch.dueAt) || 0) > Date.now()) return null;
    const { tenantId, campaignId, runId, leadIds } = batch;
    if ([tenantId, campaignId, runId].some(id => typeof id !== "string" || !id || id.includes("/"))
      || !Array.isArray(leadIds) || !leadIds.length || leadIds.length > 120) return null;
    const runRef = adminDb.collection("outbound_campaign_runs").doc(runId);
    const campaignRef = adminDb.collection("outbound_campaigns").doc(campaignId);
    const [runSnap, campaignSnap] = await Promise.all([tx.get(runRef), tx.get(campaignRef)]);
    const run = runSnap.data(), campaign = campaignSnap.data();
    if (!run || !campaign || run.tenantId !== tenantId || run.campaignId !== campaignId
      || campaign.tenantId !== tenantId || campaign.activeRunId !== runId || run.admissionProtocol !== 1
      || ["completed", "failed", "cancelled"].includes(String(run.status)) || !campaignBatchMatchesPlan(ref.id, batch, run)) return null;

    const previous = batch.dispatchSummary;
    const defer = () => tx.update(ref, { dueAt: new Date(Date.now() + 30_000), updatedAt: FieldValue.serverTimestamp() });
    if (!previous || !Number.isInteger(previous.pending) || previous.pending < 1
      || ![previous.sent, previous.failed, previous.skipped].every(count => Number.isInteger(count) && count >= 0)
      || previous.sent + previous.failed + previous.skipped + previous.pending !== leadIds.length) {
      defer();
      return null;
    }
    const tracked = Array.isArray(batch.pendingLeadIds) ? batch.pendingLeadIds : null;
    if (tracked ? tracked.length !== previous.pending || new Set(tracked).size !== tracked.length || tracked.some(id => !leadIds.includes(id))
      : previous.failed !== 0 || previous.skipped !== 0) {
      defer();
      return null;
    }
    const recipients = tracked || leadIds;
    const receipts = await tx.getAll(...recipients.map(leadId =>
      adminDb.collection("outbound_campaign_deliveries").doc(campaignDeliveryId(tenantId, runId, leadId))));
    const candidates = receipts.flatMap((snap, index) => {
      const receipt = snap.data(), leadId = recipients[index];
      if (!receipt || receipt.tenantId !== tenantId || receipt.campaignId !== campaignId || receipt.runId !== runId
        || receipt.leadId !== leadId || typeof receipt.outboundJobId !== "string" || !receipt.outboundJobId || receipt.outboundJobId.includes("/")) return [];
      if ((!receipt.sentAt || typeof receipt.metaMessageId !== "string" || !receipt.metaMessageId.trim()) &&
        receipt.status !== "failed" && receipt.status !== "skipped") return [];
      return [{ receipt, leadId, deliveryRef: snap.ref }];
    });
    const confirmed = new Set<string>();
    const rejected = new Map<string, { exception: CampaignRecipientException; deliveryRef: FirebaseFirestore.DocumentReference }>();
    if (candidates.length) {
      const jobs = await tx.getAll(...candidates.map(({ receipt }) => adminDb.collection("chat_outbound_jobs").doc(receipt.outboundJobId)));
      jobs.forEach((snap, index) => {
        const job = snap.data(), { receipt, leadId, deliveryRef } = candidates[index];
        if (!job || job.kind !== "campaign_delivery" || job.tenantId !== tenantId ||
          typeof receipt.chatId !== "string" || !receipt.chatId || job.chatId !== receipt.chatId ||
          typeof receipt.localMessageId !== "string" || !receipt.localMessageId || job.messageId !== receipt.localMessageId ||
          job.campaignDeliveryId !== deliveryRef.id) return;
        if (job.status === "completed" && receipt.sentAt && typeof receipt.metaMessageId === "string" &&
          receipt.metaMessageId.trim() && job.externalMessageId === receipt.metaMessageId) {
          confirmed.add(leadId);
          return;
        }
        if (job.status !== "dead_letter" || job.providerAttemptStartedAt || job.externalMessageId || job.reconciliationReason ||
          receipt.sentAt || receipt.metaMessageId || typeof job.errorCode !== "string" || !job.errorCode ||
          job.errorCode === "PROVIDER_OUTCOME_UNKNOWN" || job.errorCode !== receipt.deliveryErrorCode ||
          typeof receipt.requestFingerprint !== "string" || !receipt.requestFingerprint ||
          receipt.requestFingerprint !== job.requestFingerprint) return;
        const skipped = isCampaignComplianceBlockCode(job.errorCode);
        const status = skipped ? "skipped" : "failed";
        if (receipt.status !== status) return;
        rejected.set(leadId, { deliveryRef, exception: { leadId, status, reason: skipped ? "compliance" : "delivery_failed" } });
      });
    }
    // Older batches kept a count only. Settle rejections when prior recipients can be identified.
    if (!tracked && previous.sent > 0 && confirmed.size + rejected.size !== leadIds.length) rejected.clear();
    const recovered = tracked ? confirmed.size : Math.max(0, confirmed.size - previous.sent);
    const excluded = Array.from(rejected.values()).filter(item => item.exception.status === "skipped").length;
    const failures = rejected.size - excluded;
    const settled = recovered + rejected.size;
    if (!settled) {
      defer();
      return null;
    }
    const pending = previous.pending - settled, sent = previous.sent + recovered;
    const failed = previous.failed + failures, skipped = previous.skipped + excluded;
    if (pending < 0 || Number(run.summary?.pending || 0) < settled || Number(campaign.lastRunSummary?.pending || 0) < settled) {
      defer();
      return null;
    }
    const status = pending ? "delivery_pending" : failed ? (sent ? "completed_with_failures" : "failed") : "completed";
    const completed = pending === 0 && batch.completionCounted !== true;
    const runJobs = completed ? await tx.get(adminDb.collection("outbound_campaign_jobs").where("runId", "==", runId).limit(501)) : null;
    const finish = runJobs !== null && runJobs.size === run.totalJobs && Number(run.summary?.pending || 0) === settled
      && runJobs.docs.every(row => row.data().tenantId === tenantId && row.data().campaignId === campaignId
        && (row.id === ref.id || finishedBatchStatuses.includes(String(row.data().status))));
    const finalStatus = Number(run.summary?.sent || 0) + recovered === 0 && Number(run.summary?.failed || 0) + failures > 0 ? "failed" : "completed";
    for (const { deliveryRef } of rejected.values()) tx.update(deliveryRef, { settledBatchId: ref.id });
    tx.update(ref, { status, dispatchSummary: { ...previous, sent, failed, skipped, pending },
      ...(tracked || !previous.sent || !pending ? { pendingLeadIds: recipients.filter(id => !confirmed.has(id) && !rejected.has(id)) } : {}),
      ...(rejected.size ? { recipientExceptions: FieldValue.arrayUnion(...Array.from(rejected.values(), value => value.exception)) } : {}),
      ...(pending ? { dueAt: new Date(Date.now() + 30_000) } : {
        completedAt: FieldValue.serverTimestamp(), completionCounted: true,
        error: failed ? "Uma ou mais entregas da campanha falharam." : FieldValue.delete(),
      }), updatedAt: FieldValue.serverTimestamp() });
    tx.update(runRef, { "summary.sent": FieldValue.increment(recovered), "summary.pending": FieldValue.increment(-settled),
      "summary.failed": FieldValue.increment(failures), "summary.skipped": FieldValue.increment(excluded),
      ...(completed ? { completedJobs: FieldValue.increment(1) } : {}),
      ...(finish ? { status: finalStatus, completedAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() });
    tx.update(campaignRef, { "lastRunSummary.sent": FieldValue.increment(recovered), "lastRunSummary.pending": FieldValue.increment(-settled),
      "lastRunSummary.failed": FieldValue.increment(failures), "lastRunSummary.skipped": FieldValue.increment(excluded),
      ...(finish ? { executionStatus: finalStatus, activeRunId: null, lastRunAt: FieldValue.serverTimestamp() } : {}), updatedAt: FieldValue.serverTimestamp() });
    return status;
  });
}

export async function processOutboundCampaignJobs(input?: { limit?: number; tenantId?: string; runId?: string; dueOnly?: boolean }) {
  const limit = Math.max(1, Math.min(100, Number(input?.limit || 40)));
  const now = Date.now();
  function readBatches(status: "ready" | "delivery_pending" | "processing") {
    const queue = adminDb.collection("outbound_campaign_jobs").where("status", "==", status);
    // The frequent worker reads due timestamps only. The existing pass also checks legacy due-date representations.
    if (input?.dueOnly && !input.tenantId && !input.runId) {
      return queue.where("dueAt", "<=", new Date(now)).orderBy("dueAt", "asc").limit(limit).get();
    }
    return queue.orderBy("dueAt", "asc").limit(1000).get();
  }
  function isExpiredClaim(job: FirebaseFirestore.DocumentData, time: number) {
    if (job.batchClaimId) return Number(readTimestampMs(job.batchLeaseUntil) || 0) <= time;
    // An older deployment had no claim deadline. Give a previous worker time to finish.
    const lastActivity = Math.max(readTimestampMs(job.startedAt) || 0, readTimestampMs(job.updatedAt) || 0);
    return lastActivity + CAMPAIGN_BATCH_LEASE_MS <= time;
  }

  const [snap, interrupted] = await Promise.all([readBatches("ready"), readBatches("processing")]);
  const dueJobs = [...interrupted.docs.filter(doc => isExpiredClaim(doc.data(), now)), ...snap.docs]
    .filter((doc) => !input?.tenantId || clean(doc.data().tenantId, 180) === input.tenantId)
    .filter((doc) => !input?.runId || doc.data().runId === input.runId)
    .filter((doc) => {
      const dueAt = toIso(doc.data().dueAt);
      return !dueAt || new Date(dueAt).getTime() <= now;
    })
    .slice(0, limit);
  const results: Array<{ jobId: string; status: string; error?: string }> = [];

  const pending = await readBatches("delivery_pending").catch(error => {
      console.error("Não foi possível consultar os lotes pendentes:", error);
      return null;
    });
  const reconciliationBatches = (pending?.docs || []).filter(doc => (!input?.tenantId || doc.get("tenantId") === input.tenantId)
    && (!input?.runId || doc.get("runId") === input.runId) && Number(readTimestampMs(doc.get("dueAt")) || 0) <= now)
    .slice(0, dueJobs.length ? Math.floor(limit / 2) : limit);
  for (const batch of reconciliationBatches) {
    try {
      const status = await reconcileOutboundCampaignBatch(batch.ref);
      if (status) results.push({ jobId: batch.id, status });
    } catch (error) {
      console.error("Não foi possível reconciliar o lote da campanha:", error);
    }
  }

  for (const jobDoc of dueJobs.slice(0, limit - reconciliationBatches.length)) {
    const batchClaimId = randomUUID();
    const claimed = await adminDb.runTransaction(async (transaction) => {
      const fresh = await transaction.get(jobDoc.ref);
      const job = fresh.data();
      const time = Date.now();
      if (!job || (job.status !== "ready" && (job.status !== "processing" || !isExpiredClaim(job, time))) ||
        (readTimestampMs(job.dueAt) ?? 0) > time || (input?.tenantId && job.tenantId !== input.tenantId) ||
        (input?.runId && job.runId !== input.runId)) return null;
      const candidateRunId = clean(job.runId, 180);
      let matchedManifest = false;
      if (candidateRunId && candidateRunId === job.runId && !candidateRunId.includes("/")) {
        const run = await transaction.get(adminDb.collection("outbound_campaign_runs").doc(candidateRunId));
        if (run.exists && run.get("tenantId") === job.tenantId && run.get("campaignId") === job.campaignId) {
          if (run.get("status") === "cancelled") {
            transaction.update(jobDoc.ref, { status: "cancelled", batchClaimId: FieldValue.delete(),
              batchLeaseUntil: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
            return null;
          }
          matchedManifest = run.get("admissionProtocol") === 1 && campaignBatchMatchesPlan(jobDoc.id, job, run.data()!);
        }
      }
      const leaseUntil = time + CAMPAIGN_BATCH_LEASE_MS;
      transaction.set(
        jobDoc.ref,
        {
          status: "processing",
          attempts: FieldValue.increment(1),
          batchClaimId,
          batchLeaseUntil: new Date(leaseUntil),
          // Reuse the due-time query. Only batches verified against the manifest get a new due time.
          ...(matchedManifest ? { dueAt: new Date(leaseUntil) } : {}),
          startedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { job, leaseUntil, matchedManifest };
    });
    if (!claimed) continue;

    const { job, leaseUntil, matchedManifest } = claimed;
    async function closeClaim(status: "failed" | "paused", error?: string, pausedCampaign?: FirebaseFirestore.DocumentReference) {
      const closed = await adminDb.runTransaction(async tx => {
        const batch = await tx.get(jobDoc.ref);
        if (batch.get("status") !== "processing" || batch.get("batchClaimId") !== batchClaimId) return null;
        const next = pausedCampaign && (await tx.get(pausedCampaign)).get("status") !== "paused" ? "ready" : status;
        tx.update(jobDoc.ref, { status: next, ...(error ? { error } : {}), ...(job.dueAt ? { dueAt: job.dueAt } : {}),
          batchClaimId: FieldValue.delete(), batchLeaseUntil: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
        return next;
      });
      if (closed) results.push({ jobId: jobDoc.id, status: closed, ...(error ? { error } : {}) });
    }

    const tenantId = clean(job.tenantId, 180);
    const campaignId = clean(job.campaignId, 180);
    const runId = clean(job.runId, 180);
    if (!Array.isArray(job.leadIds) || !job.leadIds.length || job.leadIds.length > 120 ||
      job.leadIds.some(id => typeof id !== "string" || !id || id.length > 180 || id.trim() !== id || id.includes("/"))) {
      await closeClaim("failed", "invalid_campaign_recipients");
      continue;
    }
    if (!tenantId || !campaignId || !runId || job.tenantId !== tenantId || job.campaignId !== campaignId || job.runId !== runId ||
      [tenantId, campaignId, runId].some(id => id.includes("/"))) {
      await closeClaim("failed", "invalid_campaign_job_scope");
      continue;
    }
    const campaignRef = adminDb.collection("outbound_campaigns").doc(campaignId);
    const runRef = adminDb.collection("outbound_campaign_runs").doc(runId);
    const [campaignSnap, runSnap] = await Promise.all([campaignRef.get(), runRef.get()]);
    const campaignData = campaignSnap.data() as Record<string, unknown> | undefined;
    if (!campaignSnap.exists || clean(campaignData?.tenantId, 180) !== tenantId) {
      await closeClaim("failed", "campaign_not_found");
      continue;
    }
    if (!runSnap.exists || runSnap.data()?.tenantId !== tenantId || runSnap.data()?.campaignId !== campaignId || campaignData?.activeRunId !== runId ||
      ["completed", "failed", "cancelled"].includes(String(runSnap.data()?.status))) {
      await closeClaim("failed", "campaign_run_scope_or_activity_changed");
      continue;
    }
    if (!matchedManifest || !campaignBatchMatchesPlan(jobDoc.id, job, runSnap.data()!)) {
      await closeClaim("failed", "campaign_manifest_mismatch");
      continue;
    }
    if (clean(campaignData?.status, 20) === "paused") {
      await closeClaim("paused", undefined, campaignRef);
      continue;
    }

    try {
      const dispatch = await dispatchOutboundCampaign({
        tenantId,
        campaignId,
        runId,
        batchJobId: jobDoc.id,
        batchClaimId,
        batchLeaseUntil: leaseUntil,
        leadIds: job.leadIds,
        actor: {
          id: clean(job.createdBy, 180) || "outbound_worker",
          name: clean(job.createdByName, 180) || "Motor de disparos",
        },
        accumulate: true,
      });
      if (dispatch.batchStatus) results.push({
        jobId: jobDoc.id,
        status: dispatch.batchStatus,
        ...(dispatch.summary.failed ? { error: dispatch.errors[0]?.message } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "outbound_job_failed";
      const retry = await adminDb.runTransaction(async tx => {
        const batch = await tx.get(jobDoc.ref);
        if (batch.get("status") !== "processing" || batch.get("batchClaimId") !== batchClaimId) return false;
        const minutes = Math.min(15, Number(batch.get("attempts") || 1));
        tx.update(jobDoc.ref, { status: "ready", error: message, dueAt: new Date(Date.now() + minutes * 60_000),
          batchClaimId: FieldValue.delete(), batchLeaseUntil: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
        return true;
      });
      if (retry) results.push({ jobId: jobDoc.id, status: "retry", error: message });
    }
  }

  return { processed: results.length, results };
}
