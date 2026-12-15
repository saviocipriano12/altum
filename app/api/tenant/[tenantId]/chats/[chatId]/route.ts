import { NextResponse } from "next/server";
import { leadWithCurrentBuyerIntent } from "@/lib/server/crm/buyer-intent";
import { commercialRecordIdentity, commercialPotentialValue } from "@/lib/crm-commercial-record";
import { resolveWhatsAppGroupName } from "@/lib/server/messaging/whatsapp-group-name";
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import {
  assertTenantAccess,
  assertTenantCapability,
  assertTenantRole,
  hasTenantCapability,
  getTenantSettings,
  TenantAccessError,
} from "@/lib/server/tenant";
import { getChatState } from "@/lib/server/ai/agent";
import { buildManualQueuePatch } from "@/lib/server/chat-operations";
import { upsertContactProfile } from "@/lib/server/contact-profile";
import { deleteTenantChat, recordDeletionAudit, TenantDeletionConflict } from "@/lib/server/tenant-data-deletion";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertChatCommercialAccess, canAccessAssignedCommercialRecord, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { listTenantOperators } from "@/lib/server/tenant-routing";
import { deriveSalesJourney } from "@/lib/sales-journey";
import { persistConversationAssignment } from "@/lib/server/conversation-assignment";
import { projectChatAssigneeName, resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { loadCurrentTenantMemberNames } from "@/lib/server/current-tenant-member-names";
import { hasWhatsAppOptOut } from "@/lib/server/whatsapp-compliance";

type ChatDoc = Record<string, unknown> & {
  tenantId?: string;
  leadId?: string;
  contactPhone?: string;
  ownerId?: string;
  ownerName?: string;
  assignedTo?: string;
  assignedUserName?: string;
  status?: string;
  priority?: string;
  tags?: string[] | string;
};

type Body = {
  status?: string;
  priority?: string;
  tags?: string[] | string;
  assignedUserId?: string | null;
  photoUrl?: string | null;
};

type LeadTaskItem = Record<string, unknown> & {
  id: string;
  status?: string;
  dueAt?: unknown;
  createdAt?: unknown;
};

type LeadNoteItem = Record<string, unknown> & {
  id: string;
  createdAt?: unknown;
};

type BudgetItem = Record<string, unknown> & {
  id: string;
  leadId?: string;
  status?: string;
  valorTotal?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
};

type FinanceItem = Record<string, unknown> & {
  id: string;
  leadId?: string;
  tipo?: string;
  status?: string;
  valor?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
};

const CHAT_STATUSES = new Set(["open", "pending", "resolved", "archived"]);
const CHAT_PRIORITIES = new Set(["low", "medium", "high"]);

function cleanString(value: unknown, max = 120) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanHttpUrl(value: unknown, max = 1000) {
  const cleaned = cleanString(value, max);
  if (!cleaned) return "";
  try {
    const url = new URL(cleaned);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return url.toString().slice(0, max);
  } catch {
    return "";
  }
}

function phoneKey(value: unknown) {
  const digits = cleanString(value, 80).replace(/\D/g, "");
  return digits ? digits.slice(-13) : "";
}

function parseTags(value: unknown) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  const unique = new Set<string>();
  for (const item of source) {
    const normalized = cleanString(item, 32).toLowerCase();
    if (!normalized) continue;
    unique.add(normalized);
    if (unique.size >= 8) break;
  }

  return Array.from(unique);
}

function toSeconds(value: unknown) {
  if (typeof value === "number") return value;
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return (value as { _seconds: number })._seconds;
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return Math.floor((value as { toDate: () => Date }).toDate().getTime() / 1000);
  }
  return 0;
}

function toMoney(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : 0;
}

