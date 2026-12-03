import type { CaseContextEvent, CommercialCaseContext } from "./case-context";

/** Keep earlier messages and late outbound projections in history without treating them as new work. */
export function canProcessAfterAgentReturn(context: CommercialCaseContext, event: CaseContextEvent): boolean {
  return !event.lateProjection && (context.agentReturnVersion === undefined ||
    event.version > context.agentReturnVersion && event.requiresHumanReview !== true);
}
