import { createHash } from "node:crypto";
import { FieldValue, type DocumentReference, type Timestamp, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { assertPipelineStageExists, loadTenantPipelineInTransaction } from "@/lib/server/crm/pipeline";

export function automationConfigurationRevision(snapshot: DocumentSnapshot) {
  const stamp = (value?: Timestamp) => value ? `${value.seconds}:${value.nanoseconds}` : "";
  return `${stamp(snapshot.createTime)}|${stamp(snapshot.updateTime)}`;
}

type ConfigurationAttempt = { id: string; hash: string; actorId: string; mode: "create" | "update"; expectedRevision?: string };
function sorted(value: unknown, depth = 0): unknown {
  if (depth > 16) throw new RouteAuthError(400, "invalid_automation_attempt", "A configuração contém uma estrutura inválida.");
  if (Array.isArray(value)) return value.map(item => sorted(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, sorted(item, depth + 1)]));
  return value;
}
/** Old clients keep their existing contract. New clients bind each exact intent
 * to the authenticated actor and the version that was actually shown. */
export function automationConfigurationAttempt(tenantId: string, actorId: string, body: Record<string, unknown>, automationId?: string): ConfigurationAttempt | undefined {
  if (body.requestId === undefined) return undefined;
  if (typeof body.requestId !== "string" || !/^[a-zA-Z0-9_-]{12,100}$/.test(body.requestId)) throw new RouteAuthError(400, "invalid_automation_attempt", "Identificador da alteração inválido.");
  if (JSON.stringify(body).length > 64_000) throw new RouteAuthError(400, "invalid_automation_attempt", "A configuração excede o tamanho permitido.");
  const expectedRevision = body.expectedRevision;
  if (automationId && (typeof expectedRevision !== "string" || !/^\d+:\d{1,9}\|\d+:\d{1,9}$/.test(expectedRevision))) {
    throw new RouteAuthError(400, "invalid_automation_revision", "Atualize a lista antes de editar este fluxo.");
  }
  const mode = automationId ? "update" : "create";
  const id = createHash("sha256").update(JSON.stringify([tenantId, actorId, body.requestId])).digest("hex");
  const hash = createHash("sha256").update(JSON.stringify(sorted({ mode, automationId: automationId || null, body }))).digest("hex");
  return { id, hash, actorId, mode, ...(typeof expectedRevision === "string" ? { expectedRevision } : {}) };
}

/** Validate active destinations against the same funnel version as the write.
 * Pausing a broken rule must remain possible even when its funnel is invalid. */
export async function saveAutomationConfiguration(ref: DocumentReference, data: Record<string, unknown>, expectedVersion?: Timestamp, attempt?: ConfigurationAttempt) {
  return adminDb.runTransaction(async tx => {
    const receiptRef = attempt ? adminDb.collection("tenants").doc(String(data.tenantId)).collection("automation_configuration_receipts").doc(attempt.id) : null;
    const receipt = receiptRef ? await tx.get(receiptRef) : null;
    if (receipt?.exists) {
      const row = receipt.data()!;
      if (row.tenantId !== data.tenantId || row.actorId !== attempt!.actorId || row.hash !== attempt!.hash || row.automationId !== ref.id) {
        throw new RouteAuthError(409, "automation_attempt_mismatch", "Esta tentativa já foi usada para outra alteração. Confira o fluxo antes de continuar.");
      }
      const current = await tx.get(ref);
      return { automationId: ref.id, replayed: true, isCurrent: Boolean(current.exists && receipt.createTime?.isEqual(current.updateTime!)) };
    }
    if (expectedVersion) {
      const current = await tx.get(ref);
      if (!current.exists || current.data()?.tenantId !== data.tenantId || !current.updateTime?.isEqual(expectedVersion)) {
        throw new RouteAuthError(409, "automation_changed", "Este fluxo mudou durante a edição. Atualize a lista antes de tentar novamente.");
      }
      if (attempt?.expectedRevision && automationConfigurationRevision(current) !== attempt.expectedRevision) {
        throw new RouteAuthError(409, "automation_changed", "Este fluxo foi alterado desde que você abriu a edição. Sua versão não foi gravada.");
      }
    }
    const moves = (Array.isArray(data.actions) ? data.actions : []).filter(action => action.type === "move_stage");
    if (data.enabled !== false && data.status !== "paused" && moves.length) {
      const { stages } = await loadTenantPipelineInTransaction(tx, String(data.tenantId));
      for (const action of moves) assertPipelineStageExists(stages, normalizePipelineStageId(action.stageId, ""));
    }
    if (expectedVersion) tx.set(ref, data, { merge: true }); else tx.create(ref, data);
    if (receiptRef && attempt) tx.create(receiptRef, { tenantId: data.tenantId, actorId: attempt.actorId, hash: attempt.hash,
      mode: attempt.mode, automationId: ref.id, createdAt: FieldValue.serverTimestamp() });
    return { automationId: ref.id, replayed: false, isCurrent: true };
  });
}
