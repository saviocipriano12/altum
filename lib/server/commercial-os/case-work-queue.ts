import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getCommercialCaseContext } from "./case-context";
import { runCommercialCaseCycle } from "./case-cycle";
import { getActiveOperatingPlan } from "./operating-plan";
import { actionMatchesCommercialOsActivation, commercialOsActivationRefs,
  isCertifiedCommercialOsExecution } from "./activation-readiness";
import { operatingPlanRefs } from "./operating-plan";
import { catalogPhotoPredecessor } from "./catalog-photo-series";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: string, field: string): string {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function workError(error: unknown): { code: string; retryable: boolean } {
  const item = error as { message?: unknown; name?: unknown; code?: unknown } | null;
  const message = typeof item?.message === "string" ? item.message : "";
  const name = typeof item?.name === "string" ? item.name : "";
  const http = /^commercial_(decision|memory)_model_http_(\d{3})/.exec(message);
  if (http) {
    const status = Number(http[2]);
    return { code: `commercial_${http[1]}_model_http_${status}`,
      retryable: status === 408 || status === 429 || status >= 500 };
  }
  const proposalHttp = /^proposal_response_model_http_(\d{3})/.exec(message);
  if (proposalHttp) {
    const status = Number(proposalHttp[1]);
    return { code: `proposal_response_model_http_${status}`,
      retryable: status === 408 || status === 429 || status >= 500 };
  }
  if (["AbortError", "TimeoutError"].includes(name)) {
    return { code: "commercial_model_timeout", retryable: true };
  }
  if ([4, 8, 10, 13, 14].includes(Number(item?.code))) {
    return { code: `commercial_storage_transient_${item?.code}`, retryable: true };
  }
  if (typeof item?.code === "string" &&
      ["DEADLINE_EXCEEDED", "RESOURCE_EXHAUSTED", "ABORTED", "INTERNAL", "UNAVAILABLE"].includes(item.code)) {
    return { code: `commercial_storage_transient_${item.code.toLowerCase()}`, retryable: true };
  }
  if (message === "fetch failed") return { code: "commercial_model_network_error", retryable: true };
  if (message === "proposal_response_context_changed") return { code: message, retryable: true };
  if (/^[a-z][a-z0-9_]{2,100}$/.test(message)) return { code: message, retryable: false };
  return { code: "commercial_work_error", retryable: false };
}

export function commercialCaseWorkRef(input: { tenantId: string; caseId: string }) {
  return adminDb.collection("commercial_os_case_work_v1")
    .doc(digest(id(input.tenantId, "tenant_id"), id(input.caseId, "case_id")));
}

export async function claimCommercialCaseWork(input: { tenantId: string; caseId: string;
  leaseMs?: number; nowMs?: number }) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") {
    throw new Error("commercial_os_execution_disabled");
  }
  const nowMs = input.nowMs ?? Date.now(), leaseMs = input.leaseMs ?? 5 * 60_000;
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(leaseMs) ||
      leaseMs < 30_000 || leaseMs > 15 * 60_000) throw new Error("invalid_work_lease");
  const ref = commercialCaseWorkRef(input), token = randomUUID();
  const planHeadRef = operatingPlanRefs(adminDb, input.tenantId).headRef;
  const activationHeadRef = commercialOsActivationRefs(adminDb, input.tenantId).headRef;
  return adminDb.runTransaction(async (tx) => {
    const [snapshot, settings, planHead, activation] = await Promise.all([
      tx.get(ref), tx.get(adminDb.collection("tenant_settings").doc(input.tenantId)),
      tx.get(planHeadRef), tx.get(activationHeadRef),
    ]);
    const work = snapshot.data(), data = settings.data();
    if (!work || work.tenantId !== input.tenantId || work.caseId !== input.caseId ||
        !Number.isSafeInteger(work.revision) || work.revision < 1) throw new Error("case_work_not_found");
    if (!isCertifiedCommercialOsExecution({ settings: data, planHead: planHead.data(),
      activation: activation.data() }) || work.requiresHumanReview === true || !actionMatchesCommercialOsActivation(work, activation.data())) {
      throw new Error("commercial_os_not_exclusive_executor");
    }
    if (work.status !== "pending" &&
        !(work.status === "retry" && Number(work.nextAttemptAtMs) <= nowMs) &&
        !(work.status === "processing" && Number(work.leaseUntilMs) <= nowMs)) {
      throw new Error("case_work_not_claimable");
    }
    tx.update(ref, { status: "processing", leaseToken: token, leaseUntilMs: nowMs + leaseMs,
      claimedRevision: work.revision, attempts: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp() });
    return { token, revision: work.revision, attempts: Number(work.attempts || 0) + 1,
      latestSourceId: String(work.latestSourceId), activationCertificateId: activation.data()?.certificateId as string };
  });
}

