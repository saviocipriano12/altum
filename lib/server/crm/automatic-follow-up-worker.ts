import "server-only";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { TenantAccessError } from "@/lib/server/tenant";
import { ContactOptOutError } from "@/lib/server/contact-delivery-consent";
import {
  automaticFollowUpCandidateType, automaticFollowUpPolicyRef, readAutomaticFollowUpPolicy,
} from "./automatic-follow-up-policy";
import { ScheduledFollowUpError, scheduleCommercialFollowUp } from "./scheduled-follow-up";

export async function runAutomaticFollowUpCandidatePass(limit = 3) {
  const candidates = await adminDb.collection("jobs").where("type", "==", automaticFollowUpCandidateType)
    .where("status", "in", ["ready"]).where("executeAfter", "<=", new Date()).orderBy("executeAfter").limit(limit).get();
  const counts = { scheduled: 0, skipped: 0, pending: 0 };
  for (const doc of candidates.docs) {
    const row = doc.data();
    let status: "scheduled" | "skipped" | "ready" = "skipped";
    let scheduledId: string | null = null;
    let reason: string | null = null;
    const tenantId = commercialRecordId(row.tenantId), chatId = commercialRecordId(row.chatId), proof = row.proof;
    try {
      if (!tenantId || !chatId || !commercialRecordId(proof?.revision) || !commercialRecordId(proof?.sourceMessageId) ||
          !commercialRecordId(proof?.inboundMessageId) || !commercialRecordId(proof?.leadId) ||
          typeof proof?.chatGeneration !== "string" || !proof.chatGeneration ||
          typeof proof?.leadGeneration !== "string" || !proof.leadGeneration) {
        throw new ScheduledFollowUpError("Registro de retomada incompleto.");
      }
      const policy = readAutomaticFollowUpPolicy(await automaticFollowUpPolicyRef(tenantId).get(), tenantId);
      if (!policy || policy.revision !== proof.revision) throw new ScheduledFollowUpError("A autorização da retomada automática mudou.");
      const saved = await scheduleCommercialFollowUp({
        tenantId, chatId, userId: policy.actorId, userName: "Assistente Cyprian", hours: policy.hours, automatic: proof,
      });
      scheduledId = saved.id;
      status = "scheduled";
    } catch (error) {
      if (error instanceof ScheduledFollowUpError || error instanceof TenantAccessError || error instanceof ContactOptOutError) {
        reason = error.message;
      } else if (Number(row.attempts || 0) < 7) {
        status = "ready";
        reason = "Nova tentativa de preparação pendente.";
      } else {
        reason = "Não foi possível preparar a retomada.";
      }
    }
    const saved = await adminDb.runTransaction(async tx => {
      const current = await tx.get(doc.ref);
      if (current.get("status") !== "ready" || !current.updateTime?.isEqual(doc.updateTime)) return false;
      tx.update(doc.ref, { status, scheduledId, reason, attempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(),
        ...(status === "ready" ? {executeAfter: new Date(Date.now() + 5 * 60_000)} : {}) });
      return true;
    });
    if (saved) counts[status === "ready" ? "pending" : status]++;
  }
  return counts;
}
