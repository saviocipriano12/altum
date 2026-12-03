import { FieldValue } from "firebase-admin/firestore";

export const commercialCaseWorkflowStates = ["new", "triage", "awaiting_specialist",
  "awaiting_customer", "awaiting_human", "awaiting_receipt", "executing", "resolved", "blocked"] as const;
export type CommercialCaseWorkflowState = typeof commercialCaseWorkflowStates[number];
export type CommercialCaseWorkflowSource = "event" | "ownership" | "task" | "action" |
  "receipt" | "decision" | "case_switch";
export type CommercialCaseWorkflow = {
  state: CommercialCaseWorkflowState;
  caseVersion: number;
  sourceKind: CommercialCaseWorkflowSource;
  sourceId: string;
  updatedAt: unknown;
};

function checkedSourceId(value: string): string {
  const clean = value.trim();
  if (!clean || clean.length > 500 || clean.includes("/")) throw new Error("invalid_workflow_source_id");
  return clean;
}

/** A replace-only projection. Its source document/event remains the durable evidence. */
export function commercialWorkflowPatch(input: {
  state: CommercialCaseWorkflowState;
  caseVersion: number;
  sourceKind: CommercialCaseWorkflowSource;
  sourceId: string;
}) {
  if (!commercialCaseWorkflowStates.includes(input.state) ||
      !Number.isSafeInteger(input.caseVersion) || input.caseVersion < 1) {
    throw new Error("invalid_case_workflow");
  }
  return { workflow: { state: input.state, caseVersion: input.caseVersion,
    sourceKind: input.sourceKind, sourceId: checkedSourceId(input.sourceId),
    updatedAt: FieldValue.serverTimestamp() } satisfies CommercialCaseWorkflow };
}
