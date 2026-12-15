import { FieldValue } from "firebase-admin/firestore";
import { purchaseConversationWindow } from "./purchase-conversation-window";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { withCommercialTaskIndex } from "@/lib/crm-task-index";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { buildLeadHandoffContext } from "@/lib/server/crm/handoff";
import { buildLeadStagePolicy, comparePipelineStages, loadTenantPipelineStages } from "@/lib/server/crm/pipeline";
import { evaluateLeadQualification } from "@/lib/server/crm/qualification";
import { buildLeadSchedulingAdapter } from "@/lib/server/crm/scheduling";
import { runPipelineStageSideEffects } from "@/lib/server/crm/stage-effects";
import { getTenantSettings } from "@/lib/server/tenant";
import { deriveSalesJourney } from "@/lib/sales-journey";
import { commitAutomaticLeadPatch, isCrmFieldManuallyOwned } from "@/lib/server/crm/field-ownership";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { prepareConversationProjectionEffects, type ConversationProjectionTask } from "@/lib/server/crm/conversation-projection-effects";
import { conversationStageTransitionId, processConversationStageTransition } from "@/lib/server/crm/conversation-stage-transition";
import { buyerIntentFence, leadWithCurrentBuyerIntent } from "./buyer-intent";
import { protectsCustomerTiming } from "@/lib/buyer-intent";

type GenericRow = { id: string } & Record<string, unknown>;

function cleanText(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizePhone(value: unknown) {
  if (typeof value !== "string") return "";
  return value.replace(/\D/g, "").slice(-14);
}

function toTime(value: unknown) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    const timestamp = value as { _seconds: number; _nanoseconds?: number };
    return timestamp._seconds * 1000 + (timestamp._nanoseconds ?? 0) / 1_000_000;
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }
  return 0;
}

async function listRelatedChats(tenantId: string, leadId: string, phone: string) {
  const normalizedPhone = normalizePhone(phone);
  const [byLeadSnap, byPhoneSnap] = await Promise.all([
    adminDb.collection("chats").where("tenantId", "==", tenantId).where("leadId", "==", leadId).limit(12).get(),
    normalizedPhone
      ? adminDb.collection("chats").where("tenantId", "==", tenantId).where("contactPhone", "==", normalizedPhone).limit(12).get()
      : Promise.resolve(null),
  ]);

  const unique = new Map<string, Record<string, unknown>>();
  for (const doc of byLeadSnap.docs) {
    unique.set(doc.id, { ...(doc.data() as Record<string, unknown>), id: doc.id });
  }
  for (const doc of byPhoneSnap?.docs || []) {
    unique.set(doc.id, { ...(doc.data() as Record<string, unknown>), id: doc.id });
  }

  const windows = await Promise.all(Array.from(unique.values()).map(chat => purchaseConversationWindow(tenantId, leadId, chat as GenericRow)));
  return windows.flatMap(window => window ? [window.chat] : [])
    .sort((a, b) => toTime(b.lastMessageTime || b.updatedAt) - toTime(a.lastMessageTime || a.updatedAt))
    .slice(0, 8);
}

async function listRecentAiSignals(tenantId: string, leadId: string) {
  const query = adminDb.collection("ai_logs").where("tenantId", "==", tenantId).where("leadId", "==", leadId);
  const snap = await query.orderBy("createdAt", "desc").limit(4).get().catch(error => {
    // Keep the previous read budget while the composite index is building.
    if (!(error instanceof Error) || !/\bquery requires an index\b/i.test(error.message)) throw error;
    return query.limit(60).get();
  });
  return snap.docs
    .map((doc): GenericRow => ({ id: doc.id, ...(doc.data() as Record<string, unknown>) }))
    .sort((a, b) => toTime(b.createdAt) - toTime(a.createdAt))
    .slice(0, 4);
}

async function listPendingTasks(tenantId: string, leadId: string) {
  const snap = await adminDb
    .collection("lead_tasks")
    .where("tenantId", "==", tenantId)
    .where("leadId", "==", leadId)
    .where("status", "==", "pending")
    .limit(24)
    .get();

  return snap.docs.map((doc): GenericRow => ({
    id: doc.id,
    ...(doc.data() as Record<string, unknown>),
  }));
}

function buildTaskKey(code: string, scope: string) {
  return `${code}:${scope}`;
}

