import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { catalogMediaPayloadHash, proposeCommercialAction,
  type CatalogMediaActionProof } from "./action-store";
import type { CaseOwner } from "./case-store";
import type { CatalogVariantMediaEvidence } from "./catalog-specialist";
import type { CatalogPhotoSeries } from "./catalog-photo-series";

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Prepares one exact catalog image for the authorized channel without sending it. */
export async function proposeVerifiedCatalogMediaAction(input: {
  tenantId: string; caseId: string; actionId: string; taskId: string; mediaId: string;
  productId: string; variantId: string;
  expectedVersion: number; targetId: string; requestedBy: CaseOwner; roleId: string;
  expectedActivationCertificateId?: string;
  series?: CatalogPhotoSeries;
}, db: Firestore = adminDb) {
  const caseRef = db.collection("commercial_cases_v1").doc(hash(input.tenantId, input.caseId));
  const [caseSnap, taskSnap] = await Promise.all([
    caseRef.get(), caseRef.collection("tasks").doc(hash(input.taskId)).get(),
  ]);
  const state = caseSnap.data(), task = taskSnap.data();
  const evidence = task?.result as CatalogVariantMediaEvidence | undefined;
  if (state?.tenantId !== input.tenantId || state.caseId !== input.caseId ||
      state.routeActive === false || state.version !== input.expectedVersion ||
      task?.tenantId !== input.tenantId || task.caseId !== input.caseId ||
      task.taskId !== input.taskId || task.status !== "completed" ||
      (!input.series?.afterActionId && task.completedCaseVersion !== input.expectedVersion) ||
      evidence?.source !== "shopify_variant_media" || evidence.mediaState !== "images" ||
      evidence.productId !== input.productId || evidence.variantId !== input.variantId ||
      !evidence.variantFound || !evidence.mediaComplete || !evidence.connectionLease) {
    throw new Error("catalog_media_action_source_unavailable");
  }
  const image = evidence.images.find((item) => item.mediaId === input.mediaId);
  if (!image) throw new Error("catalog_media_not_in_selected_variant");
  const proof: CatalogMediaActionProof = { source: "shopify_variant_media", taskId: input.taskId,
    selectionSourceId: evidence.selectionSourceId, connectionId: evidence.connectionId, connectionLease: evidence.connectionLease,
    productId: evidence.productId, variantId: evidence.variantId,
    mediaId: image.mediaId, mediaUrl: image.url, checkedAt: evidence.checkedAt,
    ...(input.series ? { series: input.series } : {}) };
  return proposeCommercialAction({ tenantId: input.tenantId, caseId: input.caseId,
    actionId: input.actionId, expectedVersion: input.expectedVersion, kind: "send_media",
    targetId: input.targetId, requestedBy: input.requestedBy, roleId: input.roleId,
    expectedActivationCertificateId: input.expectedActivationCertificateId,
    payloadHash: catalogMediaPayloadHash(proof), catalogMediaProof: proof }, db);
}
