import { NextResponse } from "next/server";
import { requireRequestUser, RouteAuthError } from "@/app/lib/server/route-auth";
import { reviewCommercialAction } from "@/lib/server/commercial-os/action-approval";
import { getCommercialAction } from "@/lib/server/commercial-os/action-store";
import { assertChatCommercialAccess } from "@/lib/server/commercial-access";
import { AppointmentChangeError } from "@/lib/server/crm/appointment-mutation";
import { getApprovalSource, getCommercialOperationInbox } from "@/lib/server/commercial-os/operation-inbox";
import { checkOfferFulfillmentAppointment, offerFulfillmentNoticeJobId, reviewOfferFulfillment }
  from "@/lib/server/commercial-os/offer-fulfillment-review";
import { runOfferFulfillmentNoticeJob } from "@/lib/server/commercial-os/offer-fulfillment-notice-job";
import { reviewProposalResponse } from "@/lib/server/commercial-os/proposal-response-review";
import { decideProposalOutcome, getProposalAcceptanceReceipt, getProposalOutcomeContext } from "@/lib/server/commercial-os/proposal-outcome-review";
import { decideProposalNegotiation } from "@/lib/server/commercial-os/proposal-negotiation-review";
import { decideProposalQuestion } from "@/lib/server/commercial-os/proposal-question-job";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";