function serializeAiState(state: Awaited<ReturnType<typeof getChatState>>) {
  return {
    tenantId: state.tenantId,
    chatId: state.chatId,
    aiEnabled: state.aiEnabled,
    pausedUntil: state.pausedUntil ? state.pausedUntil.toISOString() : null,
    humanOwnerUserId: state.humanOwnerUserId,
    handoffPending: state.handoffPending === true,
    handoffSourceMessageId: state.handoffSourceMessageId || null,
    updatedByName: state.updatedByName || null,
    updatedAt: state.updatedAt ? state.updatedAt.toISOString() : null,
    pauseReason: state.pauseReason || null,
    lastJobStatus: state.lastJobStatus || null,
    lastJobError: state.lastJobError || null,
    lastJobErrorCode: state.lastJobErrorCode || null,
    lastDecision: state.lastDecision || null,
    lastDecisionReason: state.lastDecisionReason || null,
    lastDecisionReasonCode: state.lastDecisionReasonCode || null,
    lastProcessedAt: state.lastProcessedAt ? state.lastProcessedAt.toISOString() : null,
    lastJobId: state.lastJobId || null,
    lastMessageId: state.lastMessageId || null,
    lastHandoffNotifyAt: state.lastHandoffNotifyAt ? state.lastHandoffNotifyAt.toISOString() : null,
    lastHandoffNotifyMessageId: state.lastHandoffNotifyMessageId || null,
    lastHandoffNotifyStatus: state.lastHandoffNotifyStatus || null,
    lastHandoffNotifyRecipients: state.lastHandoffNotifyRecipients ?? null,
    lastHandoffNotifySuccessCount: state.lastHandoffNotifySuccessCount ?? null,
    lastHandoffNotifyFailureCount: state.lastHandoffNotifyFailureCount ?? null,
  };
}

async function getChatSnapshot(chatId: string, tenantId: string) {
  const chatRef = adminDb.collection("chats").doc(chatId);
  const chatSnap = await chatRef.get();
  if (!chatSnap.exists) {
    throw new RouteAuthError(404, "chat_not_found", "Chat nao encontrado.");
  }

  const chat = chatSnap.data() as ChatDoc;
  if ((chat.tenantId || "") !== tenantId) {
    throw new RouteAuthError(403, "forbidden_tenant", "Chat fora do tenant informado.");
  }

  return { chatRef, chatSnap, chat };
}

