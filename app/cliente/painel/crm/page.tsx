"use client";

import Link from "next/link";
import { commercialHref, commercialReturn } from "@/lib/client-commercial-navigation";
import type { CommercialCrmFieldGroup } from "@/lib/commercial-operating-plan";
import { OpportunityConversationFields } from "./opportunity-conversation-fields";
import { CrmAppointmentCard } from "./crm-appointment-card";
import { CrmPostSaleCard } from "./crm-post-sale-card";
import { isPostSaleWon, latestPostSaleOrder, postSaleOrderState } from "@/lib/crm-post-sale";
import { commercialValueCoverage, type CommercialRecordIdentity } from "@/lib/crm-commercial-record";
import { commercialEvidenceFacts } from "@/lib/crm-field-evidence";
import { MAX_LEAD_ASSIGNMENT_BATCH } from "@/lib/lead-assignment";
import { CommercialQualificationReview } from "@/components/client/commercial-qualification-review";
import { CommercialReadNotice } from "@/components/client/commercial-read-notice";
import { CommercialReadReview } from "@/components/client/commercial-read-review";
import { CrmDetailRequests, crmDetailScope, reconcileCrmStageDraft } from "@/lib/crm-detail-refresh";
import { CommercialEvidenceFact, CommercialMediaInsight } from "@/components/client/commercial-evidence-fact";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  DollarSign,
  Bot,
  Ellipsis,
  FileText,
  GripVertical,
  Loader2,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  Upload,
  UsersRound,
  X,
} from "lucide-react";
import { readClientPreference, writeClientPreference } from "@/lib/client-storage";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { CommercialActivities } from "@/app/cliente/painel/components/commercial-activities";
import type { CommercialActivity } from "@/lib/crm-activity";
import {
  CrmAvatar,
  CrmBadge,
  CrmButton,
  CrmEmpty,
  CrmInput,
  CrmLinkButton,
  CrmMetric,
  CrmNotice,
  CrmPanel,
  CrmSectionTitle,
  CrmSelect,
  CrmTabs,
  CrmTextarea,
  CrmWorkspace,
  formatCrmDate,
  formatCrmMoney,
  toCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";
import { getPipelineStageLabel as resolvePipelineStageLabel, normalizePipelineStageId, type PipelineStageDefinition } from "@/lib/pipeline";
import { CrmStageEditor } from "./crm-stage-editor";
import { crmPipelineStageOptions } from "@/lib/crm-pipeline-view";
import type { SalesJourneyRecommendation } from "@/lib/sales-journey";
import { deriveEcommerceOrderJourney, type EcommerceOrderJourneyState } from "@/lib/ecommerce-journey";
import { inferClientAccessProfile } from "@/lib/client-access-profiles";
import styles from "./customers.module.css";

const ECOMMERCE_JOURNEY_LABELS: Record<EcommerceOrderJourneyState, string> = {
  order_created: "Aguardando pagamento",
  payment_confirmed: "Pagamento confirmado",
  fulfillment_pending: "Preparando envio",
  shipped: "Pedido enviado",
  delivered: "Pedido entregue",
  partially_refunded: "Reembolso parcial",
  cancelled: "Pedido cancelado",
  refunded: "Pedido estornado",
};

const ECOMMERCE_ACTION_LABELS: Record<string, string> = {
  purchase_confirmation: "Confirmar compra",
  tracking_available: "Enviar rastreio",
  abandoned_cart_recovery: "Recuperar carrinho",
  post_purchase_upsell: "Pos-venda e recompra",
};

function ecommerceActionLabel(value: unknown) {
  const key = String(value || "");
  return ECOMMERCE_ACTION_LABELS[key] || "Acao de ecommerce";
}

function ecommerceJourneyState(value: unknown, paymentStatus?: unknown, fulfillmentStatus?: unknown) {
  const saved = String(value || "") as EcommerceOrderJourneyState;
  return ECOMMERCE_JOURNEY_LABELS[saved]
    ? saved
    : deriveEcommerceOrderJourney({ paymentStatus, fulfillmentStatus }).state;
}

function ecommerceJourneyLabel(value: unknown, paymentStatus?: unknown, fulfillmentStatus?: unknown) {
  const state = ecommerceJourneyState(value, paymentStatus, fulfillmentStatus);
  return ECOMMERCE_JOURNEY_LABELS[state] || "Pedido em andamento";
}

function ecommerceJourneyTone(value: unknown, paymentStatus?: unknown, fulfillmentStatus?: unknown): "red" | "green" | "orange" {
  const state = ecommerceJourneyState(value, paymentStatus, fulfillmentStatus);
  if (state === "cancelled" || state === "refunded") return "red";
  if (state === "delivered" || state === "payment_confirmed") return "green";
  return "orange";
}

type LeadTask = {
  id: string;
  title?: string;
  type?: string;
  status?: string;
  priority?: string;
  dueAt?: unknown;
  source?: string;
  metadata?: { workflow?: string };
};

type LeadNote = {
  id: string;
  text?: string;
  authorName?: string;
  createdAt?: unknown;
};

type RelatedChat = {
  id: string;
  contactName?: string;
  contactPhone?: string;
  channel?: string;
  status?: string;
  priority?: string;
  ownerName?: string;
  lastMessage?: string;
  lastMessageTime?: unknown;
  unreadCount?: number;
};

type LeadQualification = {
  score?: number;
  label?: string;
  recommendedStage?: string;
  nextAction?: string;
};

type LeadCommercialDossier = {
  id?: string;
  title?: string;
  status?: string;
  trigger?: string;
  triggerLabel?: string;
  leadName?: string | null;
  company?: string | null;
  source?: string | null;
  score?: number | null;
  temperature?: string | null;
  objective?: string | null;
  recommendedOffer?: string | null;
  nextAction?: string | null;
  diagnosis?: string | null;
  personalizedPlan?: string | null;
  sellerNextMove?: string | null;
  materialToSend?: string | null;
  proposalOutline?: string | null;
  summary?: string;
  sellerBrief?: string;
  painPoints?: string[];
  objections?: string[];
  talkingPoints?: string[];
  questionsToAsk?: string[];
  recentConversation?: string[];
  markdown?: string;
  sourceChatId?: string | null;
  appointmentId?: string | null;
  updatedByName?: string | null;
  updatedAt?: unknown;
};

type LeadDocument = {
  id: string;
  type?: string;
  title?: string;
  status?: string;
  triggerLabel?: string;
  appointmentId?: string | null;
  sourceChatId?: string | null;
  summary?: string | Record<string, unknown>;
  sellerBrief?: string;
  markdown?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
};

type LeadItem = Partial<CommercialRecordIdentity> & {
  id: string;
  nome?: string;
  email?: string;
  telefone?: string;
  photoUrl?: string;
  profilePhotoUrl?: string;
  contactPhotoUrl?: string;
  empresa?: string;
  origem?: string;
  channel?: string;
  sourceLabel?: string;
  sourceType?: string;
  campaignName?: string;
  campaignId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  gclid?: string;
  fbclid?: string;
  first_touch?: Record<string, unknown>;
  last_touch?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  customFields?: Record<string, string | number | boolean | null>;
  aiLatestMediaInsight?: unknown;
  aiCommercialReadState?: unknown;
  status?: string;
  pipelineStage?: string;
  stage?: string;
  owner?: string;
  ownerId?: string;
  score?: number | null;
  heat?: string;
  priority?: string;
  potentialValue?: number | null;
  tags?: string[];
  notes?: string;
  qualification?: LeadQualification;
  aiFieldEvidence?: Record<
    string,
    {
      value?: string;
      source?: "agent_extracted" | "conversation_context" | "derived" | string;
      confidence?: number;
      intent?: string | null;
      stateAfter?: string | null;
      nextAction?: string | null;
      capturedAt?: unknown;
    }
  >;
  aiCaptureChecklist?: {
    nome?: boolean;
    tipoEmpresa?: boolean;
    objetivo?: boolean;
    orcamento?: boolean;
    urgencia?: boolean;
    decisor?: boolean;
    canaisAtuais?: boolean;
    cidade?: boolean;
    tamanhoTime?: boolean;
    servicoInteresse?: boolean;
    updatedAt?: unknown;
  };
  aiConversationStage?: string;
  aiNextAction?: string;
  aiRecommendedOffer?: string;
  aiResponseGoal?: string;
  aiCommercialTemperature?: string;
  aiLeadSummary?: string;
  aiPlannerConfidence?: number | null;
  commercialState?: {
    ecommerceCustomerId?: string | null;
    ecommerceCustomerOrders?: number | null;
    ecommerceCustomerLifetimeValue?: number | null;
    ecommerceCustomerRecentProducts?: string[];
    ecommerceRecommendedOfferId?: string | null;
    ecommerceRecommendedOfferName?: string | null;
    ecommerceRecommendedOfferCheckoutUrl?: string | null;
    ecommerceRecommendationRelation?: "cross_sell" | "upsell" | "next_offer" | null;
  };
  commercialDossier?: LeadCommercialDossier | null;
  commercialDossierUpdatedAt?: unknown;
  salesJourney?: SalesJourneyRecommendation | null;
  createdAt?: unknown;
  updatedAt?: unknown;
  chatSummary?: {
    total?: number;
    open?: number;
    pending?: number;
    resolved?: number;
    unresolved?: number;
    highPriority?: number;
    unassigned?: number;
    lastInteractionAt?: unknown;
  } | null;
};

type LeadDetailPayload = {
  lead: LeadItem;
  commercialCaseFields?: CommercialCrmFieldGroup[];
  notes?: LeadNote[];
  tasks?: LeadTask[];
  documents?: LeadDocument[];
  relatedChats?: RelatedChat[];
  timeline?: Array<{
    id: string;
    title?: string;
    detail?: string;
    type?: string;
    createdAt?: unknown;
  }>;
  conversationSummary?: {
    total?: number;
    open?: number;
    pending?: number;
    resolved?: number;
    highPriority?: number;
    unassigned?: number;
    lastInteractionAt?: unknown;
  };
  orders?: Array<{
    id: string;
    provider?: string;
    orderNumber?: string;
    totalPrice?: number | null;
    currency?: string;
    status?: string;
    paymentStatus?: string;
    fulfillmentStatus?: string;
    journeyState?: EcommerceOrderJourneyState;
    trackingCode?: string;
    trackingUrl?: string;
    checkoutUrl?: string;
    purchasedProductNames?: string[];
    orderedAt?: unknown;
    updatedAt?: unknown;
    createdAt?: unknown;
  }>;
  ecommerceActions?: Array<{
    id: string;
    type?: "purchase_confirmation" | "tracking_available" | "abandoned_cart_recovery" | "post_purchase_upsell";
    title?: string;
    detail?: string;
    status?: "pending" | "sent" | "done" | "dismissed" | string;
    customerName?: string;
    updatedAt?: unknown;
    createdAt?: unknown;
  }>;
  qualification?: LeadQualification;
  stagePolicy?: {
    stageLabel?: string;
    ownerName?: string | null;
    slaBreached?: boolean;
  };
  salesJourney?: SalesJourneyRecommendation | null;
  error?: string;
};

type LeadImportPayload = {
  ok?: boolean;
  summary?: {
    created?: number;
    updated?: number;
    skipped?: number;
    errors?: number;
  };
  error?: string;
};

type MetricsSummaryPayload = {
  operations?: {
    teamPerformance?: Array<{
      ownerId?: string;
      ownerName?: string;
      activeChats?: number;
      overdueChats?: number;
      pendingChats?: number;
      totalLeads?: number;
      wonLeads?: number;
      winRate?: number;
      avgFirstResponseMinutes?: number;
      responseSamples?: number;
    }>;
  };
};

type TenantUserOption = {
  userId?: string;
  name?: string;
  email?: string;
  role?: string;
  status?: string;
  accessProfile?: string;
  capabilities?: string[];
  presenceState?: string;
  lastSeenAt?: unknown;
};

type SellerPresence = "online" | "away" | "offline";

function sellerPresence(item: TenantUserOption): SellerPresence {
  const lastSeenAt = toCrmDate(item.lastSeenAt)?.getTime() || 0;
  const age = Date.now() - lastSeenAt;
  if (item.presenceState === "online" && age <= 90_000) return "online";
  if (age <= 5 * 60_000 && item.presenceState !== "offline") return "away";
  return "offline";
}

function presenceLabel(value: SellerPresence) {
  if (value === "online") return "online agora";
  if (value === "away") return "ausente";
  return "offline";
}

type ViewKey = "list" | "pipeline" | "analytics";
type PhoneView = Exclude<ViewKey, "analytics">;

type StageChange = {
  leadId: string;
  leadName: string;
  from: string;
  to: string;
  actor: string;
  action: string;
};

const phoneMediaQuery = "(max-width: 767px)";

function observePhoneViewport(onChange: () => void) {
  const media = window.matchMedia(phoneMediaQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function isPhoneViewport() {
  return window.matchMedia(phoneMediaQuery).matches;
}

function defaultServerPhoneViewport() {
  return false;
}
const CRM_PAGE_SIZE = 80;
type FocusFilter = "all" | "today" | "needs_response" | "proposal" | "no_owner" | "hot";

const EMPTY_LEAD_FORM = {
  nome: "",
  email: "",
  telefone: "",
  empresa: "",
  origem: "manual",
  channel: "manual",
  priority: "medium",
  heat: "morno",
  potentialValue: "",
  notes: "",
};

const heatOptions = ["frio", "morno", "quente"];
const priorityOptions = ["low", "medium", "high"];
const wonStageIds = new Set(["ganho", "won", "closed_won"]);

function heatTone(value?: string) {
  const normalized = String(value || "").toLowerCase();
  if (normalized === "quente") return "red" as const;
  if (normalized === "morno") return "orange" as const;
  if (normalized === "frio") return "neutral" as const;
  return "blue" as const;
}

function normalizeStage(lead: LeadItem) {
  return normalizePipelineStageId(lead.pipelineStage || lead.stage || "captado");
}

function ownerKey(lead: LeadItem) {
  return String(lead.ownerId || lead.owner || "").trim();
}

function ownerName(lead: LeadItem) {
  return cleanCrmText(lead.owner, 80) || "Sem responsavel";
}

function leadChannel(lead: LeadItem) {
  return (
    cleanCrmText(lead.channel, 60) ||
    cleanCrmText(lead.sourceType, 60) ||
    cleanCrmText(lead.utmSource, 60) ||
    cleanCrmText(lead.origem, 60) ||
    "nao_registrado"
  ).toLowerCase();
}

function formatChannel(value: string) {
  const labels: Record<string, string> = {
    whatsapp: "WhatsApp",
    instagram: "Instagram",
    messenger: "Messenger",
    facebook: "Facebook",
    meta: "Meta",
    google: "Google",
    site_chat: "Chat do site",
    site_form: "Formulario",
    nao_registrado: "Sem origem",
  };
  return labels[value] || value.replaceAll("_", " ");
}

function formatResponseTime(minutes?: number, samples?: number) {
  if (!samples || !Number.isFinite(minutes) || !minutes) return "sem amostra";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  return `${(minutes / 60).toFixed(1)} h`;
}

function isToday(value: unknown) {
  const date = toCrmDate(value);
  if (!date) return false;
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

function leadNeedsResponse(lead: LeadItem) {
  return Number(lead.chatSummary?.pending || lead.chatSummary?.unresolved || 0) > 0 || Number(lead.chatSummary?.highPriority || 0) > 0;
}

function leadPhotoUrl(lead?: LeadItem | null) {
  if (!lead) return null;
  const customFields = readCrmRecord(lead.customFields);
  return (
    cleanCrmText(lead.photoUrl, 1000) ||
    cleanCrmText(lead.profilePhotoUrl, 1000) ||
    cleanCrmText(lead.contactPhotoUrl, 1000) ||
    cleanCrmText(customFields.photoUrl, 1000) ||
    cleanCrmText(customFields.profilePhotoUrl, 1000) ||
    cleanCrmText(customFields.contactPhotoUrl, 1000) ||
    null
  );
}

function cleanCrmText(value: unknown, max = 180) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function readCrmRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function resolveLeadAttribution(lead?: LeadItem | null) {
  const attribution = readCrmRecord(lead?.attribution);
  const firstTouch = readCrmRecord(lead?.first_touch || attribution.firstTouch);
  const lastTouch = readCrmRecord(lead?.last_touch || attribution.lastTouch);
  const customFields = readCrmRecord(lead?.customFields);
  const source =
    cleanCrmText(lead?.sourceLabel) ||
    cleanCrmText(lead?.origem) ||
    cleanCrmText(lead?.utmSource || attribution.source || lastTouch.source || firstTouch.source) ||
    cleanCrmText(lead?.channel);
  const medium = cleanCrmText(lead?.utmMedium || attribution.medium || lastTouch.medium || firstTouch.medium);
  const campaign =
    cleanCrmText(lead?.campaignName) ||
    cleanCrmText(lead?.utmCampaign || attribution.campaign || lastTouch.campaign || firstTouch.campaign) ||
    cleanCrmText(customFields.campaign || customFields.utm_campaign);
  const content = cleanCrmText(lead?.utmContent || attribution.content || lastTouch.content || firstTouch.content);
  const clickId =
    cleanCrmText(lead?.gclid || attribution.gclid || lastTouch.gclid || firstTouch.gclid) ||
    cleanCrmText(lead?.fbclid || attribution.fbclid || lastTouch.fbclid || firstTouch.fbclid);

  return {
    source: source || "Nao registrado",
    medium: medium || "Nao registrado",
    campaign: campaign || "Sem campanha",
    content: content || "Sem criativo",
    clickId: clickId ? "Registrado" : "Nao registrado",
    firstTouchLabel:
      cleanCrmText(firstTouch.campaign || firstTouch.source || firstTouch.sourceLabel) || "Nao registrado",
    lastTouchLabel:
      cleanCrmText(lastTouch.campaign || lastTouch.source || lastTouch.sourceLabel) || "Nao registrado",
  };
}

function resolveLeadAiEvidence(lead?: LeadItem | null) {
  return commercialEvidenceFacts(lead);
}

function formatAiAction(value?: string | null) {
  const clean = cleanCrmText(value, 120);
  if (!clean) return "Definir proxima acao comercial";
  const labels: Record<string, string> = {
    assumir_handoff_humano: "Humano deve assumir",
    qualificar_contexto_minimo: "Qualificar melhor",
    aprofundar_oportunidade: "Aprofundar oportunidade",
    tratar_objecao_suave: "Tratar objecao",
    preparar_proposta_comercial: "Preparar proposta",
    agendar_proximo_passo: "Agendar proximo passo",
    conduzir_para_proximo_passo: "Conduzir proximo passo",
  };
  return labels[clean] || clean.replaceAll("_", " ");
}

function getTemperatureTone(value?: string | null) {
  const normalized = cleanCrmText(value, 40).toLowerCase();
  if (normalized === "hot") return "red" as const;
  if (normalized === "warm") return "orange" as const;
  if (normalized === "cold") return "neutral" as const;
  return "blue" as const;
}

function formatTemperature(value?: string | null) {
  const normalized = cleanCrmText(value, 40).toLowerCase();
  if (normalized === "hot") return "quente";
  if (normalized === "warm") return "morno";
  if (normalized === "cold") return "frio";
  return "em leitura";
}

function formatLeadDocumentType(value?: string) {
  const normalized = cleanCrmText(value, 80).toLowerCase();
  const labels: Record<string, string> = {
    commercial_dossier: "Dossie comercial",
    assisted_meeting: "Reuniao assistida",
    meeting_summary: "Resumo de reuniao",
    lead_summary: "Resumo do lead",
  };
  return labels[normalized] || cleanCrmText(value, 80) || "Documento IA";
}

function getLeadDocumentTitle(document: LeadDocument) {
  return (
    cleanCrmText(document.title, 120) ||
    formatLeadDocumentType(document.type || document.id) ||
    "Documento gerado pela IA"
  );
}

function getLeadDocumentSummary(document: LeadDocument) {
  if (typeof document.summary === "string") return cleanCrmText(document.summary, 260);
  if (document.summary && typeof document.summary === "object") {
    const summary = document.summary as Record<string, unknown>;
    return (
      cleanCrmText(summary.executiveSummary, 260) ||
      cleanCrmText(summary.summary, 260) ||
      cleanCrmText(summary.nextStep, 260) ||
      cleanCrmText(summary.recommendedStage, 260)
    );
  }
  return (
    cleanCrmText(document.sellerBrief, 260) ||
    cleanCrmText(String(document.markdown || "").replace(/[#*_`>|-]/g, " "), 260) ||
    "Documento salvo pela IA para orientar o atendimento comercial."
  );
}

function getLeadDocumentBody(document: LeadDocument) {
  const summary = getLeadDocumentSummary(document);
  return cleanCrmText(document.markdown, 5000) || summary;
}

export default function ClienteCrmPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadFromQuery = searchParams.get("leadId");
  const viewFromQuery = searchParams.get("view");
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const phoneViewport = useSyncExternalStore(observePhoneViewport, isPhoneViewport, defaultServerPhoneViewport);
  const phoneViewKey = tenant?.tenantId && tenant.userId ? `cyprian:crm-view:${tenant.tenantId}:${tenant.userId}` : "";
  const [phonePreference, setPhonePreference] = useState<{ key: string; view: PhoneView } | null>(null);
  useEffect(() => {
    if (!phoneViewport || !phoneViewKey) return;
    if (viewFromQuery === "list" || viewFromQuery === "pipeline") {
      writeClientPreference(phoneViewKey, viewFromQuery);
      setPhonePreference({ key: phoneViewKey, view: viewFromQuery });
    } else {
      setPhonePreference({ key: phoneViewKey, view: readClientPreference(phoneViewKey) === "pipeline" ? "pipeline" : "list" });
    }
  }, [phoneViewport, phoneViewKey, viewFromQuery]);
  const view: ViewKey = viewFromQuery === "list" || viewFromQuery === "pipeline" || viewFromQuery === "analytics"
    ? viewFromQuery
    : phoneViewport && phonePreference?.key === phoneViewKey ? phonePreference.view : "list";
  const canOperate = hasCapability("edit_leads");
  const canManageProposals = hasCapability("manage_commercial");
  const commercialBack = commercialReturn(searchParams, tenant?.tenantId, leadFromQuery);

  function leadDestination(
    page: "agenda" | "proposals" | "inbox",
    leadId: string,
    options: { create?: "return" | "proposal"; chatId?: string } = {},
  ) {
    const origin = commercialReturn(searchParams, tenant?.tenantId, leadId);
    if (page === "inbox" && !options.chatId && origin?.page === "inbox") return origin.href;
    const returnTo = origin?.href || commercialHref("crm", { tenantId: tenant?.tenantId, leadId, view });
    return commercialHref(page, { tenantId: tenant?.tenantId, leadId, returnTo, ...options });
  }
  const canManagePipeline = hasCapability("manage_pipeline");
  const canMoveStage = canOperate || canManagePipeline;
  const canManageAssignments = canOperate && (hasCapability("view_team_records") || hasCapability("manage_users") || hasCapability("manage_settings"));

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [totalLeadCount, setTotalLeadCount] = useState(0);
  const [nextLeadOffset, setNextLeadOffset] = useState<number | null>(null);
  const [stages, setStages] = useState<PipelineStageDefinition[]>([]);
  const activePipelineTenant = useRef(tenant?.tenantId);
  activePipelineTenant.current = tenant?.tenantId;
  const getPipelineStageLabel = useCallback((id: string) => resolvePipelineStageLabel(id, stages), [stages]);
  const [metricsSummary, setMetricsSummary] = useState<MetricsSummaryPayload>({});
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(leadFromQuery);
  const [detailRecord, setDetail] = useState<(LeadDetailPayload & { requestScope: string }) | null>(null);
  const [stageEditorTenant, setStageEditorTenant] = useState<string | null>(null);
  const [pipelineCoverage, setPipelineCoverage] = useState<{
    tenantId: string;
    occupied: Set<string>;
    overdue: Set<string>;
    hasMore: boolean;
  } | null>(null);
  const [draggedLeadId, setDraggedLeadId] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [stageFilter, setStageFilter] = useState("all");
  const [heatFilter, setHeatFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");
  const [focusFilter, setFocusFilter] = useState<FocusFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [savingStage, setSavingStage] = useState(false);
  const [stageChange, setStageChange] = useState<StageChange | null>(null);
  const stageDialog = useRef<HTMLDialogElement>(null);
  const stageWritePending = useRef(false);
  const stageActor = `${tenant?.tenantId ?? ""}:${tenant?.userId ?? ""}`;
  const activeStageActor = useRef(stageActor);
  activeStageActor.current = stageActor;
  const [nextRegisteredActivity, setNextRegisteredActivity] = useState<CommercialActivity | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [savingLead, setSavingLead] = useState(false);
  const [savingQuickFollowUp, setSavingQuickFollowUp] = useState(false);
  const quickFollowUpPending = useRef(false);
  const [savingNewLead, setSavingNewLead] = useState(false);
  const [updatingEcommerceActionId, setUpdatingEcommerceActionId] = useState<string | null>(null);
  const [deletingLeads, setDeletingLeads] = useState(false);
  const [distributingLeads, setDistributingLeads] = useState(false);
  const [sellerOptions, setSellerOptions] = useState<Array<{ id: string; name: string; presence: SellerPresence; lastSeenAt?: unknown }>>([]);
  const [assignmentSellerId, setAssignmentSellerId] = useState("");
  const [showLeadDrawer, setShowLeadDrawer] = useState(false);
  const [isDesktopCrmViewport, setIsDesktopCrmViewport] = useState(false);
  const [showDesktopDetails, setShowDesktopDetails] = useState(Boolean(leadFromQuery));
  const boardRef = useRef<HTMLDivElement>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastAssignmentAuditId, setLastAssignmentAuditId] = useState<string | null>(null);
  const assignmentRequest = useRef<{signature: string; key: string} | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [nextStage, setNextStage] = useState("captado");
  const [noteText, setNoteText] = useState("");
  const [editing, setEditing] = useState(false);
  const [reviewingQualification, setReviewingQualification] = useState(false);
  const [creatingLead, setCreatingLead] = useState(false);
  const [leadForm, setLeadForm] = useState({ ...EMPTY_LEAD_FORM });
  const [newLeadForm, setNewLeadForm] = useState({ ...EMPTY_LEAD_FORM, pipelineStage: "captado" });
  const detailRequests = useRef(new CrmDetailRequests());
  const detailScope = crmDetailScope(tenant?.tenantId, tenant?.userId, selectedLeadId);
  const detail = detailRecord?.requestScope === detailScope ? detailRecord : null;
  const currentDetailScope = useRef(detailScope);
  currentDetailScope.current = detailScope;
  const pauseDetailRefresh = useRef(false);
  pauseDetailRefresh.current = editing || reviewingQualification || savingLead || savingStage || savingNote || deletingLeads || distributingLeads || importing || Boolean(updatingEcommerceActionId);
  const previousStageRecord = useRef<{ id: string; stage: string } | null>(null);
  const [detailSync, setDetailSync] = useState<{ scope: string; checkedAt: number; failed: boolean } | null>(null);

  const load = useCallback(async () => {
    if (!tenant?.tenantId) return;
    setLoading(true);
    setError(null);
    try {
      const [leadsRes, pipelineRes] = await Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/leads?limit=${CRM_PAGE_SIZE}&view=compact`),
        authedFetch(`/api/tenant/${tenant.tenantId}/pipeline`),
      ]);
      const leadsPayload = (await leadsRes.json()) as {
        items?: LeadItem[];
        error?: string;
        pagination?: { total?: number; nextOffset?: number | null; hasMore?: boolean };
      };
      const pipelinePayload = (await pipelineRes.json().catch(() => ({}))) as {
        stages?: PipelineStageDefinition[];
        columns?: { stage: PipelineStageDefinition; count: number; items: { id: string; slaBreached?: boolean }[] }[];
        coverage?: { hasMore?: boolean };
        error?: string;
      };
      if (!leadsRes.ok || leadsPayload.error) throw new Error(leadsPayload.error || "Falha ao carregar CRM.");
      if (!pipelineRes.ok || pipelinePayload.error || !Array.isArray(pipelinePayload.stages)) throw new Error(pipelinePayload.error || "Nao foi possivel carregar as etapas do funil.");
      if (activePipelineTenant.current !== tenant.tenantId) return;
      const nextLeads = leadsPayload.items || [];
      setLeads(nextLeads);
      setTotalLeadCount(Number(leadsPayload.pagination?.total ?? nextLeads.length));
      setNextLeadOffset(leadsPayload.pagination?.hasMore ? Number(leadsPayload.pagination.nextOffset || nextLeads.length) : null);
      setStages(pipelinePayload.stages);
      const columns = pipelinePayload.columns;
      setPipelineCoverage(columns ? {
        tenantId: tenant.tenantId,
        occupied: new Set(columns.filter((column) => column.count > 0).map((column) => column.stage.id)),
        overdue: new Set(columns.flatMap((column) => column.items.filter((item) => item.slaBreached).map((item) => item.id))),
        hasMore: pipelinePayload.coverage?.hasMore !== false,
      } : null);
      setSelectedLeadId((current) => current || nextLeads[0]?.id || null);
      // Metricas sao importantes para decisao, mas nao devem atrasar a lista
      // e o funil. Carregam assim que a operacao ja esta visivel.
      void authedFetch(`/api/tenant/${tenant.tenantId}/metrics-summary`)
        .then(async (metricsRes) => {
          if (!metricsRes.ok) return;
          const metricsPayload = (await metricsRes.json().catch(() => ({}))) as MetricsSummaryPayload;
          setMetricsSummary(metricsPayload || {});
        })
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar CRM.");
    } finally {
      setLoading(false);
    }
  }, [tenant?.tenantId]);

  const loadSellerOptions = useCallback(async () => {
    if (!tenant?.tenantId || !canManageAssignments) {
      setSellerOptions([]);
      return;
    }
    try {
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/users`);
      const payload = await response.json().catch(() => ({})) as { items?: TenantUserOption[] };
      if (!response.ok) return;
      const sellers = (payload.items || [])
        .filter((item) => item.status !== "blocked" && inferClientAccessProfile(item).id === "seller")
        .map((item) => ({
          id: String(item.userId || "").trim(),
          name: String(item.name || item.email || "Vendedor").trim(),
          presence: sellerPresence(item),
          lastSeenAt: item.lastSeenAt,
        }))
        .filter((item) => item.id)
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      setSellerOptions(sellers);
      setAssignmentSellerId((current) => current && sellers.some((seller) => seller.id === current) ? current : sellers[0]?.id || "");
    } catch {
      setSellerOptions([]);
    }
  }, [canManageAssignments, tenant?.tenantId]);

  const loadMoreLeads = useCallback(async () => {
    if (!tenant?.tenantId || nextLeadOffset === null || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads?limit=${CRM_PAGE_SIZE}&view=compact&offset=${encodeURIComponent(String(nextLeadOffset))}`
      );
      const payload = (await res.json()) as {
        items?: LeadItem[];
        error?: string;
        pagination?: { total?: number; nextOffset?: number | null; hasMore?: boolean };
      };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao carregar mais clientes.");
      const incoming = payload.items || [];
      setLeads((current) => {
        const byId = new Map(current.map((lead) => [lead.id, lead]));
        incoming.forEach((lead) => byId.set(lead.id, lead));
        return Array.from(byId.values()).sort(
          (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
        );
      });
      setTotalLeadCount(Number(payload.pagination?.total ?? totalLeadCount));
      setNextLeadOffset(payload.pagination?.hasMore ? Number(payload.pagination.nextOffset || nextLeadOffset + incoming.length) : null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Falha ao carregar mais clientes.");
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, nextLeadOffset, tenant?.tenantId, totalLeadCount]);

  const loadDetail = useCallback(async (leadId: string | null, options?: { silent?: boolean }) => {
    if (!tenant?.tenantId || !leadId) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    const silent = options?.silent === true;
    if (silent && pauseDetailRefresh.current) return;
    const scope = crmDetailScope(tenant.tenantId, tenant.userId, leadId);
    const ticket = detailRequests.current.begin(scope, silent);
    if (!ticket) return;
    const isCurrent = () => detailRequests.current.accepts(ticket, currentDetailScope.current);
    if (!silent) setDetailLoading(true);
    const timeout = window.setTimeout(() => {
      if (!isCurrent()) return;
      setDetailSync(current => ({ scope, checkedAt: current?.scope === scope ? current.checkedAt : 0, failed: true }));
      setDetailLoading(false);
      if (!silent) setError("A ficha demorou para responder. Tentaremos atualizar novamente.");
      detailRequests.current.cancelScope(scope);
    }, 15_000);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${leadId}`, { signal: ticket.controller.signal });
      const payload = (await res.json()) as LeadDetailPayload;
      if (!isCurrent()) return;
      if (res.status === 403 || res.status === 404) {
        setError(payload.error || "Este cliente não está mais disponível para você.");
        setDetail(null);
        setLeads(current => current.filter(lead => lead.id !== leadId));
        setSelectedLeadId(null);
        setEditing(false);
        throw new Error(payload.error || "Este cliente não está mais disponível para você.");
      }
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao carregar ficha.");
      if (payload.lead?.id !== leadId) throw new Error("Não foi possível conferir o cliente desta ficha.");
      if (silent && pauseDetailRefresh.current) return;
      setDetail({ ...payload, requestScope: scope });
      setLeads(current => current.map(lead => lead.id === leadId ? { ...lead, ...payload.lead } : lead));
      setDetailSync({ scope, checkedAt: Date.now(), failed: false });
    } catch (err) {
      if (!isCurrent()) return;
      setDetailSync(current => ({ scope, checkedAt: current?.scope === scope ? current.checkedAt : 0, failed: true }));
      if (!silent) setError(err instanceof Error ? err.message : "Falha ao carregar ficha.");
    } finally {
      window.clearTimeout(timeout);
      if (isCurrent()) setDetailLoading(false);
      detailRequests.current.finish(ticket);
    }
  }, [tenant?.tenantId, tenant?.userId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const tenantId = tenant?.tenantId;
    if (!tenantId) return;
    let active = true;
    let controller: AbortController | undefined;
    const refresh = async () => {
      if (document.visibilityState !== "visible") return;
      controller?.abort();
      const requestController = new AbortController();
      controller = requestController;
      try {
        const response = await authedFetch(`/api/tenant/${tenantId}/pipeline`, { signal: requestController.signal });
        const payload = await response.json() as { stages?: PipelineStageDefinition[]; error?: string };
        if (!active || requestController.signal.aborted || activePipelineTenant.current !== tenantId) return;
        if (!response.ok || payload.error || !Array.isArray(payload.stages)) throw new Error(payload.error || "Nao foi possivel atualizar as etapas do funil.");
        setStages(payload.stages);
      } catch (error) {
        if (active && activePipelineTenant.current === tenantId && !(error instanceof Error && error.name === "AbortError")) {
          setError(error instanceof Error ? error.message : "Nao foi possivel atualizar as etapas do funil.");
        }
      }
    };
    const onRefresh = () => { void refresh(); };
    const onSaved = (event: Event) => {
      if ((event as CustomEvent<{ tenantId: string }>).detail?.tenantId === tenantId) void refresh();
    };
    window.addEventListener("focus", onRefresh);
    document.addEventListener("visibilitychange", onRefresh);
    window.addEventListener("altum:pipeline-updated", onSaved);
    return () => {
      active = false; controller?.abort();
      window.removeEventListener("focus", onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
      window.removeEventListener("altum:pipeline-updated", onSaved);
    };
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadSellerOptions();
    if (!canManageAssignments) return;
    const refreshPresence = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadSellerOptions();
    }, 45_000);
    return () => window.clearInterval(refreshPresence);
  }, [canManageAssignments, loadSellerOptions]);

  useEffect(() => {
    if (!leadFromQuery) {
      setShowLeadDrawer(false);
      setShowDesktopDetails(false);
      return;
    }
    setSelectedLeadId(leadFromQuery);
    const showDrawer = window.matchMedia("(max-width: 1279px)").matches;
    setShowLeadDrawer(showDrawer);
    setShowDesktopDetails(!showDrawer);
  }, [leadFromQuery]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1280px)");
    const sync = () => setIsDesktopCrmViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!selectedLeadId) setShowLeadDrawer(false);
  }, [selectedLeadId]);

  useEffect(() => {
    loadDetail(selectedLeadId);
  }, [loadDetail, selectedLeadId]);

  useEffect(() => {
    if (!tenant?.tenantId || !selectedLeadId) return;
    const scope = detailScope;
    const requests = detailRequests.current;
    const refresh = () => {
      if (document.visibilityState === "visible" && !pauseDetailRefresh.current) void loadDetail(selectedLeadId, { silent: true });
    };
    const timer = window.setInterval(refresh, 20_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      requests.cancelScope(scope);
    };
  }, [detailScope, loadDetail, selectedLeadId, tenant?.tenantId]);

  const selectedLead = useMemo(() => detail?.lead?.id === selectedLeadId ? detail.lead : leads.find((lead) => lead.id === selectedLeadId) || null, [detail?.lead, leads, selectedLeadId]);
  const detailSyncMessage = editing || reviewingQualification ? "Atualizações pausadas durante a edição" : detailSync?.scope === detailScope && detailSync.failed
    ? "Não foi possível atualizar a ficha. Tentaremos novamente."
    : detailSync?.scope === detailScope && detailSync.checkedAt
      ? `Conferido às ${new Date(detailSync.checkedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : "Carregando ficha…";

  useEffect(() => {
    if (!selectedLead) return;
    const stage = normalizeStage(selectedLead);
    const prior = previousStageRecord.current;
    const incoming = { id: selectedLead.id, stage };
    setNextStage(current => reconcileCrmStageDraft(current, prior, incoming));
    previousStageRecord.current = incoming;
    if (editing) {
      if (prior && prior.id !== incoming.id) setEditing(false);
      return;
    }
    setLeadForm({
      nome: selectedLead.nome || "",
      email: selectedLead.email || "",
      telefone: selectedLead.telefone || "",
      empresa: selectedLead.empresa || "",
      origem: selectedLead.origem || "",
      channel: selectedLead.channel || "",
      priority: selectedLead.priority || "medium",
      heat: selectedLead.heat || "morno",
      potentialValue: typeof selectedLead.potentialValue === "number" ? String(selectedLead.potentialValue) : "",
      notes: selectedLead.notes || "",
    });
  }, [selectedLead, editing]);

  const stageOptions = useMemo(() => {
    return crmPipelineStageOptions(stages, leads.map(normalizeStage));
  }, [leads, stages]);

  const filteredLeads = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    return leads.filter((lead) => {
      const stage = normalizeStage(lead);
      if (stageFilter !== "all" && stage !== stageFilter) return false;
      if (heatFilter !== "all" && String(lead.heat || "").toLowerCase() !== heatFilter) return false;
      if (ownerFilter !== "all" && ownerKey(lead) !== ownerFilter) return false;
      if (channelFilter !== "all" && leadChannel(lead) !== channelFilter) return false;
      if (focusFilter === "today" && !isToday(lead.createdAt)) return false;
      if (focusFilter === "needs_response" && !leadNeedsResponse(lead)) return false;
      if (focusFilter === "proposal" && !normalizeStage(lead).includes("proposta")) return false;
      if (focusFilter === "no_owner" && ownerKey(lead)) return false;
      if (focusFilter === "hot" && String(lead.heat || "").toLowerCase() !== "quente" && lead.aiCommercialTemperature !== "hot") return false;
      if (!term) return true;
      return `${lead.nome || ""} ${lead.opportunityTitle || ""} ${lead.empresa || ""} ${lead.email || ""} ${lead.telefone || ""} ${lead.owner || ""} ${lead.origem || ""} ${lead.sourceLabel || ""} ${lead.campaignName || ""}`.toLowerCase().includes(term);
    });
  }, [channelFilter, deferredSearch, focusFilter, heatFilter, leads, ownerFilter, stageFilter]);

  const availableOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const lead of leads) {
      const key = ownerKey(lead);
      if (key) owners.set(key, ownerName(lead));
    }
    return Array.from(owners.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [leads]);

  const availableChannels = useMemo(() => {
    return Array.from(new Set(leads.map(leadChannel)))
      .filter(Boolean)
      .sort((a, b) => formatChannel(a).localeCompare(formatChannel(b), "pt-BR"));
  }, [leads]);

  const performanceByOwner = useMemo(() => {
    return new Map(
      (metricsSummary.operations?.teamPerformance || [])
        .filter((item) => item.ownerId)
        .map((item) => [String(item.ownerId), item])
    );
  }, [metricsSummary.operations?.teamPerformance]);

  const sellerRanking = useMemo(() => {
    const ranking = new Map<
      string,
      {
        id: string;
        name: string;
        leads: number;
        won: number;
        hot: number;
        pending: number | null;
        value: number;
        scoreSum: number;
        activeChats: number;
        overdueChats: number;
        avgFirstResponseMinutes: number;
        responseSamples: number;
      }
    >();

    for (const lead of leads) {
      const key = ownerKey(lead) || "unassigned";
      const current =
        ranking.get(key) ||
        {
          id: key,
          name: key === "unassigned" ? "Sem responsavel" : ownerName(lead),
          leads: 0,
          won: 0,
          hot: 0,
          pending: 0,
          value: 0,
          scoreSum: 0,
          activeChats: 0,
          overdueChats: 0,
          avgFirstResponseMinutes: 0,
          responseSamples: 0,
        };

      current.leads += 1;
      current.value += lead.potentialValue || 0;
      current.scoreSum += Number(lead.score || lead.qualification?.score || 0);
      if (wonStageIds.has(normalizeStage(lead))) current.won += 1;
      if (String(lead.heat || "").toLowerCase() === "quente" || lead.aiCommercialTemperature === "hot") current.hot += 1;
      if (lead.chatSummary === null) current.pending = null;
      else if (current.pending !== null) current.pending += Number(lead.chatSummary?.pending || lead.chatSummary?.unresolved || 0);
      ranking.set(key, current);
    }

    return Array.from(ranking.values())
      .map((item) => {
        const performance = performanceByOwner.get(item.id);
        return {
          ...item,
          name: performance?.ownerName || item.name,
          pending: performance?.pendingChats ?? item.pending,
          activeChats: Number(performance?.activeChats || 0),
          overdueChats: Number(performance?.overdueChats || 0),
          avgFirstResponseMinutes: Number(performance?.avgFirstResponseMinutes || 0),
          responseSamples: Number(performance?.responseSamples || 0),
          conversion: item.leads ? item.won / item.leads : 0,
          avgScore: item.leads ? item.scoreSum / item.leads : 0,
        };
      })
      .sort((a, b) => b.won - a.won || b.value - a.value || a.avgFirstResponseMinutes - b.avgFirstResponseMinutes || b.hot - a.hot)
      .slice(0, 6);
  }, [leads, performanceByOwner]);

  const summary = useMemo(() => {
    const valueCoverage = commercialValueCoverage(filteredLeads);
    const hot = filteredLeads.filter((lead) => String(lead.heat || "").toLowerCase() === "quente").length;
    const noOwner = filteredLeads.filter((lead) => !lead.owner && !lead.ownerId).length;
    const proposal = filteredLeads.filter((lead) => normalizeStage(lead).includes("proposta")).length;
    return { total: filteredLeads.length, ...valueCoverage, hot, noOwner, proposal };
  }, [filteredLeads]);

  const priorityLead = useMemo(() => {
    if (pipelineCoverage?.tenantId !== tenant?.tenantId) return null;
    return filteredLeads.find((lead) => pipelineCoverage?.overdue.has(lead.id)) || null;
  }, [filteredLeads, pipelineCoverage, tenant?.tenantId]);

  const prioritySummary = useMemo(() => {
    const today = leads.filter((lead) => isToday(lead.createdAt)).length;
    const needsResponse = leads.some((lead) => lead.chatSummary === null)
      ? null
      : leads.filter(leadNeedsResponse).length;
    const proposal = leads.filter((lead) => normalizeStage(lead).includes("proposta")).length;
    const noOwner = leads.filter((lead) => !ownerKey(lead)).length;
    const hot = leads.filter((lead) => String(lead.heat || "").toLowerCase() === "quente" || lead.aiCommercialTemperature === "hot").length;
    return { today, needsResponse, proposal, noOwner, hot };
  }, [leads]);

  const hasActiveFilters = Boolean(
    search.trim() ||
    stageFilter !== "all" ||
    heatFilter !== "all" ||
    ownerFilter !== "all" ||
    channelFilter !== "all" ||
    focusFilter !== "all"
  );

  const leadsByStage = useMemo(() => {
    return stageOptions.map((stage) => {
      const items = filteredLeads.filter((lead) => normalizeStage(lead) === stage);
      return { stage, items, ...commercialValueCoverage(items) };
    });
  }, [filteredLeads, stageOptions]);
  const phoneStage = stageFilter !== "all" ? stageFilter
    : leadsByStage.find(column => column.items.length > 0)?.stage || stageOptions[0] || "";
  const choosingContacts = canOperate && view === "list" && selectionMode;
  const selectedOutsideFilters = selectedLeadIds.length - filteredLeads.filter(lead => selectedLeadIds.includes(lead.id)).length;
  const filterCount = [stageFilter, heatFilter, ownerFilter, channelFilter, focusFilter].filter(value => value !== "all").length;

  const visibleUnassignedLeadIds = useMemo(
    () =>
      filteredLeads
        .filter((lead) => !ownerKey(lead))
        .map((lead) => lead.id),
    [filteredLeads]
  );
  const assignmentLeadIds = selectedLeadIds.length ? selectedLeadIds : visibleUnassignedLeadIds;
  const assignmentOverLimit = assignmentLeadIds.length > MAX_LEAD_ASSIGNMENT_BATCH;
  const assignmentLimitMessage = `Selecione até ${MAX_LEAD_ASSIGNMENT_BATCH} oportunidades por vez para distribuir.`;

  function replaceLeadQuery(leadId: string | null) {
    const url = new URL(window.location.href);
    if (url.searchParams.get("leadId") === leadId) return;
    if (leadId) url.searchParams.set("leadId", leadId);
    else url.searchParams.delete("leadId");
    window.history.replaceState(null, "", url);
  }

  function selectLead(leadId: string) {
    setSelectedLeadId(leadId);
    const showDrawer = window.matchMedia("(max-width: 1279px)").matches;
    setShowLeadDrawer(showDrawer);
    setShowDesktopDetails(!showDrawer);
    replaceLeadQuery(leadId);
  }

  function closeLeadDetails() {
    setShowLeadDrawer(false);
    setShowDesktopDetails(false);
    replaceLeadQuery(null);
  }

  function clearFilters() {
    setSearch("");
    setStageFilter("all");
    setHeatFilter("all");
    setOwnerFilter("all");
    setChannelFilter("all");
    setFocusFilter("all");
  }

  useEffect(() => {
    const dialog = stageDialog.current;
    if (stageChange && dialog && !dialog.open) dialog.showModal();
  }, [stageChange]);

  function requestStageUpdate(leadId = selectedLeadId, stage = nextStage) {
    if (!leadId || !canMoveStage || stageWritePending.current) return;
    const lead = selectedLead?.id === leadId ? selectedLead : leads.find(item => item.id === leadId);
    if (!lead) return;
    const from = normalizeStage(lead);
    if (!stage || stage === from) return;
    const isTerminal = (id: string) => isPostSaleWon(id) || id === "perdido" || stages.some(item => item.id === id && item.isTerminal);
    const action = isPostSaleWon(stage) ? "Registrar venda" : stage === "perdido" ? "Marcar como perdida"
      : isTerminal(from) && !isTerminal(stage) ? "Reabrir oportunidade"
        : isTerminal(stage) ? "Confirmar encerramento" : "";
    if (action) {
      setStageChange({ leadId, leadName: lead.nome || "Esta oportunidade", from, to: stage, actor: stageActor, action });
    } else {
      void updateStage(leadId, stage, from);
    }
  }

  async function updateStage(leadId: string, stage: string, expectedStage: string) {
    if (!tenant?.tenantId || !leadId || !stage || !canMoveStage || stageWritePending.current) return;
    const origin = currentDetailScope.current;
    const tenantId = tenant.tenantId;
    stageWritePending.current = true;
    setSavingStage(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenantId}/leads/${leadId}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, expectedStage }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string; previousStage?: string; stage?: string };
      if (activeStageActor.current !== stageActor) return;
      if (res.status === 409 && payload.code === "lead_stage_changed") {
        if (payload.stage) {
          const currentStage = payload.stage;
          setLeads(current => current.map(lead => lead.id === leadId ? { ...lead, pipelineStage: currentStage, stage: currentStage } : lead));
          setPipelineCoverage(null);
        }
        if (currentDetailScope.current === crmDetailScope(tenantId, tenant.userId, leadId)) await loadDetail(leadId);
      }
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar etapa.");
      const newSale = isPostSaleWon(payload.stage || stage) && !isPostSaleWon(payload.previousStage);
      setNotice(newSale ? "Venda registrada." : "Etapa atualizada.");
      if (newSale && currentDetailScope.current === origin) selectLead(leadId);
      await load();
      if (currentDetailScope.current === crmDetailScope(tenantId, tenant.userId, leadId)) await loadDetail(leadId);
    } catch (err) {
      if (activeStageActor.current === stageActor) setError(err instanceof Error ? err.message : "Falha ao atualizar etapa.");
    } finally {
      stageWritePending.current = false;
      setSavingStage(false);
    }
  }

  async function saveLead(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !selectedLeadId || !canOperate) return;
    setSavingLead(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${selectedLeadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...leadForm, potentialValue: leadForm.potentialValue.trim() ? Number(leadForm.potentialValue) : null }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao salvar contato.");
      setNotice("Contato atualizado.");
      setEditing(false);
      await load();
      await loadDetail(selectedLeadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao salvar contato.");
    } finally {
      setSavingLead(false);
    }
  }

  async function scheduleQuickFollowUp(lead: LeadItem, daysAhead: 0 | 1 | 3) {
    const tenantId = tenant?.tenantId;
    if (!tenantId || !canOperate || quickFollowUpPending.current) return;
    const scope = currentDetailScope.current;
    quickFollowUpPending.current = true;
    setSavingQuickFollowUp(true);
    setError(null);
    setNotice(null);
    try {
      const due = new Date();
      if (daysAhead === 0) {
        due.setTime(due.getTime() + 3 * 60 * 60 * 1000);
      } else {
        due.setDate(due.getDate() + daysAhead);
        due.setHours(10, 0, 0, 0);
      }
      const response = await authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/leads/${encodeURIComponent(lead.id)}/tasks`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: `Retornar com ${lead.nome || "cliente"}`,
            dueAt: due.toISOString(),
            priority: "medium",
            type: "follow_up",
          }),
        },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || "Não foi possível agendar o retorno.");
      }
      if (scope === currentDetailScope.current) {
        setNotice("Retorno agendado.");
        await loadDetail(lead.id);
      }
    } catch (error) {
      if (scope === currentDetailScope.current) {
        setError(error instanceof Error ? error.message : "Não foi possível agendar o retorno.");
      }
    } finally {
      quickFollowUpPending.current = false;
      setSavingQuickFollowUp(false);
    }
  }

  async function createNote(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !selectedLeadId || !noteText.trim() || !canOperate) return;
    setSavingNote(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${selectedLeadId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: noteText.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao salvar nota.");
      setNoteText("");
      setNotice("Nota salva.");
      await loadDetail(selectedLeadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao salvar nota.");
    } finally {
      setSavingNote(false);
    }
  }

  async function updateEcommerceAction(actionId: string, status: "done" | "dismissed") {
    if (!tenant?.tenantId || !selectedLeadId || !canOperate) return;
    setUpdatingEcommerceActionId(actionId);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/ecommerce/actions/${actionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar a acao de ecommerce.");
      setNotice(status === "done" ? "Acao de ecommerce concluida." : "Acao de ecommerce ignorada.");
      await loadDetail(selectedLeadId);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Falha ao atualizar a acao de ecommerce.");
    } finally {
      setUpdatingEcommerceActionId(null);
    }
  }

  async function importLeadBase(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !importFile || !canOperate) return;
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const csvContent = await importFile.text();
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvContent }),
      });
      const payload = (await res.json().catch(() => ({}))) as LeadImportPayload;
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao importar base.");
      const created = payload.summary?.created ?? 0;
      const updated = payload.summary?.updated ?? 0;
      setNotice(`Importacao concluida: ${created} criados e ${updated} atualizados.`);
      setImportFile(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao importar base.");
    } finally {
      setImporting(false);
    }
  }

  function toggleLeadSelection(leadId: string) {
    setSelectedLeadIds((current) =>
      current.includes(leadId) ? current.filter((id) => id !== leadId) : [...current, leadId]
    );
  }

  function toggleAllVisibleLeads() {
    const visibleIds = filteredLeads.map((lead) => lead.id);
    setSelectedLeadIds(current => visibleIds.every(id => current.includes(id))
      ? current.filter(id => !visibleIds.includes(id))
      : [...new Set([...current, ...visibleIds])]);
  }

  async function deleteSelectedLeads() {
    if (!tenant?.tenantId || !selectedLeadIds.length || !canOperate) return;
    if (!window.confirm(`Mover ${selectedLeadIds.length} registro(s) para a lixeira? Conversas vinculadas também podem ser incluídas.`)) return;
    setDeletingLeads(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/bulk-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedLeadIds }),
      });
      const payload = (await res.json().catch(() => ({}))) as { deleted?: number; error?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao apagar contatos.");
      setNotice(`${payload.deleted || 0} registro(s) movido(s) para a lixeira.`);
      setSelectedLeadIds([]);
      setSelectedLeadId(null);
      setDetail(null);
      await load();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Falha ao apagar contatos.");
    } finally {
      setDeletingLeads(false);
    }
  }

  const selectedJourney = detail?.salesJourney || selectedLead?.salesJourney || null;
  const registeredActivity = nextRegisteredActivity?.leadId === selectedLead?.id ? nextRegisteredActivity : null;
  const selectedNextAction =
    registeredActivity?.title || selectedJourney?.actionLabel || (cleanCrmText(selectedLead?.aiNextAction)
      ? formatAiAction(selectedLead?.aiNextAction)
      : detail?.qualification?.nextAction ||
        selectedLead?.qualification?.nextAction ||
        (detail?.stagePolicy?.slaBreached ? "Retomar contato agora: este cliente esta sem retorno." : "Definir proxima acao comercial."));
  const selectedOrigin = [selectedLead?.origem, selectedLead?.channel].filter(Boolean).join(" / ") || "Origem nao registrada";
  const selectedAttribution = useMemo(() => resolveLeadAttribution(selectedLead), [selectedLead]);
  const selectedAiEvidence = useMemo(() => resolveLeadAiEvidence(selectedLead), [selectedLead]);
  const selectedCommercialDossier = detail?.lead?.commercialDossier || selectedLead?.commercialDossier || null;
  const selectedConversationSummary = detail?.conversationSummary ?? selectedLead?.chatSummary;
  const selectedConversationCount = selectedConversationSummary?.total ?? detail?.relatedChats?.length;
  const selectedTimeline = detail?.timeline || [];
  const appointmentCard = selectedLead && tenant?.tenantId && detailSync?.scope === detailScope ? (
    <CrmAppointmentCard key={detailScope} tenantId={tenant.tenantId} leadId={selectedLead.id}
      view={view} checkedAt={detailSync.checkedAt} />
  ) : null;
  const quickFollowUp = selectedLead && canOperate ? (
    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Agendar retorno">
      {([["Em 3 horas", 0], ["Amanhã às 10h", 1], ["Em 3 dias às 10h", 3]] as const).map(([label, daysAhead]) => (
        <CrmButton key={daysAhead} type="button" disabled={savingQuickFollowUp}
          onClick={() => void scheduleQuickFollowUp(selectedLead, daysAhead)}>
          {label}
        </CrmButton>
      ))}
      {savingQuickFollowUp ? <span role="status" className="self-center text-xs">Agendando retorno…</span> : null}
    </div>
  ) : null;
  const selectedDocuments = detail?.documents || [];
  const selectedOrders = detail?.orders || [];
  const selectedEcommerceActions = detail?.ecommerceActions || [];
  const selectedWon = Boolean(selectedLead && isPostSaleWon(normalizeStage(selectedLead)));
  const latestOrder = latestPostSaleOrder(selectedOrders);
  const postSaleCard = selectedLead && tenant?.tenantId ? <CrmPostSaleCard key={`post-sale:${detailScope}`}
    tenantId={tenant.tenantId} leadId={selectedLead.id} won={selectedWon}
    owner={selectedLead.owner || detail?.stagePolicy?.ownerName || "Sem responsável"}
    canOperate={canOperate} ready={Boolean(detail && detailSync?.scope === detailScope && !detailSync.failed)} checkedAt={detailSync?.checkedAt || 0}
    tasks={detail?.tasks} actions={selectedEcommerceActions} order={latestOrder}
    orderLabel={latestOrder ? ECOMMERCE_JOURNEY_LABELS[postSaleOrderState(latestOrder)] : undefined}
    agendaHref={commercialHref("agenda", { tenantId: tenant.tenantId, leadId: selectedLead.id, view: "returns", calendar: "list",
      returnTo: commercialHref("crm", { tenantId: tenant.tenantId, leadId: selectedLead.id, view }) })}
    conversationHref={leadDestination("inbox", selectedLead.id)} onRefresh={() => void loadDetail(selectedLead.id)} /> : null;
  const stageControl = <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px]">
    <CrmSelect aria-label="Etapa da oportunidade" value={nextStage} onChange={event => setNextStage(event.target.value)} disabled={!canMoveStage || savingStage}>
      {stageOptions.map(stage => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
    </CrmSelect>
    <CrmButton type="button" tone="primary" disabled={!canMoveStage || savingStage} onClick={() => requestStageUpdate()}>
      {savingStage ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
      {savingStage ? "Salvando etapa…" : "Salvar etapa"}
    </CrmButton>
  </div>;
  const selectedRevenue = selectedOrders.reduce((total, order) => total + Number(order.totalPrice || 0), 0);
  const selectedEcommerceState = selectedLead?.commercialState || {};
  const selectedCustomerOrders = Math.max(selectedOrders.length, Number(selectedEcommerceState.ecommerceCustomerOrders || 0));
  const selectedCustomerLtv = Number(selectedEcommerceState.ecommerceCustomerLifetimeValue || selectedRevenue || 0);
  const selectedRecommendedOffer = cleanCrmText(selectedEcommerceState.ecommerceRecommendedOfferName);
  const selectedRecommendedOfferUrl = cleanCrmText(selectedEcommerceState.ecommerceRecommendedOfferCheckoutUrl);
  const selectedRecommendationRelation = selectedEcommerceState.ecommerceRecommendationRelation === "cross_sell"
    ? "complemento configurado"
    : selectedEcommerceState.ecommerceRecommendationRelation === "upsell"
      ? "evolucao configurada"
      : selectedEcommerceState.ecommerceRecommendationRelation === "next_offer"
        ? "proxima oferta configurada"
        : "oferta configurada";

  async function copyLeadDocument(document: LeadDocument) {
    try {
      await navigator.clipboard.writeText(getLeadDocumentBody(document));
      setNotice("Documento da IA copiado.");
    } catch {
      setError("Nao foi possivel copiar o documento.");
    }
  }

  async function createLead(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || savingNewLead) return;
    if (!newLeadForm.nome.trim() && !newLeadForm.telefone.trim() && !newLeadForm.email.trim()) {
      setError("Informe ao menos nome, telefone ou e-mail.");
      return;
    }

    setSavingNewLead(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...newLeadForm,
          potentialValue: newLeadForm.potentialValue.trim() ? Number(newLeadForm.potentialValue) : null,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { leadId?: string; error?: string };
      if (res.status === 409 && payload.leadId) {
        setCreatingLead(false);
        setSelectedLeadId(payload.leadId);
        setNotice("Este contato ja estava no CRM. Abrimos a ficha existente.");
        router.replace(`/cliente/painel/crm?leadId=${encodeURIComponent(payload.leadId)}`);
        await load();
        setSelectedLeadId(payload.leadId);
        await loadDetail(payload.leadId);
        return;
      }
      if (!res.ok || !payload.leadId) throw new Error(payload.error || "Falha ao criar contato.");

      setCreatingLead(false);
      setNewLeadForm({ ...EMPTY_LEAD_FORM, pipelineStage: stageOptions[0] || "captado" });
      setSelectedLeadId(payload.leadId);
      setNotice("Contato criado. A ficha comercial ja esta pronta para a proxima acao.");
      router.replace(`/cliente/painel/crm?leadId=${encodeURIComponent(payload.leadId)}`);
      await load();
      setSelectedLeadId(payload.leadId);
      await loadDetail(payload.leadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao criar contato.");
    } finally {
      setSavingNewLead(false);
    }
  }

  async function distributeLeads(mode: "balanced" | "random" | "specific" | "unassign" = "balanced", explicitLeadIds?: string[], assigneeIdOverride?: string) {
    if (!tenant?.tenantId || !canManageAssignments) return;
    const targetIds = explicitLeadIds?.length ? explicitLeadIds : assignmentLeadIds;
    if (!targetIds.length) {
      setNotice("Nao ha oportunidades visiveis sem responsavel para distribuir.");
      return;
    }
    if (targetIds.length > MAX_LEAD_ASSIGNMENT_BATCH) {
      setError(assignmentLimitMessage);
      return;
    }
    const targetSellerId = assigneeIdOverride || assignmentSellerId;
    if (mode === "specific" && !targetSellerId) {
      setError("Escolha o vendedor que recebera as oportunidades.");
      return;
    }

    setDistributingLeads(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        leadIds: targetIds.slice().sort(),
        onlyUnassigned: !explicitLeadIds?.length && selectedLeadIds.length === 0,
        mode,
        assigneeUserId: mode === "specific" ? targetSellerId : undefined,
      };
      const signature = JSON.stringify([tenant.tenantId, body]);
      if (assignmentRequest.current?.signature !== signature) assignmentRequest.current = {signature, key: crypto.randomUUID()};
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/distribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({...body, requestId: assignmentRequest.current.key}),
      });
      const payload = (await res.json().catch(() => ({}))) as { assigned?: number; error?: string; message?: string; auditId?: string; undoAvailable?: boolean };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao distribuir oportunidades.");
      assignmentRequest.current = null;
      setSelectedLeadIds([]);
      setLastAssignmentAuditId(payload.undoAvailable && payload.auditId ? payload.auditId : null);
      setNotice(
        payload.assigned
          ? mode === "unassign"
            ? `${payload.assigned} oportunidade(s) ficaram sem responsavel.`
            : mode === "specific"
              ? `${payload.assigned} oportunidade(s) atribuida(s) ao vendedor selecionado.`
              : mode === "random"
                ? `${payload.assigned} oportunidade(s) distribuidas aleatoriamente entre vendedores elegiveis.`
                : `${payload.assigned} oportunidade(s) distribuidas igualmente entre vendedores.`
          : payload.message || "Nenhuma oportunidade elegivel para distribuicao."
      );
      await load();
      if (explicitLeadIds?.length === 1) await loadDetail(explicitLeadIds[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao distribuir oportunidades.");
    } finally {
      setDistributingLeads(false);
    }
  }

  async function undoLastDistribution() {
    if (!tenant?.tenantId || !lastAssignmentAuditId || !canManageAssignments) return;
    setDistributingLeads(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/distribute/${lastAssignmentAuditId}/undo`, {
        method: "POST",
      });
      const payload = (await res.json().catch(() => ({}))) as { restored?: number; skipped?: number; error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao desfazer distribuicao.");
      setLastAssignmentAuditId(null);
      setNotice(`${payload.restored || 0} oportunidade(s) voltaram ao responsável anterior.${payload.skipped ? ` ${payload.skipped} foram preservadas porque receberam alterações depois da distribuição.` : ""}`);
      await load();
      if (selectedLeadId) await loadDetail(selectedLeadId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao desfazer distribuicao.");
    } finally {
      setDistributingLeads(false);
    }
  }

  const assignmentTools = canManageAssignments && selectedLeadIds.length ? (
    <div className="flex flex-wrap items-center gap-2">
                  <CrmSelect aria-label="Vendedor para atribuição" value={assignmentSellerId} onChange={(event) => setAssignmentSellerId(event.target.value)} className="min-w-[190px]">
                    <option value="">Escolha um vendedor</option>
                    {sellerOptions.map((seller) => <option key={seller.id} value={seller.id}>{seller.name} • {presenceLabel(seller.presence)}</option>)}
                  </CrmSelect>
                  <button
                    type="button"
                    onClick={() => void distributeLeads("specific")}
                    disabled={distributingLeads || assignmentOverLimit || !assignmentSellerId}
                    className="inline-flex items-center gap-2 rounded-[14px] bg-[var(--cliente-primary)] px-3 py-2 text-xs font-black text-white transition hover:brightness-95 disabled:opacity-55"
                  >
                    {distributingLeads ? <Loader2 className="h-4 w-4 animate-spin" /> : <UsersRound className="h-4 w-4" />}
                    Atribuir {selectedLeadIds.length}
                  </button>
                  <button
                    type="button"
                    onClick={() => void distributeLeads("unassign")}
                    disabled={distributingLeads || assignmentOverLimit}
                    className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-black text-[var(--cliente-card-text-soft)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-55"
                  >
                    Deixar sem responsavel
                  </button>
    </div>
              ) : null;

  return (
    <>
      <CrmWorkspace className={styles.workspace}>
      <header className={styles.header}>
        <h1 className={styles.heading}>Clientes</h1>
        <div className={styles.headerActions}>
          <div className={styles.viewSwitcher}>
            <CrmTabs active={view === "pipeline" ? "Funil" : "Lista"} viewsOnly />
          </div>
          {canOperate ? (
            <CrmButton type="button" tone="primary" className={styles.createCustomer} onClick={() => { setNewLeadForm(current => ({ ...current, pipelineStage: stageOptions[0] || "captado" })); setCreatingLead(true); }}>
              <Plus size={16} aria-hidden="true" /> Novo cliente
            </CrmButton>
          ) : <CrmBadge tone="neutral">Somente leitura</CrmBadge>}
        </div>
      </header>
      {commercialBack && (commercialBack.page !== "inbox" || hasModule("inbox")) ? (
        <CrmLinkButton href={commercialBack.href} tone="green">{commercialBack.label}</CrmLinkButton>
      ) : null}

      {view === "pipeline" && tenant?.tenantId && canManagePipeline && stageEditorTenant === tenant.tenantId ? (
        <CrmStageEditor
          key={tenant.tenantId}
          tenantId={tenant.tenantId}
          stages={stages}
          canRemoveStage={(id) => !stages.some((stage) => stage.id === id) || (
            !leads.some((lead) => normalizeStage(lead) === id) &&
            (nextLeadOffset === null || Boolean(
              pipelineCoverage?.tenantId === tenant.tenantId &&
              !pipelineCoverage.hasMore &&
              !pipelineCoverage.occupied.has(id)
            ))
          )}
          onClose={() => setStageEditorTenant(null)}
          onSaved={(savedStages) => {
            if (activePipelineTenant.current !== tenant.tenantId) return;
            setStages(savedStages);
            setStageEditorTenant(null);
            if (stageFilter !== "all" && !savedStages.some((stage) => stage.id === stageFilter)) setStageFilter("all");
          }}
        />
      ) : null}

      {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
      {notice ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1"><CrmNotice tone="green">{notice}</CrmNotice></div>
          {lastAssignmentAuditId ? (
            <button
              type="button"
              onClick={() => void undoLastDistribution()}
              disabled={distributingLeads}
              className="shrink-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-black text-[var(--cliente-card-text)] disabled:opacity-55"
            >
              Desfazer distribuicao
            </button>
          ) : null}
        </div>
      ) : null}

      <section className={`grid gap-4 ${isDesktopCrmViewport && (showDesktopDetails || view === "analytics") ? "xl:grid-cols-[minmax(0,1fr)_360px]" : "grid-cols-1"}`}>
        <CrmPanel padded={false} className={`@container ${styles.listPanel}`}>
          <div className={styles.toolbar}>
            <div className={styles.workflowBar}>
              <div className={styles.coverage}>
                <p role="status">
                  {loading && !leads.length ? "Carregando a carteira…" : `${filteredLeads.length} ${filteredLeads.length === 1 ? "resultado" : "resultados"}`}
                  {nextLeadOffset !== null ? ` · ${leads.length} de ${totalLeadCount} registros carregados` : ""}
                </p>
                {hasActiveFilters ? <CrmButton type="button" tone="subtle" onClick={clearFilters}>Limpar filtros</CrmButton> : null}
              </div>
              <div className={styles.searchField}>
                <Search size={16} aria-hidden="true" />
                <CrmInput value={search} onChange={event => setSearch(event.target.value)} aria-label="Buscar clientes" placeholder="Buscar cliente" />
              </div>
              <CrmButton type="button" aria-expanded={filtersOpen} aria-controls="crm-more-filters" className={filterCount ? styles.filterActive : undefined} onClick={() => setFiltersOpen(open => !open)}>
                <SlidersHorizontal size={15} aria-hidden="true" /> Filtros{filterCount ? ` (${filterCount})` : ""}
              </CrmButton>
              <details className={styles.workspaceOptions}>
                <summary aria-label="Mais ações da carteira" title="Mais ações da carteira"><Ellipsis size={18} aria-hidden="true" /></summary>
                <div className={styles.workspaceMenu}>
                  {canOperate && view === "list" && !choosingContacts ? (
                    <CrmButton type="button" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setSelectionMode(true); }}>
                      <UsersRound size={15} aria-hidden="true" /> Selecionar clientes
                    </CrmButton>
                  ) : null}
                  {view === "pipeline" && canManagePipeline && stages.length > 0 && pipelineCoverage?.tenantId === tenant?.tenantId && stageEditorTenant !== tenant?.tenantId ? (
                    <CrmButton type="button" disabled={loading} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setStageEditorTenant(tenant?.tenantId ?? null); }}>
                      <Pencil size={15} aria-hidden="true" /> Editar etapas
                    </CrmButton>
                  ) : null}
                  <CrmButton type="button" disabled={loading} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); load(); }}>
                    <RefreshCw size={15} aria-hidden="true" /> Atualizar clientes
                  </CrmButton>
                </div>
              </details>
            </div>
            <div className={styles.quickFilters} hidden={!filtersOpen} aria-label="Filtros rápidos" role="group">
              {([
                ["today", "Entraram hoje", prioritySummary.today],
                ["needs_response", "Precisam de resposta", prioritySummary.needsResponse],
                ["hot", "Quentes", prioritySummary.hot],
                ["proposal", "Em proposta", prioritySummary.proposal],
                ["no_owner", "Sem responsável", prioritySummary.noOwner],
              ] as const).filter(([id]) => id !== "needs_response" || hasModule("inbox")).map(([id, label, count]) => (
                <button key={id} type="button" aria-pressed={focusFilter === id}
                  onClick={() => setFocusFilter(current => current === id ? "all" : id)}>
                  {label}{count === null ? null : <span className={styles.filterNumber}>{count}</span>}
                </button>
              ))}
            </div>
            {focusFilter === "needs_response" && prioritySummary.needsResponse === null ? (
              <p role="status" className="text-xs text-[var(--cliente-card-text-muted)]">Algumas conversas estão indisponíveis neste filtro. Atualize para conferi-las.</p>
            ) : null}
            <div id="crm-more-filters" hidden={!filtersOpen}>
              <div className={styles.moreFilters}>
                <label className={view === "pipeline" ? styles.desktopStageFilter : undefined}><span>Etapa</span>
                  <CrmSelect value={stageFilter} onChange={event => setStageFilter(event.target.value)}>
                    <option value="all">Todas as etapas</option>
                    {stageOptions.map(stage => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
                  </CrmSelect>
                </label>
                <label><span>Temperatura</span>
                  <CrmSelect value={heatFilter} onChange={event => setHeatFilter(event.target.value)}>
                    <option value="all">Todas</option>
                    {heatOptions.map(heat => <option key={heat} value={heat}>{heat}</option>)}
                  </CrmSelect>
                </label>
                <label><span>Responsável</span>
                  <CrmSelect value={ownerFilter} onChange={event => setOwnerFilter(event.target.value)}>
                    <option value="all">Todos</option>
                    {availableOwners.map(owner => <option key={owner.id} value={owner.id}>{owner.name}</option>)}
                  </CrmSelect>
                </label>
                <label><span>Origem</span>
                  <CrmSelect value={channelFilter} onChange={event => setChannelFilter(event.target.value)}>
                    <option value="all">Todas</option>
                    {availableChannels.map(channel => <option key={channel} value={channel}>{formatChannel(channel)}</option>)}
                  </CrmSelect>
                </label>
              </div>
            </div>
            {view === "pipeline" && phoneStage ? (
              <label className={styles.phoneStage}><span>Etapa exibida</span>
                <CrmSelect value={phoneStage} onChange={event => setStageFilter(event.target.value)}>
                  {stageOptions.map(stage => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
                </CrmSelect>
              </label>
            ) : null}
          </div>
          {choosingContacts ? (
            <div className={styles.bulkActions}>
              <p role="status">{selectedLeadIds.length} {selectedLeadIds.length === 1 ? "selecionado" : "selecionados"}{selectedOutsideFilters > 0 ? ` · ${selectedOutsideFilters} fora dos filtros atuais` : ""}</p>
              <CrmButton type="button" onClick={() => { setSelectedLeadIds([]); setSelectionMode(false); }}>Encerrar seleção</CrmButton>
              <CrmButton type="button" disabled={filteredLeads.length === 0} onClick={toggleAllVisibleLeads}>
                {filteredLeads.length > 0 && filteredLeads.every(lead => selectedLeadIds.includes(lead.id)) ? "Desmarcar visíveis" : `Selecionar os ${filteredLeads.length} visíveis`}
              </CrmButton>
              {assignmentTools}
              {assignmentOverLimit ? <p role="status">{assignmentLimitMessage}</p> : null}
              {canOperate && selectedLeadIds.length ? (
                <button
                  type="button"
                  onClick={() => void deleteSelectedLeads()}
                  disabled={deletingLeads}
                  className="inline-flex items-center gap-2 rounded-[14px] bg-rose-600 px-3 py-2 text-xs font-black text-white transition hover:bg-rose-700 disabled:opacity-60 sm:ml-auto"
                >
                  {deletingLeads ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Mover para lixeira ({selectedLeadIds.length})
                </button>
              ) : null}

            </div>
          ) : null}

          {view === "list" ? (
            <div>
              <div className={styles.tableHead} data-selecting={choosingContacts} aria-hidden="true">
                <span>Contato e oportunidade</span><span>Próximo passo</span><span>Etapa</span><span>Valor</span><span>Responsável</span>
              </div>
              {loading && !leads.length ? <div className="p-4"><CrmEmpty title="Carregando clientes" /></div> : null}
              {!loading && !filteredLeads.length ? (
                <div className="p-4"><CrmEmpty title={nextLeadOffset !== null ? "Nenhum resultado nos registros carregados" : "Nenhum resultado encontrado"}
                  description={nextLeadOffset !== null ? "Carregue mais registros para ampliar a busca." : hasActiveFilters ? "Limpe os filtros ou tente outra busca." : undefined} /></div>
              ) : null}
              {filteredLeads.map((lead) => {
                const active = (showDesktopDetails || showLeadDrawer) && selectedLeadId === lead.id;
                const action = hasModule("inbox") && leadNeedsResponse(lead) ? "Responder cliente"
                  : lead.salesJourney?.actionLabel || lead.aiNextAction || lead.qualification?.nextAction;
                return (
                  <div key={lead.id} className={styles.tableRow} data-active={active}>
                    {choosingContacts ? <input type="checkbox" className={styles.rowCheckbox} checked={selectedLeadIds.includes(lead.id)}
                      onChange={() => toggleLeadSelection(lead.id)} aria-label={`Selecionar ${lead.nome || "contato"}`} /> : null}
                    <button type="button" onClick={() => selectLead(lead.id)} className={styles.rowLink} aria-current={active ? "true" : undefined}>
                      <span className={styles.rowName}>
                        <CrmAvatar name={lead.nome} photoUrl={leadPhotoUrl(lead)}
                          subtitle={[lead.opportunityTitle, lead.empresa || lead.telefone || lead.email].filter(Boolean).join(" · ")} />
                      </span>
                      <span className={styles.rowNext} data-empty={!action}>{action ? formatAiAction(action) : "—"}</span>
                      <span className={styles.rowStage}>{getPipelineStageLabel(normalizeStage(lead))}</span>
                      <span className={styles.rowMeta} data-desktop="true">{formatCrmMoney(lead.potentialValue)}</span>
                      <span className={styles.rowMeta} data-desktop="true">{lead.owner || "Sem responsável"}</span>
                      <ChevronRight className={styles.rowArrow} size={17} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          {view === "pipeline" ? (
            <>
              {priorityLead ? (
                <div className="border-b border-[var(--cliente-border)] px-4 py-2">
                  <CrmButton type="button" onClick={() => selectLead(priorityLead.id)}>
                    Prazo vencido · {priorityLead.nome || "Abrir oportunidade"}
                  </CrmButton>
                </div>
              ) : null}
              {loading ? <p role="status" className="px-4 pt-3 text-sm text-[var(--cliente-card-text-soft)]">Carregando oportunidades…</p> : null}
              <div className={`${styles.desktopBoardControls} flex items-center justify-end gap-1 px-4 pt-2`}>
                <CrmButton type="button" aria-label="Etapas anteriores" onClick={() => boardRef.current?.scrollBy({ left: -288, behavior: "smooth" })} className="!min-h-8 !px-2 !py-1">
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </CrmButton>
                <CrmButton type="button" aria-label="Próximas etapas" onClick={() => boardRef.current?.scrollBy({ left: 288, behavior: "smooth" })} className="!min-h-8 !px-2 !py-1">
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </CrmButton>
              </div>
              <div ref={boardRef} role="region" aria-label="Colunas do funil" tabIndex={phoneViewport ? undefined : 0} className={`client-scrollbar ${styles.boardScroll}`}>
                <div className={styles.boardColumns}>
                  {leadsByStage.map((column) => {
                    const definition = stages.find((stage) => stage.id === column.stage);
                    return (
                      <section
                        key={column.stage}
                        data-phone-visible={column.stage === phoneStage}
                        onDragOver={(event) => {
                          if (!canMoveStage || savingStage || !definition || !draggedLeadId) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          setDropStage(column.stage);
                        }}
                        onDragLeave={(event) => {
                          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                            setDropStage((current) => current === column.stage ? null : current);
                          }
                        }}
                        onDrop={(event) => {
                          if (!draggedLeadId || !canMoveStage || !definition) return;
                          event.preventDefault();
                          setDraggedLeadId(null);
                          setDropStage(null);
                          const lead = leads.find((item) => item.id === draggedLeadId);
                          if (lead) requestStageUpdate(lead.id, column.stage);
                        }}
                        style={{ borderTopColor: definition?.color, borderTopWidth: 3 }}
                        className={`${styles.stageColumn} ${dropStage === column.stage ? "ring-2 ring-inset ring-[var(--cliente-primary)]" : ""}`}
                      >
                        <div className="border-b border-[var(--cliente-border)] px-3 py-2.5">
                          <h3 className="text-sm font-black text-[var(--cliente-card-text)]">{getPipelineStageLabel(column.stage)}</h3>
                          {definition?.description ? <p title={definition.description} className="mt-1 line-clamp-2 text-xs text-[var(--cliente-card-text-soft)]">{definition.description}</p> : null}
                          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{column.items.length} {column.items.length === 1 ? "oportunidade" : "oportunidades"}{column.knownValueCount ? ` · ${formatCrmMoney(column.totalValue)}` : ""}{column.unknownValueCount && column.knownValueCount ? ` · ${column.unknownValueCount} sem valor` : ""}</p>
                        </div>
                        <div className={`client-scrollbar ${styles.stageCards}`}>
                          {!loading && column.items.length === 0 ? <CrmEmpty title="Nenhum resultado nesta etapa" /> : null}
                          {column.items.map(lead => {
                            const active = (showDesktopDetails || showLeadDrawer) && selectedLeadId === lead.id;
                            const action = hasModule("inbox") && leadNeedsResponse(lead) ? "Responder cliente"
                              : pipelineCoverage?.tenantId === tenant?.tenantId && pipelineCoverage?.overdue.has(lead.id) ? "Revisar prazo vencido"
                                : lead.salesJourney?.actionLabel || lead.aiNextAction || lead.qualification?.nextAction;

                            return (
                              <div key={lead.id} className={styles.boardCard} data-active={active}>
                                {canMoveStage ? (
                                  <span
                                    draggable={!savingStage}
                                    onDragStart={(event) => {
                                      event.dataTransfer.effectAllowed = "move";
                                      event.dataTransfer.setData("text/plain", lead.id);
                                      setDraggedLeadId(lead.id);
                                    }}
                                    onDragEnd={() => { setDraggedLeadId(null); setDropStage(null); }}
                                    title="Arrastar para outra etapa"
                                    className={styles.desktopDrag}
                                  >
                                    <GripVertical size={16} aria-hidden="true" />
                                  </span>
                                ) : null}
                                <button type="button" aria-current={active ? "true" : undefined} onClick={() => selectLead(lead.id)}
                                  className={styles.boardLead} data-draggable={canMoveStage}>
                                  <CrmAvatar name={lead.nome} subtitle={lead.opportunityTitle || lead.empresa || lead.telefone || lead.email}
                                    photoUrl={leadPhotoUrl(lead)} size="sm" />
                                  {action ? <span className={styles.boardNext}>{formatAiAction(action)}</span> : null}
                                </button>
                                {typeof lead.potentialValue === "number" || canMoveStage || hasModule("inbox") ? (
                                  <div className={styles.boardFooter}>
                                    <span className={styles.boardValue}>{typeof lead.potentialValue === "number" ? formatCrmMoney(lead.potentialValue) : null}</span>
                                    {canMoveStage || hasModule("inbox") ? (
                                      <details className={styles.boardActions}>
                                        <summary aria-label={`Ações de ${lead.nome || "contato"}`} title="Ações da oportunidade">
                                          <Ellipsis size={17} aria-hidden="true" />
                                        </summary>
                                        <div className={styles.boardMenu}>
                                          {canMoveStage ? (
                                            <label>
                                              Mover para outra etapa
                                              <CrmSelect value={column.stage} onChange={event => requestStageUpdate(lead.id, event.target.value)} disabled={savingStage}
                                                aria-label={`Mover ${lead.nome || "contato"} para outra etapa`}>
                                                {stageOptions.map(stage => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
                                              </CrmSelect>
                                            </label>
                                          ) : null}
                                          {hasModule("inbox") ? (
                                            <Link className={styles.boardConversation} href={leadDestination("inbox", lead.id)}>
                                              {lead.id === leadFromQuery && commercialBack?.page === "inbox" ? commercialBack.label : "Abrir conversa"}
                                            </Link>
                                          ) : null}
                                        </div>
                                      </details>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}

          {view === "analytics" ? (
            <div className="grid gap-4 p-5 md:grid-cols-2">
              {leadsByStage.map((column) => (
                <CrmPanel key={column.stage} className="p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-black text-[var(--cliente-card-text)]">{getPipelineStageLabel(column.stage)}</p>
                      <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{column.knownValueCount ? formatCrmMoney(column.totalValue) : "Valor não informado"}{column.unknownValueCount ? ` · ${column.unknownValueCount} sem valor` : ""}</p>
                    </div>
                    <CrmBadge tone="blue">{column.items.length}</CrmBadge>
                  </div>
                  <div className="mt-4 h-2 rounded-full bg-[var(--cliente-border)]">
                    <div className="h-full rounded-full bg-[var(--cliente-primary)]" style={{ width: `${Math.min(100, Math.max(4, (column.items.length / Math.max(1, filteredLeads.length)) * 100))}%` }} />
                  </div>
                </CrmPanel>
              ))}
            </div>
          ) : null}

          {nextLeadOffset !== null ? (
            <div className="border-t border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-5 py-4 text-center">
              <CrmButton type="button" tone="secondary" onClick={() => void loadMoreLeads()} disabled={loadingMore}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : <UsersRound className="h-4 w-4" />}
                Carregar mais clientes ({leads.length} de {totalLeadCount})
              </CrmButton>
            </div>
          ) : null}
        </CrmPanel>

        {isDesktopCrmViewport && (showDesktopDetails || view === "analytics") ? <aside className="space-y-4 xl:sticky xl:top-[132px] xl:self-start">
          {view === "analytics" ? (
            <CrmPanel>
              <CrmSectionTitle eyebrow="Gestao" title="Ranking de vendedores" description="Vendas, carteira, pendencias e tempo de primeira resposta por responsavel." />
              <div className="mt-4 space-y-2">
                {sellerRanking.length ? (
                  sellerRanking.map((seller, index) => (
                    <button
                      key={seller.id}
                      type="button"
                      onClick={() => setOwnerFilter(seller.id === "unassigned" ? "all" : seller.id)}
                      className="w-full rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-left transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-black text-[var(--cliente-card-text)]">{index + 1}. {seller.name}</p>
                          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{seller.leads} lead(s) | {seller.won} ganho(s) | {Math.round(seller.conversion * 100)}% conversao</p>
                        </div>
                        <CrmBadge tone={seller.pending === null ? "neutral" : seller.pending ? "orange" : "green"}>{seller.pending === null ? "Pendências indisponíveis" : seller.pending ? `${seller.pending} pend.` : "em dia"}</CrmBadge>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <SalesFact label="Valor" value={formatCrmMoney(seller.value)} />
                        <SalesFact label="Quentes" value={String(seller.hot)} />
                        <SalesFact label="Resp. media" value={formatResponseTime(seller.avgFirstResponseMinutes, seller.responseSamples)} />
                        <SalesFact label="Em atendimento" value={String(seller.activeChats)} />
                      </div>
                    </button>
                  ))
                ) : (
                  <CrmEmpty title="Sem vendedores atribuidos" description="Quando os leads tiverem responsavel, o ranking aparece aqui." />
                )}
              </div>
            </CrmPanel>
          ) : null}

          <CrmPanel>
            <CrmSectionTitle
              title="Ficha do cliente"
              action={view !== "analytics" ? (
                <CrmButton type="button" aria-label="Fechar ficha do cliente" onClick={closeLeadDetails} className="!min-h-9 !px-2.5">
                  <X className="h-4 w-4" aria-hidden="true" />
                </CrmButton>
              ) : null}
            />
            {selectedLead ? <p role="status" className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">
              {detailSyncMessage}
            </p> : null}
            {selectedLead ? (
              <div className="mt-5 space-y-4">
                {tenant?.tenantId ? <OpportunityConversationFields key={detailScope} groups={detail?.commercialCaseFields}
                  tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate} onRefresh={() => loadDetail(selectedLead.id)} /> : null}
                <div className="rounded-[20px] border border-[var(--cliente-border)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--cliente-primary)_8%,var(--cliente-card)),var(--cliente-card))] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <CrmAvatar
                      name={selectedLead.nome}
                      subtitle={[selectedLead.opportunityTitle, selectedLead.empresa || selectedLead.email || selectedLead.telefone].filter(Boolean).join(" · ")}
                      size="lg"
                      photoUrl={leadPhotoUrl(selectedLead)}
                    />
                    <div className="flex flex-wrap gap-2">
                      <CrmBadge tone="blue">{getPipelineStageLabel(normalizeStage(selectedLead))}</CrmBadge>
                      {selectedLead.heat ? <CrmBadge tone={heatTone(selectedLead.heat)}>{selectedLead.heat}</CrmBadge> : null}
                      {detail?.stagePolicy?.slaBreached ? <CrmBadge tone="orange">sem retorno</CrmBadge> : null}
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <SalesFact label="Valor" value={formatCrmMoney(selectedLead.potentialValue)} />
                    <SalesFact label="Score" value={String(selectedLead.score ?? detail?.qualification?.score ?? "--")} />
                    <SalesFact label="Responsavel" value={selectedLead.owner || detail?.stagePolicy?.ownerName || "Sem responsavel"} />
                    <SalesFact label="Origem" value={selectedOrigin} />
                  </div>

                  {canManageAssignments ? (
                    <div className="mt-4 rounded-[16px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                      <label className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]" htmlFor="lead-owner-select">
                        Trocar responsável
                      </label>
                      <div className="mt-2 flex gap-2">
                        <CrmSelect
                          id="lead-owner-select"
                          value={sellerOptions.some((seller) => seller.id === selectedLead.ownerId) ? selectedLead.ownerId : ""}
                          onChange={(event) => {
                            const sellerId = event.target.value;
                            if (sellerId) void distributeLeads("specific", [selectedLead.id], sellerId);
                          }}
                          disabled={distributingLeads || !sellerOptions.length}
                        >
                          <option value="">{sellerOptions.length ? "Selecione o vendedor" : "Nenhum vendedor ativo"}</option>
                          {sellerOptions.map((seller) => <option key={seller.id} value={seller.id}>{seller.name} • {presenceLabel(seller.presence)}</option>)}
                        </CrmSelect>
                        {selectedLead.ownerId || selectedLead.owner ? (
                          <button
                            type="button"
                            onClick={() => void distributeLeads("unassign", [selectedLead.id])}
                            disabled={distributingLeads}
                            className="shrink-0 rounded-[12px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-bold text-[var(--cliente-card-text-soft)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-55"
                          >
                            Remover
                          </button>
                        ) : null}
                        {distributingLeads ? <Loader2 className="mt-3 h-4 w-4 shrink-0 animate-spin text-[var(--cliente-primary)]" /> : null}
                      </div>
                      <p className="mt-2 text-[11px] leading-4 text-[var(--cliente-card-text-soft)]">
                        Apenas vendedores ativos aparecem aqui. A conversa vinculada acompanha a alteração.
                      </p>
                    </div>
                  ) : null}

                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    <Link href={leadDestination("inbox", selectedLead.id)} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-xs font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                      {selectedLead.id === leadFromQuery && commercialBack?.page === "inbox" ? commercialBack.label : "Conversa"}
                    </Link>
                    <Link href={leadDestination("proposals", selectedLead.id, { create: canManageProposals ? "proposal" : undefined })} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-xs font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                      {canManageProposals ? "Criar proposta" : "Ver propostas"}
                    </Link>
                    <Link href={leadDestination("agenda", selectedLead.id, { create: canOperate ? "return" : undefined })} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-xs font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                      {canOperate ? "Agendar retorno" : "Ver agenda"}
                    </Link>
                    <CrmButton type="button" onClick={() => setEditing(true)} disabled={!canOperate}>Editar</CrmButton>
                  </div>

                  {selectedLead.telefone ? (
                    <Link href={leadDestination("inbox", selectedLead.id)} className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-[14px] bg-[var(--cliente-success)] px-4 py-3 text-sm font-black text-white transition hover:brightness-95">
                      <MessageSquareText className="h-4 w-4" />
                      Atender na Cyprian
                    </Link>
                  ) : null}
                </div>

                {!showLeadDrawer && postSaleCard}

                {selectedOrders.length || selectedCustomerOrders ? (
                  <div className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-success)_24%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-success)_8%,var(--cliente-card)),var(--cliente-card))] p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-black uppercase text-[var(--cliente-success)]">Compras e receita</p>
                        <p className="mt-2 text-sm font-bold text-[var(--cliente-card-text)]">
                          {selectedCustomerOrders} pedido(s) no historico deste cliente
                        </p>
                      </div>
                      <CrmBadge tone="green">LTV {formatCrmMoney(selectedCustomerLtv)}</CrmBadge>
                    </div>
                    <p className="mt-2 text-[11px] leading-4 text-[var(--cliente-card-text-soft)]">
                      Receita confirmada na loja. Pedidos pendentes e estornos integrais nao entram no LTV.
                    </p>
                    <div className="mt-4 space-y-2">
                      {selectedOrders.slice(0, 3).map((order) => (
                        <div key={order.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">
                                Pedido {order.orderNumber || order.id.slice(-8)}
                              </p>
                              <p className="mt-1 truncate text-[11px] text-[var(--cliente-card-text-soft)]">
                                {(order.purchasedProductNames || []).join(", ") || order.provider || "E-commerce"}
                              </p>
                            </div>
                            <span className="shrink-0 text-xs font-black text-[var(--cliente-card-text)]">{formatCrmMoney(order.totalPrice)}</span>
                          </div>
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <CrmBadge tone={ecommerceJourneyTone(order.journeyState, order.paymentStatus, order.fulfillmentStatus)}>
                              {ecommerceJourneyLabel(order.journeyState, order.paymentStatus, order.fulfillmentStatus)}
                            </CrmBadge>
                            {order.trackingCode ? <CrmBadge tone="blue">rastreio {order.trackingCode}</CrmBadge> : null}
                            <span className="text-[11px] text-[var(--cliente-card-text-muted)]">
                              {formatCrmDate(order.orderedAt || order.updatedAt || order.createdAt, "sem data")}
                            </span>
                          </div>
                          {order.trackingUrl?.startsWith("https://") ? (
                            <a
                              href={order.trackingUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-3 inline-flex text-xs font-black text-[var(--cliente-primary)] hover:underline"
                            >
                              Acompanhar entrega
                            </a>
                          ) : null}
                          {ecommerceJourneyState(order.journeyState, order.paymentStatus, order.fulfillmentStatus) === "order_created" && order.checkoutUrl?.startsWith("https://") ? (
                            <a
                              href={order.checkoutUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-3 inline-flex text-xs font-black text-[var(--cliente-primary)] hover:underline"
                            >
                              Abrir checkout do pedido
                            </a>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {selectedRecommendedOffer ? (
                      <div className="mt-3 rounded-[14px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_26%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-[11px] font-black uppercase tracking-wide text-[var(--cliente-ai)]">Proxima oferta</p>
                            <p className="mt-1 text-sm font-black text-[var(--cliente-card-text)]">{selectedRecommendedOffer}</p>
                            <p className="mt-1 text-[11px] text-[var(--cliente-card-text-soft)]">{selectedRecommendationRelation}. A IA e o vendedor recebem esta sugestao apenas apos a entrega.</p>
                          </div>
                          <CrmBadge tone="purple">catalogo</CrmBadge>
                        </div>
                        {selectedRecommendedOfferUrl.startsWith("https://") ? (
                          <a
                            href={selectedRecommendedOfferUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-3 inline-flex text-xs font-black text-[var(--cliente-ai)] hover:underline"
                          >
                            Abrir oferta recomendada
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {selectedEcommerceActions.some((action) => action.status === "pending" || action.status === "sent") ? (
                  <div className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_24%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_7%,var(--cliente-card)),var(--cliente-card))] p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-black uppercase text-[var(--cliente-primary)]">Fila de pos-venda</p>
                        <p className="mt-2 text-sm font-bold text-[var(--cliente-card-text)]">Acoes prontas para esta relacao</p>
                      </div>
                      <CrmBadge tone="blue">{selectedEcommerceActions.filter((action) => action.status === "pending" || action.status === "sent").length} pendente(s)</CrmBadge>
                    </div>
                    <div className="mt-4 space-y-2">
                      {selectedEcommerceActions
                        .filter((action) => action.status === "pending" || action.status === "sent")
                        .slice(0, 4)
                        .map((action) => (
                          <div key={action.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-xs font-black text-[var(--cliente-card-text)]">{action.title || ecommerceActionLabel(action.type)}</p>
                                <p className="mt-1 text-[11px] leading-4 text-[var(--cliente-card-text-soft)]">{action.detail || "Revise o contexto antes de concluir a acao."}</p>
                              </div>
                              <CrmBadge tone={action.status === "sent" ? "green" : "orange"}>{action.status === "sent" ? "enviado" : "aguardando"}</CrmBadge>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <Link
                                href={leadDestination("inbox", selectedLead.id)}
                                className="inline-flex items-center rounded-lg border border-[var(--cliente-border)] px-2.5 py-1.5 text-[11px] font-black text-[var(--cliente-card-text)] hover:bg-[var(--cliente-panel-soft)]"
                              >
                                Abrir conversa
                              </Link>
                              <button
                                type="button"
                                disabled={!canOperate || updatingEcommerceActionId === action.id}
                                onClick={() => void updateEcommerceAction(action.id, "done")}
                                className="inline-flex items-center rounded-lg bg-[var(--cliente-success)] px-2.5 py-1.5 text-[11px] font-black text-white disabled:opacity-55"
                              >
                                {updatingEcommerceActionId === action.id ? "Salvando..." : "Concluir"}
                              </button>
                              <button
                                type="button"
                                disabled={!canOperate || updatingEcommerceActionId === action.id}
                                onClick={() => void updateEcommerceAction(action.id, "dismissed")}
                                className="inline-flex items-center rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-[var(--cliente-card-text-soft)] hover:bg-[var(--cliente-panel-soft)] disabled:opacity-55"
                              >
                                Ignorar
                              </button>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                ) : null}

                <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">{registeredActivity ? "Retorno registrado" : "Sugestão da Cyprian"}</p>
                      <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">{selectedNextAction}</p>
                      {registeredActivity ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{formatCrmDate(registeredActivity.dueAt, "Sem prazo definido")} · {registeredActivity.ownerName || "Responsável não informado"}</p> : null}
                    </div>
                    <CrmBadge tone={registeredActivity ? "blue" : detail?.stagePolicy?.slaBreached ? "orange" : "purple"}>{registeredActivity ? "Registrado na Agenda" : detail?.stagePolicy?.slaBreached ? "agir hoje" : "sugestão"}</CrmBadge>
                  </div>
                  {quickFollowUp}
                  {selectedJourney ? (
                    <div className="mt-4 rounded-[16px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <CrmBadge tone="purple">{selectedJourney.lifecycleLabel}</CrmBadge>
                        <CrmBadge tone="blue">{selectedJourney.motionLabel}</CrmBadge>
                        <CrmBadge tone={selectedJourney.urgency === "now" || selectedJourney.urgency === "today" ? "orange" : "neutral"}>
                          {selectedJourney.urgency === "now" ? "agora" : selectedJourney.urgency === "today" ? "hoje" : selectedJourney.urgency === "waiting" ? "aguardando" : "programar"}
                        </CrmBadge>
                      </div>
                      <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text)]">{selectedJourney.reason}</p>
                      <p className="mt-3 text-xs font-black text-[var(--cliente-ai)]">Como abordar</p>
                      <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{selectedJourney.messageBrief}</p>
                      <div className="mt-3 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                        <p className="text-xs leading-5 text-[var(--cliente-card-text)]">{selectedJourney.suggestedMessage}</p>
                        <CrmButton
                          type="button"
                          tone="secondary"
                          className="mt-2"
                          onClick={() => navigator.clipboard.writeText(selectedJourney.suggestedMessage).then(() => setNotice("Mensagem sugerida copiada."))}
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Copiar sugestao
                        </CrmButton>
                      </div>
                      {selectedJourney.requiresTemplate ? (
                        <p className="mt-2 text-xs font-bold text-orange-700">WhatsApp fora da janela de atendimento: use um template aprovado.</p>
                      ) : selectedJourney.dueAt && selectedJourney.urgency !== "now" ? (
                        <p className="mt-2 text-[11px] text-[var(--cliente-card-text-muted)]">Momento recomendado: {formatCrmDate(selectedJourney.dueAt)}</p>
                      ) : null}
                    </div>
                  ) : null}
                  {!showLeadDrawer && stageControl}
                  {!selectedJourney && (detail?.qualification?.nextAction || detail?.qualification?.label || selectedLead.qualification?.nextAction) ? (
                    <div className="mt-4 rounded-[16px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] p-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-black uppercase text-[var(--cliente-ai)]">Sugestao da Cyprian</p>
                        {detail?.qualification?.label ? <CrmBadge tone="purple">{detail.qualification.label}</CrmBadge> : null}
                      </div>
                      <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                        {detail?.qualification?.nextAction || selectedLead.qualification?.nextAction || "Revise o contexto e defina o proximo passo comercial."}
                      </p>
                    </div>
                  ) : null}
                </div>

                <details key={`attribution-${selectedLead.id}`} className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,var(--cliente-border))] bg-[var(--cliente-card)] p-4">
                  <summary className="cursor-pointer text-sm font-semibold text-[var(--cliente-card-text)]">Origem e campanha</summary>
                  <div className="mt-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-black uppercase text-[var(--cliente-primary)]">Origem e campanha</p>
                      <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">{selectedAttribution.campaign}</p>
                    </div>
                    <CrmBadge tone={selectedAttribution.clickId === "Registrado" ? "green" : "orange"}>
                      {selectedAttribution.clickId === "Registrado" ? "click rastreado" : "sem click id"}
                    </CrmBadge>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <SalesFact label="Fonte" value={selectedAttribution.source} />
                    <SalesFact label="Meio" value={selectedAttribution.medium} />
                    <SalesFact label="Primeiro toque" value={selectedAttribution.firstTouchLabel} />
                    <SalesFact label="Ultimo toque" value={selectedAttribution.lastTouchLabel} />
                  </div>
                  <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                    Criativo/conteudo: {selectedAttribution.content}. Essa leitura alimenta campanhas e relatorios quando UTMs, gclid ou fbclid chegam corretamente.
                  </p>
                  </div>
                </details>

                <div className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_22%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_10%,var(--cliente-card)),var(--cliente-card))] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-xs font-black uppercase text-[var(--cliente-primary)]">
                        <FileText className="h-3.5 w-3.5" />
                        Resumo comercial
                      </p>
                      <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">
                        {selectedCommercialDossier?.title || selectedLead.aiRecommendedOffer || "Contexto da negociação"}
                      </p>
                      <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                        {selectedCommercialDossier?.sellerBrief || selectedCommercialDossier?.summary || selectedLead.aiLeadSummary || "Sem resumo comercial consolidado ainda."}
                      </p>
                    </div>
                    <CrmBadge>{selectedCommercialDossier?.triggerLabel || (selectedCommercialDossier?.sellerBrief || selectedCommercialDossier?.summary || selectedLead.aiLeadSummary ? "Resumo registrado" : "Sem resumo")}</CrmBadge>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <SalesFact label="Objetivo" value={selectedCommercialDossier?.objective || "Não identificado"} />
                    <SalesFact label="Oferta" value={selectedCommercialDossier?.recommendedOffer || selectedLead.aiRecommendedOffer || "Não identificada"} />
                    <SalesFact label="Proximo passo" value={formatAiAction(selectedCommercialDossier?.nextAction || selectedLead.aiNextAction)} />
                    <SalesFact label="Atualizado" value={formatCrmDate(selectedCommercialDossier?.updatedAt, "Sem data registrada")} />
                  </div>
                  {(selectedCommercialDossier?.diagnosis || selectedCommercialDossier?.personalizedPlan || selectedCommercialDossier?.sellerNextMove) ? (
                    <div className="mt-4 rounded-[16px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_20%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-3">
                      <p className="text-[10px] font-black uppercase text-[var(--cliente-ai)]">Plano da IA</p>
                      {selectedCommercialDossier?.diagnosis ? <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]"><span className="font-black">Diagnostico:</span> {selectedCommercialDossier.diagnosis}</p> : null}
                      {selectedCommercialDossier?.personalizedPlan ? <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]"><span className="font-black">Plano:</span> {selectedCommercialDossier.personalizedPlan}</p> : null}
                      {selectedCommercialDossier?.sellerNextMove ? <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]"><span className="font-black">Vendedor:</span> {selectedCommercialDossier.sellerNextMove}</p> : null}
                    </div>
                  ) : null}
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Dores</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {(selectedCommercialDossier?.painPoints || []).slice(0, 4).map((item) => (
                          <CrmBadge key={item} tone="orange">{item}</CrmBadge>
                        ))}
                        {!(selectedCommercialDossier?.painPoints || []).length ? <CrmBadge>Não identificadas</CrmBadge> : null}
                      </div>
                    </div>
                    <div>
                      <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Perguntas pendentes</p>
                      <div className="mt-2 space-y-1">
                        {(selectedCommercialDossier?.questionsToAsk || []).slice(0, 3).map((item) => (
                          <p key={item} className="text-xs leading-5 text-[var(--cliente-card-text-soft)]">- {item}</p>
                        ))}
                        {!(selectedCommercialDossier?.questionsToAsk || []).length ? <p className="text-xs text-[var(--cliente-card-text-soft)]">Nenhuma pergunta critica pendente.</p> : null}
                      </div>
                    </div>
                  </div>
                  {(selectedCommercialDossier?.talkingPoints || []).length ? (
                    <div className="mt-4 space-y-2">
                      <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Roteiro recomendado</p>
                      {(selectedCommercialDossier?.talkingPoints || []).slice(0, 4).map((item) => (
                        <p key={item} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                          {item}
                        </p>
                      ))}
                    </div>
                  ) : null}
                </div>

                <details key={`ai-evidence-${selectedLead.id}`} className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_20%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-4">
                  <summary className="cursor-pointer text-sm font-semibold text-[var(--cliente-ai)]">Análise e evidências da Cyprian</summary>
                  <div className="mt-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-xs font-black uppercase text-[var(--cliente-ai)]">
                        <Bot className="h-3.5 w-3.5" />
                        IA aplicada
                      </p>
                      <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">{formatAiAction(selectedLead.aiNextAction)}</p>
                    </div>
                    <CrmBadge tone={getTemperatureTone(selectedLead.aiCommercialTemperature)}>{formatTemperature(selectedLead.aiCommercialTemperature)}</CrmBadge>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <SalesFact label="Oferta" value={selectedLead.aiRecommendedOffer || "Nao definida"} />
                    <SalesFact label="Objetivo IA" value={selectedLead.aiResponseGoal || "Nao definido"} />
                    <SalesFact label="Confianca" value={typeof selectedLead.aiPlannerConfidence === "number" ? `${Math.round(selectedLead.aiPlannerConfidence * 100)}%` : "--"} />
                    <SalesFact label="Captura" value={selectedLead.aiCaptureChecklist ? "Em andamento" : "Sem checklist"} />
                  </div>
                  {selectedAiEvidence.length ? (
                    <div className="mt-4 grid grid-cols-2 gap-2">
                      {selectedAiEvidence.slice(0, 4).map((item) => (
                        <CommercialEvidenceFact key={item.label} fact={item} />
                      ))}
                    </div>
                  ) : null}
                  <CommercialMediaInsight insight={selectedLead.aiLatestMediaInsight} />
                  <CommercialReadNotice state={selectedLead.aiCommercialReadState} />
                  {tenant?.tenantId && canOperate && isDesktopCrmViewport ? <CommercialReadReview key={`read:${tenant.tenantId}:${tenant.userId}:${selectedLead.id}`} tenantId={tenant.tenantId} leadId={selectedLead.id} state={selectedLead.aiCommercialReadState} onSaved={() => { void loadDetail(selectedLead.id); }} /> : null}
                  {tenant?.tenantId && isDesktopCrmViewport ? <CommercialQualificationReview key={`${tenant.tenantId}:${tenant.userId}:${selectedLead.id}`} tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate}
                    onSaved={() => { void loadDetail(selectedLead.id); }} onEditingChange={setReviewingQualification} /> : null}
                  {selectedLead.aiLeadSummary ? <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{selectedLead.aiLeadSummary}</p> : null}
                  </div>
                </details>

                <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">Atendimento e agenda</p>
                    <CrmBadge tone="blue">{selectedConversationCount === undefined ? "Resumo indisponível" : `${selectedConversationCount} conversa(s)`}</CrmBadge>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <SalesFact label="Pendentes" value={String(selectedConversationSummary?.pending ?? "—")} />
                    <SalesFact label="Resolvidas" value={String(selectedConversationSummary?.resolved ?? "—")} />
                    <SalesFact label="Alta prioridade" value={String(selectedConversationSummary?.highPriority ?? "—")} />
                    <SalesFact label="Ultima interacao" value={formatCrmDate(selectedConversationSummary?.lastInteractionAt, "sem data")} />
                  </div>
                  {!showLeadDrawer && appointmentCard}
                  {detail?.relatedChats?.length ? (
                    <div className="mt-3 space-y-2">
                      {detail.relatedChats.slice(0, 3).map((chat) => (
                        <Link
                          key={chat.id}
                          href={leadDestination("inbox", selectedLead.id, { chatId: chat.id })}
                          className="block rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 transition hover:bg-[var(--cliente-panel-soft)]"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">{chat.contactName || chat.contactPhone || "Conversa"}</p>
                            {chat.unreadCount ? <CrmBadge tone="green">{chat.unreadCount} novas</CrmBadge> : null}
                          </div>
                          <p className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{chat.lastMessage || chat.channel || "Abrir historico"}</p>
                          <p className="mt-1 text-[11px] text-[var(--cliente-card-text-muted)]">{formatCrmDate(chat.lastMessageTime, "sem data")}</p>
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </div>

                {(selectedDocuments.length || selectedTimeline.length) ? (
                  <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">Documentos e historico</p>
                      <CrmBadge tone="neutral">{selectedDocuments.length + selectedTimeline.length}</CrmBadge>
                    </div>
                    {selectedDocuments.length ? (
                      <div className="mt-4 space-y-2">
                        {selectedDocuments.slice(0, 3).map((document) => (
                          <div key={document.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">{getLeadDocumentTitle(document)}</p>
                                <p className="mt-1 text-[11px] font-bold text-[var(--cliente-card-text-muted)]">
                                  {formatLeadDocumentType(document.type)} | {formatCrmDate(document.updatedAt || document.createdAt, "sem data")}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => copyLeadDocument(document)}
                                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border border-[var(--cliente-border)] text-[var(--cliente-card-text-soft)] transition hover:bg-[var(--cliente-panel-soft)] hover:text-[var(--cliente-card-text)]"
                                aria-label="Copiar documento da IA"
                                title="Copiar documento"
                              >
                                <Copy className="h-4 w-4" />
                              </button>
                            </div>
                            <p className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{getLeadDocumentSummary(document)}</p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {selectedTimeline.length ? (
                      <div className="mt-4 space-y-2">
                        {selectedTimeline.slice(0, 5).map((event) => (
                          <div key={event.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs font-black text-[var(--cliente-card-text)]">{event.title || event.type || "Evento"}</p>
                              <span className="shrink-0 text-[10px] font-bold text-[var(--cliente-card-text-muted)]">{formatCrmDate(event.createdAt, "--")}</span>
                            </div>
                            {event.detail ? <p className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{event.detail}</p> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="mt-5"><CrmEmpty title="Selecione um cliente" /></div>
            )}
          </CrmPanel>

          <CrmPanel>
            <CrmSectionTitle eyebrow="Rotina" title="Atividades e pendencias" description="Registre proxima acao, acompanhe tarefas abertas e deixe observacoes da negociacao." />
            {detailLoading ? <div className="mt-4"><CrmEmpty title="Carregando ficha" /></div> : null}
            {selectedLead ? (
              <div className="mt-4 space-y-4">
                {!showLeadDrawer ? <CommercialActivities key={selectedLead.id} leadId={selectedLead.id} leads={[selectedLead]} onChanged={() => loadDetail(selectedLead.id)} onNextActivityChange={setNextRegisteredActivity} /> : null}
                <form onSubmit={createNote} className="space-y-2">
                  <CrmTextarea value={noteText} onChange={(event) => setNoteText(event.target.value)} disabled={!canOperate} placeholder="Adicionar nota interna" rows={3} className="w-full" />
                  <CrmButton type="submit" disabled={!canOperate || savingNote || !noteText.trim()} className="w-full">
                    {savingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    Salvar nota
                  </CrmButton>
                </form>
                <div className="space-y-2">
                  {(detail?.notes || []).slice(0, 3).map((note) => (
                    <div key={note.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                      <p className="text-xs text-[var(--cliente-card-text)]">{note.text || "-"}</p>
                      <p className="mt-1 text-[11px] text-[var(--cliente-card-text-soft)]">{formatCrmDate(note.createdAt)}</p>
                    </div>
                  ))}
                </div>
              </div>
          ) : null}

        </CrmPanel>

          <CrmPanel>
            <CrmSectionTitle eyebrow="Base" title="Importar contatos" />
            <form onSubmit={importLeadBase} className="mt-4 space-y-3">
              <input type="file" accept=".csv,text/csv" disabled={!canOperate} onChange={(event) => setImportFile(event.target.files?.[0] || null)} className="block w-full rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm text-[var(--cliente-card-text)]" />
              <CrmButton type="submit" tone="primary" disabled={!canOperate || importing || !importFile} className="w-full">
                {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                Importar base
              </CrmButton>
            </form>
          </CrmPanel>
        </aside> : null}
      </section>

      <details className={styles.secondaryPanel}>
        <summary><ChevronDown size={15} aria-hidden="true" /> Resumo e gestão da carteira</summary>
        <div className={styles.secondaryBody}>
          <div className="grid grid-cols-2 gap-2">
            <CrmMetric label="Registros nesta visão" value={String(summary.total)} detail={nextLeadOffset !== null ? `${leads.length} de ${totalLeadCount} carregados` : `${totalLeadCount} na carteira`} icon={UsersRound} tone="blue" />
            <CrmMetric label="Valor nesta visão" value={summary.knownValueCount ? formatCrmMoney(summary.totalValue) : "Não informado"} detail={`${summary.knownValueCount} com valor · ${summary.unknownValueCount} sem valor`} icon={DollarSign} tone="green" />
          </div>
        {canManageAssignments ? (
          <section className="mt-3 border-t border-[var(--cliente-border)] pt-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <p className="text-xs font-black uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Equipe agora</p>
                <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
                  {sellerOptions.filter((seller) => seller.presence === "online").length} online de {sellerOptions.length} vendedor(es)
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {sellerOptions.length ? sellerOptions.map((seller) => (
                  <button
                    key={seller.id}
                    type="button"
                    onClick={() => setOwnerFilter(seller.id)}
                    title={`Filtrar carteira de ${seller.name}`}
                    className="inline-flex items-center gap-2 rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-bold text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-primary)]"
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 rounded-full ${seller.presence === "online" ? "bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.14)]" : seller.presence === "away" ? "bg-amber-400" : "bg-slate-300"}`}
                    />
                    {seller.name}
                    <span className="font-medium text-[var(--cliente-card-text-muted)]">{presenceLabel(seller.presence)}</span>
                  </button>
                )) : <span className="text-xs text-[var(--cliente-card-text-muted)]">Nenhum vendedor ativo cadastrado.</span>}
              </div>
            </div>
          </section>
        ) : null}
          {canManageAssignments && !selectedLeadIds.length && visibleUnassignedLeadIds.length > 0 ? (
            <details className={`${styles.secondaryPanel} mt-3`}>
              <summary><ChevronDown size={14} aria-hidden="true" /> Distribuição de clientes sem responsável</summary>
              <div className={`${styles.secondaryBody} ${styles.rowActions}`}>
              {canManageAssignments ? (
                <>
                  <button
                    type="button"
                    onClick={() => void distributeLeads("balanced")}
                    disabled={distributingLeads || assignmentOverLimit || !assignmentLeadIds.length}
                    className={`${selectedLeadIds.length ? "" : "sm:ml-auto"} inline-flex items-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-black text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-55`}
                  >
                    {distributingLeads ? <Loader2 className="h-4 w-4 animate-spin" /> : <Shuffle className="h-4 w-4" />}
                    {selectedLeadIds.length ? `Equilibrar ${selectedLeadIds.length}` : `Distribuir igualmente ${visibleUnassignedLeadIds.length} sem responsável`}
                  </button>
                  <button
                    type="button"
                    onClick={() => void distributeLeads("random")}
                    disabled={distributingLeads || assignmentOverLimit || !assignmentLeadIds.length}
                    className="inline-flex items-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs font-black text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-55"
                    title="Distribui entre vendedores disponíveis e com capacidade"
                  >
                    <Shuffle className="h-4 w-4" />
                    Distribuir aleatoriamente
                  </button>
                  {assignmentOverLimit ? <p role="status" className="basis-full text-xs text-[var(--cliente-card-text-soft)]">{assignmentLimitMessage}</p> : null}
                </>
              ) : null}

              </div>
            </details>
          ) : null}
          <nav className={`${styles.rowActions} mt-2`} aria-label="Atalhos da carteira">
            <CrmLinkButton href={commercialHref("proposals", { tenantId: tenant?.tenantId })}>Propostas</CrmLinkButton>
            <CrmLinkButton href={commercialHref("agenda", { tenantId: tenant?.tenantId })}>Agenda</CrmLinkButton>
            {hasModule("inbox") ? <CrmLinkButton href={commercialHref("inbox", { tenantId: tenant?.tenantId })}>Conversas</CrmLinkButton> : null}
          </nav>
        </div>
      </details>

      <dialog ref={stageDialog} className={styles.confirmDialog} aria-labelledby="crm-stage-dialog-title" aria-describedby="crm-stage-dialog-description"
        onKeyDown={event => event.stopPropagation()} onClose={() => setStageChange(null)}>
        {stageChange ? <>
          <h2 id="crm-stage-dialog-title">{stageChange.action}</h2>
          <p id="crm-stage-dialog-description">{stageChange.leadName} vai de {getPipelineStageLabel(stageChange.from)} para {getPipelineStageLabel(stageChange.to)}.</p>
          <div className={styles.rowActions}>
            <CrmButton type="button" autoFocus onClick={() => stageDialog.current?.close()}>Cancelar</CrmButton>
            <CrmButton type="button" tone="primary" disabled={stageChange.actor !== stageActor} onClick={() => {
              stageDialog.current?.close();
              void updateStage(stageChange.leadId, stageChange.to, stageChange.from);
            }}>{stageChange.action}</CrmButton>
          </div>
        </> : null}
      </dialog>

      <CustomerProfileDrawer
        open={creatingLead}
        onClose={() => setCreatingLead(false)}
        title="Novo cliente ou oportunidade"
        subtitle="Cadastre o essencial agora e complete a ficha durante a venda."
        status={getPipelineStageLabel(newLeadForm.pipelineStage)}
        footer={
          <CrmButton form="lead-create-form" type="submit" tone="primary" disabled={!canOperate || savingNewLead} className="w-full">
            {savingNewLead ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Criar cliente
          </CrmButton>
        }
      >
        <form id="lead-create-form" onSubmit={createLead} className="space-y-5">
          <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
            Nome, telefone ou e-mail já são suficientes. A oportunidade entra no funil e fica atribuída a você.
          </div>
          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Dados principais</p>
            <CrmInput autoFocus value={newLeadForm.nome} onChange={(event) => setNewLeadForm((current) => ({ ...current, nome: event.target.value }))} disabled={!canOperate} placeholder="Nome do cliente" className="w-full" />
            <CrmInput value={newLeadForm.empresa} onChange={(event) => setNewLeadForm((current) => ({ ...current, empresa: event.target.value }))} disabled={!canOperate} placeholder="Empresa (opcional)" className="w-full" />
            <div className="grid gap-3 sm:grid-cols-2">
              <CrmInput value={newLeadForm.telefone} onChange={(event) => setNewLeadForm((current) => ({ ...current, telefone: event.target.value }))} disabled={!canOperate} placeholder="WhatsApp ou telefone" className="w-full" />
              <CrmInput type="email" value={newLeadForm.email} onChange={(event) => setNewLeadForm((current) => ({ ...current, email: event.target.value }))} disabled={!canOperate} placeholder="E-mail" className="w-full" />
            </div>
          </div>
          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Oportunidade</p>
            <CrmSelect value={newLeadForm.pipelineStage} onChange={(event) => setNewLeadForm((current) => ({ ...current, pipelineStage: event.target.value }))} disabled={!canOperate} className="w-full">
              {(stageOptions.length ? stageOptions : ["captado"]).map((stage) => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
            </CrmSelect>
            <CrmInput type="number" min="0" step="0.01" value={newLeadForm.potentialValue} onChange={(event) => setNewLeadForm((current) => ({ ...current, potentialValue: event.target.value }))} disabled={!canOperate} placeholder="Valor potencial (opcional)" className="w-full" />
            <CrmTextarea value={newLeadForm.notes} onChange={(event) => setNewLeadForm((current) => ({ ...current, notes: event.target.value }))} disabled={!canOperate} placeholder="Contexto, necessidade ou próximo passo" rows={5} className="w-full" />
          </div>
        </form>
      </CustomerProfileDrawer>

      <CustomerProfileDrawer
        open={editing && Boolean(selectedLead)}
        onClose={() => setEditing(false)}
        title={selectedLead?.nome || "Contato"}
        subtitle={[selectedLead?.opportunityTitle, selectedLead?.empresa || selectedLead?.telefone || selectedLead?.email].filter(Boolean).join(" · ")}
        photoUrl={leadPhotoUrl(selectedLead)}
        status={selectedLead ? getPipelineStageLabel(normalizeStage(selectedLead)) : undefined}
        meta={
          selectedLead ? (
            <div className="grid grid-cols-2 gap-2">
              <SalesFact label="Responsavel" value={selectedLead.owner || detail?.stagePolicy?.ownerName || "Sem responsavel"} />
              <SalesFact label="Valor" value={formatCrmMoney(selectedLead.potentialValue)} />
              <SalesFact label="Temperatura" value={selectedLead.heat || "sem leitura"} />
              <SalesFact label="Origem" value={selectedOrigin} />
            </div>
          ) : null
        }
        footer={
          <CrmButton form="lead-edit-form" type="submit" tone="primary" disabled={!canOperate || savingLead} className="w-full">
            {savingLead ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Salvar contato
          </CrmButton>
        }
      >
        <form id="lead-edit-form" onSubmit={saveLead} className="space-y-5">
          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Dados principais</p>
            <CrmInput value={leadForm.nome} onChange={(event) => setLeadForm((current) => ({ ...current, nome: event.target.value }))} disabled={!canOperate} placeholder="Nome" className="w-full" />
            <CrmInput value={leadForm.empresa} onChange={(event) => setLeadForm((current) => ({ ...current, empresa: event.target.value }))} disabled={!canOperate} placeholder="Empresa" className="w-full" />
            <div className="grid grid-cols-2 gap-3">
              <CrmInput value={leadForm.telefone} onChange={(event) => setLeadForm((current) => ({ ...current, telefone: event.target.value }))} disabled={!canOperate} placeholder="Telefone" className="w-full" />
              <CrmInput value={leadForm.email} onChange={(event) => setLeadForm((current) => ({ ...current, email: event.target.value }))} disabled={!canOperate} placeholder="E-mail" className="w-full" />
            </div>
          </div>

          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Leitura comercial</p>
            <div className="grid grid-cols-2 gap-3">
              <CrmSelect value={leadForm.priority} onChange={(event) => setLeadForm((current) => ({ ...current, priority: event.target.value }))} disabled={!canOperate}>
                {priorityOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </CrmSelect>
              <CrmSelect value={leadForm.heat} onChange={(event) => setLeadForm((current) => ({ ...current, heat: event.target.value }))} disabled={!canOperate}>
                {heatOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </CrmSelect>
            </div>
            <CrmInput type="number" value={leadForm.potentialValue} onChange={(event) => setLeadForm((current) => ({ ...current, potentialValue: event.target.value }))} disabled={!canOperate} placeholder="Valor potencial" className="w-full" />
          </div>

          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Observacoes</p>
            <CrmTextarea value={leadForm.notes} onChange={(event) => setLeadForm((current) => ({ ...current, notes: event.target.value }))} disabled={!canOperate} placeholder="Resumo comercial, contexto e acordos" rows={6} className="w-full" />
          </div>
        </form>
      </CustomerProfileDrawer>

      <CustomerProfileDrawer
        open={showLeadDrawer && Boolean(selectedLead)}
        onClose={closeLeadDetails}
        title={selectedLead?.nome || "Contato"}
        subtitle={[selectedLead?.opportunityTitle, selectedLead?.empresa || selectedLead?.telefone || selectedLead?.email].filter(Boolean).join(" · ")}
        photoUrl={leadPhotoUrl(selectedLead)}
        status={selectedLead ? getPipelineStageLabel(normalizeStage(selectedLead)) : undefined}
        meta={
          selectedLead ? (
            <div className="grid grid-cols-2 gap-2">
              <SalesFact label="Valor" value={formatCrmMoney(selectedLead.potentialValue)} />
              <SalesFact label="Origem" value={selectedOrigin} />
              <SalesFact label="Responsavel" value={selectedLead.owner || detail?.stagePolicy?.ownerName || "Sem responsavel"} />
              <SalesFact label="Score" value={String(selectedLead.score ?? detail?.qualification?.score ?? "--")} />
            </div>
          ) : null
        }
      >
        {showLeadDrawer && selectedLead ? (
          <div className="space-y-4">
            <p role="status" className="text-xs text-[var(--cliente-card-text-soft)]">{detailSyncMessage}</p>
            {error ? <p role="alert" className="text-sm text-[var(--cliente-danger)]">{error}</p> : null}
            {postSaleCard}
            {selectedOrders.length ? <details className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
              <summary className="cursor-pointer text-sm font-bold">Pedidos vinculados</summary>
              <ul className="mt-3 space-y-3">
                {selectedOrders.map(order => <li key={order.id} className="min-w-0 border-t border-[var(--cliente-border)] pt-3 text-sm">
                  <p className="break-words font-semibold">Pedido {order.orderNumber || order.id.slice(-8)}</p>
                  <p className="mt-1 break-words text-xs text-[var(--cliente-card-text-soft)]">
                    {ECOMMERCE_JOURNEY_LABELS[postSaleOrderState(order)]} · {formatCrmDate(order.orderedAt || order.updatedAt || order.createdAt)}
                  </p>
                  {order.trackingUrl?.startsWith("https://") ? <CrmLinkButton href={order.trackingUrl} target="_blank" className="mt-2">Acompanhar entrega</CrmLinkButton> : null}
                </li>)}
              </ul>
            </details> : null}
            {canMoveStage ? stageControl : null}
            {tenant?.tenantId ? <OpportunityConversationFields key={detailScope} groups={detail?.commercialCaseFields}
              tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate} onRefresh={() => loadDetail(selectedLead.id)} /> : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Link href={leadDestination("inbox", selectedLead.id)} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                {selectedLead.id === leadFromQuery && commercialBack?.page === "inbox" ? commercialBack.label : "Conversa"}
              </Link>
              <Link href={leadDestination("proposals", selectedLead.id, { create: canManageProposals ? "proposal" : undefined })} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                {canManageProposals ? "Criar proposta" : "Ver propostas"}
              </Link>
              <Link href={leadDestination("agenda", selectedLead.id, { create: canOperate ? "return" : undefined })} className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]">
                {canOperate ? "Agendar retorno" : "Ver agenda"}
              </Link>
              <button
                type="button"
                onClick={() => {
                  setShowLeadDrawer(false);
                  setEditing(true);
                }}
                className="inline-flex items-center justify-center gap-2 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm font-bold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-panel-soft)]"
              >
                Editar ficha
              </button>
            </div>

            {selectedLead.telefone ? (
              <Link
                href={leadDestination("inbox", selectedLead.id)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-[16px] bg-[var(--cliente-success)] px-4 py-3 text-sm font-black text-white transition hover:brightness-95"
              >
                <MessageSquareText className="h-4 w-4" />
                Atender na Cyprian
              </Link>
            ) : null}

            <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
              <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Proxima acao</p>
              <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">{selectedNextAction}</p>
              {selectedLead.aiLeadSummary ? <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{selectedLead.aiLeadSummary}</p> : null}
            </div>

            <div className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,var(--cliente-border))] bg-[var(--cliente-card)] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[10px] font-black uppercase text-[var(--cliente-primary)]">Origem e campanha</p>
                  <p className="mt-2 text-sm font-bold text-[var(--cliente-card-text)]">{selectedAttribution.campaign}</p>
                  <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{selectedAttribution.source}</p>
                </div>
                <CrmBadge tone={selectedAttribution.clickId === "Registrado" ? "green" : "orange"}>
                  {selectedAttribution.clickId === "Registrado" ? "click rastreado" : "sem click id"}
                </CrmBadge>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <SalesFact label="Meio" value={selectedAttribution.medium} />
                <SalesFact label="Criativo" value={selectedAttribution.content} />
                <SalesFact label="Primeiro toque" value={selectedAttribution.firstTouchLabel} />
                <SalesFact label="Ultimo toque" value={selectedAttribution.lastTouchLabel} />
              </div>
            </div>

            <div className="rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_20%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[10px] font-black uppercase text-[var(--cliente-ai)]">IA aplicada</p>
                <CrmBadge tone={getTemperatureTone(selectedLead.aiCommercialTemperature)}>{formatTemperature(selectedLead.aiCommercialTemperature)}</CrmBadge>
              </div>
              <p className="mt-2 text-sm font-bold leading-6 text-[var(--cliente-card-text)]">{formatAiAction(selectedLead.aiNextAction)}</p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <SalesFact label="Oferta" value={selectedLead.aiRecommendedOffer || "Nao definida"} />
                <SalesFact label="Objetivo" value={selectedLead.aiResponseGoal || "Nao definido"} />
                <SalesFact label="Confianca" value={typeof selectedLead.aiPlannerConfidence === "number" ? `${Math.round(selectedLead.aiPlannerConfidence * 100)}%` : "--"} />
                <SalesFact label="Captura" value={selectedLead.aiCaptureChecklist ? "Em andamento" : "Sem checklist"} />
              </div>
              {selectedAiEvidence.length ? (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  {selectedAiEvidence.slice(0, 4).map((item) => (
                    <CommercialEvidenceFact key={item.label} fact={item} />
                  ))}
                </div>
              ) : null}
              <CommercialMediaInsight insight={selectedLead.aiLatestMediaInsight} />
              <CommercialReadNotice state={selectedLead.aiCommercialReadState} />
              {tenant?.tenantId && canOperate && !isDesktopCrmViewport ? <CommercialReadReview key={`read:${tenant.tenantId}:${tenant.userId}:${selectedLead.id}`} tenantId={tenant.tenantId} leadId={selectedLead.id} state={selectedLead.aiCommercialReadState} onSaved={() => { void loadDetail(selectedLead.id); }} /> : null}
              {tenant?.tenantId && !isDesktopCrmViewport ? <CommercialQualificationReview key={`${tenant.tenantId}:${tenant.userId}:${selectedLead.id}`} tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate}
                onSaved={() => { void loadDetail(selectedLead.id); }} onEditingChange={setReviewingQualification} /> : null}
            </div>

            <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Atendimento e agenda</p>
                <CrmBadge tone="blue">{selectedConversationCount === undefined ? "Resumo indisponível" : `${selectedConversationCount} conversa(s)`}</CrmBadge>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <SalesFact label="Pendentes" value={String(selectedConversationSummary?.pending ?? "—")} />
                <SalesFact label="Resolvidas" value={String(selectedConversationSummary?.resolved ?? "—")} />
                <SalesFact label="Alta prioridade" value={String(selectedConversationSummary?.highPriority ?? "—")} />
                <SalesFact label="Ultima interacao" value={formatCrmDate(selectedConversationSummary?.lastInteractionAt, "sem data")} />
              </div>
              {quickFollowUp}
              {appointmentCard}
            </div>

            {(selectedCommercialDossier?.painPoints?.length || selectedCommercialDossier?.questionsToAsk?.length || selectedDocuments.length || selectedTimeline.length) ? (
              <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
                <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">Contexto de venda</p>
                {selectedCommercialDossier?.painPoints?.length ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {selectedCommercialDossier.painPoints.slice(0, 4).map((item) => (
                      <CrmBadge key={item} tone="orange">{item}</CrmBadge>
                    ))}
                  </div>
                ) : null}
                {selectedCommercialDossier?.questionsToAsk?.length ? (
                  <div className="mt-3 space-y-1">
                    {selectedCommercialDossier.questionsToAsk.slice(0, 3).map((item) => (
                      <p key={item} className="text-xs leading-5 text-[var(--cliente-card-text-soft)]">- {item}</p>
                    ))}
                  </div>
                ) : null}
                {selectedDocuments.length ? (
                  <div className="mt-4 space-y-2">
                    {selectedDocuments.slice(0, 2).map((document) => (
                      <div key={document.id} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">{getLeadDocumentTitle(document)}</p>
                            <p className="mt-1 text-[11px] text-[var(--cliente-card-text-muted)]">{formatLeadDocumentType(document.type)}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyLeadDocument(document)}
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border border-[var(--cliente-border)] text-[var(--cliente-card-text-soft)] transition hover:bg-[var(--cliente-panel-soft)] hover:text-[var(--cliente-card-text)]"
                            aria-label="Copiar documento da IA"
                          >
                            <Copy className="h-4 w-4" />
                          </button>
                        </div>
                        <p className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{getLeadDocumentSummary(document)}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            <CommercialActivities key={selectedLead.id} leadId={selectedLead.id} leads={[selectedLead]} onChanged={() => loadDetail(selectedLead.id)} onNextActivityChange={setNextRegisteredActivity} />
          </div>
        ) : null}
      </CustomerProfileDrawer>
      </CrmWorkspace>
    </>
  );
}

function SalesFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2">
      <p className="text-[10px] font-black uppercase text-[var(--cliente-card-text-soft)]">{label}</p>
      <p className="mt-1 truncate text-xs font-bold text-[var(--cliente-card-text)]">{value}</p>
    </div>
  );
}
