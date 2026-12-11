import { NextResponse } from "next/server";
import { FieldPath } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import {
  assertTenantAccess,
  assertTenantCapability,
  assertTenantRole,
  TenantAccessError,
} from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import {
  assertLeadCommercialAccess,
  canAccessAssignedCommercialRecord,
} from "@/lib/server/commercial-access";
import { recordCommercialAgentAction } from "@/lib/server/commercial-agent-actions";
import { chargeExecutionAction, normalizeChargeAmount, normalizeChargeBillingType, resolveChargeDueDate, chargeSourceMatches } from "@/lib/server/commercial-charge";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { parseAgendaDate } from "@/lib/agenda-calendar";
import { prepareProposalChargeReview, proposalChargeReviewQuery } from "@/lib/server/proposal-charge-review";
import { ACTIVE_SALES_CHARGE_REVIEW_STATUSES, activeSalesChargeReview } from "@/lib/client-commercial-finance";
import { ActivityPageError, activityPageScope, decodeActivityPageCursor, encodeActivityPageCursor } from "@/lib/server/crm/activity-page-cursor";
import {
  evaluateCommercialAgentSla,
  normalizeCommercialAgentActionType,
  type CommercialAgentActionStatus,
} from "@/lib/commercial-agent-action";

function clean(value: unknown, max = 240) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function timestampMillis(value: unknown) {
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }
  return 0;
}

function timestampIso(value: unknown) {
  const time = timestampMillis(value);
  return time ? new Date(time).toISOString() : null;
}

function actionSla(item: Record<string, unknown>) {
  const type = normalizeCommercialAgentActionType(item.type);
  if (!type) return null;
  return evaluateCommercialAgentSla({
    type,
    status: clean(item.status, 40) as CommercialAgentActionStatus,
    createdAt: item.createdAt,
    dueAt: item.dueAt,
    expiresAt: item.expiresAt,
    escalationLevel: item.escalationLevel,
  });
}

type ListedAction = { id: string } & Record<string, unknown>;

function serializeAction(item: ListedAction) {
  const sla = actionSla(item);
  return {
    ...item,
    ...(item.type === "review_charge" ? { executionAction: chargeExecutionAction(item) } : {}),
    dueAt: timestampIso(item.dueAt),
    expiresAt: timestampIso(item.expiresAt),
    slaState: sla?.state || "inactive",
    escalationLevel: sla?.escalationLevel || 0,
  };
}

async function accessibleActions(
  docs: FirebaseFirestore.DocumentSnapshot[],
  membership: Awaited<ReturnType<typeof assertTenantAccess>>,
  userId: string,
  tenantId: string,
) {
  const items: ListedAction[] = docs.filter(doc => doc.get("tenantId") === tenantId).map(doc => ({ ...doc.data(), id: doc.id }));
  const leadIds = [...new Set(items.map(item => commercialRecordId(item.leadId)).filter(id => id !== null))];
  if (!leadIds.length) return [];
  const leads = await adminDb.getAll(...leadIds.map(id => adminDb.collection("leads").doc(id)));
  const visibleLeads = new Map(leads.filter(lead => {
    const data = lead.data();
    return data?.tenantId === tenantId && canAccessAssignedCommercialRecord(membership, userId, data);
  }).map(lead => [lead.id, lead]));
  return items.filter(item => {
    const lead = typeof item.leadId === "string" ? visibleLeads.get(item.leadId) : undefined;
    if (!lead) return false;
    const generation = item.sourceLeadGeneration as FirebaseFirestore.Timestamp | undefined;
    return !generation || (typeof generation.isEqual === "function" && generation.isEqual(lead.createTime!));
  });
}