async function resolveLead(chat: ChatDoc, tenantId: string) {
  if (chat.isGroup === true || chat.opportunityUnlinked === true) return null;
  let leadSnap: DocumentSnapshot | null = null;

  if (typeof chat.leadId === "string" && chat.leadId.trim()) {
    const direct = await adminDb.collection("leads").doc(chat.leadId).get();
    if (direct.exists && (direct.data() as { tenantId?: string }).tenantId === tenantId) {
      leadSnap = direct;
    }
  }

  if (!leadSnap && typeof chat.contactPhone === "string" && chat.contactPhone.trim()) {
    const byPhone = await adminDb
      .collection("leads")
      .where("tenantId", "==", tenantId)
      .where("telefone", "==", chat.contactPhone.trim())
      .limit(1)
      .get();

    if (!byPhone.empty) {
      leadSnap = byPhone.docs[0];
    }
  }

  if (!leadSnap) return null;

  const leadData = leadSnap.data() as Record<string, unknown>;
  const timelineSnap = await leadSnap.ref
    .collection("events")
    .orderBy("createdAt", "desc")
    .limit(8)
    .get();
  const documentsSnap = await leadSnap.ref.collection("documents").limit(20).get();
  const documents = documentsSnap.docs
    .map((doc): Record<string, unknown> & { id: string; updatedAt?: unknown; createdAt?: unknown } => ({
      id: doc.id,
      ...(doc.data() as Record<string, unknown>),
    }))
    .sort((a, b) => toSeconds(b.updatedAt || b.createdAt) - toSeconds(a.updatedAt || a.createdAt));

  return {
    id: leadSnap.id,
    nome: typeof leadData.nome === "string" ? leadData.nome : "Lead",
    email: typeof leadData.email === "string" ? leadData.email : "",
    telefone: typeof leadData.telefone === "string" ? leadData.telefone : "",
    empresa: typeof leadData.empresa === "string" ? leadData.empresa : "",
    origem: typeof leadData.origem === "string" ? leadData.origem : "",
    channel: typeof leadData.channel === "string" ? leadData.channel : "",
    sourceLabel: typeof leadData.sourceLabel === "string" ? leadData.sourceLabel : "",
    campaignName: typeof leadData.campaignName === "string" ? leadData.campaignName : "",
    campaignId: typeof leadData.campaignId === "string" ? leadData.campaignId : "",
    utmSource: typeof leadData.utmSource === "string" ? leadData.utmSource : "",
    utmMedium: typeof leadData.utmMedium === "string" ? leadData.utmMedium : "",
    utmCampaign: typeof leadData.utmCampaign === "string" ? leadData.utmCampaign : "",
    utmContent: typeof leadData.utmContent === "string" ? leadData.utmContent : "",
    gclid: typeof leadData.gclid === "string" ? leadData.gclid : "",
    fbclid: typeof leadData.fbclid === "string" ? leadData.fbclid : "",
    first_touch: leadData.first_touch && typeof leadData.first_touch === "object" ? leadData.first_touch : null,
    last_touch: leadData.last_touch && typeof leadData.last_touch === "object" ? leadData.last_touch : null,
    attribution: leadData.attribution && typeof leadData.attribution === "object" ? leadData.attribution : null,
    customFields: leadData.customFields && typeof leadData.customFields === "object" ? leadData.customFields : null,
    status: typeof leadData.status === "string" ? leadData.status : "novo",
    stage: typeof leadData.stage === "string" ? leadData.stage : "",
    pipelineStage: typeof leadData.pipelineStage === "string" ? leadData.pipelineStage : "captado",
    owner: typeof leadData.owner === "string" ? leadData.owner : "",
    ownerId: resolveCommercialAssigneeId(leadData),
    score: typeof leadData.score === "number" ? leadData.score : null,
    priority: typeof leadData.priority === "string" ? leadData.priority : "",
    heat: typeof leadData.heat === "string" ? leadData.heat : "",
    commercialDossier:
      leadData.commercialDossier && typeof leadData.commercialDossier === "object"
        ? (leadData.commercialDossier as Record<string, unknown>)
        : null,
    commercialDossierUpdatedAt: leadData.commercialDossierUpdatedAt || null,
    ...commercialRecordIdentity(leadData),
    potentialValue: commercialPotentialValue(leadData),
    tags: parseTags(leadData.tags),
    aiFieldEvidence: leadData.aiFieldEvidence && typeof leadData.aiFieldEvidence === "object" ? leadData.aiFieldEvidence : null,
      aiLatestMediaInsight: leadData.aiLatestMediaInsight && typeof leadData.aiLatestMediaInsight === "object" ? leadData.aiLatestMediaInsight : null,
      aiCommercialReadState: leadData.aiCommercialReadState && typeof leadData.aiCommercialReadState === "object" ? leadData.aiCommercialReadState : null,
    aiCaptureChecklist: leadData.aiCaptureChecklist && typeof leadData.aiCaptureChecklist === "object" ? leadData.aiCaptureChecklist : null,
    aiConversationStage: typeof leadData.aiConversationStage === "string" ? leadData.aiConversationStage : "",
    aiNextAction: typeof leadData.aiNextAction === "string" ? leadData.aiNextAction : "",
    aiRecommendedOffer: typeof leadData.aiRecommendedOffer === "string" ? leadData.aiRecommendedOffer : "",
    aiResponseGoal: typeof leadData.aiResponseGoal === "string" ? leadData.aiResponseGoal : "",
    aiCommercialTemperature: typeof leadData.aiCommercialTemperature === "string" ? leadData.aiCommercialTemperature : "",
    aiLeadSummary: typeof leadData.aiLeadSummary === "string" ? leadData.aiLeadSummary : "",
    aiPlannerConfidence: typeof leadData.aiPlannerConfidence === "number" ? leadData.aiPlannerConfidence : null,
    updatedAt: leadData.updatedAt || null,
    createdAt: leadData.createdAt || null,
    timeline: timelineSnap.docs.map((doc) => ({
      id: doc.id,
      ...(doc.data() as Record<string, unknown>),
    })),
    documents,
  };
}

async function resolveContactProfile(chat: ChatDoc, tenantId: string) {
  if (chat.isGroup === true) return null;
  const phone = cleanString(chat.contactPhone, 60);
  const leadId = cleanString(chat.leadId, 180);

  let query = adminDb.collection("contacts").where("tenantId", "==", tenantId).limit(1);
  if (phone) {
    query = adminDb
      .collection("contacts")
      .where("tenantId", "==", tenantId)
      .where("phone", "==", phone)
      .limit(1);
  } else if (leadId) {
    query = adminDb
      .collection("contacts")
      .where("tenantId", "==", tenantId)
      .where("leadId", "==", leadId)
      .limit(1);
  } else {
    return null;
  }

  const snap = await query.get();
  if (snap.empty && phone) {
    const normalizedPhone = phoneKey(phone);
    if (!normalizedPhone) return null;

    const contactSnap = await adminDb
      .collection("contacts")
      .where("tenantId", "==", tenantId)
      .limit(500)
      .get();
    const matched = contactSnap.docs.find((doc) => phoneKey(doc.data().phone) === normalizedPhone);
    if (!matched) return null;

    const data = matched.data() as Record<string, unknown>;
    return {
      name: cleanString(data.name, 180),
      company: cleanString(data.company, 180),
      photoUrl: cleanString(data.photoUrl, 1000),
    };
  }

  if (snap.empty) return null;

  const data = snap.docs[0]?.data() as Record<string, unknown>;
  return {
    name: cleanString(data.name, 180),
    company: cleanString(data.company, 180),
    photoUrl: cleanString(data.photoUrl, 1000),
  };
}

