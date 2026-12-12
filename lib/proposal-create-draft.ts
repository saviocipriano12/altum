import { commercialRecordId } from "./client-commercial-navigation";
import { normalizeProposalCreation, proposalCreateFingerprintInput, proposalCreateRequestId, proposalCreateStatuses } from "./proposal-create-attempt";

export type ProposalDraftForm = {
  leadId: string;
  titulo: string;
  tipo: string;
  status: string;
  valorTotal: string;
  validade: string;
  resumo: string;
};
type Draft = { form: ProposalDraftForm; updatedAt: number; attemptId?: string };
export type ProposalDraftScope = { userId: string; tenantId: string; offerId: string | null };
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
const prefix = "cyprian:proposal-draft:v1:";
const lifetime = 24 * 60 * 60 * 1000;

function draftKey(scope: ProposalDraftScope, leadId: string) {
  return prefix + JSON.stringify([scope.userId, scope.tenantId, scope.offerId, leadId]);
}

function keyPrefix(...parts: (string | null)[]) {
  return prefix + JSON.stringify(parts).slice(0, -1) + ",";
}

function keys(storage: DraftStorage, scope?: Pick<ProposalDraftScope, "userId" | "tenantId">) {
  const start = scope ? keyPrefix(scope.userId, scope.tenantId) : prefix;
  const found: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(start)) found.push(key);
  }
  return found;
}

function readEntry(storage: DraftStorage, key: string): Draft | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  let draft: Draft | undefined;
  try { draft = JSON.parse(raw); } catch { /* Drop a malformed entry. */ }
  const form = draft?.form;
  if (!draft || !form || !Number.isFinite(draft.updatedAt) || draft.updatedAt > Date.now() || Date.now() - draft.updatedAt >= lifetime ||
      (form.leadId !== "" && !commercialRecordId(form.leadId)) || typeof form.titulo !== "string" || form.titulo.length > 180 ||
      typeof form.tipo !== "string" || form.tipo.length > 60 || !proposalCreateStatuses.includes(form.status) ||
      typeof form.valorTotal !== "string" || form.valorTotal.length > 40 || typeof form.validade !== "string" || form.validade.length > 40 ||
      typeof form.resumo !== "string" || form.resumo.length > 4000 || (draft.attemptId !== undefined &&
        (typeof draft.attemptId !== "string" || !proposalCreateRequestId.test(draft.attemptId)))) {
    storage.removeItem(key);
    return null;
  }
  const { leadId, titulo, tipo, status, valorTotal, validade, resumo } = form;
  return { updatedAt: draft.updatedAt, attemptId: draft.attemptId, form: { leadId, titulo, tipo, status, valorTotal, validade, resumo } };
}

export function readProposalDraft(storage: DraftStorage, scope: ProposalDraftScope, leadId?: string) {
  if (leadId !== undefined) {
    const key = draftKey(scope, leadId);
    const draft = readEntry(storage, key);
    return draft?.form.leadId === leadId ? draft : null;
  }
  const scopePrefix = keyPrefix(scope.userId, scope.tenantId, scope.offerId);
  let latest: Draft | null = null;
  for (const key of keys(storage, scope)) {
    if (!key.startsWith(scopePrefix)) continue;
    const draft = readEntry(storage, key);
    if (draft && key === draftKey(scope, draft.form.leadId) && (!latest || draft.updatedAt > latest.updatedAt)) latest = draft;
  }
  return latest;
}

export function writeProposalDraft(storage: DraftStorage, scope: ProposalDraftScope, form: ProposalDraftForm, attemptId?: string) {
  storage.setItem(draftKey(scope, form.leadId), JSON.stringify({ form, updatedAt: Date.now(), attemptId }));
}

export function removeProposalDraft(storage: DraftStorage, scope: ProposalDraftScope, leadId: string) {
  storage.removeItem(draftKey(scope, leadId));
}

export async function clearSavedProposalDrafts(
  storage: DraftStorage, scope: ProposalDraftScope, receipt: { requestId: string; fingerprint: string; leadId: string },
) {
  for (const key of keys(storage, scope)) {
    const raw = storage.getItem(key);
    const draft = readEntry(storage, key);
    if (draft?.attemptId !== receipt.requestId || draft.form.leadId !== receipt.leadId) continue;
    const payload = proposalCreateFingerprintInput(normalizeProposalCreation(draft.form));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)));
    const fingerprint = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
    if (fingerprint === receipt.fingerprint && storage.getItem(key) === raw) storage.removeItem(key);
  }
}

export function retainProposalDraftsForUser(storage: DraftStorage, userId?: string) {
  const userPrefix = userId ? keyPrefix(userId) : null;
  for (const key of keys(storage)) {
    if (!userPrefix || !key.startsWith(userPrefix)) storage.removeItem(key);
  }
}
