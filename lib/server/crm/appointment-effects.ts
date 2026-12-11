import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { FieldValue, Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { trackAppointmentOutcome } from "@/lib/server/ai/learning-outcomes";
import { recordAiLearningSignal, refreshTenantLearningRecommendations } from "@/lib/server/ai/learning-signals";
import { upsertLeadCommercialDossier } from "@/lib/server/ai/lead-dossier";
import { dispatchLeadConversionEvents } from "@/lib/server/pixels/conversions";
import { isMeetingStatusCountable } from "@/lib/server/attribution";

const jobType = "crm_appointment_effects";
const leaseMs = 5 * 60_000;
const maxAttempts = 8;
type Effect = "outcome" | "conversion" | "dossier" | "review";
type Origin = "creation" | "update" | "review";
type JobInput = {
  tenantId: string; leadId: string; leadGeneration: Timestamp; appointmentId: string;
  appointmentGeneration?: Timestamp; version: number; appointmentStatus: string; origin: Origin;
  actorId: string; actorName: string;
  review?: { id: string; generation: Timestamp; decision: "approved" | "rejected" };
};
type Job = JobInput & { effects: Effect[]; completedEffects: Effect[]; createdAt: Timestamp; attempts: number };

function jobId(input: Pick<JobInput, "tenantId" | "appointmentId" | "version">) {
  return "crm_appointment_" + createHash("sha256").update(JSON.stringify([input.tenantId, input.appointmentId, input.version])).digest("hex");
}

function plannedEffects(input: JobInput) {
  const effects: Effect[] = ["outcome"];
  if (["scheduled", "confirmed"].includes(input.appointmentStatus) || input.origin === "update" && input.appointmentStatus === "completed") effects.push("conversion");
  if (input.origin === "creation" && ["scheduled", "confirmed"].includes(input.appointmentStatus) ||
      input.origin === "update" && input.appointmentStatus === "completed") effects.push("dossier");
  if (input.origin === "review" && input.review) effects.push("review");
  return effects;
}

export function queueAppointmentEffects(tx: Transaction, input: JobInput) {
  const id = jobId(input);
  tx.create(adminDb.collection("jobs").doc(id), {
    ...input, type: jobType, status: "ready", effects: plannedEffects(input), completedEffects: [], attempts: 0,
    executeAfter: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  return id;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 180 && value === value.trim() && !value.includes("/");
}

function readJob(value: FirebaseFirestore.DocumentData, id: string): Job | null {
  const {tenantId, leadId, appointmentId, version, leadGeneration, appointmentGeneration, origin, appointmentStatus, review} = value;
  if (![tenantId, leadId, appointmentId].every(validId) || !Number.isSafeInteger(version) || version < 1 ||
      jobId({tenantId, appointmentId, version}) !== id || !(leadGeneration instanceof Timestamp) ||
      !["creation", "update", "review"].includes(origin) || typeof appointmentStatus !== "string" ||
      origin !== "creation" && !(appointmentGeneration instanceof Timestamp) ||
      origin === "review" && (!review || !validId(review.id) || !(review.generation instanceof Timestamp) ||
        !["approved", "rejected"].includes(review.decision)) || !(value.createdAt instanceof Timestamp)) return null;
  const expected = plannedEffects(value as Job);
  return JSON.stringify(value.effects) === JSON.stringify(expected) && Array.isArray(value.completedEffects) &&
    value.completedEffects.every((effect: Effect) => expected.includes(effect)) ? value as Job : null;
}

async function readSources(tx: Transaction, job: Job, id: string) {
  const [appointment, lead] = await tx.getAll(adminDb.collection("appointments").doc(job.appointmentId), adminDb.collection("leads").doc(job.leadId));
  if (!appointment.exists || appointment.get("tenantId") !== job.tenantId || appointment.get("leadId") !== job.leadId ||
      (job.origin === "creation" ? appointment.get("appointmentEffectsCreationId") !== id
        : !appointment.createTime?.isEqual(job.appointmentGeneration!)) ||
      !lead.exists || lead.get("tenantId") !== job.tenantId || lead.get("deletedAt") ||
      !lead.createTime?.isEqual(job.leadGeneration)) return null;
  return { appointment, lead };
}

function holdsLease(row: FirebaseFirestore.DocumentData | undefined, token: string) {
  return row?.status === "processing" && row.claimToken === token;
}

async function applyEffect(effect: Effect, id: string, job: Job, appointment: DocumentSnapshot) {
  const {tenantId, leadId, appointmentId} = job;
  const currentStatus = appointment.get("status");
  if (effect === "outcome") {
    await trackAppointmentOutcome({tenantId, leadId, appointmentId, status: job.appointmentStatus,
      fence: {appointment, leadGeneration: job.leadGeneration, occurredAt: job.createdAt}});
  } else if (effect === "conversion") {
    const completed = job.appointmentStatus === "completed";
    if (completed ? currentStatus !== "completed" : !isMeetingStatusCountable(currentStatus)) return;
    const result = await dispatchLeadConversionEvents({
      tenantId, leadId, appointmentId, reason: completed ? "meeting_completed" : "meeting_scheduled",
      occurredAt: job.createdAt.toDate(),
      appointmentEffectsFence: {leadGeneration: job.leadGeneration, appointmentGeneration: appointment.createTime!,
        appointmentRevision: appointment.updateTime!},
    });
    if (result.skipped && result.reason === "source_changed") throw new Error("APPOINTMENT_EFFECT_SOURCE_CHANGED");
  } else if (effect === "dossier") {
    const completed = job.appointmentStatus === "completed";
    if (completed ? currentStatus !== "completed" : !["scheduled", "confirmed"].includes(currentStatus)) return;
    const dossier = await upsertLeadCommercialDossier({
      tenantId, leadId, appointmentId, sourceId: appointmentId,
      trigger: completed ? "appointment_completed" : "appointment_scheduled",
      appointment: appointment.data(), appointmentEffect: {id, appointment, leadGeneration: job.leadGeneration, occurredAt: job.createdAt},
      actorId: job.actorId, actorName: job.actorName,
    });
    if (!dossier) throw new Error("APPOINTMENT_EFFECT_DOSSIER_CHANGED");
  } else if (job.review) {
    const review = await adminDb.collection("commercial_agent_actions").doc(job.review.id).get();
    if (review.get("tenantId") !== tenantId || review.get("leadId") !== leadId || review.get("referenceId") !== appointmentId ||
        review.get("status") !== job.review.decision || !review.createTime?.isEqual(job.review.generation)) return;
    await recordAiLearningSignal({
      tenantId, relationshipId: leadId, dedupeKey: `commercial-action-review:${job.review.id}:${job.review.decision}`,
      type: "explicit_feedback", source: "human_operator", direction: job.review.decision === "approved" ? "positive" : "negative",
      targetKind: "action_family", targetId: "meeting", rawCandidate: review.get("reviewNote") || undefined,
      referenceType: "commercial_agent_action", referenceId: review.id, occurredAtMs: job.createdAt.toMillis(),
    });
    await refreshTenantLearningRecommendations(tenantId);
  }
}

async function processAppointmentEffects(id: string) {
  const ref = adminDb.collection("jobs").doc(id), token = randomUUID();
  const job = await adminDb.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row || row.type !== jobType) return null;
    const now = Date.now();
    const due = row.status === "ready" && row.executeAfter?.toMillis?.() <= now;
    const expired = row.status === "processing" && row.leaseUntil?.toMillis?.() <= now;
    if (!due && !expired) return null;
    const job = readJob(row, id);
    if (!job || !Number.isSafeInteger(job.attempts) || job.attempts < 0 || job.attempts >= maxAttempts) {
      tx.update(ref, {status: "reconciliation_required", updatedAt: FieldValue.serverTimestamp()});
      return null;
    }
    tx.update(ref, {status: "processing", claimToken: token, attempts: job.attempts + 1,
      leaseUntil: new Date(now + leaseMs), updatedAt: FieldValue.serverTimestamp()});
    return job;
  });
  if (!job) return "skipped";
  try {
    for (const effect of job.effects) {
      if (job.completedEffects.includes(effect)) continue;
      const source = await adminDb.runTransaction(async tx => {
        const row = (await tx.get(ref)).data();
        if (!holdsLease(row, token) || row?.leaseUntil?.toMillis?.() <= Date.now()) return null;
        const source = await readSources(tx, job, id);
        if (!source) {
          tx.update(ref, {status: "canceled", reason: "source_unavailable", claimToken: FieldValue.delete(),
            leaseUntil: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp()});
          return null;
        }
        tx.update(ref, {leaseUntil: new Date(Date.now() + leaseMs)});
        return source;
      });
      if (!source) return "skipped";
      await applyEffect(effect, id, job, source.appointment);
      const recorded = await adminDb.runTransaction(async tx => {
        if (!holdsLease((await tx.get(ref)).data(), token)) return false;
        tx.update(ref, {completedEffects: FieldValue.arrayUnion(effect), updatedAt: FieldValue.serverTimestamp()});
        return true;
      });
      if (!recorded) return "skipped";
    }
    return await adminDb.runTransaction(async tx => {
      if (!holdsLease((await tx.get(ref)).data(), token)) return "skipped";
      tx.update(ref, {status: "done", claimToken: FieldValue.delete(), leaseUntil: FieldValue.delete(),
        completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()});
      return "done";
    });
  } catch (error) {
    console.warn("Atualização posterior a um compromisso ficou pendente", error instanceof Error ? error.name : "unknown_error");
    await adminDb.runTransaction(async tx => {
      if (!holdsLease((await tx.get(ref)).data(), token)) return;
      tx.update(ref, {status: job.attempts + 1 >= maxAttempts ? "reconciliation_required" : "ready",
        executeAfter: new Date(Date.now() + Math.min(60, 2 ** job.attempts) * 60_000),
        claimToken: FieldValue.delete(), leaseUntil: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp()});
    });
    return "failed";
  }
}

export async function runAppointmentEffectsPass(limit: number, tenantId?: string) {
  const amount = Math.max(1, Math.min(10, Math.trunc(limit) || 1));
  const query = (status: string, due: "executeAfter" | "leaseUntil") => {
    let scope = adminDb.collection("jobs").where("type", "==", jobType).where("status", "==", status);
    if (tenantId) scope = scope.where("tenantId", "==", tenantId);
    return scope.where(due, "<=", new Date()).orderBy(due).limit(amount).get();
  };
  const [ready, expired] = await Promise.all([query("ready", "executeAfter"), query("processing", "leaseUntil")]);
  let completed = 0, failed = 0;
  for (const row of [...expired.docs, ...ready.docs].slice(0, amount)) {
    const result = await processAppointmentEffects(row.id).catch(() => "failed");
    if (result === "done") completed++;
    if (result === "failed") failed++;
  }
  return { scanned: ready.size + expired.size, completed, failed };
}