async function listChatNotes(tenantId: string, chatId: string) {
  const snap = await adminDb
    .collection("chat_notes")
    .where("tenantId", "==", tenantId)
    .where("chatId", "==", chatId)
    .limit(100)
    .get();

  return snap.docs
    .map(
      (doc): Record<string, unknown> & { id: string; createdAt?: unknown } => ({
        id: doc.id,
        ...(doc.data() as Record<string, unknown>),
      })
    )
    .sort((a, b) => {
      const aTime = Number((a.createdAt as { _seconds?: number } | undefined)?._seconds || 0);
      const bTime = Number((b.createdAt as { _seconds?: number } | undefined)?._seconds || 0);
      return bTime - aTime;
    });
}

async function listTeamMembers(tenantId: string) {
  const membershipsSnap = await adminDb
    .collection("tenant_users")
    .where("tenantId", "==", tenantId)
    .where("status", "==", "active")
    .limit(50)
    .get();

  const memberships = membershipsSnap.docs.map(
    (doc): Record<string, unknown> & {
      id: string;
      userId?: string;
      name?: string;
      role?: string;
      isDefault?: boolean;
    } => ({
      id: doc.id,
      ...(doc.data() as Record<string, unknown>),
    })
  );

  const users = await Promise.all(
    memberships.map(async (membership) => {
      const userId = typeof membership.userId === "string" ? membership.userId : "";
      if (!userId) return null;
      const userSnap = await adminDb.collection("users").doc(userId).get();
      const userData = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : {};
      return {
        userId,
        name:
          (typeof userData.name === "string" ? userData.name : "") ||
          (typeof membership.name === "string" ? membership.name : "") ||
          "Usuario",
        email: typeof userData.email === "string" ? userData.email : "",
        role: typeof membership.role === "string" ? membership.role : "client_viewer",
        isDefault: Boolean(membership.isDefault),
      };
    })
  );

  return users.filter((item): item is NonNullable<typeof item> => Boolean(item));
}

async function listLeadTasks(tenantId: string, leadId: string) {
  const snap = await adminDb
    .collection("lead_tasks")
    .where("tenantId", "==", tenantId)
    .where("leadId", "==", leadId)
    .limit(16)
    .get();

  return snap.docs
    .map(
      (doc): LeadTaskItem => ({
        id: doc.id,
        ...(doc.data() as Record<string, unknown>),
      })
    )
    .sort((a, b) => {
      const statusA = String(a.status || "pending");
      const statusB = String(b.status || "pending");
      if (statusA !== statusB) return statusA === "done" ? 1 : -1;
      return toSeconds(a.dueAt || a.createdAt) - toSeconds(b.dueAt || b.createdAt);
    });
}

async function listLeadNotes(tenantId: string, leadId: string) {
  const snap = await adminDb
    .collection("lead_notes")
    .where("tenantId", "==", tenantId)
    .where("leadId", "==", leadId)
    .limit(16)
    .get();

  return snap.docs
    .map(
      (doc): LeadNoteItem => ({
        id: doc.id,
        ...(doc.data() as Record<string, unknown>),
      })
    )
    .sort((a, b) => toSeconds(b.createdAt) - toSeconds(a.createdAt));
}

async function listLeadBudgets(tenantId: string, leadId: string) {
  const snap = await adminDb.collection("orcamentos").where("leadId", "==", leadId).limit(24).get();

  return snap.docs
    .map(
      (doc): BudgetItem => ({
        id: doc.id,
        ...(doc.data() as Record<string, unknown>),
      })
    )
    .filter((item) => String(item.tenantId || "") === tenantId)
    .sort((a, b) => toSeconds(b.updatedAt || b.createdAt) - toSeconds(a.updatedAt || a.createdAt));
}

