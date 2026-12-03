import "server-only";

import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

export class CreativeSubmissionDenied extends Error {}

export async function creativeMissionDenial(tx: FirebaseFirestore.Transaction, job: FirebaseFirestore.DocumentData) {
  const tenantId = job.tenantId;
  if (typeof tenantId !== "string" || !tenantId) return "creative_mission_binding_invalid";
  let missionId = job.missionId || null;
  if (job.projectId) {
    if (typeof job.projectId !== "string" || job.projectId.includes("/")) return "creative_mission_binding_invalid";
    const project = await tx.get(adminDb.collection("creative_projects").doc(job.projectId));
    if (!project.exists || project.get("tenantId") !== tenantId) return "creative_mission_binding_invalid";
    const projectMission = project.get("missionId") || null;
    if (missionId && projectMission && missionId !== projectMission) return "creative_mission_binding_invalid";
    missionId ||= projectMission;
    if (project.get("status") === "cancelled") return "creative_mission_cancelled";
  }
  if (!missionId) return null;
  if (typeof missionId !== "string" || missionId.includes("/")) return "creative_mission_binding_invalid";
  const mission = await tx.get(adminDb.collection("agent_missions").doc(missionId));
  if (!mission.exists || mission.get("tenantId") !== tenantId) return "creative_mission_binding_invalid";
  return mission.get("status") === "cancelled" ? "creative_mission_cancelled" : null;
}

export function recordCreativeAdmissionDenial(
  tx: FirebaseFirestore.Transaction,
  ref: FirebaseFirestore.DocumentReference,
  job: FirebaseFirestore.DocumentData,
  reason: string,
) {
  const status = reason === "creative_mission_cancelled" ? "cancelled" : "needs_reconciliation";
  tx.set(ref, { status, autoStart: false, failureReason: reason, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  tx.create(adminDb.collection("audit_logs").doc(), {
    type: "creative_submission_refused", tenantId: job.tenantId || null, creativeJobId: ref.id,
    reason, createdAt: FieldValue.serverTimestamp(),
  });
}

export async function authorizeCreativeSubmission(
  ref: FirebaseFirestore.DocumentReference,
  expected: FirebaseFirestore.DocumentData,
  onAuthorized?: (tx: FirebaseFirestore.Transaction) => void,
) {
  const denial = await adminDb.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (!current || current.status !== "running"
      || ["tenantId", "projectId", "missionId", "outputId"].some(field => current[field] !== expected[field])) {
      return "creative_submission_claim_changed";
    }
    const reason = await creativeMissionDenial(tx, current);
    if (reason) recordCreativeAdmissionDenial(tx, ref, current, reason);
    else {
      tx.update(ref, { lastSubmissionAuthorizedAt: FieldValue.serverTimestamp() });
      onAuthorized?.(tx);
    }
    return reason;
  });
  if (denial) throw new CreativeSubmissionDenied(denial);
}