function summarizeActions(items: Array<{ id: string } & Record<string, unknown>>) {
  const decided = items.filter((item) => ["approved", "rejected", "executed"].includes(clean(item.status, 40)));
  const decisionMinutes = decided
    .map((item) => {
      const createdAt = timestampMillis(item.createdAt);
      const reviewedAt = timestampMillis(item.reviewedAt) || timestampMillis(item.executedAt);
      return createdAt && reviewedAt && reviewedAt >= createdAt ? (reviewedAt - createdAt) / 60_000 : null;
    })
    .filter((value): value is number => typeof value === "number");
  return {
    total: items.length,
    pending: items.filter((item) => clean(item.status, 40) === "pending_approval").length,
    approved: items.filter((item) => clean(item.status, 40) === "approved").length,
    rejected: items.filter((item) => clean(item.status, 40) === "rejected").length,
    executed: items.filter((item) => clean(item.status, 40) === "executed").length,
    expired: items.filter((item) => clean(item.status, 40) === "expired").length,
    executionFailed: items.filter((item) => clean(item.status, 40) === "execution_failed").length,
    overdue: items.filter((item) => {
      const state = actionSla(item)?.state;
      return state === "overdue" || state === "escalate" || state === "expired";
    }).length,
    pendingAmount: items
      .filter((item) => clean(item.status, 40) === "pending_approval")
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    approvedAmount: items
      .filter((item) => ["approved", "executed"].includes(clean(item.status, 40)))
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    averageDecisionMinutes: decisionMinutes.length
      ? Math.round(decisionMinutes.reduce((sum, value) => sum + value, 0) / decisionMinutes.length)
      : null,
  };
}

