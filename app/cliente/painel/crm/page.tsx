"use client";

import Link from "next/link";
import {
  commercialHref, commercialRecordId, commercialReturn, CRM_LIST_SEARCH_LIMIT, crmChannelFilter, crmFocusFilter, crmLeadSelection, crmPostSaleLead,
  readCrmList, rememberCrmList, type CrmFocusFilter,
} from "@/lib/client-commercial-navigation";
import type { CommercialCrmFieldGroup } from "@/lib/commercial-operating-plan";
import { OpportunityConversationFields } from "./opportunity-conversation-fields";
import { CrmAppointmentCard } from "./crm-appointment-card";
import { CrmPostSaleCard } from "./crm-post-sale-card";
import { CrmWhatsAppPermission } from "./crm-whatsapp-permission";
import { isPostSaleWon, latestPostSaleOrder, openPostSaleTask, postSaleOrderNeedsReview, postSaleOrderState } from "@/lib/crm-post-sale";
import type { PostSaleFinanceReview } from "@/lib/client-commercial-finance";
import { commercialValueCoverage, isHotCommercialOpportunity, type CommercialRecordIdentity } from "@/lib/crm-commercial-record";
import { commercialEvidenceFacts } from "@/lib/crm-field-evidence";
import { MAX_LEAD_ASSIGNMENT_BATCH } from "@/lib/lead-assignment";
import { CommercialQualificationReview } from "@/components/client/commercial-qualification-review";
import { OpportunityProposals } from "@/app/cliente/painel/components/opportunity-proposals";
import { CommercialReadNotice } from "@/components/client/commercial-read-notice";
import { CommercialReadReview } from "@/components/client/commercial-read-review";
import { CrmDetailRequests, crmDetailScope, reconcileCrmStageDraft } from "@/lib/crm-detail-refresh";
import { CommercialMediaInsight } from "@/components/client/commercial-evidence-fact";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CrmContactImportIssue, CrmContactImportResult } from "@/lib/crm-contact-import";
import { useRouter, useSearchParams } from "next/navigation";
import {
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
import { fetchInboxJson } from "@/lib/inbox-request";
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
import { RelationshipHistory } from "./relationship-history";
import type { SalesJourneyRecommendation } from "@/lib/sales-journey";
import type { EcommerceOrderJourneyState } from "@/lib/ecommerce-journey";
import { presentCrmOrderPayment, summarizeCrmOrderPayments } from "@/lib/crm-order-payment";
import { inferClientAccessProfile } from "@/lib/client-access-profiles";
import styles from "./customers.module.css";

const profileSections = [
  { id: "summary", label: "Resumo" },
  { id: "history", label: "Histórico" },
  { id: "data", label: "Dados" },
] as const;
type ProfileSection = (typeof profileSections)[number]["id"];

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
  postSaleFinance?: PostSaleFinanceReview | null;
  lead: LeadItem;
  assignment?: { assigned: boolean; name?: string | null };
  editRevision?: string;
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
    linkedToOpportunity?: boolean;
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
const CRM_LEAD_LIST = `leads?limit=${CRM_PAGE_SIZE}&view=compact&signals=deferred`;
const CRM_RESUME_PAGE_LIMIT = 3;

type CrmLeadPage = {
  tenantId?: string;
  items?: LeadItem[];
  error?: string;
  pagination?: { total?: number; nextOffset?: number | null; hasMore?: boolean };
};

type CrmPipelinePage = {
  tenantId?: string;
  stages?: PipelineStageDefinition[];
  columns?: { stage: PipelineStageDefinition; count: number; items: { id: string; slaBreached?: boolean }[] }[];
  coverage?: { hasMore?: boolean };
  error?: string;
};

function readCrmPage<T>(tenantId: string, path: string, controller: AbortController) {
  return fetchInboxJson<T>(signal => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/${path}`, {
    signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
  }), 15_000);
}

function signalQueries(ids: string[]) {
  const paths: string[] = [];
  let query = "view=signals";
  for (const id of ids.slice(0, CRM_PAGE_SIZE)) {
    const parameter = `&${new URLSearchParams({ leadId: id })}`;
    if (query.length + parameter.length > 5_600) {
      paths.push(`leads?${query}`);
      query = "view=signals";
    }
    query += parameter;
  }
  if (query !== "view=signals") paths.push(`leads?${query}`);
  return paths;
}
type FocusFilter = CrmFocusFilter;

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

type LeadForm = typeof EMPTY_LEAD_FORM;
const leadFieldLabels: Record<keyof LeadForm, string> = {
  nome: "Nome", email: "E-mail", telefone: "Telefone", empresa: "Empresa", origem: "Origem", channel: "Canal",
  priority: "Prioridade", heat: "Temperatura", potentialValue: "Valor previsto", notes: "Observações",
};

function leadEditValues(lead: LeadItem): LeadForm {
  return {
    nome: lead.nome || "",
    email: lead.email || "",
    telefone: lead.telefone || "",
    empresa: lead.empresa || "",
    origem: lead.origem || "",
    channel: lead.channel || "",
    priority: lead.priority || "medium",
    heat: lead.heat || "morno",
    potentialValue: typeof lead.potentialValue === "number" ? String(lead.potentialValue) : "",
    notes: lead.notes || "",
  };
}

const heatOptions = ["frio", "morno", "quente"];
const wonStageIds = new Set(["ganho", "won", "closed_won"]);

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
    meta_ads: "Meta Ads",
    google: "Google",
    google_ads: "Google Ads",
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
  const { tenant } = useClienteTenant();
  return <CrmWorkspaceContent key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole])} />;
}

function CrmWorkspaceContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { id: leadFromQuery, invalid: invalidLeadBookmark } = crmLeadSelection(searchParams);
  const postSaleLead = crmPostSaleLead(searchParams);
  const viewFromQuery = searchParams.get("view");
  const resumeLeadId = searchParams.get("resumeList") === "1" ? leadFromQuery : null;
  const channelFilter = crmChannelFilter(searchParams.get("channel"));
  const focusFilter = crmFocusFilter(searchParams.get("focus"));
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
  const includeConversationSignals = hasModule("inbox");
  const commercialBack = commercialReturn(searchParams, tenant?.tenantId, leadFromQuery, "crm");

  function walletReturnHref(leadId: string) {
    const postSale = postSaleLead === leadId;
    const origin = leadFromQuery === leadId && commercialBack;
    return commercialHref("crm", { tenantId: tenant?.tenantId, leadId, view, crmChannel: channelFilter,
      crmFocus: focusFilter, crmResumeList: resumeLeadId === leadId, crmPostSale: postSale,
      returnTo: origin && (origin.page === "inbox" || (postSale && origin.page === "proposals")) ? origin.href : undefined });
  }

  function leadDestination(
    page: "agenda" | "proposals" | "inbox",
    leadId: string,
    options: { create?: "return" | "proposal"; chatId?: string } = {},
  ) {
    const origin = commercialReturn(searchParams, tenant?.tenantId, leadId, "crm");
    if (page === "inbox" && !options.chatId && origin?.page === "inbox") return origin.href;
    const returnTo = origin?.href || walletReturnHref(leadId);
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
  const unavailableLeadIds = useRef(new Set<string>());
  const [unavailableBookmark, setUnavailableBookmark] = useState<string | null>(null);
  const [stageEditorTenant, setStageEditorTenant] = useState<string | null>(null);
  const stageEditorReturn = useRef<HTMLElement | null>(null);
  function closeStageEditor() {
    setStageEditorTenant(null);
    window.requestAnimationFrame(() => stageEditorReturn.current?.focus({ preventScroll: true }));
  }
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
  const resumeScope = JSON.stringify([tenant?.tenantId, tenant?.userId, resumeLeadId]);
  const [walletResume, setWalletResume] = useState<{ scope: string; hasSnapshot: boolean } | null>(null);
  const [resumeScan, setResumeScan] = useState<{ id: string; pages: number; lastOffset: number | null } | null>(null);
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
  const [nextRegisteredActivity, setNextRegisteredActivity] = useState<{ scope: string; activity: CommercialActivity | null } | null>(null);
  const [savingNoteScope, setSavingNoteScope] = useState<string | null>(null);
  const noteRequest = useRef<string | null>(null);
  const [savingLead, setSavingLead] = useState(false);
  const [savingQuickFollowUp, setSavingQuickFollowUp] = useState(false);
  const quickFollowUpPending = useRef(false);
  const [savingNewLead, setSavingNewLead] = useState(false);
  const [newLeadError, setNewLeadError] = useState<string | null>(null);
  const [updatingEcommerceActionId, setUpdatingEcommerceActionId] = useState<string | null>(null);
  const [deletingLeads, setDeletingLeads] = useState(false);
  const [distributingLeads, setDistributingLeads] = useState(false);
  const [sellerOptions, setSellerOptions] = useState<Array<{ id: string; name: string; presence: SellerPresence; lastSeenAt?: unknown }>>([]);
  const [assignmentSellerId, setAssignmentSellerId] = useState("");
  const [showLeadProfile, setShowLeadProfile] = useState(Boolean(leadFromQuery));
  const [profileSection, setProfileSection] = useState<ProfileSection>("summary");
  const profileTrigger = useRef<HTMLButtonElement | null>(null);
  const walletHeading = useRef<HTMLHeadingElement>(null);
  const returnFocusLead = useRef<string | null>(null);
  const [returnNotice, setReturnNotice] = useState<{ id: string; filterScope: string } | null>(null);
  const [isDesktopCrmViewport, setIsDesktopCrmViewport] = useState(false);
  const showCurrentProfile = showLeadProfile && !invalidLeadBookmark && (!leadFromQuery || leadFromQuery === selectedLeadId);
  const showDesktopDetails = showCurrentProfile && isDesktopCrmViewport;
  const showLeadDrawer = showCurrentProfile && !isDesktopCrmViewport;
  const boardRef = useRef<HTMLDivElement>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastAssignmentAuditId, setLastAssignmentAuditId] = useState<string | null>(null);
  const assignmentRequest = useRef<{signature: string; key: string} | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const importRequest = useRef(false);
  const [importResult, setImportResult] = useState<CrmContactImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [showAllImportIssues, setShowAllImportIssues] = useState(false);
  const [nextStage, setNextStage] = useState("captado");
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const profileNeedsDetail = showCurrentProfile || editing || (isDesktopCrmViewport && view === "analytics");
  const [reviewingQualification, setReviewingQualification] = useState(false);
  const [creatingLead, setCreatingLead] = useState(false);
  const [leadForm, setLeadForm] = useState({ ...EMPTY_LEAD_FORM });
  const editSnapshot = useRef<{ scope: string; values: LeadForm } | null>(null);
  const editRequest = useRef(false);
  const [editConflicts, setEditConflicts] = useState<Array<{ field: keyof LeadForm; currentValue: string }>>([]);
  const [newLeadForm, setNewLeadForm] = useState({ ...EMPTY_LEAD_FORM, pipelineStage: "captado" });
  const detailRequests = useRef(new CrmDetailRequests());
  const workspaceRequest = useRef<AbortController | null>(null);
  const moreRequest = useRef<AbortController | null>(null);
  const [signalsLoading, setSignalsLoading] = useState(0);
  const detailScope = crmDetailScope(tenant?.tenantId, tenant?.userId, selectedLeadId);
  const noteText = noteDrafts[detailScope] || "";
  const savingNote = savingNoteScope === detailScope;
  const detail = detailRecord?.requestScope === detailScope ? detailRecord : null;
  const currentDetailScope = useRef(detailScope);
  currentDetailScope.current = detailScope;
  const pauseDetailRefresh = useRef(false);
  pauseDetailRefresh.current = editing || reviewingQualification || savingLead || savingStage || savingNote || deletingLeads || distributingLeads || importing || Boolean(updatingEcommerceActionId);
  const previousStageRecord = useRef<{ id: string; stage: string } | null>(null);
  const [detailSync, setDetailSync] = useState<{ scope: string; checkedAt: number; failed: boolean } | null>(null);

  const clearRevokedWorkspace = useCallback(() => {
    workspaceRequest.current?.abort();
    moreRequest.current?.abort();
    setLeads([]);
    setStages([]);
    setDetail(null);
    setTotalLeadCount(0);
    setNextLeadOffset(null);
    setResumeScan(null);
    setReturnNotice(null);
    setPipelineCoverage(null);
    setMetricsSummary({});
    setLoading(false);
    setLoadingMore(false);
    setSignalsLoading(0);
    setError("Seu acesso a esta carteira precisa ser confirmado. Atualize a página para consultar novamente.");
  }, []);

  const loadSignals = useCallback(async (tenantId: string, ids: string[], controller: AbortController) => {
    if (!ids.length || controller.signal.aborted) return;
    setSignalsLoading(count => count + 1);
    try {
      const pages = await Promise.allSettled(signalQueries(ids).map(path => readCrmPage<{
        tenantId?: string;
        items?: Array<Pick<LeadItem, "id" | "chatSummary" | "salesJourney" | "contactPhotoUrl">>;
      }>(tenantId, path, controller)));
      if (controller.signal.aborted) return;
      if (pages.some(page => page.status === "fulfilled" && [401, 403].includes(page.value.response.status))) {
        clearRevokedWorkspace();
        return;
      }
      const byId = new Map(pages.flatMap(page => {
        if (page.status !== "fulfilled" || !page.value.response.ok) return [];
        const payload = page.value.payload;
        if ((payload.tenantId && payload.tenantId !== tenantId) || !Array.isArray(payload.items)) return [];
        return payload.items.map(item => [item.id, item] as const);
      }));
      if (byId.size === 0) return;
      setLeads(current => current.map(lead => {
        const signals = byId.get(lead.id);
        if (!signals) return lead;
        return { ...lead, ...signals, contactPhotoUrl: lead.contactPhotoUrl || signals.contactPhotoUrl };
      }));
    } catch {
      // A carteira continua disponível. O resumo desconhecido pode ser consultado de novo.
    } finally {
      if (!controller.signal.aborted) setSignalsLoading(count => Math.max(0, count - 1));
    }
  }, [clearRevokedWorkspace]);

  const load = useCallback(async () => {
    const tenantId = tenant?.tenantId;
    if (!tenantId) return;
    workspaceRequest.current?.abort();
    moreRequest.current?.abort();
    moreRequest.current = null;
    const controller = new AbortController();
    workspaceRequest.current = controller;
    setLoading(true);
    setLoadingMore(false);
    setSignalsLoading(0);
    setError(null);
    try {
      const [leadRead, stageRead] = await Promise.allSettled([
        readCrmPage<CrmLeadPage>(tenantId, CRM_LEAD_LIST, controller),
        readCrmPage<CrmPipelinePage>(tenantId, "pipeline?view=stages", controller),
      ]);
      if (controller.signal.aborted) return;
      if (leadRead.status !== "fulfilled") throw new Error("Não foi possível carregar a carteira.");
      const { response: leadsRes, payload: leadsPayload } = leadRead.value;
      if (leadsRes.status === 401 || leadsRes.status === 403) {
        clearRevokedWorkspace();
        return;
      }
      if (!leadsRes.ok || !Array.isArray(leadsPayload.items) || (leadsPayload.tenantId && leadsPayload.tenantId !== tenantId)) {
        throw new Error(leadsPayload.error || "Não foi possível carregar a carteira.");
      }
      if (stageRead.status === "fulfilled" && stageRead.value.response.ok && Array.isArray(stageRead.value.payload.stages)) {
        setStages(stageRead.value.payload.stages);
      } else {
        setError("A carteira está disponível. As etapas do funil precisam de uma nova consulta.");
      }
      const loadedLeads = leadsPayload.items;
      const nextLeads = loadedLeads.filter(lead => !unavailableLeadIds.current.has(lead.id));
      setLeads(nextLeads);
      setTotalLeadCount(Number(leadsPayload.pagination?.total ?? loadedLeads.length));
      setNextLeadOffset(leadsPayload.pagination?.hasMore ? Number(leadsPayload.pagination.nextOffset || loadedLeads.length) : null);
      setPipelineCoverage(null);
      setSelectedLeadId((current) => current || nextLeads[0]?.id || null);
      if (includeConversationSignals) void loadSignals(tenantId, nextLeads.map(lead => lead.id), controller);
      void readCrmPage<CrmPipelinePage>(tenantId, "pipeline?view=coverage", controller).then(({ response, payload }) => {
        if (controller.signal.aborted || !response.ok || !Array.isArray(payload.columns)) return;
        if (Array.isArray(payload.stages)) setStages(payload.stages);
        setPipelineCoverage({
          tenantId,
          occupied: new Set(payload.columns.filter(column => column.count > 0).map(column => column.stage.id)),
          overdue: new Set(payload.columns.flatMap(column => column.items.filter(item => item.slaBreached).map(item => item.id))),
          hasMore: payload.coverage?.hasMore !== false,
        });
      }).catch(() => undefined);
      void readCrmPage<MetricsSummaryPayload>(tenantId, "metrics-summary", controller).then(({ response, payload }) => {
        if (!controller.signal.aborted && response.ok) setMetricsSummary(payload || {});
      }).catch(() => undefined);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Falha ao carregar CRM.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [clearRevokedWorkspace, includeConversationSignals, loadSignals, tenant?.tenantId]);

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
    const tenantId = tenant?.tenantId;
    if (!tenantId || nextLeadOffset === null || loadingMore || moreRequest.current || workspaceRequest.current?.signal.aborted) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    setLoadingMore(true);
    setError(null);
    try {
      const { response, payload } = await readCrmPage<CrmLeadPage>(tenantId, `${CRM_LEAD_LIST}&offset=${encodeURIComponent(String(nextLeadOffset))}`, controller);
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        clearRevokedWorkspace();
        return;
      }
      if (!response.ok || !Array.isArray(payload.items) || (payload.tenantId && payload.tenantId !== tenantId)) {
        throw new Error(payload.error || "Falha ao carregar mais clientes.");
      }
      const incoming = payload.items;
      setLeads((current) => {
        const byId = new Map(current.map((lead) => [lead.id, lead]));
        incoming.forEach(lead => {
          if (!unavailableLeadIds.current.has(lead.id)) byId.set(lead.id, lead);
        });
        return Array.from(byId.values()).sort(
          (a, b) => (toCrmDate(b.updatedAt)?.getTime() || 0) - (toCrmDate(a.updatedAt)?.getTime() || 0)
        );
      });
      setTotalLeadCount(Number(payload.pagination?.total ?? totalLeadCount));
      setNextLeadOffset(payload.pagination?.hasMore ? Number(payload.pagination.nextOffset || nextLeadOffset + incoming.length) : null);
      if (includeConversationSignals && workspaceRequest.current) {
        void loadSignals(tenantId, incoming.map(lead => lead.id), workspaceRequest.current);
      }
    } catch (loadError) {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : "Falha ao carregar mais clientes.");
    } finally {
      if (moreRequest.current === controller) {
        moreRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [clearRevokedWorkspace, includeConversationSignals, loadingMore, loadSignals, nextLeadOffset, tenant?.tenantId, totalLeadCount]);

  useEffect(() => {
    if (!tenant?.tenantId || !tenant.userId || !resumeLeadId || walletResume?.scope === resumeScope) return;
    const saved = readCrmList(tenant.tenantId, tenant.userId, resumeLeadId);
    if (saved) {
      setSearch(saved.search);
      setStageFilter(saved.stage);
      setHeatFilter(saved.heat);
      setOwnerFilter(saved.owner);
      setResumeScan({ id: resumeLeadId, pages: 0, lastOffset: null });
    }
    setWalletResume({ scope: resumeScope, hasSnapshot: Boolean(saved) });
  }, [resumeLeadId, resumeScope, tenant?.tenantId, tenant?.userId, walletResume?.scope]);

  useEffect(() => {
    if (!tenant?.tenantId || !tenant.userId || !resumeLeadId || walletResume?.scope !== resumeScope || !walletResume.hasSnapshot) return;
    rememberCrmList(tenant.tenantId, tenant.userId, resumeLeadId, {
      search, stage: stageFilter, heat: heatFilter, owner: ownerFilter,
    });
  }, [heatFilter, ownerFilter, resumeLeadId, resumeScope, search, stageFilter, tenant?.tenantId, tenant?.userId, walletResume]);

  const resumingMissingLead = Boolean(resumeScan && !unavailableLeadIds.current.has(resumeScan.id)
    && !leads.some(lead => lead.id === resumeScan.id));
  const canScanNextPage = resumingMissingLead && resumeScan && nextLeadOffset !== null &&
    resumeScan.pages < CRM_RESUME_PAGE_LIMIT && resumeScan.lastOffset !== nextLeadOffset;
  const restoringWalletPage = resumingMissingLead && (loadingMore || Boolean(canScanNextPage));
  useEffect(() => {
    if (!canScanNextPage || !resumeScan || loading || loadingMore || nextLeadOffset === null) return;
    setResumeScan({ ...resumeScan, pages: resumeScan.pages + 1, lastOffset: nextLeadOffset });
    void loadMoreLeads();
  }, [canScanNextPage, loadMoreLeads, loading, loadingMore, nextLeadOffset, resumeScan]);

  function retryConversationSignals() {
    const tenantId = tenant?.tenantId;
    const controller = workspaceRequest.current;
    if (!tenantId || !controller || signalsLoading > 0) return;
    const missing = leads.filter(lead => lead.chatSummary == null).map(lead => lead.id);
    for (let start = 0; start < missing.length; start += CRM_PAGE_SIZE) {
      void loadSignals(tenantId, missing.slice(start, start + CRM_PAGE_SIZE), controller);
    }
  }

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
      detailRequests.current.cancelScope(scope);
    }, 15_000);
    try {
      const res = await authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/leads/${encodeURIComponent(leadId)}?view=profile`, {
        signal: ticket.controller.signal, cache: "no-store",
      });
      if (!isCurrent()) return;
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        unavailableLeadIds.current.add(leadId);
        setUnavailableBookmark(leadId);
        setDetail(null);
        setLeads(current => current.filter(lead => lead.id !== leadId));
        setSelectedLeadId(null);
        setShowLeadProfile(false);
        setEditing(false);
        setReviewingQualification(false);
        return;
      }
      const payload = (await res.json()) as LeadDetailPayload & { tenantId?: string };
      if (!isCurrent()) return;
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao carregar ficha.");
      if (payload.lead?.id !== leadId || (payload.tenantId && payload.tenantId !== tenant.tenantId)) {
        throw new Error("Não foi possível conferir o cliente desta ficha.");
      }
      if (silent && pauseDetailRefresh.current) return;
      unavailableLeadIds.current.delete(leadId);
      setUnavailableBookmark(current => current === leadId ? null : current);
      setDetail({ ...payload, requestScope: scope });
      setLeads(current => current.map(lead => lead.id === leadId ? { ...lead, ...payload.lead } : lead));
      setDetailSync({ scope, checkedAt: Date.now(), failed: false });
    } catch {
      if (!isCurrent()) return;
      setDetailSync(current => ({ scope, checkedAt: current?.scope === scope ? current.checkedAt : 0, failed: true }));
    } finally {
      window.clearTimeout(timeout);
      if (isCurrent()) setDetailLoading(false);
      detailRequests.current.finish(ticket);
    }
  }, [tenant?.tenantId, tenant?.userId]);

  useEffect(() => {
    void load();
    return () => {
      workspaceRequest.current?.abort();
      moreRequest.current?.abort();
    };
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
        const response = await authedFetch(`/api/tenant/${tenantId}/pipeline?view=stages`, { signal: requestController.signal });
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
    setShowLeadProfile(Boolean(leadFromQuery));
    if (leadFromQuery) setSelectedLeadId(leadFromQuery);
    setProfileSection("summary");
  }, [leadFromQuery, postSaleLead]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1600px)");
    const sync = () => setIsDesktopCrmViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!selectedLeadId) setShowLeadProfile(false);
  }, [selectedLeadId]);

  useEffect(() => {
    if (profileNeedsDetail) void loadDetail(selectedLeadId);
  }, [loadDetail, profileNeedsDetail, selectedLeadId]);

  useEffect(() => {
    if (!profileNeedsDetail || !tenant?.tenantId || !selectedLeadId) return;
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
  }, [detailScope, loadDetail, profileNeedsDetail, selectedLeadId, tenant?.tenantId]);

  const selectedLead = useMemo(() => detail?.lead?.id === selectedLeadId ? detail.lead : leads.find((lead) => lead.id === selectedLeadId) || null, [detail?.lead, leads, selectedLeadId]);

  useEffect(() => {
    if (!selectedLead) return;
    const stage = normalizeStage(selectedLead);
    const prior = previousStageRecord.current;
    const incoming = { id: selectedLead.id, stage };
    setNextStage(current => reconcileCrmStageDraft(current, prior, incoming));
    previousStageRecord.current = incoming;
    if (editing && editSnapshot.current?.scope !== detailScope) setEditing(false);
  }, [selectedLead, editing, detailScope]);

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
      if (focusFilter === "hot" && !isHotCommercialOpportunity(lead)) return false;
      if (!term) return true;
      return `${lead.nome || ""} ${lead.opportunityTitle || ""} ${lead.empresa || ""} ${lead.email || ""} ${lead.telefone || ""} ${lead.owner || ""} ${lead.origem || ""} ${lead.sourceLabel || ""} ${lead.campaignName || ""}`.toLowerCase().includes(term);
    });
  }, [channelFilter, deferredSearch, focusFilter, heatFilter, leads, ownerFilter, stageFilter]);

  const walletFilterScope = JSON.stringify([view, channelFilter, focusFilter, stageFilter, heatFilter, ownerFilter, search]);
  useEffect(() => {
    const id = returnFocusLead.current;
    if (!id || showCurrentProfile || loading || restoringWalletPage || deferredSearch !== search
      || (focusFilter === "needs_response" && signalsLoading > 0)) return;
    const frame = requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLButtonElement>(`[data-crm-lead="${CSS.escape(id)}"]`)]
        .find(button => button.getClientRects().length > 0);
      const trigger = profileTrigger.current;
      const target = trigger?.getClientRects().length ? trigger : row;
      const destination = target || walletHeading.current;
      destination?.focus({ preventScroll: true });
      destination?.scrollIntoView({ block: "nearest", inline: "nearest" });
      setReturnNotice(!target && view !== "analytics" && !error ? { id, filterScope: walletFilterScope } : null);
      returnFocusLead.current = null;
      setResumeScan(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [deferredSearch, error, filteredLeads, focusFilter, loading, restoringWalletPage, search, showCurrentProfile, signalsLoading, view, walletFilterScope]);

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
    const channels = new Set(leads.map(leadChannel));
    if (channelFilter !== "all") channels.add(channelFilter);
    return Array.from(channels)
      .sort((a, b) => formatChannel(a).localeCompare(formatChannel(b), "pt-BR"));
  }, [channelFilter, leads]);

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
    const hot = leads.filter(isHotCommercialOpportunity).length;
    return { today, needsResponse, proposal, noOwner, hot };
  }, [leads]);
  const responseFilterIncomplete = focusFilter === "needs_response" && prioritySummary.needsResponse === null;
  const resultCount = `${filteredLeads.length} ${filteredLeads.length === 1 ? "resultado" : "resultados"}`;
  const resultLabel = loading && !leads.length ? "Carregando a carteira…"
    : !responseFilterIncomplete ? resultCount
    : filteredLeads.length ? `${resultCount} até agora`
    : signalsLoading > 0 ? "Contagem pendente" : "Consulta incompleta";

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

  function replaceLeadQuery(leadId: string | null, resumeList = false) {
    const url = new URL(window.location.href);
    const selection = crmLeadSelection(url.searchParams);
    if (!selection.invalid && selection.id === leadId && (url.searchParams.get("resumeList") === "1") === resumeList) return;
    if (leadId) url.searchParams.set("leadId", leadId);
    else url.searchParams.delete("leadId");
    if (leadId && resumeList) url.searchParams.set("resumeList", "1");
    else url.searchParams.delete("resumeList");
    if (!leadId || selection.id !== leadId) url.searchParams.delete("postSale");
    if (!leadId || url.searchParams.get("returnLeadId") !== leadId) {
      url.searchParams.delete("returnLeadId");
      url.searchParams.delete("returnTo");
    }
    window.history.replaceState(null, "", url);
  }

  function selectLead(leadId: string, trigger?: HTMLButtonElement) {
    profileTrigger.current = trigger || null;
    setReturnNotice(null);
    setResumeScan(null);
    const saved = Boolean(tenant?.tenantId && tenant.userId && rememberCrmList(tenant.tenantId, tenant.userId, leadId, {
      search, stage: stageFilter, heat: heatFilter, owner: ownerFilter,
    }));
    if (saved) setWalletResume({ scope: JSON.stringify([tenant?.tenantId, tenant?.userId, leadId]), hasSnapshot: true });
    setSelectedLeadId(leadId);
    setShowLeadProfile(true);
    setProfileSection("summary");
    replaceLeadQuery(leadId, saved);
  }

  function closeLeadDetails() {
    returnFocusLead.current = selectedLeadId;
    setReturnNotice(null);
    setShowLeadProfile(false);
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

  function setChannelFilter(value: string) {
    const channel = crmChannelFilter(value);
    if (channel === channelFilter) return;
    const url = new URL(window.location.href);
    if (channel === "all") url.searchParams.delete("channel");
    else url.searchParams.set("channel", channel);
    window.history.pushState(null, "", url);
  }

  function setFocusFilter(value: FocusFilter) {
    if (value === focusFilter) return;
    const url = new URL(window.location.href);
    if (value === "all") url.searchParams.delete("focus");
    else url.searchParams.set("focus", value);
    window.history.pushState(null, "", url);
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

  function openLeadEditor() {
    if (!selectedLead || !canOperate) return;
    const values = leadEditValues(selectedLead);
    editSnapshot.current = { scope: detailScope, values };
    setLeadForm(values);
    setEditConflicts([]);
    setError(null);
    setEditing(true);
  }

  function resolveEditConflict(field: keyof LeadForm, currentValue: string, keepDraft: boolean) {
    const snapshot = editSnapshot.current;
    if (!snapshot || snapshot.scope !== detailScope) return;
    editSnapshot.current = { ...snapshot, values: { ...snapshot.values, [field]: currentValue } };
    if (!keepDraft) setLeadForm(form => ({ ...form, [field]: currentValue }));
    setEditConflicts(conflicts => conflicts.filter(conflict => conflict.field !== field));
  }

  async function saveLead(event: FormEvent) {
    event.preventDefault();
    const snapshot = editSnapshot.current;
    if (!tenant?.tenantId || !selectedLeadId || !canOperate || snapshot?.scope !== detailScope || editRequest.current || editConflicts.length) return;
    const fields = (Object.keys(leadForm) as Array<keyof LeadForm>).filter(field => leadForm[field] !== snapshot.values[field]);
    if (!fields.length) { setEditing(false); return; }
    const path = `/api/tenant/${tenant.tenantId}/leads/${selectedLeadId}`;
    const isCurrent = () => currentDetailScope.current === snapshot.scope && editSnapshot.current === snapshot;
    editRequest.current = true;
    setSavingLead(true);
    setError(null);
    try {
      const currentResponse = await authedFetch(`${path}?view=edit`);
      const current = (await currentResponse.json().catch(() => null)) as LeadDetailPayload | null;
      if (!isCurrent()) return;
      if (!currentResponse.ok || current?.lead?.id !== selectedLeadId || !current.editRevision) {
        throw new Error(current?.error || "Não foi possível conferir a versão atual da ficha. Sua edição foi mantida.");
      }
      const values = leadEditValues(current.lead);
      const conflicts = fields.filter(field => values[field] !== snapshot.values[field] && values[field] !== leadForm[field]);
      if (conflicts.length > 0) {
        setEditConflicts(conflicts.map(field => ({ field, currentValue: values[field] })));
        return;
      }
      const changes = Object.fromEntries(fields.map(field => [field,
        field === "potentialValue" ? leadForm.potentialValue.trim() ? Number(leadForm.potentialValue) : null : leadForm[field],
      ]));
      const res = await authedFetch(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...changes, expectedRevision: current.editRevision }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!isCurrent()) return;
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao salvar contato.");
      setNotice("Contato atualizado.");
      setEditing(false);
      await load();
      await loadDetail(selectedLeadId);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "Falha ao salvar contato.");
    } finally {
      editRequest.current = false;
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
    if (!tenant?.tenantId || !selectedLeadId || !noteText.trim() || !canOperate || noteRequest.current) return;
    const scope = detailScope;
    noteRequest.current = scope;
    setSavingNoteScope(scope);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${selectedLeadId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: noteText.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao salvar nota.");
      setNoteDrafts(current => {
        const remaining = { ...current };
        delete remaining[scope];
        return remaining;
      });
      if (scope === currentDetailScope.current) {
        setNotice("Nota salva.");
        await loadDetail(selectedLeadId);
      }
    } catch (err) {
      if (scope === currentDetailScope.current) setError(err instanceof Error ? err.message : "Falha ao salvar nota.");
    } finally {
      noteRequest.current = null;
      setSavingNoteScope(null);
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
    if (!tenant?.tenantId || !importFile || !canOperate || importRequest.current) return;
    const form = event.currentTarget as HTMLFormElement;
    importRequest.current = true;
    setImporting(true);
    setImportError(null);
    setImportResult(null);
    setShowAllImportIssues(false);
    try {
      const csvContent = await importFile.text();
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvContent }),
      });
      const payload = (await res.json().catch(() => ({}))) as Partial<CrmContactImportResult> & { error?: string };
      if (!res.ok || !payload.summary || !Array.isArray(payload.issues)) {
        throw new Error(payload.error || "A importação ficou sem confirmação. Confira a carteira antes de reenviar o arquivo.");
      }
      setImportResult({ summary: payload.summary, issues: payload.issues });
      setImportFile(null);
      form.reset();
      if (payload.summary.created || payload.summary.updated) await load();
    } catch (err) {
      setImportError(err instanceof Error && err.name !== "TypeError"
        ? err.message : "A importação ficou sem confirmação. Confira a carteira antes de reenviar o arquivo.");
    } finally {
      importRequest.current = false;
      setImporting(false);
    }
  }

  function importIssueList(issues: CrmContactImportIssue[]) {
    return <ul className="divide-y divide-[var(--cliente-border)] text-sm">
      {issues.map(issue => <li key={issue.row} className="break-words py-2">
        <strong>Linha {issue.row}</strong> <span className="text-[var(--cliente-card-text-soft)]">{issue.message}</span>
      </li>)}
    </ul>;
  }

  const importSummary = importResult?.summary;
  const importChanges = [
    importSummary?.created ? `${importSummary.created} ${importSummary.created === 1 ? "contato criado" : "contatos criados"}` : "",
    importSummary?.updated ? `${importSummary.updated} ${importSummary.updated === 1 ? "contato atualizado" : "contatos atualizados"}` : "",
  ].filter(Boolean).join(" e ");
  const importProblems = [
    importSummary?.skipped ? `${importSummary.skipped} ${importSummary.skipped === 1 ? "linha ignorada" : "linhas ignoradas"}` : "",
    importSummary?.errors ? `${importSummary.errors} ${importSummary.errors === 1 ? "linha" : "linhas"} sem confirmação` : "",
  ].filter(Boolean).join(" e ");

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
  const registeredActivity = nextRegisteredActivity?.scope === detailScope &&
    nextRegisteredActivity.activity?.leadId === selectedLead?.id ? nextRegisteredActivity.activity : null;
  const registeredTaskId = registeredActivity?.source === "task" && commercialRecordId(registeredActivity.recordId);
  const registeredReturnHref = registeredTaskId && selectedLead && tenant?.tenantId ? commercialHref("agenda", {
    tenantId: tenant.tenantId, leadId: selectedLead.id, taskId: registeredTaskId, view: "returns", calendar: "list",
    returnTo: walletReturnHref(selectedLead.id),
  }) : null;
  const registeredOwner = registeredActivity?.ownerUserId
    ? registeredActivity.ownerName || sellerOptions.find(seller => seller.id === registeredActivity.ownerUserId)?.name ||
      (registeredActivity.ownerUserId === tenant?.userId ? "Eu" : "Nome não informado")
    : registeredActivity?.ownerName;
  const registeredOwnerLabel = registeredOwner
    ? `${registeredActivity?.ownerInherited ? "Responsável pela oportunidade" : "Responsável pelo retorno"} · ${registeredOwner}`
    : "Retorno sem responsável";
  const selectedOrders = detail?.orders || [];
  const latestOrder = latestPostSaleOrder(selectedOrders);
  const orderNeedsReview = postSaleOrderNeedsReview(latestOrder);
  const postSaleFinance = detail?.postSaleFinance;
  const selectedNextAction =
    (postSaleFinance?.blocksScheduling ? "Conferir estorno" : null) ||
    (orderNeedsReview ? "Conferir pedido e pagamento" : null) ||
    registeredActivity?.title || (selectedLead && hasModule("inbox") && leadNeedsResponse(selectedLead) ? "Responder ao cliente" : null) ||
    selectedJourney?.actionLabel || (cleanCrmText(selectedLead?.aiNextAction)
      ? formatAiAction(selectedLead?.aiNextAction)
      : detail?.qualification?.nextAction ||
        selectedLead?.qualification?.nextAction ||
        (detail?.stagePolicy?.slaBreached ? "Retomar o contato" : "Definir o próximo passo"));
  const selectedOrigin = [selectedLead?.origem, selectedLead?.channel].filter(Boolean).join(" / ") || "Origem nao registrada";
  const selectedAttribution = useMemo(() => resolveLeadAttribution(selectedLead), [selectedLead]);
  const selectedAiEvidence = useMemo(() => resolveLeadAiEvidence(selectedLead), [selectedLead]);
  const selectedCommercialDossier = detail?.lead?.commercialDossier || selectedLead?.commercialDossier || null;
  const selectedConversationSummary = detail?.conversationSummary ?? selectedLead?.chatSummary;
  const selectedConversationCount = selectedConversationSummary?.total ?? detail?.relatedChats?.length;
  const selectedTimeline = detail?.timeline || [];
  const appointmentCard = selectedLead && tenant?.tenantId && detailSync?.scope === detailScope ? (
    <CrmAppointmentCard key={detailScope} tenantId={tenant.tenantId} leadId={selectedLead.id}
      returnTo={walletReturnHref(selectedLead.id)} checkedAt={detailSync.checkedAt} />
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
  const selectedEcommerceActions = detail?.ecommerceActions || [];
  const selectedWon = Boolean(selectedLead && isPostSaleWon(normalizeStage(selectedLead)));
  const focusPostSale = Boolean(postSaleLead && selectedLead?.id === postSaleLead);
  const showPostSaleFirst = focusPostSale || Boolean(postSaleFinance);
  const postSaleReady = Boolean(detail && detailSync?.scope === detailScope && !detailSync.failed);
  const returnShownInPostSale = showPostSaleFirst && postSaleReady && profileSection === "summary" &&
    Boolean(registeredTaskId && openPostSaleTask(detail?.tasks || [])?.id === registeredTaskId);
  const profileOwner = detail?.assignment
    ? detail.assignment.name || (detail.assignment.assigned ? "Responsável atribuído" : "Sem responsável")
    : selectedLead?.owner || (selectedLead?.ownerId ? "Responsável atribuído" : "Sem responsável");
  const postSaleCard = selectedLead && tenant?.tenantId && (!focusPostSale || postSaleReady) ? <CrmPostSaleCard key={`post-sale:${detailScope}`}
    tenantId={tenant.tenantId} leadId={selectedLead.id} won={selectedWon}
    owner={profileOwner}
    canOperate={canOperate} ready={postSaleReady} checkedAt={detailSync?.checkedAt || 0}
    focusOnOpen={focusPostSale} stageLabel={getPipelineStageLabel(normalizeStage(selectedLead))}
    taskOwnerLabel={returnShownInPostSale ? registeredOwnerLabel : undefined}
    tasks={detail?.tasks} actions={selectedEcommerceActions} order={latestOrder}
    financeReview={postSaleFinance}
    financeReviewHref={postSaleFinance ? commercialHref("proposals", {
      tenantId: tenant.tenantId, leadId: selectedLead.id, salesTab: "finance", recordId: postSaleFinance.recordId,
      returnTo: walletReturnHref(selectedLead.id),
    }) : undefined}
    orderLabel={latestOrder ? ECOMMERCE_JOURNEY_LABELS[postSaleOrderState(latestOrder)] : undefined}
    agendaHref={taskId => commercialHref("agenda", { tenantId: tenant.tenantId, leadId: selectedLead.id, taskId, view: "returns", calendar: "list",
      returnTo: walletReturnHref(selectedLead.id) })}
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
  const selectedEcommerceState = selectedLead?.commercialState || {};
  const selectedPayments = summarizeCrmOrderPayments(selectedOrders, {
    count: selectedEcommerceState.ecommerceCustomerOrders,
    amount: selectedEcommerceState.ecommerceCustomerLifetimeValue,
  });
  const showOrderHistory = selectedOrders.length > 0 || selectedPayments.count > 0;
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
      setNewLeadError("Informe ao menos nome, telefone ou e-mail.");
      return;
    }

    setSavingNewLead(true);
    setNewLeadError(null);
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
      const existing = res.status === 409 && Boolean(payload.leadId);
      if ((!res.ok && !existing) || !payload.leadId) throw new Error(payload.error || "Não foi possível criar o contato.");

      setCreatingLead(false);
      setNewLeadForm({ ...EMPTY_LEAD_FORM, pipelineStage: stageOptions[0] || "captado" });
      setSelectedLeadId(payload.leadId);
      setNotice(existing ? "Este contato já estava no CRM. Abrimos a ficha existente." : "Contato criado.");
      router.replace(commercialHref("crm", { tenantId: tenant.tenantId, leadId: payload.leadId }));
      await load();
      setSelectedLeadId(payload.leadId);
      await loadDetail(payload.leadId);
    } catch (err) {
      setNewLeadError(err instanceof Error ? err.message : "Não foi possível criar o contato.");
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

  const profileTabs = (
    <nav className={styles.profileTabs} aria-label="Seções da ficha">
      {profileSections.map(section => (
        <button key={section.id} type="button" aria-pressed={profileSection === section.id}
          aria-controls={`crm-profile-${section.id}`} onClick={() => setProfileSection(section.id)}>
          {section.label}
        </button>
      ))}
    </nav>
  );
  const profileSubtitle = selectedLead?.empresa || selectedLead?.opportunityTitle;
  const canReturnToOrigin = commercialBack && (commercialBack.page !== "inbox" || hasModule("inbox"));
  const profileBack = canReturnToOrigin && selectedLeadId === leadFromQuery ? commercialBack : null;
  const bookmarkNeedsRecovery = invalidLeadBookmark || (Boolean(leadFromQuery) && leadFromQuery === unavailableBookmark && !showLeadProfile);
  const retryLeadDetails = () => { void loadDetail(selectedLeadId); };
  const noProfileContent = selectedLeadId && detailSync?.scope === detailScope && detailSync.failed ? (
    <div role="status" className={styles.profileFeedback}>
      <span>Não foi possível carregar a ficha.</span>
      <CrmButton type="button" disabled={detailLoading} onClick={retryLeadDetails}>Tentar novamente</CrmButton>
    </div>
  ) : <CrmEmpty title={showLeadProfile && selectedLeadId ? "Carregando ficha…" : "Selecione um cliente"} />;
  const profileSummary = selectedLead || profileBack ? (
    <div className={styles.profileOverview}>
      {profileBack && <CrmLinkButton href={profileBack.href}>{profileBack.label}</CrmLinkButton>}
      {selectedLead && <>
        <div className={styles.profileMeta}>
          <span>{getPipelineStageLabel(normalizeStage(selectedLead))}</span>
          <span>{profileOwner}</span>
        </div>
        {(!registeredReturnHref || orderNeedsReview || postSaleFinance?.blocksScheduling) && (
          <div className={styles.profileNext}>
            <p>Próximo passo</p>
            <strong>{selectedNextAction}</strong>
          </div>
        )}
        {registeredReturnHref && registeredActivity && !returnShownInPostSale && (
          <div className={styles.profileNext} data-overdue={Boolean(registeredActivity.dueAt && Date.parse(registeredActivity.dueAt) < Date.now())}>
            <p>{registeredActivity.dueAt && Date.parse(registeredActivity.dueAt) < Date.now() ? "Retorno vencido" : "Próximo retorno"}</p>
            <Link href={registeredReturnHref} className={styles.profileReturnLink}
              aria-label={`Abrir retorno na Agenda: ${registeredActivity.title}`}>
              <strong>{registeredActivity.title}</strong>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
            {registeredActivity.dueAt
              ? <time dateTime={registeredActivity.dueAt}>{formatCrmDate(registeredActivity.dueAt)}</time>
              : <p>Sem prazo definido</p>}
            <p>{registeredOwnerLabel}</p>
          </div>
        )}
      </>}
    </div>
  ) : null;
  const profileContent = selectedLead && profileNeedsDetail ? (
    <div key={detailScope} className={styles.profileContent}>
      {detailSync?.scope === detailScope && detailSync.failed ? (
        <div role="status" className={styles.profileFeedback}>
          <span>Não foi possível atualizar a ficha.</span>
          <CrmButton type="button" disabled={detailLoading} onClick={retryLeadDetails}>Tentar novamente</CrmButton>
        </div>
      ) : detailLoading && !detail ? <p role="status" className={styles.profileMuted}>Carregando ficha…</p> : null}
      {showLeadDrawer && error ? <p role="alert" className={styles.profileFeedback}>{error}</p> : null}
      {showLeadDrawer && notice ? <p role="status" className={styles.profileMuted}>{notice}</p> : null}

      <section id="crm-profile-summary" aria-label="Resumo" hidden={profileSection !== "summary"}>
        {showPostSaleFirst ? postSaleCard : null}
        {appointmentCard}
        <div className={styles.profileActions}>
          {hasModule("inbox") && profileBack?.page !== "inbox" && (
            <CrmLinkButton href={leadDestination("inbox", selectedLead.id)} tone="primary">
              <MessageSquareText size={15} aria-hidden="true" /> Abrir conversa
            </CrmLinkButton>
          )}
          <CrmLinkButton href={leadDestination("proposals", selectedLead.id, { create: canManageProposals ? "proposal" : undefined })}>
            {canManageProposals ? "Criar proposta" : "Ver propostas"}
          </CrmLinkButton>
        </div>
        {tenant?.tenantId && canManageProposals ? <OpportunityProposals key={detailScope}
          tenantId={tenant.tenantId} leadId={selectedLead.id} returnTo={walletReturnHref(selectedLead.id)}
          className={styles.profileDisclosure} /> : null}
        {tenant?.tenantId && (canOperate || selectedAiEvidence.length > 0) ? (
          <CommercialQualificationReview key={`${detailScope}:${canOperate}`} tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate}
            statusLabel={detail?.qualification?.label || selectedLead.qualification?.label}
            onSaved={() => loadDetail(selectedLead.id)} onEditingChange={setReviewingQualification}
            evidence={selectedAiEvidence} returnTo={includeConversationSignals ? walletReturnHref(selectedLead.id) : undefined} />
        ) : null}
        {selectedJourney ? (
          <details className={styles.profileDisclosure}>
            <summary>Como conduzir a conversa</summary>
            <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2">
              <CrmBadge tone="neutral">{selectedJourney.lifecycleLabel}</CrmBadge>
              <CrmBadge tone="blue">{selectedJourney.motionLabel}</CrmBadge>
              <CrmBadge tone={selectedJourney.urgency === "now" || selectedJourney.urgency === "today" ? "orange" : "neutral"}>
                {selectedJourney.urgency === "now" ? "agora" : selectedJourney.urgency === "today" ? "hoje" : selectedJourney.urgency === "waiting" ? "aguardando" : "programar"}
              </CrmBadge>
            </div>
            <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text)]">{selectedJourney.reason}</p>
            <p className="mt-3 text-xs font-black text-[var(--cliente-ai)]">Como abordar</p>
            <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{selectedJourney.messageBrief}</p>
            {selectedJourney.suggestedMessage && !selectedJourney.requiresTemplate ? <div className="mt-3 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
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
            </div> : null}
            {selectedJourney.requiresTemplate ? (
              <p className="mt-2 text-xs font-bold text-orange-700">WhatsApp fora da janela de atendimento: use um template aprovado.</p>
            ) : selectedJourney.dueAt && selectedJourney.urgency !== "now" ? (
              <p className="mt-2 text-[11px] text-[var(--cliente-card-text-muted)]">Momento recomendado: {formatCrmDate(selectedJourney.dueAt)}</p>
            ) : null}
          </div>
        </details>
        ) : null}
        <details className={styles.profileDisclosure}>
          <summary>Retornos</summary>
          <div className="space-y-3">
            <CrmLinkButton href={leadDestination("agenda", selectedLead.id, { create: canOperate ? "return" : undefined })}>
              {canOperate ? "Agendar retorno" : "Ver agenda"}
            </CrmLinkButton>
            {quickFollowUp}
            <CommercialActivities key={detailScope} leadId={selectedLead.id} leads={[selectedLead]}
              onChanged={() => loadDetail(selectedLead.id)} onNextActivityChange={activity => setNextRegisteredActivity({ scope: detailScope, activity })} />
          </div>
        </details>
        {showPostSaleFirst ? null : postSaleCard}
        {showOrderHistory || selectedEcommerceActions.length > 0 ? (
          <details className={styles.profileDisclosure}>
            <summary>Compras e ações de pós-venda</summary>
            <div className="mt-3 space-y-3">
              {showOrderHistory ? (
          <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <div>
                <dt className="text-xs text-[var(--cliente-card-text-soft)]">Compras pagas</dt>
                <dd className="mt-1 font-bold text-[var(--cliente-card-text)]">{selectedPayments.count}</dd>
              </div>
              {selectedPayments.amount !== null ? <div>
                <dt className="text-xs text-[var(--cliente-card-text-soft)]">Valor das compras pagas</dt>
                <dd className="mt-1 font-bold tabular-nums text-[var(--cliente-card-text)]">{formatCrmMoney(selectedPayments.amount)}</dd>
              </div> : null}
            </dl>
            {selectedPayments.scopedToLoadedOrders ? <p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">Com base nos pedidos carregados.</p> : null}
            <div className="mt-4 space-y-2">
              {selectedOrders.slice(0, 3).map((order) => {
                const payment = presentCrmOrderPayment(order);
                const journey = postSaleOrderState(order);
                const showOrderStatus = ["fulfillment_pending", "shipped", "delivered", "cancelled"].includes(journey);
                const orderName = `Pedido ${order.orderNumber || order.id.slice(-8)}`;
                return <article key={order.id} aria-label={orderName} className="rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">
                        {orderName}
                      </p>
                      <p className="mt-1 truncate text-[11px] text-[var(--cliente-card-text-soft)]">
                        {(order.purchasedProductNames || []).join(", ") || order.provider || "E-commerce"}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-black text-[var(--cliente-card-text)]">{formatCrmMoney(order.totalPrice, order.currency)}</span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <CrmBadge tone={payment.tone}>{payment.label}</CrmBadge>
                    {showOrderStatus ? <CrmBadge tone={journey === "cancelled" ? "red" : "neutral"}>{ECOMMERCE_JOURNEY_LABELS[journey]}</CrmBadge> : null}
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
                  {journey === "order_created" && order.checkoutUrl?.startsWith("https://") ? (
                    <a
                      href={order.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-flex text-xs font-black text-[var(--cliente-primary)] hover:underline"
                    >
                      Abrir checkout do pedido
                    </a>
                  ) : null}
                </article>;
              })}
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
            </div>
          </details>
        ) : null}
      </section>

      <section id="crm-profile-history" aria-label="Histórico" hidden={profileSection !== "history"}>
        <h3 className={styles.profileTitle}>Histórico de relacionamento</h3>
        {canOperate ? (
          <form onSubmit={createNote} className={styles.profileNote}>
            <label htmlFor="crm-profile-note">Nota interna</label>
            <CrmTextarea id="crm-profile-note" value={noteText}
              onChange={event => setNoteDrafts(current => ({ ...current, [detailScope]: event.target.value }))}
              disabled={savingNote} maxLength={1600} rows={3} />
            <CrmButton type="submit" disabled={Boolean(savingNoteScope) || !noteText.trim()}>
              {savingNote ? "Salvando nota…" : "Salvar nota"}
            </CrmButton>
          </form>
        ) : null}
        {detail ? <RelationshipHistory events={selectedTimeline} notes={detail.notes || []} /> : null}
        {hasModule("inbox") && (selectedConversationSummary || detail?.relatedChats?.length) ? (
          <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">Conversas vinculadas</p>
            <CrmBadge tone="blue">{selectedConversationCount === undefined ? "Resumo indisponível" : `${selectedConversationCount} conversa(s)`}</CrmBadge>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <SalesFact label="Pendentes" value={String(selectedConversationSummary?.pending ?? "—")} />
            <SalesFact label="Resolvidas" value={String(selectedConversationSummary?.resolved ?? "—")} />
            <SalesFact label="Alta prioridade" value={String(selectedConversationSummary?.highPriority ?? "—")} />
            <SalesFact label="Última interação" value={formatCrmDate(selectedConversationSummary?.lastInteractionAt, "sem data")} />
          </div>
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
        ) : null}
        {(selectedDocuments.length) ? (
          <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-black uppercase text-[var(--cliente-card-text-soft)]">Documentos vinculados</p>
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
          </div>
        ) : null}

      </section>

      <section id="crm-profile-data" aria-label="Dados" hidden={profileSection !== "data"}>
        <section className={styles.profileDataGroup}>
          <div className={styles.profileHeadingLine}>
            <h3 className={styles.profileTitle}>Pessoa</h3>
            {canOperate ? <CrmButton type="button" onClick={openLeadEditor}>Editar ficha</CrmButton> : null}
          </div>
          <dl><div><dt>Nome</dt><dd>{selectedLead.nome || "Não informado"}</dd></div>
            <div><dt>Telefone</dt><dd>{selectedLead.telefone || "Não informado"}</dd></div>
            <div><dt>E-mail</dt><dd>{selectedLead.email || "Não informado"}</dd></div></dl>
        </section>
        {profileSection === "data" && tenant?.tenantId ? (
          <CrmWhatsAppPermission key={detailScope + ":" + (selectedLead.telefone || "")}
            tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate} />
        ) : null}
        <section className={styles.profileDataGroup}>
          <h3 className={styles.profileTitle}>Empresa</h3>
          <dl><div><dt>Nome</dt><dd>{selectedLead.empresa || "Não informado"}</dd></div></dl>
        </section>
        <section className={styles.profileDataGroup}>
          <h3 className={styles.profileTitle}>Oportunidade</h3>
          <dl><div><dt>Nome</dt><dd>{selectedLead.opportunityTitle || "Não informado"}</dd></div>
            <div><dt>Valor</dt><dd>{typeof selectedLead.potentialValue === "number" ? formatCrmMoney(selectedLead.potentialValue) : "Não informado"}</dd></div>
            <div><dt>Etapa</dt><dd>{getPipelineStageLabel(normalizeStage(selectedLead))}</dd></div>
            <div><dt>Responsável</dt><dd>{profileOwner}</dd></div>
            {selectedLead.notes ? <div><dt>Observações</dt><dd>{selectedLead.notes}</dd></div> : null}
            {selectedLead.heat ? <div><dt>Temperatura</dt><dd>{selectedLead.heat}</dd></div> : null}
            {typeof (selectedLead.score ?? detail?.qualification?.score) === "number" ? (
              <div><dt>Pontuação de perfil</dt><dd>{selectedLead.score ?? detail?.qualification?.score}</dd></div>
            ) : null}</dl>
          {canMoveStage ? <details className={styles.profileDisclosure}><summary>Mudar etapa</summary>{stageControl}</details> : null}
          {canManageAssignments ? (
          <div className="mt-3 border-t border-[var(--cliente-border)] pt-3">
            <label className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]" htmlFor="lead-owner-select">
              Trocar responsável
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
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
        </section>
        {tenant?.tenantId ? <OpportunityConversationFields key={detailScope} groups={detail?.commercialCaseFields}
          tenantId={tenant.tenantId} leadId={selectedLead.id} canEdit={canOperate} onRefresh={() => loadDetail(selectedLead.id)} /> : null}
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
        <details className={styles.profileDisclosure}>
          <summary>Contexto e análise comercial</summary>
          <div className="mt-3 space-y-3">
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
          <CommercialMediaInsight insight={selectedLead.aiLatestMediaInsight} tenantId={tenant?.tenantId} />
          <CommercialReadNotice state={selectedLead.aiCommercialReadState} />
          {tenant?.tenantId && canOperate ? <CommercialReadReview key={`read:${tenant.tenantId}:${tenant.userId}:${selectedLead.id}`} tenantId={tenant.tenantId} leadId={selectedLead.id} state={selectedLead.aiCommercialReadState} onSaved={() => { void loadDetail(selectedLead.id); }} /> : null}
          {selectedLead.aiLeadSummary ? <p className="mt-3 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{selectedLead.aiLeadSummary}</p> : null}
          </div>
        </details>
          </div>
        </details>
      </section>
    </div>
  ) : null;


  return (
    <>
      <CrmWorkspace className={styles.workspace}>
      <header className={styles.header}>
        <h1 ref={walletHeading} tabIndex={-1} className={styles.heading}>Clientes</h1>
        <div className={styles.headerActions}>
          <div className={styles.viewSwitcher}>
            <CrmTabs active={view === "pipeline" ? "Funil" : "Lista"} viewsOnly />
          </div>
          {canOperate ? (
            <CrmButton type="button" tone="primary" className={styles.createCustomer} onClick={() => { setNewLeadError(null); setNewLeadForm(current => ({ ...current, pipelineStage: stageOptions[0] || "captado" })); setCreatingLead(true); }}>
              <Plus size={16} aria-hidden="true" /> Novo cliente
            </CrmButton>
          ) : <CrmBadge tone="neutral">Somente leitura</CrmBadge>}
        </div>
      </header>
      {commercialBack && canReturnToOrigin && (!showLeadProfile || !profileBack) ? (
        <CrmLinkButton href={commercialBack.href}>{commercialBack.label}</CrmLinkButton>
      ) : null}
      {bookmarkNeedsRecovery ? (
        <CrmNotice tone="neutral">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p>{invalidLeadBookmark
              ? "O endereço não aponta para uma ficha válida."
              : "A ficha deste cliente não está disponível nesta empresa."}</p>
            <CrmButton type="button" tone="subtle" onClick={() => {
              replaceLeadQuery(null);
              document.getElementById("crm-customer-search")?.focus();
            }}>Buscar outro cliente</CrmButton>
          </div>
        </CrmNotice>
      ) : null}

      {view === "pipeline" && tenant?.tenantId && canManagePipeline && stageEditorTenant === tenant.tenantId ? (
        <CrmStageEditor
          key={`${tenant.tenantId}:${tenant.userId}`}
          tenantId={tenant.tenantId}
          userId={tenant.userId || ""}
          stages={stages}
          canRemoveStage={(id) => !stages.some((stage) => stage.id === id) || (
            !leads.some((lead) => normalizeStage(lead) === id) &&
            (nextLeadOffset === null || Boolean(
              pipelineCoverage?.tenantId === tenant.tenantId &&
              !pipelineCoverage.hasMore &&
              !pipelineCoverage.occupied.has(id)
            ))
          )}
          onClose={closeStageEditor}
          onSaved={(savedStages, message) => {
            if (activePipelineTenant.current !== tenant.tenantId) return;
            setStages(savedStages);
            setNotice(message || "Etapas salvas.");
            closeStageEditor();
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

      <section className={`grid items-start gap-4 ${isDesktopCrmViewport && (showDesktopDetails || view === "analytics") ? "xl:grid-cols-[minmax(0,1fr)_360px]" : "grid-cols-1"}`}>
        <CrmPanel padded={false} className={`@container ${styles.listPanel}`}>
          <div className={styles.toolbar}>
            <div className={styles.workflowBar}>
              <div className={styles.coverage}>
                <p role="status">
                  {resultLabel}
                  {nextLeadOffset !== null ? ` · ${leads.length} de ${totalLeadCount} registros carregados` : ""}
                </p>
                {channelFilter !== "all" ? (
                  <CrmButton type="button" className={styles.filterActive}
                    aria-label={`Remover filtro de origem ${formatChannel(channelFilter)}`} onClick={() => setChannelFilter("all")}>
                    {formatChannel(channelFilter)} <X size={13} aria-hidden="true" />
                  </CrmButton>
                ) : null}
                {hasActiveFilters && (channelFilter === "all" || filterCount > 1 || search.trim()) ? (
                  <CrmButton type="button" tone="subtle" onClick={clearFilters}>Limpar filtros</CrmButton>
                ) : null}
              </div>
              <div className={styles.searchField}>
                <Search size={16} aria-hidden="true" />
                <CrmInput id="crm-customer-search" value={search} maxLength={CRM_LIST_SEARCH_LIMIT}
                  onChange={event => setSearch(event.target.value)} aria-label="Buscar clientes" placeholder="Buscar cliente" />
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
                    <CrmButton type="button" disabled={loading} onClick={event => {
                      const menu = event.currentTarget.closest("details");
                      stageEditorReturn.current = menu?.querySelector("summary") || event.currentTarget;
                      menu?.removeAttribute("open"); setStageEditorTenant(tenant?.tenantId ?? null);
                    }}>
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
                  onClick={() => setFocusFilter(focusFilter === id ? "all" : id)}>
                  {label}{count === null ? null : <span className={styles.filterNumber}>{count}</span>}
                </button>
              ))}
            </div>
            {responseFilterIncomplete ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--cliente-card-text-muted)]">
                <p role="status">{signalsLoading > 0 ? "Consultando conversas…" : "Algumas conversas estão indisponíveis neste filtro."}</p>
                {signalsLoading === 0 ? <CrmButton type="button" tone="secondary" onClick={retryConversationSignals}>Tentar novamente</CrmButton> : null}
              </div>
            ) : null}
            <div id="crm-more-filters" hidden={!filtersOpen}>
              <div className={styles.moreFilters}>
                <label className={view === "pipeline" ? styles.desktopStageFilter : undefined}><span>Etapa</span>
                  <CrmSelect value={stageFilter} onChange={event => setStageFilter(event.target.value)}>
                    <option value="all">Todas as etapas</option>
                    {stageFilter !== "all" && !stageOptions.includes(stageFilter) ? <option value={stageFilter}>Etapa anterior</option> : null}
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
                    {ownerFilter !== "all" && !availableOwners.some(owner => owner.id === ownerFilter) ? (
                      <option value={ownerFilter}>Responsável anterior</option>
                    ) : null}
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
                  {!stageOptions.includes(phoneStage) ? <option value={phoneStage}>Etapa anterior</option> : null}
                  {stageOptions.map(stage => <option key={stage} value={stage}>{getPipelineStageLabel(stage)}</option>)}
                </CrmSelect>
              </label>
            ) : null}
            {restoringWalletPage && !showCurrentProfile ? (
              <p role="status" className="text-xs text-[var(--cliente-card-text-muted)]">Localizando a ficha na carteira…</p>
            ) : null}
            {returnNotice?.filterScope === walletFilterScope && !showCurrentProfile ? (
              <p role="status" className="rounded-lg bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs text-[var(--cliente-card-text)]">
                {filteredLeads.some(lead => lead.id === returnNotice.id)
                  ? "A ficha está em outra etapa exibida no funil."
                  : leads.some(lead => lead.id === returnNotice.id) || nextLeadOffset === null
                    ? "A ficha que você abriu está fora desta lista. Ajuste os filtros para encontrá-la."
                    : "A ficha ainda não apareceu nesta lista. Você pode carregar mais clientes."}
              </p>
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
              {!loading && !filteredLeads.length && !responseFilterIncomplete ? (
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
                    <button type="button" data-crm-lead={lead.id} onClick={event => selectLead(lead.id, event.currentTarget)} className={styles.rowLink} aria-current={active ? "true" : undefined}>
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
                  <CrmButton type="button" onClick={event => selectLead(priorityLead.id, event.currentTarget)}>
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
                        <div className={styles.stageHeader}>
                          {definition?.description ? <details className={styles.stageHelp}>
                            <summary><h3>{getPipelineStageLabel(column.stage)}</h3></summary>
                            <p>{definition.description}</p>
                          </details> : <h3>{getPipelineStageLabel(column.stage)}</h3>}
                          <p>
                            {responseFilterIncomplete && !column.items.length ? "Consulta pendente" : `${column.items.length} ${column.items.length === 1 ? "oportunidade" : "oportunidades"}`}
                            {responseFilterIncomplete && column.items.length ? " até agora" : ""}
                            {column.knownValueCount ? ` · ${formatCrmMoney(column.totalValue)}` : ""}{column.unknownValueCount && column.knownValueCount ? ` · ${column.unknownValueCount} sem valor` : ""}
                          </p>
                        </div>
                        <div className={`client-scrollbar ${styles.stageCards}`}>
                          {!loading && column.items.length === 0 && !responseFilterIncomplete ? <CrmEmpty title="Nenhum resultado nesta etapa" /> : null}
                          {column.items.map(lead => {
                            const active = (showDesktopDetails || showLeadDrawer) && selectedLeadId === lead.id;
                            const overdue = pipelineCoverage?.tenantId === tenant?.tenantId && pipelineCoverage?.overdue.has(lead.id);
                            const action = hasModule("inbox") && leadNeedsResponse(lead) ? "Responder cliente"
                              : overdue ? "Revisar prazo vencido"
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
                                <button type="button" data-crm-lead={lead.id} aria-current={active ? "true" : undefined} onClick={event => selectLead(lead.id, event.currentTarget)}
                                  className={styles.boardLead} data-draggable={canMoveStage}>
                                  <CrmAvatar name={lead.nome} subtitle={lead.opportunityTitle || lead.empresa || lead.telefone || lead.email}
                                    photoUrl={leadPhotoUrl(lead)} size="sm" />
                                  <span className={styles.boardOwner}><UsersRound size={13} aria-hidden="true" />{lead.owner || (lead.ownerId ? "Responsável atribuído" : "Sem responsável")}</span>
                                  <span className={styles.boardNext} data-empty={!action}>{action ? formatAiAction(action) : "Definir próximo passo"}</span>
                                  {overdue ? <span className={styles.overdueBadge}>Prazo vencido</span> : null}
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

        {isDesktopCrmViewport && (showDesktopDetails || view === "analytics") ? <aside aria-label="Ficha do cliente" className="space-y-4 xl:sticky xl:top-[132px] xl:self-start">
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

          <CrmPanel padded={false} className={styles.profilePanel}>
            <header className={styles.profileHeader}>
              <div className={styles.profileHeadingLine}>
                {selectedLead ? <CrmAvatar name={selectedLead.nome} subtitle={profileSubtitle}
                  photoUrl={leadPhotoUrl(selectedLead)} size="md" /> : <h2 className={styles.profileTitle}>Ficha do cliente</h2>}
                {view !== "analytics" ? (
                  <CrmButton type="button" aria-label="Fechar ficha do cliente" onClick={closeLeadDetails} className="!min-h-9 !px-2.5">
                    <X className="h-4 w-4" aria-hidden="true" />
                  </CrmButton>
                ) : null}
              </div>
              {profileSummary}
              {selectedLead ? profileTabs : null}
            </header>
            <div className={styles.desktopProfileScroll}>
              {profileContent || noProfileContent}
            </div>
          </CrmPanel>
        </aside> : null}
      </section>

      <details className={styles.secondaryPanel} open={searchParams.get("acao") === "importar" || undefined}>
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
          {canOperate ? (
            <details id="crm-importar" className={styles.profileDisclosure} open={searchParams.get("acao") === "importar" || undefined}>
              <summary>Importar contatos</summary>
              <form onSubmit={importLeadBase} className="mt-4 space-y-3">
                <label htmlFor="crm-import-file" className="block text-sm font-semibold">Arquivo CSV</label>
                <p id="crm-import-hint" className="text-sm text-[var(--cliente-card-text-soft)]">Inclua ao menos um nome, e-mail ou telefone por contato.</p>
                <input id="crm-import-file" aria-describedby="crm-import-hint" type="file" accept=".csv,text/csv" disabled={importing}
                  onChange={(event) => {
                    setImportFile(event.target.files?.[0] || null);
                    setImportError(null);
                    setImportResult(null);
                  }}
                  className="block w-full min-w-0 rounded-[14px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-3 text-sm text-[var(--cliente-card-text)]" />
                <CrmButton type="submit" tone="primary" disabled={importing || !importFile} className="w-full">
                  {importing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
                  {importing ? "Importando…" : "Importar contatos"}
                </CrmButton>
                {importError && <p role="alert" className="break-words text-sm">{importError}</p>}
                {importResult && <section aria-label="Resultado da importação" className="rounded-[14px] border border-[var(--cliente-border)] px-3 py-3">
                  <p role="status" className="text-sm font-semibold">{importChanges ? `${importChanges}.` : "Nenhum contato importado."}</p>
                  {importResult.issues.length > 0 && <>
                    <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">{importProblems}.</p>
                    {importIssueList(importResult.issues.slice(0, 4))}
                    {importResult.issues.length > 4 && <details onToggle={event => setShowAllImportIssues(event.currentTarget.open)}>
                      <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">Ver outras {importResult.issues.length - 4} linhas</summary>
                      {showAllImportIssues && importIssueList(importResult.issues.slice(4))}
                    </details>}
                  </>}
                </section>}
              </form>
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
        onClose={() => { if (!savingNewLead) setCreatingLead(false); }}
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
          {newLeadError ? <p role="alert" className={styles.profileFeedback}>{newLeadError}</p> : null}
          <div className="rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 text-sm leading-6 text-[var(--cliente-card-text-soft)]">
            Informe pelo menos um dado para cadastrar o cliente.
          </div>
          <div className="space-y-3">
            <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">Dados principais</p>
            <CrmInput autoFocus aria-label="Nome do cliente" value={newLeadForm.nome} onChange={(event) => setNewLeadForm((current) => ({ ...current, nome: event.target.value }))} disabled={!canOperate} placeholder="Nome do cliente" className="w-full" />
            <CrmInput value={newLeadForm.empresa} onChange={(event) => setNewLeadForm((current) => ({ ...current, empresa: event.target.value }))} disabled={!canOperate} placeholder="Empresa (opcional)" className="w-full" />
            <div className="grid gap-3 sm:grid-cols-2">
              <CrmInput type="tel" aria-label="WhatsApp ou telefone" value={newLeadForm.telefone} onChange={(event) => setNewLeadForm((current) => ({ ...current, telefone: event.target.value }))} disabled={!canOperate} placeholder="WhatsApp ou telefone" className="w-full" />
              <CrmInput type="email" aria-label="E-mail" value={newLeadForm.email} onChange={(event) => setNewLeadForm((current) => ({ ...current, email: event.target.value }))} disabled={!canOperate} placeholder="E-mail" className="w-full" />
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
        onClose={() => { if (!savingLead) setEditing(false); }}
        title={selectedLead?.nome || "Contato"}
        subtitle={[selectedLead?.opportunityTitle, selectedLead?.empresa || selectedLead?.telefone || selectedLead?.email].filter(Boolean).join(" · ")}
        photoUrl={leadPhotoUrl(selectedLead)}
        status={selectedLead ? getPipelineStageLabel(normalizeStage(selectedLead)) : undefined}
        meta={
          selectedLead ? (
            <div className="grid grid-cols-2 gap-2">
              <SalesFact label="Responsável" value={profileOwner} />
              <SalesFact label="Valor" value={formatCrmMoney(selectedLead.potentialValue)} />
              <SalesFact label="Temperatura" value={selectedLead.heat || "sem leitura"} />
              <SalesFact label="Origem" value={selectedOrigin} />
            </div>
          ) : null
        }
        footer={
          <CrmButton form="lead-edit-form" type="submit" tone="primary" disabled={!canOperate || savingLead || editConflicts.length > 0} className="w-full">
            {savingLead ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Salvar contato
          </CrmButton>
        }
      >
        <form id="lead-edit-form" onSubmit={saveLead} className="space-y-5">
          {error ? <p role="alert" className={styles.profileFeedback}>{error}</p> : null}
          {editConflicts.length ? (
            <section className="space-y-3" aria-label="Alterações para revisar">
              <p role="alert" className={styles.profileFeedback}>A ficha mudou enquanto você editava. Escolha o que manter em cada campo.</p>
              {editConflicts.map(({ field, currentValue }) => (
                <section key={field} className={styles.profileDataGroup} aria-label={leadFieldLabels[field]}>
                  <h3 className={styles.profileTitle}>{leadFieldLabels[field]}</h3>
                  <dl>
                    <div><dt>Valor atual</dt><dd>{currentValue || "Em branco"}</dd></div>
                    <div><dt>Sua edição</dt><dd>{leadForm[field] || "Em branco"}</dd></div>
                  </dl>
                  <div className={styles.profileActions}>
                    <CrmButton type="button" onClick={() => resolveEditConflict(field, currentValue, false)}>Usar valor atual</CrmButton>
                    <CrmButton type="button" onClick={() => resolveEditConflict(field, currentValue, true)}>Manter minha edição</CrmButton>
                  </div>
                </section>
              ))}
            </section>
          ) : null}
          <div className="space-y-3">
            <h3 className={styles.profileTitle}>Contato</h3>
            <label className={styles.profileInput}>Nome<CrmInput autoComplete="name" value={leadForm.nome} onChange={(event) => setLeadForm((current) => ({ ...current, nome: event.target.value }))} disabled={!canOperate || savingLead} /></label>
            <label className={styles.profileInput}>Empresa<CrmInput autoComplete="organization" value={leadForm.empresa} onChange={(event) => setLeadForm((current) => ({ ...current, empresa: event.target.value }))} disabled={!canOperate || savingLead} /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={styles.profileInput}>Telefone<CrmInput inputMode="tel" autoComplete="tel" value={leadForm.telefone} onChange={(event) => setLeadForm((current) => ({ ...current, telefone: event.target.value }))} disabled={!canOperate || savingLead} /></label>
              <label className={styles.profileInput}>E-mail<CrmInput inputMode="email" autoComplete="email" value={leadForm.email} onChange={(event) => setLeadForm((current) => ({ ...current, email: event.target.value }))} disabled={!canOperate || savingLead} /></label>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className={styles.profileTitle}>Oportunidade</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={styles.profileInput}>Prioridade<CrmSelect value={leadForm.priority} onChange={(event) => setLeadForm((current) => ({ ...current, priority: event.target.value }))} disabled={!canOperate || savingLead}>
                <option value="low">Baixa</option><option value="medium">Média</option><option value="high">Alta</option>
              </CrmSelect></label>
              <label className={styles.profileInput}>Temperatura<CrmSelect value={leadForm.heat} onChange={(event) => setLeadForm((current) => ({ ...current, heat: event.target.value }))} disabled={!canOperate || savingLead}>
                {heatOptions.map((item) => <option key={item} value={item}>{item}</option>)}
              </CrmSelect></label>
            </div>
            <label className={styles.profileInput}>Valor previsto<CrmInput type="number" min={0} step="0.01" inputMode="decimal" value={leadForm.potentialValue} onChange={(event) => setLeadForm((current) => ({ ...current, potentialValue: event.target.value }))} disabled={!canOperate || savingLead} /></label>
            <label className={styles.profileInput}>Observações<CrmTextarea value={leadForm.notes} onChange={(event) => setLeadForm((current) => ({ ...current, notes: event.target.value }))} disabled={!canOperate || savingLead} rows={5} /></label>
          </div>
        </form>
      </CustomerProfileDrawer>

      <CustomerProfileDrawer
        open={showLeadDrawer && !editing}
        onClose={closeLeadDetails}
        title={selectedLead?.nome || "Ficha do cliente"}
        subtitle={profileSubtitle}
        photoUrl={leadPhotoUrl(selectedLead)}
        headerSummary={profileSummary}
        tabs={selectedLead ? profileTabs : undefined}
        scrollKey={detailScope + ":" + profileSection}
      >
        {showLeadDrawer ? profileContent || noProfileContent : null}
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