async function ensureLeadTask(input: {
  tenantId: string;
  leadId: string;
  title: string;
  type: string;
  priority: string;
  dueAt?: Date | null;
  actorId?: string | null;
  actorName?: string | null;
  reasonCode: string;
  taskKey: string;
  existingTasks: Array<Record<string, unknown>>;
}) {
  const exists = input.existingTasks.some((task) => {
    const currentTaskKey = cleanText(task.taskKey, 180);
    const currentReasonCode = cleanText(task.reasonCode, 80);
    return currentTaskKey === input.taskKey || currentReasonCode === input.reasonCode;
  });
  if (exists) return null;

  const ref = await adminDb.collection("lead_tasks").add(withCommercialTaskIndex({
    tenantId: input.tenantId,
    leadId: input.leadId,
    title: input.title,
    type: input.type,
    priority: input.priority,
    dueAt: input.dueAt || null,
    status: "pending",
    source: "crm_automation",
    reasonCode: input.reasonCode,
    taskKey: input.taskKey,
    createdBy: input.actorId || "crm_automation",
    createdByName: input.actorName || "CRM Automation",
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }));

  await adminDb.collection("leads").doc(input.leadId).collection("events").add({
    type: "crm_task_created",
    title: "CRM criou tarefa automatica",
    detail: `${input.type}: ${input.title}`,
    reasonCode: input.reasonCode,
    taskId: ref.id,
    actorId: input.actorId || "crm_automation",
    actorName: input.actorName || "CRM Automation",
    createdAt: FieldValue.serverTimestamp(),
  });

  return ref.id;
}

type LeadCommercialInput = {
  tenantId: string;
  leadId: string;
  lead: Record<string, unknown>;
};

export async function readLeadCommercialSummary(input: LeadCommercialInput) {
  const [stages, aiSignals, relatedChats, settings, currentLead] = await Promise.all([
    loadTenantPipelineStages(input.tenantId),
    listRecentAiSignals(input.tenantId, input.leadId),
    listRelatedChats(input.tenantId, input.leadId, cleanText(input.lead.telefone, 40)),
    getTenantSettings(input.tenantId),
    leadWithCurrentBuyerIntent(input.tenantId, input.leadId, input.lead),
  ]);

  const qualification = evaluateLeadQualification({
    lead: currentLead,
    stages,
    aiSignals,
    relatedChats,
  });
  const stagePolicy = buildLeadStagePolicy({
    lead: input.lead,
    stages,
  });
  const salesJourney = deriveSalesJourney({
    lead: currentLead,
    chats: relatedChats,
    settings: settings as Record<string, unknown>,
  });

  return {
    stages,
    aiSignals,
    relatedChats,
    qualification,
    stagePolicy,
    salesJourney,
  };
}

export async function analyzeLeadCommercialState(input: LeadCommercialInput) {
  const summary = await readLeadCommercialSummary(input);
  const [schedulingAdapter, handoff] = await Promise.all([
    buildLeadSchedulingAdapter({ tenantId: input.tenantId, lead: input.lead }),
    buildLeadHandoffContext({
      ...input,
      qualification: summary.qualification,
      recommendedOwnerId: summary.stagePolicy.ownerUserId,
      recommendedOwnerName: summary.stagePolicy.ownerName,
    }),
  ]);
  return { ...summary, schedulingAdapter, handoff };
}