export async function GET(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantRole(membership, "client_viewer");

    const params = new URL(req.url).searchParams;
    const status = clean(params.get("status"), 40);
    const actions = adminDb.collection("commercial_agent_actions").where("tenantId", "==", tenantId);
    const view = params.get("view");
    if (view === "review_queue" || view === "charge_queue") {
      const leadId = commercialRecordId(params.get("leadId"));
      const chargeId = commercialRecordId(params.get("chargeId"));
      if (params.has("budgetId") || params.has("status") || params.getAll("cursor").length > 1 || params.get("cursor") === "" ||
        params.has("chargeId") && (view !== "charge_queue" || !chargeId || params.getAll("chargeId").length !== 1) ||
        params.has("leadId") && (view !== "charge_queue" || !leadId || params.getAll("leadId").length !== 1)) {
        return NextResponse.json({ error: "Atualize a fila para continuar." }, { status: 400 });
      }
      if (leadId) await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId });
      const scope = activityPageScope([view, tenantId, user.uid, leadId, chargeId]);
      const cursor = params.get("cursor");
      const now = Date.now();
      let query = view === "charge_queue"
        ? actions.where("type", "==", "review_charge").where("status", "in", ACTIVE_SALES_CHARGE_REVIEW_STATUSES)
        : actions.where("status", "==", "pending_approval");
      if (leadId) query = query.where("leadId", "==", leadId);
      query = query.orderBy(FieldPath.documentId());
      if (cursor) query = query.startAfter(decodeActivityPageCursor(cursor, scope, now).after[2]);
      const scanSize = 72;
      const pageSize = 24;
      const [snapshot, focused] = await Promise.all([
        query.limit(scanSize + 1).get(),
        chargeId && !cursor ? adminDb.collection("commercial_agent_actions").doc(chargeId).get() : null,
      ]);
      const scanned = snapshot.docs.slice(0, scanSize);
      const allowed = await accessibleActions(focused ? [...scanned, focused] : scanned, membership, user.uid, tenantId);
      const scannedIds = new Set(scanned.map(doc => doc.id));
      const actionable = allowed.filter(item => scannedIds.has(item.id)).map(serializeAction).filter(item => item.slaState !== "expired");
      const items = actionable.slice(0, pageSize);
      const last = actionable.length > pageSize ? items.at(-1)?.id : scanned.at(-1)?.id;
      const nextCursor = last && (actionable.length > pageSize || snapshot.size > scanSize)
        ? encodeActivityPageCursor({ version: 1, scope, startedAt: now, expiresAt: now + 600000, after: [0, 0, last], reviewSeen: false })
        : null;
      const selected = focused && allowed.find(item => item.id === focused.id && (!leadId || item.leadId === leadId) && activeSalesChargeReview({
        type: typeof item.type === "string" ? item.type : undefined,
        status: typeof item.status === "string" ? item.status : undefined,
      }));
      const selectedItem = selected ? serializeAction(selected) : null;
      const result = selectedItem && selectedItem.slaState !== "expired"
        ? [selectedItem, ...items.filter(item => item.id !== selectedItem.id)] : items;
      return NextResponse.json({ ok: true, tenantId, items: result, nextCursor }, { headers: { "Cache-Control": "no-store" } });
    }
    let accessibleItems: ListedAction[];
    if (params.has("budgetId")) {
      const budgetId = commercialRecordId(params.get("budgetId"));
      if (!budgetId || params.getAll("budgetId").length !== 1) {
        return NextResponse.json({ error: "Informe uma proposta válida." }, { status: 400 });
      }
      const budgetSnap = await adminDb.collection("orcamentos").doc(budgetId).get();
      const budget = budgetSnap.data();
      const leadId = commercialRecordId(budget?.leadId);
      if (!leadId || budget?.tenantId !== tenantId) {
        return NextResponse.json({ error: "Proposta indisponível." }, { status: 404 });
      }
      await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId });
      const snap = await proposalChargeReviewQuery(tenantId, leadId, budgetId).get();
      accessibleItems = await accessibleActions(snap.docs.filter(doc => chargeSourceMatches(budgetSnap, doc.get("sourceBudgetGeneration"))), membership, user.uid, tenantId);
    } else {
      const snap = await actions.limit(200).get();
      accessibleItems = await accessibleActions(snap.docs, membership, user.uid, tenantId);
    }
    const items = accessibleItems
      .filter((item) => !status || clean(item.status, 40) === status)
      .sort((a, b) => timestampMillis(b.updatedAt) - timestampMillis(a.updatedAt))
      .map(serializeAction);

    return NextResponse.json({ ok: true, tenantId, items, summary: summarizeActions(accessibleItems) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ActivityPageError) {
      return NextResponse.json({ error: error.status === 400 ? "Esta consulta da fila expirou. Atualize para continuar." : error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao listar decisoes do agente comercial:", error);
    return NextResponse.json({ error: "Falha ao carregar decisoes da IA." }, { status: 500 });
  }
}

export async function POST(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    assertTenantCapability(membership, "manage_commercial");
    const body = await req.json() as Record<string, unknown>;
    const leadId = commercialRecordId(body.leadId);
    const budgetId = commercialRecordId(body.budgetId);
    const amount = normalizeChargeAmount(body.amount);
    if (!leadId || amount == null || amount <= 0 || (body.budgetId != null && body.budgetId !== "" && !budgetId)) {
      return NextResponse.json({ error: "Informe cliente e valor validos." }, { status: 400 });
    }
    const dueDate = resolveChargeDueDate(body.dueDate);
    if (!parseAgendaDate(dueDate)) return NextResponse.json({ error: "Informe um vencimento válido." }, { status: 400 });
    await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId });
    const input = {
      tenantId,
      leadId,
      type: "review_charge" as const,
      title: clean(body.title, 180) || "Revisar cobranca antes de emitir",
      detail: clean(body.detail, 1000) || "A cobranca so podera ser emitida apos aprovacao humana e confirmacao no financeiro.",
      referenceCollection: budgetId ? "orcamentos" : "leads",
      referenceId: budgetId || leadId,
      dedupeKey: clean(body.dedupeKey, 180) || `charge:${budgetId || leadId}:${amount}:${clean(body.dueDate, 40)}`,
      reuseExisting: true,
      amount,
      currency: clean(body.currency, 12) || "BRL",
      payload: {
        billingType: normalizeChargeBillingType(body.billingType),
        dueDate,
        description: clean(body.description, 180) || null,
        budgetId: budgetId || null,
        requestedBy: user.uid,
      },
    };
    if (budgetId) {
      const result = await prepareProposalChargeReview({ ...input, budgetId, userId: user.uid });
      return NextResponse.json({ ok: true, tenantId, ...result }, { status: result.reused ? 200 : 201 });
    }
    const action = await recordCommercialAgentAction(input);
    return NextResponse.json({ ok: true, tenantId, action }, { status: 201 });
  } catch (error) {
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao criar decisao do agente comercial:", error);
    return NextResponse.json({ error: "Falha ao preparar decisao comercial." }, { status: 500 });
  }
}
