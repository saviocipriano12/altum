import { NextResponse } from "next/server";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTenantAccess, assertTenantCapability, assertTenantRole, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { hasTenantModule } from "@/lib/tenant-entitlements";
import { assertChatCommercialAccess, canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import type { CommercialHandoffPacket } from "@/lib/server/commercial-os/handoff-packet";
import { getConversationCaseRoute } from "@/lib/server/commercial-os/case-routing";
import { transferCommercialCase } from "@/lib/server/commercial-os/case-store";
import { getActiveOperatingPlan, getOperatingPlanReturnAgent } from "@/lib/server/commercial-os/operating-plan";
import { getCommercialHandoffNoticeStatus } from "@/lib/server/commercial-os/handoff-notice";
import { readActiveCommercialHandoff } from "@/lib/server/commercial-os/handoff-view";
import { ContactOptOutError } from "@/lib/server/contact-delivery-consent";

export async function GET(req: Request,
  context: { params: Promise<{ tenantId: string; chatId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    const entitlements = await assertTenantModule(tenantId, "inbox");
    assertTenantRole(membership, "client_viewer");
    if (!validId(chatId)) throw new RouteAuthError(404, "chat_not_found", "Conversa não encontrada.");
    const canReadCrm = hasTenantModule(entitlements, "crm");
    const { state: commercialCase, handoff, chatLeadId, inboxHandoff } = await readActiveCommercialHandoff({
      tenantId, chatId, membership, userId: user.uid, canReadCrm,
    });
    const caseView = commercialCase ? { caseId: commercialCase.caseId, version: commercialCase.version,
      owner: commercialCase.owner, humanOverride: commercialCase.humanOverride === true,
      workflow: commercialCase.workflow ? { state: commercialCase.workflow.state,
        caseVersion: commercialCase.workflow.caseVersion, sourceKind: commercialCase.workflow.sourceKind,
        sourceId: commercialCase.workflow.sourceId } : null } : null;
    const [noticeStatus, appointment] = await Promise.all([
      handoff ? getCommercialHandoffNoticeStatus({ tenantId, caseId: handoff.caseId, transferId: handoff.transferId }) : null,
      readHandoffAppointment(handoff, { tenantId, leadId: commercialCase?.crmBinding?.leadId,
        chatLeadId, membership, userId: user.uid, canReadCrm }),
    ]);
    const handoffView = handoff ? { ...handoff, noticeStatus,
      ...(handoff.appointmentRequest ? { appointmentRequest: { kind: handoff.appointmentRequest.kind, appointment } } : {}) } : null;
    return NextResponse.json({ ok: true, handoff: handoffView, inboxHandoff, commercialCase: caseView },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RouteAuthError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    }
    console.error("Erro ao carregar passagem comercial da conversa:", error);
    return NextResponse.json({ error: "Falha ao carregar a passagem do atendimento." }, { status: 500 });
  }
}

async function readHandoffAppointment(handoff: CommercialHandoffPacket | null, input: { tenantId: string;
  leadId?: string; chatLeadId: unknown; membership: Awaited<ReturnType<typeof assertTenantAccess>>;
  userId: string; canReadCrm: boolean }) {
  const target = handoff?.appointmentRequest?.target;
  if (!input.canReadCrm || !target || !validId(target.id) || !input.leadId || input.leadId !== input.chatLeadId) return null;
  const doc = await adminDb.collection("appointments").doc(target.id).get();
  const row = doc.data(), created = doc.createTime;
  if (!row || !created || target.generation !== `${created.seconds}:${created.nanoseconds}` ||
      row.tenantId !== input.tenantId || row.leadId !== input.leadId || row.commercialCaseId !== handoff?.caseId ||
      row.source !== "commercial_os" ||
      !canAccessAssignedCommercialRecord(input.membership, input.userId, row)) return null;
  return { id: doc.id, leadId: input.leadId, title: String(row.title || "Compromisso").slice(0, 180) };
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 &&
    value === value.trim() && !value.includes("/");
}

export async function POST(req: Request, context: { params: Promise<{ tenantId: string; chatId: string }> }) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await context.params;
    const membership = await assertTenantAccess(user.uid, tenantId);
    assertTenantCapability(membership, "respond_inbox");
    await Promise.all([assertTenantModule(tenantId, "inbox"), assertTenantModule(tenantId, "ai"),
      assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId })]);
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!validId(body?.caseId) || !validId(body.transferId) || typeof body.expectedVersion !== "number" ||
        !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) {
      return NextResponse.json({ error: "Atualize a conversa antes de devolver à IA." }, { status: 400 });
    }
    const [route, active] = await Promise.all([
      getConversationCaseRoute({ tenantId, chatId }), getActiveOperatingPlan({ tenantId }),
    ]);
    if (route?.activeCaseId !== body.caseId) throw new Error("handoff_conversation_conflict");
    const returnAgent = active && getOperatingPlanReturnAgent(active.plan);
    if (!active || !returnAgent) throw new Error("commercial_return_agent_unavailable");
    const result = await transferCommercialCase({ tenantId, caseId: route.activeCaseId,
      transferId: body.transferId, expectedVersion: body.expectedVersion, to: returnAgent,
      expectedPlan: { versionId: active.plan.versionId, revision: active.revision },
      reason: "A equipe devolveu a conversa à IA para continuar a partir da próxima mensagem.",
      returnFromHuman: { chatId, membership } });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ContactOptOutError) {
      return NextResponse.json({ error: "O contato está bloqueado para envios automáticos.", code: "contact_opt_out" }, { status: 409 });
    }
    if (error instanceof RouteAuthError || error instanceof TenantAccessError) {
      return NextResponse.json({ error: error.message, code: error.code },
        { status: error instanceof RouteAuthError ? error.status : 403 });
    }
    if (error instanceof Error) {
      const conflictMessages: Record<string, string> = {
        commercial_opportunity_unlinked: "Vincule uma oportunidade para devolver este atendimento à IA.",
        commercial_opportunity_binding_changed: "O vínculo com a oportunidade mudou. Confira a oportunidade da conversa antes de devolver à IA.",
        commercial_os_not_exclusive_executor: "Confira se a IA está ativa para esta empresa.",
        commercial_return_agent_unavailable: "Defina um agente que possa receber conversas no plano da empresa.",
        commercial_case_not_held_by_human: "O responsável pela conversa mudou. Atualize a conversa.",
        handoff_conversation_conflict: "A conversa mudou ou foi encerrada. Atualize a conversa.",
        stale_case_version: "A conversa mudou. Confira as mensagens antes de devolver à IA.",
        stale_transfer_plan: "O plano da empresa mudou. Atualize a conversa e tente novamente.",
        transfer_event_conflict: "Esta solicitação mudou. Atualize a conversa e tente novamente.",
        case_not_found: "Atualize a conversa para conferir o atendimento.",
      };
      if (error.message === "commercial_return_forbidden") {
        return NextResponse.json({ error: "Você não tem permissão para devolver esta conversa à IA." }, { status: 403 });
      }
      const message = conflictMessages[error.message];
      if (message) return NextResponse.json({ error: message }, { status: 409 });
    }
    console.error("Erro ao devolver atendimento à IA:", error);
    return NextResponse.json({ error: "Não foi possível confirmar a devolução à IA." }, { status: 500 });
  }
}