function responseError(error: unknown) {
  if (error instanceof RouteAuthError || error instanceof AppointmentChangeError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof TenantAccessError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
  }
  if (error instanceof Error) {
    const fulfillmentErrors: Record<string, { status: number; message: string }> = {
      commercial_os_not_exclusive_executor: { status: 409, message: "O envio automático está suspenso. Abra a conversa para atender o cliente." },
      stale_action_activation: { status: 409, message: "A autorização deste envio perdeu a validade. Atualize a fila." },
      stale_action_review: { status: 409, message: "Esta pendência mudou. Confira a versão atual antes de decidir." },
      action_review_not_required: { status: 409, message: "Esta pendência já saiu da fila de revisão." },
      action_reviewer_unavailable: { status: 403, message: "Você não tem acesso para revisar esta pendência." },
      stale_operating_plan: { status: 409, message: "As regras de atendimento mudaram. Confira a fila atual." },
      approval_decision_conflict: { status: 409, message: "Uma decisão diferente já foi registrada com esta tentativa." },
      fulfillment_review_not_found: { status: 404, message: "A confirmação não foi encontrada." },
      stale_fulfillment_review: { status: 409, message: "Esta confirmação mudou. Atualize a fila antes de continuar." },
      fulfillment_review_lead_not_linked: { status: 409, message: "Vincule a conversa a um cliente antes de concluir esta etapa." },
      fulfillment_review_lead_changed: { status: 409, message: "O cliente vinculado mudou. Atualize a conversa." },
      fulfillment_review_offer_changed: { status: 409, message: "A oferta mudou e precisa ser consultada novamente." },
      fulfillment_review_reviewer_not_owner: { status: 403, message: "Esta confirmação pertence ao responsável pelo atendimento." },
      fulfillment_confirmation_kind_mismatch: { status: 400, message: "Os dados informados não correspondem à etapa." },
      invalid_appointment_range: { status: 400, message: "Informe início e fim válidos para o compromisso." },
      invalid_appointment_wall_time: { status: 400, message: "Informe uma data e um horário válidos." },
      ambiguous_appointment_wall_time: { status: 400, message: "Esse horário ocorre duas vezes no fuso da empresa. Escolha outro horário." },
      nonexistent_appointment_wall_time: { status: 400, message: "Esse horário é pulado no fuso da empresa. Escolha outro horário." },
      invalid_appointment_time_zone: { status: 409, message: "Confira o fuso horário nas configurações da empresa." },
      appointment_time_zone_changed: { status: 409, message: "O fuso horário da empresa mudou. Atualize a fila." },
      fulfillment_proposal_value_required: { status: 400, message: "Informe o valor da proposta." },
      fulfillment_proposal_value_out_of_source_range: { status: 400, message: "O valor está fora da faixa autorizada para esta oferta." },
      fulfillment_proposal_summary_required: { status: 400, message: "Revise e informe o resumo da proposta." },
      fulfillment_proposal_validity_invalid: { status: 400, message: "Informe uma validade válida para a proposta." },
      proposal_response_not_found: { status: 404, message: "A resposta à proposta não foi encontrada." },
      stale_proposal_response_review: { status: 409, message: "Esta resposta mudou. Atualize a fila antes de revisar." },
      stale_proposal_response_source: { status: 409, message: "A proposta ou a conversa mudou. Confira antes de continuar." },
      proposal_response_already_reviewed: { status: 409, message: "Esta resposta já foi revisada por outra pessoa." },
      proposal_response_not_reviewable: { status: 409, message: "Esta resposta não está disponível para revisão." },
      proposal_response_reviewer_not_assigned: { status: 403, message: "Esta conversa pertence a outra pessoa da equipe." },
      proposal_response_review_reason_required: { status: 400, message: "Informe o motivo da revisão." },
      proposal_outcome_not_found: { status: 404, message: "A decisão comercial não foi encontrada." },
      stale_proposal_outcome_review: { status: 409, message: "Esta decisão mudou. Atualize a fila." },
      invalid_proposal_outcome_review: { status: 400, message: "Decisão da proposta inválida." },
      stale_proposal_outcome_source: { status: 409, message: "A proposta ou a resposta mudou. Confira antes de decidir." },
      proposal_outcome_already_decided: { status: 409, message: "Esta decisão comercial já foi registrada." },
      proposal_outcome_not_reviewable: { status: 409, message: "Esta decisão não está disponível para revisão." },
      proposal_outcome_reviewer_not_assigned: { status: 403, message: "Esta proposta pertence a outra pessoa da equipe." },
      proposal_outcome_reason_required: { status: 400, message: "Informe o motivo da decisão comercial." },
      proposal_negotiation_not_found: { status: 404, message: "A negociação não foi encontrada." },
      stale_proposal_negotiation_review: { status: 409, message: "Esta negociação mudou. Atualize a fila." },
      stale_proposal_negotiation_source: { status: 409, message: "A proposta ou a conversa mudou. Confira antes de preparar outra versão." },
      proposal_negotiation_already_decided: { status: 409, message: "Esta negociação já foi tratada." },
      proposal_negotiation_not_reviewable: { status: 409, message: "Esta negociação não está disponível para revisão." },
      proposal_negotiation_reviewer_not_assigned: { status: 403, message: "Esta negociação pertence a outra pessoa da equipe." },
      proposal_negotiation_reason_required: { status: 400, message: "Informe o motivo da contraproposta." },
      proposal_negotiation_value_invalid: { status: 400, message: "Informe um valor válido para a contraproposta." },
      proposal_negotiation_validity_invalid: { status: 400, message: "Informe uma validade válida." },
      proposal_negotiation_summary_required: { status: 400, message: "Informe o escopo revisado da contraproposta." },
      proposal_negotiation_terms_unchanged: { status: 400, message: "Altere ao menos valor, validade ou escopo para criar outra versão." },
      proposal_question_not_found: { status: 404, message: "A pergunta não foi encontrada." },
      stale_proposal_question_review: { status: 409, message: "A conversa ou a revisão mudou. Confira as últimas mensagens antes de responder." },
      proposal_question_reviewer_not_owner: { status: 403, message: "A pessoa responsável pela conversa pode concluir esta revisão." },
      invalid_proposal_question_review: { status: 400, message: "Revisão da pergunta inválida." },
    };
    const known = fulfillmentErrors[error.message];
    if (known) return NextResponse.json({ error: known.message, code: error.message }, { status: known.status });
    if ("status" in error && typeof error.status === "number" && "code" in error &&
        typeof error.code === "string" && error.status >= 400 && error.status < 500) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
  }
  console.error("Erro na fila operacional comercial:", error);
  return NextResponse.json({ error: "Não foi possível atualizar a fila operacional." }, { status: 500 });
}

