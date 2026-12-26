import { createHash, randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { aiCommercialSelectionId } from "@/lib/ai-commercial-selection";
import { prepareAiExecutionAuthority } from "./execution-authority";
import { observationSnapshotVersion as version } from "@/lib/server/crm/observation-receipt-identity";
import type { logAiUsage } from "./usage-ledger";
import type { trackAltumAgentLearning } from "./learning-loop";
import type { upsertConversationRuntimeState, upsertLeadMemory } from "./runtime-state";
import type { runLeadAutomations } from "@/lib/server/automations";
import { HANDOFF_FINALIZATION_POLICY, handoffEffectIsCommercial, readConfirmedHandoff, readHandoffDisposition,
  cancelUnattemptedHandoffAck, type HandoffFinalizationProof } from "./handoff-finalization";
import { normalizeOutboundText } from "@/lib/server/chat-outbound-payload";
import { checkedCommercialFence, checkedRelationshipFence } from "./outbound-conversation-context";
import type { ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import type { ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";

type Result = { decision: "respond" | "ask_more" | "handoff" | "skip"; reason: string };
type Context = { tenantId: string; chatId: string; messageId: string };
type HandoffDelivery = { tenantId: string; chatId: string; sourceMessageId: string; agentName: string; text: string; authorizePause: boolean; conversationFence?: ConversationCommercialFence; relationshipFence?: ConversationRelationshipFence };
export type HandlerEffect =
  | { kind: "log"; input: { logDocId: string; data: FirebaseFirestore.DocumentData } }
  | { kind: "usage"; input: Parameters<typeof logAiUsage>[0] }
  | { kind: "learning"; input: Parameters<typeof trackAltumAgentLearning>[0] }
  | { kind: "automation"; input: Parameters<typeof runLeadAutomations>[0] }
  | { kind: "runtime"; input: Parameters<typeof upsertConversationRuntimeState>[0] }
  | { kind: "memory"; input: Parameters<typeof upsertLeadMemory>[0] };
export class HandlerContinuationReviewError extends Error {
  readonly code = "AI_HANDLER_CONTINUATION_REVIEW";
  constructor() { super("Atendimento anterior incompleto exige conciliacao antes de continuar."); }
}
const type = "ai_handler_continuation", leaseMs = 90_000;
function id(context: Context) { return `handler_tail_${createHash("sha256").update(JSON.stringify([context.tenantId, context.chatId, context.messageId])).digest("hex")}`; }
function clean(value: unknown): unknown {
  if (value instanceof Date) return Timestamp.fromDate(value);
  if (value instanceof Timestamp || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(item => clean(item ?? null));
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, clean(item)]));
}
function canonical(value: unknown): unknown {
  if (value instanceof Timestamp) return ["timestamp", value.seconds, value.nanoseconds];
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
function digest(value: unknown) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
function checkedHandoffDelivery(value: HandoffDelivery, context: Context): HandoffDelivery {
  if (!value || value.tenantId !== context.tenantId || value.chatId !== context.chatId || value.sourceMessageId !== context.messageId ||
      typeof value.agentName !== "string" || !value.agentName.trim() || value.agentName.length > 180 || typeof value.authorizePause !== "boolean") throw new HandlerContinuationReviewError();
  if (value.conversationFence && (value.conversationFence.tenantId !== context.tenantId || value.conversationFence.chatId !== context.chatId ||
      value.conversationFence.messageId !== context.messageId)) throw new HandlerContinuationReviewError();
  if (value.relationshipFence && (value.conversationFence || value.relationshipFence.tenantId !== context.tenantId || value.relationshipFence.chatId !== context.chatId || value.relationshipFence.messageId !== context.messageId)) throw new HandlerContinuationReviewError();
  return { tenantId: context.tenantId, chatId: context.chatId, sourceMessageId: context.messageId,
    ...(value.conversationFence ? { conversationFence: checkedCommercialFence(value.conversationFence) } : {}),
    ...(value.relationshipFence ? { relationshipFence: checkedRelationshipFence(value.relationshipFence) } : {}),
    agentName: value.agentName, text: normalizeOutboundText(value.text), authorizePause: value.authorizePause };
}
function validate(row: FirebaseFirestore.DocumentData, context: Context) {
  if (row.type !== type || row.protocolVersion !== 1 || row.tenantId !== context.tenantId || row.chatId !== context.chatId || row.messageId !== context.messageId ||
      !Number.isSafeInteger(row.effectCount) || row.effectCount < 1 || row.effectCount > 8 || !["respond", "ask_more", "handoff", "skip"].includes(row.result?.decision) || typeof row.result?.reason !== "string") throw new HandlerContinuationReviewError();
  const effects = Array.from({ length: row.effectCount }, (_, index) => row.effects?.[index]?.effect);
  if (effects.some(effect => !effect || !["log", "usage", "learning", "automation", "runtime", "memory"].includes(effect.kind)) || digest({ result: row.result, effects }) !== row.planDigest) throw new HandlerContinuationReviewError();
  if (row.preparedHandoff && (row.result.decision !== "handoff" || row.preparedHandoff.version !== 1 ||
      digest(checkedHandoffDelivery(row.preparedHandoff.delivery, context)) !== row.preparedHandoff.deliveryDigest)) throw new HandlerContinuationReviewError();
  for (let index = 0; index < row.effectCount; index++) {
    const item = row.effects[index];
    if (!["pending", "processing", "done", "cancelled"].includes(item.status) || item.status === "cancelled" &&
        (row.result.decision !== "handoff" || !handoffEffectIsCommercial(item.effect.kind) ||
         item.reason !== "human_handoff" || item.policy !== HANDOFF_FINALIZATION_POLICY)) throw new HandlerContinuationReviewError();
  }
}

/** Freeze the exact tail and acknowledgement before accepting a handoff. A lost
 * admission cannot leave a paused chat with no recoverable completion plan. */
export async function prepareHandlerHandoffEffects(input: Context & { result: Result; effects: HandlerEffect[]; delivery: HandoffDelivery }) {
  if (input.result.decision !== "handoff") throw new HandlerContinuationReviewError();
  const delivery = checkedHandoffDelivery(input.delivery, input), effects = clean(input.effects) as HandlerEffect[], result = clean(input.result) as Result;
  if (!effects.length || effects.length > 8) throw new HandlerContinuationReviewError();
  for (const effect of effects) {
    const payload = effect.kind === "log" ? effect.input.data : effect.input;
    if (payload.tenantId !== input.tenantId || "chatId" in payload && payload.chatId && payload.chatId !== input.chatId ||
        "messageId" in payload && payload.messageId && payload.messageId !== input.messageId) throw new HandlerContinuationReviewError();
  }
  const ref = adminDb.collection("jobs").doc(id(input)), planDigest = digest({ result, effects });
  const preparedHandoff = { version: 1, delivery, deliveryDigest: digest(delivery) };
  await adminDb.runTransaction(async tx => {
    const [previous, binding] = await Promise.all([tx.get(ref), source(tx, input)]);
    if (previous.exists) {
      const row = previous.data()!; validate(row, input);
      if (row.planDigest !== planDigest || row.preparedHandoff?.deliveryDigest !== preparedHandoff.deliveryDigest) throw new HandlerContinuationReviewError();
      return;
    }
    tx.create(ref, { ...binding, tenantId: input.tenantId, chatId: input.chatId, messageId: input.messageId,
      type, protocolVersion: 1, status: "pending", result, planDigest, preparedHandoff, effectCount: effects.length,
      effects: Object.fromEntries(effects.map((effect, index) => [index, { effect, status: "pending" }])), createdAt: FieldValue.serverTimestamp() });
  });
}
async function source(tx: FirebaseFirestore.Transaction, context: Context, handoff = false) {
  // A confirmed handoff only finishes observations/cancellations, even if its
  // incoming root was superseded. Ordinary effects retain execution authority.
  if (!handoff) await prepareAiExecutionAuthority(context.tenantId, context.chatId, tx);
  const [chat, message] = await Promise.all([tx.get(adminDb.collection("chats").doc(context.chatId)), tx.get(adminDb.collection("messages").doc(context.messageId))]);
  if (!chat.exists || chat.data()?.tenantId !== context.tenantId || !message.exists || message.data()?.tenantId !== context.tenantId || message.data()?.chatId !== context.chatId) throw new HandlerContinuationReviewError();
  return { chatGeneration: version(chat.createTime), messageGeneration: version(message.createTime), messageVersion: version(message.updateTime),
    commercialSelectionId: aiCommercialSelectionId(chat.data()) };
}

async function boundSource(tx: FirebaseFirestore.Transaction, context: Context, row: FirebaseFirestore.DocumentData) {
  const handoff = row.result.decision === "handoff", binding = await source(tx, context, handoff);
  if (Object.entries(binding).some(([key, value]) => key === "commercialSelectionId"
    ? !handoff && (row[key] ?? null) !== value : row[key] !== value)) throw new HandlerContinuationReviewError();
  const proof = handoff ? await readHandoffDisposition(tx, context, binding, row.preparedHandoff?.delivery, row.handoffProof) : null;
  if (handoff && (!proof || row.handoffProof && digest(row.handoffProof) !== digest(proof))) throw new HandlerContinuationReviewError();
  return { binding, proof };
}

function handoffObservation(row: FirebaseFirestore.DocumentData, context: Context, proof: HandoffFinalizationProof) {
  const effects = Array.from({ length: row.effectCount }, (_, index) => row.effects[index].effect as HandlerEffect);
  const runtime = effects.find(effect => effect.kind === "runtime");
  const memory = effects.find(effect => effect.kind === "memory");
  const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : null;
  return { protocolVersion: 1, policy: HANDOFF_FINALIZATION_POLICY, meaning: "transfer_observation_not_commercial_memory",
    ...context, planDigest: row.planDigest, reason: row.result.reason,
    summary: text(runtime?.input.summary || memory?.input.summary, 600),
    inboundText: text(runtime?.input.inboundText || memory?.input.inboundText, 800),
    outboundText: proof.acknowledgementOutcome === "confirmed" ? text(runtime?.input.outboundText, 800) : null,
    plannedOutboundText: text(runtime?.input.outboundText, 800), acknowledgementOutcome: proof.acknowledgementOutcome,
    createdAt: FieldValue.serverTimestamp() };
}

function completionResult(row: FirebaseFirestore.DocumentData): Result {
  const outcome = row.handoffFinalization?.acknowledgementOutcome || row.handoffProof?.acknowledgementOutcome;
  if (outcome === "cancelled_before_ack") return { decision: "skip", reason: "handoff_cancelled_before_ack" };
  if (outcome === "unknown_reconciliation_required") throw new HandlerContinuationReviewError();
  return row.result;
}

export async function completeHandlerEffects(input: Context & { result: Result; effects: HandlerEffect[] }) {
  const effects = clean(input.effects) as HandlerEffect[], result = clean(input.result) as Result;
  if (!effects.length || effects.length > 8) throw new HandlerContinuationReviewError();
  for (const effect of effects) {
    const payload = effect.kind === "log" ? effect.input.data : effect.input;
    if (payload.tenantId !== input.tenantId || "chatId" in payload && payload.chatId && payload.chatId !== input.chatId ||
        "messageId" in payload && payload.messageId && payload.messageId !== input.messageId) throw new HandlerContinuationReviewError();
  }
  const ref = adminDb.collection("jobs").doc(id(input)), planDigest = digest({ result, effects });
  await adminDb.runTransaction(async tx => {
    const [previous, binding] = await Promise.all([tx.get(ref), source(tx, input, result.decision === "handoff")]);
    if (result.decision === "handoff" && !await readConfirmedHandoff(tx, input, binding)) throw new HandlerContinuationReviewError();
    if (previous.exists) { validate(previous.data()!, input); if (previous.data()?.planDigest !== planDigest) throw new HandlerContinuationReviewError(); return; }
    tx.create(ref, { ...binding, tenantId: input.tenantId, chatId: input.chatId, messageId: input.messageId,
      type, protocolVersion: 1, status: "pending", result, planDigest, effectCount: effects.length,
      effects: Object.fromEntries(effects.map((effect, index) => [index, { effect, status: "pending" }])), createdAt: FieldValue.serverTimestamp() });
  });
  return (await resumeHandlerEffects(input))!;
}

async function execute(effect: HandlerEffect, operationId: string, handoff?: HandoffFinalizationProof) {
  switch (effect.kind) {
    case "usage": return (await import("./usage-ledger")).logAiUsage(handoff ? { ...effect.input,
      metadata: { ...effect.input.metadata, handoffAcknowledgementOutcome: handoff.acknowledgementOutcome,
        handoffFinalizationPolicy: HANDOFF_FINALIZATION_POLICY } } : effect.input, operationId);
    case "learning": return (await import("./learning-loop")).trackAltumAgentLearning(effect.input);
    case "automation": return (await import("@/lib/server/automations")).runLeadAutomations(effect.input);
    case "runtime": {
      const result = await (await import("./runtime-state")).upsertConversationRuntimeState(effect.input);
      if (!result.applied && result.reason === "context_changed") throw new HandlerContinuationReviewError();
      return result;
    }
    case "memory": return (await import("./runtime-state")).upsertLeadMemory(effect.input);
    case "log": return adminDb.runTransaction(async tx => {
      const ref = adminDb.collection("ai_logs").doc(effect.input.logDocId), previous = await tx.get(ref), data = effect.input.data;
      if (previous.exists && (previous.data()?.tenantId !== data.tenantId || previous.data()?.chatId !== data.chatId || previous.data()?.messageId !== data.messageId)) throw new HandlerContinuationReviewError();
      tx.set(ref, { ...data, ...(handoff ? { handoffAcknowledgementOutcome: handoff.acknowledgementOutcome,
        ...(handoff.acknowledgementOutcome !== "confirmed" ? { plannedOutboundText: data.outboundText || data.output || null, outboundText: "", output: "" } : {}) } : {}),
        createdAt: previous.data()?.createdAt || FieldValue.serverTimestamp() }, { merge: true });
    });
  }
}

export async function resumeHandlerEffects(context: Context): Promise<Result | null> {
  const ref = adminDb.collection("jobs").doc(id(context)), token = randomUUID();
  const prepared = (await ref.get()).data();
  if (prepared?.preparedHandoff) {
    validate(prepared, context);
    if (prepared.status === "reconciliation_required") throw new HandlerContinuationReviewError();
    const disposition = await adminDb.runTransaction(async tx => {
      const binding = await source(tx, context, true);
      if (Object.entries(binding).some(([key, value]) => key !== "commercialSelectionId" && prepared[key] !== value)) throw new HandlerContinuationReviewError();
      return readHandoffDisposition(tx, context, binding, prepared.preparedHandoff.delivery, prepared.handoffProof);
    });
    if (!disposition) {
      // Only the original executing turn may attempt the frozen ack. Periodic
      // bookkeeping calls below require an existing confirmed receipt first.
      await adminDb.runTransaction(async tx => {
        const row = (await tx.get(ref)).data()!; validate(row, context);
        const binding = await source(tx, context);
        if (Object.entries(binding).some(([key, value]) => key === "commercialSelectionId" ? (row[key] ?? null) !== value : row[key] !== value)) throw new HandlerContinuationReviewError();
      });
      const { deliverAiHandoffAcknowledgement } = await import("./handoff-delivery");
      try {
        await deliverAiHandoffAcknowledgement({ ...checkedHandoffDelivery(prepared.preparedHandoff.delivery, context), handoffReason: prepared.result.reason });
      }
      catch (error) {
        const resolved = await adminDb.runTransaction(async tx => {
          const binding = await source(tx, context, true);
          if (Object.entries(binding).some(([key, value]) => key !== "commercialSelectionId" && prepared[key] !== value)) throw new HandlerContinuationReviewError();
          return readHandoffDisposition(tx, context, binding, prepared.preparedHandoff.delivery, prepared.handoffProof);
        });
        if (!resolved) throw error;
      }
    }
  }
  const admitted = await adminDb.runTransaction(async tx => {
    const snapshot = await tx.get(ref); if (!snapshot.exists) return null;
    const row = snapshot.data()!; validate(row, context);
    const { proof } = await boundSource(tx, context, row);
    if (!["pending", "processing", "done"].includes(row.status)) throw new HandlerContinuationReviewError();
    if (row.status === "done") return { row, done: true };
    if (row.status === "processing" && row.leaseUntil?.toMillis?.() > Date.now()) throw new Error("Etapas finais da IA ainda estao em processamento.");
    const patch: FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData> = {
      status: "processing", leaseToken: token, leaseUntil: new Date(Date.now() + leaseMs), updatedAt: FieldValue.serverTimestamp(),
    };
    if (proof) {
      if (row.handoffObservation && (row.handoffObservation.policy !== HANDOFF_FINALIZATION_POLICY || row.handoffObservation.planDigest !== row.planDigest ||
          row.handoffObservation.tenantId !== context.tenantId || row.handoffObservation.chatId !== context.chatId || row.handoffObservation.messageId !== context.messageId)) throw new HandlerContinuationReviewError();
      patch.handoffProof = proof;
      patch.handoffObservation = row.handoffObservation || handoffObservation(row, context, proof);
      row.handoffProof = proof;
      for (let index = 0; index < row.effectCount; index++) {
        const item = row.effects[index];
        if (item.status !== "done" && handoffEffectIsCommercial(item.effect.kind)) {
          const cancelled = { ...item, status: "cancelled", reason: "human_handoff", policy: HANDOFF_FINALIZATION_POLICY, completedAt: FieldValue.serverTimestamp() };
          patch[`effects.${index}`] = cancelled; row.effects[index] = cancelled;
        }
      }
    }
    if (proof) await cancelUnattemptedHandoffAck(tx, context, proof);
    tx.update(ref, patch);
    return { row, done: false };
  });
  if (!admitted) return null;
  if (admitted.done) return completionResult(admitted.row);
  try {
  for (let index = 0; index < admitted.row.effectCount; index++) {
    if (["done", "cancelled"].includes(admitted.row.effects[index].status)) continue;
    await adminDb.runTransaction(async tx => {
      const snapshot = await tx.get(ref), row = snapshot.data()!; validate(row, context);
      await boundSource(tx, context, row);
      if (row.leaseToken !== token || row.status !== "processing" || row.leaseUntil.toMillis() <= Date.now()) throw new HandlerContinuationReviewError();
      tx.update(ref, { [`effects.${index}.status`]: "processing" });
    });
    await execute(admitted.row.effects[index].effect, `${ref.id}:${index}`, admitted.row.handoffProof);
    const finalized = await adminDb.runTransaction(async tx => {
      const row = (await tx.get(ref)).data();
      if (!row || row.leaseToken !== token || row.status !== "processing") throw new HandlerContinuationReviewError();
      validate(row, context);
      await boundSource(tx, context, row);
      if (row.effects[index].status !== "processing" || row.planDigest !== admitted.row.planDigest) throw new HandlerContinuationReviewError();
      // Persist the last receipt and close its job atomically. Handoffs still
      // require the separate reconciliation and acknowledgement proof below.
      const complete = row.result.decision !== "handoff" &&
        Object.entries(row.effects as Record<string, { status: string }>).every(([key, item]) =>
          key === String(index) || item.status === "done");
      tx.update(ref, { [`effects.${index}.status`]: "done", [`effects.${index}.completedAt`]: FieldValue.serverTimestamp(),
        ...(complete ? { status: "done", leaseToken: null, leaseUntil: null,
          completedAt: FieldValue.serverTimestamp(), finalizedAt: FieldValue.serverTimestamp() } : {}) });
      return complete;
    });
    if (finalized) return completionResult(admitted.row);
  }
  await adminDb.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row || row.leaseToken !== token || row.status !== "processing") throw new HandlerContinuationReviewError();
    const { proof } = await boundSource(tx, context, row);
    validate(row, context);
    if (Object.values(row.effects as Record<string, { status: string }>).some(item => item.status !== "done" && !(proof && item.status === "cancelled"))) throw new HandlerContinuationReviewError();
    const review = proof?.acknowledgementOutcome === "unknown_reconciliation_required";
    tx.update(ref, { status: review ? "reconciliation_required" : "done", leaseToken: null, leaseUntil: null,
      completedAt: review ? null : FieldValue.serverTimestamp(), finalizedAt: FieldValue.serverTimestamp(),
      ...(proof ? { handoffFinalization: { protocolVersion: 1, policy: HANDOFF_FINALIZATION_POLICY,
        meaning: "observations_complete_pending_commercial_effects_cancelled", ...proof } } : {}) });
  });
  return completionResult(admitted.row);
  } catch (error) {
    await adminDb.runTransaction(async tx => {
      const row = (await tx.get(ref)).data();
      if (row?.leaseToken === token && row.status === "processing") tx.update(ref, { status: "pending", leaseToken: null, leaseUntil: null, updatedAt: FieldValue.serverTimestamp() });
    });
    throw error;
  }
}

