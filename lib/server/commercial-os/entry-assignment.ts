import { getCommercialCaseContext } from "./case-context";
import { getCommercialCase, transferCommercialCase, type CaseOwner } from "./case-store";
import { getActiveOperatingPlan } from "./operating-plan";

/** Assigns the first unanswered customer message exactly as the active company plan specifies. */
export async function ensureCommercialEntryAssignment(input: {
  tenantId: string; caseId: string; roleId: string;
}): Promise<{ status: "assigned" | "already_assigned" | "unconfigured" | "no_unanswered_message" | "human_override";
  owner: CaseOwner | null }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [context, activePlan] = await Promise.all([
      getCommercialCaseContext(input), getActiveOperatingPlan({ tenantId: input.tenantId }),
    ]);
    if (!context.active) throw new Error("entry_case_inactive");
    const current = await getCommercialCase(input);
    if (current?.humanOverride && !context.owner) return { status: "human_override", owner: null };
    if (context.owner) return { status: "already_assigned", owner: context.owner };
    const entry = activePlan?.plan.entryAssignment;
    if (!entry || entry.roleId !== input.roleId) return { status: "unconfigured", owner: null };
    const role = activePlan.plan.roles.find((item) => item.roleId === entry.roleId);
    if (!role?.assignees.some((person) => person.kind === entry.assignee.kind &&
        person.id === entry.assignee.id)) throw new Error("entry_assignment_not_in_active_plan");
    const latest = [...context.events].reverse().find((event) => event.message !== null);
    if (latest?.kind !== "customer_message") return { status: "no_unanswered_message", owner: null };
    try {
      await transferCommercialCase({ tenantId: input.tenantId, caseId: input.caseId,
        transferId: `entry:${activePlan.plan.versionId}:${latest.sourceId}`,
        expectedVersion: context.version, to: entry.assignee,
        reason: "Atribuição inicial definida no plano operacional",
        assignHumanEntry: entry.assignee.kind === "human",
        expectedPlan: { versionId: activePlan.plan.versionId, revision: activePlan.revision } });
      const current = await getCommercialCase(input);
      if (current?.owner?.kind !== entry.assignee.kind || current.owner.id !== entry.assignee.id) {
        throw new Error("entry_assignment_superseded");
      }
      return { status: "assigned", owner: entry.assignee };
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "stale_case_version") throw error;
    }
  }
  throw new Error("entry_assignment_concurrent_changes");
}