export async function GET(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const actor = await requireRequestUser(req), { tenantId } = await context.params;
    const membership = await assertTenantAccess(actor.uid, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantCapability(membership, "respond_inbox");
    const url = new URL(req.url), parsedLimit = Number(url.searchParams.get("limit") || 80);
    const outcomeReviewId = url.searchParams.get("outcomeReviewId");
    const decisionId = url.searchParams.get("receiptDecisionId");
    if (decisionId !== null) {
      const receipt = await getProposalAcceptanceReceipt({ tenantId, outcomeReviewId: outcomeReviewId || "", decisionId, actorId: actor.uid });
      return NextResponse.json({ ok: true, receipt }, { headers: { "Cache-Control": "no-store" } });
    }
    const [inbox, outcome] = await Promise.all([
      getCommercialOperationInbox({ tenantId, limit: parsedLimit, viewer: membership }),
      outcomeReviewId ? getProposalOutcomeContext({ tenantId, outcomeReviewId,
        expectedRevision: url.searchParams.get("outcomeRevision") || "", actorId: actor.uid })
        .then(outcomeContext => ({ outcomeContext }), async error => ({ outcomeError: (await responseError(error).json()).error })) : null,
    ]);
    const reviewCaseId = url.searchParams.get("reviewCaseId");
    const reviewActionId = url.searchParams.get("reviewActionId");
    let reviewedAction: { decision: "approved" | "rejected"; reviewerName?: string } | undefined;
    let actionSource: Awaited<ReturnType<typeof getApprovalSource>>;
    if (reviewCaseId && reviewActionId && ![reviewCaseId, reviewActionId].some(id => id.length > 240 || id.includes("/"))) {
      const action = await getCommercialAction({ tenantId, caseId: reviewCaseId, actionId: reviewActionId });
      if (action?.chatId) {
        await assertChatCommercialAccess({ membership, userId: actor.uid, tenantId, chatId: action.chatId });
        if (action.approvalStatus) {
          reviewedAction = { decision: action.approvalStatus, reviewerName: action.reviewedByName };
        } else {
          actionSource = await getApprovalSource(action);
        }
      }
    }
    return NextResponse.json({ ok: true, ...inbox, reviewedAction, actionSource, ...outcome }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return responseError(error); }
}

export async function POST(req: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const actor = await requireRequestUser(req), { tenantId } = await context.params;
    const membership = await assertTenantAccess(actor.uid, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantCapability(membership, "respond_inbox");
    const body = await req.json() as { operation?: unknown; caseId?: unknown; actionId?: unknown;
      taskId?: unknown; expectedRevision?: unknown; confirmation?: unknown;
      responseId?: unknown; outcomeReviewId?: unknown; answerReviewId?: unknown; classification?: unknown;
      negotiationReviewId?: unknown; totalValue?: unknown; validUntil?: unknown; summary?: unknown;
      decisionId?: unknown; decision?: unknown; reason?: unknown };
    if (body.operation === "review_proposal_question") {
      if (typeof body.answerReviewId !== "string" || typeof body.expectedRevision !== "string" ||
          typeof body.decisionId !== "string" || (body.decision !== "send" && body.decision !== "resolve")) {
        return responseError(new Error("invalid_proposal_question_review"));
      }
      const result = await decideProposalQuestion({ tenantId, answerReviewId: body.answerReviewId,
        expectedRevision: body.expectedRevision, decisionId: body.decisionId,
        decision: body.decision, actorId: actor.uid });
      return NextResponse.json({ ok: true, ...result });
    }
    if (body.operation === "review_proposal_negotiation") {
      if (typeof body.negotiationReviewId !== "string" || typeof body.expectedRevision !== "string" ||
          typeof body.decisionId !== "string" || !["create_draft", "dismiss"].includes(String(body.decision)) ||
          typeof body.reason !== "string") {
        return NextResponse.json({ error: "Decisão de negociação inválida.",
          code: "invalid_proposal_negotiation_review" }, { status: 400 });
      }
      const result = await decideProposalNegotiation({ tenantId,
        negotiationReviewId: body.negotiationReviewId, expectedRevision: body.expectedRevision,
        decisionId: body.decisionId, decision: body.decision as "create_draft" | "dismiss",
        reason: body.reason, totalValue: body.totalValue, validUntil: body.validUntil,
        summary: body.summary, actorId: actor.uid, actorName: actor.name || actor.email || actor.uid });
      return NextResponse.json({ ok: true, ...result });
    }
    if (body.operation === "review_proposal_outcome") {
      if (typeof body.outcomeReviewId !== "string" || typeof body.expectedRevision !== "string" ||
          typeof body.decisionId !== "string" || !["confirm", "dismiss"].includes(String(body.decision)) ||
          typeof body.reason !== "string") {
        return NextResponse.json({ error: "Decisão comercial inválida.",
          code: "invalid_proposal_outcome_review" }, { status: 400 });
      }
      const result = await decideProposalOutcome({ tenantId, outcomeReviewId: body.outcomeReviewId,
        expectedRevision: body.expectedRevision, decisionId: body.decisionId,
        decision: body.decision as "confirm" | "dismiss", reason: body.reason,
        actorId: actor.uid, actorName: actor.name || actor.email || actor.uid, membership });
      return NextResponse.json({ ok: true, ...result });
    }
    if (body.operation === "review_proposal_response") {
      if (typeof body.responseId !== "string" || typeof body.expectedRevision !== "string" ||
          typeof body.decisionId !== "string" || typeof body.classification !== "string" ||
          !["accept", "decline", "question", "negotiate", "unrelated", "unclear"]
            .includes(body.classification) || typeof body.reason !== "string") {
        return NextResponse.json({ error: "Revisão da resposta inválida.",
          code: "invalid_proposal_response_review" }, { status: 400 });
      }
      const result = await reviewProposalResponse({ tenantId, responseId: body.responseId,
        reviewId: body.decisionId, expectedRevision: body.expectedRevision, reviewerId: actor.uid,
        reviewerName: actor.name || actor.email || actor.uid,
        classification: body.classification as "accept" | "decline" | "question" | "negotiate" | "unrelated" | "unclear",
        reason: body.reason });
      return NextResponse.json({ ok: true, ...result });
    }
    if (body.operation === "check_fulfillment_appointment") {
      const confirmation = body.confirmation as { kind?: unknown; startAt?: unknown; endAt?: unknown; timeZone?: unknown } | null;
      if (typeof body.caseId !== "string" || typeof body.taskId !== "string" ||
          typeof body.expectedRevision !== "string" || confirmation?.kind !== "appointment" ||
          typeof confirmation.startAt !== "string" || typeof confirmation.endAt !== "string" ||
          typeof confirmation.timeZone !== "string") {
        return NextResponse.json({ error: "Informe início, fim e fuso para consultar a agenda.",
          code: "invalid_appointment_range" }, { status: 400 });
      }
      const result = await checkOfferFulfillmentAppointment({ tenantId, caseId: body.caseId, taskId: body.taskId,
        expectedRevision: body.expectedRevision, reviewerId: actor.uid,
        confirmation: { kind: "appointment", startAt: confirmation.startAt, endAt: confirmation.endAt,
          timeZone: confirmation.timeZone } });
      return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.operation === "review_fulfillment") {
      if (typeof body.caseId !== "string" || typeof body.taskId !== "string" ||
          typeof body.expectedRevision !== "string" || !["confirm", "reject"].includes(String(body.decision)) ||
          typeof body.reason !== "string" || body.confirmation !== undefined &&
            (!body.confirmation || typeof body.confirmation !== "object" || Array.isArray(body.confirmation))) {
        return NextResponse.json({ error: "Confirmação inválida.", code: "invalid_fulfillment_review" }, { status: 400 });
      }
      const result = await reviewOfferFulfillment({ tenantId, caseId: body.caseId, taskId: body.taskId,
        expectedRevision: body.expectedRevision, reviewerId: actor.uid,
        reviewerName: actor.name || actor.email || actor.uid,
        decision: body.decision as "confirm" | "reject", reason: body.reason,
        ...(body.confirmation ? { confirmation: body.confirmation as never } : {}) });
      const notice = result.status === "applied" && body.decision === "confirm"
        ? await runOfferFulfillmentNoticeJob({ jobId: offerFulfillmentNoticeJobId({ tenantId,
          caseId: body.caseId, taskId: body.taskId }) }) : null;
      return NextResponse.json({ ok: true, ...result, ...(notice ? { notice } : {}) });
    }
    if (body.operation !== "review_action" || typeof body.caseId !== "string" ||
        typeof body.actionId !== "string" || typeof body.decisionId !== "string" ||
        (body.expectedRevision !== undefined && (typeof body.expectedRevision !== "string" || !/^\d+:\d{1,9}$/.test(body.expectedRevision))) ||
        !["approved", "rejected"].includes(String(body.decision)) || typeof body.reason !== "string") {
      return NextResponse.json({ error: "Revisão inválida.", code: "invalid_operation_review" }, { status: 400 });
    }
    const action = await getCommercialAction({ tenantId, caseId: body.caseId, actionId: body.actionId });
    if (!action?.chatId) return NextResponse.json({ error: "A ação não tem uma conversa disponível." }, { status: 404 });
    await assertChatCommercialAccess({ membership, userId: actor.uid, tenantId, chatId: action.chatId });
    const result = await reviewCommercialAction({ tenantId, caseId: body.caseId, actionId: body.actionId,
      decisionId: body.decisionId, reviewerId: actor.uid,
      reviewerName: actor.name, expectedRevision: typeof body.expectedRevision === "string" ? body.expectedRevision : undefined,
      decision: body.decision as "approved" | "rejected", reason: body.reason });
    if (result.status === "already_reviewed") {
      return NextResponse.json({ error: "A decisão desta pendência já foi registrada.", code: "action_already_reviewed", ...result }, { status: 409 });
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (error) { return responseError(error); }
}