/** Recovery is deliberately restricted to a frozen, acknowledged handoff.
 * It never executes commercial effects or acquires another incoming turn. */
export async function resumeConfirmedHandoffEffects(context: Context) {
  const row = (await adminDb.collection("jobs").doc(id(context)).get()).data();
  if (!row || row.result?.decision !== "handoff" || !["pending", "processing"].includes(row.status)) return null;
  if (row.status === "processing" && row.leaseUntil?.toMillis?.() > Date.now()) return null;
  const proof = await adminDb.runTransaction(async tx => {
    validate(row, context);
    const binding = await source(tx, context, true);
    if (Object.entries(binding).some(([key, value]) => key !== "commercialSelectionId" && row[key] !== value)) throw new HandlerContinuationReviewError();
    return readHandoffDisposition(tx, context, binding, row.preparedHandoff?.delivery, row.handoffProof);
  });
  if (!proof) return null;
  return resumeHandlerEffects(context);
}

export async function processPendingHandoffFinalizations(input?: { tenantId?: string; limit?: number }) {
  const limit = Math.min(20, Math.max(1, Math.round(input?.limit || 10)));
  let query = adminDb.collection("jobs").where("type", "==", type).where("result.decision", "==", "handoff")
    .where("status", "in", ["pending", "processing"]);
  if (input?.tenantId) query = query.where("tenantId", "==", input.tenantId);
  const rows = await query.limit(limit).get(); let completed = 0, reconciled = 0, failed = 0;
  for (const doc of rows.docs) {
    const row = doc.data();
    try { if (await resumeConfirmedHandoffEffects({ tenantId: row.tenantId, chatId: row.chatId, messageId: row.messageId })) completed++; }
    catch {
      if ((await doc.ref.get()).data()?.status === "reconciliation_required") reconciled++;
      else failed++;
    }
  }
  return { scanned: rows.size, completed, reconciled, failed };
}
