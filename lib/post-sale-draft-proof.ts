export type PostSaleDraftProof = { taskId: string; sourceEventId: string; taskRevision: string };

export function normalizePostSaleDraftProof(value: unknown): PostSaleDraftProof | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { taskId, sourceEventId, taskRevision } = value as Partial<PostSaleDraftProof>;
  if (typeof taskId !== "string" || !/^[^/\s]{1,180}$/.test(taskId) ||
      typeof sourceEventId !== "string" || !/^[^/\s]{1,240}$/.test(sourceEventId) ||
      typeof taskRevision !== "string" || !/^\d{1,12}:\d{1,9}$/.test(taskRevision)) return null;
  return { taskId, sourceEventId, taskRevision };
}

export function samePostSaleDraftProof(a?: PostSaleDraftProof | null, b?: PostSaleDraftProof | null) {
  return a?.taskId === b?.taskId && a?.sourceEventId === b?.sourceEventId && a?.taskRevision === b?.taskRevision;
}
