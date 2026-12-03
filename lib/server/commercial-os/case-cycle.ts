import { getCommercialAction } from "./action-store";
import { getCommercialCaseContext } from "./case-context";
import { canProcessAfterAgentReturn } from "./case-event-execution";
import { runPendingCatalogTask } from "./catalog-worker";
import { coordinateCommercialCase } from "./coordinator";
import { selectCommercialDecision } from "./decision-model";
import { executeCommercialMediaAction } from "./media-executor";
import { executeCommercialTextAction } from "./text-executor";
import { ensureCommercialEntryAssignment } from "./entry-assignment";
import { extractCurrentIntakeMemory } from "./intake-memory";
import { runPendingKnowledgeTask } from "./knowledge-specialist";
import { runPendingOfferTask } from "./offer-specialist";
import { runPendingOfferFulfillmentTask } from "./offer-fulfillment-specialist";
import { hasCertifiedCommercialOsExecution } from "./activation-readiness";
import { routeActiveProposalResponse } from "./proposal-response-specialist";
import { deliverRemainingCatalogPhotos } from "./catalog-photo-delivery";

type Target = { tenantId: string; caseId: string; roleId: string; expectedActivationCertificateId?: string;
  catalogPhotoPredecessorId?: string };
type Dependencies = {
  selectModel?: typeof selectCommercialDecision;
  runCatalogTask?: typeof runPendingCatalogTask;
  runKnowledgeTask?: typeof runPendingKnowledgeTask;
  runOfferTask?: typeof runPendingOfferTask;
  runOfferFulfillmentTask?: typeof runPendingOfferFulfillmentTask;
  sendText?: typeof executeCommercialTextAction;
  sendMedia?: typeof executeCommercialMediaAction;
  extractMemory?: typeof extractCurrentIntakeMemory;
  routeProposalResponse?: typeof routeActiveProposalResponse;
};

/** A bounded, explicitly gated pass. A caller can schedule another pass when new work arrives. */
export async function runCommercialCaseCycle(input: Target, dependencies: Dependencies = {}) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") {
    throw new Error("commercial_os_execution_disabled");
  }
  if (!await hasCertifiedCommercialOsExecution(input.tenantId, undefined, input.expectedActivationCertificateId)) {
    throw new Error("commercial_os_not_exclusive_executor");
  }
  const proposalResponse = await (dependencies.routeProposalResponse ?? routeActiveProposalResponse)(input);
  if (proposalResponse.status === "needs_review") return { status: "proposal_response_needs_review" as const,
    responseId: proposalResponse.responseId, classification: proposalResponse.classification };
  if (proposalResponse.status === "needs_attention") return { status: "proposal_response_needs_attention" as const,
    responseId: proposalResponse.responseId, classification: proposalResponse.classification };
  if (proposalResponse.status === "processing") return { status: "waiting" as const,
    resultId: proposalResponse.responseId };
  if (proposalResponse.status === "handled") return { status: "awaiting_human" as const };
  const assignment = await ensureCommercialEntryAssignment(input);
  if (assignment.status === "unconfigured") return { status: "entry_assignment_unconfigured" as const };
  if (assignment.status === "human_override") return { status: "awaiting_human" as const };
  if (assignment.status === "no_unanswered_message") return { status: "idle" as const };
  if (assignment.owner?.kind === "human") return { status: "awaiting_human" as const };
  const context = await getCommercialCaseContext(input);
  if (!context.active || context.owner?.kind !== "agent") throw new Error("commercial_case_not_agent_owned");
  if (input.catalogPhotoPredecessorId) {
    return deliverRemainingCatalogPhotos(input, input.catalogPhotoPredecessorId, dependencies.sendMedia);
  }

  for (let step = 0; step < 3; step++) {
    const live = await getCommercialCaseContext(input);
    if (!live.active || live.owner?.kind !== "agent" || live.owner.id !== context.owner.id) {
      throw new Error("commercial_case_ownership_changed");
    }
    if (live.agentReturnVersion !== undefined &&
        !live.events.some((event) => event.kind === "customer_message" && canProcessAfterAgentReturn(live, event))) {
      return { status: "idle" as const };
    }
    const latestWork = [...live.events].reverse().find((event) => canProcessAfterAgentReturn(live, event) &&
      (event.message !== null || event.kind === "specialist_result"));
    if (!latestWork || !["customer_message", "specialist_result"].includes(latestWork.kind)) {
      return { status: "idle" as const };
    }
    if (latestWork.requiresHumanReview) return { status: "awaiting_human" as const };
    if (latestWork.kind === "customer_message") {
      const memory = await (dependencies.extractMemory ?? extractCurrentIntakeMemory)(input);
      if (memory.status === "stale") return { status: "idle" as const };
    }
    const coordinated = await coordinateCommercialCase(input, dependencies.selectModel ?? selectCommercialDecision);
    const decision = coordinated.decision;
    if (decision.outcome === "wait") return { status: "waiting" as const, resultId: coordinated.application.resultId };
    if (decision.outcome === "request_specialist" || decision.outcome === "request_purchase_link" ||
        decision.outcome === "request_catalog_alternatives") {
      if (decision.roleId === "knowledge") {
        await (dependencies.runKnowledgeTask ?? runPendingKnowledgeTask)({ tenantId: input.tenantId,
          caseId: input.caseId, taskId: coordinated.application.resultId });
        continue;
      }
      if (decision.roleId === "offers") {
        await (dependencies.runOfferTask ?? runPendingOfferTask)({ tenantId: input.tenantId,
          caseId: input.caseId, taskId: coordinated.application.resultId });
        continue;
      }
      if (decision.outcome === "request_specialist" &&
          ["offer_appointment", "offer_proposal"].includes(decision.taskKind || "")) {
        await (dependencies.runOfferFulfillmentTask ?? runPendingOfferFulfillmentTask)({
          tenantId: input.tenantId, caseId: input.caseId, taskId: coordinated.application.resultId });
        continue;
      }
      if (decision.roleId !== "catalog") return { status: "specialist_requires_worker" as const,
        roleId: decision.roleId, taskId: coordinated.application.resultId };
      await (dependencies.runCatalogTask ?? runPendingCatalogTask)({ tenantId: input.tenantId,
        caseId: input.caseId, taskId: coordinated.application.resultId });
      continue;
    }
    const target = { tenantId: input.tenantId, caseId: input.caseId,
      actionId: coordinated.application.resultId };
    const action = await getCommercialAction(target);
    if (!action) {
      // Decisions completed by older releases may already point to a transfer event.
      if (decision.outcome === "handoff" && coordinated.application.status === "duplicate") {
        return { status: "awaiting_human" as const };
      }
      throw new Error("commercial_decision_action_missing");
    }
    if (action.status !== "proposed") return { status: "already_processed" as const,
      actionId: action.actionId, actionStatus: action.status };
    if (action.authority === "propose" && action.approvalStatus !== "approved") {
      return { status: "awaiting_approval" as const, actionId: action.actionId };
    }
    const sent = action.kind === "send_media"
      ? await (dependencies.sendMedia ?? executeCommercialMediaAction)(target)
      : await (dependencies.sendText ?? executeCommercialTextAction)(target);
    if (sent.status === "accepted" && action.catalogMediaProof?.source === "shopify_variant_media" &&
        action.catalogMediaProof.series?.remainingMediaIds.length) {
      const next = await deliverRemainingCatalogPhotos(input, action.actionId, dependencies.sendMedia);
      if (next.status !== "idle") return next;
    }
    return { status: "action_processed" as const, actionId: action.actionId, sendStatus: sent.status };
  }
  return { status: "work_limit_reached" as const };
}
