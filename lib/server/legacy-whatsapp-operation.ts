import "server-only";
import {createHash, randomUUID} from "node:crypto";
import {FieldValue} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {normalizeChatOutboundRequestId} from "@/lib/server/chat-outbound-idempotency";
import type {MessagingResult} from "@/lib/server/messaging/types";

type Row = FirebaseFirestore.DocumentData;
type Ref = FirebaseFirestore.DocumentReference;
export class LegacyWhatsAppOperationError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {super(message);}
}
const conflict = () => new LegacyWhatsAppOperationError("LEGACY_OPERATION_CONFLICT", 409,
  "Esta identificacao ja pertence a outra operacao. Atualize antes de tentar novamente.");
const pending = () => new LegacyWhatsAppOperationError("LEGACY_RECONCILIATION_REQUIRED", 409,
  "O envio anterior precisa de confirmacao. Nenhuma nova tentativa foi enviada.");
const millis = (value: unknown) => value && typeof value === "object" && "toMillis" in value &&
  typeof value.toMillis === "function" ? value.toMillis() : 0;

/** A logical request must carry its identity before an external effect. The
 * internal callers retain it when retrying the same failed operation. */
export function legacyWhatsAppRequestId(request: Request, bodyId: unknown) {
  const header = request.headers.get("idempotency-key");
  const value = bodyId ?? header;
  if (typeof value !== "string" || !value.trim()) throw new LegacyWhatsAppOperationError(
    "LEGACY_OPERATION_ID_REQUIRED", 400, "Identificacao da operacao obrigatoria. Atualize a pagina e tente novamente.");
  try {
    const id = normalizeChatOutboundRequestId(value);
    if (header && bodyId != null && normalizeChatOutboundRequestId(header) !== id) throw conflict();
    return id;
  } catch (error) {
    if (error instanceof LegacyWhatsAppOperationError) throw error;
    throw new LegacyWhatsAppOperationError("INVALID_OUTBOUND_REQUEST_ID", 400, "Identificacao de envio invalida.");
  }
}

export type LegacyWhatsAppOperation = {
  ref: Ref; id: string; actorId: string; fingerprint: string; nonce: string;
  mode: "send" | "finalize" | "completed"; data: Row;
};

/** Receipt identity does not depend on a newly created conversation's random
 * ID. A replay cannot create a new identity by racing destination resolution. */
export async function claimLegacyWhatsAppOperation(input: {
  kind: "direct" | "bulk_recipient" | "bulk_batch"; actorId: string; requestId: string; fingerprint: string;
}): Promise<LegacyWhatsAppOperation> {
  const id = "legacy_" + createHash("sha256").update(JSON.stringify([input.kind, input.actorId, input.requestId])).digest("hex");
  const ref = adminDb.collection("legacy_whatsapp_operations").doc(id), nonce = randomUUID();
  return adminDb.runTransaction<LegacyWhatsAppOperation>(async tx => {
    const snapshot = await tx.get(ref), data = snapshot.data() || {};
    if (snapshot.exists) {
      if (data.actorId !== input.actorId || data.kind !== input.kind || data.requestFingerprint !== input.fingerprint) throw conflict();
      if (data.status === "completed") return {ref,id,actorId:input.actorId,fingerprint:input.fingerprint,
        nonce:String(data.nonce || ""),mode:"completed",data};
      if (data.status === "provider_accepted") return {ref,id,actorId:input.actorId,fingerprint:input.fingerprint,
        nonce:String(data.nonce || ""),mode:"finalize",data};
      // A lease is not evidence that an external request failed. Even an
      // expired provider attempt stays held until explicitly reconciled.
      if (data.providerAttemptStartedAt || !["reserved", "failed_before_attempt"].includes(String(data.status))) throw pending();
      if (data.status === "reserved" && millis(data.leaseUntil) > Date.now()) throw new LegacyWhatsAppOperationError(
        "LEGACY_OPERATION_IN_PROGRESS", 409, "Esta operacao ainda esta em processamento.");
    }
    const next = {...data, kind:input.kind,actorId:input.actorId,clientRequestId:input.requestId,
      requestFingerprint:input.fingerprint,status:"reserved",nonce,leaseUntil:new Date(Date.now()+60_000),
      updatedAt:FieldValue.serverTimestamp(),...(snapshot.exists ? {} : {createdAt:FieldValue.serverTimestamp()})};
    tx.set(ref,next);
    return {ref,id,actorId:input.actorId,fingerprint:input.fingerprint,nonce,mode:"send",data:next};
  });
}

