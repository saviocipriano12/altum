"use client";

import { MessageImagePreview } from "./message-image-preview";
import { commercialEvidenceFacts } from "@/lib/crm-field-evidence";
import { currentCommercialField } from "@/lib/crm-current-facts";
import { crmQualificationFields } from "@/lib/crm-qualification-fields";
import { commercialActivityStatus } from "@/lib/crm-activity";
import { CommercialReadNotice } from "@/components/client/commercial-read-notice";
import { ReferencedConversationMessage } from "@/components/client/referenced-conversation-message";
import { CommercialMediaInsight } from "@/components/client/commercial-evidence-fact";
import { CommercialQualificationReview } from "@/components/client/commercial-qualification-review";
import { OpportunityProposals } from "@/app/cliente/painel/components/opportunity-proposals";
import { InboxAudioRecorderControls, VoiceMessagePlayer } from "./voice-message-player";
import { InstagramStoryPreview } from "./instagram-story-preview";
import { ConversationChannelBadge, ConversationChannelMark, formatChannelAccount, formatChannelLabel } from "./conversation-channel-badge";
import { MessageDeliveryStatus } from "./message-delivery-status";
import channelStyles from "./conversation-channel-theme.module.css";
import styles from "./conversations.module.css";
import { ReplySuggestion } from "./reply-suggestion";
import { InboxQueueFilters } from "./inbox-queue-filters";
import ScheduledFollowUp from "./scheduled-follow-up";
import CustomerCallbackReview from "./customer-callback-review";
import { clientLoginHref } from "@/lib/client-access";
import { canPairInboxChannel, inboxThreadChannelIssue, inboxChannelSettingsHref, inboxExternalConnections, resolveInboxChannelIdentity, type InboxConnectChannel } from "@/lib/inbox-channel-setup";
import { whatsappDeliveryTestHref } from "@/lib/client-readiness-navigation";
import { isWhatsAppCloudProvider, reviewWhatsAppTemplate, parseWhatsAppTemplateParams, requiresWhatsAppTemplate, type WhatsAppReviewTemplate } from "@/lib/whatsapp-service-window";
import { INBOX_ATTACHMENT_CAPTION_LIMIT, INBOX_ATTACHMENT_COUNT, inboxAttachmentAccept, inboxAttachmentLimits,
  inboxAttachmentMediaType, prepareInboxAttachment } from "@/lib/inbox-attachments";
import { fetchInboxJson, InboxRequestTimeoutError, retryInitialInboxRead } from "@/lib/inbox-request";
import { inboxResponseState } from "@/lib/inbox-response-state";
import { inboxAttendanceState } from "@/lib/inbox-attendance-state";
import { campaignRunFromQuery, campaignRunHref } from "@/lib/campaign-run-results";
import { handoffQueueHref } from "@/lib/handoff-queue";
import { isOpenUnassignedConversation } from "@/lib/commercial-record-access";
import { readInboxMedia } from "@/lib/inbox-media-read";
import { waitForInboxUpload, canFallbackInboxVideoUpload, sendInboxDirectMedia, probeInboxUploadedObject, inboxMediaContentSha256,
  clearAcknowledgedMediaCaption, describeInboxMediaFailure, submitInboxMediaWithReceipt, type InboxMediaAttempt, type InboxMediaReceipt,
  type InboxMediaSendResponse } from "@/lib/inbox-upload";
import { InboxRecordingGate, acquireInboxRecordingStream, inboxMicrophoneError, releaseInboxRecorder,
  watchInboxRecordingInterruptions, type InboxRecordingInterruption } from "@/lib/inbox-recording";
import { updateInboxNewMessageNotice, inboxUnreadCount } from "@/lib/inbox-new-messages";
import { InboxLoadGate, shouldLoadInboxIncrementally } from "@/lib/inbox-load-gate";
import { startInboxAiTest } from "@/lib/inbox-ai-test";
import { getMediaCaption, isMediaPlaceholder } from "@/lib/message-media-placeholder";
import type { ConversationAudioTranscript } from "@/lib/server/ai/inbound-enrichment-source";
import { mergeConversationMessages } from "@/lib/inbox-message-revision";
import { compareConversationOrder } from "@/lib/conversation-order";
import { type InstagramMessageContext } from "@/lib/instagram-message-context";
import { whatsAppConversationName } from "@/lib/whatsapp-group-name";

import Link from "next/link";
import { closeConversationMessage, commercialConversationOrigin, commercialHref, commercialRecordId, commercialReturn,
  readInboxQueue, rememberInboxQueue, selectInboxConversation } from "@/lib/client-commercial-navigation";
import { readClientPreference, writeClientPreference } from "@/lib/client-storage";
import { agendaDateKey } from "@/lib/agenda-calendar";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import NextImage from "next/image";
import dynamic from "next/dynamic";
import { CSSProperties, FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useSearchParams } from "next/navigation";
import { ref as storageRef, uploadBytesResumable, getMetadata } from "firebase/storage";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BadgeDollarSign,
  Bot,
  Camera,
  CalendarDays,
  Download,
  Ellipsis,
  ExternalLink,
  CheckCircle2,
  Clock3,
  Copy,
  CircleDashed,
  FileText,
  FolderKanban,
  ImagePlus,
  Loader2,
  MessageCircle,
  MessageSquare,
  Mic,
  NotebookPen,
  Paperclip,
  PanelRightOpen,
  PauseCircle,
  PhoneCall,
  PlayCircle,
  Plus,
  RefreshCw,
  Receipt,
  Reply,
  Search,
  Send,
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { auth, storage } from "@/firebaseConfig";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import { inboxDraftKey } from "@/lib/inbox-drafts";
import { samePostSaleDraftProof, type PostSaleDraftProof } from "@/lib/post-sale-draft-proof";
import { sameAppointmentNoticeProof, type AppointmentNoticeProof } from "@/lib/appointment-notice-proof";
import { readAppointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";
import { useInboxDraft } from "@/app/cliente/painel/hooks/use-inbox-draft";
import { useInboxReadingPosition } from "@/app/cliente/painel/hooks/use-inbox-reading-position";
import { useInboxWorkspaceHeight } from "@/app/cliente/painel/hooks/use-inbox-workspace-height";
import { useInboxLiveMessages } from "@/app/cliente/painel/hooks/use-inbox-live-messages";
import { useClientePersonalProfile } from "@/app/cliente/painel/components/cliente-personal-profile";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { useInboxVisualViewport } from "@/app/cliente/painel/hooks/use-inbox-visual-viewport";
import { useInboxMediaDraft } from "@/app/cliente/painel/hooks/use-inbox-media-draft";
import {
  CardTitle,
  EmptyState,
  PanelCard,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import {
  DEFAULT_PIPELINE_STAGES,
  getPipelineStageLabel,
  normalizePipelineStageId,
} from "@/lib/pipeline";
import type { SalesJourneyRecommendation } from "@/lib/sales-journey";
import { buildInboxHandoffDraft } from "@/lib/inbox-handoff-draft";
import { nextInboxHandoffAction, type InboxAppointmentRequest, type InboxHandoffDetails, type InboxHandoffSource, type InboxHandoffUpdate } from "@/lib/inbox-handoff-context";

const EmojiPicker = dynamic(() => import("emoji-picker-react").then(({ default: Picker, EmojiStyle }) =>
  function NativeEmojiPicker(props: ComponentProps<typeof Picker>) {
    return <Picker {...props} emojiStyle={EmojiStyle.NATIVE} />;
  }), { ssr: false });
const DRAFT_STORAGE_NOTICE = "Rascunho disponível só nesta aba. Copie o texto antes de fechar ou recarregar.";
const CommercialOperationInbox = dynamic(() => import("./commercial-operation-inbox").then((module) => module.CommercialOperationInbox));
const HistoryLinkControl = dynamic(() => import("./history-link-control").then((module) => module.HistoryLinkControl));
const PostSaleDraft = dynamic(() => import("./post-sale-draft").then((module) => module.PostSaleDraft));
const AppointmentConfirmationDraft = dynamic(() => import("./appointment-confirmation-draft").then((module) => module.AppointmentConfirmationDraft));
const AiSuspensionDialog = dynamic(() => import("./ai-suspension-dialog").then((module) => module.AiSuspensionDialog), {
  loading: () => <InboxToolLoading>Abrindo controle da IA…</InboxToolLoading>,
});
const InboxConnectDialog = dynamic(() => import("./inbox-connect-dialog").then((module) => module.InboxConnectDialog), {
  loading: () => <InboxToolLoading>Abrindo conexão do canal…</InboxToolLoading>,
});

function InboxToolLoading({ children }: { children: string }) {
  return (
    <p role="status" className="pointer-events-none fixed inset-x-4 top-20 z-50 mx-auto w-fit rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-solid)] px-4 py-3 text-sm shadow-lg">
      {children}
    </p>
  );
}

type ChatAiState = {
  aiEnabled?: boolean;
  pausedUntil?: unknown;
  humanOwnerUserId?: string | null;
  handoffPending?: boolean;
  handoffSourceMessageId?: string | null;
  updatedByName?: string | null;
  updatedAt?: unknown;
  pauseReason?: string | null;
  lastJobStatus?: string | null;
  lastJobError?: string | null;
  lastJobErrorCode?: string | null;
  lastDecision?: string | null;
  lastDecisionReason?: string | null;
  lastDecisionReasonCode?: string | null;
  lastProcessedAt?: unknown;
  lastJobId?: string | null;
  lastMessageId?: string | null;
  lastHandoffNotifyAt?: unknown;
  lastHandoffNotifyMessageId?: string | null;
  lastHandoffNotifyStatus?: string | null;
  lastHandoffNotifyRecipients?: number | null;
  lastHandoffNotifySuccessCount?: number | null;
  lastHandoffNotifyFailureCount?: number | null;
} | null;

type ChatItem = {
  isGroup?: boolean;
  automaticContactBlocked?: boolean;
  opportunityUnlinked?: boolean;
  groupJid?: string;
  groupName?: string;
  id: string;
  contactName?: string;
  contactPhone?: string;
  contactCompany?: string;
  contactPhotoUrl?: string;
  instagramUsername?: string;
  lastMessage?: string;
  lastMessageTime?: unknown;
  lastClientMessageAt?: unknown;
  lastAgentMessageAt?: unknown;
  slaDueAt?: unknown;
  channel?: string;
  channelId?: string;
  channelPhoneNumberId?: string;
  channelDisplayName?: string;
  channelPhoneNumber?: string;
  channelProvider?: string;
  channelScope?: string;
  channelOwnerUserName?: string;
  status?: string;
  priority?: string;
  queueStatus?: string;
  ownerId?: string;
  ownerName?: string;
  assignedTo?: string | null;
  assignedUserName?: string | null;
  tags?: string[];
  leadId?: string;
  leadHeat?: string;
  leadTemperature?: string;
  leadNextAction?: string;
  leadPriority?: string;
  leadStage?: string;
  unreadCount?: number;
  requiresTemplate?: boolean;
  commercialFollowUpId?: string;
  aiState?: ChatAiState;
};

type MessageItem = {
  revision?: string;
  instagramContext?: InstagramMessageContext | null;
  metaMessageId?: string | null;
  participantName?: string | null;
  participantJid?: string | null;
  id: string;
  text?: string;
  sender?: "agent" | "client" | "system" | "bot";
  aiGenerated?: boolean;
  senderName?: string | null;
  status?: string | null;
  deliveryStatus?: string | null;
  deliveryError?: string | null;
  deliveryErrorCode?: string | null;
  appointmentNoticeId?: string | null;
  deliveryAt?: unknown;
  deliveryUpdatedAt?: unknown;
  createdAt?: unknown;
  type?: string;
  replyToId?: string | null;
  reactions?: Record<string, string[]>;
  mediaUrl?: string | null;
  mediaDownloadUrl?: string | null;
  mediaName?: string | null;
  mediaMimeType?: string | null;
  mediaId?: string | null;
  mediaDuration?: number | null;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  mediaSize?: number | null;
  aiMultimodalSummary?: string | null;
  audioTranscript?: ConversationAudioTranscript | null;
  mediaStatus?: "ready" | "missing" | "not_applicable";
  mediaUnavailableReason?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  templateHeaderMedia?: {
    type?: "image" | "video" | "document" | string | null;
    link?: string | null;
    id?: string | null;
    filename?: string | null;
  } | null;
  outboundJobId?: string | null;
};

type TimelineEvent = {
  id: string;
  title?: string;
  detail?: string;
  type?: string;
  createdAt?: unknown;
};

type ChatNote = {
  id: string;
  text?: string;
  authorName?: string;
  createdAt?: unknown;
};

type LeadNote = {
  id: string;
  text?: string;
  authorName?: string;
  createdAt?: unknown;
};

type LeadTask = {
  id: string;
  title?: string;
  type?: string;
  priority?: string;
  status?: string;
  dueAt?: unknown;
  createdAt?: unknown;
  ownerUserId?: string | null;
  assignedTo?: string | null;
  ownerId?: string | null;
  ownerName?: string | null;
};

type LeadTaskInput = { title: string; dueAt?: string; type: string; priority: string };
type LeadTaskFeedback = {
  scope: string;
  form: "quick" | "custom";
} & ({ taskId: string } | { error: string });

type BudgetItem = {
  id: string;
  titulo?: string;
  status?: string;
  valorTotal?: number;
  validade?: string;
  resumo?: string;
  updatedAt?: unknown;
};

type FinanceItem = {
  id: string;
  descricao?: string;
  tipo?: string;
  categoria?: string;
  status?: string;
  valor?: number;
  vencimento?: string;
  meioPagamento?: string;
  updatedAt?: unknown;
};

type TeamMember = {
  userId: string;
  name: string;
  email?: string;
  role?: string;
  isDefault?: boolean;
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

type LeadSummary = {
  id: string;
  nome?: string;
  email?: string;
  telefone?: string;
  empresa?: string;
  origem?: string;
  channel?: string;
  sourceLabel?: string;
  campaignName?: string;
  campaignId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  gclid?: string;
  fbclid?: string;
  first_touch?: Record<string, unknown>;
  last_touch?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  customFields?: Record<string, string | number | boolean | null>;
  aiLatestMediaInsight?: unknown;
  aiCommercialReadState?: unknown;
  stage?: string;
  pipelineStage?: string;
  owner?: string;
  ownerId?: string;
  score?: number | null;
  priority?: string;
  heat?: string;
  potentialValue?: number | null;
  opportunityTitle?: string;
  recordKind?: "legacy" | "opportunity";
  contactId?: string | null;
  tags?: string[];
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
  commercialDossier?: LeadCommercialDossier | null;
  commercialDossierUpdatedAt?: unknown;
  documents?: LeadDocument[];
  timeline?: TimelineEvent[];
};

type ChatDetailPayload = {
  chat: ChatItem;
  salesJourney?: SalesJourneyRecommendation | null;
  aiState?: ChatAiState;
  lead?: LeadSummary | null;
  leadTasks?: LeadTask[];
  leadNotes?: LeadNote[];
  leadBudgets?: BudgetItem[];
  leadFinance?: FinanceItem[];
  commercialSummary?: {
    budgets?: number;
    approvedBudgets?: number;
    approvedValue?: number;
    financeItems?: number;
    paidRevenue?: number;
    pendingRevenue?: number;
  };
  notes?: ChatNote[];
  teamMembers?: TeamMember[];
  company?: {
    name?: string;
    niche?: string;
    photoUrl?: string | null;
  };
  error?: string;
};

type CommercialHandoffView = {
  noticeStatus?: "pending" | "dispatching" | "accepted" | "delivered" | "failed" | "uncertain" | "unconfirmed" | "cancelled" | null;
  transferId: string;
  reason: string;
  latestCustomerRequest: { messageId: string; text: string } | null;
  customerMessage?: InboxHandoffSource | null;
  customerUpdate?: InboxHandoffUpdate | null;
  appointmentRequest?: InboxAppointmentRequest;
  recentMessages: Array<{ kind: string; messageId: string; text: string }>;
  facts: Array<{ key: string; label?: string; value: string; mode: string; evidenceSourceId: string }>;
  openCommitments: Array<{ commitmentId: string; title: string; dueAtMs: number; status: string }>;
  specialistChecks: Array<{ roleId: string; source: string; status: string }>;
  contextTruncated: boolean;
};

const HANDOFF_NOTICE_COPY: Record<NonNullable<CommercialHandoffView["noticeStatus"]>, string> = {
  pending: "Aviso ao vendedor na fila",
  dispatching: "Enviando aviso ao vendedor",
  accepted: "Aviso recebido pelo canal. Aguardando confirmação do WhatsApp.",
  delivered: "WhatsApp confirmou a entrega do aviso ao vendedor",
  failed: "O aviso ao vendedor falhou",
  uncertain: "Envio do aviso ao vendedor sem confirmação",
  unconfirmed: "Entrega do aviso ao vendedor sem confirmação",
  cancelled: "Aviso cancelado após mudança na operação",
};

type CommercialCaseView = {
  caseId: string;
  version: number;
  owner: { kind: "human" | "agent"; id: string } | null;
  humanOverride: boolean;
  workflow: { state: "new" | "triage" | "awaiting_specialist" | "awaiting_customer" |
    "awaiting_human" | "awaiting_receipt" | "executing" | "resolved" | "blocked";
    caseVersion: number; sourceKind: string; sourceId: string } | null;
};

const COMMERCIAL_WORKFLOW_COPY: Record<NonNullable<CommercialCaseView["workflow"]>["state"], {
  label: string; description: string; tone: "success" | "warning" | "danger" | "info" | "ai" | "neutral";
}> = {
  new: { label: "Novo atendimento", description: "Aguardando a definição do próximo responsável.", tone: "info" },
  triage: { label: "Em análise", description: "A Cyprian está organizando o pedido e definindo o próximo passo.", tone: "ai" },
  awaiting_specialist: { label: "Consultando especialista", description: "Uma consulta interna está em andamento antes da resposta.", tone: "ai" },
  awaiting_customer: { label: "Aguardando cliente", description: "A última ação foi concluída e o próximo passo depende do cliente.", tone: "info" },
  awaiting_human: { label: "Aguardando equipe", description: "O atendimento está reservado para uma pessoa da equipe.", tone: "warning" },
  awaiting_receipt: { label: "Confirmando envio", description: "A mensagem foi encaminhada e aguarda confirmação do canal.", tone: "warning" },
  executing: { label: "Executando ação", description: "Uma ação autorizada está sendo preparada para esta conversa.", tone: "ai" },
  resolved: { label: "Resolvido", description: "O objetivo comercial deste atendimento foi concluído.", tone: "success" },
  blocked: { label: "Precisa de atenção", description: "Há uma pendência que precisa ser resolvida antes de continuar.", tone: "danger" },
};

type ChatListPayload = {
  items?: ChatItem[];
  hasMore?: boolean;
  nextCursor?: string | null;
  coverageComplete?: boolean;
  error?: string;
};

type TenantChannelItem = InboxConnectChannel & {
  ownerUserName?: string;
};

type TenantChannelsPayload = {
  items?: TenantChannelItem[];
  managedProviders?: { evolution?: boolean };
  siteChatPublished?: boolean | null;
  error?: string;
};

type MessageListPayload = {
  items?: MessageItem[];
  receipt?: { requestId: string; messageId: string; text: string; replyToId: string | null;
    postSaleProof?: PostSaleDraftProof; appointmentNoticeProof?: AppointmentNoticeProof };
  missingIds?: string[];
  hasMore?: boolean;
  nextCursor?: string | null;
  oldestCursor?: string | null;
  newestCursor?: string | null;
  error?: string;
};

const INBOX_CHANNEL_ORDER = ["whatsapp", "instagram", "messenger", "site_chat", "site_form"] as const;
const QUICK_REACTION_EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F64F}"];
const INBOX_CHANNEL_SET = new Set<string>(INBOX_CHANNEL_ORDER);
const channelList = new Intl.ListFormat("pt-BR");
const STATUS_FILTERS = ["all", "open", "pending", "resolved", "archived"] as const;
const STATUS_OPTIONS = ["open", "pending", "resolved", "archived"] as const;
const PRIORITY_OPTIONS = ["low", "medium", "high"] as const;
const PRIORITY_FILTERS = ["all", ...PRIORITY_OPTIONS] as const;
const QUEUE_FILTERS = ["all", "sla_breached", "awaiting_reply", "unassigned", "assigned_waiting", "assigned", "triage"] as const;
const AI_FILTERS = ["all", "ai_active", "ai_paused", "human_owned"] as const;
const TASK_TYPES = ["follow_up", "ligacao", "reuniao", "proposta", "pendencia"] as const;
const TASK_PRIORITIES = ["low", "medium", "high"] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number];
type PriorityFilter = (typeof PRIORITY_FILTERS)[number];
type QueueFilter = (typeof QUEUE_FILTERS)[number];
type AiFilter = (typeof AI_FILTERS)[number];

function cn(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

const CONTACT_AVATAR_THEMES = [
  { bg: "linear-gradient(135deg,#d9fdd3,#a7f3d0)", text: "#075e54", ring: "rgba(0,166,106,0.22)" },
  { bg: "linear-gradient(135deg,#dbeafe,#bfdbfe)", text: "#1d4ed8", ring: "rgba(37,99,235,0.2)" },
  { bg: "linear-gradient(135deg,#ede9fe,#ddd6fe)", text: "#6d28d9", ring: "rgba(109,40,217,0.18)" },
  { bg: "linear-gradient(135deg,#fee2e2,#fecaca)", text: "#b91c1c", ring: "rgba(185,28,28,0.16)" },
  { bg: "linear-gradient(135deg,#ffedd5,#fed7aa)", text: "#c2410c", ring: "rgba(194,65,12,0.16)" },
  { bg: "linear-gradient(135deg,#ccfbf1,#99f6e4)", text: "#0f766e", ring: "rgba(15,118,110,0.18)" },
];

function getAvatarTheme(seed: string) {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return CONTACT_AVATAR_THEMES[hash % CONTACT_AVATAR_THEMES.length];
}

function getPhoneTail(value?: string) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 2 ? digits.slice(-2) : "";
}

function ContactAvatar({
  name,
  phone,
  photoUrl,
  size = "md",
}: {
  name?: string;
  phone?: string;
  photoUrl?: string | null;
  size?: "sm" | "md";
}) {
  const [loadedImage, setLoadedImage] = useState<string | null>(null);
  const dimension = size === "sm" ? "h-10 w-10 text-xs" : "h-11 w-11 text-xs";
  const src = String(photoUrl || "").trim();
  const displayName = String(name || "").trim();
  const seed = displayName || phone || "Contato";
  const theme = getAvatarTheme(seed);
  const fallbackInitials = isPhoneLike(displayName || phone) ? "" : getInitials(displayName || phone);
  const fallbackLabel = fallbackInitials || getPhoneTail(phone || displayName);

  return (
    <div
      style={
        {
          "--avatar-bg": theme.bg,
          "--avatar-text": theme.text,
          "--avatar-ring": theme.ring,
        } as CSSProperties
      }
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white bg-[var(--avatar-bg)] font-black text-[var(--avatar-text)] shadow-[0_0_0_1px_var(--avatar-ring),0_8px_18px_-13px_rgba(15,23,42,0.55)]",
        dimension
      )}
      aria-hidden="true"
    >
      {fallbackLabel || <UserRound className={size === "sm" ? "h-4 w-4" : "h-5 w-5"} />}
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={src}
          alt=""
          className={cn("absolute inset-0 h-full w-full object-cover", loadedImage !== src && "opacity-0")}
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedImage(src)}
          onError={() => setLoadedImage(current => current === src ? null : current)}
        />
      )}
    </div>
  );
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    const date = new Date((value as { _seconds: number })._seconds * 1000);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  return null;
}

function formatTime(value: unknown) {
  const date = toDate(value);
  if (!date) return "--:--";
  return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(value: unknown) {
  const date = toDate(value);
  if (!date) return "Sem data";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRelative(value: unknown) {
  const date = toDate(value);
  if (!date) return "sem interacao";

  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.max(1, Math.round(diffMs / 60000));
  if (diffMinutes < 60) return `${diffMinutes}m`;
  if (diffMinutes < 24 * 60) return `${Math.round(diffMinutes / 60)}h`;
  return `${Math.round(diffMinutes / (60 * 24))}d`;
}

function formatMoney(value: number | null | undefined) {
  if (typeof value !== "number") return "--";
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDate(value?: string) {
  if (!value) return "--";
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString("pt-BR");
}

function cleanInboxText(value: unknown, max = 180) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function mergeChatMessages(current: MessageItem[], incoming: MessageItem[]) {
  return mergeConversationMessages(current, incoming);
}

function mergeChats(current: ChatItem[], incoming: ChatItem[]) {
  const byId = new Map(current.map((chat) => [chat.id, chat]));
  for (const chat of incoming) {
    byId.set(chat.id, { ...byId.get(chat.id), ...chat });
  }
  return Array.from(byId.values()).sort(
    (left, right) => compareConversationOrder({ id: right.id, timestamp: right.lastMessageTime }, { id: left.id, timestamp: left.lastMessageTime })
  );
}

function formatLeadDocumentType(value?: string) {
  const normalized = cleanInboxText(value, 80).toLowerCase();
  const labels: Record<string, string> = {
    commercial_dossier: "Dossie comercial",
    assisted_meeting: "Reuniao assistida",
    meeting_summary: "Resumo de reuniao",
    lead_summary: "Resumo do lead",
  };
  return labels[normalized] || cleanInboxText(value, 80) || "Documento IA";
}

function getLeadDocumentTitle(document: LeadDocument) {
  return cleanInboxText(document.title, 120) || formatLeadDocumentType(document.type || document.id);
}

function getLeadDocumentSummary(document: LeadDocument) {
  if (typeof document.summary === "string") return cleanInboxText(document.summary, 240);
  if (document.summary && typeof document.summary === "object") {
    const summary = document.summary as Record<string, unknown>;
    return (
      cleanInboxText(summary.executiveSummary, 240) ||
      cleanInboxText(summary.summary, 240) ||
      cleanInboxText(summary.nextStep, 240) ||
      cleanInboxText(summary.recommendedStage, 240)
    );
  }
  return (
    cleanInboxText(document.sellerBrief, 240) ||
    cleanInboxText(String(document.markdown || "").replace(/[#*_`>|-]/g, " "), 240) ||
    "Documento salvo pela IA para orientar o atendimento."
  );
}

function getLeadDocumentBody(document: LeadDocument) {
  return cleanInboxText(document.markdown, 5000) || getLeadDocumentSummary(document);
}

function readInboxRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function resolveInboxAttribution(lead?: LeadSummary | null) {
  const attribution = readInboxRecord(lead?.attribution);
  const firstTouch = readInboxRecord(lead?.first_touch || attribution.firstTouch);
  const lastTouch = readInboxRecord(lead?.last_touch || attribution.lastTouch);
  const customFields = readInboxRecord(lead?.customFields);
  const source =
    cleanInboxText(lead?.sourceLabel) ||
    cleanInboxText(lead?.origem) ||
    cleanInboxText(lead?.utmSource || attribution.source || lastTouch.source || firstTouch.source) ||
    cleanInboxText(lead?.channel);
  const campaign =
    cleanInboxText(lead?.campaignName) ||
    cleanInboxText(lead?.utmCampaign || attribution.campaign || lastTouch.campaign || firstTouch.campaign) ||
    cleanInboxText(customFields.campaign || customFields.utm_campaign);
  const medium = cleanInboxText(lead?.utmMedium || attribution.medium || lastTouch.medium || firstTouch.medium);
  const clickId =
    cleanInboxText(lead?.gclid || attribution.gclid || lastTouch.gclid || firstTouch.gclid) ||
    cleanInboxText(lead?.fbclid || attribution.fbclid || lastTouch.fbclid || firstTouch.fbclid);

  return {
    source: source || "Nao registrado",
    campaign: campaign || "Sem campanha",
    medium: medium || "Nao registrado",
    clickId: clickId ? "Registrado" : "Nao registrado",
  };
}

function formatAiAction(value?: string | null) {
  const clean = cleanInboxText(value, 120);
  if (!clean) return "Sem acao sugerida";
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
  const normalized = cleanInboxText(value, 40).toLowerCase();
  if (normalized === "hot") return "danger" as const;
  if (normalized === "warm") return "warning" as const;
  if (normalized === "cold") return "neutral" as const;
  return "info" as const;
}

function formatTemperature(value?: string | null) {
  const normalized = cleanInboxText(value, 40).toLowerCase();
  if (normalized === "hot") return "quente";
  if (normalized === "warm") return "morno";
  if (normalized === "cold") return "frio";
  return "em leitura";
}


function formatFileSize(bytes?: number | null) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMimeType(mimeType?: string | null) {
  const value = String(mimeType || "").trim().toLowerCase();
  if (!value) return "arquivo seguro";
  if (value === "application/pdf") return "PDF";
  if (value.startsWith("image/")) return value.replace("image/", "").toUpperCase();
  if (value.startsWith("audio/")) return value.replace("audio/", "").toUpperCase();
  if (value.startsWith("video/")) return value.replace("video/", "").toUpperCase();
  if (value.includes("/")) return value.split("/")[1]?.toUpperCase() || value.toUpperCase();
  return value.toUpperCase();
}

function isGeneratedMediaPlaceholder(type: string, text?: string | null) {
  return isMediaPlaceholder(type, text);
}

function normalizeTags(value: string) {
  return Array.from(
    new Set(
      value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, 8);
}

function formatPriorityLabel(priority?: string) {
  if (priority === "high") return "Alta";
  if (priority === "medium") return "Media";
  return "Baixa";
}

function formatStatusLabel(status?: string) {
  if (status === "resolved") return "Resolvida";
  if (status === "pending") return "Pendente";
  if (status === "archived") return "Arquivada";
  return "Aberta";
}

function formatQueueStatusLabel(queueStatus?: string) {
  const value = String(queueStatus || "").toLowerCase();
  if (value === "sla_breached") return "Prazo vencido";
  if (value === "assigned_waiting" || value === "awaiting_reply") return "Aguardando resposta";
  if (value === "assigned") return "Em atendimento";
  if (value === "unassigned") return "Sem responsavel";
  if (value === "triage") return "Triagem";
  if (value === "resolved") return "Resolvida";
  if (value === "archived") return "Arquivada";
  return "Fila aberta";
}

function formatTaskType(type?: string) {
  if (type === "follow_up") return "Retorno";
  if (type === "ligacao") return "Ligacao";
  if (type === "reuniao") return "Reuniao";
  if (type === "proposta") return "Proposta";
  if (type === "pendencia") return "Pendencia";
  return "Tarefa";
}

function getPriorityTone(priority?: string) {
  if (priority === "high") return "danger" as const;
  if (priority === "medium") return "warning" as const;
  return "neutral" as const;
}

function getHeatTone(heat?: string) {
  if (heat === "quente") return "danger" as const;
  if (heat === "morno") return "warning" as const;
  if (heat === "frio") return "info" as const;
  return "neutral" as const;
}

function getInitials(value?: string) {
  return String(value || "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("") || "LD";
}

function isPhoneLike(value?: string) {
  const normalized = String(value || "").trim();
  if (!normalized) return false;
  return normalized.replace(/\D/g, "").length >= 8 && !/[a-zA-ZÀ-ÿ]/.test(normalized);
}

function buildTelUrl(phone?: string) {
  if (/@g\.us$/i.test(phone || "")) return "";
  const digits = String(phone || "").replace(/\D/g, "");
  return digits ? `tel:+${digits}` : "";
}

function buildWhatsAppUrl(phone?: string) {
  if (/@g\.us$/i.test(phone || "")) return "";
  const digits = String(phone || "").replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}` : "";
}

function getSupportedAudioMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  return (
    [
      "audio/ogg;codecs=opus",
      "audio/ogg; codecs=opus",
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
    ].find((type) => MediaRecorder.isTypeSupported(type)) || ""
  );
}

function audioExtensionForMime(type: string) {
  const clean = String(type || "").toLowerCase();
  if (clean.includes("ogg")) return "ogg";
  if (clean.includes("mp4") || clean.includes("m4a")) return "m4a";
  return "webm";
}

function humanizeDeliveryError(value?: string | null) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/re-engagement/i.test(text)) {
    return "Janela de 24h encerrada. O WhatsApp bloqueou texto livre; use um template aprovado ou aguarde o contato responder.";
  }
  return text;
}

function getMessagePreview(message: MessageItem | ChatItem) {
  const type = String(("type" in message ? message.type : undefined) || "text").toLowerCase();
  const text = String(("text" in message ? message.text : undefined) || ("lastMessage" in message ? message.lastMessage : undefined) || "").trim();

  if (type === "audio") return text || "Audio recebido";
  if (type === "image") return text || "Imagem recebida";
  if (type === "document") return text || "Arquivo recebido";
  if (type === "system") return text || "Atualizacao do sistema";
  return text || "Sem mensagem registrada.";
}

function normalizeReactionMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([emoji, users]) => [
        emoji,
        Array.isArray(users)
          ? users.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 100)
          : [],
      ])
      .filter(([emoji, users]) => String(emoji).trim() && (users as string[]).length > 0)
  );
}

function getMessageActorLabel(message: MessageItem) {
  if (message.sender === "agent") return message.senderName || "Time";
  if (message.sender === "system") return "Sistema";
  return message.participantName || message.senderName || message.participantJid || "Contato";
}

function getReplyPreviewLabel(message: MessageItem) {
  const type = String(message.type || "text").toLowerCase();
  if (type === "image") return "Imagem";
  if (type === "audio") return "Audio";
  if (type === "video") return "Video";
  if (type === "document") return message.mediaName || "Documento";
  if (type === "template") return "Template";
  return getMessagePreview(message);
}

function getTaskTone(task: LeadTask) {
  if (task.status === "done") return "success" as const;
  if (task.priority === "high") return "danger" as const;
  if (task.priority === "medium") return "warning" as const;
  return "neutral" as const;
}

function isAiPaused(chat: Pick<ChatItem, "aiState" | "isGroup" | "automaticContactBlocked"> | null | undefined) {
  if (chat?.isGroup || chat?.automaticContactBlocked) return true;
  if (!chat?.aiState) return false;
  if (chat.aiState.aiEnabled === false) return true;
  const pausedUntil = toDate(chat.aiState.pausedUntil);
  return Boolean(pausedUntil && pausedUntil.getTime() > Date.now());
}

function compactAiError(value: string, max = 180) {
  return value.replace(/\s+/g, " ").replace(/https?:\/\/\S+/g, "").trim().slice(0, max);
}

function aiErrorStatusMessage(code: string, mode: "retrying" | "dead_letter") {
  const retrying = mode === "retrying";
  if (code === "quota_exceeded") {
    return retrying
      ? "A IA atingiu o limite de uso atual. Revise o plano ou reduza o consumo no Assistente Cyprian."
      : "A IA pausou por limite de uso. Revise o plano e clique em Reprocessar ultima mensagem.";
  }
  if (code === "auth_invalid") {
    return retrying
      ? "A IA precisa de ajuste de acesso no servico conectado. Revise o canal ou chame o suporte."
      : "A IA pausou por ajuste pendente no servico conectado. Atualize o acesso e reprocese.";
  }
  if (code === "rate_limited") {
    return retrying
      ? "A IA esta aguardando uma nova janela de uso do servico."
      : "A IA excedeu o limite momentaneo do servico e precisa de nova tentativa.";
  }
  if (code === "timeout") {
    return retrying
      ? "A IA demorou para responder e esta tentando novamente."
      : "A IA demorou varias vezes para responder. Tente reprocessar agora.";
  }
  if (code === "provider_unavailable") {
    return retrying
      ? "O servico de IA esta instavel no momento; nova tentativa em andamento."
      : "O servico de IA ficou instavel por tempo prolongado. Reprocessamento manual recomendado.";
  }
  if (code === "network_error") {
    return retrying
      ? "Instabilidade de rede; nova tentativa em andamento."
      : "Falha de rede persistente. Reprocessamento manual recomendado.";
  }
  if (code === "payload_invalid") {
    return retrying
      ? "Mensagem com payload invalido; a IA esta tentando normalizar e reenviar."
      : "Falha por payload invalido. Revise a mensagem e tente reprocessar.";
  }

  return retrying
    ? "IA tentando novamente apos uma falha recente."
    : "Ultima tentativa da IA falhou e precisa de revisao.";
}

function normalizeHandoffNotifyStatus(status: unknown) {
  return String(status || "").trim().toLowerCase();
}

function getHandoffNotifyStatusHint(status: unknown) {
  const normalized = normalizeHandoffNotifyStatus(status);
  if (!normalized) return "";
  if (normalized === "skipped_no_channel") {
    return "A transferencia foi gerada, mas nao havia canal WhatsApp ativo para alertar o humano.";
  }
  if (normalized === "skipped_no_recipients") {
    return "A transferencia foi gerada, mas nao havia telefone de responsavel configurado para receber alerta.";
  }
  if (normalized === "skipped_disabled") {
    return "A transferencia foi gerada, mas a notificacao de transferencia esta desativada nas configuracoes da IA.";
  }
  if (normalized === "partial_failure") {
    return "Parte dos alertas de transferencia falhou. Revise os telefones dos responsaveis.";
  }
  if (normalized === "failed") {
    return "Os alertas de transferencia falharam. Revise canal e telefones dos responsaveis.";
  }
  return "";
}

function getAiStateDescription(chat: Pick<ChatItem, "aiState" | "isGroup" | "assignedUserName" | "ownerName"> | null | undefined) {
  if (!chat?.aiState) return "IA pronta para respostas automaticas nesta conversa.";
  const updatedByName = String(chat.aiState.updatedByName || "").trim();
  const pausedUntil = toDate(chat.aiState.pausedUntil);
  const isStillPaused = Boolean(pausedUntil && pausedUntil.getTime() > Date.now());
  const lastJobStatus = String(chat.aiState.lastJobStatus || "").trim().toLowerCase();
  const lastJobError = String(chat.aiState.lastJobError || "").trim();
  const lastJobErrorCode = String(chat.aiState.lastJobErrorCode || "").trim().toLowerCase();
  const lastDecisionReason = String(chat.aiState.lastDecisionReason || "").trim().toLowerCase();
  const lastDecisionReasonCode = String(chat.aiState.lastDecisionReasonCode || "").trim().toLowerCase();

  if (chat.aiState.pauseReason === "handoff_requested" && isAiPaused(chat)) {
    return "Pedido encaminhado. Aguardando alguém da equipe assumir a conversa.";
  }

  if (chat.aiState.humanOwnerUserId && isAiPaused(chat)) {
    const ownerName = chat.assignedUserName || chat.ownerName;
    const suffix = isStillPaused && pausedUntil ? ` até ${formatDateTime(pausedUntil)}` : "";
    return `${ownerName ? `Atendimento com ${ownerName}` : "Atendimento humano"}. Respostas da IA pausadas${suffix}.`;
  }

  if (chat.aiState.aiEnabled === false || isStillPaused) {
    const suffix = pausedUntil ? ` ate ${formatDateTime(pausedUntil)}` : "";
    return `Assistente pausado${updatedByName ? ` por ${updatedByName}` : ""}${suffix}.`;
  }

  if (lastJobStatus === "pending" || lastJobStatus === "processing") {
    return "IA reprocessando a ultima mensagem desta conversa.";
  }

  if (lastJobStatus === "retrying") {
    const base = aiErrorStatusMessage(lastJobErrorCode, "retrying");
    const detail =
      (!lastJobErrorCode || lastJobErrorCode === "unknown_error") && lastJobError
        ? ` Detalhe: ${compactAiError(lastJobError)}.`
        : "";
    return `${base}${detail}`;
  }

  if (lastJobStatus === "dead_letter") {
    const base = aiErrorStatusMessage(lastJobErrorCode, "dead_letter");
    const detail =
      (!lastJobErrorCode || lastJobErrorCode === "unknown_error") && lastJobError
        ? ` Detalhe: ${compactAiError(lastJobError)}.`
        : "";
    return `${base}${detail}`;
  }

  if (
    lastJobStatus === "done" &&
    (lastDecisionReason.includes("provider_fallback_contingency") ||
      lastDecisionReasonCode.includes("provider_fallback_contingency"))
  ) {
    return "IA operando em contingencia por falha temporaria do provider. A conversa segue ativa.";
  }

  if (
    lastJobStatus === "done" &&
    (lastDecisionReason.includes("usage_cap_contingency") ||
      lastDecisionReasonCode.includes("usage_cap_contingency"))
  ) {
    return "IA operando em contingencia por limite mensal (uso/custo). Atualize o budget para voltar ao modo completo.";
  }

  const handoffNotifyStatus = normalizeHandoffNotifyStatus(chat.aiState.lastHandoffNotifyStatus);
  if (handoffNotifyStatus === "skipped_no_channel") {
    return "Assistente ativo, mas a ultima escalada nao conseguiu notificar humano por falta de canal WhatsApp ativo.";
  }
  if (handoffNotifyStatus === "skipped_no_recipients") {
    return "Assistente ativo, mas a ultima escalada nao conseguiu notificar humano por falta de telefone de responsavel.";
  }
  if (handoffNotifyStatus === "skipped_disabled") {
    return "Assistente ativo, mas a notificacao de escalada esta desativada nas configuracoes.";
  }
  if (handoffNotifyStatus === "partial_failure" || handoffNotifyStatus === "failed") {
    return "Assistente ativo, mas o ultimo alerta de escalada teve falha de entrega para parte do time.";
  }

  return "IA pronta para respostas automaticas nesta conversa.";
}

function shouldOfferAiRetry(chat: Pick<ChatItem, "aiState" | "isGroup"> | null | undefined) {
  const lastJobStatus = String(chat?.aiState?.lastJobStatus || "").trim().toLowerCase();
  const lastDecision = String(chat?.aiState?.lastDecision || "").trim().toLowerCase();
  return lastJobStatus === "retrying" || lastJobStatus === "dead_letter" || lastDecision === "skip";
}

function getSlaState(chat: ChatItem) {
  const now = Date.now();
  const timing = inboxResponseState(chat, now);
  if (timing.state === "late") return { breached: true, label: "prazo vencido" };
  if (timing.state === "waiting") {
    return { breached: false, label: `${Math.ceil((timing.dueAt - now) / 60000)}m para responder` };
  }
  const label = { group: "grupo", closed: "resolvida", idle: "sem prazo", replied: "em dia" }[timing.state];
  return { breached: false, label };
}

function getConversationResponseState(chat: ChatItem) {
  if (chat.isGroup) {
    return { label: "Grupo", tone: "neutral" as const };
  }
  const clientAt = toDate(chat.lastClientMessageAt);
  const agentAt = toDate(chat.lastAgentMessageAt);

  if (clientAt && (!agentAt || clientAt.getTime() > agentAt.getTime())) {
    return { label: "Precisa de resposta", tone: "success" as const };
  }
  if (agentAt && (!clientAt || agentAt.getTime() >= clientAt.getTime())) {
    return { label: "Aguardando cliente", tone: "neutral" as const };
  }
  return { label: "Nova conversa", tone: "info" as const };
}

type MobileLeadTag = {
  label: string;
  tone: "hot" | "warm" | "cold" | "human" | "reply" | "risk" | "neutral";
};

function normalizeLeadTemperatureLabel(value?: string) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["hot", "quente", "alta", "high"].includes(normalized)) return "Quente";
  if (["warm", "morno", "media", "medium"].includes(normalized)) return "Morno";
  if (["cold", "frio", "baixa", "low"].includes(normalized)) return "Frio";
  return "";
}

function getMobileLeadTags(chat: ChatItem, responseState: ReturnType<typeof getConversationResponseState>, sla: ReturnType<typeof getSlaState>) {
  const tags: MobileLeadTag[] = [];
  const temperature = normalizeLeadTemperatureLabel(chat.leadTemperature || chat.leadHeat);
  const priority = String(chat.leadPriority || chat.priority || "").trim().toLowerCase();
  const nextAction = String(chat.leadNextAction || "").trim().toLowerCase();

  if (chat.aiState?.humanOwnerUserId || nextAction.includes("humano") || nextAction.includes("handoff")) {
    tags.push({ label: "Humano", tone: "human" });
  }

  if (responseState.label === "Precisa de resposta") {
    tags.push({ label: "Responder", tone: "reply" });
  } else if (responseState.label === "Aguardando cliente") {
    tags.push({ label: "Aguardando", tone: "neutral" });
  }

  if (temperature) {
    tags.push({
      label: temperature,
      tone: temperature === "Quente" ? "hot" : temperature === "Morno" ? "warm" : "cold",
    });
  } else if (priority === "high") {
    tags.push({ label: "Urgente", tone: "risk" });
  }

  if (sla.breached) {
    tags.push({ label: "Atrasado", tone: "risk" });
  }

  return tags.slice(0, 3);
}

function MobileLeadTagPill({ tag }: { tag: MobileLeadTag }) {
  const toneClass = {
    hot: "bg-[#ffe1df] text-[#b42318]",
    warm: "bg-[#fff3c4] text-[#a15c07]",
    cold: "bg-[#dbeafe] text-[#1d4ed8]",
    human: "bg-[#ede9fe] text-[#6d28d9]",
    reply: "bg-[#d9fdd3] text-[#147d45]",
    risk: "bg-[#ffe4c7] text-[#c2410c]",
    neutral: "bg-[#eef2f6] text-[#54656f]",
  }[tag.tone];

  return (
    <span className={cn("inbox-mobile-lead-tag inline-flex h-5 max-w-[6.8rem] items-center rounded-full px-2 text-[10px] font-bold leading-none", toneClass)}>
      <span className="truncate">{tag.label}</span>
    </span>
  );
}

function InboxHero({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-success)_20%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-success)_10%,var(--cliente-card)),var(--cliente-card)_58%,color-mix(in_srgb,var(--cliente-primary)_7%,var(--cliente-card)))] shadow-[var(--cliente-shadow-soft)]">
      <div className="grid gap-3 p-3.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:px-4 lg:py-3">
        <div className="min-w-0">
          <h1 className="max-w-4xl text-xl font-extrabold leading-tight text-[var(--cliente-card-text)]">
            {title}
          </h1>
          <p className="mt-1 max-w-2xl truncate text-xs leading-5 text-[var(--cliente-card-text-soft)]">
            {subtitle}
          </p>
        </div>
        {action ? <div className="flex flex-wrap justify-start gap-2 lg:justify-end">{action}</div> : null}
      </div>
    </section>
  );
}

function InboxMetricCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Bot;
  tone: "success" | "warning" | "danger" | "info" | "ai";
}) {
  const toneClass = {
    success: "border-[color:color-mix(in_srgb,var(--cliente-success)_18%,transparent)] bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]",
    warning: "border-[color:color-mix(in_srgb,var(--cliente-warning)_18%,transparent)] bg-[var(--cliente-warning-soft)] text-[var(--cliente-warning)]",
    danger: "border-[color:color-mix(in_srgb,var(--cliente-danger)_18%,transparent)] bg-[var(--cliente-danger-soft)] text-[var(--cliente-danger)]",
    info: "border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,transparent)] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]",
    ai: "border-[color:color-mix(in_srgb,var(--cliente-ai)_18%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]",
  }[tone];

  return (
    <PanelCard className="min-h-[122px] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-black uppercase text-[var(--cliente-card-text-soft)]">{label}</p>
          <p className="mt-3 text-2xl font-black text-[var(--cliente-card-text)]">{value}</p>
          <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">{detail}</p>
        </div>
        <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[15px] border ${toneClass}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
    </PanelCard>
  );
}

function ConversationListItem({
  chat,
  active,
  onSelect,
  showAccount,
}: {
  chat: ChatItem;
  active: boolean;
  onSelect: () => void;
  showAccount: boolean;
}) {
  const sla = getSlaState(chat);
  const responseState = getConversationResponseState(chat);
  const mobileLeadTags = getMobileLeadTags(chat, responseState, sla);
  const unreadCount = inboxUnreadCount(chat.unreadCount);
  const identity = { channel: chat.channel, label: chat.channelDisplayName, phone: chat.channelPhoneNumber };
  const account = showAccount ? formatChannelAccount(identity) : "";

  return (
    <button
      type="button"
      data-inbox-chat={chat.id}
      aria-current={active ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "inbox-conversation-card inbox-whatsapp-row w-full min-w-0 text-left transition",
        active && "inbox-whatsapp-row-active",
        chat.channel === "instagram" && channelStyles.instagramRow,
        chat.channel === "instagram" && active && channelStyles.instagramActive
      )}
    >
      <div className="flex items-start gap-2.5">
        <div className="relative shrink-0">
          <ContactAvatar name={chat.contactName} phone={chat.contactPhone} photoUrl={chat.contactPhotoUrl} size="sm" />
          <ConversationChannelMark {...identity} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <span className={cn("truncate text-sm text-[var(--cliente-card-text)]", unreadCount ? "font-bold" : "font-semibold")}>
              {whatsAppConversationName(chat)}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--cliente-card-text-soft)] tabular-nums" title={formatRelative(chat.lastMessageTime)}>
              {formatTime(chat.lastMessageTime)}
            </span>
          </div>
          <div className="mt-1 flex min-w-0 items-start justify-between gap-2">
            <span className={cn(styles.conversationPreview, "line-clamp-2 min-w-0 text-[var(--cliente-card-text-muted)]")}>{getMessagePreview(chat)}</span>
            {unreadCount > 0 && (
              <span role="img" aria-label={`${unreadCount} ${unreadCount === 1 ? "mensagem não lida" : "mensagens não lidas"}`} className={styles.unreadMarker}>
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </div>
          <div className={styles.conversationMeta}>
            {account && <span aria-hidden="true" className="truncate" title={account}>{account}</span>}
            <StateBadge label={responseState.label} tone={responseState.tone} />
            {sla.breached && <StateBadge label={sla.label} tone="danger" />}
            {chat.priority === "high" && !sla.breached && <StateBadge label="Prioridade alta" tone="warning" />}
            <span className={styles.owner} title={chat.assignedUserName || chat.ownerName || "Sem responsável"}>
              {chat.assignedUserName || chat.ownerName || "Sem responsável"}
            </span>
          </div>
          {mobileLeadTags.length > 0 && (
            <div className="inbox-mobile-lead-tags mt-1.5 hidden min-w-0 items-center gap-1.5 overflow-hidden">
              {mobileLeadTags.map(tag => <MobileLeadTagPill key={`${tag.tone}-${tag.label}`} tag={tag} />)}
            </div>
          )}
        </div>
      </div>
    </button>
  );
}

function buildMessageMediaUrl(message: MessageItem) {
  return String(message.mediaUrl || "").trim();
}

function useProtectedMessageMedia(message: MessageItem) {
  const protectedUrl = buildMessageMediaUrl(message);
  const [resolved, setResolved] = useState({ source: "", url: "", contentType: "", failed: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let blobUrl = "";
    let authTimer: ReturnType<typeof setTimeout> | undefined;
    const load = async (authAttempt = 0): Promise<void> => {
      if (!protectedUrl || controller.signal.aborted) return;
      if (!auth.currentUser && authAttempt < 8) {
        authTimer = setTimeout(() => void load(authAttempt + 1), 350);
        return;
      }
      try {
        const blob = await readInboxMedia((signal) => authedFetch(protectedUrl, { signal }), controller.signal);
        if (controller.signal.aborted) return;
        blobUrl = URL.createObjectURL(blob);
        setResolved({ source: protectedUrl, url: blobUrl, contentType: blob.type, failed: false });
      } catch {
        if (!controller.signal.aborted) setResolved({ source: protectedUrl, url: "", contentType: "", failed: true });
      }
    };
    setResolved({ source: protectedUrl, url: "", contentType: "", failed: false });
    void load();
    return () => {
      controller.abort();
      clearTimeout(authTimer);
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [protectedUrl, attempt]);
  const current = resolved.source === protectedUrl ? resolved : { url: "", contentType: "", failed: false };
  return { protectedUrl, mediaUrl: current.url, mediaContentType: current.contentType,
    isLoading: Boolean(protectedUrl) && !current.url && !current.failed, failed: current.failed,
    retry: () => setAttempt((value) => value + 1) };
}

function getMessageMediaUnavailableReason(message: MessageItem) {
  const explicitReason = String(message.mediaUnavailableReason || "").trim();
  if (explicitReason) return explicitReason;

  const type = String(message.type || "text").toLowerCase();
  if (!buildMessageMediaUrl(message)) {
    if (type === "image") return "Imagem protegida indisponivel no momento.";
    if (type === "audio") return "Audio protegido indisponivel no momento.";
    if (type === "document") return "Documento protegido indisponivel no momento.";
    if (type === "video") return "Video protegido indisponivel no momento.";
  }

  return "Midia indisponivel com seguranca para esta mensagem.";
}

function MessageMediaFallback({
  type,
  reason,
}: {
  type: string;
  reason: string;
}) {
  const label =
    type === "image"
      ? "Imagem indisponivel"
      : type === "audio"
        ? "Audio indisponivel"
        : type === "document"
          ? "Documento indisponivel"
          : "Midia indisponivel";

  return (
    <div className="mt-3 rounded-[22px] border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 text-[var(--cliente-card-text-soft)]">
      <div className="flex items-start gap-3">
        <div className="rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-warning)_28%,transparent)] bg-[color:color-mix(in_srgb,var(--cliente-warning)_14%,transparent)] p-2 text-[var(--cliente-warning)]">
          <AlertCircle className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{label}</p>
          <p className="mt-1 text-sm leading-6 text-[var(--cliente-card-text-soft)]">{reason}</p>
        </div>
      </div>
    </div>
  );
}

function safeUploadExtension(filename: string) {
  return String(filename || "").toLowerCase().match(/\.([a-z0-9]{1,8})$/)?.[1] || "bin";
}

function ImageAttachment({ message }: { message: MessageItem }) {
  const [imageFailed, setImageFailed] = useState(false);
  const resolved = useProtectedMessageMedia(message);
  const mediaUrl = resolved.mediaUrl;
  const unavailableReason = getMessageMediaUnavailableReason(message);

  useEffect(() => {
    setImageFailed(false);
  }, [mediaUrl]);

  if (message.mediaStatus === "missing" || imageFailed || resolved.failed) {
    return (
      <div><MessageMediaFallback
        type="image"
        reason={imageFailed || resolved.failed ? "Nao foi possivel carregar a imagem protegida." : unavailableReason}
      />{message.mediaUrl ? <button type="button" onClick={() => { setImageFailed(false); resolved.retry(); }} className="mt-2 text-xs font-semibold text-[var(--cliente-primary)]">Tentar abrir imagem novamente</button> : null}</div>
    );
  }

  if (!mediaUrl) {
    return <div className="mt-3 flex h-36 items-center justify-center rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-xs text-[var(--cliente-card-text-soft)]"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Carregando imagem segura...</div>;
  }

  return (
    <div className="mt-3 overflow-hidden rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]">
      <MessageImagePreview src={mediaUrl} name={message.mediaName} onError={() => setImageFailed(true)} />
    </div>
  );
}

function AudioAttachment({ message, transcriptInitiallyOpen }: { message: MessageItem; transcriptInitiallyOpen?: boolean }) {
  const [audioFailed, setAudioFailed] = useState(false);
  const resolved = useProtectedMessageMedia(message);
  const mediaUrl = resolved.mediaUrl;
  const unavailableReason = getMessageMediaUnavailableReason(message);
  const transcript = message.audioTranscript;
  const caption = transcript?.status === "ready" && transcript.source === "assistant_audio" && transcript.text === message.text?.trim()
    ? "" : getMediaCaption("audio", message.text);

  useEffect(() => {
    setAudioFailed(false);
  }, [message.id, message.mediaDuration, mediaUrl]);

  const playbackFailed = audioFailed || resolved.failed;
  return (
    <div className="space-y-1 py-0.5">
      {message.mediaStatus === "missing" || playbackFailed ? (
        <div className="py-1 text-sm">
          <p>{playbackFailed ? "Não foi possível carregar o áudio." : unavailableReason}</p>
          {message.mediaUrl && <button type="button" onClick={() => { setAudioFailed(false); resolved.retry(); }}
            className="min-h-11 text-xs font-semibold text-[var(--cliente-primary)]">Tentar carregar áudio novamente</button>}
        </div>
      ) : mediaUrl ? (
        <VoiceMessagePlayer src={mediaUrl} initialDuration={message.mediaDuration} onError={() => setAudioFailed(true)} />
      ) : (
        <div className="flex min-h-11 items-center gap-2 text-xs text-current opacity-70">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando áudio…
        </div>
      )}
      {caption && <p className="whitespace-pre-wrap break-words text-sm leading-6">{caption}</p>}
      {transcript?.status === "ready" && (
        <details open={transcriptInitiallyOpen || undefined} className="text-xs text-[var(--cliente-card-text-muted)]">
          <summary className="min-h-11 cursor-pointer py-3">Ver transcrição</summary>
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-[var(--cliente-card-text)]">{transcript.text}</p>
        </details>
      )}
      {transcript?.status === "unavailable" && <p className="text-xs text-[var(--cliente-card-text-muted)]">Transcrição indisponível.</p>}
    </div>
  );
}

function VideoAttachment({ message }: { message: MessageItem }) {
  const [videoFailed, setVideoFailed] = useState(false);
  const resolved = useProtectedMessageMedia(message);
  const mediaUrl = resolved.mediaUrl;
  const unavailableReason = getMessageMediaUnavailableReason(message);

  useEffect(() => {
    setVideoFailed(false);
  }, [mediaUrl]);

  if (message.mediaStatus === "missing" || videoFailed || resolved.failed) {
    return (
      <MessageMediaFallback
        type="video"
        reason={videoFailed || resolved.failed ? "Nao foi possivel carregar o video protegido." : unavailableReason}
      />
    );
  }

  if (!mediaUrl) {
    return <div className="mt-3 flex h-40 items-center justify-center rounded-[22px] border border-[var(--cliente-border)] bg-black/90 text-xs text-white/80"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Preparando video seguro...</div>;
  }

  return (
    <div className="mt-3 overflow-hidden rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]">
      <video
        src={mediaUrl}
        controls
        preload="metadata"
        className="max-h-[420px] w-full bg-black object-contain"
        onError={() => setVideoFailed(true)}
      />
    </div>
  );
}

function DocumentAttachment({ message }: { message: MessageItem }) {
  const resolved = useProtectedMessageMedia(message);
  const mediaUrl = resolved.mediaUrl;


  if (message.mediaStatus === "missing" || resolved.failed) {
    return <MessageMediaFallback type="document" reason={getMessageMediaUnavailableReason(message)} />;
  }

  const metaLine = [formatMimeType(message.mediaMimeType), formatFileSize(message.mediaSize)].filter(Boolean).join(" / ");

  return (
    <div className="mt-3 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
      <div className="flex items-start gap-3">
        <div className="rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-primary)_28%,transparent)] bg-[color:color-mix(in_srgb,var(--cliente-primary)_14%,transparent)] p-2 text-[var(--cliente-primary)]">
          <FileText className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--cliente-card-text)]">
            {message.mediaName || "Documento protegido"}
          </p>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{metaLine || "Arquivo seguro para abertura"}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <a
          href={mediaUrl || undefined}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-muted)]"
        >
          <ExternalLink className="h-4 w-4" />
          Abrir com seguranca
        </a>
        <a
          href={mediaUrl || undefined}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text)] transition hover:bg-[var(--cliente-surface-muted)]"
          download={message.mediaName || "documento"}
        >
          <Download className="h-4 w-4" />
          Baixar
        </a>
      </div>
      {!mediaUrl ? <p className="mt-3 inline-flex items-center gap-2 text-xs text-[var(--cliente-card-text-soft)]"><Loader2 className="h-4 w-4 animate-spin" />Preparando documento seguro...</p> : null}
    </div>
  );
}

function TemplateHeaderPreview({ message }: { message: MessageItem }) {
  const media = message.templateHeaderMedia;
  const link = String(media?.link || "").trim();
  const type = String(media?.type || "").toLowerCase();
  if (!media || !link) return null;

  if (type === "image") {
    return (
      <a href={link} target="_blank" rel="noreferrer" className="mb-2 block overflow-hidden rounded-xl border border-black/10 bg-black/5">
        <span className="relative block h-56 w-full">
          <NextImage src={link} alt="" fill unoptimized className="object-cover" sizes="(max-width: 768px) 80vw, 360px" />
        </span>
      </a>
    );
  }

  if (type === "video") {
    return (
      <video controls src={link} className="mb-2 max-h-64 w-full rounded-xl border border-black/10 bg-black" preload="metadata" />
    );
  }

  if (type === "document") {
    return (
      <a
        href={link}
        target="_blank"
        rel="noreferrer"
        className="mb-2 flex items-center gap-3 rounded-xl border border-black/10 bg-black/5 px-3 py-2 text-sm font-bold"
      >
        <FileText className="h-4 w-4" />
        {media.filename || "Documento do template"}
      </a>
    );
  }

  return null;
}

function MessageBubble({
  message,
  chatId,
  channel,
  latestOutgoing,
  replied,
  onReply,
  onCopy,
  onReact,
  onRetryOutbound,
  retrying,
  canOperate,
  transcriptInitiallyOpen,
}: {
  message: MessageItem;
  chatId: string;
  channel?: string;
  latestOutgoing?: boolean;
  replied?: MessageItem | null;
  onReply?: () => void;
  onCopy?: () => void;
  onReact?: (emoji: string) => void;
  onRetryOutbound?: (confirmedNotDelivered: boolean) => void;
  retrying?: boolean;
  canOperate?: boolean;
  transcriptInitiallyOpen?: boolean;
}) {
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const mobileActionsButton = useRef<HTMLButtonElement>(null);
  const [aiSummaryExpanded, setAiSummaryExpanded] = useState(false);
  const isAgent = message.sender === "agent";
  const isSystem = message.sender === "system";
  const type = String(message.type || "text").toLowerCase();
  const outboundStatus = String(message.deliveryStatus || message.status || "").toLowerCase();
  const preview = getMessagePreview(message);
  const shouldRenderText =
    type !== "audio" && (!["image", "document", "video"].includes(type) || !isGeneratedMediaPlaceholder(type, preview));
  const reactions = normalizeReactionMap(message.reactions);
  const reactionEntries = Object.entries(reactions).filter(([, users]) => users.length > 0);

  const mediaLabel = type === "template" ? "Template" : null;
  const MediaIcon =
    type === "template" ? Receipt : null;

  if (isSystem) {
    return (
      <div className="flex justify-center px-3 py-1">
        <div className="max-w-[88%] rounded-full bg-white/80 px-3 py-1 text-center text-[11px] font-semibold text-[#667781] shadow-[0_1px_0.5px_rgba(11,20,26,0.08)]">
          {preview}
        </div>
      </div>
    );
  }

  function closeMessageActions(restoreFocus = false) {
    setMobileActionsOpen(false);
    setReactionPickerOpen(false);
    if (restoreFocus) mobileActionsButton.current?.focus({ preventScroll: true });
  }

  return (
    <div className={cn("group flex items-end gap-1.5 sm:gap-2", isAgent ? "justify-end" : "justify-start")} onKeyDown={event => {
      if (event.key === "Escape" && mobileActionsOpen) {
        event.stopPropagation();
        closeMessageActions(true);
      }
    }}>
      {canOperate && <button
        type="button"
        ref={mobileActionsButton}
        className={cn(styles.mobileMessageActionsButton, isAgent ? "order-first" : "order-last")}
        aria-label="Ações da mensagem"
        aria-expanded={mobileActionsOpen}
        onClick={() => mobileActionsOpen ? closeMessageActions() : setMobileActionsOpen(true)}
      ><Ellipsis size={17} aria-hidden="true" /></button>}
      <div className={cn("relative flex min-w-0 max-w-[92%] flex-col sm:max-w-[84%] xl:max-w-[74%] 2xl:max-w-[70%]", type === "audio" && "w-[320px]", type === "image" && "w-[360px]", isAgent ? "items-end" : "items-start")}>
        {canOperate ? (
          <div
            className={cn(
              "relative z-20 mb-1 items-center gap-1 self-end opacity-100 transition sm:absolute sm:top-0 sm:mb-0 sm:flex sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100",
              mobileActionsOpen ? "flex" : "hidden",
              isAgent ? "sm:right-full sm:mr-1.5" : "sm:left-full sm:ml-1.5"
            )}
          >
            <div className={styles.reactionTrigger}>
              <button
                type="button"
                onClick={() => setReactionPickerOpen((current) => !current)}
                className={styles.messageAction}
                aria-label="Reagir à mensagem"
              >
                <SmilePlus className="h-4 w-4" />
              </button>
              {reactionPickerOpen ? (
                <div
                  className={cn(
                    styles.reactionPalette,
                    isAgent ? "sm:right-0" : "sm:left-0"
                  )}
                >
                  {QUICK_REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => {
                        onReact?.(emoji);
                        closeMessageActions(mobileActionsOpen);
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-lg hover:bg-[var(--cliente-surface-hover)]"
                      aria-label={`Reagir com ${emoji}`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => { onReply?.(); closeMessageActions(); }}
              className={styles.messageAction}
              aria-label="Responder mensagem"
            >
              <Reply className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => { onCopy?.(); closeMessageActions(mobileActionsOpen); }}
              className={styles.messageAction}
              aria-label="Copiar mensagem"
            >
              <Copy className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        <div
          data-message-type={type}
          className={cn(
            "min-w-0 max-w-full border px-3.5 py-2.5 text-sm shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]",
            ["audio", "image"].includes(type) && "w-full",
            isAgent
              ? "inbox-message-out rounded-[18px] rounded-br-[5px]"
              : "inbox-message-in rounded-[18px] rounded-bl-[5px]"
          )}
        >
          {message.participantName || message.participantJid ? <p className="inbox-message-actor mb-1 text-xs font-bold text-[#128C7E]">{getMessageActorLabel(message)}</p> : null}
          {message.instagramContext ? <InstagramStoryPreview key={message.id} context={message.instagramContext} chatId={chatId} messageId={message.id} repliedText={replied ? getReplyPreviewLabel(replied) : undefined} /> : null}
          {(mediaLabel && MediaIcon) || replied ? (
            <div className="mb-2 space-y-2">
              {replied && !message.instagramContext ? (
                <div className="inbox-quoted-message rounded-xl border-l-4 border-[#25D366] bg-black/5 px-3 py-2">
                  <p className="inbox-message-actor text-[11px] font-bold text-[#128C7E]">{getMessageActorLabel(replied)}</p>
                  <p className="mt-0.5 line-clamp-2 text-xs leading-4 text-current opacity-65">{getReplyPreviewLabel(replied)}</p>
                </div>
              ) : null}
              {mediaLabel && MediaIcon ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/5 px-2 py-1 text-[11px] font-semibold text-current opacity-65">
                  <MediaIcon className="h-3.5 w-3.5" />
                  {mediaLabel}
                </span>
              ) : null}
            </div>
          ) : null}
          {type === "image" ? <ImageAttachment message={message} /> : null}
          {type === "video" ? <VideoAttachment message={message} /> : null}
          {type === "audio" ? <AudioAttachment message={message} transcriptInitiallyOpen={transcriptInitiallyOpen} /> : null}
          {type === "document" ? <DocumentAttachment message={message} /> : null}
          {type === "template" ? <TemplateHeaderPreview message={message} /> : null}
          {message.aiMultimodalSummary ? (
            <div className="mt-3 flex gap-2 rounded-2xl border border-violet-100 bg-violet-50/80 px-3 py-2 text-xs leading-5 text-violet-950">
              <Bot className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
              <div className="min-w-0">
                <p className={cn(!aiSummaryExpanded && "line-clamp-4 sm:line-clamp-none")}>
                  <span className="font-semibold">Leitura da Cyprian:</span> {message.aiMultimodalSummary}
                </p>
                <button
                  type="button"
                  onClick={() => setAiSummaryExpanded((current) => !current)}
                  className="mt-1 text-[11px] font-bold text-violet-700 sm:hidden"
                  aria-expanded={aiSummaryExpanded}
                >
                  {aiSummaryExpanded ? "Mostrar menos" : "Ver transcricao"}
                </button>
              </div>
            </div>
          ) : null}
          {shouldRenderText ? (
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-current">
              {getMediaCaption(type, preview)}
            </p>
          ) : null}
          {isAgent && outboundStatus === "failed" && message.deliveryError ? (
            <p className="inbox-delivery-failure mt-2 text-xs text-[var(--cliente-danger)]">Falha de entrega: {humanizeDeliveryError(message.deliveryError)}</p>
          ) : null}
          {isAgent && outboundStatus === "confirmation_pending" ? (
            <p className="inbox-delivery-notice mt-2 text-xs text-amber-700">Confirmando entrega. A Cyprian nao reenviara automaticamente para evitar duplicidade.</p>
          ) : null}
          {canOperate && onRetryOutbound && isAgent && message.outboundJobId && ["failed", "confirmation_pending"].includes(outboundStatus) ? (
            <button
              type="button"
              disabled={retrying}
              onClick={() => onRetryOutbound?.(outboundStatus === "confirmation_pending")}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-current/20 px-2 py-1 text-xs font-semibold disabled:opacity-50"
            >
              {retrying ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
              {message.deliveryErrorCode === "APPOINTMENT_NOTICE_CHANGED" ? "Rever aviso"
                : outboundStatus === "confirmation_pending" ? "Confirmar e reenviar" : "Tentar novamente"}
            </button>
          ) : null}
          <div className="inbox-message-meta mt-1.5 flex items-center justify-end gap-1.5 text-[10px] text-current opacity-55">
            <span>{formatTime(message.createdAt)}</span>
            {isAgent ? <MessageDeliveryStatus channel={channel} status={outboundStatus} latest={latestOutgoing} /> : null}
          </div>
        </div>
        {reactionEntries.length ? (
          <div
            className={cn(
              "-mt-1 flex flex-wrap gap-1 rounded-full border border-[var(--cliente-border)] bg-white px-1.5 py-0.5 text-xs shadow-sm",
              isAgent ? "mr-2" : "ml-2"
            )}
          >
            {reactionEntries.map(([emoji, users]) => (
              <span key={emoji} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5">
                <span>{emoji}</span>
                {users.length > 1 ? <span className="text-[10px] font-semibold text-[#667781]">{users.length}</span> : null}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NoteCard({
  title,
  subtitle,
  notes,
  emptyLabel,
}: {
  title: string;
  subtitle: string;
  notes: Array<ChatNote | LeadNote>;
  emptyLabel: string;
}) {
  return (
    <PanelCard className="p-4">
      <div className="flex items-center justify-between gap-3">
        <CardTitle title={title} subtitle={subtitle} />
        <StateBadge label={`${notes.length}`} tone="neutral" />
      </div>

      <div className="mt-4 space-y-3">
        {notes.length === 0 ? (
          <p className="text-sm text-[var(--cliente-card-text-soft)]">{emptyLabel}</p>
        ) : (
          notes.slice(0, 6).map((note) => (
            <div key={note.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
              <p className="text-sm leading-6 text-[var(--cliente-card-text)]">{note.text || "-"}</p>
              <div className="mt-2 flex items-center justify-between gap-3 text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
                <span>{note.authorName || "Time CYPRIAN"}</span>
                <span>{formatDateTime(note.createdAt)}</span>
              </div>
            </div>
          ))
        )}
      </div>
    </PanelCard>
  );
}

function CommercialMetric({
  label,
  value,
  icon: Icon,
  hint,
}: {
  label: string;
  value: string;
  icon: typeof FileText;
  hint: string;
}) {
  return (
    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">{label}</p>
          <p className="mt-2 text-base font-semibold text-[var(--cliente-card-text)]">{value}</p>
          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{hint}</p>
        </div>
        <div className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-2 text-[var(--cliente-card-text-muted)]">
          <Icon className="h-4 w-4" />
        </div>
      </div>
    </div>
  );
}

type OpportunityChoices = {
  current: { expectedLeadId: string | null; expectedRouteVersion: number; expectedCaseVersion: number };
  options: Array<{ id: string; title: string }>;
};

function ConversationOpportunitySwitch({ tenantId, chatId, unlinked, onChange }: {
  tenantId: string; chatId: string; unlinked: boolean; onChange: () => Promise<void>;
}) {
  const [choices, setChoices] = useState<OpportunityChoices | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const attempt = useRef<{ intent: string; switchId: string } | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/commercial-opportunity`;

  async function showChoices() {
    setBusy(true);
    setMessage("");
    try {
      const { response, payload } = await fetchInboxJson<OpportunityChoices & { error?: string }>((signal) => authedFetch(endpoint, { signal }));
      if (!mounted.current) return;
      if (!response.ok) {
        setMessage(payload.error || "Não foi possível consultar as oportunidades deste cliente.");
        return;
      }
      setChoices(payload);
      setSelected("");
      attempt.current = null;
    } catch {
      if (mounted.current) setMessage("Não foi possível consultar as oportunidades deste cliente.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function confirmSwitch(target: string | null, createTitle?: string) {
    if (!choices || target === "" || busy) return;
    setBusy(true);
    setMessage("");
    const intent = JSON.stringify([target, createTitle]);
    if (attempt.current?.intent !== intent) attempt.current = { intent, switchId: crypto.randomUUID() };
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string }>((signal) => authedFetch(endpoint, {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...choices.current, targetLeadId: target, createTitle, switchId: attempt.current?.switchId }),
      }));
      if (!mounted.current) return;
      if (!response.ok) {
        setMessage(payload.error || "Não foi possível confirmar a troca de oportunidade.");
        if (response.status === 409) {
          setChoices(null);
          await onChange();
        }
        return;
      }
      if (createTitle) {
        setNewTitle("");
        await showChoices();
        if (mounted.current) setMessage("Oportunidade criada. Selecione-a para vincular ao atendimento.");
        return;
      }
      setChoices(null);
      setMessage(target ? "Oportunidade vinculada. As próximas mensagens serão registradas nela."
        : "A conversa continua com a equipe. A oportunidade anterior pode ser arquivada no CRM.");
      await onChange();
    } catch {
      if (mounted.current) setMessage("A troca está sem confirmação. Você pode tentar novamente ou atualizar a conversa.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return <div className="mt-3">
    {!choices ? <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void showChoices()}>
      {busy ? "Carregando…" : unlinked ? "Vincular uma oportunidade" : "Trocar oportunidade"}
    </button> : <div className="space-y-2">
      {choices.options.length ? <>
        <label>Outra oportunidade<select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
          <option value="">Selecione uma oportunidade</option>
          {choices.options.map(option => <option key={option.id} value={option.id}>{option.title}</option>)}
        </select></label>
        <p className={styles.hint}>As próximas mensagens ficam vinculadas à oportunidade escolhida. O atendimento continua com a equipe.</p>
        <button type="button" className={styles.secondaryButton} onClick={() => void confirmSwitch(selected)} disabled={!selected || busy}>
          {busy ? "Vinculando…" : "Vincular oportunidade"}
        </button>
      </> : <p className={styles.hint}>As oportunidades cadastradas ou recuperadas para este cliente aparecem aqui.</p>}
      {choices.current.expectedLeadId ? <button className={styles.secondaryButton} type="button" disabled={busy}
        onClick={() => {
          if (window.confirm("Manter a conversa com a equipe e desvincular esta oportunidade?")) void confirmSwitch(null);
        }}>Manter conversa sem oportunidade</button> : null}
      {choices.current.expectedLeadId === null ? <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        if (newTitle.trim()) void confirmSwitch(null, newTitle.trim());
      }}>
        <label>Nova oportunidade<input value={newTitle} onChange={event => setNewTitle(event.target.value)} maxLength={180} disabled={busy} /></label>
        <button className={styles.secondaryButton} type="submit" disabled={!newTitle.trim() || busy}>Criar oportunidade</button>
      </form> : null}
      <button className={`${styles.textButton} ml-2`} type="button" disabled={busy} onClick={() => { setChoices(null); setMessage(""); }}>Fechar</button>
    </div>}
    {message ? <p className={`${styles.hint} mt-2`} role="status">{message}</p> : null}
  </div>;
}

function InboxTemplateComposer({ tenantId, userId, chatId, channelId, contact, disabled, offline, settingsHref, attempts, onQueued }: {
  tenantId: string;
  userId: string;
  chatId: string;
  channelId?: string | null;
  contact: string;
  disabled: boolean;
  offline: boolean;
  settingsHref?: string | null;
  attempts: Map<string, string>;
  onQueued: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pendingSend = useRef(false);
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<WhatsAppReviewTemplate[] | "error" | null>(null);
  const [choice, setChoice] = useState("");
  const [values, setValues] = useState<string[]>([]);
  const [manual, setManual] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [queued, setQueued] = useState(false);

  useEffect(() => {
    if (!open || results !== null) return;
    const controller = new AbortController();
    const query = channelId ? "?channelId=" + encodeURIComponent(channelId) : "";
    void fetchInboxJson<{ templates?: WhatsAppReviewTemplate[]; channel?: { id?: string } }>(signal => authedFetch(
      "/api/tenant/" + encodeURIComponent(tenantId) + "/whatsapp-templates" + query, { signal: AbortSignal.any([signal, controller.signal]) }
    )).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      setResults(response.ok && (!channelId || payload.channel?.id === channelId) && Array.isArray(payload.templates)
        ? payload.templates.filter(row => row.status === "approved" && row.name && row.language && Array.isArray(row.components))
        : "error");
    }).catch(() => { if (!controller.signal.aborted) setResults("error"); });
    return () => controller.abort();
  }, [open, results, channelId, tenantId]);

  const selected = Array.isArray(results) ? results[Number(choice) - 1] : undefined;
  const { fields, unsupported, preview } = reviewWhatsAppTemplate(selected, values);
  const ready = selected && !unsupported && fields.every(value => value.trim());

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || offline || pendingSend.current || queued || (!manual && !ready)) return;
    const form = new FormData(event.currentTarget);
    const template = selected && !manual
      ? { templateName: selected.name, languageCode: selected.language, bodyParams: fields.map(value => value.trim()) }
      : { templateName: String(form.get("name") || "").trim(), languageCode: String(form.get("language") || "").trim(),
          bodyParams: parseWhatsAppTemplateParams(String(form.get("params") || "")) };
    const key = JSON.stringify([tenantId, userId, chatId, template]);
    const id = attempts.get(key) || crypto.randomUUID();
    attempts.set(key, id);
    pendingSend.current = true;
    setSending(true);
    setError("");
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string }>(signal => authedFetch(
        "/api/tenant/" + encodeURIComponent(tenantId) + "/chats/" + encodeURIComponent(chatId) + "/send-template", {
          signal, method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...template, clientRequestId: id }),
        }));
      if (!response.ok) { setError(payload.error || "Não foi possível colocar o modelo na fila."); return; }
      attempts.delete(key);
      setQueued(true);
      onQueued();
    } catch {
      setError("Envio sem confirmação. Tente novamente com os mesmos dados para evitar duplicidade.");
    } finally {
      pendingSend.current = false;
      setSending(false);
    }
  }

  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <p>Janela de 24 h encerrada. Use um modelo aprovado.</p>
      <button type="button" disabled={disabled || offline} className={cn(styles.secondaryButton, "!min-h-11")} onClick={() => {
        if (queued) { setChoice(""); setValues([]); setManual(false); }
        setQueued(false); setError(""); dialog.current?.showModal(); setOpen(true);
      }}>Escolher modelo</button>
    </div>
    <dialog ref={dialog} aria-labelledby="inbox-template-title" onClose={() => setOpen(false)}
      onCancel={event => { if (pendingSend.current) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%_-_1rem)] max-w-md overflow-auto rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 text-[var(--cliente-text)] backdrop:bg-black/40">
      <h2 id="inbox-template-title" className="text-lg font-semibold">Retomar pelo WhatsApp</h2>
      <p className="mb-3 break-words text-sm">Para {contact}</p>
      {queued ? <p role="status">Modelo na fila de envio. Acompanhe a entrega na conversa.</p> :
      <form onSubmit={send} className={styles.connectForm}>
        {results === null && <p role="status">Buscando modelos aprovados…</p>}
        {results === "error" && <div className="space-y-2 text-sm">
          <p role="status">A lista de modelos do canal está indisponível.</p>
          <button type="button" disabled={sending || offline} className={styles.secondaryButton} onClick={() => { setManual(false); setResults(null); }}>Tentar novamente</button>{" "}
          <button type="button" disabled={sending} className={styles.secondaryButton} onClick={() => setManual(!manual)}>Já conheço o modelo</button>
        </div>}
        {Array.isArray(results) && (results.length ? <label className="min-w-0">Modelo aprovado<select value={choice}
          disabled={sending} onChange={event => { setChoice(event.target.value); setValues([]); setError(""); }}>
          <option value="">Selecione</option>{results.map((row, index) => <option key={row.name + row.language} value={index + 1}>{row.name.replaceAll("_", " ")} · {row.language}</option>)}
        </select></label> : <p role="status">Este canal ainda não tem modelos aprovados.</p>)}
        {settingsHref && (results === "error" || Array.isArray(results) && !results.length) && <Link href={settingsHref} className="underline">Revisar canal</Link>}
        <a href="https://business.facebook.com/wa/manage/message-templates/" target="_blank" rel="noreferrer" className="text-sm underline">Gerenciar modelos na Meta</a>
        {unsupported && <p role="status">Escolha um modelo simples, sem mídia ou campos extras.</p>}
        {selected && !unsupported && <>
          {fields.map((value, index) => <label key={index}>Campo {index + 1}<input value={value} maxLength={4096} disabled={sending}
            onChange={event => { const next = [...fields]; next[index] = event.target.value; setValues(next); }} /></label>)}
          <div className="whitespace-pre-wrap break-words rounded-lg bg-[var(--cliente-surface-muted)] p-3 text-sm">
            <strong>Prévia da mensagem</strong>
            <p>{preview}</p>
          </div>
        </>}
        {manual && <fieldset disabled={sending} className="grid gap-2">
          <label>Nome do modelo<input name="name" required pattern="[a-z0-9_]+" maxLength={512} /></label>
          <label>Idioma<input name="language" defaultValue="pt_BR" maxLength={8} required /></label>
          <label>Campos do modelo<input name="params" placeholder="Separe os campos por vírgula" /></label>
        </fieldset>}
        {error && <p role="alert" className="text-sm">{error}</p>}
        <button type="submit" className={styles.primaryButton} disabled={sending || disabled || offline || (!ready && !manual)}>{sending ? "Enviando…" : "Enviar modelo"}</button>
      </form>}
      <button type="button" className={styles.secondaryButton} disabled={sending} onClick={() => dialog.current?.close()}>Voltar à conversa</button>
    </dialog>
  </>;
}

export default function ClienteInboxPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const { profile } = useClientePersonalProfile();
  const { experienceMode, setExperienceMode } = useClienteShell();
  const searchParams = useSearchParams();
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const threadTitleRef = useRef<HTMLHeadingElement>(null);
  const conversationWorkspaceRef = useRef<HTMLElement | null>(null);
  const workspaceHeight = useInboxWorkspaceHeight(conversationWorkspaceRef);
  useInboxVisualViewport(conversationWorkspaceRef);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentDialogRef = useRef<HTMLDialogElement | null>(null);
  const emojiDialogRef = useRef<HTMLDialogElement | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  const templateReplyRef = useRef<HTMLDivElement>(null);
  const emojiCaret = useRef<{ input: HTMLTextAreaElement; offset: number } | null>(null);
  const compositionEndedAt = useRef(-Infinity);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingGateRef = useRef(new InboxRecordingGate());
  const removeRecordingListeners = useRef<(() => void) | null>(null);
  const finishRecording = useRef<((reason: InboxRecordingInterruption | "review") => void) | null>(null);
  const messagesRef = useRef<MessageItem[]>([]);
  const liveMessageVersionRef = useRef(0);
  const removedMessageIdsRef = useRef(new Set<string>());
  const selectedChatContextRef = useRef<{ tenantId?: string; chatId: string | null; controller?: AbortController }>({ chatId: null });
  const selectedChatLoadGateRef = useRef(new InboxLoadGate());
  const commercialContextRequest = useRef<AbortController | null>(null);
  const messageOldestCursorRef = useRef<string | null>(null);
  const messageNewestCursorRef = useRef<string | null>(null);
  const olderPageRequestRef = useRef<AbortController | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const [newMessageNotice, setNewMessageNotice] = useState<{ scope: string; ids: string[] }>({ scope: "", ids: [] });
  const [loadingChats, setLoadingChats] = useState(true);
  const [firstQueueReadScope, setFirstQueueReadScope] = useState("");
  const [loadingMoreChats, setLoadingMoreChats] = useState(false);
  const [chatListFailure, setChatListFailure] = useState<{ key: string; message: string; cursor?: string } | null>(null);
  const chatListRequest = useRef<{ key: string; controller: AbortController } | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sending, setSending] = useState(false);
  const textSendInFlight = useRef(false);
  const [retryingOutboundJobId, setRetryingOutboundJobId] = useState<string | null>(null);
  const [recordingAudio, setRecordingAudio] = useState(false);
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null);
  const [attachmentNotices, setAttachmentNotices] = useState<string[]>([]);
  const [updatingAi, setUpdatingAi] = useState(false);
  const [takeoverReviewScope, setTakeoverReviewScope] = useState<string | null>(null);
  const commercialReturnAttempt = useRef<{ key: string; transferId: string } | null>(null);
  const [retryingAi, setRetryingAi] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [uploadingContactPhoto, setUploadingContactPhoto] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [savingLeadNote, setSavingLeadNote] = useState(false);
  const [savingLeadTask, setSavingLeadTask] = useState(false);
  const leadTaskInFlight = useRef(false);
  const leadTaskAttempts = useRef(new Map<string, LeadTaskInput & { requestId: string }>());
  const [leadTaskFeedback, setLeadTaskFeedback] = useState<LeadTaskFeedback | null>(null);
  const [savingLeadStage, setSavingLeadStage] = useState(false);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);
  const [distributing, setDistributing] = useState(false);
  const [loadingAiSettings, setLoadingAiSettings] = useState(false);
  const [updatingGlobalAi, setUpdatingGlobalAi] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([]);
  const [deletingChats, setDeletingChats] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailLoadError, setDetailLoadError] = useState<string | null>(null);
  const [messagesLoadError, setMessagesLoadError] = useState<string | null>(null);
  const conversationLoadError = messagesLoadError || detailLoadError;
  const [requestingMicrophone, setRequestingMicrophone] = useState(false);
  const [isOffline, setIsOffline] = useState(false);

  const [chatListResult, setChatListResult] = useState<{
    key: string;
    items: ChatItem[];
    nextCursor: string | null;
  } | null>(null);
  const personalName = profile?.name;
  const viewerId = tenant?.userId;
  const presentChat = useCallback((chat: ChatItem) => {
    return personalName && viewerId === resolveCommercialAssigneeId(chat)
      ? { ...chat, ownerName: personalName, assignedUserName: personalName } : chat;
  }, [personalName, viewerId]);
  const listedChats = chatListResult?.items;
  const chats = useMemo(() => personalName ? (listedChats || []).map(presentChat) : listedChats || [], [listedChats, personalName, presentChat]);
  const [tenantChannels, setTenantChannels] = useState<TenantChannelItem[]>([]);
  const [siteChatPublished, setSiteChatPublished] = useState<boolean | null>(null);
  const [channelsState, setChannelsState] = useState<"loading" | "ready" | "error">("loading");
  const [channelsScope, setChannelsScope] = useState("");
  const channelsRequestRef = useRef<AbortController | null>(null);
  const loadedSecondaryScope = useRef("");
  const [managedQrAvailable, setManagedQrAvailable] = useState(false);
  const [channelCheckedScope, setChannelCheckedScope] = useState("");
  const [connectTarget, setConnectTarget] = useState<{ scope: string; channelId?: string; chatId: string | null } | null>(null);
  const [composerMode, setComposerMode] = useState<"message" | "note">("message");
  const [sendOnEnter, setSendOnEnter] = useState(false);
  const composerPreferenceKey = tenant?.userId ? `cyprian:inbox-enter:${tenant.userId}` : "";
  useEffect(() => {
    setSendOnEnter(Boolean(composerPreferenceKey) && readClientPreference(composerPreferenceKey) === "send");
  }, [composerPreferenceKey]);
  const [outboundChannelId, setOutboundChannelId] = useState("");
  const selectedChatId = commercialRecordId(searchParams.get("chatId"));
  const setSelectedChatId = useCallback((chatId: string | null, resumeQueue = false) => {
    const href = selectInboxConversation(new URL(window.location.href), chatId, resumeQueue);
    if (href) window.history.replaceState(null, "", href);
  }, []);
  const dismissedLeadLink = useRef<string | null>(null);
  const activeChannelsScope = tenant?.tenantId && tenant?.userId ? JSON.stringify([tenant.tenantId, tenant.userId]) : "";
  const [expiredSessionScope, setExpiredSessionScope] = useState<string | null>(null);
  const requiresSignIn = Boolean(activeChannelsScope && activeChannelsScope === expiredSessionScope);
  const queueOpened = Boolean(activeChannelsScope && firstQueueReadScope === activeChannelsScope);
  function openConnectDialog(channelId?: string) {
    if (activeChannelsScope) setConnectTarget({ scope: activeChannelsScope, channelId, chatId: selectedChatId });
    if (channelsState === "error" || !channelsRequestRef.current || channelsRequestRef.current.signal.aborted) void loadTenantChannels();
  }
  const postSaleTaskId = selectedChatId && searchParams.get("chatId") === selectedChatId
    ? searchParams.get("postSaleTaskId") : null;
  const arrivalScope = JSON.stringify([tenant?.tenantId, tenant?.userId, selectedChatId]);
  const takeoverNeedsReview = takeoverReviewScope === arrivalScope;
  const [noticeReviewTarget, setNoticeReviewTarget] = useState<{scope: string; id: string} | null>(null);
  const [preparedConversationScope, setPreparedConversationScope] = useState("");
  const preparingConversation = preparedConversationScope !== arrivalScope;
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [detail, setDetail] = useState<ChatDetailPayload | null>(null);
  const [commercialHandoff, setCommercialHandoff] = useState<CommercialHandoffView | null>(null);
  const [inboxHandoff, setInboxHandoff] = useState<(InboxHandoffDetails & { tenantId: string; chatId: string }) | null>(null);
  const [commercialCase, setCommercialCase] = useState<CommercialCaseView | null>(null);
  const [commercialHandoffError, setCommercialHandoffError] = useState(false);
  const [commercialHandoffLoading, setCommercialHandoffLoading] = useState(false);
  const { text: messageText, postSaleProof, appointmentNoticeProof, attempt: textAttempt, setText: setMessageText, setAppointmentNotice,
    beginAttempt: beginTextAttempt, readAttempt: readTextAttempt,
    acknowledge: acknowledgeTextAttempt, completeLeadStart, isActive: isActiveDraft,
    persistenceFailed: draftPersistenceFailed } = useInboxDraft(
    tenant?.tenantId, tenant?.userId, selectedChatId ? `chat:${selectedChatId}` : searchParams.get("leadId") ? `lead:${searchParams.get("leadId")}` : null
  );
  const confirmationAppointmentId = selectedChatId ? appointmentNoticeProof?.appointmentId ??
    (noticeReviewTarget?.scope === arrivalScope ? noticeReviewTarget.id :
      searchParams.get("chatId") === selectedChatId ? commercialRecordId(searchParams.get("confirmAppointmentId")) : null) : null;
  const [noticeNeedingRefresh, setNoticeNeedingRefresh] = useState<{scope: string; proof: AppointmentNoticeProof} | null>(null);
  const noticeSendBlocked = noticeNeedingRefresh?.scope === arrivalScope &&
    sameAppointmentNoticeProof(noticeNeedingRefresh.proof, appointmentNoticeProof);
  const [replyTo, setReplyTo] = useState<MessageItem | null>(null);
  const [confirmedTextScope, setConfirmedTextScope] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const { files: mediaFiles, setFiles: setMediaFiles, beginAttempt: beginMediaAttempt, beginTransfer, transfer: mediaTransfer } =
    useInboxMediaDraft(tenant?.tenantId, tenant?.userId, selectedChatId);
  const sendingMedia = mediaTransfer?.sending ?? false;
  const mediaUploadProgress = mediaTransfer?.progress ?? 0;
  const recordedAudioFirst = mediaFiles[0]?.recorded === true;
  const audioOnly = mediaFiles.length === 1 && mediaFiles[0].file.type.startsWith("audio/");
  const mediaRetryAvailable = Boolean(mediaFiles.length && mediaTransfer?.error);
  const sendComposerLabel = audioOnly ? "Enviar áudio" : "Enviar mensagem";
  const [confirmedMediaScope, setConfirmedMediaScope] = useState<string | null>(null);
  const mediaContextChanged = mediaFiles.some((media) => media.attempt && (
    (media.attempt.composerText !== null && media.attempt.composerText !== messageText) ||
    media.attempt.replyToId !== (replyTo?.id || null)
  ));
  const [templateAttempts] = useState(() => new Map<string, string>());
  const [internalNoteText, setInternalNoteText] = useState("");
  const [leadNoteText, setLeadNoteText] = useState("");
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [listSearch, setListSearch] = useState("");
  const searchPending = search.trim() !== listSearch;
  useEffect(() => {
    const timer = window.setTimeout(() => setListSearch(search.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [search]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [waitingCustomerOnly, setWaitingCustomerOnly] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [restoredQueueScope, setRestoredQueueScope] = useState("");
  const queueRestoreAnchor = useRef<{ id: string; filterScope?: string } | null>(null);
  const queueResumeChat = searchParams.get("resumeQueue") === "1" ? searchParams.get("chatId") : null;
  const queueResumeScope = JSON.stringify([tenant?.tenantId, tenant?.userId, queueResumeChat]);
  const queueReady = !queueResumeChat || restoredQueueScope === queueResumeScope;
  useEffect(() => {
    if (queueReady || !queueResumeChat || !tenant?.tenantId || !tenant.userId) return;
    const saved = readInboxQueue(tenant.tenantId, tenant.userId, queueResumeChat);
    if (saved) {
      setSearch(saved.search);
      setListSearch(saved.search.trim());
      setUnreadOnly(saved.unreadOnly);
      setWaitingCustomerOnly(saved.waitingCustomerOnly);
      queueRestoreAnchor.current = { id: queueResumeChat };
    }
    setRestoredQueueScope(queueResumeScope);
  }, [queueReady, queueResumeChat, queueResumeScope, tenant?.tenantId, tenant?.userId]);
  function storeQueue(chatId: string) {
    if (!tenant?.tenantId || !tenant.userId) return false;
    const saved = rememberInboxQueue(tenant.tenantId, tenant.userId, chatId, { search, unreadOnly, waitingCustomerOnly });
    if (saved) setRestoredQueueScope(JSON.stringify([tenant.tenantId, tenant.userId, chatId]));
    return saved;
  }
  function rememberQueue() {
    if (!selectedChatId || !storeQueue(selectedChatId)) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("chatId") !== selectedChatId || url.searchParams.get("resumeQueue") === "1") return;
    url.searchParams.set("resumeQueue", "1");
    window.history.replaceState(null, "", url);
  }
  function openQueueConversation(chatId: string) {
    if (chatId === selectedChatId) return;
    queueRestoreAnchor.current = { id: chatId, filterScope: queueFilterScope };
    setSelectedChatId(chatId, storeQueue(chatId));
  }
  const [aiFilter, setAiFilter] = useState<AiFilter>("all");
  const [conversationTypeFilter, setConversationTypeFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");
  const [channelInstanceFilter, setChannelInstanceFilter] = useState(() => searchParams.get("channelAccount") || "all");
  const [assignedUserFilter, setAssignedUserFilter] = useState(() => searchParams.get("assignee") || "all");
  const [temperatureFilter, setTemperatureFilter] = useState("all");
  const [metaForm, setMetaForm] = useState({
    status: "open",
    priority: "medium",
    assignedUserId: "",
    tagsInput: "",
    photoUrl: "",
  });
  const [leadStage, setLeadStage] = useState(DEFAULT_PIPELINE_STAGES[0].id);
  const [leadTaskTitle, setLeadTaskTitle] = useState("");
  const [leadTaskDueAt, setLeadTaskDueAt] = useState("");
  const [leadTaskPriority, setLeadTaskPriority] = useState<(typeof TASK_PRIORITIES)[number]>("medium");
  const [leadTaskType, setLeadTaskType] = useState<(typeof TASK_TYPES)[number]>("follow_up");
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [filtersHydrated, setFiltersHydrated] = useState(false);
  const [showQueueOverview, setShowQueueOverview] = useState(false);
  const [showDetailsDrawer, setShowDetailsDrawer] = useState(false);
  const conversationContextRef = useRef<HTMLDialogElement>(null);
  const conversationContextButton = useRef<HTMLButtonElement>(null);
  const handoffSummaryButton = useRef<HTMLButtonElement>(null);
  const handoffHeading = useRef<HTMLHeadingElement>(null);
  const contextHandoffOpenerScope = useRef<string | null>(null);
  const [handoffFocusScope, setHandoffFocusScope] = useState<string | null>(null);
  const [pinConversationContext, setPinConversationContext] = useState(true);
  const contextPreferenceKey = tenant?.userId ? `cyprian:inbox-context:${tenant.userId}` : "";
  useEffect(() => {
    setPinConversationContext(!contextPreferenceKey || readClientPreference(contextPreferenceKey) !== "closed");
  }, [contextPreferenceKey]);
  const [isWideContextViewport, setIsWideContextViewport] = useState(false);
  const aiScope = tenant?.tenantId && tenant.userId ? `${tenant.tenantId}:${tenant.userId}` : "";
  const aiScopeRef = useRef(aiScope);
  const aiSettingsRequest = useRef(0);
  const [aiSettings, setAiSettings] = useState<{
    scope: string; responsePaused: boolean; testChatIds: string[] | null; enabled: boolean;
    commercialExecution: { status: "active" | "suspended"; certificateId?: string;
      suspensionId?: string; planRevision?: number } | null;
  } | null>(null);
  const [aiExecutionDialog, setAiExecutionDialog] = useState<({ scope: string; id: string } & (
    { mode: "pause"; certificateId: string } |
    { mode: "resume"; suspensionId: string; planRevision: number }
  )) | null>(null);
  const [aiExecutionError, setAiExecutionError] = useState<{ message: string; blockers?: string[] } | null>(null);
  const currentAiSettings = aiSettings?.scope === aiScope ? aiSettings : null;
  const commercialExecution = currentAiSettings?.commercialExecution;
  const globalAiResponsePaused = currentAiSettings?.responsePaused === true;
  const aiTestChatIds = commercialExecution ? null : currentAiSettings?.testChatIds ?? null;
  const tenantAiEnabled = currentAiSettings?.enabled === true;

  const leadIdFromQuery = searchParams.get("leadId");
  const leadLinkScope = leadIdFromQuery ? JSON.stringify([tenant?.tenantId, leadIdFromQuery]) : null;
  const statusFromQuery = searchParams.get("status");
  const priorityFromQuery = searchParams.get("priority");
  const queueFromQuery = searchParams.get("queue");
  const useSavedFilters = searchParams.get("useSavedFilters") !== "0";
  const aiFromQuery = searchParams.get("ai");
  const channelFromQuery = searchParams.get("channel");
  const channelAccountFromQuery = searchParams.get("channelAccount");
  const assignedUserFromQuery = searchParams.get("assignedUser");
  const temperatureFromQuery = searchParams.get("temperature");
  const conversationTypeFromQuery = searchParams.get("conversationType");
  const canOperate = hasCapability("respond_inbox");
  const canManageAi = hasCapability("manage_ai");
  const canViewTeamRecords = hasCapability("view_team_records") || hasCapability("manage_users") || hasCapability("manage_settings");
  const canManageQueue = canViewTeamRecords;
  const allowAdvanced = experienceMode === "completo";
  const showContextPanel = Boolean(selectedChatId);
  const showDesktopContextPanel = showContextPanel && isWideContextViewport && (pinConversationContext || showDetailsDrawer);
  const contextMode = showDesktopContextPanel ? "inline" : showContextPanel && showDetailsDrawer ? "modal" : "closed";
  const returnFocusChatId = useRef<string | null>(null);
  const [queueReturnNotice, setQueueReturnNotice] = useState<{ id: string; scope: string } | null>(null);

  const clearConversationFilters = useCallback(() => {
    setStatusFilter("all");
    setPriorityFilter("all");
    setQueueFilter("all");
    setAiFilter("all");
    setConversationTypeFilter("all");
    setChannelFilter("all");
    setChannelInstanceFilter("all");
    setAssignedUserFilter("all");
    setTemperatureFilter("all");
    setWaitingCustomerOnly(false);
    setUnreadOnly(false);
  }, []);

  useEffect(() => {
    const syncNetwork = () => setIsOffline(navigator.onLine === false);
    syncNetwork();
    window.addEventListener("online", syncNetwork);
    window.addEventListener("offline", syncNetwork);
    return () => {
      window.removeEventListener("online", syncNetwork);
      window.removeEventListener("offline", syncNetwork);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1440px)");
    const sync = (event: MediaQueryListEvent) => {
      if (!event.matches) setShowDetailsDrawer(Boolean(conversationContextRef.current?.contains(document.activeElement)));
      setIsWideContextViewport(event.matches);
    };
    setIsWideContextViewport(media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useLayoutEffect(() => {
    const panel = conversationContextRef.current;
    if (!panel) return;
    const active = document.activeElement;
    const focusedInPanel = active instanceof HTMLElement && panel.contains(active);
    const scrollTop = panel.scrollTop;
    if (panel.open) panel.close();
    if (contextMode === "modal") panel.showModal();
    if (contextMode === "inline") panel.setAttribute("open", "");
    if (focusedInPanel && contextMode !== "closed") {
      active.focus({ preventScroll: true });
      panel.scrollTop = scrollTop;
    }
    if (contextMode === "closed") return;

    // The panel and the field can wrap at different widths. Keep the focused
    // control visible after both the panel resize and the grid reflow.
    const header = panel.firstElementChild;
    const revealFocusedControl = () => {
      const field = document.activeElement;
      if (!(field instanceof HTMLElement) || !panel.contains(field) || header?.contains(field)) return;
      const bounds = panel.getBoundingClientRect();
      const control = (field.closest("label") ?? field).getBoundingClientRect();
      const top = bounds.top + (header?.getBoundingClientRect().height ?? 0) + 8;
      const bottom = bounds.bottom - 8;
      if (control.top < top) panel.scrollTop += control.top - top;
      else if (control.bottom > bottom) panel.scrollTop += control.bottom - bottom;
    };
    let revealFrame = requestAnimationFrame(revealFocusedControl);
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(revealFrame);
      revealFrame = requestAnimationFrame(revealFocusedControl);
    });
    resizeObserver.observe(panel);
    return () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(revealFrame);
    };
  }, [contextMode]);

  function closeConversationContext() {
    setShowDetailsDrawer(false);
    const opener = contextHandoffOpenerScope.current === arrivalScope ? handoffSummaryButton : conversationContextButton;
    contextHandoffOpenerScope.current = null;
    requestAnimationFrame(() => (opener.current ?? conversationContextButton.current)?.focus({ preventScroll: true }));
  }

  function writeHandoffReply() {
    const selection = selectedChatContextRef.current;
    const revealReply = () => {
      if (selectedChatContextRef.current !== selection || selection.controller?.signal.aborted) return;
      const field = whatsappWindowClosed ? templateReplyRef.current : messageInputRef.current;
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "nearest" });
    };
    if (contextMode === "modal") {
      contextHandoffOpenerScope.current = null;
      conversationContextRef.current?.close();
      setShowDetailsDrawer(false);
    }
    if (composerMode === "message") revealReply();
    else {
      setComposerMode("message");
      requestAnimationFrame(revealReply);
    }
  }

  function openCurrentSourceMessage(source: { messageId: string; generation: string | null; revision: string | null }, purpose?: "callback" | "qualification") {
    if (!selectedChatId || preparingConversation) return;
    const url = new URL(window.location.href);
    url.searchParams.set("chatId", selectedChatId);
    url.searchParams.set("messageId", source.messageId);
    if (source.generation) url.searchParams.set("messageGeneration", source.generation);
    else url.searchParams.delete("messageGeneration");
    if (source.revision) url.searchParams.set("messageRevision", source.revision);
    else url.searchParams.delete("messageRevision");
    if (purpose) url.searchParams.set("messagePurpose", purpose);
    else url.searchParams.delete("messagePurpose");
    contextHandoffOpenerScope.current = null;
    setShowDetailsDrawer(false);
    window.history.replaceState(null, "", url);
  }

  useEffect(() => {
    if (!allowAdvanced) {
      setShowAdvancedFilters(false);
    }
  }, [allowAdvanced]);

  useEffect(() => {
    if (!tenant?.tenantId) return;
    setFiltersHydrated(false);
    const query = new URLSearchParams(window.location.search);
    const usePreferences = useSavedFilters && query.get("resumeQueue") !== "1";
    let saved: Record<string, unknown> = {};
    try {
      const raw = usePreferences ? readClientPreference(`altum:inbox-filters:${tenant.tenantId}`) : null;
      if (raw) saved = JSON.parse(raw) || {};
    } catch { /* The tab can still restore its URL filters. */ }
    function filterValue(name: string, preference = name) {
      const value = query.get(name) ?? saved[preference];
      return typeof value === "string" && value ? value : "all";
    }
    const status = filterValue("status") as StatusFilter;
    const priority = filterValue("priority") as PriorityFilter;
    const queue = filterValue("queue") as QueueFilter;
    const ai = filterValue("ai") as AiFilter;
    const type = filterValue("conversationType");
    const temperature = filterValue("temperature").toLowerCase();
    setStatusFilter(STATUS_FILTERS.includes(status) ? status : "all");
    setPriorityFilter(PRIORITY_FILTERS.includes(priority) ? priority : "all");
    setQueueFilter(QUEUE_FILTERS.includes(queue) ? queue : "all");
    setAiFilter(AI_FILTERS.includes(ai) ? ai : "all");
    setConversationTypeFilter(type === "contacts" || type === "groups" ? type : "all");
    setChannelFilter(filterValue("channel"));
    setChannelInstanceFilter(filterValue("channelAccount", "channelInstance"));
    setAssignedUserFilter(query.get("assignedUser") ?? query.get("assignee") ?? filterValue("assignedUser"));
    setTemperatureFilter(["hot", "warm", "cold"].includes(temperature) ? temperature : "all");
    if (!useSavedFilters && query.get("resumeQueue") !== "1") {
      setWaitingCustomerOnly(false);
      setUnreadOnly(false);
    }
    setShowAdvancedFilters(false);
    setFiltersHydrated(true);
  }, [tenant?.tenantId, tenant?.userId, useSavedFilters]);

  useEffect(() => {
    if (!tenant?.tenantId || !filtersHydrated || !useSavedFilters) return;
    writeClientPreference(`altum:inbox-filters:${tenant.tenantId}`, JSON.stringify({
      status: statusFilter,
      priority: priorityFilter,
      queue: queueFilter,
      ai: aiFilter,
      conversationType: conversationTypeFilter,
      channel: channelFilter,
      channelInstance: channelInstanceFilter,
      assignedUser: assignedUserFilter,
      temperature: temperatureFilter,
      expanded: showAdvancedFilters,
    }));
  }, [aiFilter, assignedUserFilter, channelFilter, channelInstanceFilter, conversationTypeFilter, filtersHydrated, priorityFilter, queueFilter, showAdvancedFilters, statusFilter, temperatureFilter, tenant?.tenantId, useSavedFilters]);

  const releaseAudioDevice = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    finishRecording.current = null;
    removeRecordingListeners.current?.();
    removeRecordingListeners.current = null;
    releaseInboxRecorder(recorder);
  }, []);

  const releaseRecording = useCallback(() => {
    recordingGateRef.current.invalidate();
    releaseAudioDevice();
  }, [releaseAudioDevice]);

  const cancelAudioRecording = useCallback(() => {
    releaseRecording();
    setRequestingMicrophone(false);
    setRecordingAudio(false);
  }, [releaseRecording]);

  useEffect(() => {
    if (!selectedChatId) setShowDetailsDrawer(false);
    setRequestingMicrophone(false);
    setRecordingAudio(false);
    setRecordingNotice(null);
    setAttachmentNotices([]);
    return releaseRecording;
  }, [selectedChatId, tenant?.tenantId, tenant?.userId, releaseRecording]);

  function toggleChatSelection(chatId: string) {
    setSelectedChatIds((current) =>
      current.includes(chatId) ? current.filter((id) => id !== chatId) : [...current, chatId]
    );
  }

  async function deleteChats(ids: string[]) {
    if (!tenant?.tenantId || !ids.length || !canOperate) return;
    if (!window.confirm(`Mover ${ids.length} conversa(s) e todas as mensagens para a lixeira? Elas poderao ser restauradas durante o prazo de retencao.`)) return;
    setDeletingChats(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/bulk-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const payload = (await res.json().catch(() => ({}))) as { deleted?: number; error?: string };
      if (!res.ok) throw new Error(payload.error || "Falha ao mover conversas para a lixeira.");
      setSelectedChatIds([]);
      setSelectionMode(false);
      if (selectedChatId && ids.includes(selectedChatId)) {
        setSelectedChatId(null);
        setDetail(null);
        setMessages([]);
      }
      await loadChats();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Falha ao mover conversas para a lixeira.");
    } finally {
      setDeletingChats(false);
    }
  }

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const queueFilterScope = JSON.stringify([
    listSearch, statusFilter, priorityFilter, queueFilter, aiFilter,
    conversationTypeFilter, channelFilter, channelInstanceFilter, assignedUserFilter, temperatureFilter, leadIdFromQuery,
  ]);
  const chatListKey = JSON.stringify([
    tenant?.tenantId, tenant?.userId, tenant?.tenantRole, canViewTeamRecords, queueFilterScope,
  ]);
  const hasCurrentChatList = !searchPending && chatListResult?.key === chatListKey;
  const chatNextCursor = hasCurrentChatList ? chatListResult.nextCursor : null;
  const chatHasMore = Boolean(chatNextCursor);
  const chatListError = !searchPending && chatListFailure?.key === chatListKey ? chatListFailure : null;
  const waitingForChatList = searchPending || loadingChats || (!hasCurrentChatList && !chatListError);
  const selectionScope = JSON.stringify([chatListKey, search.trim(), unreadOnly, waitingCustomerOnly, canOperate]);
  useLayoutEffect(() => {
    setSelectedChatIds(current => current.length ? [] : current);
  }, [selectionScope]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    chatListRequest.current = { key: chatListKey, controller };
    return () => controller.abort();
  }, [chatListKey]);

  useLayoutEffect(() => {
    const anchor = queueRestoreAnchor.current;
    if (anchor?.filterScope && anchor.filterScope !== queueFilterScope) queueRestoreAnchor.current = null;
  }, [queueFilterScope]);

  const loadChats = useCallback(async (options?: { silent?: boolean; syncExternal?: boolean; append?: boolean; cursor?: string | null; preserveExisting?: boolean }) => {
    const scope = chatListRequest.current;
    if (!tenant?.tenantId || !filtersHydrated || !queueReady || scope?.key !== chatListKey || scope.controller.signal.aborted) return [];
    const scopeSignal = scope.controller.signal;
    const silent = options?.silent ?? false;
    const append = options?.append ?? false;
    const restoreAnchor = silent || append ? null : queueRestoreAnchor.current;
    if (restoreAnchor) restoreAnchor.filterScope = queueFilterScope;

    if (!silent) {
      if (append) setLoadingMoreChats(true);
      else {
        setLoadingChats(true);
        setLoadingMoreChats(false);
      }
      setChatListFailure(null);
    }
    try {
      // A lista inicial precisa abrir a operacao, nao montar todos os sinais
      // de IA e perfis de centenas de contatos antes de mostrar a primeira
      // conversa. Detalhes completos continuam sendo buscados ao abrir o chat.
      const params = new URLSearchParams({ limit: "50", view: "compact" });
      if (options?.syncExternal) params.set("sync", "recent");
      if (options?.cursor) params.set("cursor", options.cursor);
      if (listSearch) params.set("q", listSearch);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (priorityFilter !== "all") params.set("priority", priorityFilter);
      if (queueFilter !== "all") params.set("queue", queueFilter);
      if (aiFilter !== "all") params.set("ai", aiFilter);
      if (conversationTypeFilter !== "all") params.set("conversationType", conversationTypeFilter);
      if (channelFilter !== "all") params.set("channel", channelFilter);
      if (channelInstanceFilter !== "all") params.set("channelId", channelInstanceFilter);
      if (assignedUserFilter !== "all") params.set("assignedUserId", assignedUserFilter);
      if (temperatureFilter !== "all") params.set("temperature", temperatureFilter);
      if (leadIdFromQuery) params.set("leadId", leadIdFromQuery);
      const fetchPage = (pageSignal = scopeSignal) =>
        fetchInboxJson<ChatListPayload>((signal) => authedFetch(
          `/api/tenant/${tenant.tenantId}/chats?${params.toString()}`,
          { signal: AbortSignal.any([scopeSignal, pageSignal, signal]) },
        ));
      const initialPage = await fetchPage();
      if (scopeSignal.aborted) return [];
      const res = initialPage.response;
      let payload = initialPage.payload;
      const clearDeniedConversations = () => {
        setChatListResult(null);
        setSelectedChatId(null);
        setDetail(null);
        setMessages([]);
        messagesRef.current = [];
      };

      if (!res.ok) {
        const denied = res.status === 401 || res.status === 403;
        if (!silent || denied) setChatListFailure({
          key: chatListKey, message: payload.error || "Não foi possível carregar as conversas.",
          cursor: denied ? undefined : options?.cursor || undefined,
        });
        if (denied) clearDeniedConversations();
        return [];
      }
      setChatListFailure(current => current?.key === chatListKey && !current.cursor ? null : current);

      let nextChats = payload.items || [];
      const filteredRequest = Boolean(
        listSearch || leadIdFromQuery || statusFilter !== "all" || priorityFilter !== "all" ||
        queueFilter !== "all" || aiFilter !== "all" || conversationTypeFilter !== "all" ||
        channelFilter !== "all" || channelInstanceFilter !== "all" || assignedUserFilter !== "all" ||
        temperatureFilter !== "all"
      );
      let scanPages = 0;
      const findingLinkedConversation = Boolean(leadIdFromQuery && !listSearch);
      const maxExtraPages = findingLinkedConversation ? 50 : 3;
      const scanSignal = findingLinkedConversation ? scopeSignal : AbortSignal.timeout(8_000);
      while (!options?.preserveExisting && !append && payload.hasMore && payload.nextCursor &&
        ((filteredRequest && nextChats.length < 50) ||
          (restoreAnchor && !nextChats.some(chat => chat.id === restoreAnchor.id))) &&
        scanPages < maxExtraPages && !scanSignal.aborted) {
        const cursor = payload.nextCursor;
        try {
          params.set("cursor", cursor);
          params.delete("sync");
          const { response, payload: continuation } = await fetchPage(scanSignal);
          if (scopeSignal.aborted) return [];
          if (response.status === 401 || response.status === 403) {
            clearDeniedConversations();
            setChatListFailure({ key: chatListKey, message: continuation.error || "Confira seu acesso à empresa para continuar." });
            return [];
          }
          if (!response.ok) throw new Error(continuation.error || "Não foi possível continuar a busca.");
          nextChats = mergeChats(nextChats, continuation.items || []);
          payload = continuation;
          scanPages += 1;
        } catch (loadError) {
          if (scopeSignal.aborted) return [];
          if (!silent && !scanSignal.aborted) {
            setChatListFailure({
              key: chatListKey,
              message: loadError instanceof Error ? loadError.message : "Não foi possível continuar a busca.",
              cursor,
            });
          }
          break;
        }
      }
      if (scopeSignal.aborted) return [];
      setChatListResult(current => {
        const sameList = current?.key === chatListKey;
        return {
          key: chatListKey,
          items: sameList && (append || options?.preserveExisting) ? mergeChats(current.items, nextChats) : nextChats,
          nextCursor: sameList && options?.preserveExisting ? current.nextCursor : payload.hasMore ? payload.nextCursor || null : null,
        };
      });
      // A link can open a chat outside the current page or filters.
      const currentLink = new URLSearchParams(window.location.search);
      if (leadIdFromQuery && currentLink.get("leadId") === leadIdFromQuery && !currentLink.has("chatId") &&
        dismissedLeadLink.current !== leadLinkScope) {
        const leadChat = nextChats.find((chat) => chat.leadId === leadIdFromQuery);
        if (leadChat) setSelectedChatId(leadChat.id);
      }
      return nextChats;
    } catch (loadError) {
      if (!scopeSignal.aborted && !silent) {
        setChatListFailure({
          key: chatListKey,
          message: loadError instanceof Error ? loadError.message : "Não foi possível carregar as conversas.",
          cursor: options?.cursor || undefined,
        });
      }
      return [];
    } finally {
      if (!scopeSignal.aborted && !silent) {
        if (append) setLoadingMoreChats(false);
        else {
          setLoadingChats(false);
          setFirstQueueReadScope(activeChannelsScope);
        }
      }
    }
  }, [activeChannelsScope, aiFilter, assignedUserFilter, channelFilter, channelInstanceFilter, chatListKey, conversationTypeFilter, filtersHydrated, listSearch, leadIdFromQuery, leadLinkScope, priorityFilter, queueFilter, queueFilterScope, queueReady, setSelectedChatId, statusFilter, temperatureFilter, tenant?.tenantId]);

  const loadTenantChannels = useCallback(async () => {
    if (!tenant?.tenantId) return;
    channelsRequestRef.current?.abort();
    const controller = new AbortController();
    channelsRequestRef.current = controller;
    setChannelsState("loading");
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/channels?view=inbox`, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      const payload = (await res.json()) as TenantChannelsPayload;
      if (controller.signal.aborted) return;
      if (!res.ok || payload.error || !Array.isArray(payload.items)) { setChannelsState("error"); return; }
      setTenantChannels(payload.items);
      setSiteChatPublished(typeof payload.siteChatPublished === "boolean" ? payload.siteChatPublished : null);
      setManagedQrAvailable(payload.managedProviders?.evolution === true);
      setChannelsScope(JSON.stringify([tenant.tenantId, tenant.userId]));
      setChannelsState("ready");
    } catch {
      if (!controller.signal.aborted) setChannelsState("error");
    }
  }, [tenant?.tenantId, tenant?.userId]);

  useEffect(() => () => { channelsRequestRef.current?.abort(); }, [tenant?.tenantId, tenant?.userId]);

  const hasCurrentChannels = channelsState === "ready" && channelsScope === activeChannelsScope;
  const externalConnections = hasCurrentChannels ? inboxExternalConnections(tenantChannels) : null;
  const canReceiveSiteChats = hasCurrentChannels && siteChatPublished === true;
  const externalConnectionsNeedReview = Boolean(externalConnections &&
    (externalConnections.attention.length || externalConnections.pending.length));
  const showChannelStatus = externalConnections && (!externalConnections.connected || externalConnectionsNeedReview);
  const canManageChannels = hasCapability("manage_channels");
  const whatsAppAllowed = hasModule("whatsapp");
  const canManagePersonalChannel = hasCapability("manage_personal_channel") && whatsAppAllowed;
  const canConnectChannel = canManageChannels || canManagePersonalChannel;
  const canManageSiteChat = hasModule("marketing") && hasCapability("manage_settings");

  useEffect(() => {
    setComposerMode("message");
    emojiDialogRef.current?.close();
    setEmojiOpen(false);
    compositionEndedAt.current = -Infinity;
  }, [selectedChatId]);

  useLayoutEffect(() => {
    aiScopeRef.current = aiScope;
    aiSettingsRequest.current++;
  }, [aiScope]);

  const loadTenantAiSettings = useCallback(async () => {
    if (!tenant?.tenantId || !aiScope) return;
    const request = ++aiSettingsRequest.current;
    const isCurrent = () => aiScopeRef.current === aiScope && aiSettingsRequest.current === request;
    setLoadingAiSettings(true);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/settings/ai`);
      const payload = (await res.json().catch(() => ({}))) as {
        tenantId?: string;
        ai?: { enabled?: boolean; responsePaused?: boolean; testOnly?: boolean; testChatIds?: string[] };
        commercialExecution?: NonNullable<typeof currentAiSettings>["commercialExecution"];
      };
      if (!isCurrent() || !res.ok || payload.tenantId !== tenant.tenantId) return;
      setAiSettings({ scope: aiScope, responsePaused: payload.ai?.responsePaused === true,
        testChatIds: payload.ai?.testOnly ? payload.ai.testChatIds || [] : null,
        enabled: payload.ai?.enabled === true, commercialExecution: payload.commercialExecution ?? null });
    } catch {
      // A failed read does not prove that the tenant has resumed responses.
    } finally {
      if (isCurrent()) setLoadingAiSettings(false);
    }
  }, [aiScope, tenant?.tenantId]);

  async function handleStartAiTest() {
    if (!tenant?.tenantId || !currentAiSettings || commercialExecution || !selectedChatId || activeChat?.isGroup || !canManageAi || !canOperate || updatingGlobalAi) return;
    if (!window.confirm("A IA enviara respostas REAIS somente nesta conversa, inclusive a ultima mensagem pendente. As demais conversas desta empresa ficarao sem respostas automaticas. A pausa humana desta conversa sera removida. Iniciar teste?")) return;
    const tenantId = tenant.tenantId;
    const chatId = selectedChatId;
    setUpdatingGlobalAi(true);
    setError(null);
    try {
      await startInboxAiTest({ tenantId, chatId, request: authedFetch });
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : "Nao foi possivel confirmar o teste. Confira o estado da IA antes de tentar novamente.");
    } finally {
      await loadTenantAiSettings();
      await refreshSelected(true);
      setUpdatingGlobalAi(false);
    }
  }

  async function handleToggleGlobalAiResponses() {
    if (!tenant?.tenantId || !canManageAi || !currentAiSettings || updatingGlobalAi) return;
    if (commercialExecution) {
      const dialog = { scope: aiScope, id: crypto.randomUUID() };
      setAiExecutionError(null);
      if (commercialExecution.status === "active" && commercialExecution.certificateId) {
        setAiExecutionDialog({ ...dialog, mode: "pause", certificateId: commercialExecution.certificateId });
      } else if (commercialExecution.status === "suspended") {
        if (commercialExecution.suspensionId && commercialExecution.planRevision) {
          setAiExecutionDialog({ ...dialog, mode: "resume", suspensionId: commercialExecution.suspensionId,
            planRevision: commercialExecution.planRevision });
        } else {
          setError("Atualize o estado da IA e confira se o plano de atendimento está publicado.");
          await loadTenantAiSettings();
        }
      }
      return;
    }

    const nextPaused = !globalAiResponsePaused;
    setUpdatingGlobalAi(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/settings/ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ responsePaused: nextPaused }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        ai?: { responsePaused?: boolean };
      };
      if (!res.ok) {
        if (aiScopeRef.current !== aiScope) return;
        setError(payload.error || "Falha ao alterar respostas automaticas da IA.");
        if (res.status === 409) await loadTenantAiSettings();
        return;
      }
      if (aiScopeRef.current !== aiScope) return;
      setAiSettings((current) => current?.scope === aiScope
        ? { ...current, responsePaused: payload.ai?.responsePaused === true } : current);
      await loadChats({ silent: true });
    } catch {
      setError("Falha ao alterar respostas automaticas da IA.");
    } finally {
      setUpdatingGlobalAi(false);
    }
  }

  async function handleCommercialExecution(reason: string) {
    const dialog = aiExecutionDialog;
    if (!dialog || dialog.scope !== aiScope || !tenant?.tenantId || !canManageAi || updatingGlobalAi) return;
    const operation = dialog.mode === "pause" ? "suspension" : "resumption";
    const body = dialog.mode === "pause"
      ? { suspensionId: dialog.id, expectedCertificateId: dialog.certificateId, reason }
      : { activationId: dialog.id, expectedSuspensionId: dialog.suspensionId, expectedPlanRevision: dialog.planRevision };
    const operationName = dialog.mode === "pause" ? "pausa" : "reativação";
    setUpdatingGlobalAi(true);
    setAiExecutionError(null);
    try {
      const res = await authedFetch(`/api/tenant/${encodeURIComponent(tenant.tenantId)}/commercial-operations/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        currentStatus?: string; status?: string; error?: string; blockers?: string[];
      };
      if (aiScopeRef.current !== aiScope) return;
      if (res.ok || res.status === 409) {
        setAiExecutionDialog(null);
        const expectedStatus = dialog.mode === "pause" ? payload.currentStatus === "suspended" : payload.status === "active";
        setError(res.ok && expectedStatus ? null
          : payload.error || "O estado da IA mudou. Confira o status antes de tentar novamente.");
        await Promise.all([loadTenantAiSettings(), loadChats({ silent: true })]);
        return;
      }
      setAiExecutionError({ message: payload.error || `Não foi possível confirmar a ${operationName} da IA.`,
        blockers: payload.blockers });
    } catch {
      if (aiScopeRef.current === aiScope) setAiExecutionError({
        message: `Não foi possível confirmar a ${operationName} da IA. Tente novamente.`,
      });
    } finally {
      setUpdatingGlobalAi(false);
    }
  }

  const loadSelectedHandoff = useCallback(async (chatId: string) => {
    const context = selectedChatContextRef.current;
    const tenantId = tenant?.tenantId;
    const scopeSignal = context.controller?.signal;
    if (!tenantId || !scopeSignal || scopeSignal.aborted || context.chatId !== chatId ||
        context.tenantId !== tenantId || commercialContextRequest.current) return;
    const request = new AbortController();
    commercialContextRequest.current = request;
    const isCurrent = () => selectedChatContextRef.current === context && !scopeSignal.aborted && !request.signal.aborted;
    setCommercialHandoffLoading(true);
    try {
      const { response, payload } = await fetchInboxJson<{
        handoff?: CommercialHandoffView | null;
        inboxHandoff?: InboxHandoffDetails | null;
        commercialCase?: CommercialCaseView | null;
      }>(signal => authedFetch(`/api/tenant/${tenantId}/chats/${chatId}/commercial-handoff`, {
        signal: AbortSignal.any([signal, scopeSignal, request.signal]),
      }));
      if (!isCurrent()) return;
      setCommercialHandoff(response.ok ? payload.handoff || null : null);
      setInboxHandoff(response.ok && payload.inboxHandoff ? { ...payload.inboxHandoff, tenantId, chatId } : null);
      setCommercialCase(response.ok ? payload.commercialCase || null : null);
      setCommercialHandoffError(!response.ok && response.status !== 404);
    } catch {
      if (!isCurrent()) return;
      setCommercialHandoff(null);
      setInboxHandoff(null);
      setCommercialCase(null);
      setCommercialHandoffError(true);
    } finally {
      if (commercialContextRequest.current === request) commercialContextRequest.current = null;
      if (isCurrent()) setCommercialHandoffLoading(false);
    }
  }, [tenant?.tenantId]);

  const loadSelectedChat = useCallback(
    async (chatId: string, options?: { withMessages?: boolean; silent?: boolean; incrementalMessages?: boolean }) => {
      const context = selectedChatContextRef.current;
      const controller = context.controller;
      const tenantId = tenant?.tenantId;
      const userId = tenant?.userId;
      if (!tenantId || !controller || controller.signal.aborted ||
        context.chatId !== chatId || context.tenantId !== tenantId) return;
      const scopeSignal = controller.signal;
      const endpoint = `/api/tenant/${tenantId}/chats/${chatId}`;
      const loadToken = selectedChatLoadGateRef.current.begin(tenantId, chatId);
      if (loadToken === null) return;
      const liveVersionAtStart = liveMessageVersionRef.current;
      const isCurrentRequest = () => selectedChatContextRef.current === context && !scopeSignal.aborted;
      const withMessages = options?.withMessages ?? true;
      const incrementalMessages = shouldLoadInboxIncrementally(
        messagesRef.current.length, messageNewestCursorRef.current, options?.incrementalMessages
      );
      const silent = options?.silent ?? false;
      if (!silent) {
        setLoadingDetail(true);
        // Keep the existing wall mounted during recovery, preserving its anchor.
        if (withMessages && !incrementalMessages) setLoadingMessages(true);
      }

      function readConversation<T>(suffix = "") {
        return fetchInboxJson<T>((signal) => authedFetch(endpoint + suffix, {
          signal: AbortSignal.any([scopeSignal, signal]),
        }));
      }

      const closeUnavailableConversation = (response: Response, message?: string) => {
        if (response.status === 401) {
          if (userId) setExpiredSessionScope(JSON.stringify([tenantId, userId]));
          return true;
        }
        if (response.status !== 403 && response.status !== 404) return false;
        controller.abort();
        setDetail(null);
        setMessages([]);
        messagesRef.current = [];
        setSelectedChatId(null);
        setError(message || "Você não tem mais acesso a esta conversa.");
        return true;
      };

      async function readDetail() {
        try {
          const requestDetail = () => readConversation<ChatDetailPayload>();
          const { response, payload } = await (silent
            ? requestDetail() : retryInitialInboxRead(requestDetail, scopeSignal));
          if (!isCurrentRequest()) return false;
          if (!response.ok) {
            if (!closeUnavailableConversation(response, payload.error) && !silent) {
              setDetailLoadError(payload.error || "Não foi possível carregar os dados do contato.");
            }
            return false;
          }
          setDetail({
            ...payload,
            chat: { ...payload.chat, aiState: payload.aiState ?? payload.chat.aiState ?? null },
          });
          setMetaForm({
            status: payload.chat.status || "open",
            priority: payload.chat.priority || "medium",
            assignedUserId: payload.chat.assignedTo || payload.chat.ownerId || "",
            tagsInput: (payload.chat.tags || []).join(", "),
            photoUrl: payload.chat.contactPhotoUrl || "",
          });
          setLeadStage(normalizePipelineStageId(payload.lead?.pipelineStage || payload.lead?.stage || DEFAULT_PIPELINE_STAGES[0].id));
          setDetailLoadError(null);
          return true;
        } catch {
          if (isCurrentRequest() && !silent) setDetailLoadError("Não foi possível carregar os dados do contato.");
          return false;
        } finally {
          if (isCurrentRequest()) setLoadingDetail(false);
        }
      }

      async function readMessages() {
        try {
          const messageParams = new URLSearchParams({ limit: "100" });
          const draftKey = tenantId && userId ? inboxDraftKey(tenantId, userId, `chat:${chatId}`) : "";
          const pendingAttempt = draftKey ? readTextAttempt(draftKey) : undefined;
          if (pendingAttempt) messageParams.set("pending", pendingAttempt.id);
          if (incrementalMessages && messageNewestCursorRef.current) {
            messageParams.set("direction", "newer");
            messageParams.set("cursor", messageNewestCursorRef.current);
          }
          const requestHistory = () => readConversation<MessageListPayload>(`/messages?${messageParams}`);
          const initialHistory = !silent && !incrementalMessages && !messagesRef.current.length;
          const { response: messagesRes, payload: messagesPayload } = await (initialHistory
            ? retryInitialInboxRead(requestHistory, scopeSignal) : requestHistory());
          if (!isCurrentRequest()) return false;
          if (!messagesRes.ok) {
            if (!closeUnavailableConversation(messagesRes, messagesPayload.error) && !silent) {
              setMessagesLoadError(messagesPayload.error || "Não foi possível carregar as mensagens.");
            }
            return false;
          }
          const receipt = messagesPayload.receipt;
          if (pendingAttempt && receipt?.requestId === pendingAttempt.id && receipt.text === pendingAttempt.text &&
              receipt.replyToId === pendingAttempt.replyToId && samePostSaleDraftProof(receipt.postSaleProof, pendingAttempt.postSaleProof) &&
              sameAppointmentNoticeProof(receipt.appointmentNoticeProof, pendingAttempt.appointmentNoticeProof) &&
              readTextAttempt(draftKey)?.id === pendingAttempt.id) {
            acknowledgeTextAttempt(draftKey, receipt.requestId);
            setReplyTo(current => current?.id === pendingAttempt.replyToId ? null : current);
            setConfirmedTextScope(JSON.stringify([tenantId, userId, chatId]));
          }
          let nextMessages = messagesPayload.items || [];
          if (incrementalMessages) {
            // Backstop for unavailable realtime and updates to existing bubbles.
            const recent = await readConversation<MessageListPayload>("/messages?limit=100");
            if (!isCurrentRequest()) return false;
            if (!recent.response.ok) {
              if (closeUnavailableConversation(recent.response, recent.payload.error)) return false;
              throw new Error("Não foi possível atualizar as mensagens.");
            }
            nextMessages = mergeChatMessages(nextMessages, recent.payload.items || []);
          }
          let newestCursor = messagesPayload.newestCursor || messageNewestCursorRef.current;
          let hasMoreNewer = incrementalMessages && messagesPayload.hasMore === true;
          let continuationCursor = messagesPayload.nextCursor || newestCursor;
          let drainedPages = 0;

          // Drain every incremental page before advancing the polling cursor.
          // This prevents bursts larger than one API page from creating gaps.
          while (hasMoreNewer && continuationCursor && drainedPages < 50) {
            const continuationParams = new URLSearchParams({
              limit: "200",
              direction: "newer",
              cursor: continuationCursor,
            });
            const { response: continuationRes, payload: continuationPayload } = await readConversation<MessageListPayload>(`/messages?${continuationParams}`);
            if (!isCurrentRequest()) return false;
            if (!continuationRes.ok) {
              throw new Error(continuationPayload.error || "Falha ao completar atualizacao de mensagens.");
            }
            nextMessages = mergeChatMessages(nextMessages, continuationPayload.items || []);
            newestCursor = continuationPayload.newestCursor || newestCursor;
            continuationCursor = continuationPayload.nextCursor || newestCursor;
            hasMoreNewer = continuationPayload.hasMore === true;
            drainedPages += 1;
          }

          if (newestCursor) messageNewestCursorRef.current = newestCursor;
          if (!incrementalMessages) {
            messageOldestCursorRef.current = messagesPayload.oldestCursor || null;
            setHasOlderMessages(messagesPayload.hasMore === true);
            shouldAutoScrollRef.current = true;
          } else {
            const currentContainer = messagesScrollRef.current;
            shouldAutoScrollRef.current = !currentContainer ||
              currentContainer.scrollHeight - currentContainer.scrollTop - currentContainer.clientHeight < 140;
          }
          const scope = JSON.stringify([tenantId, userId, chatId]);
          const baseline = messagesRef.current;
          const followingLatest = !incrementalMessages || shouldAutoScrollRef.current;
          setNewMessageNotice(current => updateInboxNewMessageNotice(current, {
            scope, baseline, incoming: nextMessages, followingLatest, removed: removedMessageIdsRef.current,
          }));
          setMessages((current) => {
            const visible = nextMessages.filter((message) => !removedMessageIdsRef.current.has(message.id));
            return current.length || incrementalMessages || liveVersionAtStart !== liveMessageVersionRef.current ? mergeChatMessages(current, visible) : visible;
          });
          setMessagesLoadError(null);
          return true;
        } catch {
          if (isCurrentRequest() && !silent) setMessagesLoadError("Não foi possível atualizar as mensagens.");
          return false;
        } finally {
          if (isCurrentRequest()) setLoadingMessages(false);
        }
      }

      try {
        // Each endpoint authorizes its own response. The handoff can appear
        // while the history and contact details are still loading.
        void loadSelectedHandoff(chatId);
        await Promise.all([readDetail(), withMessages ? readMessages() : true]);
      } finally {
        selectedChatLoadGateRef.current.finish(loadToken);
      }
    },
    [tenant?.tenantId, tenant?.userId, loadSelectedHandoff, readTextAttempt, acknowledgeTextAttempt, setSelectedChatId]
  );

  const loadOlderMessages = useCallback(async () => {
    const { chatId, tenantId } = selectedChatContextRef.current;
    const cursor = messageOldestCursorRef.current;
    if (!chatId || !tenantId || !cursor || olderPageRequestRef.current) return;
    const request = new AbortController();
    olderPageRequestRef.current = request;
    setLoadingOlderMessages(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "100", direction: "older", cursor });
      const { response, payload } = await fetchInboxJson<MessageListPayload>(signal => authedFetch(
        `/api/tenant/${tenantId}/chats/${chatId}/messages?${params}`, { signal: AbortSignal.any([signal, request.signal]) }));
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error(payload.error || "Não foi possível carregar mensagens anteriores.");
      messageOldestCursorRef.current = payload.oldestCursor || cursor;
      setHasOlderMessages(payload.hasMore === true);
      setMessages(current => mergeChatMessages(current, (payload.items || []).filter(message => !removedMessageIdsRef.current.has(message.id))));
    } catch (error) {
      if (!request.signal.aborted) setError(error instanceof Error ? error.message : "Não foi possível carregar mensagens anteriores.");
    } finally {
      if (olderPageRequestRef.current === request) {
        olderPageRequestRef.current = null;
        setLoadingOlderMessages(false);
      }
    }
  }, []);
  const onReadingScroll = useCallback((nearBottom: boolean) => {
    shouldAutoScrollRef.current = nearBottom;
    if (nearBottom) setNewMessageNotice((current) => current.ids.length ? { ...current, ids: [] } : current);
  }, []);
  const readingPosition = useInboxReadingPosition({
    tenantId: tenant?.tenantId, userId: tenant?.userId, chatId: selectedChatId,
    containerRef: messagesScrollRef, loading: preparingConversation || loadingMessages, messageCount: messages.length,
    hasOlder: hasOlderMessages, loadingOlder: loadingOlderMessages, loadOlder: loadOlderMessages,
    onUserScroll: onReadingScroll,
  });
  const refreshSelected = useCallback(
    async (withMessages = false, syncExternal = false) => {
      // Atualizacoes da propria tela nao precisam consultar o provider externo.
      // Isso deixava o envio de texto/midia e alteracoes simples mais lentos.
      if (selectedChatId) {
        await Promise.all([
          loadChats({ silent: true, syncExternal, preserveExisting: true }),
          loadSelectedChat(selectedChatId, { withMessages, silent: true, incrementalMessages: true }),
        ]);
      } else {
        await loadChats({ silent: true, syncExternal, preserveExisting: true });
      }
    },
    [loadChats, loadSelectedChat, selectedChatId]
  );

  useEffect(() => {
    if (statusFromQuery && STATUS_FILTERS.includes(statusFromQuery as StatusFilter)) {
      setStatusFilter(statusFromQuery as StatusFilter);
    }
    if (priorityFromQuery && PRIORITY_FILTERS.includes(priorityFromQuery as PriorityFilter)) {
      setPriorityFilter(priorityFromQuery as PriorityFilter);
    }
    if (queueFromQuery && QUEUE_FILTERS.includes(queueFromQuery as QueueFilter)) {
      setQueueFilter(queueFromQuery as QueueFilter);
    }
    if (aiFromQuery && AI_FILTERS.includes(aiFromQuery as AiFilter)) {
      setAiFilter(aiFromQuery as AiFilter);
    }
    if (channelFromQuery) {
      setChannelFilter(channelFromQuery);
    }
    if (channelAccountFromQuery) {
      setChannelInstanceFilter(channelAccountFromQuery);
    }
    if (assignedUserFromQuery) {
      setAssignedUserFilter(assignedUserFromQuery);
    }
    if (conversationTypeFromQuery === "contacts" || conversationTypeFromQuery === "groups") {
      setConversationTypeFilter(conversationTypeFromQuery);
    }
    if (["hot", "warm", "cold"].includes(String(temperatureFromQuery || "").toLowerCase())) {
      setTemperatureFilter(String(temperatureFromQuery).toLowerCase());
    }
  }, [aiFromQuery, assignedUserFromQuery, channelAccountFromQuery, channelFromQuery, conversationTypeFromQuery, priorityFromQuery, queueFromQuery, statusFromQuery, temperatureFromQuery]);

  useEffect(() => {
    if (!filtersHydrated) return;
    const next = new URLSearchParams(window.location.search);
    next.delete("assignee");
    const filters = {
      status: statusFilter,
      priority: priorityFilter,
      queue: queueFilter,
      ai: aiFilter,
      conversationType: conversationTypeFilter,
      channel: channelFilter,
      channelAccount: channelInstanceFilter,
      assignedUser: assignedUserFilter,
      temperature: temperatureFilter,
    };
    for (const [key, value] of Object.entries(filters)) {
      if (value === "all") next.delete(key);
      else next.set(key, value);
    }
    const nextQuery = next.toString();
    if (nextQuery === window.location.search.slice(1)) return;
    const { pathname, hash } = window.location;
    window.history.replaceState(null, "", `${pathname}${nextQuery ? `?${nextQuery}` : ""}${hash}`);
  }, [
    aiFilter,
    assignedUserFilter,
    channelFilter,
    channelInstanceFilter,
    conversationTypeFilter,
    filtersHydrated,
    priorityFilter,
    queueFilter,
    statusFilter,
    temperatureFilter,
  ]);

  useEffect(() => {
    void loadChats();
  }, [loadChats]);

  const openingInbox = loadingChats || Boolean(selectedChatId && loadingMessages);
  useEffect(() => {
    if (!activeChannelsScope || loadedSecondaryScope.current === activeChannelsScope) return;
    const loadSecondary = () => {
      loadedSecondaryScope.current = activeChannelsScope;
      if (!channelsRequestRef.current || channelsRequestRef.current.signal.aborted) void loadTenantChannels();
      void loadTenantAiSettings();
    };
    if (!openingInbox) {
      loadSecondary();
      return;
    }
    // Keep the settings available if opening the queue takes longer than expected.
    const fallback = window.setTimeout(loadSecondary, 4_000);
    return () => window.clearTimeout(fallback);
  }, [activeChannelsScope, openingInbox, loadTenantChannels, loadTenantAiSettings]);

  useLayoutEffect(() => {
    selectedChatLoadGateRef.current.invalidate();
    commercialContextRequest.current?.abort();
    commercialContextRequest.current = null;
    setDetailLoadError(null);
    setMessagesLoadError(null);
    setCommercialHandoff(null);
    setInboxHandoff(null);
    setCommercialCase(null);
    setCommercialHandoffError(false);
    setCommercialHandoffLoading(false);
    const controller = new AbortController();
    selectedChatContextRef.current = { tenantId: tenant?.tenantId, chatId: selectedChatId, controller };
    setPreparedConversationScope(arrivalScope);
    messagesRef.current = [];
    removedMessageIdsRef.current.clear();
    messageOldestCursorRef.current = null;
    messageNewestCursorRef.current = null;
    olderPageRequestRef.current?.abort();
    olderPageRequestRef.current = null;
    setLoadingOlderMessages(false);
    setHasOlderMessages(false);
    shouldAutoScrollRef.current = true;
    setDetail(null);
    setMessages([]);
    setReplyTo(null);
    setLeadTaskTitle("");
    setLeadTaskDueAt("");
    setLeadTaskPriority("medium");
    setLeadTaskType("follow_up");
    setLoadingDetail(Boolean(selectedChatId));
    setLoadingMessages(Boolean(selectedChatId));
    if (selectedChatId) void loadSelectedChat(selectedChatId);
    return () => {
      controller.abort();
      commercialContextRequest.current?.abort();
      olderPageRequestRef.current?.abort();
    };
  }, [arrivalScope, selectedChatId, loadSelectedChat, tenant?.tenantId]);

  async function refreshChangedInboxMessages(ids: string[]) {
    const chatId = selectedChatId;
    const tenantId = tenant?.tenantId;
    if (!chatId || !tenantId) return;
    const params = new URLSearchParams();
    ids.forEach((id) => params.append("id", id));
    const context = selectedChatContextRef.current;
    const scopeSignal = context.controller?.signal;
    if (!scopeSignal || scopeSignal.aborted || context.chatId !== chatId || context.tenantId !== tenantId) return;
    const { response, payload } = await fetchInboxJson<MessageListPayload>((signal) => authedFetch(
      `/api/tenant/${tenantId}/chats/${chatId}/messages?${params}`, { signal: AbortSignal.any([scopeSignal, signal]) }));
    if (selectedChatContextRef.current !== context || scopeSignal.aborted) return;
    if (!response.ok) throw new Error(payload.error || "Falha ao atualizar mensagens.");
    const container = messagesScrollRef.current;
    shouldAutoScrollRef.current = !container || container.scrollHeight - container.scrollTop - container.clientHeight < 140;
    const incoming = payload.items || [];
    liveMessageVersionRef.current += 1;
    payload.missingIds?.forEach((id) => removedMessageIdsRef.current.add(id));
    const baseline = messagesRef.current;
    const followingLatest = shouldAutoScrollRef.current;
    setNewMessageNotice(current => updateInboxNewMessageNotice(current, {
      scope: arrivalScope, baseline, incoming, followingLatest, removed: removedMessageIdsRef.current,
    }));
    setMessages((current) => mergeChatMessages(current.filter((message) => !payload.missingIds?.includes(message.id)), incoming));
    void loadSelectedChat(chatId, { withMessages: false, silent: true });
  }

  // The stream's first snapshot also refreshes the list. Start after the
  // initial read, or as soon as a conversation linked directly is available.
  const liveMessagesConnected = useInboxLiveMessages({
    tenantId: !requiresSignIn && (queueOpened || (selectedChatId && detail?.chat?.id === selectedChatId)) ? tenant?.tenantId : undefined,
    chatId: selectedChatId,
    oldestMs: messages.length ? toDate(messages[0].createdAt)?.getTime() || 0 : 0,
    onChatsChange: async () => { await loadChats({ silent: true, preserveExisting: true }); },
    onChange: refreshChangedInboxMessages,
  });

  useAdaptivePolling({
    enabled: !requiresSignIn && Boolean(tenant?.tenantId && selectedChatId && ["whatsapp", "instagram", "messenger"].includes(detail?.chat?.channel || "")),
    onTick: async () => {
      const tenantId = tenant?.tenantId, chatId = selectedChatId;
      if (!tenantId || !chatId) return;
      const { response, payload } = await fetchInboxJson<{ imported?: number; importedMessages?: { id: string; occurredAtMs: number }[] }>(signal =>
        authedFetch(`/api/tenant/${tenantId}/chats/${chatId}/sync-external`, { method: "POST", signal }), 120000);
      if (!response.ok || !payload.imported || selectedChatContextRef.current.chatId !== chatId || selectedChatContextRef.current.tenantId !== tenantId) return;

      const oldestLoaded = toDate(messagesRef.current[0]?.createdAt)?.getTime();
      if (!payload.importedMessages || !oldestLoaded) {
        await loadSelectedChat(chatId, { withMessages: true, silent: true, incrementalMessages: true });
        return;
      }
      const visibleIds = payload.importedMessages.filter(message => message.occurredAtMs >= oldestLoaded).map(message => message.id);
      for (let index = 0; index < visibleIds.length; index += 40) {
        if (selectedChatContextRef.current.chatId !== chatId || selectedChatContextRef.current.tenantId !== tenantId) return;
        await refreshChangedInboxMessages(visibleIds.slice(index, index + 40));
      }
    },
    fastIntervalMs: 10000, slowIntervalMs: 60000, runOnMount: true,
    source: `inbox-device-recovery:${selectedChatId}`, refreshOnResume: true,
  });

  useAdaptivePolling({
    enabled: !requiresSignIn && Boolean(tenant?.tenantId && selectedChatId),
    onTick: () => {
      if (!selectedChatId) return;
      return loadSelectedChat(selectedChatId, { withMessages: true, silent: true, incrementalMessages: true });
    },
    fastIntervalMs: liveMessagesConnected ? 30000 : 3000,
    slowIntervalMs: 60000,
    runOnMount: false,
    source: "inbox-chat",
    refreshOnResume: true,
  });

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const context = selectedChatContextRef.current;
    window.requestAnimationFrame(() => {
      if (selectedChatContextRef.current !== context) return;
      const container = messagesScrollRef.current;
      if (container) {
        container.scrollTo({ top: container.scrollHeight, behavior });
        return;
      }
      messagesEndRef.current?.scrollIntoView({ block: "end", behavior });
    });
  }, []);

  useEffect(() => {
    if (!selectedChatId || loadingMessages || readingPosition.restoring) return;
    if (!shouldAutoScrollRef.current) return;
    shouldAutoScrollRef.current = false;
    scrollMessagesToBottom("auto");
  }, [loadingMessages, messages.length, readingPosition.restoring, scrollMessagesToBottom, selectedChatId]);

  useAdaptivePolling({
    enabled: queueOpened && !requiresSignIn,
    onTick: async () => {
      await loadChats({ silent: true, preserveExisting: true });
    },
    fastIntervalMs: liveMessagesConnected ? 30000 : 5000,
    slowIntervalMs: 120000,
    runOnMount: false,
    source: "inbox-list",
    refreshOnResume: true,
  });

  useAdaptivePolling({
    enabled: !requiresSignIn && Boolean(tenant?.tenantId && tenantChannels.some(channel => channel.type === "instagram" || channel.type === "messenger")),
    onTick: async () => {
      if (!tenant?.tenantId) return;
      const { response, payload } = await fetchInboxJson<{ synced?: number; profilesUpdated?: number }>((signal) => authedFetch(
        `/api/tenant/${tenant.tenantId}/chats/sync-meta`, { method: "POST", signal }), 120000);
      if (response.ok && (Number(payload.synced || 0) > 0 || Number(payload.profilesUpdated || 0) > 0)) await loadChats({ silent: true, preserveExisting: true });
    },
    fastIntervalMs: 60000,
    slowIntervalMs: 180000,
    source: "inbox-meta-recovery",
    refreshOnResume: true,
  });

  const selectedChat = useMemo(
    () => chats.find(item => item.id === selectedChatId) || (detail?.chat?.id === selectedChatId ? detail.chat : null),
    [chats, selectedChatId, detail]
  );

  const latestOutgoingMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) if (messages[index].sender === "agent") return messages[index].id;
    return null;
  }, [messages]);

  const activeChatRecord = detail?.chat?.id === selectedChat?.id ? (detail?.chat ?? null) : selectedChat;
  const activeChat = useMemo(() => activeChatRecord ? presentChat(activeChatRecord) : null, [activeChatRecord, presentChat]);
  const activeChatOwnerName = activeChat?.assignedUserName || activeChat?.ownerName || "Sem responsável";
  const automaticContactBlocked = activeChat?.automaticContactBlocked === true || selectedChat?.automaticContactBlocked === true;
  const aiPaused = useMemo(() => isAiPaused(activeChat), [activeChat]);
  const aiStateDescription = useMemo(() => getAiStateDescription(activeChat), [activeChat]);
  const awaitingHuman = aiPaused && activeChat?.aiState?.pauseReason === "handoff_requested";
  const humanOwnerId = activeChat?.aiState?.humanOwnerUserId;
  const commercialAgentActive = commercialExecution?.status === "active" && commercialCase?.owner?.kind === "agent" && !commercialCase.humanOverride;
  const commercialHumanActive = Boolean(commercialExecution && (commercialCase?.owner?.kind === "human" || commercialCase?.humanOverride));
  const attendance = activeChat && inboxAttendanceState({
    status: activeChat.status,
    group: activeChat.isGroup,
    automaticContactBlocked,
    opportunityUnlinked: activeChat.opportunityUnlinked,
    awaitingHuman,
    humanOwned: commercialHumanActive || Boolean(humanOwnerId),
    commercialAgentActive,
    commercialExecution: commercialExecution?.status,
    chatPaused: aiPaused,
    companyPaused: currentAiSettings?.responsePaused,
    companyEnabled: currentAiSettings?.enabled,
    testRestricted: aiTestChatIds === null ? undefined : !aiTestChatIds.includes(activeChat.id),
  });
  const canManageScheduledFollowUp = canOperate && hasModule("crm") && activeChat?.id === selectedChatId &&
    Boolean(activeChat?.leadId) && !activeChat?.isGroup && ["whatsapp", "site_chat"].includes(activeChat?.channel || "") &&
    (Boolean(activeChat?.commercialFollowUpId) ||
      (!automaticContactBlocked && !activeChat?.opportunityUnlinked && !["resolved", "archived", "closed", "merged"].includes(activeChat?.status || "")));
  const canTakeoverThread = canOperate && (!humanOwnerId || awaitingHuman && humanOwnerId === viewerId);
  const commercialWorkflow = commercialCase?.workflow
    ? COMMERCIAL_WORKFLOW_COPY[commercialCase.workflow.state] : null;
  const canReturnToCommercialAgent = Boolean(commercialExecution?.status === "active" && commercialCase &&
    (commercialCase.owner?.kind === "human" || commercialCase.humanOverride && !commercialCase.owner) &&
    (canManageQueue || commercialCase.owner?.id === tenant?.userId) && canOperate && activeChat &&
    !automaticContactBlocked && !activeChat.opportunityUnlinked && !activeChat.isGroup &&
    activeChat.status !== "resolved" && activeChat.status !== "archived");
  const aiRetryAvailable = !automaticContactBlocked && shouldOfferAiRetry(activeChat);
  const activeChannelConfig = useMemo(
    () => channelsScope && channelsScope === activeChannelsScope
      ? tenantChannels.find((channel) => channel.id === activeChat?.channelId &&
        (!activeChat?.channel || channel.type === activeChat.channel)) || null : null,
    [activeChat?.channel, activeChat?.channelId, activeChannelsScope, channelsScope, tenantChannels]
  );
  const channelIdentity = resolveInboxChannelIdentity(activeChat, selectedChat, activeChannelConfig);
  const channelIssue = inboxThreadChannelIssue(activeChannelConfig);
  const channelSendBlocked = channelIssue?.blocksSending === true;
  const channelIssueScope = JSON.stringify([arrivalScope, activeChannelConfig?.id]);
  const channelCheckStartedHere = channelIssueScope === channelCheckedScope;
  const canReconnectConversation = channelSendBlocked && whatsAppAllowed && !!activeChannelConfig && !!tenant?.userId &&
    canPairInboxChannel(activeChannelConfig, { userId: tenant.userId, canManageChannels, canManagePersonalChannel });
  const canReviewPersonalChannel = !canManageChannels && canManagePersonalChannel && activeChannelConfig?.type === "whatsapp" &&
    activeChannelConfig.channelScope === "personal" && activeChannelConfig.ownerUserId === tenant?.userId;
  const channelsSettingsHref = tenant?.tenantId && (canManageChannels || canReviewPersonalChannel)
    ? inboxChannelSettingsHref(tenant.tenantId, selectedChatId, { channelId: activeChannelConfig?.id, personal: canReviewPersonalChannel }) : null;
  const whatsappWindowClosed = requiresWhatsAppTemplate({
    channel: channelIdentity.channel, provider: channelIdentity.provider,
    requiresTemplate: activeChat?.requiresTemplate,
    lastInboundAt: toDate(activeChat?.lastClientMessageAt)?.getTime(),
  });
  const activeChannel = channelIdentity.channel?.trim().toLowerCase() || "whatsapp";
  const canSendMediaInChat = activeChannel === "whatsapp" && !whatsappWindowClosed;
  const cloudAttachments = isWhatsAppCloudProvider(channelIdentity.provider);
  const attachmentLimits = inboxAttachmentLimits(cloudAttachments);
  const firstAttachment = mediaFiles[0];
  const longAttachmentCaption = Boolean(firstAttachment && firstAttachment.caption === undefined &&
    !firstAttachment.attempt && messageText.trim().length > INBOX_ATTACHMENT_CAPTION_LIMIT);
  const recordingBusy = recordingAudio || requestingMicrophone;
  useEffect(() => {
    if (recordingBusy && (!canOperate || !canSendMediaInChat || composerMode !== "message")) cancelAudioRecording();
  }, [canOperate, canSendMediaInChat, cancelAudioRecording, composerMode, recordingBusy]);
  const handoffNotifyHint = useMemo(
    () => getHandoffNotifyStatusHint(activeChat?.aiState?.lastHandoffNotifyStatus),
    [activeChat?.aiState?.lastHandoffNotifyStatus]
  );

  const matchingChats = useMemo(() => {
    if (!hasCurrentChatList) return [];
    const normalizedSearch = listSearch.toLowerCase();
    return chats.filter((chat) => {
      if (conversationTypeFilter === "groups" && !chat.isGroup) return false;
      if (conversationTypeFilter === "contacts" && chat.isGroup) return false;
      if (statusFilter !== "all" && (chat.status || "open") !== statusFilter) return false;
      if (waitingCustomerOnly && getConversationResponseState(chat).label !== "Aguardando cliente") return false;
      if (priorityFilter !== "all" && (chat.priority || "low") !== priorityFilter) return false;
      if (channelFilter !== "all" && (chat.channel || "whatsapp").toLowerCase() !== channelFilter.toLowerCase()) return false;
      if (channelInstanceFilter !== "all" && String(chat.channelId || "") !== channelInstanceFilter) return false;
      const temperature = String(chat.leadTemperature || chat.leadHeat || "").trim().toLowerCase();
      const normalizedTemperature = ["hot", "quente", "alta", "high"].includes(temperature)
        ? "hot"
        : ["warm", "morno", "media", "medium"].includes(temperature)
          ? "warm"
          : ["cold", "frio", "baixa", "low"].includes(temperature)
            ? "cold"
            : "";
      if (temperatureFilter !== "all" && normalizedTemperature !== temperatureFilter) return false;
      if (queueFilter === "unassigned" && !isOpenUnassignedConversation(chat)) return false;
      if (queueFilter === "sla_breached" || queueFilter === "awaiting_reply") {
        const { state } = inboxResponseState(chat);
        if (state !== "late" && (queueFilter === "sla_breached" || state !== "waiting")) return false;
      } else if (queueFilter !== "all" && queueFilter !== "unassigned" && (chat.queueStatus || "open") !== queueFilter) {
        return false;
      }
      if (aiFilter === "ai_active" && isAiPaused(chat)) return false;
      if (aiFilter === "ai_paused" && !isAiPaused(chat)) return false;
      if (aiFilter === "human_owned" && !chat.aiState?.humanOwnerUserId) return false;
      if (
        assignedUserFilter !== "all" &&
        String(chat.assignedTo || chat.ownerId || "").trim() !== assignedUserFilter
      ) {
        return false;
      }
      if (leadIdFromQuery && chat.leadId !== leadIdFromQuery) return false;

      if (!normalizedSearch) return true;
      const haystack = [
        chat.contactName,
        chat.contactPhone,
        chat.contactCompany,
        chat.channel,
        chat.lastMessage,
        chat.ownerName,
        chat.assignedUserName,
        ...(chat.tags || []),
      ]
        .join(" ")
        .toLowerCase();

      return haystack.includes(normalizedSearch);
    });
  }, [conversationTypeFilter, aiFilter, assignedUserFilter, channelFilter, channelInstanceFilter, chats, hasCurrentChatList, listSearch, leadIdFromQuery, priorityFilter, queueFilter, statusFilter, temperatureFilter, waitingCustomerOnly]);

  const unreadChats = useMemo(() => matchingChats.filter(chat => inboxUnreadCount(chat.unreadCount)), [matchingChats]);
  const filteredChats = unreadOnly ? unreadChats : matchingChats;
  const selectedVisibleChatIds = !canOperate || waitingForChatList ? [] : selectedChatIds.filter(id => filteredChats.some(chat => chat.id === id));

  useEffect(() => {
    const id = returnFocusChatId.current;
    if (selectedChatId || waitingForChatList || !id) return;
    const frame = requestAnimationFrame(() => {
      const workspace = conversationWorkspaceRef.current;
      const row = workspace?.querySelector<HTMLButtonElement>(`[data-inbox-chat="${CSS.escape(id)}"]`);
      const target = row || workspace?.querySelector<HTMLElement>("h1");
      target?.focus({ preventScroll: true });
      if (row && document.activeElement === row) row.scrollIntoView({ block: "nearest" });
      setQueueReturnNotice(!row && hasCurrentChatList ? { id, scope: selectionScope } : null);
      returnFocusChatId.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [filteredChats, hasCurrentChatList, selectedChatId, selectionScope, waitingForChatList]);

  function returnToQueue() {
    returnFocusChatId.current = selectedChatId;
    dismissedLeadLink.current = leadLinkScope;
    setQueueReturnNotice(null);
    setSelectedChatId(null);
  }

  const availableChannelInstances = useMemo(() => {
    const usedIds = new Set(chats.map((chat) => String(chat.channelId || "")).filter(Boolean));
    return tenantChannels
      .filter((channel) => usedIds.has(channel.id) || channel.status === "active")
      .map((channel) => ({
        id: channel.id,
        label: [channel.displayName || formatChannelLabel(channel.type), channel.phoneNumber, channel.ownerUserName]
          .filter(Boolean)
          .join(" · "),
      }));
  }, [chats, tenantChannels]);

  const distinguishChannels = useMemo(() => availableChannelInstances.length > 1 ||
    new Set(chats.map(chat => chat.channelId).filter(Boolean)).size > 1, [availableChannelInstances, chats]);
  const availableOutboundWhatsApps = useMemo(
    () => tenantChannels.filter((channel) => channel.type === "whatsapp" && channel.status === "active"),
    [tenantChannels]
  );

  useEffect(() => {
    if (outboundChannelId && availableOutboundWhatsApps.some((channel) => channel.id === outboundChannelId)) return;
    setOutboundChannelId(availableOutboundWhatsApps[0]?.id || "");
  }, [availableOutboundWhatsApps, outboundChannelId]);

  const availableChannels = useMemo(() => {
    const configuredChannels = tenantChannels
      .filter((channel) => {
        const type = String(channel.type || "").trim().toLowerCase();
        if (!INBOX_CHANNEL_SET.has(type)) return false;
        const status = String(channel.status || "").toLowerCase();
        const connectionStatus = String(channel.connectionStatus || "").toLowerCase();
        return status === "active" || ["connected", "ready", "webhook_pending"].includes(connectionStatus);
      })
      .map((channel) => String(channel.type || "").trim().toLowerCase());
    const chatChannels = chats.map((chat) => (chat.channel || "whatsapp").trim().toLowerCase()).filter(Boolean);
    return Array.from(new Set([...INBOX_CHANNEL_ORDER, ...configuredChannels, ...chatChannels])).sort((a, b) => {
      const aIndex = INBOX_CHANNEL_ORDER.indexOf(a as (typeof INBOX_CHANNEL_ORDER)[number]);
      const bIndex = INBOX_CHANNEL_ORDER.indexOf(b as (typeof INBOX_CHANNEL_ORDER)[number]);
      if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex);
      return a.localeCompare(b, "pt-BR");
    });
  }, [chats, tenantChannels]);

  const availableAssignees = useMemo(() => {
    return Array.from(
      chats.reduce((acc, chat) => {
        const userId = String(chat.assignedTo || chat.ownerId || "").trim();
        const userName = String(chat.assignedUserName || chat.ownerName || "").trim();
        if (!userId) return acc;
        acc.set(userId, userName || "Responsavel");
        return acc;
      }, new Map<string, string>())
    ).map(([userId, name]) => ({ userId, name }));
  }, [chats]);

  function removeMediaSelection(id: string) {
    setMediaFiles((current) => {
      const removed = current.find((media) => media.id === id);
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      return current.filter((media) => media.id !== id);
    });
  }

  function openAttachmentPicker() {
    if (window.matchMedia("(max-width: 639px), (pointer: coarse)").matches && attachmentDialogRef.current?.showModal) {
      attachmentDialogRef.current.showModal();
    } else {
      fileInputRef.current?.click();
    }
  }

  function handleFilesSelected(files: FileList | null) {
    if (!files?.length) return;
    const notices: string[] = [];
    let overflow = 0;
    setMediaFiles(current => {
      const next = [...current];
      Array.from(files).forEach(file => {
        const result = prepareInboxAttachment(file, cloudAttachments);
        if (result.error) {
          notices.push(`“${file.name || "Arquivo"}” não foi anexado. ${result.error}`);
        } else if (next.length >= INBOX_ATTACHMENT_COUNT) {
          overflow++;
        } else if (result.file) {
          next.push({
            id: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            file: result.file,
            previewUrl: /^(image|video|audio)\//.test(result.file.type) ? URL.createObjectURL(result.file) : "",
          });
        }
      });
      return next;
    });
    if (overflow) notices.unshift(`Limite de ${INBOX_ATTACHMENT_COUNT} anexos por envio. ${overflow === 1 ? "Um arquivo ficou de fora." : `${overflow} arquivos ficaram de fora.`}`);
    setAttachmentNotices(notices);
  }

  function appendEmoji(emoji: string) {
    const input = messageInputRef.current;
    if (!input) return;
    const { selectionStart, selectionEnd, value } = input;
    emojiCaret.current = { input, offset: selectionStart + emoji.length };
    emojiDialogRef.current?.close();
    setEmojiOpen(false);
    setConfirmedTextScope(null);
    setMessageText(value.slice(0, selectionStart) + emoji + value.slice(selectionEnd));
    input.focus({ preventScroll: true });
  }

  async function startAudioRecording() {
    if (!canOperate || !selectedChatId || recordingBusy || !canSendMediaInChat || mediaFiles.length >= INBOX_ATTACHMENT_COUNT) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setRecordingNotice("Este navegador não permite gravar aqui. Você pode anexar um áudio pelo clipe.");
      return;
    }

    const recordingContext = selectedChatContextRef.current;
    if (recordingContext.chatId !== selectedChatId || recordingContext.tenantId !== tenant?.tenantId) return;
    const gate = recordingGateRef.current;
    const recordingToken = gate.begin();
    if (recordingToken === null) return;
    setError(null);
    setRecordingNotice(null);
    setRequestingMicrophone(true);
    let acquiredStream: MediaStream | null = null;
    try {
      const stream = await acquireInboxRecordingStream(gate, recordingToken, () => navigator.mediaDevices.getUserMedia({ audio: true }));
      if (!stream) return;
      acquiredStream = stream;
      if (selectedChatContextRef.current !== recordingContext) {
        stream.getTracks().forEach((track) => track.stop());
        gate.finish(recordingToken);
        return;
      }
      if (document.visibilityState === "hidden") {
        stream.getTracks().forEach(track => track.stop());
        cancelAudioRecording();
        setRecordingNotice("Volte à conversa e toque em Gravar áudio para começar.");
        return;
      }
      const mimeType = getSupportedAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      let stoppedFor: InboxRecordingInterruption | "review" | null = null;
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (gate.isCurrent(recordingToken) && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (!gate.isCurrent(recordingToken)) return;
        cancelAudioRecording();
        setRecordingNotice("A gravação foi interrompida. Confira o microfone e tente novamente.");
      };
      recorder.onstop = () => {
        if (!gate.isCurrent(recordingToken)) return;
        gate.finish(recordingToken);
        releaseAudioDevice();
        const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || "audio/webm" });
        setRecordingAudio(false);
        if (selectedChatContextRef.current !== recordingContext) return;
        if (blob.size === 0) {
          setRecordingNotice("A gravação ficou vazia. Confira o microfone e tente novamente.");
          return;
        }
        const extension = audioExtensionForMime(blob.type || recorder.mimeType);
        const file = new File([blob], `audio-${Date.now()}.${extension}`, { type: blob.type || "audio/webm" });
        const requestId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        if (file.size > attachmentLimits.audio * 1024 * 1024) {
          setRecordingNotice("O áudio ultrapassou o tamanho permitido. Grave uma mensagem mais curta.");
          return;
        }
        setMediaFiles((current) => {
          if (current.length >= INBOX_ATTACHMENT_COUNT) return current;
          return [...current, { id: requestId, file, previewUrl: URL.createObjectURL(file), caption: "", recorded: true }];
        });
        if (stoppedFor !== "review") {
          setRecordingNotice(stoppedFor === "background"
            ? "A gravação parou quando você saiu da tela. Ouça o trecho antes de enviar."
            : "O microfone foi interrompido. Ouça o trecho antes de enviar.");
        }
      };

      recorder.start();
      finishRecording.current = (reason) => {
        if (stoppedFor || !gate.isCurrent(recordingToken) || recorder.state === "inactive") return;
        stoppedFor = reason;
        try { recorder.stop(); }
        catch {
          cancelAudioRecording();
          setRecordingNotice("Não foi possível concluir a gravação. Tente novamente.");
        }
      };
      removeRecordingListeners.current = watchInboxRecordingInterruptions(document, stream.getAudioTracks(), finishRecording.current);
      setRecordingAudio(true);
      setError(null);
    } catch (error) {
      if (!gate.isCurrent(recordingToken)) return;
      if (!mediaRecorderRef.current) acquiredStream?.getTracks().forEach(track => track.stop());
      cancelAudioRecording();
      setRecordingNotice(inboxMicrophoneError(error));
    } finally {
      if (gate.isLatest(recordingToken)) setRequestingMicrophone(false);
    }
  }

  async function handleCopyMessage(message: MessageItem) {
    const text = message.audioTranscript?.status === "ready" ? message.audioTranscript.text : getMessagePreview(message);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setError("Nao foi possivel copiar a mensagem.");
    }
  }

  async function handleCopyLeadDocument(document: LeadDocument) {
    try {
      await navigator.clipboard.writeText(getLeadDocumentBody(document));
    } catch {
      setError("Nao foi possivel copiar o documento.");
    }
  }

  async function handleReactToMessage(messageId: string, emoji: string) {
    if (!tenant?.tenantId || !selectedChatId || !canOperate) return;
    setError(null);
    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/chats/${selectedChatId}/messages/${messageId}/reaction`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ emoji }),
        }
      );
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao reagir a mensagem.");
        return;
      }
      await refreshSelected(true);
    } catch {
      setError("Falha ao reagir a mensagem.");
    }
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !selectedChatId || !messageText.trim() || !canOperate || sending || textSendInFlight.current ||
      requiresSignIn || noticeSendBlocked || channelSendBlocked) return;
    if (navigator.onLine === false) {
      setIsOffline(true);
      return;
    }
    if (whatsappWindowClosed) {
      setError("A janela de 24h do WhatsApp encerrou. Use o envio de follow-up aprovado logo abaixo.");
      return;
    }

    const normalizedText = messageText.trim();
    const sendChatId = selectedChatId;
    const sendTenantId = tenant.tenantId;
    const isCurrent = () => selectedChatContextRef.current.chatId === sendChatId
      && selectedChatContextRef.current.tenantId === sendTenantId;
    textSendInFlight.current = true;
    setSending(true);
    setConfirmedTextScope(null);
    setError(null);
    try {
      const attempt = beginTextAttempt(normalizedText, replyTo?.id || null);
      const { response: res, payload } = await fetchInboxJson<{ ok?: boolean; error?: string; code?: string; clientRequestId?: string; messageId?: string }>((signal) => authedFetch(`/api/tenant/${sendTenantId}/chats/${sendChatId}/send`, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: normalizedText,
          replyToId: attempt.replyToId,
          clientRequestId: attempt.id,
          postSaleProof: attempt.postSaleProof,
          appointmentNoticeProof: attempt.appointmentNoticeProof,
        }),
      }));
      if (res.status >= 400 && res.status < 500) {
        if (!attempt.reused && ![408, 429].includes(res.status)) acknowledgeTextAttempt(attempt.draftKey, attempt.id, false);
        if (payload.code === "APPOINTMENT_NOTICE_CHANGED" && attempt.appointmentNoticeProof && isCurrent()) {
          setNoticeNeedingRefresh({scope: arrivalScope, proof: attempt.appointmentNoticeProof});
          return;
        }
        if (res.status === 401 && isCurrent()) {
          setExpiredSessionScope(activeChannelsScope);
          return;
        }
        if (isCurrent()) setError(payload.error || "Não foi possível enviar a mensagem.");
        return;
      }
      if (!res.ok || !payload.ok || payload.clientRequestId !== attempt.id || !payload.messageId) throw new Error("Envio sem confirmação.");

      acknowledgeTextAttempt(attempt.draftKey, attempt.id);
      if (isCurrent()) {
        setReplyTo(null);
        await refreshSelected(true);
        if (isCurrent()) scrollMessagesToBottom("smooth");
      }
    } catch {
      if (isCurrent()) void refreshSelected(true).catch(() => undefined);
    } finally {
      textSendInFlight.current = false;
      setSending(false);
    }
  }

  async function handleRetryOutbound(message: MessageItem, confirmedNotDelivered: boolean) {
    if (!tenant?.tenantId || !message.outboundJobId || !canOperate) return;
    if (message.deliveryErrorCode === "APPOINTMENT_NOTICE_CHANGED" && message.appointmentNoticeId) {
      setNoticeReviewTarget({scope: arrivalScope, id: message.appointmentNoticeId});
      setComposerMode("message");
      setError(null);
      return;
    }
    if (channelSendBlocked) return;
    if (confirmedNotDelivered && !window.confirm("Confirme somente se a mensagem realmente nao chegou ao cliente. Reenviar pode gerar duplicidade se ela ja tiver sido entregue.")) return;
    setRetryingOutboundJobId(message.outboundJobId);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/outbound-queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: message.outboundJobId, confirmedNotDelivered }),
      });
      const payload = await res.json() as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Nao foi possivel reprocessar o envio.");
        return;
      }
      await refreshSelected(true);
    } catch {
      setError("Nao foi possivel reprocessar o envio.");
    } finally {
      setRetryingOutboundJobId(null);
    }
  }

  async function handleStartLeadConversation(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !leadIdFromQuery || !messageText.trim() || !canOperate || sending || requiresSignIn) return;
    if (!outboundChannelId) { setError("Selecione um WhatsApp ativo antes de iniciar a conversa."); return; }
    if (navigator.onLine === false) { setError("Sem conexao. Seu texto foi mantido; tente novamente quando a rede voltar."); return; }

    const attempt = beginTextAttempt(messageText.trim(), null, { channelId: outboundChannelId || null });
    if (attempt.channelId !== outboundChannelId) {
      setError("Esta tentativa pertence ao WhatsApp selecionado anteriormente. Selecione o canal original para verificar o envio sem duplicar.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const { response: res, payload } = await fetchInboxJson<{ chatId?: string | null; requiresTemplate?: boolean; error?: string }>((signal) => authedFetch(`/api/tenant/${tenant.tenantId}/whatsapp/send`, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: leadIdFromQuery, text: attempt.text, channelId: attempt.channelId || undefined, clientRequestId: attempt.id }),
      }));
      if (!res.ok || !payload.chatId) {
        if (res.status === 401 && isActiveDraft(attempt.draftKey)) {
          setExpiredSessionScope(activeChannelsScope);
          return;
        }
        if (isActiveDraft(attempt.draftKey)) setError(payload.error || "Falha ao iniciar a conversa. Confira se o WhatsApp esta conectado.");
        return;
      }

      const completed = completeLeadStart(attempt.draftKey, attempt.id, payload.chatId, payload.requiresTemplate !== true);
      if (!completed.applied || !isActiveDraft(attempt.draftKey)) return;
      await loadChats({ silent: true });
      if (!isActiveDraft(attempt.draftKey)) return;
      setSelectedChatId(payload.chatId);
      if (payload.requiresTemplate) {
        setError("A API oficial exige um template aprovado para iniciar a conversa. Selecione o template abaixo e envie.");
      }
      if (!completed.moved) setError("O rascunho existente da conversa foi mantido. O texto de origem continua salvo no lead.");
    } catch {
      if (isActiveDraft(attempt.draftKey)) setError("Nao foi possivel confirmar o inicio da conversa. Seu texto foi mantido; tente novamente com seguranca.");
    } finally {
      setSending(false);
    }
  }

  async function sendMediaFile(file: File, attempt: InboxMediaAttempt, clientRequestId: string,
    retrying: boolean, transfer: { progress(value: number): void; checkingReceipt(value: boolean): void }) {
    if (!tenant?.tenantId || !selectedChatId || !canOperate) throw new Error("Conversa indisponível para envio.");
    if (!navigator.onLine) throw new Error("Sem conexão. O arquivo foi mantido para uma nova tentativa.");
    if (whatsappWindowClosed) throw new Error("A janela do WhatsApp encerrou. Use um modelo aprovado.");
    const assertCurrentAccount = () => {
      if (auth.currentUser?.uid !== tenant.userId) throw new Error("Entre novamente para retomar o envio deste arquivo.");
    };
    const { caption, replyToId } = attempt;
    transfer.progress(0);
    const mediaType = inboxAttachmentMediaType(file);
    const shouldUploadDirectly = mediaType === "video" || file.size >= 3 * 1024 * 1024;
    const chatUrl = `/api/tenant/${tenant.tenantId}/chats/${selectedChatId}`;

    const sendThroughPanel = () => {
      assertCurrentAccount();
      const form = new FormData();
      form.append("file", file);
      form.append("clientRequestId", clientRequestId);
      if (caption.trim()) form.append("caption", caption.trim());
      if (replyToId) form.append("replyToId", replyToId);
      return fetchInboxJson<InboxMediaSendResponse["payload"]>((signal) => authedFetch(`${chatUrl}/send-media`, {
        method: "POST",
        signal,
        body: form,
      }), 60000);
    };

    const send = async () => {
      if (!shouldUploadDirectly) return sendThroughPanel();
      assertCurrentAccount();
      const storagePath = `chat-media/${tenant.tenantId}/${selectedChatId}/${tenant.userId}/${clientRequestId}.${safeUploadExtension(file.name)}`;
      return sendInboxDirectMedia({
        attempt, file, storagePath,
        probeUploaded: () => probeInboxUploadedObject(() => getMetadata(storageRef(storage, storagePath))),
        allowPanelFallback: canFallbackInboxVideoUpload(mediaType, file.size, false),
        upload: async () => {
          assertCurrentAccount();
          const uploadTask = uploadBytesResumable(storageRef(storage, storagePath), file, {
            contentType: file.type || "application/octet-stream",
            customMetadata: {
              tenantId: tenant.tenantId,
              chatId: selectedChatId,
              uploadedBy: tenant.userId,
            },
          });
          await waitForInboxUpload(uploadTask, transfer.progress);
        },
        sendStored: async () => {
          const contentSha256 = await inboxMediaContentSha256(file);
          assertCurrentAccount();
          return fetchInboxJson<InboxMediaSendResponse["payload"]>((signal) => authedFetch(`${chatUrl}/send-stored-media`, {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              storagePath,
              contentSha256,
              mediaType,
              filename: file.name,
              caption: caption.trim(),
              replyToId,
              clientRequestId,
            }),
          }), 60000);
        },
        sendPanel: () => { transfer.progress(0); return sendThroughPanel(); },
      });
    };

    const findReceipt = async () => {
      transfer.checkingReceipt(true);
      try {
        assertCurrentAccount();
        const params = new URLSearchParams({ pendingMedia: clientRequestId });
        const { response, payload } = await fetchInboxJson<{ mediaReceipt?: InboxMediaReceipt | null } | null>(
          signal => authedFetch(`${chatUrl}/messages?${params}`, { signal, cache: "no-store" }), 6000,
        );
        const receipt = payload?.mediaReceipt;
        return response.ok && typeof receipt?.messageId === "string" && Boolean(receipt.messageId.trim()) &&
          receipt.requestId === clientRequestId &&
          receipt.mediaType === mediaType && receipt.caption === caption.trim() && receipt.replyToId === replyToId &&
          receipt.contentSha256 === await inboxMediaContentSha256(file);
      } catch {
        return false;
      } finally {
        transfer.checkingReceipt(false);
      }
    };
    return submitInboxMediaWithReceipt({ requestId: clientRequestId, retrying, send, findReceipt });
  }

  async function handleSendMedia(event: { preventDefault(): void }, includeCaption = true) {
    event.preventDefault();
    if (!mediaFiles.length || !canOperate || !tenant?.tenantId || !selectedChatId || requiresSignIn || channelSendBlocked) return;
    if (navigator.onLine === false) {
      setIsOffline(true);
      return;
    }
    if (postSaleProof || appointmentNoticeProof) {
      setError(appointmentNoticeProof ? "Remova o anexo para enviar a confirmação como texto."
        : "Envie o retorno como texto. Remova o anexo para enviar o rascunho.");
      return;
    }
    if (includeCaption && longAttachmentCaption) return;
    const invalidAttachments = mediaFiles.flatMap(({ file }) => {
      const { error } = prepareInboxAttachment(file, cloudAttachments);
      return error ? [`“${file.name || "Arquivo"}” ficou no rascunho. ${error}`] : [];
    });
    if (invalidAttachments.length) {
      setAttachmentNotices(invalidAttachments);
      return;
    }
    const transfer = beginTransfer();
    if (!transfer) return;
    setError(null);
    setAttachmentNotices([]);
    setConfirmedMediaScope(null);
    const mediaContext = selectedChatContextRef.current;
    const mediaDraftKey = inboxDraftKey(tenant.tenantId, tenant.userId, `chat:${selectedChatId}`);
    let acknowledgedFirstFile: InboxMediaAttempt | null = null;
    let queuedForDelivery = false;
    let error: string | undefined;
    try {
      for (const [index, media] of mediaFiles.entries()) {
        if (!transfer.isCurrent()) break;
        const composerCaption = includeCaption && index === 0 && media.caption === undefined ? messageText : null;
        const attempt = beginMediaAttempt(media.id, { caption: media.caption ?? composerCaption ?? "",
          replyToId: replyTo?.id || null, composerText: composerCaption });
        if (!attempt) break;
        const outcome = await sendMediaFile(media.file, attempt, media.id, Boolean(media.attempt), transfer);
        if (!transfer.isCurrent()) break;
        queuedForDelivery = true;
        if (index === 0) acknowledgedFirstFile = attempt;
        removeMediaSelection(media.id);
        if (media.recorded && selectedChatContextRef.current === mediaContext) setRecordingNotice(null);
        if (outcome === "recovered" && selectedChatContextRef.current === mediaContext && isActiveDraft(mediaDraftKey)) {
          setConfirmedMediaScope(arrivalScope);
        }
      }
    } catch (failure) {
      error = describeInboxMediaFailure(failure);
    } finally {
      if (acknowledgedFirstFile && transfer.isCurrent()) {
        const { composerText, replyToId } = acknowledgedFirstFile;
        if (composerText !== null) setMessageText(current => clearAcknowledgedMediaCaption(current, composerText));
        if (isActiveDraft(mediaDraftKey)) setReplyTo(current => (current?.id || null) === replyToId ? null : current);
      }
      transfer.finish(error);
      if (queuedForDelivery && selectedChatContextRef.current === mediaContext && isActiveDraft(mediaDraftKey)) {
        void refreshSelected(true).then(() => {
          if (selectedChatContextRef.current === mediaContext) scrollMessagesToBottom("smooth");
        }).catch(() => { /* The normal Inbox updates will reflect the accepted send. */ });
      }
    }
  }

  function handleComposerSubmit(event: FormEvent) {
    if (recordingAudio || requestingMicrophone || requiresSignIn) {
      event.preventDefault();
      return;
    }
    if (mediaFiles.length) {
      void handleSendMedia(event);
      return;
    }
    void handleSend(event);
  }

  async function handleToggleAi() {
    if (activeChat?.isGroup) { setError("Respostas automaticas da IA ficam desativadas em grupos."); return; }
    if (!tenant?.tenantId || !selectedChatId || !canOperate || commercialExecution || automaticContactBlocked) return;

    setUpdatingAi(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${selectedChatId}/ai-state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: aiPaused ? "resume" : "pause",
          pausedMinutes: 240,
        }),
      });
      const payload = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao atualizar estado da IA.");
        if (payload.code === "contact_opt_out") await refreshSelected(true);
        return;
      }

      await refreshSelected(true);
    } catch {
      setError("Falha ao atualizar estado da IA.");
    } finally {
      setUpdatingAi(false);
    }
  }

  async function handleReturnToQueue() {
    if (!tenant?.tenantId || !selectedChatId || !canOperate || updatingAi) return;
    setUpdatingAi(true);
    setError(null);
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string }>((signal) => authedFetch(
        `/api/tenant/${tenant.tenantId}/chats/${selectedChatId}`, {
          method: "PATCH", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assignedUserId: null }),
        }));
      if (!response.ok) { setError(payload.error || "Não foi possível devolver à fila."); return; }
      if (!canManageQueue) {
        // Returning ownership also removes this attendant's access to the thread.
        // Close it before refreshing instead of presenting the expected 403 as a failure.
        setSelectedChatId(null);
        setShowDetailsDrawer(false);
        await loadChats({ silent: true, preserveExisting: false });
      } else await refreshSelected(true);
    } catch { setError("Não foi possível confirmar a devolução. Atualize a conversa."); }
    finally { setUpdatingAi(false); }
  }

  async function handleReturnToCommercialAgent() {
    const selection = selectedChatContextRef.current;
    const tenantId = tenant?.tenantId, chatId = selectedChatId, currentCase = commercialCase;
    const scope = selection.controller?.signal;
    if (!tenantId || !chatId || !currentCase || !scope || scope.aborted || !canReturnToCommercialAgent || updatingAi ||
        selection.tenantId !== tenantId || selection.chatId !== chatId) return;
    if (!window.confirm("A IA retoma o atendimento na próxima mensagem do cliente, usando o histórico da oportunidade vinculada. Devolver à IA?")) return;
    const key = JSON.stringify([tenantId, chatId, currentCase.caseId, currentCase.version]);
    const attempt = commercialReturnAttempt.current?.key === key ? commercialReturnAttempt.current : { key, transferId: crypto.randomUUID() };
    commercialReturnAttempt.current = attempt;
    setUpdatingAi(true);
    setError(null);
    const returnToAgent = () => fetchInboxJson<{ error?: string }>((signal) => authedFetch(
      `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/commercial-handoff`, {
        method: "POST", signal: AbortSignal.any([scope, signal]), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caseId: currentCase.caseId, expectedVersion: currentCase.version,
          transferId: attempt.transferId }),
      }));
    try {
      const { response, payload } = await returnToAgent().catch((error) => {
        if (scope.aborted || !navigator.onLine || !(error instanceof TypeError || error instanceof InboxRequestTimeoutError)) throw error;
        return returnToAgent();
      });
      if (commercialReturnAttempt.current === attempt && (response.ok || response.status === 409)) commercialReturnAttempt.current = null;
      if (selectedChatContextRef.current !== selection) return;
      if (!response.ok) {
        setError(payload.error || "Não foi possível devolver a conversa à IA.");
        if (response.status === 409) await refreshSelected(true);
        return;
      }
      if (!canManageQueue) {
        setSelectedChatId(null);
        setShowDetailsDrawer(false);
        await loadChats({ silent: true, preserveExisting: false });
      } else await refreshSelected(true);
    } catch {
      if (selectedChatContextRef.current === selection) setError("Atualize a conversa para conferir se ela foi devolvida à IA.");
    } finally { setUpdatingAi(false); }
  }

  async function handleTakeover() {
    const selection = selectedChatContextRef.current;
    const tenantId = tenant?.tenantId, chatId = selectedChatId, userId = tenant?.userId;
    const scope = selection.controller?.signal;
    if (!tenantId || !chatId || !userId || !scope || scope.aborted || !canOperate || updatingAi ||
      selection.tenantId !== tenantId || selection.chatId !== chatId) return;
    const isCurrent = () => selectedChatContextRef.current === selection && !scope.aborted;
    const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(chatId)}/ai-state`;
    type State = NonNullable<ChatAiState> & { tenantId: string; chatId: string };
    const isConversationState = (state?: State): state is State =>
      state?.tenantId === tenantId && state.chatId === chatId;
    const request = (method: "GET" | "POST") => fetchInboxJson<{ state?: State; error?: string }>(signal =>
      authedFetch(endpoint, {
        method, signal: AbortSignal.any([scope, signal]),
        ...(method === "POST" ? { headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "takeover", pausedMinutes: 240 }) } : {}),
      }));

    setUpdatingAi(true);
    setError(null);
    try {
      if (!takeoverNeedsReview) {
        const result = await request("POST").catch(() => null);
        if (!isCurrent()) return;
        if (result && !result.response.ok && result.response.status < 500) {
          setError(result.payload.error || "Não foi possível assumir a conversa.");
          if ([403, 404, 409].includes(result.response.status)) await refreshSelected(true);
          return;
        }
        if (result?.response.ok && isConversationState(result.payload.state) &&
          result.payload.state.humanOwnerUserId === userId && result.payload.state.pauseReason === "human_takeover") {
          await refreshSelected(true);
          return;
        }
      }

      setTakeoverReviewScope(arrivalScope);
      const checked = await request("GET");
      if (!isCurrent()) return;
      if ([403, 404].includes(checked.response.status)) {
        setTakeoverReviewScope(null);
        await refreshSelected(true);
        return;
      }
      if (!checked.response.ok || !isConversationState(checked.payload.state)) throw new Error("Confirmação indisponível.");
      setTakeoverReviewScope(null);
      await refreshSelected(true);
      if (!isCurrent()) return;
      if (!checked.payload.state.humanOwnerUserId || checked.payload.state.pauseReason === "handoff_requested") {
        setError("A conversa ainda aguarda atendimento. Você pode tentar assumir de novo.");
      } else if (checked.payload.state.humanOwnerUserId !== userId) {
        setError("Outra pessoa da equipe consta como responsável.");
      }
    } catch {
      if (isCurrent()) {
        setTakeoverReviewScope(arrivalScope);
        setError("Ainda não foi possível confirmar o atendimento. Confira a situação antes de tentar assumir novamente.");
      }
    } finally {
      setUpdatingAi(false);
    }
  }

  async function handleRetryAi() {
    if (!tenant?.tenantId || !selectedChatId || !canOperate || automaticContactBlocked) return;

    setRetryingAi(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${selectedChatId}/ai-state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "retry",
        }),
      });
      const payload = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao reprocessar a ultima mensagem.");
        if (payload.code === "contact_opt_out") await refreshSelected(true);
        return;
      }

      await refreshSelected(true);
    } catch {
      setError("Falha ao reprocessar a ultima mensagem.");
    } finally {
      setRetryingAi(false);
    }
  }

  async function handleSaveMeta() {
    if (!tenant?.tenantId || !selectedChatId || !canOperate) return;

    setSavingMeta(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${selectedChatId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: metaForm.status,
          priority: metaForm.priority,
          assignedUserId: metaForm.assignedUserId || null,
          tags: normalizeTags(metaForm.tagsInput),
          photoUrl: metaForm.photoUrl.trim() || undefined,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao atualizar operacao da conversa.");
        return;
      }

      const savedPhotoUrl = metaForm.photoUrl.trim();
      if (savedPhotoUrl) {
        setChatListResult((current) => current && ({
          ...current,
          items: current.items.map((chat) =>
            chat.id === selectedChatId ? { ...chat, contactPhotoUrl: savedPhotoUrl } : chat
          ),
        }));
      }

      await refreshSelected(false);
    } catch {
      setError("Falha ao atualizar operacao da conversa.");
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleContactPhotoUpload(file: File) {
    if (!tenant?.tenantId || !canOperate) return;
    setUploadingContactPhoto(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await authedFetch(`/api/tenant/${tenant.tenantId}/contact-photo`, {
        method: "POST",
        body: form,
      });
      const payload = (await response.json()) as { photoUrl?: string; error?: string };
      if (!response.ok || !payload.photoUrl) {
        throw new Error(payload.error || "Falha ao subir foto.");
      }
      setMetaForm((current) => ({ ...current, photoUrl: payload.photoUrl || "" }));
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "Falha ao subir foto.");
    } finally {
      setUploadingContactPhoto(false);
    }
  }

  async function handleQuickStatus(nextStatus: string) {
    if (!tenant?.tenantId || !selectedChatId || !canOperate) return;

    setSavingMeta(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${selectedChatId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          priority: metaForm.priority,
          assignedUserId: metaForm.assignedUserId || null,
          tags: normalizeTags(metaForm.tagsInput),
          photoUrl: metaForm.photoUrl.trim() || undefined,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao atualizar status da conversa.");
        return;
      }

      setMetaForm((current) => ({ ...current, status: nextStatus }));
      await refreshSelected(false);
    } catch {
      setError("Falha ao atualizar status da conversa.");
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleCreateInternalNote(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !selectedChatId || !internalNoteText.trim() || !canOperate) return;

    setSavingNote(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/${selectedChatId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: internalNoteText.trim() }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao registrar nota interna.");
        return;
      }

      setInternalNoteText("");
      await refreshSelected(false);
    } catch {
      setError("Falha ao registrar nota interna.");
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDistributeQueue() {
    if (!tenant?.tenantId || !canManageQueue) return;

    setDistributing(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/chats/distribute`, {
        method: "POST",
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao distribuir fila.");
        return;
      }

      await refreshSelected(false);
    } catch {
      setError("Falha ao distribuir fila.");
    } finally {
      setDistributing(false);
    }
  }
  async function handleMoveLeadStage(nextStage?: string) {
    if (!tenant?.tenantId || !detail?.lead?.id || !canOperate) return;
    const stageToSave = nextStage || leadStage;
    if (nextStage) setLeadStage(nextStage);

    setSavingLeadStage(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${detail.lead.id}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: stageToSave }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao atualizar etapa do contato.");
        return;
      }

      await refreshSelected(false);
    } catch {
      setError("Falha ao atualizar etapa do contato.");
    } finally {
      setSavingLeadStage(false);
    }
  }

  async function handleQuickFollowUp(preset: "today" | "tomorrow" | "three_days") {
    if (!activeLead) return;
    const due = new Date(preset === "today" ? Date.now() + 3 * 60 * 60 * 1000 : Date.now());
    if (preset !== "today") {
      due.setDate(due.getDate() + (preset === "tomorrow" ? 1 : 3));
      due.setHours(10, 0, 0, 0);
    }
    await saveConversationTask("quick", {
      title: `Retornar contato com ${activeLead.nome || activeChat?.contactName || "cliente"}`,
      dueAt: due.toISOString(),
      priority: "medium",
      type: "follow_up",
    }, preset);
  }

  async function handleCreateLeadTask(event: FormEvent) {
    event.preventDefault();
    if (!leadTaskTitle.trim()) return;
    const due = leadTaskDueAt ? new Date(leadTaskDueAt) : null;
    if (due && !Number.isFinite(due.getTime())) {
      setLeadTaskFeedback({ scope: leadTaskScope, form: "custom", error: "Confira a data e a hora da tarefa." });
      return;
    }
    await saveConversationTask("custom", {
      title: leadTaskTitle.trim(),
      dueAt: due?.toISOString(),
      priority: leadTaskPriority,
      type: leadTaskType,
    });
  }

  async function saveConversationTask(form: LeadTaskFeedback["form"], input: LeadTaskInput, preset?: string) {
    const selection = selectedChatContextRef.current;
    const { tenantId, chatId } = selection;
    if (!tenantId || !chatId || tenantId !== tenant?.tenantId || chatId !== selectedChatId || !activeLead?.id
      || !canOperate || !canSchedule || savingLeadTask || leadTaskInFlight.current) return;

    const leadId = activeLead.id;
    const attemptKey = JSON.stringify([leadTaskScope, form, preset ?? input]);
    const attempt = leadTaskAttempts.current.get(attemptKey) ?? { ...input, requestId: crypto.randomUUID() };
    leadTaskAttempts.current.set(attemptKey, attempt);
    const isCurrent = () => selectedChatContextRef.current === selection && !selection.controller?.signal.aborted;
    leadTaskInFlight.current = true;
    setSavingLeadTask(true);
    setLeadTaskFeedback(null);

    try {
      const { response, payload } = await fetchInboxJson<{ ok?: boolean; taskId?: string; error?: string }>((signal) => authedFetch(
        `/api/tenant/${tenantId}/leads/${encodeURIComponent(leadId)}/tasks`, {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...attempt, sourceChatId: chatId }),
        },
      ));
      if (!response.ok && [400, 401, 403, 404, 409, 422].includes(response.status)) {
        if (isCurrent()) setLeadTaskFeedback({ scope: leadTaskScope, form, error: payload?.error || "Confira os dados e tente novamente." });
        return;
      }
      const taskId = commercialRecordId(payload?.taskId);
      if (!response.ok || payload?.ok !== true || !taskId) throw new Error("Tarefa sem confirmação");

      leadTaskAttempts.current.delete(attemptKey);
      if (!isCurrent()) return;
      setLeadTaskFeedback({ scope: leadTaskScope, form, taskId });
      if (form === "custom") {
        setLeadTaskTitle("");
        setLeadTaskDueAt("");
        setLeadTaskPriority("medium");
        setLeadTaskType("follow_up");
      }
      void refreshSelected(false);
    } catch {
      if (isCurrent()) {
        setLeadTaskFeedback({
          scope: leadTaskScope,
          form,
          error: form === "quick"
            ? "Não foi possível confirmar o retorno. Escolha o mesmo prazo para conferir sem duplicar."
            : "Não foi possível confirmar a tarefa. Envie os mesmos dados para conferir sem duplicar.",
        });
      }
    } finally {
      leadTaskInFlight.current = false;
      setSavingLeadTask(false);
    }
  }

  async function handleCreateCallTask() {
    if (!tenant?.tenantId || !canOperate) return;

    setSavingLeadTask(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/calls/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: selectedChatId,
          leadId: detail?.lead?.id,
          phone: detail?.lead?.telefone || activeChat?.contactPhone,
          channelId: activeChat?.channelId,
          title: "Ligar para o cliente",
        }),
      });
      const payload = (await res.json()) as { error?: string; callUrl?: string; telUrl?: string; whatsappUrl?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao iniciar ligacao.");
        return;
      }

      const url = payload.callUrl || payload.whatsappUrl || payload.telUrl;
      if (url && typeof window !== "undefined") {
        window.open(url, "_self");
      }
      await refreshSelected(false);
    } catch {
      setError("Falha ao iniciar ligacao.");
    } finally {
      setSavingLeadTask(false);
    }
  }

  async function handleToggleLeadTask(task: LeadTask) {
    if (!tenant?.tenantId || !detail?.lead?.id || !canOperate) return;

    setUpdatingTaskId(task.id);
    setError(null);
    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads/${detail.lead.id}/tasks/${task.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: task.status === "done" ? "pending" : "done" }),
        }
      );
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao atualizar tarefa.");
        return;
      }

      await refreshSelected(false);
    } catch {
      setError("Falha ao atualizar tarefa.");
    } finally {
      setUpdatingTaskId(null);
    }
  }

  async function handleCreateLeadNote(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !detail?.lead?.id || !leadNoteText.trim() || !canOperate) return;

    setSavingLeadNote(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${detail.lead.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: leadNoteText.trim() }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao registrar nota comercial.");
        return;
      }

      setLeadNoteText("");
      await refreshSelected(false);
    } catch {
      setError("Falha ao registrar nota comercial.");
    } finally {
      setSavingLeadNote(false);
    }
  }

  const activeLeadRecord = detail?.chat?.id === selectedChatId ? detail?.lead || null : null;
  const activeLead = useMemo(() => activeLeadRecord && personalName && viewerId === activeLeadRecord.ownerId
    ? { ...activeLeadRecord, owner: personalName } : activeLeadRecord, [activeLeadRecord, personalName, viewerId]);
  const conversationOrigin = commercialConversationOrigin(searchParams, tenant?.tenantId, selectedChatId);
  const conversationLeadId = activeLead?.id || activeChat?.leadId;
  const incomingCommercialLink = commercialReturn(searchParams, tenant?.tenantId, conversationLeadId);
  const canManageProposals = hasCapability("manage_commercial");
  const proposalReturn = incomingCommercialLink?.page === "proposals" && canManageProposals && hasModule("crm")
    ? new URLSearchParams(incomingCommercialLink.href.split("?", 2)[1]) : null;
  const canReturnToProposal = proposalReturn?.get("leadId") === conversationLeadId &&
    proposalReturn?.get("tab") !== "finance" && Boolean(commercialRecordId(proposalReturn?.get("recordId")));
  const linkedCampaignRun = tenant?.tenantId && hasModule("marketing") && hasCapability("manage_automations") &&
    selectedChatId === searchParams.get("chatId") && campaignRunFromQuery(searchParams, tenant.tenantId);
  const commercialBack = incomingCommercialLink?.page === "capture"
    || ((incomingCommercialLink?.page === "agenda" || incomingCommercialLink?.page === "crm" || canReturnToProposal) &&
      searchParams.get("chatId") === activeChat?.id)
    ? incomingCommercialLink : null;
  const returnLink = linkedCampaignRun && tenant?.tenantId
    ? { href: campaignRunHref(tenant.tenantId, linkedCampaignRun), label: "Voltar ao disparo" } : commercialBack;
  const canSchedule = hasCapability("edit_leads") && hasModule("crm");
  const canEditConversationQualification = canSchedule && Boolean(activeLead && activeChat?.id === selectedChatId &&
    !activeChat?.opportunityUnlinked && !loadingDetail);
  const leadTaskScope = JSON.stringify([tenant?.tenantId, tenant?.userId, selectedChatId, activeLead?.id]);
  const currentLeadTaskFeedback = leadTaskFeedback?.scope === leadTaskScope ? leadTaskFeedback : null;
  const leadTasks = detail?.leadTasks || [];
  const leadNotes = detail?.leadNotes || [];
  const leadBudgets = detail?.leadBudgets || [];
  const leadFinance = detail?.leadFinance || [];
  const commercialSummary = detail?.commercialSummary || {};
  const chatNotes = detail?.notes || [];
  const teamMembers = (detail?.teamMembers || []).map(member => personalName && member.userId === viewerId
    ? { ...member, name: personalName } : member);
  const timeline = activeLead?.timeline || [];
  const commercialDossier = activeLead?.commercialDossier || null;
  const leadDocuments = activeLead?.documents || [];
  const activeAttribution = useMemo(() => resolveInboxAttribution(activeLead), [activeLead]);
  const activeAiEvidence = useMemo(() => commercialEvidenceFacts(activeLead), [activeLead]);
  const activeSla = activeChat ? getSlaState(activeChat) : { breached: false, label: "sem prazo" };
  const activeResponseState = activeChat ? getConversationResponseState(activeChat) : { label: "Nova conversa", tone: "info" as const };
  const activeCallHref =
    buildWhatsAppUrl(activeLead?.telefone || activeChat?.contactPhone) ||
    buildTelUrl(activeLead?.telefone || activeChat?.contactPhone);
  const conversationsNeedingReply = filteredChats.filter((chat) => getConversationResponseState(chat).label === "Precisa de resposta").length;
  const breachedConversations = filteredChats.filter((chat) => getSlaState(chat).breached).length;
  const unassignedConversations = filteredChats.filter(isOpenUnassignedConversation).length;
  const aiPausedConversations = filteredChats.filter((chat) => isAiPaused(chat)).length;
  const linkedLeadConversations = filteredChats.filter((chat) => chat.leadId).length;
  const pendingHandoff = activeChat?.aiState?.handoffPending === true || awaitingHuman;
  const salesJourney = detail?.chat?.id === selectedChatId ? detail?.salesJourney : null;
  const canDraftReply = activeChat && activeChat.id === selectedChatId && !activeChat.isGroup && !replyTo &&
    !["resolved", "archived"].includes(activeChat.status || "") && !whatsappWindowClosed && !salesJourney?.requiresTemplate;
  let suggestedMessage = "";
  if (canDraftReply && !pendingHandoff) {
    suggestedMessage = salesJourney?.suggestedMessage.trim() || "";
  } else if (canDraftReply && activeChat.aiState?.pauseReason === "human_takeover" &&
      viewerId && humanOwnerId === viewerId && !loadingMessages && !messagesLoadError) {
    suggestedMessage = buildInboxHandoffDraft({
      sourceMessageId: activeChat.aiState.handoffSourceMessageId,
      contactName: activeChat.contactName || activeLead?.nome,
      messages,
    });
  }
  // The field expands for short replies. CSS leaves room for the thread when a draft is long.
  useLayoutEffect(() => {
    const input = messageInputRef.current;
    if (!input) return;
    const keepLastLineVisible = () => {
      if (document.activeElement === input && input.selectionStart === input.value.length) input.scrollTop = input.scrollHeight;
    };
    const resize = () => {
      const scrollTop = input.scrollTop;
      input.style.height = "auto";
      const borderHeight = input.offsetHeight - input.clientHeight;
      input.style.height = `${input.scrollHeight + borderHeight}px`;
      input.scrollTop = scrollTop;
      keepLastLineVisible();
    };
    const selection = emojiCaret.current;
    if (selection?.input === input) input.setSelectionRange(selection.offset, selection.offset);
    emojiCaret.current = null;
    resize();
    let width = input.clientWidth;
    let height = input.clientHeight;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width) {
        width = input.clientWidth;
        resize();
      } else if (input.clientHeight !== height) {
        keepLastLineVisible();
      }
      height = input.clientHeight;
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [emojiOpen, messageText, composerMode, selectedChatId, whatsappWindowClosed]);

  const activeFilterCount = [
    statusFilter !== "all",
    priorityFilter !== "all",
    queueFilter !== "all",
    aiFilter !== "all",
    conversationTypeFilter !== "all",
    channelFilter !== "all",
    channelInstanceFilter !== "all",
    assignedUserFilter !== "all",
    temperatureFilter !== "all",
    waitingCustomerOnly,
  ].filter(Boolean).length;
  const queueIsFiltered = Boolean(listSearch || unreadOnly || activeFilterCount);
  const waitingForFirstConversation = queueOpened && !selectedChatId && !waitingForChatList && !filteredChats.length && !chatHasMore
    && !chatListError && !queueIsFiltered && !leadIdFromQuery;
  const deliveryTestChannels = waitingForFirstConversation && hasCurrentChannels && canManageChannels && canOperate && whatsAppAllowed
    ? tenantChannels.filter(channel => channel.canTestDelivery === true) : [];
  const firstConversationDescription = deliveryTestChannels.length
    ? "Use outro telefone para testar se a mensagem chega e se sua resposta é entregue."
    : canOperate && canViewTeamRecords && externalConnections?.connected
      ? "Envie uma mensagem de teste por um canal conectado. Ela aparecerá nesta lista ao chegar."
      : canReceiveSiteChats
        ? "Quando alguém iniciar um chat no site, a conversa aparecerá aqui."
        : "As mensagens recebidas pelos canais da empresa vão aparecer aqui.";

  function clearConversationSearch() {
    queueRestoreAnchor.current = null;
    setSearch("");
    setListSearch("");
    searchInput.current?.focus();
  }

  const shouldRenderContextPanel = contextMode !== "closed";
  const extendedContextPanelContent = shouldRenderContextPanel ? (
    <div className="space-y-4">
      <PanelCard className="p-4">
        <div className="flex items-start justify-between gap-3">
          <CardTitle
            title="Cliente e oportunidade"
            subtitle="Dados principais, contexto comercial e proximas acoes desta conversa"
          />
          <StateBadge
            label={activeLead ? "cliente vinculado" : "sem lead vinculado"}
            tone={activeLead ? "success" : "warning"}
          />
        </div>

        {loadingDetail ? (
          <div className="py-8 text-center text-[var(--cliente-card-text-soft)]">
            <Loader2 className="mx-auto h-5 w-5 animate-spin" />
          </div>
        ) : activeLead ? (
          <>
            <div className="mt-4 rounded-[24px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
              <div className="flex items-start gap-3">
                <ContactAvatar
                  name={activeLead.nome || activeChat?.contactName}
                  phone={activeLead.telefone || activeChat?.contactPhone}
                  photoUrl={activeChat?.contactPhotoUrl}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-semibold text-[var(--cliente-card-text)]">
                    {activeLead.nome || activeChat?.contactName || "Contato"}
                  </p>
                  <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
                    {[activeLead.opportunityTitle, activeLead.empresa || activeLead.origem || "Sem empresa informada"].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <ConversationChannelBadge channel={activeLead.channel || channelIdentity.channel} />
                    <StateBadge
                      label={getPipelineStageLabel(
                        normalizePipelineStageId(activeLead.pipelineStage || activeLead.stage || "captado")
                      )}
                      tone="info"
                    />
                    <StateBadge label={activeLead.heat || "sem temperatura"} tone={getHeatTone(activeLead.heat)} />
                    <StateBadge
                      label={formatPriorityLabel(activeLead.priority)}
                      tone={getPriorityTone(activeLead.priority)}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-3">
                  <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Responsavel</p>
                  <p className="mt-2 text-sm font-semibold text-[var(--cliente-card-text)]">
                    {activeLead.owner || activeChat?.assignedUserName || activeChat?.ownerName || "Sem responsavel"}
                  </p>
                </div>
                <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] px-3 py-3">
                  <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">Valor potencial</p>
                  <p className="mt-2 text-sm font-semibold text-[var(--cliente-card-text)]">
                    {formatMoney(activeLead.potentialValue)}
                  </p>
                </div>
              </div>

              {detail?.salesJourney && !pendingHandoff ? (
                <div className="mt-4 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <StateBadge label={detail.salesJourney.lifecycleLabel} tone="ai" />
                    <StateBadge label={detail.salesJourney.motionLabel} tone="info" />
                    <StateBadge
                      label={detail.salesJourney.urgency === "now" ? "agir agora" : detail.salesJourney.urgency === "today" ? "agir hoje" : detail.salesJourney.urgency === "waiting" ? "aguardando" : "programar"}
                      tone={detail.salesJourney.urgency === "now" || detail.salesJourney.urgency === "today" ? "warning" : "neutral"}
                    />
                  </div>
                  <p className="mt-3 text-sm font-black text-[var(--cliente-card-text)]">{detail.salesJourney.actionLabel}</p>
                  <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">{detail.salesJourney.reason}</p>
                  {suggestedMessage ? <div className="mt-3 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                    <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-ai)]">Mensagem sugerida</p>
                    <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]">{suggestedMessage}</p>
                    <button
                      type="button"
                      disabled={!canOperate || sending || Boolean(messageText.trim())}
                      className="mr-4 mt-2 inline-flex items-center gap-2 text-xs font-black text-[var(--cliente-primary)] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                      title={messageText.trim() ? "Conclua ou limpe o rascunho atual para inserir a sugestão." : "Revise e edite a sugestão antes de enviar."}
                      onClick={() => {
                        setMessageText((current) => current.trim() ? current : suggestedMessage);
                      }}
                    >
                      Usar como rascunho
                    </button>
                    <button
                      type="button"
                      className="mt-2 inline-flex items-center gap-2 text-xs font-black text-[var(--cliente-primary)] hover:underline"
                      onClick={() => navigator.clipboard.writeText(suggestedMessage)}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copiar para responder
                    </button>
                  </div> : null}
                  {detail.salesJourney.requiresTemplate ? (
                    <p className="mt-2 text-xs font-bold text-orange-700">Fora da janela do WhatsApp: envie por template aprovado.</p>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-4 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_18%,var(--cliente-border))] bg-[var(--cliente-card)] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--cliente-primary)]">Origem e campanha</p>
                    <p className="mt-2 truncate text-sm font-black text-[var(--cliente-card-text)]">{activeAttribution.campaign}</p>
                    <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                      {activeAttribution.source} / {activeAttribution.medium}
                    </p>
                  </div>
                  <StateBadge label={activeAttribution.clickId === "Registrado" ? "click rastreado" : "sem click id"} tone={activeAttribution.clickId === "Registrado" ? "success" : "warning"} />
                </div>
              </div>

              <div className="mt-4 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_18%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--cliente-ai)]">O que a IA ja entendeu</p>
                    <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">Use isso para responder sem repetir perguntas desnecessarias.</p>
                  </div>
                  <StateBadge label={activeLead.aiCaptureChecklist ? "qualificando" : "sem captura"} tone={activeLead.aiCaptureChecklist ? "ai" : "neutral"} />
                </div>

                <div className="mt-4 rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-ai)_16%,var(--cliente-border))] bg-[var(--cliente-card)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StateBadge label={formatTemperature(activeLead.aiCommercialTemperature)} tone={getTemperatureTone(activeLead.aiCommercialTemperature)} />
                    <StateBadge label={activeLead.aiResponseGoal || "sem objetivo"} tone="ai" />
                    {typeof activeLead.aiPlannerConfidence === "number" ? (
                      <StateBadge label={`${Math.round(activeLead.aiPlannerConfidence * 100)}% confianca`} tone={activeLead.aiPlannerConfidence >= 0.7 ? "success" : "warning"} />
                    ) : null}
                  </div>
                  <p className="mt-3 text-sm font-black text-[var(--cliente-card-text)]">
                    {formatAiAction(activeLead.aiNextAction)}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                    Oferta provavel: {activeLead.aiRecommendedOffer || "ainda nao definida"}
                  </p>
                  {activeLead.aiLeadSummary ? (
                    <p className="mt-2 line-clamp-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                      {activeLead.aiLeadSummary}
                    </p>
                  ) : null}
                </div>

                <CommercialMediaInsight insight={activeLead?.aiLatestMediaInsight} tenantId={tenant?.tenantId} />
                <CommercialReadNotice state={activeLead?.aiCommercialReadState} />
              </div>

              {commercialDossier ? (
                <div className="mt-4 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_20%,var(--cliente-border))] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cliente-primary)_10%,var(--cliente-card)),var(--cliente-card))] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--cliente-primary)]">
                        <FileText className="h-3.5 w-3.5" />
                        Brief comercial
                      </div>
                      <p className="mt-2 text-sm font-black text-[var(--cliente-card-text)]">
                        {commercialDossier.title || "Dossie pronto para o vendedor"}
                      </p>
                      <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                        {commercialDossier.sellerBrief || commercialDossier.summary || "A IA vai consolidar o roteiro quando houver handoff, reuniao, proposta ou venda."}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <StateBadge label={commercialDossier.triggerLabel || "atualizado"} tone="success" />
                      <span className="text-[10px] font-semibold text-[var(--cliente-card-text-soft)]">
                        {formatRelative(commercialDossier.updatedAt)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">Oferta sugerida</p>
                      <p className="mt-1 text-xs font-bold text-[var(--cliente-card-text)]">
                        {commercialDossier.recommendedOffer || activeLead.aiRecommendedOffer || "Validar oferta na conversa"}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">Proximo passo</p>
                      <p className="mt-1 text-xs font-bold text-[var(--cliente-card-text)]">
                        {formatAiAction(commercialDossier.nextAction || activeLead.aiNextAction)}
                      </p>
                    </div>
                  </div>

                  {(commercialDossier.diagnosis || commercialDossier.personalizedPlan || commercialDossier.sellerNextMove) ? (
                    <div className="mt-4 rounded-[18px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_18%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-3">
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-ai)]">Plano da IA para este lead</p>
                      {commercialDossier.diagnosis ? (
                        <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                          <span className="font-bold">Diagnostico:</span> {commercialDossier.diagnosis}
                        </p>
                      ) : null}
                      {commercialDossier.personalizedPlan ? (
                        <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                          <span className="font-bold">Plano:</span> {commercialDossier.personalizedPlan}
                        </p>
                      ) : null}
                      {commercialDossier.sellerNextMove ? (
                        <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                          <span className="font-bold">Vendedor:</span> {commercialDossier.sellerNextMove}
                        </p>
                      ) : null}
                      {commercialDossier.materialToSend ? (
                        <p className="mt-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                          Material: {commercialDossier.materialToSend}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {(commercialDossier.talkingPoints || []).length ? (
                    <div className="mt-4">
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">Roteiro recomendado</p>
                      <div className="mt-2 space-y-2">
                        {(commercialDossier.talkingPoints || []).slice(0, 3).map((item) => (
                          <p key={item} className="rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 text-xs leading-5 text-[var(--cliente-card-text)]">
                            {item}
                          </p>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">Dores</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {(commercialDossier.painPoints || []).slice(0, 4).map((item) => (
                          <StateBadge key={item} label={item} tone="warning" />
                        ))}
                        {!(commercialDossier.painPoints || []).length ? <StateBadge label="sem dores mapeadas" tone="neutral" /> : null}
                      </div>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-card-text-soft)]">Perguntas pendentes</p>
                      <div className="mt-2 space-y-1">
                        {(commercialDossier.questionsToAsk || []).slice(0, 3).map((item) => (
                          <p key={item} className="text-xs leading-5 text-[var(--cliente-card-text-soft)]">- {item}</p>
                        ))}
                        {!(commercialDossier.questionsToAsk || []).length ? (
                          <p className="text-xs text-[var(--cliente-card-text-soft)]">Nenhuma pergunta critica pendente.</p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {leadDocuments.length ? (
                <div className="mt-4 rounded-[20px] border border-[color:color-mix(in_srgb,var(--cliente-ai)_18%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--cliente-ai)]">
                        <FileText className="h-3.5 w-3.5" />
                        Documentos da IA
                      </div>
                      <p className="mt-1 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                        Use resumos e reunioes salvas para responder com contexto.
                      </p>
                    </div>
                    <StateBadge label={String(leadDocuments.length)} tone="ai" />
                  </div>
                  <div className="mt-3 space-y-2">
                    {leadDocuments.slice(0, 3).map((document) => (
                      <div key={document.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-black text-[var(--cliente-card-text)]">{getLeadDocumentTitle(document)}</p>
                            <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--cliente-card-text-muted)]">
                              {formatLeadDocumentType(document.type)} | {formatRelative(document.updatedAt || document.createdAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopyLeadDocument(document)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--cliente-border)] text-[var(--cliente-card-text-soft)] transition hover:bg-[var(--cliente-panel-soft)] hover:text-[var(--cliente-card-text)]"
                            aria-label="Copiar documento da IA"
                            title="Copiar documento"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <p className="mt-2 line-clamp-2 text-xs leading-5 text-[var(--cliente-card-text-soft)]">
                          {getLeadDocumentSummary(document)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Link
                onNavigate={rememberQueue} href={commercialHref("proposals", { tenantId: tenant?.tenantId, leadId: activeLead.id, returnTo: conversationOrigin, create: canManageProposals ? "proposal" : undefined })}
                className="inline-flex items-center justify-between gap-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm font-semibold text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)]"
              >
                <span>{canManageProposals ? "Criar proposta" : "Ver propostas"}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <button
                type="button"
                onClick={() => void handleMoveLeadStage()}
                disabled={!canOperate || savingLeadStage}
                className="inline-flex items-center justify-between gap-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm font-semibold text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
              >
                <span>Mover etapa</span>
                {savingLeadStage ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderKanban className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => void handleTakeover()}
                disabled={!selectedChat || updatingAi || !canOperate}
                className="inline-flex items-center justify-between gap-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-3 text-sm font-semibold text-[var(--cliente-card-text)] transition hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
              >
                <span>Assumir atendimento</span>
                {updatingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserRound className="h-4 w-4" />}
              </button>
              {activeCallHref && hasModule("calls") ? (
                <button
                  type="button"
                  onClick={() => void handleCreateCallTask()}
                  disabled={savingLeadTask || !canOperate}
                  className="inline-flex items-center justify-between gap-2 rounded-[18px] border border-emerald-300/20 bg-emerald-500/10 px-3 py-3 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-500/16 disabled:opacity-60"
                >
                  <span>Ligar e registrar</span>
                  {savingLeadTask ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneCall className="h-4 w-4" />}
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="mt-4 rounded-2xl border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4 text-sm text-[var(--cliente-card-text-soft)]">
            Esta conversa ainda nao tem um lead com contexto comercial completo. As mensagens continuam disponiveis normalmente.
          </div>
        )}
      </PanelCard>

      <PanelCard className="p-4">
        <div className="flex items-center justify-between gap-3">
          <CardTitle title="Acoes da conversa" subtitle="Status, IA, responsavel e operacao sem sair do atendimento" />
          <StateBadge label={canOperate ? "editavel" : "somente leitura"} tone={canOperate ? "info" : "neutral"} />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleQuickStatus("pending")}
            disabled={!selectedChat || savingMeta || !canOperate}
            className="inbox-thread-action inline-flex items-center gap-2 rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
          >
            Marcar pendente
          </button>
          <button
            type="button"
            onClick={() => void handleQuickStatus("resolved")}
            disabled={!selectedChat || savingMeta || !canOperate}
            className="inbox-thread-action inline-flex items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/16 disabled:opacity-50"
          >
            Marcar resolvida
          </button>
          {!commercialExecution && !automaticContactBlocked ? <button
            type="button"
            onClick={() => void handleToggleAi()}
            disabled={!selectedChat || updatingAi || !canOperate}
            className="inbox-thread-action inline-flex items-center gap-2 rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
          >
            {updatingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : aiPaused ? <PlayCircle className="h-3.5 w-3.5" /> : <PauseCircle className="h-3.5 w-3.5" />}
            {activeChat?.isGroup ? "IA desativada neste grupo" : aiPaused ? "Retomar assistente" : "Pausar assistente"}
          </button> : null}
          {aiRetryAvailable && !commercialExecution ? (
            <button
              type="button"
              onClick={() => void handleRetryAi()}
              disabled={!selectedChat || retryingAi || updatingAi || !canOperate || aiPaused}
              className="inbox-thread-action inline-flex items-center gap-2 rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
            >
              {retryingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Reprocessar assistente
            </button>
          ) : null}
          {canOperate && (canManageQueue || (activeChat?.assignedTo || activeChat?.ownerId) === tenant?.userId) && (activeChat?.assignedTo || activeChat?.ownerId) ? (
            <button type="button" onClick={() => void handleReturnToQueue()} disabled={updatingAi}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--cliente-border)] px-3 py-2 text-sm font-semibold disabled:opacity-50">
              <Reply className="h-4 w-4" />Devolver à fila
            </button>
          ) : null}
          {canManageAi && canOperate && currentAiSettings && !commercialExecution && !activeChat?.isGroup ? (
            <button type="button" onClick={() => void handleStartAiTest()}
              disabled={!selectedChat || updatingGlobalAi || updatingAi || loadingAiSettings}
              className="inbox-thread-action inline-flex items-center gap-2 rounded-full border border-violet-300/30 bg-violet-500/10 px-3 py-2 text-xs font-semibold text-violet-700 disabled:opacity-50">
              {updatingGlobalAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5" />}
              Testar IA so nesta conversa
            </button>
          ) : null}
        </div>

        {aiTestChatIds !== null ? (
          <div role="status" className="mt-3 rounded-2xl border border-violet-300/30 bg-violet-500/10 p-3 text-xs text-violet-700">
            {globalAiResponsePaused || !tenantAiEnabled ? "Teste restrito pausado. Nenhuma conversa recebe respostas automaticas."
              : selectedChatId && aiTestChatIds.includes(selectedChatId)
                ? aiPaused ? "Esta conversa esta no teste, mas o assistente esta pausado nela. Retome para receber respostas."
                  : "Esta conversa esta no teste restrito da IA. Conversas fora do teste nao recebem respostas automaticas."
                : "Esta conversa esta fora do teste. A IA responde somente nas conversas selecionadas para teste."}
            {!globalAiResponsePaused && canManageAi ? (
              <button type="button" disabled={updatingGlobalAi || loadingAiSettings}
                onClick={() => void handleToggleGlobalAiResponses()} className="ml-2 font-semibold underline disabled:opacity-50">
                Encerrar teste e pausar IA
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Estado do assistente</p>
              <p className="mt-1 text-sm text-[var(--cliente-card-text-soft)]">
                {awaitingHuman ? aiStateDescription
                  : commercialAgentActive && commercialWorkflow ? commercialWorkflow.description
                    : attendance?.detail || "Situação da IA indisponível."}
              </p>
            </div>
            {attendance ? <StateBadge label={attendance.label} tone={attendance.tone} /> : null}
          </div>
          {handoffNotifyHint ? (
            <div className="mt-3 rounded-2xl border border-amber-300/20 bg-amber-500/10 px-3 py-3 text-xs text-amber-700">
              {handoffNotifyHint}
            </div>
          ) : null}
        </div>

        <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4" open={allowAdvanced}>
          <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
            Detalhes avancados da conversa
          </summary>
          <div className="mt-4 grid gap-3">
            <label className="space-y-2 text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
              <span>Status</span>
              <select
                value={metaForm.status}
                onChange={(event) => setMetaForm((current) => ({ ...current, status: event.target.value }))}
                disabled={!canOperate}
                className="client-input w-full rounded-xl border px-3 py-2 text-sm outline-none"
              >
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {formatStatusLabel(status)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-2 text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
              <span>Prioridade</span>
              <select
                value={metaForm.priority}
                onChange={(event) => setMetaForm((current) => ({ ...current, priority: event.target.value }))}
                disabled={!canOperate}
                className="client-input w-full rounded-xl border px-3 py-2 text-sm outline-none"
              >
                {PRIORITY_OPTIONS.map((priority) => (
                  <option key={priority} value={priority}>
                    {formatPriorityLabel(priority)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-2 text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
              <span>Tags</span>
              <input
                value={metaForm.tagsInput}
                onChange={(event) => setMetaForm((current) => ({ ...current, tagsInput: event.target.value }))}
                disabled={!canOperate}
                placeholder="vip, proposta, urgente"
                className="client-input w-full rounded-xl border px-3 py-2 text-sm outline-none placeholder:text-[var(--cliente-card-text-soft)]"
              />
            </label>

            <label className="space-y-2 text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
              <span>Foto real do contato</span>
              <div className="flex items-center gap-3">
                <ContactAvatar
                  name={activeLead?.nome || activeChat?.contactName}
                  phone={activeLead?.telefone || activeChat?.contactPhone}
                  photoUrl={metaForm.photoUrl || activeChat?.contactPhotoUrl}
                  size="md"
                />
                <input
                  value={metaForm.photoUrl}
                  onChange={(event) => setMetaForm((current) => ({ ...current, photoUrl: event.target.value }))}
                  disabled={!canOperate}
                  placeholder="https://..."
                  className="client-input min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm outline-none placeholder:text-[var(--cliente-card-text-soft)]"
                />
                <label
                  title="Enviar foto"
                  className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-primary)] transition hover:bg-[var(--cliente-surface-hover)]"
                >
                  {uploadingContactPhoto ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    disabled={!canOperate || uploadingContactPhoto}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void handleContactPhotoUpload(file);
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
              </div>
              <span className="block text-[11px] normal-case leading-5 tracking-normal text-[var(--cliente-card-text-soft)]">
                Envie uma foto ou use uma URL publica. Instagram, Facebook, Google e CRM sao aproveitados quando entregam uma imagem.
              </span>
            </label>

            <button
              type="button"
              onClick={() => void handleSaveMeta()}
              disabled={savingMeta || !canOperate}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--cliente-accent)] px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-95 disabled:opacity-50"
            >
              {savingMeta ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              Salvar operacao
            </button>
          </div>
        </details>
      </PanelCard>

      <PanelCard className="p-4">
        <CardTitle title="Propostas e financeiro" subtitle="Tudo o que ajuda a avancar a venda no contexto da conversa" />

        {activeLead ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <CommercialMetric
                label="Propostas"
                value={String(commercialSummary.budgets ?? 0)}
                icon={FileText}
                hint={`${commercialSummary.approvedBudgets ?? 0} aprovadas`}
              />
              <CommercialMetric
                label="Valor aprovado"
                value={formatMoney(commercialSummary.approvedValue ?? 0)}
                icon={BadgeDollarSign}
                hint="volume comercial ganho"
              />
              <CommercialMetric
                label="Receita paga"
                value={formatMoney(commercialSummary.paidRevenue ?? 0)}
                icon={Receipt}
                hint="valor recebido"
              />
              <CommercialMetric
                label="Receita pendente"
                value={formatMoney(commercialSummary.pendingRevenue ?? 0)}
                icon={Receipt}
                hint="proximos recebimentos"
              />
            </div>

            <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4" open>
              <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
                Propostas abertas
              </summary>
              <div className="mt-4 space-y-3">
                {leadBudgets.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm text-[var(--cliente-card-text-soft)]">
                    Nenhuma proposta vinculada a este contato ainda.
                  </p>
                ) : (
                  leadBudgets.map((budget) => (
                    <div key={budget.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{budget.titulo || "Proposta"}</p>
                          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                            validade {formatDate(budget.validade)} / atualizada {formatDateTime(budget.updatedAt)}
                          </p>
                        </div>
                        <StateBadge
                          label={budget.status || "Rascunho"}
                          tone={budget.status === "Aprovado" ? "success" : budget.status === "Perdido" ? "danger" : "neutral"}
                        />
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-3">
                        <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{formatMoney(Number(budget.valorTotal || 0))}</p>
                        {budget.resumo ? (
                          <p className="line-clamp-1 max-w-[62%] text-right text-xs text-[var(--cliente-card-text-soft)]">{budget.resumo}</p>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </details>

            <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
              <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
                Financeiro recente
              </summary>
              <div className="mt-4 space-y-3">
                {leadFinance.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3 text-sm text-[var(--cliente-card-text-soft)]">
                    Nenhum lancamento comercial associado a este contato.
                  </p>
                ) : (
                  leadFinance.map((item) => (
                    <div key={item.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{item.descricao || "Lancamento"}</p>
                          <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                            {item.categoria || item.tipo || "Comercial"} / vencimento {formatDate(item.vencimento)}
                          </p>
                        </div>
                        <StateBadge
                          label={item.status || "pendente"}
                          tone={String(item.status || "").toLowerCase() === "pago" ? "success" : "warning"}
                        />
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-3 text-sm">
                        <p className="font-semibold text-[var(--cliente-card-text)]">{formatMoney(Number(item.valor || 0))}</p>
                        <p className="text-xs text-[var(--cliente-card-text-soft)]">{item.meioPagamento || "Sem meio de pagamento"}</p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </details>
          </>
        ) : (
          <div className="mt-4 rounded-2xl border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4 text-sm text-[var(--cliente-card-text-soft)]">
            Vincule um cliente a conversa para enxergar propostas, receita e pendencias financeiras aqui.
          </div>
        )}
      </PanelCard>

      <PanelCard className="p-4">
        <CardTitle title="Proxima acao e historico" subtitle="Tarefas, notas e eventos conectados a este atendimento" />

        <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4" open>
          <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
            Tarefas e proxima acao
          </summary>
          <div className="mt-4 space-y-3">
            {leadTasks.length === 0 ? (
              <p className="text-sm text-[var(--cliente-card-text-soft)]">Nenhuma tarefa criada para este contato ainda.</p>
            ) : (
              leadTasks.map((task) => (
                <div key={task.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{task.title || "Tarefa"}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <StateBadge label={formatTaskType(task.type)} tone="neutral" />
                        <StateBadge label={formatPriorityLabel(task.priority)} tone={getTaskTone(task)} />
                        <StateBadge label={task.status === "done" ? "Concluida" : "Pendente"} tone={getTaskTone(task)} />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleLeadTask(task)}
                      disabled={!canOperate || updatingTaskId === task.id}
                      className="inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
                    >
                      {updatingTaskId === task.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : task.status === "done" ? (
                        <CircleDashed className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {task.status === "done" ? "Reabrir" : "Concluir"}
                    </button>
                  </div>
                  <p className="mt-2 text-xs uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
                    prazo {formatDateTime(task.dueAt || task.createdAt)}
                  </p>
                </div>
              ))
            )}

            {activeLead && canSchedule && canOperate ? (
              <form aria-label="Nova tarefa do cliente" onSubmit={handleCreateLeadTask} className="space-y-3 border-t border-[var(--cliente-border)] pt-4">
                <div className={styles.contextTaskFields}>
                  <label className={styles.contextTaskFull}>Título da tarefa
                    <input value={leadTaskTitle} onChange={(event) => setLeadTaskTitle(event.target.value)}
                      placeholder="Ex.: Retornar proposta" disabled={savingLeadTask}
                      className="client-input rounded-xl border px-3 py-2 text-sm outline-none" />
                  </label>
                  <label className={styles.contextTaskFull}>Prazo da tarefa
                    <input
                      type="datetime-local"
                      value={leadTaskDueAt}
                      onChange={(event) => setLeadTaskDueAt(event.target.value)}
                      disabled={savingLeadTask}
                      className="client-input rounded-xl border px-3 py-2 text-sm outline-none"
                    />
                  </label>
                  <label>Tipo da tarefa
                    <select
                      value={leadTaskType}
                      onChange={(event) => setLeadTaskType(event.target.value as (typeof TASK_TYPES)[number])}
                      disabled={savingLeadTask}
                      className="client-input rounded-xl border px-3 py-2 text-sm outline-none"
                    >
                      {TASK_TYPES.map((taskType) => (
                        <option key={taskType} value={taskType}>
                          {formatTaskType(taskType)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>Prioridade da tarefa
                    <select
                      value={leadTaskPriority}
                      onChange={(event) => setLeadTaskPriority(event.target.value as (typeof TASK_PRIORITIES)[number])}
                      disabled={savingLeadTask}
                      className="client-input rounded-xl border px-3 py-2 text-sm outline-none"
                    >
                      {TASK_PRIORITIES.map((taskPriority) => (
                        <option key={taskPriority} value={taskPriority}>
                          {formatPriorityLabel(taskPriority)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={savingLeadTask || !leadTaskTitle.trim()}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
                >
                  {savingLeadTask ? <Loader2 className="h-4 w-4 animate-spin" /> : <NotebookPen className="h-4 w-4" />}
                  Criar tarefa
                </button>
                {currentLeadTaskFeedback?.form === "custom" ? (
                  "error" in currentLeadTaskFeedback ? (
                    <p role="alert" className="text-xs text-[var(--cliente-danger)]">{currentLeadTaskFeedback.error}</p>
                  ) : (
                    <p role="status" className="text-xs">
                      Tarefa criada.{" "}
                      <Link className={styles.textButton} onNavigate={rememberQueue} href={commercialHref("agenda", {
                        tenantId: tenant?.tenantId, leadId: activeLead.id, taskId: currentLeadTaskFeedback.taskId, view: "returns", returnTo: conversationOrigin,
                      })}>Ver tarefa na Agenda</Link>
                    </p>
                  )
                ) : null}
              </form>
            ) : null}
          </div>
        </details>

        <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
          <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
            Notas rapidas
          </summary>
          <form onSubmit={handleCreateInternalNote} className="mt-4 space-y-3">
            <textarea
              value={internalNoteText}
              onChange={(event) => setInternalNoteText(event.target.value)}
              placeholder="Registrar contexto interno desta conversa"
              disabled={!canOperate}
              rows={3}
              className="client-input w-full rounded-2xl border px-3 py-3 text-sm outline-none placeholder:text-[var(--cliente-card-text-soft)]"
            />
            <button
              type="submit"
              disabled={!canOperate || savingNote || !internalNoteText.trim()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
            >
              {savingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <NotebookPen className="h-4 w-4" />}
              Salvar nota interna
            </button>
          </form>

          {activeLead ? (
            <form onSubmit={handleCreateLeadNote} className="mt-4 space-y-3 border-t border-[var(--cliente-border)] pt-4">
              <textarea
                value={leadNoteText}
                onChange={(event) => setLeadNoteText(event.target.value)}
                placeholder="Registrar nota comercial no perfil do cliente"
                disabled={!canOperate}
                rows={3}
                className="client-input w-full rounded-2xl border px-3 py-3 text-sm outline-none placeholder:text-[var(--cliente-card-text-soft)]"
              />
              <button
                type="submit"
                disabled={!canOperate || savingLeadNote || !leadNoteText.trim()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-4 py-2.5 text-sm font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-50"
              >
                {savingLeadNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <NotebookPen className="h-4 w-4" />}
                Salvar nota comercial
              </button>
            </form>
          ) : null}
        </details>

        <NoteCard
          title="Notas internas"
          subtitle="Contexto operacional desta conversa"
          notes={chatNotes}
          emptyLabel="Nenhuma nota interna registrada para este chat."
        />

        <div className="pt-4">
          <NoteCard
            title="Notas comerciais"
            subtitle="Anotacoes persistidas na ficha do contato"
            notes={leadNotes}
            emptyLabel="Nenhuma nota comercial registrada para o contato."
          />
        </div>

        <details className="mt-4 rounded-[22px] border border-[var(--cliente-border)] bg-[var(--cliente-panel-soft)] p-4">
          <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--cliente-card-text)]">
            Historico recente
          </summary>
          <div className="mt-4 space-y-3">
            {timeline.length === 0 ? (
              <p className="text-sm text-[var(--cliente-card-text-soft)]">Nenhum evento recente no contato.</p>
            ) : (
              timeline.slice(0, 8).map((event) => (
                <div key={event.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{event.title || "Evento"}</p>
                    <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--cliente-card-text-soft)]">
                      {formatDateTime(event.createdAt)}
                    </p>
                  </div>
                  {event.detail ? <p className="mt-2 text-sm leading-6 text-[var(--cliente-card-text-muted)]">{event.detail}</p> : null}
                </div>
              ))
            )}
          </div>
        </details>
      </PanelCard>
    </div>
  ) : null;

  const registeredTasks = leadTasks
    .filter(task => commercialActivityStatus((task.status || "pending").trim().toLowerCase()) === "pending")
    .sort((first, second) => (toDate(first.dueAt)?.getTime() ?? Number.MAX_SAFE_INTEGER) -
      (toDate(second.dueAt)?.getTime() ?? Number.MAX_SAFE_INTEGER));
  const isCommerceTenant = hasModule("commerce");
  const activeStageId = normalizePipelineStageId(activeLead?.pipelineStage || activeLead?.stage || leadStage || "captado");
  const aiBriefText = activeLead?.aiLeadSummary || commercialDossier?.sellerBrief || "";
  const currentInboxHandoff = inboxHandoff?.tenantId === tenant?.tenantId && inboxHandoff?.chatId === selectedChatId ? inboxHandoff : null;
  const handoffVisible = !preparingConversation && Boolean(selectedChatId) && activeChat?.id === selectedChatId && !activeChat?.isGroup &&
    !["resolved", "archived"].includes(activeChat?.status || "") && Boolean(pendingHandoff || commercialHandoff || currentInboxHandoff);
  const handoffRequest = commercialHandoff?.latestCustomerRequest?.text || currentInboxHandoff?.text;
  const handoffSource = commercialHandoff?.customerMessage || currentInboxHandoff?.source;
  const handoffUpdate = commercialHandoff?.customerUpdate || currentInboxHandoff?.customerUpdate;
  const handoffOwnerId = commercialCase?.owner?.kind === "human" ? commercialCase.owner.id
    : humanOwnerId || (activeChat ? resolveCommercialAssigneeId(activeChat) : null);
  const handoffOwnerName = handoffOwnerId ? teamMembers.find(member => member.userId === handoffOwnerId)?.name ||
    (activeChat && resolveCommercialAssigneeId(activeChat) === handoffOwnerId ? activeChat.assignedUserName || activeChat.ownerName : null) : null;
  const handoffOwnedByViewer = handoffVisible && !awaitingHuman && Boolean(viewerId &&
    (humanOwnerId === viewerId || (commercialCase?.owner?.kind === "human" && commercialCase.owner.id === viewerId)));
  const handoffAppointmentRequest = commercialHandoff?.appointmentRequest || currentInboxHandoff?.appointmentRequest;
  const handoffAppointment = handoffAppointmentRequest?.appointment;
  const handoffAction = nextInboxHandoffAction({ meetingChange: handoffAppointmentRequest?.kind,
    hasCustomerUpdate: Boolean(handoffUpdate), awaitingHuman, canTakeover: canTakeoverThread,
    hasCommitments: Boolean(commercialHandoff?.openCommitments.length) });
  useEffect(() => {
    if (handoffFocusScope !== arrivalScope || !shouldRenderContextPanel || !handoffVisible) return;
    // Wait for the native dialog to open and finish setting its initial focus.
    const frame = requestAnimationFrame(() => {
      const heading = handoffHeading.current;
      if (!heading || !conversationContextRef.current?.open) return;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "nearest" });
      setHandoffFocusScope(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [arrivalScope, handoffFocusScope, handoffVisible, shouldRenderContextPanel]);
  const inboxHandoffFacts = currentInboxHandoff && activeLead && !loadingDetail && hasModule("crm")
    ? crmQualificationFields.flatMap(({ fact, label }) => {
        const field = currentCommercialField(activeLead, fact);
        return field.authoritative && field.value ? [{ fact, label, value: field.value }] : [];
      }) : [];

  const contextPanelContent = shouldRenderContextPanel ? <div className={styles.context}>
    <section className={styles.contextCard}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2>Cliente</h2>
          {loadingDetail ? <p role="status" className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">Carregando dados…</p> : <>
            <p className={styles.contactName}>{activeLead?.nome || activeChat?.contactName || activeChat?.contactPhone || "Contato"}</p>
            {activeLead?.empresa ? <p className={styles.hint}>{activeLead.empresa}</p> : null}
            {(activeLead?.telefone || activeChat?.contactPhone) ? <p className="mt-0.5 text-xs text-[var(--cliente-card-text-soft)]">{activeLead?.telefone || activeChat?.contactPhone}</p> : null}
          </>}
        </div>
      </div>

      {activeLead && !loadingDetail ? (
        <Link className={`${styles.textButton} mt-1`} onNavigate={rememberQueue} href={commercialHref("crm", { tenantId: tenant?.tenantId, leadId: activeLead.id, returnTo: conversationOrigin })}>
          Abrir ficha completa <ExternalLink size={12} />
        </Link>
      ) : null}
    </section>
    {handoffVisible ? <section className={styles.contextCard} aria-labelledby="inbox-handoff-title">
      <h2 id="inbox-handoff-title" ref={handoffHeading} tabIndex={-1}>Resumo da passagem</h2>
      {handoffUpdate ? <div className="mt-3 rounded-xl bg-[var(--cliente-surface-muted)] px-3 pt-3">
        <h3 className="text-xs font-semibold">Resposta mais recente</h3>
        <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{handoffUpdate.text}</p>
        <button type="button" className={`${styles.textButton} min-h-11`} onClick={() => openCurrentSourceMessage(handoffUpdate.source)}>
          Abrir resposta <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div> : null}
      <details className="mt-3" open={!handoffUpdate}>
        <summary className="min-h-8 cursor-pointer text-xs font-semibold">{handoffUpdate ? "Pedido original" : "Pedido do cliente"}</summary>
        {handoffRequest ? <p className="mt-1 whitespace-pre-wrap font-medium">{handoffRequest}</p>
          : <p className={`${styles.hint} mt-1`}>{commercialHandoffLoading ? "Buscando o pedido original…" : "Confira o pedido no histórico da conversa."}</p>}
        {handoffSource ? <button type="button" className={`${styles.textButton} min-h-11`} onClick={() => openCurrentSourceMessage(handoffSource)}>
          Ver mensagem original <ArrowRight size={14} aria-hidden="true" />
        </button> : null}
      </details>
      {handoffAppointmentRequest || commercialHandoff?.openCommitments.length ? <div className="mt-3">
        <h3 className="text-xs font-semibold">Combinados registrados</h3>
        {handoffAppointment ? <div className="mt-1">
          <p className="mt-1 break-words font-medium">{handoffAppointment.title}</p>
          {handoffAppointment.statusLabel ? <p className={styles.hint}>{handoffAppointment.statusLabel}</p> : null}
          {handoffAppointment.schedule ? <p className="mt-1 text-sm">Horário atual {handoffAppointment.schedule}</p> : null}
          <Link className={`${styles.textButton} min-h-11`} onNavigate={rememberQueue} href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: handoffAppointment.leadId, appointmentId: handoffAppointment.id, view: "appointments", returnTo: conversationOrigin })}>
            Abrir compromisso na Agenda <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div> : handoffAppointmentRequest ? <p className={`${styles.hint} mt-1`}>Confira com o cliente qual compromisso deve ser revisado.</p> : null}
        {commercialHandoff?.openCommitments.length ? <ul className="mt-1 list-disc space-y-1 pl-5 text-sm [overflow-wrap:anywhere]">{commercialHandoff.openCommitments.map(item =>
          <li key={item.commitmentId}>{item.title}{Number.isFinite(item.dueAtMs) && item.dueAtMs > 0 ? ` · ${new Date(item.dueAtMs).toLocaleString("pt-BR")}` : ""}</li>)}</ul> : null}
      </div> : null}
      <div className="mt-3">
        <h3 className="text-xs font-semibold">Próximo passo</h3>
        <p className="mt-1">{handoffAction}</p>
        {handoffOwnerName ? <p className="mt-1 text-[var(--cliente-card-text-soft)]">Responsável · {handoffOwnerName}</p> : null}
        {awaitingHuman && canTakeoverThread ? <button type="button" className={`${styles.primaryButton} mt-2 min-h-11`}
          disabled={!selectedChat || updatingAi} onClick={() => void handleTakeover()}>
          {updatingAi ? (takeoverNeedsReview ? "Conferindo…" : "Assumindo…") : takeoverNeedsReview ? "Conferir atendimento" : "Assumir atendimento"}
        </button> : null}
        {takeoverNeedsReview && awaitingHuman ? <p role="status" className={`${styles.hint} mt-2`}>
          {updatingAi ? "Conferindo quem assumiu esta conversa…" : "Confira quem assumiu antes de tentar novamente."}
        </p> : null}
        {handoffOwnedByViewer && canOperate && !requiresSignIn ? <button type="button" className={`${styles.primaryButton} mt-2 min-h-11`}
          disabled={sending || sendingMedia || recordingBusy} onClick={writeHandoffReply}>
          {whatsappWindowClosed ? "Ir para modelos do WhatsApp" : channelSendBlocked ? "Abrir rascunho" : "Escrever resposta"}
        </button> : null}
      </div>
      {commercialHandoff ? <>
        <details className="mt-3"><summary className="inline-flex min-h-11 items-center font-medium">Contexto e verificações</summary>
          <p className={styles.hint}>Motivo sugerido pela Cyprian</p>
          <p className="mt-1 whitespace-pre-wrap">{commercialHandoff.reason}</p>
          {commercialHandoff.noticeStatus ? <p className={`${styles.hint} mt-2`}>{HANDOFF_NOTICE_COPY[commercialHandoff.noticeStatus]}</p> : null}
          {commercialHandoff.facts.length ? <div className="mt-2"><p className={styles.hint}>Dados registrados</p><ul className="mt-1 space-y-1">{commercialHandoff.facts.map(fact =>
            <li key={fact.key}><strong>{fact.label || fact.key}:</strong> {fact.value}{fact.mode === "inferred" ? " · inferido, confirme com o cliente" : ""}</li>)}</ul></div> : null}
          {commercialHandoff.specialistChecks.length ? <div className="mt-3"><p className={styles.hint}>Consultas feitas</p><ul className="mt-1 space-y-1">{commercialHandoff.specialistChecks.map((check, index) =>
            <li key={`${check.roleId}-${index}`}>{check.roleId === "catalog" ? "Catálogo" : check.roleId === "knowledge" ? "Conhecimento da empresa" : check.roleId}: {check.status}</li>)}</ul></div> : null}
          {commercialHandoff.recentMessages.length ? <div className="mt-3"><p className={styles.hint}>Mensagens anteriores</p><ul className="mt-1 space-y-2">{commercialHandoff.recentMessages.map((message, index) =>
            <li key={`${message.messageId}-${index}`}><strong>{message.kind === "customer_message" ? "Cliente" : message.kind === "human_message" ? "Equipe" : "Cyprian"}:</strong> {message.text}</li>)}</ul></div> : null}
        </details>
        {commercialHandoff.contextTruncated ? <p className={`${styles.hint} mt-2`}>Há mais histórico nesta conversa. Confira as mensagens antes de responder.</p> : null}
      </> : null}
      {inboxHandoffFacts.length ? <details className="mt-3">
        <summary className="cursor-pointer font-medium">Na ficha do CRM</summary>
        <dl className={styles.handoffFacts}>{inboxHandoffFacts.map(({ fact, label, value }) =>
          <div key={fact} className={fact === "contractEmail" ? styles.handoffEmail : undefined}>
            <dt>{label}</dt><dd>{value}</dd>
          </div>)}</dl>
      </details> : null}
      {commercialHandoffError ? <button type="button" className={`${styles.textButton} mt-2 min-h-11`} disabled={commercialHandoffLoading || !selectedChatId}
        onClick={() => { if (selectedChatId) void loadSelectedHandoff(selectedChatId); }}>Tentar carregar o resumo novamente</button> : null}
    </section> : commercialHandoffError ? <section className={styles.contextCard} aria-label="Passagem para atendimento humano">
      <h2>Passagem indisponível</h2>
      <p role="status" className="mt-2 text-[var(--cliente-card-text-soft)]">
        {commercialHandoffLoading ? "Buscando o pedido e o contexto…" : "Não foi possível carregar o contexto da transferência."}
      </p>
      <button type="button" className={`${styles.textButton} mt-1 min-h-11`} disabled={commercialHandoffLoading || !selectedChatId}
        onClick={() => { if (selectedChatId) void loadSelectedHandoff(selectedChatId); }}>
        Tentar carregar a passagem novamente
      </button>
    </section> : null}
    {!loadingDetail && (activeLead || !activeChat?.isGroup || activeChat.opportunityUnlinked) ? (
      <section className={styles.contextCard}>
        <h2>Oportunidade</h2>
        <p className="mt-1.5 font-semibold">{activeLead ? activeLead.opportunityTitle || "Negociação deste cliente" : "Sem oportunidade vinculada"}</p>
        {activeLead ? <>
          <dl><div><dt>Valor</dt><dd>{activeLead.potentialValue == null ? "Não informado" : formatMoney(activeLead.potentialValue)}</dd></div></dl>
          <label>
            Etapa do funil
            <select value={activeStageId} disabled={!canOperate || savingLeadStage} onChange={event => void handleMoveLeadStage(event.target.value)}>
              {DEFAULT_PIPELINE_STAGES.map(stage => (
                <option key={stage.id} value={stage.id}>{stage.label}</option>
              ))}
            </select>
          </label>
          {tenant?.tenantId && (activeAiEvidence.length > 0 || canEditConversationQualification) ? (
            <details key={JSON.stringify([arrivalScope, activeLead.id])} className="mt-3 border-t border-[var(--cliente-border)]">
              <summary className="min-h-11 py-3">{hasModule("crm") ? "Qualificação no CRM" : "Qualificação"}</summary>
              <CommercialQualificationReview key={String(canEditConversationQualification)} tenantId={tenant.tenantId} leadId={activeLead.id}
                canEdit={canEditConversationQualification} evidence={activeAiEvidence} onSaved={async () => {
                  if (selectedChatId) await loadSelectedChat(selectedChatId, { withMessages: false, silent: true });
                }} onConversationSource={(href, event) => {
                  const params = new URLSearchParams(href.split("?", 2)[1]);
                  const messageId = params.get("messageId");
                  if (messageId && params.get("chatId") === selectedChatId) {
                    event.preventDefault();
                    openCurrentSourceMessage({
                      messageId, generation: params.get("messageGeneration"), revision: params.get("messageRevision"),
                    }, "qualification");
                  } else {
                    rememberQueue();
                    setShowDetailsDrawer(false);
                  }
                }} />
            </details>
          ) : null}
          {tenant?.tenantId && hasModule("crm") && canManageProposals ? <OpportunityProposals
            key={JSON.stringify([arrivalScope, activeLead.id])} tenantId={tenant.tenantId} leadId={activeLead.id}
            returnTo={conversationOrigin} onNavigate={rememberQueue} className="mt-3 border-t border-[var(--cliente-border)]" /> : null}
          <div className={styles.contextActions}>
            {isCommerceTenant ? (
              <Link className={styles.secondaryButton} href="/cliente/painel/produtos-servicos">Catálogo <ArrowRight size={13} /></Link>
            ) : (
              <Link className={styles.secondaryButton} onNavigate={rememberQueue} href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: activeLead.id, view: "appointments", returnTo: conversationOrigin, create: canSchedule ? "appointment" : undefined })}>
                {canSchedule ? "Agendar reunião" : "Ver reuniões"} <CalendarDays size={13} />
              </Link>
            )}
            <Link className={styles.secondaryButton} onNavigate={rememberQueue} href={commercialHref("proposals", { tenantId: tenant?.tenantId, leadId: activeLead.id, returnTo: conversationOrigin })}>
              Propostas e cobranças <ArrowRight size={14} />
            </Link>
          </div>
        </> : null}
        {tenant?.tenantId && activeChat?.id && commercialExecution && canOperate && hasCapability("edit_leads") &&
          (commercialCase?.owner?.kind === "human" || commercialCase?.humanOverride) &&
          !["resolved", "archived"].includes(activeChat.status || "") ? <ConversationOpportunitySwitch
            key={`${tenant.tenantId}:${activeChat.id}`} tenantId={tenant.tenantId} chatId={activeChat.id}
            unlinked={activeChat.opportunityUnlinked === true} onChange={async () => {
              const current = selectedChatContextRef.current;
              if (current.tenantId !== tenant.tenantId || current.chatId !== activeChat.id) return;
              selectedChatLoadGateRef.current.invalidate();
              await loadSelectedChat(activeChat.id, { silent: true, withMessages: false });
            }} /> : null}
      </section>
    ) : null}
    {activeLead && !loadingDetail && hasModule("crm") ? (
      <section className={styles.contextCard} aria-label="Próxima ação">
        <h2>Próxima ação</h2>
        {registeredTasks.length ? registeredTasks.slice(0, 3).map(task => {
          const ownerId = commercialRecordId(task.ownerUserId || task.assignedTo || task.ownerId);
          const ownerName = (ownerId && teamMembers.find(member => member.userId === ownerId)?.name) ||
            task.ownerName?.trim() || (ownerId && ownerId === activeLead.ownerId ? activeLead.owner?.trim() : "");
          const responsibility = ownerName ? `Responsável pelo retorno · ${ownerName}`
            : ownerId ? "Responsável pelo retorno sem nome cadastrado"
              : activeLead.owner?.trim() ? `Responsável pela oportunidade · ${activeLead.owner.trim()}` : "Retorno sem responsável";
          return (
            <div key={task.id} className={`${styles.task} flex flex-wrap items-start justify-between gap-2`}>
              <div className="min-w-0">
                <Link className="break-words font-semibold hover:underline" onNavigate={rememberQueue} href={commercialHref("agenda", {
                  tenantId: tenant?.tenantId, leadId: activeLead.id, taskId: task.id, view: "returns", returnTo: conversationOrigin,
                })}>{task.title || "Retorno com o cliente"}</Link>
                <p className={styles.hint}>{task.dueAt ? formatDateTime(task.dueAt) : "Sem prazo definido"}</p>
                <p className={styles.hint}>{responsibility}</p>
              </div>
              <button type="button" className={`${styles.secondaryButton} max-sm:min-h-11`} disabled={!canOperate || updatingTaskId === task.id}
                onClick={() => void handleToggleLeadTask(task)}>
                {updatingTaskId === task.id ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                Concluir
              </button>
            </div>
          );
        }) : <p className="mt-2 text-[var(--cliente-card-text-soft)]">Nenhuma próxima ação registrada.</p>}
        {registeredTasks.length > 3 ? <Link className={`${styles.textButton} min-h-11`} onNavigate={rememberQueue}
          href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: activeLead.id, view: "returns", returnTo: conversationOrigin })}>
          Ver retornos na Agenda <ArrowRight size={14} aria-hidden="true" />
        </Link> : null}
        {canSchedule && canOperate ? (
          <div className={styles.contextActions} role="group" aria-label="Agendar retorno rápido" aria-busy={savingLeadTask}>
            <button type="button" className={`${styles.secondaryButton} max-sm:min-h-11`} disabled={savingLeadTask} onClick={() => void handleQuickFollowUp("today")}>Em 3 horas</button>
            <button type="button" className={`${styles.secondaryButton} max-sm:min-h-11`} disabled={savingLeadTask} onClick={() => void handleQuickFollowUp("tomorrow")}>Amanhã às 10h</button>
            <button type="button" className={`${styles.secondaryButton} max-sm:min-h-11`} disabled={savingLeadTask} onClick={() => void handleQuickFollowUp("three_days")}>Em 3 dias</button>
          </div>
        ) : null}
        {currentLeadTaskFeedback?.form === "quick" ? (
          "error" in currentLeadTaskFeedback ? (
            <p role="alert" className="mt-2 text-xs text-[var(--cliente-danger)]">{currentLeadTaskFeedback.error}</p>
          ) : (
            <p role="status" className="mt-2 text-xs">
              Retorno agendado.{" "}
              <Link className={styles.textButton} onNavigate={rememberQueue} href={commercialHref("agenda", {
                tenantId: tenant?.tenantId, leadId: activeLead.id, taskId: currentLeadTaskFeedback.taskId, view: "returns", returnTo: conversationOrigin,
              })}>Ver retorno na Agenda</Link>
            </p>
          )
        ) : null}
        <Link className={`${styles.secondaryButton} mt-2 max-sm:min-h-11`} onNavigate={rememberQueue} href={commercialHref("agenda", {
          tenantId: tenant?.tenantId, leadId: activeLead.id, view: "returns", returnTo: conversationOrigin, create: canSchedule ? "return" : undefined,
        })}>{canSchedule ? "Agendar retorno" : "Ver retornos"} <CalendarDays size={14} /></Link>
      </section>
    ) : null}
    {aiBriefText && !loadingDetail ? (
      <details className={`${styles.contextCard} ${styles.aiContext}`}>
        <summary><Sparkles size={13} aria-hidden="true" /> Resumo da IA</summary>
        <p className="mt-2">{aiBriefText}</p>
        {activeLead?.aiCommercialTemperature ? (
          <div className="mt-2"><StateBadge
            label={activeLead.aiCommercialTemperature === "hot" ? "Quente" : activeLead.aiCommercialTemperature === "warm" ? "Morno" : "Em leitura"}
            tone={activeLead.aiCommercialTemperature === "hot" ? "danger" : activeLead.aiCommercialTemperature === "warm" ? "warning" : "ai"}
          /></div>
        ) : null}
      </details>
    ) : null}
    <section className={styles.contextCard}>
      <h2>Atendimento</h2>
      {activeChat && <dl>
        <div><dt>Fila</dt><dd>{formatQueueStatusLabel(activeChat.queueStatus)}</dd></div>
        <div><dt>Canal</dt><dd>{[formatChannelLabel(channelIdentity.channel), channelIdentity.scope === "personal" ? "Pessoal" :
          channelIdentity.scope === "shared" ? "Compartilhado" : "", channelIdentity.phone].filter(Boolean).join(" · ")}</dd></div>
        <div><dt>Última atividade</dt><dd>{formatRelative(activeChat.lastMessageTime)}</dd></div>
      </dl>}
      {tenant?.tenantId && activeChat?.id && !activeChat.isGroup && hasCapability("manage_settings") ? <HistoryLinkControl
        key={`${tenant.tenantId}:${tenant.userId}:${activeChat.id}`} tenantId={tenant.tenantId} chatId={activeChat.id} /> : null}
      {attendance ? <p className="mt-2 text-[var(--cliente-card-text-soft)]">
        {automaticContactBlocked ? attendance.detail
          : awaitingHuman ? aiStateDescription : commercialAgentActive && commercialWorkflow ? commercialWorkflow.label : attendance.detail}
      </p> : null}
      {canReturnToCommercialAgent ? (
        <button type="button" onClick={() => void handleReturnToCommercialAgent()} disabled={updatingAi}
          className={`${styles.secondaryButton} mt-2 min-h-11`}>
          <Bot className="h-4 w-4" aria-hidden="true" /> Devolver à IA
        </button>
      ) : null}
      <div className="mt-3 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold">Controles do atendimento</h3>
        {attendance ? <StateBadge label={attendance.label} tone={attendance.tone} /> : null}
      </div>

      <label>
        Responsável pelo atendimento
        <select
          aria-label="Responsável pelo atendimento"
          value={metaForm.assignedUserId}
          disabled={!canOperate || !canManageQueue || savingMeta}
          onChange={event => setMetaForm(current => ({ ...current, assignedUserId: event.target.value }))}
        >
          <option value="">Sem responsável</option>
          {teamMembers.map(member => <option key={member.userId} value={member.userId}>{member.name}</option>)}
        </select>
      </label>

      <div className={styles.contextActions}>
        {canOperate && canManageQueue ? (
          <button type="button" className={styles.secondaryButton} disabled={savingMeta} onClick={() => void handleSaveMeta()}>
            {savingMeta ? "Salvando…" : "Salvar responsável"}
          </button>
        ) : null}
        {canOperate && !commercialExecution && !activeChat?.isGroup && !automaticContactBlocked ? (
          <button type="button" className={styles.secondaryButton} disabled={updatingAi} onClick={() => void handleToggleAi()}>
            {aiPaused ? "Reativar IA" : "Pausar IA"}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.secondaryButton}
          disabled={!canOperate || savingMeta}
          onClick={() => void handleQuickStatus(["resolved", "archived"].includes(activeChat?.status || "") ? "pending" : "resolved")}
        >
          {["resolved", "archived"].includes(activeChat?.status || "") ? "Reabrir atendimento" : "Resolver atendimento"}
        </button>
        <button type="button" className={styles.secondaryButton} onClick={() => void refreshSelected(true, true)}>
          <RefreshCw size={14} aria-hidden="true" /> Atualizar histórico
        </button>
        {canOperate && selectedChatId && allowAdvanced && (
          <button type="button" className={`${styles.secondaryButton} text-[var(--cliente-danger)]`}
            onClick={() => void deleteChats([selectedChatId])} disabled={deletingChats}>
            {deletingChats ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}
            Mover conversa para a lixeira
          </button>
        )}
      </div>
    </section>

    <details className={styles.contextCard}>
      <summary>Notas internas · {chatNotes.length}</summary>
      <div className="mt-2.5 space-y-2.5">
        {chatNotes.length ? chatNotes.slice(0, 3).map(note => (
          <div key={note.id} className="rounded-[7px] bg-[var(--cliente-surface-muted)] p-2">
            <p className="text-xs">{note.text}</p>
            <span className={styles.hint}>{note.authorName || "Equipe"}</span>
          </div>
        )) : <p className="text-xs text-[var(--cliente-card-text-soft)]">Nenhuma nota interna registrada.</p>}
        <button type="button" className={styles.textButton} disabled={recordingBusy} onClick={() => { setComposerMode("note"); setShowDetailsDrawer(false); }}>
          + Escrever nota interna
        </button>
      </div>
    </details>

    <details className={styles.contextCard}>
      <summary>Histórico, propostas e avançado</summary>
      <div className="mt-2.5">{extendedContextPanelContent}</div>
    </details>
  </div> : null;

  const signInNotice = requiresSignIn ? (
    <div className="inbox-notice inbox-notice-danger flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
      <p role="alert">Sua sessão expirou. Entre novamente para continuar esta conversa.</p>
      <Link className={styles.secondaryButton} prefetch={false}
        href={clientLoginHref(`/cliente/painel/inbox?${searchParams}`, tenant?.tenantId, "session-expired")}>Entrar novamente</Link>
    </div>
  ) : null;

  const queueUtilities = <>
    <section aria-label="Ações da fila" className={styles.queueUtilityActions}>
                {selectionMode && selectedVisibleChatIds.length ? (
                  <button
                    type="button"
                    onClick={() => void deleteChats(selectedVisibleChatIds)}
                    disabled={deletingChats}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-rose-600 px-3 text-xs font-bold text-white disabled:opacity-60"
                    aria-label="Apagar conversas selecionadas"
                  >
                    {deletingChats ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    {selectedVisibleChatIds.length}
                  </button>
                ) : null}
                {canOperate ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode((current) => !current);
                      setSelectedChatIds([]);
                      setShowAdvancedFilters(false);
                    }}
                    className={styles.secondaryButton}
                  >
                    {selectionMode ? "Cancelar" : "Selecionar"}
                  </button>
                ) : null}
                {commercialExecution?.status === "suspended" ? (
                  <span role="status" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold">
                    <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" /> IA pausada
                  </span>
                ) : null}
                {canManageAi && allowAdvanced && showAdvancedFilters && commercialExecution?.status === "suspended" ? (
                  <button type="button" onClick={() => void handleToggleGlobalAiResponses()}
                    disabled={updatingGlobalAi || loadingAiSettings}
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[#ede9fe] px-3 text-xs font-bold text-[#6d28d9] hover:brightness-95 disabled:opacity-55">
                    <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" /> Reativar IA
                  </button>
                ) : null}
                {canManageAi && allowAdvanced && showAdvancedFilters && currentAiSettings && commercialExecution?.status !== "suspended" ? (
                  <button
                    type="button"
                    onClick={() => void handleToggleGlobalAiResponses()}
                    disabled={updatingGlobalAi || loadingAiSettings || Boolean(commercialExecution && !commercialExecution.certificateId)}
                    className={cn(
                      "h-10 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-bold transition disabled:opacity-55",
                      commercialExecution ? "inline-flex" : "hidden sm:inline-flex",
                      !commercialExecution && globalAiResponsePaused
                        ? "bg-[#d9fdd3] text-[#147d45] hover:brightness-95"
                        : "bg-[#ede9fe] text-[#6d28d9] hover:brightness-95"
                    )}
                    aria-label={!commercialExecution && globalAiResponsePaused ? (aiTestChatIds !== null ? "Retomar IA somente no teste restrito" : "Retomar IA em todas as conversas") : "Pausar IA em todas as conversas"}
                    title={!commercialExecution && globalAiResponsePaused ? "Retomar respostas automáticas" : "Pausar respostas automáticas"}
                  >
                    {updatingGlobalAi || loadingAiSettings ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : !commercialExecution && globalAiResponsePaused ? (
                      <PlayCircle className="h-3.5 w-3.5" />
                    ) : (
                      <PauseCircle className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden min-[360px]:inline">{!commercialExecution && globalAiResponsePaused ? "Retomar IA" : "Pausar IA"}</span>
                    <span className="min-[360px]:hidden">IA</span>
                  </button>
                ) : null}
    </section>
      <details className={styles.tools}><summary>Opções da operação</summary>
      <div>
        <InboxHero
          title={canViewTeamRecords ? "Operação de conversas" : "Minha carteira de conversas"}
          subtitle={canViewTeamRecords
            ? "Acompanhe canais, responsáveis, prazos e onde a equipe precisa de ajuda."
            : "Veja quem precisa de resposta e quais oportunidades exigem sua próxima ação."}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setExperienceMode(allowAdvanced ? "essencial" : "completo")}
                className={cn(
                  "inline-flex items-center gap-2 rounded-[18px] border px-3 py-2.5 text-xs font-semibold transition",
                  allowAdvanced
                    ? "border-[color:color-mix(in_srgb,var(--cliente-ai)_18%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]"
                    : "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-card-text-muted)] hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-card-text)]"
                )}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {allowAdvanced ? "Modo simples" : "Mais opcoes"}
              </button>
              <button
                type="button"
                onClick={() => setShowQueueOverview((current) => !current)}
                className="inline-flex items-center gap-2 rounded-[18px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2.5 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-card-text)]"
                aria-expanded={showQueueOverview}
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
                {showQueueOverview ? "Ocultar resumo" : "Resumo da fila"}
              </button>
              {allowAdvanced && canManageQueue ? (
                <button
                  type="button"
                  onClick={handleDistributeQueue}
                  disabled={distributing}
                  className="inbox-toolbar-button inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)] disabled:opacity-60"
                >
                  {distributing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <UserRound className="h-3.5 w-3.5" />
                  )}
                  Distribuir conversas
                </button>
              ) : null}
              <StateBadge
                label={activeResponseState.label}
                tone={activeResponseState.tone}
              />
              <button
                type="button"
                onClick={() => void refreshSelected(true, true)}
                className="inbox-toolbar-button inline-flex items-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-panel-soft)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Atualizar
              </button>
            </div>
          }
        />
      </div>
      </details>
  </>;

  return (
    <div className={`inbox-refined client-daily-page space-y-3 ${styles.surface}`}>
      {aiExecutionDialog?.scope === aiScope && canManageAi ? <AiSuspensionDialog key={aiExecutionDialog.id}
        mode={aiExecutionDialog.mode} busy={updatingGlobalAi} error={aiExecutionError?.message ?? null}
        blockers={aiExecutionError?.blockers ?? []} onDismiss={() => setAiExecutionDialog(null)}
        onConfirm={handleCommercialExecution} /> : null}
      {connectTarget && connectTarget.scope === activeChannelsScope && tenant?.tenantId && tenant?.userId ? (
        <InboxConnectDialog key={activeChannelsScope} tenantId={tenant.tenantId} userId={tenant.userId}
          channels={channelsScope === activeChannelsScope ? tenantChannels : []}
          channelsLoading={channelsState === "loading"}
          managedQrAvailable={channelsScope === activeChannelsScope && managedQrAvailable}
          whatsAppAllowed={whatsAppAllowed}
          canManageChannels={canManageChannels} canManagePersonalChannel={canManagePersonalChannel}
          initialChannelId={connectTarget.channelId} chatId={connectTarget.chatId}
          onClose={() => setConnectTarget(null)} onConnected={loadTenantChannels} />
      ) : null}


      {tenant?.tenantId && canViewTeamRecords && queueOpened ? <CommercialOperationInbox key={`${tenant.tenantId}:${tenant.userId}`} tenantId={tenant.tenantId}
        userId={tenant.userId} canOperate={canOperate} /> : null}

      {showQueueOverview && hasCurrentChatList && !waitingForChatList ? <div className="hidden gap-3 xl:grid xl:grid-cols-5">
        <InboxMetricCard
          label="Conversas ativas"
          value={String(filteredChats.length)}
          detail="Visíveis no filtro atual"
          icon={PanelRightOpen}
          tone="info"
        />
        <InboxMetricCard
          label="Precisa resposta"
          value={String(conversationsNeedingReply)}
          detail={breachedConversations ? `${breachedConversations} fora do prazo` : "fila sob controle"}
          icon={Clock3}
          tone={conversationsNeedingReply ? "warning" : "success"}
        />
        <InboxMetricCard
          label="Sem responsavel"
          value={String(unassignedConversations)}
          detail="distribuir para nao perder lead"
          icon={UserRound}
          tone={unassignedConversations ? "warning" : "success"}
        />
        <InboxMetricCard
          label="Assistente pausado"
          value={String(aiPausedConversations)}
          detail="conversas em modo humano"
          icon={Bot}
          tone={aiPausedConversations ? "ai" : "success"}
        />
        <InboxMetricCard
          label="Com oportunidade"
          value={String(linkedLeadConversations)}
          detail="conectadas a oportunidades"
          icon={FolderKanban}
          tone="info"
        />
      </div> : null}

      {error && !selectedChatId ? (
        <div role="alert" aria-live="assertive" className="inbox-notice inbox-notice-danger flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{error}</p>
        </div>
      ) : null}

      <section
        ref={conversationWorkspaceRef}
        data-has-context={showDesktopContextPanel}
        data-chat-open={Boolean(selectedChatId)}
        style={workspaceHeight ? { height: workspaceHeight, maxHeight: workspaceHeight, minHeight: 0, gridTemplateRows: "minmax(0, 1fr)" } : undefined}
        className={cn(
          "inbox-workspace grid min-w-0 grid-cols-1 gap-0 xl:h-[calc(100dvh-14rem)] xl:min-h-0 xl:grid-cols-[minmax(280px,330px)_minmax(0,1.7fr)] xl:gap-3",
          selectedChatId
            ? "min-h-0 max-xl:fixed max-xl:inset-0 max-xl:z-[60] max-xl:block max-xl:bg-white"
            : "max-xl:min-h-[82vh]",
          showDesktopContextPanel
            ? "2xl:grid-cols-[minmax(280px,330px)_minmax(0,1.7fr)_minmax(280px,320px)]"
            : "2xl:grid-cols-[minmax(280px,330px)_minmax(0,1.8fr)]"
        )}
      >
        <PanelCard className={cn(
          "inbox-rail inbox-whatsapp-list min-h-0 min-w-0 flex-col overflow-hidden max-xl:min-h-[100dvh] max-xl:rounded-none max-xl:border-0 max-xl:shadow-none xl:flex xl:h-full",
          selectedChatId ? "hidden" : "flex"
        )}>
          <div className="inbox-mobile-list-header border-b border-[var(--cliente-border)] p-3.5 sm:p-4">
            <div className={styles.railHeading}>
              <div className="flex min-w-0 items-center gap-2">
                <Link
                  href="/cliente/painel"
                  className="hidden h-10 shrink-0 items-center justify-center gap-1 rounded-full px-2 text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-muted)] sm:hidden"
                  aria-label="Voltar para Inicio"
                >
                  <ArrowLeft className="h-5 w-5" />
                  <span className="text-xs font-semibold">Inicio</span>
                </Link>
                <div className="min-w-0">
                  <h1 className="truncate" tabIndex={-1}>
                    Conversas
                  </h1>
                  <p className="mt-1 text-xs">
                    {canViewTeamRecords ? "Fila da empresa" : "Minha fila"}
                  </p>
                </div>
              </div>
              <div className={styles.railOptions}>
                <div className="lg:hidden"><ClienteHelp compact /></div>
                {canConnectChannel && <button type="button" className={styles.iconButton} aria-label="Conectar canais" title="Conectar canais" onClick={() => openConnectDialog()}><Plus className="h-4 w-4" /></button>}
                <button
                  type="button"
                  onClick={() => setShowAdvancedFilters((current) => !current)}
                  className={`relative ${styles.iconButton}`}
                  aria-label={showAdvancedFilters ? "Ocultar filtros" : "Mostrar filtros"}
                  aria-haspopup="dialog"
                  aria-expanded={showAdvancedFilters}
                  aria-describedby={activeFilterCount ? "inbox-filter-count" : undefined}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  {activeFilterCount ? (
                    <span aria-hidden="true" className="absolute -right-1 -top-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-[var(--cliente-selection)] px-1 text-[10px] font-black text-[var(--cliente-selection-ink)]">
                      {activeFilterCount}
                    </span>
                  ) : null}
                </button>
                <span id="inbox-filter-count" className="sr-only">{activeFilterCount} {activeFilterCount === 1 ? "filtro ativo" : "filtros ativos"}</span>
              </div>

            </div>
            {selectionMode && <div className={styles.queueSelectionBar}>
              <span>{selectedVisibleChatIds.length} {selectedVisibleChatIds.length === 1 ? "conversa selecionada" : "conversas selecionadas"}</span>
              <button type="button" className={styles.secondaryButton} onClick={() => { setSelectionMode(false); setSelectedChatIds([]); }}>Cancelar seleção</button>
              {selectedVisibleChatIds.length > 0 && <button type="button" className={styles.secondaryButton} disabled={deletingChats}
                onClick={() => void deleteChats(selectedVisibleChatIds)}>Mover para lixeira</button>}
            </div>}
            {canOperate && hasModule("ai") ? (
              <Link href={handoffQueueHref(tenant?.tenantId)} className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)] focus-visible:outline-2">
                <MessageSquare className="h-4 w-4" aria-hidden="true" /> Pedidos de atendimento
              </Link>
            ) : null}

            <div className="mt-3 space-y-3 sm:mt-4">
              <div role="search" aria-label="Conversas" className="client-input inbox-mobile-search flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm text-[var(--cliente-card-text-muted)] focus-within:ring-2 focus-within:ring-[var(--cliente-border-strong)]">
                <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--cliente-card-text-soft)]" />
                <input
                  ref={searchInput}
                  value={search}
                  onChange={(event) => { queueRestoreAnchor.current = null; setSearch(event.target.value); }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      setListSearch(search.trim());
                    } else if (event.key === "Escape" && search) {
                      event.preventDefault();
                      clearConversationSearch();
                    }
                  }}
                  enterKeyHint="search"
                  maxLength={120}
                  placeholder="Buscar conversa"
                  aria-label="Buscar conversa"
                  className="min-h-10 w-full bg-transparent outline-none placeholder:text-[var(--cliente-card-text-soft)]"
                />
                {search && (
                  <button type="button" onClick={clearConversationSearch} aria-label="Limpar busca"
                    className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-[var(--cliente-surface-hover)]">
                    <X aria-hidden="true" className="h-4 w-4" />
                  </button>
                )}
              </div>

              <nav className={`${styles.queueNav} ${styles.quickFilters}`} aria-label="Conversas na lista">
                <button type="button" aria-pressed={!unreadOnly && queueFilter === "all" && assignedUserFilter === "all" && conversationTypeFilter === "all"} onClick={() => { clearConversationFilters(); }}>Todas</button>
                <button type="button" aria-pressed={conversationTypeFilter === "contacts" && !unreadOnly && queueFilter === "all"} onClick={() => { clearConversationFilters(); setConversationTypeFilter("contacts"); }}>Clientes</button>
                <button type="button" aria-pressed={queueFilter === "awaiting_reply" || queueFilter === "assigned_waiting"} onClick={() => { clearConversationFilters(); setQueueFilter("awaiting_reply"); }}>A responder</button>
                <button type="button" aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(!unreadOnly); }}>Não lidas {!waitingForChatList && unreadChats.length > 0 && <span title="Conversas carregadas com mensagens não lidas" className={styles.unreadCount}>{unreadChats.length}</span>}</button>
                <button type="button" aria-pressed={conversationTypeFilter === "groups"} onClick={() => { clearConversationFilters(); setConversationTypeFilter("groups"); }}>Grupos</button>
              </nav>
              <InboxQueueFilters open={showAdvancedFilters} onClose={() => setShowAdvancedFilters(false)} activeCount={activeFilterCount}
                onClear={clearConversationFilters} utilities={queueUtilities}>
                <div className={styles.filtersPanel}>
                  <nav className={styles.queueNav} aria-label="Filas adicionais">
                    <button type="button" aria-pressed={assignedUserFilter === tenant?.userId} onClick={() => setAssignedUserFilter(assignedUserFilter === tenant?.userId ? "all" : (tenant?.userId || "all"))}>
                      Minhas
                    </button>
                    {canViewTeamRecords ? (
                      <button type="button" aria-pressed={queueFilter === "unassigned"} onClick={() => setQueueFilter(queueFilter === "unassigned" ? "all" : "unassigned")}>
                        Sem atendente
                      </button>
                    ) : null}
                    <button type="button" aria-pressed={queueFilter === "sla_breached"} onClick={() => setQueueFilter(queueFilter === "sla_breached" ? "all" : "sla_breached")}>
                      Atrasadas
                    </button>
                    <button type="button" aria-pressed={waitingCustomerOnly} onClick={() => setWaitingCustomerOnly(!waitingCustomerOnly)}>
                      Aguardando cliente
                    </button>
                    <button type="button" aria-pressed={statusFilter === "resolved"} onClick={() => setStatusFilter(statusFilter === "resolved" ? "all" : "resolved")}>
                      Resolvidas
                    </button>
                  </nav>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className={styles.filterField}>Canal
<select
                      aria-label="Canal de atendimento"
                      value={channelFilter}
                      onChange={(event) => setChannelFilter(event.target.value)}
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-xs font-medium outline-none"
                    >
                      <option value="all">Todos os canais</option>
                      {availableChannels.map((channel) => (
                        <option key={channel} value={channel}>
                          {formatChannelLabel(channel)}
                        </option>
                      ))}
                    </select></label>

                    <label className={styles.filterField}>Número ou conta
<select
                      aria-label="Filtrar por número conectado"
                      value={channelInstanceFilter}
                      onChange={(event) => setChannelInstanceFilter(event.target.value)}
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-xs font-medium outline-none"
                    >
                      <option value="all">Todos os números</option>
                      {availableChannelInstances.map((channel) => (
                        <option key={channel.id} value={channel.id}>{channel.label}</option>
                      ))}
                    </select></label>

                    {canViewTeamRecords ? (
                      <label className={styles.filterField}>Responsável
<select
                        aria-label="Filtrar por responsável"
                        value={assignedUserFilter}
                        onChange={(event) => setAssignedUserFilter(event.target.value)}
                        className="client-input h-8 w-full rounded-[7px] border px-2.5 text-xs font-medium outline-none"
                      >
                        <option value="all">Toda a equipe</option>
                        {availableAssignees.map((assignee) => (
                          <option key={assignee.userId} value={assignee.userId}>
                            {assignee.name}
                          </option>
                        ))}
                      </select></label>
                    ) : null}

                    <label className={styles.filterField}>Temperatura
<select
                      aria-label="Filtrar por temperatura"
                      value={temperatureFilter}
                      onChange={(event) => setTemperatureFilter(event.target.value)}
                      className="client-input h-8 w-full rounded-[7px] border px-2.5 text-xs font-medium outline-none"
                    >
                      <option value="all">Qualquer temperatura</option>
                      <option value="hot">Quentes</option>
                      <option value="warm">Mornos</option>
                      <option value="cold">Frios</option>
                    </select></label>
                  </div>


                </div>
              </InboxQueueFilters>
              {channelsState === "error" ? <p role="status" className="text-xs">Não foi possível verificar os canais. <button type="button" className="underline" onClick={() => void loadTenantChannels()}>Tentar novamente</button></p> : null}
              {showChannelStatus ? (
                <div className="grid gap-1.5 rounded-lg bg-[var(--cliente-panel-soft)] p-3 text-sm text-[var(--cliente-text-muted)]">
                  <div role="status" className="grid gap-1">
                    {canReceiveSiteChats ? <p className="font-medium text-[var(--cliente-card-text)]">Chat do site publicado</p> : null}
                    {externalConnections.attention.length ? (
                      <p>Revise a conexão de {channelList.format(externalConnections.attention.map(formatChannelLabel))}.</p>
                    ) : null}
                    {externalConnections.pending.length ? (
                      <p>{channelList.format(externalConnections.pending.map(formatChannelLabel))} aguardando confirmação.</p>
                    ) : null}
                    {!canReceiveSiteChats && !externalConnections.connected && !externalConnectionsNeedReview ? (
                      <p>WhatsApp, Instagram e Messenger sem conexão.</p>
                    ) : null}
                    {siteChatPublished === null ? <p>Não foi possível verificar o chat do site.</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {externalConnectionsNeedReview && canManageChannels && tenant?.tenantId ? (
                      <Link className={styles.secondaryButton} href={inboxChannelSettingsHref(tenant.tenantId, selectedChatId, { fromQueue: waitingForFirstConversation })}>Revisar canais</Link>
                    ) : canConnectChannel ? (
                      <button type="button" className={styles.secondaryButton} onClick={() => openConnectDialog()}>
                        {externalConnectionsNeedReview ? "Revisar conexão" : "Conectar canal externo"}
                      </button>
                    ) : null}
                    {siteChatPublished === false && !externalConnections.connected && canManageSiteChat ? (
                      <Link className={styles.secondaryButton} href={commercialHref("capture", { tenantId: tenant?.tenantId })}>Configurar chat do site</Link>
                    ) : null}
                    {siteChatPublished === null ? (
                      <button type="button" className="text-xs underline" onClick={() => void loadTenantChannels()}>Verificar novamente</button>
                    ) : null}
                  </div>
                  {!canConnectChannel && (externalConnectionsNeedReview || (!canReceiveSiteChats && !canManageSiteChat)) ? (
                    <p className="text-xs">Peça a um administrador para configurar os canais da empresa.</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className={`${styles.conversationList} flex-1 overflow-x-hidden overflow-y-auto max-xl:pb-24`}>
            {!selectedChatId && !waitingForChatList && queueReturnNotice?.scope === selectionScope &&
              !filteredChats.some(chat => chat.id === queueReturnNotice.id) ? (
              <p role="status" className="m-2 rounded-lg bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs text-[var(--cliente-card-text-muted)]">
                {chatHasMore ? "A conversa que você abriu ainda não apareceu nesta lista. Você pode buscar em mais conversas."
                  : "A conversa que você abriu está fora desta lista. Ajuste os filtros para encontrá-la novamente."}
              </p>
            ) : null}
            {chatListError && !waitingForChatList ? (
              <div role="alert" className="m-2 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--cliente-danger-soft)] px-3 py-2 text-sm text-[var(--cliente-card-text)]">
                <span>{chatListError.message}</span>
                <button type="button" className={styles.secondaryButton} disabled={loadingMoreChats}
                  onClick={() => void loadChats(chatListError.cursor ? { append: true, cursor: chatListError.cursor } : undefined)}>
                  Tentar novamente
                </button>
              </div>
            ) : null}
            {waitingForChatList && (listSearch || searchPending) ? (
              <p className="p-3 text-sm text-[var(--cliente-card-text-muted)]" role="status">Buscando conversas…</p>
            ) : waitingForChatList ? (
              <div className="space-y-1 p-2.5" role="status" aria-label="Carregando conversas">
                {Array.from({ length: 7 }, (_, index) => (
                  <div key={index} className="flex min-h-[76px] items-center gap-3 rounded-2xl px-2.5 py-3">
                    <div className="h-11 w-11 shrink-0 animate-pulse rounded-full bg-[var(--cliente-surface-muted)]" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="h-3.5 w-2/5 animate-pulse rounded bg-[var(--cliente-surface-muted)]" />
                        <div className="h-3 w-10 animate-pulse rounded bg-[var(--cliente-surface-muted)]" />
                      </div>
                      <div className="h-3 w-4/5 animate-pulse rounded bg-[var(--cliente-surface-muted)]" />
                    </div>
                  </div>
                ))}
                <span className="sr-only">Carregando conversas</span>
              </div>
            ) : filteredChats.length === 0 && chatListError ? null : waitingForFirstConversation ? (
              <div className="p-2">
                <EmptyState
                  title="Receba a primeira mensagem"
                  description={firstConversationDescription}
                  action={tenant?.tenantId && deliveryTestChannels.length > 0 ? (
                    deliveryTestChannels.length === 1 ? (
                      <Link className={cn(styles.secondaryButton, "!min-h-11")} href={whatsappDeliveryTestHref(tenant.tenantId, deliveryTestChannels[0].id, "conversas")}>
                        Testar número conectado
                      </Link>
                    ) : (
                      <details className="min-w-0 max-w-full text-left">
                        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Escolher número para testar</summary>
                        <ul className="grid gap-2">
                          {deliveryTestChannels.map(channel => (
                            <li key={channel.id}>
                              <Link className={cn(styles.secondaryButton, "!min-h-11 max-w-full break-words")} href={whatsappDeliveryTestHref(tenant.tenantId, channel.id, "conversas")}>
                                {[channel.displayName || "WhatsApp", channel.phoneNumber].filter(Boolean).join(" · ")}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )
                  ) : undefined}
                />
              </div>
            ) : filteredChats.length === 0 ? (
              <div className="p-2">
                <EmptyState
                  title={chatHasMore ? "Nenhum resultado até aqui" : unreadOnly ? "Nenhuma conversa marcada como não lida" : leadIdFromQuery && !queueIsFiltered ? "Este cliente ainda não tem conversa" : "Nenhuma conversa encontrada"}
                  description={chatHasMore
                    ? "Ainda há conversas para consultar."
                    : leadIdFromQuery && !queueIsFiltered
                      ? "Envie a primeira mensagem por um WhatsApp conectado para iniciar o atendimento."
                      : unreadOnly ? "Abra Todas para ver as demais conversas."
                        : queueIsFiltered ? "Tente outro termo ou ajuste os filtros." : "As novas mensagens vão aparecer aqui."}
                  action={leadIdFromQuery && canOperate && !chatHasMore && !queueIsFiltered ? (
                    <form onSubmit={handleStartLeadConversation} className="mx-auto max-w-md space-y-2 text-left">
                      {signInNotice}
                      <label className="block">
                        <span className="mb-1 block text-xs font-bold text-[var(--cliente-card-text-soft)]">Enviar usando</span>
                        <select value={outboundChannelId} onChange={(event) => setOutboundChannelId(event.target.value)} className="client-input w-full rounded-xl border px-3 py-2.5 text-sm font-semibold outline-none" disabled={sending || availableOutboundWhatsApps.length <= 1}>
                          {availableOutboundWhatsApps.length === 0 ? <option value="">Nenhum WhatsApp disponível</option> : null}
                          {availableOutboundWhatsApps.map((channel) => (
                            <option key={channel.id} value={channel.id}>{[channel.displayName || "WhatsApp", channel.phoneNumber, channel.ownerUserName].filter(Boolean).join(" · ")}</option>
                          ))}
                        </select>
                      </label>
                      {draftPersistenceFailed ? <p role="status" className="text-xs text-[var(--cliente-warning)]">{DRAFT_STORAGE_NOTICE}</p> : null}
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          value={messageText}
                          onChange={(event) => setMessageText(event.target.value)}
                          placeholder="Escreva a primeira mensagem"
                          className="client-input min-w-0 flex-1 rounded-xl border px-3 py-2.5 text-sm outline-none"
                          disabled={sending || !outboundChannelId}
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={sending || !messageText.trim() || !outboundChannelId || requiresSignIn}
                          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-sm font-bold text-[#07130C] transition hover:brightness-95 disabled:opacity-55"
                        >
                          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                          Iniciar conversa
                        </button>
                      </div>
                    </form>
                  ) : undefined}
                />
              </div>
            ) : (
              filteredChats.map((chat) => (
                <div key={chat.id} className="inbox-conversation-row relative">
                  {selectionMode ? (
                    <input
                      type="checkbox"
                      aria-label={`Selecionar conversa de ${chat.contactName || chat.contactPhone || "contato"}`}
                      checked={selectedVisibleChatIds.includes(chat.id)}
                      onChange={() => toggleChatSelection(chat.id)}
                      className="absolute left-3 top-1/2 z-10 h-5 w-5 -translate-y-1/2 accent-[#00a884]"
                    />
                  ) : null}
                  <div className={selectionMode ? "pl-9" : ""}>
                    <ConversationListItem
                      chat={chat}
                      showAccount={distinguishChannels}
                      active={chat.id === selectedChatId}
                      onSelect={() => selectionMode ? toggleChatSelection(chat.id) : openQueueConversation(chat.id)}
                    />
                  </div>
                </div>
              ))
            )}
            {!waitingForChatList && chatNextCursor && !chatListError?.cursor ? (
              <div className="p-3 text-center">
                <button
                  type="button"
                  onClick={() => void loadChats({ append: true, cursor: chatNextCursor })}
                  disabled={loadingMoreChats}
                  className="inline-flex min-h-9 items-center gap-2 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 text-xs font-medium text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-hover)] disabled:opacity-60"
                >
                  {loadingMoreChats ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {loadingMoreChats
                    ? "Buscando..."
                    : queueIsFiltered || leadIdFromQuery
                      ? "Buscar em mais conversas"
                      : "Carregar mais conversas"}
                </button>
              </div>
            ) : null}
          </div>
        </PanelCard>

        {!selectedChatId ? (
          <div className={`${styles.emptyThread} ${styles.desktopEmpty}`}>
            <MessageSquare className="h-10 w-10 text-[var(--cliente-primary)]" />
            <h2>{waitingForFirstConversation ? "Primeira conversa" : "Selecione uma conversa"}</h2>
            <p>{waitingForFirstConversation ? "Veja na lista como receber sua primeira mensagem." : "Escolha uma conversa na lista para abrir o atendimento."}</p>
            <div className={styles.contextActions}>
              <Link href={commercialHref("crm", { tenantId: tenant?.tenantId })} className={styles.secondaryButton}>Buscar cliente</Link>
            </div>
          </div>
        ) : null}
        <PanelCard className={cn(
          "inbox-thread-shell min-h-0 min-w-0 flex-col overflow-hidden max-xl:rounded-none max-xl:border-0 max-xl:shadow-none",
          activeChat?.channel === "instagram" && channelStyles.instagramThread,
          selectedChatId ? "flex h-full" : "hidden"
        )}>
          {selectedChatId ? signInNotice : null}
          {(error || conversationLoadError) && selectedChatId ? (
            <div role="alert" className="inbox-notice inbox-notice-danger flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <p className="min-w-0 flex-1">{error || conversationLoadError}</p>
              <button type="button" disabled={loadingDetail || loadingMessages} onClick={() => {
                setError(null);
                setDetailLoadError(null);
                setMessagesLoadError(null);
                void loadSelectedChat(selectedChatId);
              }} className="min-h-10 shrink-0 rounded-lg border px-2 font-semibold disabled:opacity-50">Atualizar conversa</button>
            </div>
          ) : null}
          <div className="inbox-thread-header inbox-chat-header max-h-[45%] shrink-0 overflow-y-auto border-b border-[var(--cliente-border)] p-2.5 pt-[calc(env(safe-area-inset-top)+0.625rem)] sm:p-3">
            <div className={`${styles.threadHeaderRow} flex flex-wrap items-center justify-between gap-2 sm:gap-3`}>
              <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:flex-1 sm:basis-56 sm:gap-3">
                <button
                  type="button"
                  onClick={returnToQueue}
                  className="inbox-thread-back-button inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-muted)]"
                  aria-label="Voltar para conversas"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <ContactAvatar
                  name={activeChat?.contactName}
                  phone={activeChat?.contactPhone}
                  photoUrl={activeChat?.contactPhotoUrl}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <h3 ref={threadTitleRef} tabIndex={-1} className={styles.threadTitle} title={whatsAppConversationName(activeChat || {})}>
                    {whatsAppConversationName(activeChat || {})}
                  </h3>
                  <div className={`${styles.threadContext} mt-1`}>
                    <ConversationChannelBadge {...channelIdentity} />
                    {activeChat ? <span className="hidden sm:inline-flex"><StateBadge label={activeResponseState.label} tone={activeResponseState.tone} /></span> : null}
                    <span className={styles.owner} title={activeChatOwnerName}>{activeChatOwnerName}</span>
                    {activeSla.breached && <StateBadge label={activeSla.label} tone="danger" />}
                    {attendance && !automaticContactBlocked ? <span role="status" title={attendance.detail}>
                      <StateBadge label={attendance.label} tone={attendance.tone} />
                    </span> : null}
                  </div>
                  {returnLink ? (
                    <Link href={returnLink.href} className="mt-1 inline-flex min-h-8 max-sm:min-h-11 items-center gap-1 text-xs font-semibold text-[var(--cliente-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cliente-primary)]">
                      <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /> {returnLink.label}
                    </Link>
                  ) : null}
                </div>
                <button
                  ref={conversationContextButton}
                  type="button"
                  onClick={() => {
                    contextHandoffOpenerScope.current = null;
                    if (isWideContextViewport) {
                      const next = !showDesktopContextPanel;
                      setPinConversationContext(next);
                      setShowDetailsDrawer(false);
                      if (contextPreferenceKey) writeClientPreference(contextPreferenceKey, next ? "open" : "closed");
                    } else {
                      setShowDetailsDrawer(true);
                    }
                  }}
                  disabled={!showContextPanel}
                  className="inbox-thread-details-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-semibold text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-hover)] disabled:opacity-50"
                  aria-label={showDesktopContextPanel ? "Ocultar ficha do cliente" : "Abrir ficha do cliente"}
                  aria-expanded={shouldRenderContextPanel}
                  aria-controls="inbox-customer-context"
                  aria-haspopup={isWideContextViewport ? undefined : "dialog"}
                >
                  <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Ficha</span>
                </button>
              </div>

              <div className={`${styles.headerActions} flex shrink-0 items-center gap-1.5 max-sm:ml-auto sm:flex-wrap sm:gap-2`}>
                <div className="xl:hidden"><ClienteHelp compact /></div>
                {canOperate && canSchedule && hasModule("ai") && tenant?.tenantId && activeChat?.id === selectedChatId && activeChat.leadId ? (
                  <CustomerCallbackReview key={JSON.stringify([arrivalScope, activeChat.leadId])} tenantId={tenant.tenantId} chatId={activeChat.id}
                    inboundAt={toDate(activeChat.lastClientMessageAt)?.getTime()} outboundAt={toDate(activeChat.lastAgentMessageAt)?.getTime()}
                    showSource={(source) => openCurrentSourceMessage(source, "callback")} onReviewed={() => { void refreshSelected(true); }} />
                ) : null}
                {canManageScheduledFollowUp && tenant?.tenantId && activeChat ? (
                  <ScheduledFollowUp key={JSON.stringify([arrivalScope, activeChat.leadId])} tenantId={tenant.tenantId} chatId={activeChat.id}
                    scheduleId={activeChat.commercialFollowUpId} lastInboundAt={toDate(activeChat.lastClientMessageAt)?.getTime()}
                    channelsHref={channelsSettingsHref} automaticContactBlocked={automaticContactBlocked} />
                ) : null}
                {selectedChatId ? <button type="button" className={`${styles.primaryButton} hidden sm:inline-flex`} disabled={!canOperate || savingMeta} onClick={() => void handleQuickStatus(["resolved", "archived"].includes(activeChat?.status || "") ? "pending" : "resolved")}>{["resolved", "archived"].includes(activeChat?.status || "") ? "Reabrir" : "Resolver"}</button> : null}
                {canTakeoverThread ? (
                  <button
                    type="button"
                    onClick={() => void handleTakeover()}
                    disabled={!selectedChat || updatingAi}
                    data-v4-solid
                    className="inbox-thread-takeover inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] bg-[var(--cliente-whatsapp)] px-3 text-xs font-semibold text-white hover:brightness-95 disabled:opacity-55 max-sm:min-h-11 max-[359px]:px-2"
                    aria-label={takeoverNeedsReview ? "Conferir atendimento" : "Assumir esta conversa"}
                    title={takeoverNeedsReview ? "Conferir quem assumiu esta conversa" : "Assumir esta conversa e pausar as respostas automáticas"}
                  >
                    {updatingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserRound className="h-3.5 w-3.5" />}
                    <span className="text-xs">{takeoverNeedsReview ? "Conferir" : "Assumir"}</span>
                  </button>
                ) : canOperate && !commercialExecution && !activeChat?.isGroup && !automaticContactBlocked ? (
                  <button
                    type="button"
                    onClick={() => void handleToggleAi()}
                    disabled={!selectedChat || updatingAi}
                    className="inbox-thread-takeover inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)] disabled:opacity-55"
                    title={aiPaused ? "Devolver atendimento automatico para a IA" : "Pausar a IA nesta conversa"}
                  >
                    {updatingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />}
                    <span className="hidden sm:inline">{aiPaused ? "Reativar IA" : "Pausar IA"}</span>
                  </button>
                ) : null}
                {activeCallHref && hasModule("calls") ? (
                  <button
                    type="button"
                    onClick={() => void handleCreateCallTask()}
                    disabled={savingLeadTask || !canOperate}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-emerald-300/20 bg-emerald-500/10 text-emerald-700 transition hover:bg-emerald-500/16 disabled:opacity-60 max-sm:min-h-11 max-sm:min-w-11 sm:w-auto sm:px-3 sm:py-2.5"
                    aria-label="Ligar"
                  >
                    {savingLeadTask ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PhoneCall className="h-3.5 w-3.5" />}
                    <span className="hidden sm:inline">Ligar</span>
                  </button>
                ) : null}
              </div>
            </div>

            {activeLead ? (
              <details className="mt-2 hidden">
                <summary className="cursor-pointer py-1 text-xs font-semibold text-[var(--cliente-card-text-muted)]">Contexto comercial</summary>
                <div className="max-h-[30vh] overflow-y-auto py-2">
                  <p className="mb-2 truncate text-xs text-[var(--cliente-card-text-soft)]">
                    Empresa: {detail?.company?.name || tenant?.tenantName || "Cliente"}
                    {detail?.company?.niche ? ` / ${detail.company.niche}` : ""}
                  </p>
              <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-3">
                <div className="rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-primary)_16%,var(--cliente-border))] bg-[var(--cliente-panel-soft)] px-3 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-primary)]">Origem</p>
                  <p className="mt-1 truncate text-sm font-black text-[var(--cliente-card-text)]">{activeAttribution.campaign}</p>
                  <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">{activeAttribution.source}</p>
                </div>
                <div className="rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-ai)_16%,var(--cliente-border))] bg-[var(--cliente-ai-soft)] px-3 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-ai)]">Proxima acao</p>
                    <StateBadge label={formatTemperature(activeLead.aiCommercialTemperature)} tone={getTemperatureTone(activeLead.aiCommercialTemperature)} />
                  </div>
                  <p className="mt-1 truncate text-sm font-black text-[var(--cliente-card-text)]">{formatAiAction(activeLead.aiNextAction)}</p>
                  <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">{activeLead.aiResponseGoal || "sem objetivo da IA"}</p>
                </div>
                <div className="rounded-2xl border border-[color:color-mix(in_srgb,var(--cliente-success)_16%,var(--cliente-border))] bg-[var(--cliente-card)] px-3 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--cliente-success)]">Oferta provavel</p>
                  <p className="mt-1 truncate text-sm font-black text-[var(--cliente-card-text)]">{activeLead.aiRecommendedOffer || "Ainda nao definida"}</p>
                  <p className="mt-1 truncate text-xs text-[var(--cliente-card-text-soft)]">Use para responder sem perder o contexto comercial.</p>
                </div>
              </div>
                </div>
              </details>
            ) : null}

          </div>

          {attendance && automaticContactBlocked ? <div role="status"
            className="flex shrink-0 items-start gap-2 border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-2 text-xs">
            <AlertCircle size={16} aria-hidden="true" className="shrink-0 text-[var(--cliente-primary)]" />
            <div className="min-w-0">
              <p className="font-semibold text-[var(--cliente-text)]">{attendance.label}</p>
              <p className="text-[var(--cliente-card-text-soft)]">{attendance.detail}</p>
            </div>
          </div> : null}

          {handoffVisible ? <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 text-xs">
            <span className="min-w-0 font-medium text-[var(--cliente-card-text)]">Passagem para a equipe</span>
            <button ref={handoffSummaryButton} type="button" aria-controls="inbox-customer-context"
              aria-haspopup={isWideContextViewport ? undefined : "dialog"}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 font-semibold text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)] focus-visible:outline focus-visible:outline-2"
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                contextHandoffOpenerScope.current = arrivalScope;
                setHandoffFocusScope(arrivalScope);
                setShowDetailsDrawer(true);
              }}>Ver resumo <ArrowRight size={14} aria-hidden="true" /></button>
          </div> : null}

          {channelIssue && activeChannelConfig ? <section aria-label="Situação do canal"
            className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-3 py-1.5 text-xs text-[var(--cliente-text)]">
            <div className="min-w-0 flex-1 basis-52 break-words" role="status">
              <p className="font-semibold">{channelIssue.label} · {activeChannelConfig.displayName || formatChannelLabel(channelIdentity.channel)}</p>
              <p>{channelCheckStartedHere && channelsState === "error" ? "A consulta falhou. Tente atualizar novamente."
                : activeChannelConfig.source === "agency_env" ? "A Cyprian gerencia este número. A Ajuda pode orientar a revisão."
                  : !canReconnectConversation && !channelsSettingsHref ? "Peça a um administrador para revisar o canal."
                    : channelSendBlocked ? "Você pode manter a mensagem no rascunho."
                      : "A entrada de novas mensagens precisa de revisão."}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-3">
              {canReconnectConversation ? <button type="button" className="min-h-11 font-semibold underline" onClick={() => {
                rememberQueue();
                openConnectDialog(activeChannelConfig.id);
              }}>Reconectar WhatsApp</button>
                : channelsSettingsHref ? <Link onNavigate={rememberQueue} className="inline-flex min-h-11 items-center font-semibold underline" href={channelsSettingsHref}>Revisar canal</Link> : null}
              <button type="button" className="min-h-11 font-semibold underline disabled:opacity-60" disabled={channelsState === "loading"} onClick={() => {
                setChannelCheckedScope(channelIssueScope);
                void loadTenantChannels();
              }}>{channelsState === "loading" ? "Atualizando…" : "Atualizar situação"}</button>
            </div>
          </section> : null}
          {channelCheckStartedHere && hasCurrentChannels && !channelIssue && activeChannelConfig?.outboundReady === true
            ? <p role="status" className="sr-only">Canal disponível para envio.</p> : null}
          {tenant?.tenantId && selectedChatId && selectedChatId === searchParams.get("chatId") && searchParams.get("messageId") ?
            <ReferencedConversationMessage<MessageItem> onClose={() => {
              const href = closeConversationMessage(new URL(window.location.href), selectedChatId, searchParams.get("messageId")!);
              if (href) window.history.replaceState(null, "", href);
              threadTitleRef.current?.focus({ preventScroll: true });
            }} key={`source:${tenant.tenantId}:${tenant.userId}:${selectedChatId}:${searchParams.get("messageId")}:${searchParams.get("messageGeneration")}:${searchParams.get("messageRevision")}`}
              tenantId={tenant.tenantId} chatId={selectedChatId} messageId={searchParams.get("messageId")!} generation={searchParams.get("messageGeneration")} expectedRevision={searchParams.get("messageRevision")}
              title={searchParams.get("messagePurpose") === "campaign_reply" ? "Resposta do cliente"
                : searchParams.get("messagePurpose") === "callback" ? "Pedido de retorno"
                : searchParams.get("messagePurpose") === "qualification" ? "Origem da qualificação"
                : searchParams.get("messagePurpose") === "proposal_delivery" && canReturnToProposal ? "Mensagem da proposta"
                : handoffUpdate?.source.messageId === searchParams.get("messageId") ? "Resposta recente do cliente"
                : handoffSource?.messageId === searchParams.get("messageId") ? "Mensagem da passagem" : undefined}
              renderMessage={message => <><p className="mb-2 text-xs">{formatDateTime(message.createdAt)}</p><MessageBubble message={message} chatId={selectedChatId} canOperate={false} transcriptInitiallyOpen /></>} /> : null}
          <div
            ref={messagesScrollRef}
            style={{ overflowAnchor: "none" }}
            onScroll={readingPosition.onScroll}
            onWheel={readingPosition.cancelRestore}
            onTouchStart={readingPosition.cancelRestore}
            aria-busy={selectedChatId ? preparingConversation || loadingMessages : undefined}
            className="inbox-thread-wall inbox-chat-wall min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4 scroll-smooth sm:px-4 lg:px-5"
          >
            {readingPosition.restoring ? <button type="button" onClick={readingPosition.cancelRestore} className="mx-auto block rounded-full bg-white px-3 py-2 text-xs text-[#667781]">Retomando ponto de leitura · cancelar</button> : null}
            {selectedChatId && !loadingMessages && hasOlderMessages ? (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlderMessages}
                  className="inline-flex min-h-9 items-center gap-2 rounded-full border border-[var(--cliente-border)] bg-white/90 px-4 text-xs font-bold text-[var(--cliente-card-text-muted)] shadow-sm transition hover:bg-white disabled:opacity-60"
                >
                  {loadingOlderMessages ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {loadingOlderMessages ? "Carregando historico" : "Carregar mensagens anteriores"}
                </button>
              </div>
            ) : null}
            {!selectedChatId ? (
              <EmptyState
                title="Selecione uma conversa"
                description="Escolha um contato na lista para abrir o atendimento."
              />
            ) : preparingConversation || (loadingMessages && !messages.length) ? (
              <div role="status" className="py-10 text-center text-[#667781]">
                <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-hidden="true" />
                <span className="sr-only">Carregando mensagens</span>
              </div>
            ) : messagesLoadError && !messages.length ? null : messages.length === 0 ? (
              <div className="mx-auto mt-10 flex max-w-[16rem] flex-col items-center rounded-2xl bg-white/80 px-5 py-5 text-center shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                <MessageCircle className="h-6 w-6 text-[#667781]" />
                <p className="mt-2 text-sm font-semibold text-[#111b21]">Sem mensagens</p>
                <p className="mt-1 text-xs leading-5 text-[#667781]">O historico desta conversa ainda nao apareceu aqui.</p>
              </div>
            ) : (
              messages.map((message, index) => {
                const date = toDate(message.createdAt);
                const previousDate = toDate(messages[index - 1]?.createdAt);
                const showDay = date && (!previousDate || agendaDateKey(previousDate) !== agendaDateKey(date));
                const replied = message.replyToId ? messages.find((item) => item.id === message.replyToId) || null : message.instagramContext?.messageId ? messages.find((item) => item.metaMessageId === message.instagramContext?.messageId) || null : null;
                return (
                  <div key={message.id} data-message-id={message.id}>
                  {showDay && <div className={styles.threadDay}><time dateTime={agendaDateKey(date)}>
                    {date.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" })}
                  </time></div>}
                  <MessageBubble
                    message={message}
                    chatId={selectedChatId || ""}
                    channel={activeChat?.channel}
                    latestOutgoing={message.id === latestOutgoingMessageId}
                    replied={replied}
                    canOperate={canOperate}
                    onReply={() => {
                      setReplyTo(message);
                      setComposerMode("message");
                      messageInputRef.current?.focus({ preventScroll: true });
                    }}
                    onCopy={() => void handleCopyMessage(message)}
                    onReact={(emoji) => void handleReactToMessage(message.id, emoji)}
                    onRetryOutbound={channelSendBlocked && message.deliveryErrorCode !== "APPOINTMENT_NOTICE_CHANGED" ? undefined
                      : (confirmed) => void handleRetryOutbound(message, confirmed)}
                    retrying={retryingOutboundJobId === message.outboundJobId}
                  />
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} className="h-1" />
          </div>

          {tenant?.tenantId && selectedChatId && postSaleTaskId && !confirmationAppointmentId && composerMode === "message" &&
            !whatsappWindowClosed && !replyTo && !mediaFiles.length ? (
              <PostSaleDraft key={JSON.stringify([arrivalScope, postSaleTaskId])}
                tenantId={tenant.tenantId} chatId={selectedChatId} taskId={postSaleTaskId}
                disabled={!canOperate || isOffline || sending || sendingMedia || Boolean(messageText.trim())}
                onUse={setMessageText} />
            ) : null}
          {tenant?.tenantId && selectedChatId && confirmationAppointmentId && canOperate && composerMode === "message" && (
            <AppointmentConfirmationDraft
              key={JSON.stringify([arrivalScope, confirmationAppointmentId])}
              tenantId={tenant.tenantId} chatId={selectedChatId} appointmentId={confirmationAppointmentId}
              composerText={messageText}
              composerProof={appointmentNoticeProof}
              initialNoticeKind={searchParams.get("confirmAppointmentId") === confirmationAppointmentId
                ? readAppointmentCustomerNoticeKind(searchParams.get("appointmentNotice")) : null}
              needsRefresh={noticeSendBlocked}
              requiresTemplate={whatsappWindowClosed}
              disabled={!activeChat || preparingConversation || isOffline || sending || sendingMedia || recordingBusy ||
                Boolean(replyTo || mediaFiles.length || messageText.trim() && !appointmentNoticeProof)}
              disabledHint={isOffline ? "Reconecte-se para consultar o aviso." :
                !activeChat || preparingConversation ? "Carregue a conversa para preparar o aviso." :
                replyTo || mediaFiles.length || messageText.trim() && !appointmentNoticeProof
                  ? "Deixe o campo de mensagem vazio para inserir o aviso." : undefined}
              onUse={(draft, proof, previous) => {
                const applied = setAppointmentNotice(draft, proof, previous);
                if (applied) {
                  setError(null);
                  setNoticeNeedingRefresh(null);
                  messageInputRef.current?.focus({ preventScroll: true });
                }
                return applied;
              }}
            />
          )}
          {suggestedMessage && !postSaleTaskId && !confirmationAppointmentId && selectedChatId && composerMode === "message" &&
            !messageText.trim() && !mediaFiles.length && !recordingBusy ? (
            <ReplySuggestion key={JSON.stringify([tenant?.tenantId, viewerId, selectedChatId, suggestedMessage])}
              text={suggestedMessage} handoff={pendingHandoff} disabled={!canOperate || sending || sendingMedia}
              onUse={() => {
                setMessageText(current => current.trim() ? current : suggestedMessage);
                messageInputRef.current?.focus({ preventScroll: true });
              }}
              onDismiss={() => messageInputRef.current?.focus({ preventScroll: true })} />
          ) : null}
          {selectedChatId ? (
            <div className={styles.composerTabs} role="group" aria-label="Tipo de composição">
              <button type="button" aria-pressed={composerMode === "message"} onClick={() => setComposerMode("message")}>Mensagem</button>
              <button type="button" aria-pressed={composerMode === "note"} disabled={recordingBusy} onClick={() => setComposerMode("note")}>Nota interna</button>
              {composerMode === "message" && !whatsappWindowClosed && canOperate && (
                <label className={styles.composerPreference} title="Shift+Enter sempre quebra a linha">
                  <input type="checkbox" checked={sendOnEnter} onChange={event => {
                    const enabled = event.currentTarget.checked;
                    setSendOnEnter(enabled);
                    if (composerPreferenceKey) writeClientPreference(composerPreferenceKey, enabled ? "send" : "newline");
                  }} /> Enter envia
                </label>
              )}
              {composerMode === "message" && messageText.trim() && !mediaFiles.length && !postSaleProof && !appointmentNoticeProof &&
                !recordingBusy && canSendMediaInChat && canOperate ? (
                <button type="button" aria-label="Gravar áudio" title="Gravar áudio e manter o texto"
                  className={`${styles.audioDraftAction} inline-flex shrink-0 items-center gap-1.5`}
                  disabled={sending || sendingMedia} onClick={() => void startAudioRecording()}>
                  <Mic size={15} aria-hidden="true" /> <span className="hidden sm:inline">Gravar áudio</span>
                </button>
              ) : null}
            </div>
          ) : null}
          {isOffline && <p role="status" className="px-3 py-1 text-xs text-[var(--cliente-warning)]">
            {messageText.trim() ? "Sem conexão. Seu texto está no editor. Você pode enviar quando a rede voltar." : "Sem conexão. A conversa será atualizada quando a rede voltar."}
          </p>}
          {newMessageNotice.scope === arrivalScope && newMessageNotice.ids.length > 0 ? (
            <div className="flex justify-center bg-[var(--cliente-card)] py-1" aria-live="polite">
              <button type="button" onClick={() => {
                readingPosition.followLatest();
                setNewMessageNotice({ scope: arrivalScope, ids: [] });
              }} className="min-h-9 rounded-full border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 text-xs font-semibold text-[var(--cliente-primary)] shadow-sm">
                {newMessageNotice.ids.length === 1 ? "1 nova mensagem" : `${newMessageNotice.ids.length} novas mensagens`} · Ir para o fim
              </button>
            </div>
          ) : null}
          {composerMode === "note" ? <form onSubmit={event => void handleCreateInternalNote(event)} className={styles.noteComposer}><p className={`${styles.hint} mb-2`}>Visível apenas para sua equipe. Não será enviada ao cliente.</p><textarea aria-label="Nota interna" value={internalNoteText} onChange={event => setInternalNoteText(event.target.value)} placeholder="Registrar contexto para a equipe…" disabled={!canOperate || savingNote} /><button type="submit" className={`${styles.primaryButton} mt-2`} disabled={!canOperate || savingNote || !internalNoteText.trim()}>{savingNote ? "Salvando…" : "Salvar nota interna"}</button></form> : whatsappWindowClosed && tenant?.tenantId && tenant.userId && selectedChatId ? (
            <div ref={templateReplyRef} tabIndex={-1} role="region" aria-label="Modelos de mensagem do WhatsApp"
              className="inbox-thread-composer inbox-chat-composer shrink-0 border-t border-[var(--cliente-border)] p-3 pb-[calc(env(safe-area-inset-bottom)+0.85rem)] sm:p-4">
              <InboxTemplateComposer key={arrivalScope + (activeChat?.channelId || "")} tenantId={tenant.tenantId} userId={tenant.userId} chatId={selectedChatId}
                channelId={activeChat?.channelId} contact={activeChat?.contactName || activeLead?.nome || "este contato"}
                disabled={!canOperate || channelSendBlocked} offline={isOffline} settingsHref={channelsSettingsHref}
                attempts={templateAttempts} onQueued={() => {
                  const context = selectedChatContextRef.current;
                  if (context.chatId === selectedChatId && context.tenantId === tenant.tenantId) void refreshSelected(true);
                }} />
            </div>
          ) : <form
            onSubmit={handleComposerSubmit}
            className="inbox-thread-composer inbox-chat-composer shrink-0 border-t border-[var(--cliente-border)] p-2.5 pb-[calc(env(safe-area-inset-bottom)+0.85rem)] sm:p-4"
          >
            {draftPersistenceFailed ? <p role="status" className="mb-2 text-xs text-[var(--cliente-warning)]">{DRAFT_STORAGE_NOTICE}</p> : null}
            {!sending && textAttempt ? <p role="status" className="mb-2 text-xs text-[var(--cliente-warning)]">
              {channelSendBlocked ? "Envio anterior sem confirmação. Retome a tentativa quando o canal estiver disponível."
                : textAttempt.text === messageText.trim() ? "Envio sem confirmação. Você pode tentar de novo com o mesmo texto."
                : "Envio anterior sem confirmação. Confira o histórico antes de enviar o texto editado."}
            </p> : !messageText.trim() && confirmedTextScope === arrivalScope ? (
              <p role="status" className="mb-2 text-xs text-[var(--cliente-card-text-soft)]">Mensagem registrada no histórico.</p>
            ) : null}
            <div className="relative">
              {replyTo ? (
                <div className="mb-2 flex items-start gap-3 rounded-3xl border border-[#b7e4d4] bg-[#e7fce3] px-3 py-2 text-[#111b21] shadow-[0_12px_30px_-24px_rgba(15,23,42,0.5)]">
                  <div className="min-w-0 flex-1 border-l-4 border-[#25D366] pl-3">
                    <p className="text-xs font-black text-[#128C7E]">Respondendo {getMessageActorLabel(replyTo)}</p>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-4 text-[#54656f]">{getReplyPreviewLabel(replyTo)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#54656f] transition hover:bg-white/60"
                    aria-label="Cancelar resposta"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : null}

              {mediaFiles.length ? (
                <div className={`${styles.attachmentTray} mb-2 flex gap-2 overflow-auto rounded-3xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2 shadow-[0_12px_30px_-24px_rgba(15,23,42,0.5)]`}>
                  {mediaFiles.map((media, index) => (
                    <div key={media.id} className={cn("relative flex shrink-0 flex-col overflow-hidden rounded-2xl bg-[var(--cliente-surface-muted)] p-1.5 text-[var(--cliente-card-text-muted)]", media.previewUrl && media.file.type.startsWith("audio/") ? "w-48 sm:w-56" : "w-24")}>
                      <div className="flex h-16 items-center justify-center overflow-hidden rounded-xl bg-[var(--cliente-card)]">
                        {media.previewUrl && media.file.type.startsWith("image/") ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={media.previewUrl} alt="" className="h-full w-full object-cover" />
                        ) : media.previewUrl && media.file.type.startsWith("video/") ? (
                          <video src={media.previewUrl} className="h-full w-full object-cover" muted />
                        ) : media.previewUrl && media.file.type.startsWith("audio/") ? (
                          <audio src={media.previewUrl} controls preload="metadata" className="h-9 w-full" aria-label="Ouvir áudio antes de enviar" />
                        ) : media.file.type.startsWith("audio/") ? <Mic className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
                      </div>
                      <div className="flex min-w-0 items-center gap-1">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[10px] font-medium">{media.recorded ? "Áudio em rascunho" : media.file.name}</p>
                          {sendingMedia && index === 0 && mediaUploadProgress > 0 ? <p className="text-[10px] text-[var(--cliente-success)]">Enviando {mediaUploadProgress}%</p> : null}
                        </div>
                        <button type="button" onClick={() => {
                          removeMediaSelection(media.id);
                          if (media.recorded) setRecordingNotice(null);
                        }} disabled={sendingMedia} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-[var(--cliente-surface-hover)] disabled:opacity-50" aria-label={media.recorded ? "Remover gravação" : `Remover ${media.file.name}`}>
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                  <button type="button" onClick={openAttachmentPicker} disabled={sendingMedia || !canSendMediaInChat || mediaFiles.length >= INBOX_ATTACHMENT_COUNT} className="flex h-[86px] w-16 shrink-0 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--cliente-border-strong)] text-[var(--cliente-primary)] disabled:opacity-50" aria-label="Adicionar mais arquivos">
                    <ImagePlus className="h-5 w-5" />
                    <span className="mt-1 text-[10px] font-semibold">Adicionar</span>
                  </button>
                </div>
              ) : null}

              {mediaTransfer?.checkingReceipt && <p role="status" className="mb-2 text-xs">Conferindo o envio…</p>}
              {mediaRetryAvailable && (
                <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-[var(--cliente-surface-muted)] px-3 py-2">
                  <p role="alert" className="flex-1 basis-44 text-xs">{mediaTransfer?.error}</p>
                  <button type="submit" className="min-h-11 rounded-xl border border-[var(--cliente-border-strong)] px-3 text-xs font-semibold hover:bg-[var(--cliente-surface-hover)] disabled:opacity-50"
                    disabled={sending || sendingMedia || recordingBusy || !canOperate || !canSendMediaInChat || requiresSignIn || isOffline || longAttachmentCaption || channelSendBlocked}>
                    {audioOnly ? "Tentar enviar áudio novamente" : "Tentar enviar arquivos novamente"}
                  </button>
                </div>
              )}
              {confirmedMediaScope === arrivalScope && !sendingMedia && (
                <p role="status" className="mb-2 text-xs text-[var(--cliente-success)]">Envio encontrado no histórico.</p>
              )}
              {attachmentNotices.length > 0 ? <div role="status" className="mb-2 max-h-24 overflow-y-auto break-words text-xs text-[var(--cliente-warning)]">
                <ul className="space-y-1">{attachmentNotices.slice(0, 3).map((notice, index) => <li key={index}>{notice}</li>)}</ul>
                {attachmentNotices.length > 3 ? <p className="mt-1">Outros {attachmentNotices.length - 3} arquivos ficaram de fora.</p> : null}
              </div> : null}
              {longAttachmentCaption ? <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <p role="status">A legenda pode ter até 1.024 caracteres. Você pode reduzir o texto ou mantê-lo como rascunho.</p>
                <button type="button" disabled={sending || sendingMedia || isOffline || !canSendMediaInChat || !canOperate || channelSendBlocked}
                  onClick={(event) => void handleSendMedia(event, false)} className={`${styles.secondaryButton} min-h-11`}>Enviar sem legenda</button>
              </div> : null}
              {recordingNotice ? <p role="status" className="mb-2 text-xs text-[var(--cliente-warning)]">{recordingNotice}</p> : null}
              {recordedAudioFirst && messageText.trim() && !sendingMedia && (
                <p role="status" className="mb-2 text-xs">O texto fica no rascunho ao enviar o áudio.</p>
              )}
              {mediaContextChanged && !sendingMedia ? (
                <p role="status" className="mb-2 text-xs text-[var(--cliente-card-text-muted)]">
                  Ao repetir o arquivo, manteremos a legenda e a mensagem respondida originais. O texto novo fica no rascunho.
                </p>
              ) : null}

              {recordingBusy && <InboxAudioRecorderControls waiting={requestingMicrophone}
                onCancel={() => { cancelAudioRecording(); setRecordingNotice(null); }}
                onReview={() => finishRecording.current?.("review")} />}

            <div className="inbox-compose-row flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  emojiDialogRef.current?.showModal();
                  setEmojiOpen(true);
                }}
                aria-haspopup="dialog"
                disabled={!selectedChatId || sending || sendingMedia || recordingAudio || !canOperate}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-muted)] disabled:opacity-50"
                aria-label="Adicionar emoji"
              >
                <SmilePlus className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={openAttachmentPicker}
                disabled={!selectedChatId || sending || sendingMedia || recordingAudio || requestingMicrophone || !canOperate ||
                  !canSendMediaInChat || mediaFiles.length >= INBOX_ATTACHMENT_COUNT}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--cliente-card-text-muted)] transition hover:bg-[var(--cliente-surface-muted)] disabled:opacity-50"
                aria-label="Anexar arquivo"
                title={canSendMediaInChat ? `Até ${INBOX_ATTACHMENT_COUNT} anexos por envio` : "Mídia disponível em conversas de WhatsApp abertas para atendimento"}
              >
                <Paperclip className="h-5 w-5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={inboxAttachmentAccept(cloudAttachments)}
                className="hidden"
                onChange={(event) => {
                  handleFilesSelected(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />
              <input ref={photoInputRef} type="file" accept={cloudAttachments ? "image/jpeg,image/png" : "image/*"}
                capture="environment" className="hidden"
                onChange={(event) => {
                  handleFilesSelected(event.currentTarget.files);
                  event.currentTarget.value = "";
                }} />
              <dialog key={arrivalScope} ref={attachmentDialogRef} aria-labelledby="inbox-attachment-title"
                className="fixed inset-x-0 bottom-0 top-auto mx-auto mb-0 mt-auto max-h-[75dvh] w-full max-w-md overflow-auto rounded-t-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-[var(--cliente-card-text)] backdrop:bg-black/40">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 id="inbox-attachment-title" className="text-lg font-semibold">Anexar</h2>
                  <button type="button" aria-label="Fechar anexos" className="grid h-11 w-11 place-items-center rounded-xl"
                    onClick={() => attachmentDialogRef.current?.close()}><X size={18} aria-hidden="true" /></button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className={`${styles.secondaryButton} min-h-11 justify-center gap-2`}
                    onClick={() => { attachmentDialogRef.current?.close(); photoInputRef.current?.click(); }}>
                    <Camera size={16} aria-hidden="true" /> Tirar foto
                  </button>
                  <button type="button" className={`${styles.secondaryButton} min-h-11 justify-center gap-2`}
                    onClick={() => { attachmentDialogRef.current?.close(); fileInputRef.current?.click(); }}>
                    <Paperclip size={16} aria-hidden="true" /> Escolher arquivos
                  </button>
                </div>
                <p className="mt-3 text-xs text-[var(--cliente-card-text-muted)]">
                  Fotos até {attachmentLimits.image} MB, vídeos até {attachmentLimits.video} MB, áudios até {attachmentLimits.audio} MB e documentos até {attachmentLimits.document} MB.
                </p>
              </dialog>
              <textarea
                ref={messageInputRef}
                aria-label="Mensagem"
                value={messageText}
                onChange={(event) => {
                  setConfirmedTextScope(null);
                  setMessageText(event.target.value);
                }}
                placeholder={recordedAudioFirst ? "Mensagem para depois do áudio" : mediaFiles.length ? "Legenda para o primeiro arquivo" : canOperate ? "Mensagem" : "Sem permissao para responder"}
                rows={1}
                enterKeyHint="enter"
                onCompositionStart={() => { compositionEndedAt.current = Infinity; }}
                onCompositionEnd={() => { compositionEndedAt.current = performance.now(); }}
                onBlur={() => {
                  if (compositionEndedAt.current === Infinity) compositionEndedAt.current = performance.now();
                }}
                className="inbox-chat-input min-h-11 min-w-0 flex-1 resize-none rounded-[22px] border border-transparent px-4 py-3 text-sm outline-none focus:border-[var(--cliente-border-strong)]"
                disabled={!selectedChatId || sending || sendingMedia || recordingAudio || requestingMicrophone || !canOperate}
                onKeyDown={(event) => {
                  // Some input methods dispatch the confirmation key just after compositionend.
                  if (!requiresSignIn && sendOnEnter && window.matchMedia("(min-width: 640px) and (pointer: fine) and (hover: hover)").matches && event.key === "Enter"
                    && !event.shiftKey && !event.repeat && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
                    && performance.now() - compositionEndedAt.current > 40) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              {!messageText.trim() && !mediaFiles.length ? (
                <button
                  type="button"
                  onClick={() => void startAudioRecording()}
                  disabled={!selectedChatId || sending || sendingMedia || recordingAudio || requestingMicrophone || !canOperate || !canSendMediaInChat}
                  className="inbox-channel-record inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-[#07130C] transition hover:brightness-95 disabled:opacity-55"
                  aria-label="Gravar áudio"
                  title={canSendMediaInChat ? "Gravar áudio" : "Áudio disponível apenas na janela de atendimento do WhatsApp"}
                >
                  <Mic className="h-4 w-4" />
                </button>
              ) : null}
              {!mediaRetryAvailable && <button
                type="submit"
                disabled={!selectedChatId || sending || sendingMedia || recordingAudio || requestingMicrophone ||
                  (!messageText.trim() && !mediaFiles.length) || longAttachmentCaption || !canOperate || requiresSignIn || noticeSendBlocked || channelSendBlocked}
                className={cn(
                  "inbox-channel-send inbox-send-button h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-sm font-semibold text-[#07130C] transition hover:brightness-95 disabled:opacity-55 sm:w-auto sm:px-4 sm:py-2",
                  !messageText.trim() && !mediaFiles.length ? "hidden" : "inline-flex"
                )}
                aria-label={sendComposerLabel}
                title={sendComposerLabel}
              >
                {sending || sendingMedia ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                <span className="hidden sm:inline">{audioOnly ? "Enviar áudio" : "Enviar"}</span>
              </button>}
            </div>
            </div>
          </form>}
          <dialog ref={emojiDialogRef} aria-labelledby="inbox-emoji-title" className={styles.emojiDialog}
            onClose={() => setEmojiOpen(false)}
            onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
            <div className="flex items-center justify-between px-3">
              <h2 id="inbox-emoji-title" className="text-sm font-semibold">Adicionar emoji</h2>
              <button type="button" aria-label="Fechar emojis" className="grid size-11 place-items-center rounded-lg hover:bg-[var(--cliente-surface-hover)]"
                onClick={() => emojiDialogRef.current?.close()}><X size={17} aria-hidden="true" /></button>
            </div>
            {emojiOpen ? <EmojiPicker onEmojiClick={emoji => appendEmoji(emoji.emoji)}
              lazyLoadEmojis autoFocusSearch={false} searchPlaceHolder="Buscar emoji" previewConfig={{ showPreview: false }}
              width="100%" height="min(360px, calc(var(--inbox-viewport-height, 100dvh) - 4.25rem))" /> : null}
          </dialog>
        </PanelCard>

        <dialog ref={conversationContextRef} id="inbox-customer-context" data-mode={contextMode} className={styles.contextPanel}
          aria-labelledby="inbox-customer-context-title"
          onCancel={event => { event.preventDefault(); closeConversationContext(); }}
          onClick={event => {
            if (contextMode !== "modal" || event.target !== event.currentTarget) return;
            const panel = event.currentTarget.getBoundingClientRect();
            if (event.clientX < panel.left || event.clientX > panel.right ||
              event.clientY < panel.top || event.clientY > panel.bottom) closeConversationContext();
          }}>
          <header className={styles.contextHeader}>
            <h2 id="inbox-customer-context-title">Cliente e atendimento</h2>
            {contextMode === "modal" ? <button type="button" aria-label="Fechar ficha do cliente"
              className={styles.iconButton} onClick={closeConversationContext}><X size={17} aria-hidden="true" /></button> : null}
          </header>
          {contextPanelContent}
        </dialog>
      </section>
    </div>
  );
}
