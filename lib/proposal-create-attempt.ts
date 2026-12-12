type AttemptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const proposalCreateRequestId = /^[A-Za-z0-9_-]{8,128}$/;

export type ProposalCreateRecovery =
  | { state: "unconfirmed" }
  | { state: "unavailable" }
  | { state: "saved"; proposalId: string; leadId: string };

function storageKey(tenantId: string, userId: string) {
  if (!tenantId || !userId) throw new Error("Conta da proposta nao identificada.");
  return `altum:proposal-create:v1:${JSON.stringify([tenantId, userId])}`;
}
export function readProposalCreateAttempt(storage: AttemptStorage, tenantId: string, userId: string) {
  const stored = storage.getItem(storageKey(tenantId, userId));
  if (stored !== null && !proposalCreateRequestId.test(stored)) {
    throw new Error("Tentativa anterior precisa de revisao antes de criar outra proposta.");
  }
  return stored;
}

/** Keep only the opaque attempt identifier to recover an interrupted save. */
export function getProposalCreateAttempt(storage: AttemptStorage, tenantId: string, userId: string, makeId: () => string = () => crypto.randomUUID()) {
  const stored = readProposalCreateAttempt(storage, tenantId, userId);
  if (stored !== null) return stored;
  const requestId = makeId();
  if (!proposalCreateRequestId.test(requestId)) throw new Error("Identificador de proposta invalido.");
  const key = storageKey(tenantId, userId);
  storage.setItem(key, requestId);
  if (storage.getItem(key) !== requestId) throw new Error("Nao foi possivel proteger a criacao. Verifique o armazenamento do navegador.");
  return requestId;
}
export function completeProposalCreateAttempt(storage: AttemptStorage, tenantId: string, userId: string, requestId: string) {
  const key = storageKey(tenantId, userId);
  if (storage.getItem(key) === requestId) storage.removeItem(key);
}
