import { createHash } from "node:crypto";

export type TenantChargeBillingType = "PIX" | "BOLETO" | "CREDIT_CARD";

export function canonicalProposalRevenueId(tenantId: string, budgetId: string) {
  return `budget_revenue_${createHash("sha256").update(JSON.stringify([tenantId, budgetId])).digest("hex")}`;
}

export function asaasCommercialApprovalId(reference: unknown) {
  if (typeof reference !== "string" || reference !== reference.trim()) return null;
  return /^altum:([a-f0-9]{32}|agent_review_[a-f0-9]{64})$/.exec(reference)?.[1] ?? null;
}

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export function normalizeChargeAmount(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : null;
}

export function sameChargeAmount(left: unknown, right: unknown) {
  return Math.round(Number(left) * 100) === Math.round(Number(right) * 100);
}

export function chargeExecutionAction(row: FirebaseFirestore.DocumentData | undefined, now = Date.now()) {
  if (row?.status === "approved") return "issue";
  if (row?.status === "execution_failed") return "reconcile";
  if (row?.status !== "executing") return null;
  const started = row.executionStartedAt?.toMillis?.() ?? row.updatedAt?.toMillis?.();
  if (Number.isFinite(started) && now - started < 300_000) return "wait";
  return row.executionPhase === "preparing" && row.executionAttemptId ? "issue" : "reconcile";
}

export function isChargeableProposal(budget: FirebaseFirestore.DocumentData | undefined,
  input: { tenantId: string; leadId: string; amount: number }) {
  return Boolean(budget && budget.tenantId === input.tenantId && budget.leadId === input.leadId &&
    budget.status === "Aprovado" && sameChargeAmount(budget.valorTotal, input.amount) &&
    budget.commercialNegotiation?.status !== "counterproposal_sent" && !budget.commercialNegotiation?.supersededByProposalId &&
    (budget.source !== "commercial_os" || budget.commercialOutcomeReviewId));
}

export function chargeSourceMatches(snapshot: FirebaseFirestore.DocumentSnapshot, generation: unknown) {
  if (!snapshot.exists) return false;
  if (generation == null) return true;
  const stamp = generation as FirebaseFirestore.Timestamp;
  return typeof stamp.isEqual === "function" && stamp.isEqual(snapshot.createTime!);
}

export function normalizeChargeBillingType(value: unknown): TenantChargeBillingType {
  const normalized = clean(value, 40).toUpperCase();
  if (normalized === "BOLETO" || normalized === "CREDIT_CARD") return normalized;
  return "PIX";
}

export function resolveChargeDueDate(value: unknown, now = new Date()) {
  const explicit = clean(value, 40);
  if (explicit) return explicit;
  return now.toISOString().split("T")[0];
}

export function resolveChargeMethodForAsaas(billingType: TenantChargeBillingType) {
  return billingType === "CREDIT_CARD" ? "UNDEFINED" : billingType;
}

export function resolveChargeDescription(input: {
  explicitDescription?: unknown;
  budgetTitle?: unknown;
  customerName?: unknown;
}) {
  const explicitDescription = clean(input.explicitDescription, 180);
  const budgetTitle = clean(input.budgetTitle, 180);
  const customerName = clean(input.customerName, 180);

  return explicitDescription || budgetTitle || `Cobranca ALTUM - ${customerName || "Cliente"}`;
}