export async function finishCommercialCaseWork(input: { tenantId: string; caseId: string;
  token: string; revision: number; outcome: "completed" | "needs_attention" | "retry";
  reason: string; nextAttemptAtMs?: number }) {
  if (input.outcome === "retry" && (!Number.isSafeInteger(input.nextAttemptAtMs) ||
      input.nextAttemptAtMs! <= Date.now())) throw new Error("invalid_next_work_attempt");
  const ref = commercialCaseWorkRef(input);
  const activationRef = commercialOsActivationRefs(adminDb, input.tenantId).headRef;
  return adminDb.runTransaction(async (tx) => {
    const [snapshot, activationSnapshot] = await Promise.all([tx.get(ref), tx.get(activationRef)]);
    const work = snapshot.data(), activation = activationSnapshot.data();
    if (!work || work.tenantId !== input.tenantId || work.caseId !== input.caseId ||
        work.status !== "processing" || work.leaseToken !== input.token ||
        work.claimedRevision !== input.revision) throw new Error("case_work_lease_lost");
    const newerMessage = work.revision > input.revision;
    const suspended = work.requiresHumanReview === true || activation?.status === "suspended" || !actionMatchesCommercialOsActivation(work, activation);
    const status = suspended ? "needs_attention" as const : newerMessage ? "pending" as const : input.outcome;
    tx.update(ref, { status,
      leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(),
      claimedRevision: FieldValue.delete(), lastOutcome: suspended ? "commercial_os_suspended" : input.reason.slice(0, 160),
      nextAttemptAtMs: status !== "retry"
        ? FieldValue.delete() : input.nextAttemptAtMs,
      updatedAt: FieldValue.serverTimestamp() });
    return { status };
  });
}

async function roleForCase(input: { tenantId: string; caseId: string }): Promise<string> {
  const [plan, context] = await Promise.all([
    getActiveOperatingPlan({ tenantId: input.tenantId }), getCommercialCaseContext(input),
  ]);
  if (!plan) throw new Error("commercial_plan_not_active");
  if (!context.owner) {
    if (!plan.plan.entryAssignment) throw new Error("entry_assignment_unconfigured");
    return plan.plan.entryAssignment.roleId;
  }
  const roles = plan.plan.roles.filter((role) => role.assignees.some((person) =>
    person.kind === context.owner?.kind && person.id === context.owner.id));
  if (roles.length === 1) return roles[0].roleId;
  const entry = plan.plan.entryAssignment;
  if (entry && entry.assignee.kind === context.owner.kind && entry.assignee.id === context.owner.id &&
      roles.some((role) => role.roleId === entry.roleId)) return entry.roleId;
  throw new Error("case_owner_role_ambiguous");
}

/** Claims one durable item, runs one bounded case cycle, then records its outcome. */
export async function runQueuedCommercialCaseWork(input: { tenantId: string; caseId: string },
  dependencies: { runCycle?: typeof runCommercialCaseCycle } = {}) {
  const claim = await claimCommercialCaseWork(input);
  try {
    const roleId = await roleForCase(input);
    const predecessor = catalogPhotoPredecessor(claim.latestSourceId);
    const result = await (dependencies.runCycle ?? runCommercialCaseCycle)({ ...input, roleId,
      expectedActivationCertificateId: claim.activationCertificateId,
      ...(predecessor ? { catalogPhotoPredecessorId: predecessor } : {}) });
    const waitForProjection = result.status === "catalog_photo_projection_pending";
    const retryProjection = waitForProjection && claim.attempts < 4;
    const needsAttention = result.status === "entry_assignment_unconfigured" ||
      result.status === "specialist_requires_worker" || result.status === "work_limit_reached" ||
      result.status === "proposal_response_needs_attention" || waitForProjection ||
      result.status === "already_processed" && ["dispatching", "uncertain", "failed", "rejected"].includes(result.actionStatus) ||
      result.status === "action_processed" && ["uncertain", "failed_preflight"].includes(result.sendStatus);
    const finish = await finishCommercialCaseWork({ ...input, token: claim.token, revision: claim.revision,
      outcome: retryProjection ? "retry" : needsAttention ? "needs_attention" : "completed", reason: result.status,
      ...(retryProjection ? { nextAttemptAtMs: Date.now() + 15_000 } : {}) });
    return { status: finish.status, caseStatus: result.status };
  } catch (error) {
    const { code, retryable } = workError(error);
    const retry = retryable && claim.attempts < 4;
    const finish = await finishCommercialCaseWork({ ...input, token: claim.token, revision: claim.revision,
      outcome: retry ? "retry" : "needs_attention", reason: code,
      ...(retry ? { nextAttemptAtMs: Date.now() + Math.min(120_000, 15_000 * 2 ** (claim.attempts - 1)) } : {}) });
    return { status: finish.status, caseStatus: "error" as const, errorCode: code };
  }
}

