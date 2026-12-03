import { getCommercialAction } from "./action-store";
import { getCommercialCase } from "./case-store";
import { proposeVerifiedCatalogMediaAction } from "./catalog-media-action";
import { nextCatalogPhotoActionId } from "./catalog-photo-series";
import { executeCommercialMediaAction, repairCommercialMediaProjection } from "./media-executor";

type PhotoDeliveryTarget = {
  tenantId: string; caseId: string; roleId: string; expectedActivationCertificateId?: string;
};

export async function deliverRemainingCatalogPhotos(input: PhotoDeliveryTarget, previousActionId: string,
  sendMedia: typeof executeCommercialMediaAction = executeCommercialMediaAction) {
  let latestResult: { status: "action_processed"; actionId: string;
    sendStatus: Awaited<ReturnType<typeof executeCommercialMediaAction>>["status"] } | undefined;
  for (let step = 0; step < 2; step++) {
    const previousTarget = { tenantId: input.tenantId, caseId: input.caseId, actionId: previousActionId };
    const previous = await getCommercialAction(previousTarget);
    const proof = previous?.catalogMediaProof;
    if (!previous || previous.roleId !== input.roleId || previous.authority !== "execute" ||
        !["accepted", "delivered"].includes(previous.status) || proof?.source !== "shopify_variant_media" ||
        !proof.series?.remainingMediaIds.length) break;
    const [mediaId, ...remainingMediaIds] = proof.series.remainingMediaIds;
    const target = { ...previousTarget, actionId: nextCatalogPhotoActionId(previous.actionId, mediaId) };
    const expectedVersion = previous.caseVersion + 1;
    let [action, current] = await Promise.all([getCommercialAction(target), getCommercialCase(input)]);
    if (action && action.status !== "proposed") {
      if (!["accepted", "delivered"].includes(action.status)) {
        return { status: "already_processed" as const, actionId: action.actionId, actionStatus: action.status };
      }
      previousActionId = action.actionId;
      continue;
    }
    if (!action && current?.version === previous.caseVersion) {
      try {
        await repairCommercialMediaProjection(previousTarget);
      } catch {
        return { status: "catalog_photo_projection_pending" as const };
      }
      current = await getCommercialCase(input);
    }
    if (current?.version !== (action?.caseVersion ?? expectedVersion) || current.humanOverride ||
        current.owner?.kind !== previous.requestedBy.kind || current.owner.id !== previous.requestedBy.id) break;
    if (!action) {
      try {
        const proposed = await proposeVerifiedCatalogMediaAction({ ...target, expectedVersion,
          targetId: previous.targetId, requestedBy: previous.requestedBy, roleId: previous.roleId,
          expectedActivationCertificateId: input.expectedActivationCertificateId,
          taskId: proof.taskId, mediaId, productId: proof.productId, variantId: proof.variantId,
          series: { remainingMediaIds, afterActionId: previous.actionId } });
        action = proposed.action;
      } catch (error) {
        if ((await getCommercialCase(input))?.version !== expectedVersion) break;
        throw error;
      }
    }
    if (action.status !== "proposed") {
      return { status: "already_processed" as const, actionId: action.actionId, actionStatus: action.status };
    }
    const sent = await sendMedia(target);
    latestResult = { status: "action_processed", actionId: action.actionId, sendStatus: sent.status };
    if (sent.status !== "accepted") break;
    previousActionId = action.actionId;
  }
  return latestResult ?? { status: "idle" as const };
}
