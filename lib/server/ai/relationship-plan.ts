import { createHash } from "node:crypto";
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { readMatchingRelationshipFenceTarget, type ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";
import { observationSnapshotVersion as version } from "@/lib/server/crm/observation-receipt-identity";
import { aiOutboundContextDigest, checkedRelationshipFence, AiOutboundContextChanged } from "./outbound-conversation-context";
import { prepareAiExecutionAuthority, AI_EXECUTION_LEASE_MS } from "./execution-authority";
import { prepareConversationTurn } from "./conversation-turn-store";
import type { ConversationAgentResult } from "./router";

type Context = { tenantId: string; chatId: string; messageId: string };
export type RelationshipDelivery = { mode: "text" | "voice" | "copilot"; agentName: string; voice?: string; maxChars?: number };
export type RelationshipResponsePayload = { version: 1 | 2; fence: ConversationRelationshipFence; text: string; decision: "respond" | "handoff"; reason: string;
  summary: string; provider: ConversationAgentResult["provider"]; model: string; inputTokens: number; outputTokens: number; estimatedCostUsd: number; delivery?: RelationshipDelivery };
export function relationshipResponsePlanRef(context: Context) {
  return adminDb.collection("ai_relationship_turns").doc(createHash("sha256").update(JSON.stringify([context.tenantId, context.chatId, context.messageId])).digest("hex"));
}
function deliveryValid(value?: RelationshipDelivery) {
  return !!value && ["text", "voice", "copilot"].includes(value.mode) && typeof value.agentName === "string" && !!value.agentName.trim() && value.agentName.length <= 180 &&
    (value.mode !== "voice" || typeof value.voice === "string" && !!value.voice && Number.isSafeInteger(value.maxChars) && value.maxChars! > 0 && value.maxChars! <= 10_000);
}
export function checkedRelationshipResponse(row: FirebaseFirestore.DocumentData, fence: ConversationRelationshipFence): RelationshipResponsePayload {
  const payload = row.payload as RelationshipResponsePayload;
  if (!payload || ![1, 2].includes(payload.version) || payload.version === 2 && !deliveryValid(payload.delivery) || !["respond", "handoff"].includes(payload.decision) ||
      typeof payload.text !== "string" || !payload.text.trim() || payload.text.length > 2400 || typeof payload.summary !== "string" || typeof payload.reason !== "string" ||
      row.digest !== aiOutboundContextDigest(payload) || aiOutboundContextDigest(checkedRelationshipFence(payload.fence)) !== aiOutboundContextDigest(fence)) throw new AiOutboundContextChanged();
  return payload;
}
/** The root points to this exact plan in the same commit. Recovery cannot infer
 * a paid result from a log or from a same-named replacement occurrence. */
export async function freezeRelationshipResponse(payload: RelationshipResponsePayload) {
  const context = payload.fence, ref = relationshipResponsePlanRef(context);
  return adminDb.runTransaction(async tx => {
    if (!await readMatchingRelationshipFenceTarget(tx, context)) throw new AiOutboundContextChanged();
    const [root] = await prepareAiExecutionAuthority(context.tenantId, context.chatId, tx);
    const previous = await tx.get(ref);
    if (previous.exists) return checkedRelationshipResponse(previous.data()!, context);
    const digest = aiOutboundContextDigest(payload), generation = root ? version(root.createTime) : null;
    tx.create(ref, { tenantId: context.tenantId, chatId: context.chatId, messageId: context.messageId, payload, digest,
      originRootId: root?.id || null, originRootGeneration: generation, recoveryStatus: root && payload.version === 2 ? "pending" : "manual",
      createdAt: FieldValue.serverTimestamp() });
    if (root) tx.update(root.ref, { preparedRelationshipResponse: { version: 1, planId: ref.id, digest, rootGeneration: generation } });
    return payload;
  });
}
function boundPlan(plan: DocumentSnapshot, root: DocumentSnapshot, context: Context) {
  const row = plan.data(), job = root.data(), marker = job?.preparedRelationshipResponse;
  if (!row || !job || job.type !== "ai_incoming_message" || job.tenantId !== context.tenantId || job.chatId !== context.chatId || job.messageId !== context.messageId ||
      row.tenantId !== context.tenantId || row.chatId !== context.chatId || row.messageId !== context.messageId || plan.id !== relationshipResponsePlanRef(context).id ||
      row.originRootId !== root.id || row.originRootGeneration !== version(root.createTime) || marker?.version !== 1 || marker.planId !== plan.id || marker.digest !== row.digest ||
      marker.rootGeneration !== row.originRootGeneration || job.executionProtocolVersion !== 1 || job.claimGeneration !== row.originRootGeneration) throw new AiOutboundContextChanged();
  const payload = checkedRelationshipResponse(row, checkedRelationshipFence(row.payload?.fence));
  if (payload.version !== 2 || typeof job.claimChatGeneration?.isEqual !== "function" || !job.claimChatGeneration.isEqual(payload.fence.chatGeneration) || job.claimCommercialSelectionId !== payload.fence.selectionId) throw new AiOutboundContextChanged();
  return payload;
}
/** Called only under a current incoming execution lease. A frozen response may
 * include the handler's own media annotation, later than root admission. */
export async function readPreparedRelationshipResponse(context: Context) {
  return adminDb.runTransaction(async tx => {
    const [root] = await prepareAiExecutionAuthority(context.tenantId, context.chatId, tx);
    if (!root?.get("preparedRelationshipResponse")) return null;
    const plan = await tx.get(relationshipResponsePlanRef(context)), payload = boundPlan(plan, root, context);
    if (plan.get("recoveryStatus") !== "pending") throw new AiOutboundContextChanged();
    if (!await readMatchingRelationshipFenceTarget(tx, payload.fence)) throw new AiOutboundContextChanged();
    return payload;
  }, { readOnly: true });
}
function millis(value: unknown): number {
  const stamp = value as { toMillis?: () => number } | null;
  const result = value instanceof Date ? value.getTime() : typeof stamp?.toMillis === "function" ? stamp.toMillis() : 0;
  return Number.isFinite(result) ? result : 0;
}
export async function recoverRelationshipResponsePlan(planId: string) {
  if (!/^[a-f0-9]{64}$/.test(planId)) return "unchanged";
  const ref = adminDb.collection("ai_relationship_turns").doc(planId);
  return adminDb.runTransaction(async tx => {
    const plan = await tx.get(ref), row = plan.data();
    if (row?.recoveryStatus !== "pending") return "unchanged";
    const review = (reason: string) => { tx.update(ref, { recoveryStatus: "review", recoveryReason: reason, updatedAt: FieldValue.serverTimestamp() }); return "review"; };
    if (typeof row.originRootId !== "string" || !/^ai_incoming_message_[a-zA-Z0-9_-]+$/.test(row.originRootId)) return review("root_binding_invalid");
    const root = await tx.get(adminDb.collection("jobs").doc(row.originRootId)), context = { tenantId: row.tenantId, chatId: row.chatId, messageId: row.messageId };
    let payload: RelationshipResponsePayload;
    try { payload = boundPlan(plan, root, context); } catch (error) { if (!(error instanceof AiOutboundContextChanged)) throw error; return review("plan_binding_changed"); }
    const job = root.data()!;
    if (job.status === "done") {
      const receipt = job.executionResult;
      if (job.executionPhase !== "result_recorded" || receipt?.rootGeneration !== row.originRootGeneration || receipt?.tenantId !== context.tenantId ||
          receipt.chatId !== context.chatId || receipt.messageId !== context.messageId || receipt.attempts !== job.attempts || !["respond", "handoff", "ask_more", "skip"].includes(receipt.decision)) return review("root_completion_unproven");
      tx.update(ref, { recoveryStatus: "finalized", finalDecision: receipt.decision, finalReason: receipt.reason, finalizedAt: FieldValue.serverTimestamp() }); return "finalized";
    }
    if (job.status === "processing" && millis(job.lockedAt) > Date.now() - AI_EXECUTION_LEASE_MS) return "unchanged";
    const target = await readMatchingRelationshipFenceTarget(tx, payload.fence);
    let turn: Awaited<ReturnType<typeof prepareConversationTurn>>;
    try { turn = await prepareConversationTurn(tx, context.tenantId, context.chatId); }
    catch (error) { if (!(error instanceof Error) || !["AI_TURN_IDENTITY_CONFLICT", "AI_TURN_LEGACY_IDENTITY_CONFLICT"].includes(error.message)) throw error; return review("coordination_identity_conflict"); }
    if (!target || turn.snapshot.get("latestMessageId") !== context.messageId || turn.legacyOwned && turn.legacy.get("latestMessageId") !== context.messageId) {
      tx.update(ref, { recoveryStatus: "cancelled", recoveryReason: "conversation_changed", updatedAt: FieldValue.serverTimestamp() }); return "cancelled";
    }
    if (job.status === "dead_letter" || !Number.isSafeInteger(job.attempts) || job.attempts < 1 || !Number.isSafeInteger(job.maxAttempts) || job.maxAttempts < 1 || job.maxAttempts > 10 || job.attempts >= job.maxAttempts ||
        !["claimed", "executing"].includes(job.executionPhase)) return review("root_requires_review");
    if (["pending", "retrying"].includes(job.status)) return "unchanged";
    if (job.executionPhase !== "executing" ||
        job.status === "reconciliation_required" && !["interrupted_execution_requires_reconciliation", "execution_authority_revoked"].includes(job.lastReasonCode) ||
        !["processing", "reconciliation_required"].includes(job.status)) return review("root_requires_review");
    const activeOther = (value?: FirebaseFirestore.DocumentData) => value?.lockJobId && value.lockJobId !== root.id && millis(value.lockedAt) > Date.now() - AI_EXECUTION_LEASE_MS;
    if (activeOther(turn.snapshot.data()) || turn.legacyOwned && activeOther(turn.legacy.data())) return "unchanged";
    tx.update(root.ref, { status: "pending", availableAt: new Date(), lockedAt: null, claimToken: FieldValue.delete(),
      recoveryReason: "prepared_relationship_response", recoveredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return "rescheduled";
  });
}
export async function recoverPendingRelationshipResponses(input?: { limit?: number }) {
  const limit = Math.min(100, Math.max(1, input?.limit || 20));
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined, changed = 0;
  // Bound scanning while allowing active earlier plans to coexist with later work.
  for (let page = 0; page < 10 && changed < limit; page++) {
    const query = adminDb.collection("ai_relationship_turns").where("recoveryStatus", "==", "pending").orderBy("__name__").limit(100);
    const snapshot = await (cursor ? query.startAfter(cursor) : query).get();
    for (const plan of snapshot.docs) { if (await recoverRelationshipResponsePlan(plan.id) !== "unchanged") changed++; if (changed >= limit) break; }
    cursor = snapshot.docs.at(-1); if (snapshot.size < 100) break;
  }
  return { changed };
}