export async function syncLeadCommercialState(input: {
  tenantId: string;
  leadId: string;
  actorId?: string | null;
  actorName?: string | null;
  allowStageAdvance?: boolean;
  customerControlsTiming?: boolean;
  preserveManualScore?: boolean;
  conversationFence?: ConversationCommercialFence;
}) {
  if (input.conversationFence && (input.conversationFence.tenantId !== input.tenantId || input.conversationFence.leadId !== input.leadId)) return null;
  const leadRef = adminDb.collection("leads").doc(input.leadId);
  const leadSnap = await leadRef.get();
  if (!leadSnap.exists) {
    return null;
  }

  const lead = leadSnap.data() as Record<string, unknown>;
  if (cleanText(lead.tenantId, 140) !== input.tenantId) {
    return null;
  }

  const analysis = await analyzeLeadCommercialState({
    tenantId: input.tenantId,
    leadId: input.leadId,
    lead,
  });
  const existingTasks = await listPendingTasks(input.tenantId, input.leadId);
  const currentStage = normalizePipelineStageId(lead.pipelineStage || lead.stage || "captado");
  const patch: Record<string, unknown> = {
    qualification: analysis.qualification,
    commercialState: {
      stagePolicy: analysis.stagePolicy,
      salesJourney: analysis.salesJourney,
      lastAiSignals: analysis.aiSignals.slice(0, 3).map((item) => ({
        id: item.id,
        decision: cleanText(item.decision, 40) || null,
        nextAction: cleanText(item.nextAction, 120) || null,
        confidence: cleanNumber(item.confidence),
        createdAt: item.createdAt || null,
      })),
      updatedAt: FieldValue.serverTimestamp(),
    },
    handoff: {
      status: analysis.handoff.status,
      reasonCode: analysis.handoff.reasonCode,
      reasonLabel: analysis.handoff.reasonLabel,
      summary: analysis.handoff.summary,
      recommendedOwnerId: analysis.handoff.recommendedOwnerId,
      recommendedOwnerName: analysis.handoff.recommendedOwnerName,
      chatCount: analysis.handoff.chatCount,
      lastGeneratedAt: FieldValue.serverTimestamp(),
    },
    schedulingAdapter: {
      provider: analysis.schedulingAdapter.provider,
      status: analysis.schedulingAdapter.status,
      syncReady: analysis.schedulingAdapter.syncReady,
      calendarId: analysis.schedulingAdapter.calendarId,
      suggestedEvent: analysis.schedulingAdapter.suggestedEvent,
      updatedAt: FieldValue.serverTimestamp(),
    },
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (cleanText(lead.scoreSource, 20) !== "manual") {
    patch.score = analysis.qualification.score;
    patch.scoreSource = "ai";
  }

  const shouldAdvanceStage =
    input.allowStageAdvance !== false &&
    analysis.stages.some((item) => item.id === analysis.qualification.recommendedStage) &&
    !isCrmFieldManuallyOwned(lead, "pipelineStage") &&
    !analysis.stages.find((item) => item.id === currentStage)?.isTerminal &&
    comparePipelineStages(currentStage, analysis.qualification.recommendedStage, analysis.stages) > 0;

  if (shouldAdvanceStage) {
    patch.pipelineStage = analysis.qualification.recommendedStage;
    patch.stage = analysis.qualification.recommendedStage;
    patch.stageUpdatedAt = FieldValue.serverTimestamp();
  }

  const taskPlan: ConversationProjectionTask[] = [];
  const policyStageId = shouldAdvanceStage ? analysis.qualification.recommendedStage : analysis.stagePolicy.stageId;
  const policyStage = analysis.stages.find((item) => item.id === policyStageId) || analysis.stages[0];
  const journey = analysis.salesJourney;
  const journeyDueAt = journey.dueAt ? new Date(journey.dueAt) : null;
  if (!input.customerControlsTiming && !protectsCustomerTiming(analysis.qualification.buyerIntent || null) && policyStage && !policyStage.isTerminal && journeyDueAt && journey.action !== "move_to_nurture") {
    const journeyTaskType = journey.action === "send_proposal"
      ? "proposta"
      : journey.action === "offer_time_slots" || journey.action === "schedule_visit"
        ? "agendamento"
        : journey.action === "post_sale_checkin" || journey.action === "suggest_next_offer"
          ? "pos_venda"
          : "follow_up";
    taskPlan.push({
      title: `${journey.actionLabel}: ${cleanText(lead.nome, 140) || "contato"}`,
      type: journeyTaskType,
      priority: journey.urgency === "now" || analysis.qualification.band === "sales_ready" ? "high" : "medium",
      dueAt: journeyDueAt,
      reasonCode: `sales_journey_${journey.action}`,
      taskKey: buildTaskKey(`sales_journey_${journey.action}`, policyStage.id),
    });
  }

  if (analysis.handoff.status === "ready") {
    taskPlan.push({
      title: `Assumir handoff comercial de ${cleanText(lead.nome, 140) || "lead"}`,
      type: "alerta_humano",
      priority: "high",
      dueAt: new Date(),
      reasonCode: analysis.handoff.reasonCode,
      taskKey: buildTaskKey(analysis.handoff.reasonCode, "handoff"),
    });
  }

  const intent = analysis.qualification.buyerIntent;
  const effectFence = input.conversationFence || (intent ? buyerIntentFence(intent) : undefined);
  const committed = await commitAutomaticLeadPatch({ tenantId: input.tenantId, leadId: input.leadId,
    expectedVersion: leadSnap.updateTime!, patch,
    ...(effectFence ? {
      verifyContext: async (tx: FirebaseFirestore.Transaction) => await matchesConversationCommercialFence(tx, effectFence) &&
        (!intent || await matchesConversationCommercialFence(tx, buyerIntentFence(intent))),
      prepareEffects: (tx: FirebaseFirestore.Transaction, current: FirebaseFirestore.DocumentData) => prepareConversationProjectionEffects(tx, current, {
        fence: effectFence, stages: analysis.stages, tasks: taskPlan,
        actorId: input.actorId || "crm_automation", actorName: input.actorName || "CRM Automation",
        ...(shouldAdvanceStage ? { stageChange: { previous: currentStage, next: analysis.qualification.recommendedStage } } : {}),
      }),
    } : {}) });
  if (!committed) return null;

  if (shouldAdvanceStage) {
    if (!effectFence) await leadRef.collection("events").add({
      type: "crm_stage_auto_advanced", title: "CRM avancou stage automaticamente",
      detail: `${currentStage} -> ${analysis.qualification.recommendedStage}`, reasonCode: "qualification_stage_upgrade",
      actorId: input.actorId || "crm_automation", actorName: input.actorName || "CRM Automation", createdAt: FieldValue.serverTimestamp(),
    });
    if (effectFence) await processConversationStageTransition(conversationStageTransitionId(effectFence), input.tenantId);
    else await runPipelineStageSideEffects({
      tenantId: input.tenantId, leadId: input.leadId, previousStage: currentStage, nextStage: analysis.qualification.recommendedStage,
      actorId: input.actorId || "crm_automation", actorName: input.actorName || "CRM Automation", source: "crm_auto_stage_advance",
      metadata: { reasonCode: "qualification_stage_upgrade", score: analysis.qualification.score },
    });
  }
  if (!effectFence) for (const task of taskPlan) await ensureLeadTask({
    tenantId: input.tenantId, leadId: input.leadId, ...task, actorId: input.actorId, actorName: input.actorName, existingTasks,
  });

  return { ...analysis, stageAdvanced: shouldAdvanceStage };
}