function sameClaim(operation: LegacyWhatsAppOperation, data: Row | undefined) {
  if (!data || data.actorId !== operation.actorId || data.requestFingerprint !== operation.fingerprint ||
      data.nonce !== operation.nonce) throw conflict();
  return data;
}

/** The caller tracks current source/actor/compliance and recipient reservation
 * here. Its prepared descriptor must contain business data, never credentials.
 * No provider is called in the transaction, including automatic retries. */
export async function beginLegacyWhatsAppAttempt(operation: LegacyWhatsAppOperation,
  prepare: (tx: FirebaseFirestore.Transaction) => Promise<Row>) {
  return adminDb.runTransaction(async tx => {
    const data = sameClaim(operation,(await tx.get(operation.ref)).data());
    if (data.status !== "reserved" || data.providerAttemptStartedAt || millis(data.leaseUntil) <= Date.now()) throw pending();
    const descriptor = await prepare(tx);
    tx.update(operation.ref,{descriptor,tenantId:descriptor.tenantId || null,status:"attempting",
      providerAttemptStartedAt:FieldValue.serverTimestamp(),providerAttemptNonce:operation.nonce,
      providerAttemptCount:Number(data.providerAttemptCount || 0)+1,updatedAt:FieldValue.serverTimestamp()});
    return descriptor;
  });
}

/** Save acceptance before local projections. If this confirmation itself is
 * lost, the durable attempted state prohibits another provider invocation. */
export async function acceptLegacyWhatsAppResult(operation: LegacyWhatsAppOperation, result: MessagingResult) {
  const externalMessageId = typeof result.externalMessageId === "string" ? result.externalMessageId.trim() : "";
  if (!externalMessageId || externalMessageId.length > 500) throw pending();
  await adminDb.runTransaction(async tx => {
    const data = sameClaim(operation,(await tx.get(operation.ref)).data());
    if (data.status === "provider_accepted" || data.status === "completed") {
      if (data.externalMessageId !== externalMessageId) throw conflict();
      return;
    }
    if (data.status !== "attempting" || data.providerAttemptNonce !== operation.nonce) throw pending();
    // Raw provider bodies/headers are unnecessary for recovery and may contain
    // sensitive material. Persist only the acknowledgement's typed identity.
    tx.update(operation.ref,{status:"provider_accepted",externalMessageId,provider:result.provider,
      providerAcceptedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
  });
}

/** All deterministic local documents and the completion receipt share this
 * commit. Concurrent finalizers cannot duplicate messages, counters or events. */
export async function finalizeLegacyWhatsAppOperation(operation: LegacyWhatsAppOperation,
  apply: (tx: FirebaseFirestore.Transaction, receipt: Row) => Promise<Row>) {
  return adminDb.runTransaction(async tx => {
    const data = sameClaim(operation,(await tx.get(operation.ref)).data());
    if (data.status === "completed") return data.result as Row;
    if (data.status !== "provider_accepted" || !data.externalMessageId) throw pending();
    const result = await apply(tx,data);
    tx.update(operation.ref,{status:"completed",result,completedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
    return result;
  });
}

/** Only a proven pre-attempt failure is retryable. This never clears an
 * external-attempt marker and never exposes raw provider errors or credentials. */
export async function noteLegacyWhatsAppFailure(operation: LegacyWhatsAppOperation) {
  await adminDb.runTransaction(async tx => {
    const data = sameClaim(operation,(await tx.get(operation.ref)).data());
    if (data.status === "completed") return;
    const beforeAttempt = data.status === "reserved" && !data.providerAttemptStartedAt;
    tx.update(operation.ref,{status:beforeAttempt ? "failed_before_attempt" :
      data.status === "provider_accepted" ? "provider_accepted" : "reconciliation_required",
      lastErrorCode:beforeAttempt ? "PRE_ATTEMPT_FAILURE" : data.status === "provider_accepted" ? "LOCAL_ACK_PENDING" : "PROVIDER_OUTCOME_UNCONFIRMED",
      updatedAt:FieldValue.serverTimestamp()});
  });
}
