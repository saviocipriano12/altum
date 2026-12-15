import type { DocumentReference, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { assertPipelineStageExists, loadTenantPipelineInTransaction } from "@/lib/server/crm/pipeline";

/** Validate active destinations against the same funnel version as the write.
 * Pausing a broken rule must remain possible even when its funnel is invalid. */
export async function saveAutomationConfiguration(ref: DocumentReference, data: Record<string, unknown>, expectedVersion?: Timestamp) {
  await adminDb.runTransaction(async tx => {
    if (expectedVersion) {
      const current = await tx.get(ref);
      if (!current.exists || current.data()?.tenantId !== data.tenantId || !current.updateTime?.isEqual(expectedVersion)) {
        throw new RouteAuthError(409, "automation_changed", "Este fluxo mudou durante a edição. Atualize a lista antes de tentar novamente.");
      }
    }
    const moves = (Array.isArray(data.actions) ? data.actions : []).filter(action => action.type === "move_stage");
    if (data.enabled !== false && data.status !== "paused" && moves.length) {
      const { stages } = await loadTenantPipelineInTransaction(tx, String(data.tenantId));
      for (const action of moves) assertPipelineStageExists(stages, normalizePipelineStageId(action.stageId, ""));
    }
    if (expectedVersion) tx.set(ref, data, { merge: true }); else tx.create(ref, data);
  });
}