async function listLeadFinance(tenantId: string, leadId: string) {
  const snap = await adminDb.collection("financeiro").where("leadId", "==", leadId).limit(24).get();

  return snap.docs
    .map(
      (doc): FinanceItem => ({
        id: doc.id,
        ...(doc.data() as Record<string, unknown>),
      })
    )
    .filter((item) => String(item.tenantId || "") === tenantId)
    .sort((a, b) => toSeconds(b.updatedAt || b.createdAt) - toSeconds(a.updatedAt || a.createdAt));
}

function buildCommercialSummary(budgets: BudgetItem[], finance: FinanceItem[]) {
  const approvedBudgets = budgets.filter((item) => String(item.status || "") === "Aprovado");
  const paidRevenue = finance
    .filter((item) => String(item.tipo || "") === "Receita" && String(item.status || "").toLowerCase() === "pago")
    .reduce((sum, item) => sum + toMoney(item.valor), 0);
  const pendingRevenue = finance
    .filter((item) => String(item.tipo || "") === "Receita" && String(item.status || "").toLowerCase() !== "pago")
    .reduce((sum, item) => sum + toMoney(item.valor), 0);

  return {
    budgets: budgets.length,
    approvedBudgets: approvedBudgets.length,
    approvedValue: approvedBudgets.reduce((sum, item) => sum + toMoney(item.valorTotal), 0),
    financeItems: finance.length,
    paidRevenue,
    pendingRevenue,
  };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantId: string; chatId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantRole(membership, "client_viewer");

    const { chat } = await getChatSnapshot(chatId, tenantId);
    await assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId });
    const groupName = await resolveWhatsAppGroupName(tenantId, chatId, chat as unknown as Record<string, unknown>);
    if (groupName) { chat.contactName = groupName; chat.groupName = groupName; }
    const [lead, aiState, notes, teamMembers, settings, contactProfile] = await Promise.all([
      resolveLead(chat, tenantId),
      getChatState(tenantId, chatId),
      listChatNotes(tenantId, chatId),
      listTeamMembers(tenantId),
      getTenantSettings(tenantId),
      resolveContactProfile(chat, tenantId),
    ]);
    // resolveLead returns a presentation projection, which omits assignment
    // aliases. Authorization must use the complete current source record.
    const commercialLead = lead ? (await adminDb.collection("leads").doc(lead.id).get()).data() : null;
    const linkedConsent = lead?.id === chat.leadId && commercialLead?.tenantId === tenantId &&
      hasWhatsAppOptOut(commercialLead);
    const canReadLeadProposals = Boolean(commercialLead && commercialLead.tenantId === tenantId &&
      hasTenantCapability(membership, "manage_commercial") && canAccessAssignedCommercialRecord(membership, user.uid, commercialLead));
    const commercialOwnerId = commercialLead?.tenantId === tenantId ? resolveCommercialAssigneeId(commercialLead) : "";
    const [names, leadTasks, leadNotes, leadBudgets, leadFinance] = await Promise.all([
      loadCurrentTenantMemberNames(tenantId, [resolveCommercialAssigneeId(chat), commercialOwnerId]),
      lead ? listLeadTasks(tenantId, lead.id) : [],
      lead ? listLeadNotes(tenantId, lead.id) : [],
      lead && canReadLeadProposals ? listLeadBudgets(tenantId, lead.id) : [],
      lead ? listLeadFinance(tenantId, lead.id) : [],
    ]);
    const commercialSummary = buildCommercialSummary(leadBudgets, leadFinance);
    const supportSelection = (chat as Record<string, unknown>).commercialContext as { mode?: unknown } | undefined;
    const relationshipMode = supportSelection?.mode === "relationship";
    const relationshipSuggestion = relationshipMode && aiState?.lastMessageId
      ? await (await import("@/lib/server/ai/relationship-suggestion")).readRelationshipSuggestion({ tenantId, chatId, messageId: aiState.lastMessageId }) : null;
    const salesJourney = lead && !relationshipMode
      ? deriveSalesJourney({ lead: await leadWithCurrentBuyerIntent(tenantId, lead.id, lead), chats: [chat], settings: settings as Record<string, unknown> })
      : null;

    return NextResponse.json({
      ok: true,
      tenantId,
      chat: {
        id: chatId,
        ...projectChatAssigneeName(chat, names),
        automaticContactBlocked: chat.isGroup !== true && (hasWhatsAppOptOut(chat) || linkedConsent === true),
        contactName:
          cleanString(chat.contactName, 180) ||
          contactProfile?.name ||
          cleanString(chat.contactPhone, 60) ||
          "",
        contactCompany:
          cleanString((chat as Record<string, unknown>).contactCompany, 180) ||
          contactProfile?.company ||
          "",
        contactPhotoUrl:
          cleanString((chat as Record<string, unknown>).contactPhotoUrl, 1000) ||
          contactProfile?.photoUrl ||
          "",
        tags: parseTags(chat.tags),
      },
      lead: lead && { ...lead, owner: names.get(commercialOwnerId) || lead.owner },
      leadTasks,
      leadNotes,
      leadBudgets: leadBudgets.slice(0, 6),
      leadFinance: leadFinance.slice(0, 6),
      commercialSummary,
      salesJourney,
      relationshipSuggestion,
      aiState: serializeAiState(aiState),
      notes,
      teamMembers,
      company: {
        tenantId,
        name: typeof settings?.name === "string" ? settings.name : "Cliente",
        niche: typeof settings?.niche === "string" ? settings.niche : "",
      },
    });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao carregar detalhe do chat:", error);
    return NextResponse.json({ error: "Falha ao carregar detalhe da conversa." }, { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ tenantId: string; chatId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantCapability(membership, "respond_inbox");

    const { chatRef, chat } = await getChatSnapshot(chatId, tenantId);
    await assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId });
    const body = (await req.json()) as Body;

    const nextStatus = cleanString(body.status, 40).toLowerCase();
    const nextPriority = cleanString(body.priority, 40).toLowerCase();
    const nextTags = parseTags(body.tags);
    const assignedUserId = cleanString(body.assignedUserId, 120);
    const rawPhotoUrl = body.photoUrl === undefined ? undefined : cleanString(body.photoUrl, 1000);
    const nextPhotoUrl = rawPhotoUrl === undefined ? undefined : cleanHttpUrl(rawPhotoUrl, 1000);

    if (rawPhotoUrl && !nextPhotoUrl) {
      return NextResponse.json({ error: "Informe uma URL valida para a foto do contato." }, { status: 400 });
    }

    const patch: Record<string, unknown> = {
      updatedAt: FieldValue.serverTimestamp(),
    };
    const changes: string[] = [];

    if (nextStatus && CHAT_STATUSES.has(nextStatus) && nextStatus !== cleanString(chat.status, 40).toLowerCase()) {
      patch.status = nextStatus;
      if (nextStatus === "resolved" || nextStatus === "archived") patch.lastServiceClosedAt = FieldValue.serverTimestamp();
      changes.push(`status: ${nextStatus}`);
    }

    if (
      nextPriority &&
      CHAT_PRIORITIES.has(nextPriority) &&
      nextPriority !== cleanString(chat.priority, 40).toLowerCase()
    ) {
      patch.priority = nextPriority;
      changes.push(`prioridade: ${nextPriority}`);
    }

    const currentTags = parseTags(chat.tags);
    if (body.tags !== undefined && JSON.stringify(currentTags) !== JSON.stringify(nextTags)) {
      patch.tags = nextTags;
      changes.push(`tags: ${nextTags.length ? nextTags.join(", ") : "sem tags"}`);
    }

    if (
      body.photoUrl !== undefined &&
      nextPhotoUrl &&
      nextPhotoUrl !== cleanString((chat as Record<string, unknown>).contactPhotoUrl, 1000)
    ) {
      patch.contactPhotoUrl = nextPhotoUrl;
      changes.push("foto do contato atualizada");
    }

    let assignedUserName: string | null = null;
    const currentAssignedUserId = cleanString(chat.assignedTo || chat.ownerId, 120);
    if (body.assignedUserId !== undefined && assignedUserId !== currentAssignedUserId) {
      const returningOwnConversation = !assignedUserId && currentAssignedUserId === user.uid;
      if (!hasTeamWideCommercialAccess(membership) && !returningOwnConversation) {
        throw new TenantAccessError(
          "commercial_assignment_denied",
          "Somente gestores podem transferir conversas entre vendedores."
        );
      }
      if (assignedUserId) {
        const membershipSnap = await adminDb.collection("tenant_users").doc(`${tenantId}_${assignedUserId}`).get();
        if (!membershipSnap.exists || membershipSnap.data()?.status !== "active") {
          return NextResponse.json({ error: "Usuario informado nao pertence a este tenant." }, { status: 400 });
        }

        const operators = await listTenantOperators(tenantId);
        if (!operators.some((operator) => operator.userId === assignedUserId)) {
          return NextResponse.json({ error: "O responsavel precisa ter acesso ativo para responder conversas." }, { status: 400 });
        }
        const userSnap = await adminDb.collection("users").doc(assignedUserId).get();
        assignedUserName = userSnap.exists
          ? String((userSnap.data() as { name?: string }).name || "Usuario")
          : "Usuario";

        patch.assignedTo = assignedUserId;
        patch.ownerId = assignedUserId;
        patch.ownerName = assignedUserName;
        patch.assignedUserName = assignedUserName;
        changes.push(`responsavel: ${assignedUserName}`);
      } else {
        patch.assignedTo = null;
        patch.ownerId = null;
        patch.ownerName = null;
        patch.assignedUserName = null;
        changes.push("responsavel: sem atribuicao");
      }
    }

    if (changes.length === 0) {
      return NextResponse.json({ ok: true, tenantId, chatId, unchanged: true });
    }

    Object.assign(
      patch,
      buildManualQueuePatch({
        status: String(patch.status || chat.status || "open"),
        assignedTo:
          body.assignedUserId !== undefined
            ? assignedUserId || null
            : cleanString(chat.assignedTo || chat.ownerId, 120) || null,
        lastClientMessageAt: chat.lastClientMessageAt,
        lastAgentMessageAt: chat.lastAgentMessageAt,
        slaDueAt: chat.slaDueAt,
      })
    );

    const assignmentChanged = Object.prototype.hasOwnProperty.call(patch, "assignedTo");
    // Complete the ownership transition before writing optional audit records.
    if (assignmentChanged) await persistConversationAssignment({ tenantId, chatId, expectedOwner: currentAssignedUserId, patch, actorId: user.uid, actorName: user.name });
    const writes: Promise<unknown>[] = assignmentChanged ? [] : [chatRef.set(patch, { merge: true })];

    if (typeof patch.contactPhotoUrl === "string") {
      writes.push(
        upsertContactProfile({
          tenantId,
          phone: cleanString(chat.contactPhone, 60),
          externalProfileId: cleanString((chat as Record<string, unknown>).contactExternalId, 180),
          leadId: cleanString(chat.leadId, 180),
          channel: cleanString((chat as Record<string, unknown>).channel, 60),
          name: cleanString((chat as Record<string, unknown>).contactName, 180),
          company: cleanString((chat as Record<string, unknown>).contactCompany, 180),
          photoUrl: patch.contactPhotoUrl,
        })
      );
    }

    writes.push(
      adminDb.collection("messages").add({
        chatId,
        tenantId,
        sender: "system",
        type: "text",
        text: `Atualizacao operacional por ${user.name}: ${changes.join(" | ")}`,
        createdAt: FieldValue.serverTimestamp(),
      })
    );

    const leadId = typeof chat.leadId === "string" ? chat.leadId : "";
    if (leadId) {
      const leadRef = adminDb.collection("leads").doc(leadId);
      writes.push(
        leadRef.collection("events").add({
          type: "chat_operational_update",
          title: "Inbox atualizado",
          detail: changes.join(" | "),
          actorId: user.uid,
          actorName: user.name,
          chatId,
          createdAt: FieldValue.serverTimestamp(),
        })
      );


    }

    await Promise.all(writes);

    return NextResponse.json({ ok: true, tenantId, chatId });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao atualizar metadata do chat:", error);
    return NextResponse.json({ error: "Falha ao atualizar conversa." }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ tenantId: string; chatId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantCapability(membership, "respond_inbox");
    await assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId });
    const result = await deleteTenantChat({ tenantId, chatId, authority: { userId: user.uid, capability: "respond_inbox" }, authorize: async () => { await assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId }); } });
    await recordDeletionAudit({
      tenantId,
      actorId: user.uid,
      actorName: user.name,
      entity: "chat",
      ids: [chatId],
    });
    return NextResponse.json({ ok: true, tenantId, chatId, ...result });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    if (error instanceof TenantDeletionConflict) return NextResponse.json({ error: error.message, code: "deletion_conflict" }, { status: 409 });
    console.error("Erro ao apagar conversa:", error);
    return NextResponse.json({ error: "Falha ao apagar conversa." }, { status: 500 });
  }
}
