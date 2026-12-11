import { NextResponse } from "next/server";
import {commitAppointmentChange, AppointmentChangeError, appointmentDateIso} from "@/lib/server/crm/appointment-mutation";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertAssignedCommercialRecordAccess, assertLeadCommercialAccess } from "@/lib/server/commercial-access";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { chargeSourceMatches } from "@/lib/server/commercial-charge";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { recordAiLearningSignal, refreshTenantLearningRecommendations } from "@/lib/server/ai/learning-signals";
import {
  evaluateCommercialAgentSla,
  normalizeCommercialAgentActionType,
} from "@/lib/commercial-agent-action";

function clean(value: unknown, max = 240) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function learningActionFamily(actionType: string) {
  if (actionType === "follow_up_task") return "follow_up";
  if (actionType === "review_proposal") return "proposal";
  if (actionType === "review_appointment") return "meeting";
  if (actionType === "review_charge") return "checkout";
  return "reply";
}

class CommercialReviewError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function PATCH(req: Request, context: { params: Promise<{ tenantId: string; actionId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, actionId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    await assertTenantModule(tenantId, "crm");
    const body = await req.json() as { decision?: string; note?: string; startAt?: string; endAt?: string };
    const decision = clean(body.decision, 40);
    if (decision !== "approved" && decision !== "rejected") {
      return NextResponse.json({ error: "Decisao invalida. Use approved ou rejected." }, { status: 400 });
    }

    if (!commercialRecordId(actionId)) return NextResponse.json({ error: "Decisão inválida." }, { status: 400 });
    const actionRef = adminDb.collection("commercial_agent_actions").doc(actionId);
    const actionSnap = await actionRef.get();
    if (!actionSnap.exists) return NextResponse.json({ error: "Decisao nao encontrada." }, { status: 404 });
    const action = actionSnap.data() as Record<string, unknown>;
    if (clean(action.tenantId, 180) !== tenantId) return NextResponse.json({ error: "Decisao fora deste tenant." }, { status: 403 });
    if (clean(action.status, 40) !== "pending_approval") {
      return NextResponse.json({ error: "Esta decisao ja foi tratada." }, { status: 409 });
    }
    const actionType = normalizeCommercialAgentActionType(action.type);
    if (!actionType) return NextResponse.json({ error: "Tipo de decisao invalido." }, { status: 409 });
    const sla = evaluateCommercialAgentSla({
      type: actionType,
      status: "pending_approval",
      createdAt: action.createdAt,
      dueAt: action.dueAt,
      expiresAt: action.expiresAt,
      escalationLevel: action.escalationLevel,
    });
    if (sla.state === "expired") {
      return NextResponse.json({ error: "O prazo desta decisao expirou. Atualize a fila para receber uma nova recomendacao.", code: "commercial_action_expired" }, { status: 409 });
    }
    const leadId = commercialRecordId(action.leadId);
    if (!leadId) return NextResponse.json({ error: "O vínculo desta revisão mudou." }, { status: 409 });
    await assertLeadCommercialAccess({ membership, userId: user.uid, tenantId, leadId });
    if (actionType === "review_charge") assertTenantCapability(membership, "manage_commercial");
    else assertTenantCapability(membership, "edit_leads");

    const referenceId = commercialRecordId(action.referenceId);
    if (actionType === "review_appointment") {
      if (!referenceId) return NextResponse.json({ error: "Compromisso vinculado não encontrado." }, { status: 404 });
      const appointmentRef = adminDb.collection("appointments").doc(referenceId);
      const appointmentSnap = await appointmentRef.get();
      if (!appointmentSnap.exists || clean(appointmentSnap.data()?.tenantId, 180) !== tenantId) {
        return NextResponse.json({ error: "Sugestao de agenda nao encontrada." }, { status: 404 });
      }

      await commitAppointmentChange({tenantId, appointmentId: referenceId, userId: user.uid, userName: user.name,
        expected: appointmentSnap, patch: {status: decision === "approved" ? "scheduled" : "canceled",
          ...(body.startAt !== undefined ? {startAt: appointmentDateIso(body.startAt)} : {}),
          ...(body.endAt !== undefined ? {endAt: appointmentDateIso(body.endAt)} : {})},
        detail: decision === "approved" ? "Agendamento revisado e aprovado" : "Sugestão de agenda recusada",
        review: {snapshot: actionSnap, decision, note: clean(body.note, 600)}, queueEffects: true});
      return NextResponse.json({ ok: true, tenantId, actionId, status: decision });
    }

    const leadRef = adminDb.collection("leads").doc(leadId);
    const event = leadRef.collection("events").doc();
    await adminDb.runTransaction(async tx => {
      const authority = await assertTransactionalTenantAuthority(tx, {
        tenantId, userId: user.uid, capability: actionType === "review_charge" ? "manage_commercial" : "edit_leads", module: "crm",
      });
      const [current, lead] = await tx.getAll(actionRef, leadRef);
      if (!current.updateTime?.isEqual(actionSnap.updateTime!) || current.get("status") !== "pending_approval") {
        throw new CommercialReviewError(409, "commercial_action_changed", "Esta revisão mudou. Atualize a fila para conferir a decisão.");
      }
      if (evaluateCommercialAgentSla({ ...action, type: actionType, status: "pending_approval", createdAt: action.createdAt }).state === "expired") {
        throw new CommercialReviewError(409, "commercial_action_expired", "O prazo desta revisão expirou. Atualize a fila.");
      }
      const generation = action.sourceLeadGeneration as FirebaseFirestore.Timestamp | undefined;
      const leadData = lead.data();
      if (!leadData || leadData.tenantId !== tenantId || generation &&
        (typeof generation.isEqual !== "function" || !generation.isEqual(lead.createTime!))) {
        throw new CommercialReviewError(409, "commercial_action_reference_changed", "O vínculo desta revisão mudou.");
      }
      assertAssignedCommercialRecordAccess(authority, user.uid, leadData);
      const proposal = (actionType === "review_proposal" || actionType === "review_charge") && action.referenceCollection === "orcamentos";
      const budgetRef = proposal && referenceId ? adminDb.collection("orcamentos").doc(referenceId) : null;
      if (proposal) {
        const budget = budgetRef ? await tx.get(budgetRef) : null;
        if (!budget || budget.get("tenantId") !== tenantId || budget.get("leadId") !== leadId ||
          !chargeSourceMatches(budget, action.sourceBudgetGeneration)) {
          throw new CommercialReviewError(404, "commercial_action_reference_missing", "Proposta vinculada não encontrada para este cliente.");
        }
      }
      // The feedback, review, timeline event and linked proposal share the same decision.
      await recordAiLearningSignal({
        tenantId,
        dedupeKey: "commercial-action-review:" + actionId + ":" + decision,
        relationshipId: leadId,
        type: "explicit_feedback",
        source: "human_operator",
        direction: decision === "approved" ? "positive" : "negative",
        targetKind: "action_family",
        targetId: learningActionFamily(actionType),
        rawCandidate: body.note,
        referenceType: "commercial_agent_action",
        referenceId: actionId,
      }, tx);
      if (budgetRef) {
        const field = actionType === "review_charge" ? "chargeApprovalStatus" : "agentReviewStatus";
        tx.update(budgetRef, {
          [field]: decision,
          [field + "By"]: user.uid,
          [field + "At"]: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      tx.update(actionRef, {
        status: decision,
        reviewNote: clean(body.note, 600) || null,
        reviewedBy: user.uid,
        reviewedByName: user.name,
        reviewedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(event, {
        tenantId,
        type: `commercial_agent_action_${decision}`,
        title: decision === "approved" ? "Sugestao da IA aprovada" : "Sugestao da IA recusada",
        detail: clean(action.title, 180),
        actionId,
        actorId: user.uid,
        actorName: user.name,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    try {
      await refreshTenantLearningRecommendations(tenantId);
    } catch (error) {
      console.error("Erro ao atualizar recomendações após revisão comercial:", error);
    }

    return NextResponse.json({ ok: true, tenantId, actionId, status: decision });
  } catch (error) {
    if (error instanceof CommercialReviewError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof AppointmentChangeError) return NextResponse.json({error: error.customerReview
      ? "O cliente respondeu depois do pedido. Abra o compromisso na Agenda para revisar as mensagens antes de agendar."
      : error.message, code: error.code}, {status: error.status});
    if (error instanceof RouteAuthError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TenantAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    console.error("Erro ao revisar decisao do agente comercial:", error);
    return NextResponse.json({ error: "Falha ao revisar decisao da IA." }, { status: 500 });
  }
}
