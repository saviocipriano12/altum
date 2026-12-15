import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { assertChatCommercialAccess } from "@/lib/server/commercial-access";
import { getConversationCaseRoute, getOpportunitySwitchHandler, switchConversationOpportunity } from "@/lib/server/commercial-os/case-routing";
import { getCommercialCase } from "@/lib/server/commercial-os/case-store";
import { listContactOpportunities, listUnlinkedConversationOpportunities, OpportunityError } from "@/lib/server/crm/opportunities";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

type Context = { params: Promise<{ tenantId: string; chatId: string }> };

function validId(value: unknown, size = 180): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= size && value === value.trim() &&
    !value.includes("/") && value !== "." && value !== "..";
}

function validVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

const conflicts: Record<string, string> = {
  stale_route_version: "A oportunidade vinculada mudou. Confira o atendimento antes de tentar novamente.",
  stale_case_version: "O atendimento mudou. Confira a conversa antes de tentar novamente.",
  opportunity_chat_unavailable: "A troca de oportunidade está indisponível nesta conversa.",
  opportunity_requires_takeover: "Assuma esta conversa antes de trocar a oportunidade.",
  opportunity_send_in_progress: "Há um envio em andamento. Aguarde antes de trocar a oportunidade.",
  opportunity_case_conflict: "O vínculo com a oportunidade precisa de revisão.",
  opportunity_record_replaced: "O registro da oportunidade mudou. Revise o vínculo com o cliente.",
  case_already_active: "Esta oportunidade já está vinculada à conversa.",
  switch_id_conflict: "A troca foi atualizada. Confira a conversa antes de tentar novamente.",
};

function errorResponse(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof OpportunityError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
  }
  if (error instanceof Error && Object.hasOwn(conflicts, error.message)) {
    return NextResponse.json({ error: conflicts[error.message], code: error.message }, { status: 409 });
  }
  console.error("Falha ao gerenciar a oportunidade da conversa", error);
  return NextResponse.json({ error: "Não foi possível confirmar a oportunidade desta conversa." }, { status: 500 });
}

export async function GET(req: Request, { params }: Context) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await params;
    if (!validId(tenantId, 140) || !validId(chatId)) throw new OpportunityError(400, "invalid_opportunity_context", "Conversa inválida.");
    const membership = await assertTenantAccess(user.uid, tenantId);
    assertTenantCapability(membership, "respond_inbox");
    assertTenantCapability(membership, "edit_leads");
    const [chat, route] = await Promise.all([
      assertChatCommercialAccess({ membership, userId: user.uid, tenantId, chatId }),
      getConversationCaseRoute({ tenantId, chatId }),
      assertTenantModule(tenantId, "inbox"),
      assertTenantModule(tenantId, "crm"),
    ]);
    const linkedLeadId = validId(chat.leadId) ? chat.leadId : null;
    const isUnlinked = chat.leadId === null && chat.opportunityUnlinked === true && validId(route?.unlinkedContactId, 220);
    if (!route || !(linkedLeadId || isUnlinked) || chat.isGroup === true || chat.groupJid ||
        chat.status === "resolved" || chat.status === "archived") throw new Error("opportunity_chat_unavailable");
    const commercialCase = await getCommercialCase({ tenantId, caseId: route.activeCaseId });
    const handler = commercialCase && getOpportunitySwitchHandler(chat, commercialCase, user.uid, membership);
    if (!commercialCase || !handler) {
      throw new Error("opportunity_requires_takeover");
    }
    const activeLeadId = commercialCase.crmBinding?.leadId || linkedLeadId;
    const sourceListing = activeLeadId && !isUnlinked
      ? await listContactOpportunities({ tenantId, sourceLeadId: activeLeadId, userId: user.uid, userName: user.name }) : null;
    const items = route.unlinkedContactId && isUnlinked
      ? await listUnlinkedConversationOpportunities({ tenantId, userId: user.uid }, route.unlinkedContactId)
      : sourceListing?.items || [];
    return NextResponse.json({ current: { expectedLeadId: linkedLeadId, expectedRouteVersion: route.version,
      expectedCaseVersion: commercialCase.version, sourceLeadId: activeLeadId, sourceRevision: sourceListing?.sourceRevision || null, ownerUserId: handler }, options: items.filter(item => item.id !== activeLeadId)
      .map(({ id, title }) => ({ id, title })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request, { params }: Context) {
  try {
    const user = await requireRequestUser(req);
    const { tenantId, chatId } = await params;
    const body = await req.json().catch(() => null);
    const createTitle = typeof body?.createTitle === "string" ? body.createTitle.trim() : undefined;
    if (!validId(tenantId, 140) || !validId(chatId) || !validId(body?.switchId) ||
        (body.expectedLeadId !== null && !validId(body.expectedLeadId)) || (body.targetLeadId !== null && !validId(body.targetLeadId)) ||
        !validVersion(body.expectedRouteVersion) || !validVersion(body.expectedCaseVersion) ||
        (body.createTitle !== undefined && (!createTitle || createTitle.length > 180))) {
      return NextResponse.json({ error: "Confira a oportunidade selecionada e tente novamente." }, { status: 400 });
    }
    const result = await switchConversationOpportunity({ tenantId, chatId, userId: user.uid, userName: user.name,
      switchId: body.switchId, targetLeadId: body.targetLeadId, expectedLeadId: body.expectedLeadId,
      expectedRouteVersion: body.expectedRouteVersion, expectedCaseVersion: body.expectedCaseVersion, createTitle });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
