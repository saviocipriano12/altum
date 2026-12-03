import { createHash } from "node:crypto";

export type CatalogPhotoSeries = {
  remainingMediaIds: string[];
  afterActionId?: string;
};

const workPrefix = "catalog-photo-series:";

export function nextCatalogPhotoActionId(previousActionId: string, mediaId: string) {
  const key = createHash("sha256").update(JSON.stringify([previousActionId, mediaId])).digest("hex");
  return "catalog-photo-" + key;
}

export function catalogPhotoWorkSource(actionId: string) {
  return workPrefix + actionId;
}

export function catalogPhotoPredecessor(sourceId: string) {
  const actionId = sourceId.startsWith(workPrefix) ? sourceId.slice(workPrefix.length) : "";
  return /^(?:decision-|catalog-photo-)[a-f0-9]{64}$/.test(actionId) ? actionId : null;
}