async function quarantineDisabledWork(input: { tenantId: string; caseId: string; nowMs: number }) {
  const ref = commercialCaseWorkRef(input);
  const planHeadRef = operatingPlanRefs(adminDb, input.tenantId).headRef;
  const activationHeadRef = commercialOsActivationRefs(adminDb, input.tenantId).headRef;
  return adminDb.runTransaction(async (tx) => {
    const [workSnapshot, settingsSnapshot, planHead, activation] = await Promise.all([
      tx.get(ref), tx.get(adminDb.collection("tenant_settings").doc(input.tenantId)),
      tx.get(planHeadRef), tx.get(activationHeadRef),
    ]);
    const work = workSnapshot.data(), settings = settingsSnapshot.data();
    if (!work || work.tenantId !== input.tenantId || work.caseId !== input.caseId) return false;
    if (isCertifiedCommercialOsExecution({ settings, planHead: planHead.data(),
      activation: activation.data() }) && work.requiresHumanReview !== true && actionMatchesCommercialOsActivation(work, activation.data())) return false;
    if (!["pending", "retry"].includes(work.status) &&
        !(work.status === "processing" && Number(work.leaseUntilMs) <= input.nowMs)) return false;
    tx.update(ref, { status: "needs_attention", leaseToken: FieldValue.delete(),
      leaseUntilMs: FieldValue.delete(), claimedRevision: FieldValue.delete(),
      nextAttemptAtMs: FieldValue.delete(), lastOutcome: "commercial_os_not_exclusive_executor",
      updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
}

/** One bounded sweep. Firestore leases make overlapping invocations safe. */
export async function runCommercialCaseWorkPass(input: { limit?: number; nowMs?: number } = {},
  dependencies: { runItem?: typeof runQueuedCommercialCaseWork } = {}) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") {
    return { status: "disabled" as const, attempted: 0, results: [] };
  }
  const limit = input.limit ?? 3, nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5 || !Number.isSafeInteger(nowMs)) {
    throw new Error("invalid_work_pass_limit");
  }
  const collection = adminDb.collection("commercial_os_case_work_v1");
  const [pending, expired, retryable] = await Promise.all([
    collection.where("status", "==", "pending").orderBy("updatedAt").limit(limit).get(),
    collection.where("status", "==", "processing").where("leaseUntilMs", "<=", nowMs)
      .orderBy("leaseUntilMs").limit(limit).get(),
    collection.where("status", "==", "retry").where("nextAttemptAtMs", "<=", nowMs)
      .orderBy("nextAttemptAtMs").limit(limit).get(),
  ]);
  const rows = [...expired.docs, ...retryable.docs, ...pending.docs].slice(0, limit);
  const results: Array<{ tenantId: string; caseId: string; status: string; reason?: string }> = [];
  for (const row of rows) {
    const work = row.data(), tenantId = work.tenantId, caseId = work.caseId;
    if (typeof tenantId !== "string" || typeof caseId !== "string") {
      results.push({ tenantId: "", caseId: row.id, status: "invalid_work_scope" });
      continue;
    }
    try {
      const result = await (dependencies.runItem ?? runQueuedCommercialCaseWork)({ tenantId, caseId });
      results.push({ tenantId, caseId, status: result.status });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown_case_work_error";
      if (reason === "commercial_os_not_exclusive_executor") {
        const quarantined = await quarantineDisabledWork({ tenantId, caseId, nowMs });
        results.push({ tenantId, caseId,
          status: quarantined ? "needs_attention" : "claimed_elsewhere", reason });
        continue;
      }
      results.push({ tenantId, caseId,
        status: reason === "case_work_not_claimable" ? "claimed_elsewhere" : "error", reason });
    }
  }
  return { status: "processed" as const, attempted: rows.length, results };
}
