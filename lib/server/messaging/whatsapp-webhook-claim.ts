import { createHash } from "node:crypto";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

type ClaimIdentity = { tenantId: string; phoneNumberId: string; inboundEventKey: string };

function webhookClaimRefs({ tenantId, phoneNumberId, inboundEventKey }: ClaimIdentity, db: Firestore) {
  const claims = db.collection("whatsapp_webhook_events");
  const composite = `${tenantId}_${phoneNumberId}_${inboundEventKey}`;
  const legacyId = composite.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 220);
  // Keep the existing key when the complete, scoped event digest is already intact.
  if (legacyId === composite && /^inbound_event_[a-f0-9]{64}$/.test(inboundEventKey)) return { ref: claims.doc(legacyId) };
  const digest = createHash("sha256").update(JSON.stringify([tenantId, phoneNumberId, inboundEventKey])).digest("hex");
  return { ref: claims.doc(`claim_v2_${digest}`), legacy: claims.doc(legacyId) };
}

export function whatsappWebhookEventRef(tenantId: string, phoneNumberId: string, inboundEventKey: string) {
  return webhookClaimRefs({ tenantId, phoneNumberId, inboundEventKey }, adminDb).ref;
}

export function isProcessedWhatsAppWebhookClaim(data?: FirebaseFirestore.DocumentData) {
  return ["processed", "processed_out_of_order", "processed_opt_out", "identity_review"].includes(String(data?.status || "").toLowerCase());
}

export function isLiveWhatsAppWebhookClaim(data?: FirebaseFirestore.DocumentData) {
  if (String(data?.status || "").toLowerCase() !== "claimed") return false;
  const value = data?.claimedAt;
  const claimedAt = value instanceof Date ? value.getTime() : value?.toDate?.()?.getTime() ?? Number(value?._seconds) * 1000;
  return Date.now() - claimedAt <= 5 * 60_000;
}

export async function readWhatsAppWebhookClaim(input: ClaimIdentity, options: { tx?: Transaction; db?: Firestore } = {}) {
  const db = options.db ?? adminDb;
  const { ref, legacy } = webhookClaimRefs(input, db);
  const refs = legacy ? [ref, legacy] : [ref];
  const [current, previous] = await (options.tx ? options.tx.getAll(...refs) : db.getAll(...refs));
  const matches = (data?: FirebaseFirestore.DocumentData) => data?.tenantId === input.tenantId &&
    data.phoneNumberId === input.phoneNumberId && data.metaMessageId === input.inboundEventKey;
  const stored = current.data();
  if (stored && !matches(stored)) throw new Error("whatsapp_webhook_claim_scope_mismatch");
  const old = previous?.data();
  const candidates = [stored, matches(old) ? old : undefined];
  const data = candidates.find(isProcessedWhatsAppWebhookClaim) ?? candidates.find(isLiveWhatsAppWebhookClaim) ?? candidates[0] ?? candidates[1];
  const matchedRef = data === stored ? current.ref : previous?.ref;
  return { ref, currentExists: current.exists, data, matchedRef };
}
