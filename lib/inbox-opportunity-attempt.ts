type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type InboxOpportunityScope = { tenantId: string; chatId: string; userId: string };
export type InboxOpportunityAttempt =
  | { kind: "selection"; requestId: string; revision: string; leadId: string }
  | { kind: "relationship"; requestId: string; revision: string }
  | { kind: "creation"; requestId: string; sourceLeadId: string; sourceRevision: string; title: string; ownerUserId?: string }
  | { kind: "managed"; requestId: string; expectedLeadId: string | null; targetLeadId: string | null;
      expectedRouteVersion: number; expectedCaseVersion: number; createTitle?: string };
const id = (value: unknown): value is string => typeof value === "string" && !!value && value.length <= 180 &&
  value === value.trim() && !/[\/\u0000-\u001f\u007f]/.test(value) && value !== "." && value !== "..";
const revision = (value: unknown): value is string => typeof value === "string" && /^\d+:\d{1,9}$/.test(value);
const title = (value: unknown): value is string => typeof value === "string" && !!value.trim() && value === value.trim() && value.length <= 180;
const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const invalid = () => new Error("A alteração anterior precisa ser conferida antes de iniciar outra nesta conversa.");
function checked(value: unknown): InboxOpportunityAttempt {
  const row = value as InboxOpportunityAttempt;
  if (!row || typeof row !== "object" || !id(row.requestId)) throw invalid();
  if (row.kind === "selection" && revision(row.revision) && id(row.leadId))
    return { kind: row.kind, requestId: row.requestId, revision: row.revision, leadId: row.leadId };
  if (row.kind === "relationship" && revision(row.revision)) return { kind: row.kind, requestId: row.requestId, revision: row.revision };
  if (row.kind === "creation" && id(row.sourceLeadId) && revision(row.sourceRevision) && title(row.title) && (row.ownerUserId === undefined || id(row.ownerUserId)))
    return { kind: row.kind, requestId: row.requestId, sourceLeadId: row.sourceLeadId, sourceRevision: row.sourceRevision, title: row.title,
      ...(row.ownerUserId ? { ownerUserId: row.ownerUserId } : {}) };
  if (row.kind === "managed" && (row.expectedLeadId === null || id(row.expectedLeadId)) &&
      (row.targetLeadId === null || id(row.targetLeadId)) && positive(row.expectedRouteVersion) && positive(row.expectedCaseVersion) &&
      (row.createTitle === undefined || row.targetLeadId === null && row.expectedLeadId === null && title(row.createTitle)))
    return { kind: row.kind, requestId: row.requestId, expectedLeadId: row.expectedLeadId, targetLeadId: row.targetLeadId,
      expectedRouteVersion: row.expectedRouteVersion, expectedCaseVersion: row.expectedCaseVersion,
      ...(row.createTitle ? { createTitle: row.createTitle } : {}) };
  throw invalid();
}
function key(scope: InboxOpportunityScope) {
  if (![scope.tenantId, scope.chatId, scope.userId].every(value => id(value))) throw invalid();
  return `cyprian:inbox-opportunity:v1:${JSON.stringify([scope.tenantId, scope.userId, scope.chatId])}`;
}
export function readInboxOpportunityAttempt(storage: StorageAccess, scope: InboxOpportunityScope) {
  const raw = storage.getItem(key(scope));
  if (raw === null) return null;
  if (raw.length > 4000) throw invalid();
  try { return checked(JSON.parse(raw)); } catch { throw invalid(); }
}
export function saveInboxOpportunityAttempt(storage: StorageAccess, scope: InboxOpportunityScope, attempt: InboxOpportunityAttempt) {
  const normalized = checked(attempt), previous = readInboxOpportunityAttempt(storage, scope);
  if (previous && JSON.stringify(previous) !== JSON.stringify(normalized)) throw invalid();
  const serialized = JSON.stringify(normalized);
  storage.setItem(key(scope), serialized);
  if (storage.getItem(key(scope)) !== serialized) throw new Error("Não foi possível guardar esta tentativa no navegador. Nenhuma alteração foi enviada.");
  return normalized;
}
export function completeInboxOpportunityAttempt(storage: StorageAccess, scope: InboxOpportunityScope, attempt: InboxOpportunityAttempt) {
  const current = readInboxOpportunityAttempt(storage, scope);
  if (current?.requestId === attempt.requestId && JSON.stringify(current) === JSON.stringify(checked(attempt))) storage.removeItem(key(scope));
}
/** Never restore a URL or HTTP method from browser storage. */
export function inboxOpportunityRequest(scope: InboxOpportunityScope, value: InboxOpportunityAttempt) {
  key(scope);
  const attempt = checked(value), base = `/api/tenant/${encodeURIComponent(scope.tenantId)}`;
  if (attempt.kind === "creation") return { url: `${base}/leads/${encodeURIComponent(attempt.sourceLeadId)}/opportunities`, method: "POST",
    body: { requestId: attempt.requestId, expectedSourceRevision: attempt.sourceRevision, title: attempt.title,
      ...(attempt.ownerUserId ? { ownerUserId: attempt.ownerUserId } : {}) } };
  const path = `${base}/chats/${encodeURIComponent(scope.chatId)}`;
  if (attempt.kind === "selection") return { url: `${path}/commercial-context`, method: "PATCH",
    body: { revision: attempt.revision, requestId: attempt.requestId, mode: "opportunity", leadId: attempt.leadId } };
  if (attempt.kind === "relationship") return { url: `${path}/commercial-context`, method: "PATCH",
    body: { revision: attempt.revision, requestId: attempt.requestId, mode: "relationship", leadId: null } };
  return { url: `${path}/commercial-opportunity`, method: "POST", body: { switchId: attempt.requestId,
    expectedLeadId: attempt.expectedLeadId, targetLeadId: attempt.targetLeadId, expectedRouteVersion: attempt.expectedRouteVersion,
    expectedCaseVersion: attempt.expectedCaseVersion, ...(attempt.createTitle ? { createTitle: attempt.createTitle } : {}) } };
}
