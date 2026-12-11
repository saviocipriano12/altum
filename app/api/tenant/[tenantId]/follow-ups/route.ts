import { readQueryPages } from "@/lib/server/query-pages";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantRole, TenantAccessError } from "@/lib/server/tenant";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import { commercialActivityStatus } from "@/lib/crm-activity";
import { shopifyPostSaleTaskWorkflow } from "@/lib/server/commerce/shopify-post-sale-task";
import { readFollowUpConversationContexts } from "@/lib/server/crm/follow-up-conversation";

type TaskItem = Record<string, unknown> & {
  id: string;
  tenantId?: string;
  leadId?: string;
  sourceChatId?: unknown;
  title?: string;
  type?: string;
  priority?: string;
  status: "pending" | "done";
  version: number;
  expectedRevision: string;
  dueAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

type LeadItem = Record<string, unknown> & {
  id: string;
  nome?: string;
  empresa?: string;
  telefone?: string;
  owner?: string;
  ownerId?: string;
  pipelineStage?: string;
  stage?: string;
  heat?: string;
  priority?: string;
};

type LeadSilenceInfo = {
  lastInboundAt: number;
  silenceHours: number;
};

function toDate(value: unknown) {
  if (!value) return null;
  if (typeof value === "number") return new Date(value);
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  return null;
}

function toMillis(value: unknown) {
  return toDate(value)?.getTime() || 0;
}

function computeFollowUpPriorityScore(input: {
  dueMillis: number;
  now: number;
  status: string;
  taskPriority: string;
  leadHeat: string;
  leadStage: string;
  stageSlaBreached: boolean;
  silenceHours: number;
}) {
  if (input.status === "done") {
    return { score: 0, reasons: ["done"] };
  }

  let score = 0;
  const reasons: string[] = [];
  const isOverdue = Boolean(input.dueMillis && input.dueMillis < input.now);
  const isDueToday =
    Boolean(input.dueMillis) &&
    new Date(input.dueMillis).toDateString() === new Date(input.now).toDateString();

  if (isOverdue) {
    score += 80;
    reasons.push("overdue");
  } else if (isDueToday) {
    score += 35;
    reasons.push("due_today");
  }

  if (input.stageSlaBreached) {
    score += 30;
    reasons.push("sla_breached");
  }

  if (input.taskPriority === "high") {
    score += 20;
    reasons.push("task_high_priority");
  }

  if (input.leadHeat === "quente") {
    score += 25;
    reasons.push("lead_hot");
  } else if (input.leadHeat === "morno") {
    score += 10;
    reasons.push("lead_warm");
  }

  if (["proposta", "proposta_enviada", "fechamento", "ganho"].includes(input.leadStage)) {
    score += 20;
    reasons.push("late_funnel");
  } else if (input.leadStage === "qualificacao") {
    score += 12;
    reasons.push("qualification");
  }

  if (input.silenceHours >= 72) {
    score += 20;
    reasons.push("lead_silent_72h");
  } else if (input.silenceHours >= 24) {
    score += 10;
    reasons.push("lead_silent_24h");
  }

  return {
    score,
    reasons,
  };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantId: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    const params = new URL(req.url).searchParams;
    const agendaView = params.get("view") === "agenda";
    const leadId = commercialRecordId(params.get("leadId"));
    const taskId = commercialRecordId(params.get("taskId"));
    if (params.has("leadId") && !leadId) {
      return NextResponse.json({ error: "A oportunidade informada é inválida." }, { status: 400 });
    }
    if (params.has("taskId") && (!agendaView || !taskId)) {
      return NextResponse.json({ error: "O retorno informado é inválido." }, { status: 400 });
    }
    const entitlements = await assertTenantModule(tenantId, agendaView ? "crm" : "automation");
    assertTenantRole(membership, "client_viewer");

    const taskQuery = adminDb.collection("lead_tasks").where("tenantId", "==", tenantId);
    const docs = taskId ? [await adminDb.collection("lead_tasks").doc(taskId).get()]
      : (await readQueryPages(leadId ? taskQuery.where("leadId", "==", leadId) : taskQuery)).docs;

    const tasks = docs
      .flatMap((doc): TaskItem[] => {
        const data = doc.data();
        if (!data || data.tenantId !== tenantId || (leadId && data.leadId !== leadId) || !doc.updateTime) return [];
        const status = commercialActivityStatus(String(data.status || "pending").trim().toLowerCase());
        if (status === "canceled" ||
            (status === "suggested" && data.metadata?.workflow === shopifyPostSaleTaskWorkflow)) return [];
        return [{ ...data, id: doc.id, status: status === "done" ? "done" : "pending",
          version: Number(data.version || 0), expectedRevision: `${doc.updateTime.seconds}:${doc.updateTime.nanoseconds}` }];
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "done" ? 1 : -1;
        return toMillis(a.dueAt || a.createdAt) - toMillis(b.dueAt || b.createdAt);
      });

    const leadIds = Array.from(new Set(tasks.map((task) => String(task.leadId || "")).filter(Boolean)));
    const [leadDocs, chatsSnap] = await Promise.all([
      Promise.all(leadIds.map((leadId) => adminDb.collection("leads").doc(leadId).get())),
      agendaView ? Promise.resolve({ docs: [] }) : readQueryPages(adminDb.collection("chats").where("tenantId", "==", tenantId)),
    ]);

    const leadsById = new Map<string, LeadItem>();
    for (const leadSnap of leadDocs) {
      if (!leadSnap.exists) continue;
      const data = leadSnap.data() as Record<string, unknown>;
      if (String(data.tenantId || "") !== tenantId) continue;
      if (!canAccessAssignedCommercialRecord(membership, user.uid, data)) continue;
      leadsById.set(leadSnap.id, { id: leadSnap.id, ...data } as LeadItem);
    }

    const leadSilenceById = new Map<string, LeadSilenceInfo>();
    for (const chatDoc of chatsSnap.docs) {
      const chat = chatDoc.data() as Record<string, unknown>;
      const leadId = String(chat.leadId || "");
      if (!leadId || !leadsById.has(leadId)) continue;

      const lastInboundAt =
        toMillis(chat.lastClientMessageAt) ||
        toMillis(chat.lastMessageTime) ||
        toMillis(chat.updatedAt);
      if (!lastInboundAt) continue;

      const existing = leadSilenceById.get(leadId);
      if (!existing || lastInboundAt > existing.lastInboundAt) {
        leadSilenceById.set(leadId, {
          lastInboundAt,
          silenceHours: 0,
        });
      }
    }

    const now = Date.now();
    const visibleTasks = tasks.filter((task) => leadsById.has(String(task.leadId || "")));
    const linked = agendaView ? visibleTasks.filter(task => commercialRecordId(task.sourceChatId) && (taskId || task.status === "pending")) : [];
    let contexts: Awaited<ReturnType<typeof readFollowUpConversationContexts>> | undefined;
    let conversationContextUnavailable = false;
    if (linked.length) {
      try {
        if (entitlements.modules.inbox) {
          contexts = await readFollowUpConversationContexts(tenantId, user.uid, membership, linked);
        }
      } catch {
        conversationContextUnavailable = true;
      }
    }
    const items = visibleTasks.map((task) => {
      const lead = leadsById.get(String(task.leadId || ""));
      const taskOwnerId = commercialRecordId(task.ownerUserId || task.assignedTo || task.ownerId);
      const taskOwnerName = taskOwnerId === user.uid ? user.name
        : typeof task.ownerName === "string" ? task.ownerName.trim()
        : taskOwnerId && taskOwnerId === (lead?.assignedTo || lead?.ownerId) ? lead?.owner || "" : "";
      const dueAt = task.dueAt || null;
      const dueMillis = toMillis(dueAt);
      const status = task.status;
      const leadStage = normalizePipelineStageId(lead?.pipelineStage || lead?.stage || "captado");
      const leadHeat = String(lead?.heat || "morno").toLowerCase();
      const stageSlaBreached = Boolean(
        lead?.commercialState &&
          typeof lead.commercialState === "object" &&
          (lead.commercialState as Record<string, unknown>).stagePolicy &&
          typeof (lead.commercialState as Record<string, unknown>).stagePolicy === "object" &&
          ((lead.commercialState as Record<string, unknown>).stagePolicy as Record<string, unknown>).slaBreached === true
      );
      const silenceInfo = lead ? leadSilenceById.get(lead.id) : null;
      const silenceHours = silenceInfo?.lastInboundAt
        ? Math.max(0, Math.floor((now - silenceInfo.lastInboundAt) / 3600_000))
        : 0;
      const priority = String(task.priority || lead?.priority || "medium").toLowerCase();
      const priorityScore = computeFollowUpPriorityScore({
        dueMillis,
        now,
        status,
        taskPriority: priority,
        leadHeat,
        leadStage,
        stageSlaBreached,
        silenceHours,
      });
      const dynamicPriority =
        priorityScore.score >= 85 ? "urgent" : priorityScore.score >= 55 ? "high" : priorityScore.score >= 30 ? "medium" : "low";

      return {
        id: task.id,
        tenantId,
        leadId: String(task.leadId || ""),
        title: String(task.title || "Tarefa"),
        type: String(task.type || "follow_up"),
        priority,
        dynamicPriority,
        priorityScore: priorityScore.score,
        priorityReasons: priorityScore.reasons,
        silenceHours,
        status,
        shopifyPostSale: (task.metadata as { workflow?: unknown } | undefined)?.workflow === shopifyPostSaleTaskWorkflow,
        ...(agendaView ? {
          ownerUserId: taskOwnerId,
          ownerName: taskOwnerName || null,
          hasConversationOrigin: Boolean(commercialRecordId(task.sourceChatId)),
          conversationContext: contexts?.get(task.id) ?? null,
          conversationContextUnavailable: conversationContextUnavailable && Boolean(commercialRecordId(task.sourceChatId)),
        } : {}),
        version: task.version,
        expectedRevision: task.expectedRevision,
        dueAt,
        createdAt: task.createdAt || null,
        updatedAt: task.updatedAt || null,
        overdue: status !== "done" && Boolean(dueMillis && dueMillis < now),
        dueToday:
          status !== "done" &&
          Boolean(
            dueMillis &&
              new Date(dueMillis).toDateString() === new Date(now).toDateString()
          ),
        lead: lead
          ? {
              id: lead.id,
              nome: String(lead.nome || "Lead"),
              empresa: String(lead.empresa || ""),
              telefone: String(lead.telefone || ""),
              owner: String(lead.owner || ""),
              ownerId: String(lead.ownerId || ""),
              heat: String(lead.heat || "morno"),
              priority: String(lead.priority || "medium"),
              pipelineStage: leadStage,
            }
          : null,
      };
    });

    items.sort((a, b) => {
      const aStatus = String(a.status || "pending");
      const bStatus = String(b.status || "pending");
      if (aStatus !== bStatus) return aStatus === "done" ? 1 : -1;
      const aScore = Number(a.priorityScore || 0);
      const bScore = Number(b.priorityScore || 0);
      if (aScore !== bScore) return bScore - aScore;
      return toMillis(a.dueAt || a.createdAt) - toMillis(b.dueAt || b.createdAt);
    });

    const pending = items.filter((item) => item.status === "pending");
    const done = items.filter((item) => item.status === "done");
    const overdue = pending.filter((item) => item.overdue);
    const dueToday = pending.filter((item) => item.dueToday);
    const highPriority = pending.filter((item) => String(item.priority || "").toLowerCase() === "high");
    const dynamicUrgent = pending.filter((item) => String(item.dynamicPriority || "") === "urgent");
    const dynamicHigh = pending.filter((item) => String(item.dynamicPriority || "") === "high");
    const proposal = pending.filter((item) => String(item.lead?.pipelineStage || "") === "proposta_enviada");

    return NextResponse.json({
      ok: true,
      tenantId,
      summary: {
        total: items.length,
        pending: pending.length,
        done: done.length,
        overdue: overdue.length,
        dueToday: dueToday.length,
        highPriority: highPriority.length,
        dynamicUrgent: dynamicUrgent.length,
        dynamicHigh: dynamicHigh.length,
        proposal: proposal.length,
      },
      items,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao carregar follow-ups do tenant:", error);
    return NextResponse.json({ error: "Falha ao carregar follow-ups." }, { status: 500 });
  }
}
