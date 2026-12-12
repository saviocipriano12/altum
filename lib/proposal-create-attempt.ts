type AttemptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const proposalCreateRequestId = /^[A-Za-z0-9_-]{8,128}$/;

export type ProposalCreateRecovery =
  | { state: "unconfirmed" }
  | { state: "unavailable" }
  | { state: "saved"; proposalId: string; leadId: string; fingerprint: string };

export const proposalCreateStatuses = ["Rascunho", "Enviado", "Aprovado", "Perdido"];

export function normalizeProposalCreation(body: Partial<Record<"leadId" | "titulo" | "tipo" | "status" | "valorTotal" | "validade" | "resumo", unknown>>) {
  const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";
  const status = text(body.status, 40);
  const amount = Number(body.valorTotal);
  return {
    leadId: text(body.leadId, 160),
    titulo: text(body.titulo, 180),
    tipo: text(body.tipo, 60) || "Projeto unico",
    status: proposalCreateStatuses.includes(status) ? status : "Rascunho",
    valorTotal: Number.isFinite(amount) ? Number(amount.toFixed(2)) : null,
    validade: text(body.validade, 40) || null,
    resumo: text(body.resumo, 4000) || null,
  };
}

export function proposalCreateFingerprintInput(input: ReturnType<typeof normalizeProposalCreation>) {
  // Keep the original v1 receipt order so a pending attempt survives deployment.
  return JSON.stringify([input.leadId, input.titulo, input.tipo, input.status, input.valorTotal, input.validade, input.resumo]);
}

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
