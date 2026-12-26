import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone, normalizePhoneBR } from "@/app/lib/server/phone";
import { createHash } from "node:crypto";
import type { CanonicalInboundEvent } from "./inbound-event";

export class IntakeIdentityConflict extends Error {
  constructor(message: string, readonly reason: "missing" | "conflict" | "ambiguous" = "conflict") {
    super(message);
  }
}

// A contact profile or direct phone hit must not bypass a previous CRM binding.
export async function verifyInboundPhone(tenantId: string, from: string, international: boolean, candidate?: string | null) {
  const phone = (international ? normalizePhone : normalizePhoneBR)(from);
  const id = "intake_identity_" + createHash("sha256").update(JSON.stringify([tenantId,"telefone",phone])).digest("hex");
  const bound = await adminDb.collection("lead_identities").doc(id).get();
  if (!bound.exists) return;
  const value = bound.data()!;
  if (value.kind !== "intake_identity" || value.protocolVersion !== 1 || value.tenantId !== tenantId ||
    value.field !== "telefone" || typeof value.leadId !== "string" || !/^[^/]{1,220}$/.test(value.leadId))
    throw new IntakeIdentityConflict("Vínculo inválido.");
  const lead = await adminDb.collection("leads").doc(value.leadId).get();
  if (!lead.exists) throw new IntakeIdentityConflict("Cadastro ausente.", "missing");
  const normalize = lead.get("phoneIncludesCountryCode") === true || international ? normalizePhone : normalizePhoneBR;
  if (lead.get("tenantId") !== tenantId || normalize(String(lead.get("telefone") || "")) !== phone ||
    (candidate && candidate !== lead.id)) throw new IntakeIdentityConflict("Cadastro divergente.");
}

export async function holdIdentityConflict(ref: DocumentReference | null, event: CanonicalInboundEvent,
  conflict: IntakeIdentityConflict, privateOwner: string | null, attempt: number | undefined) {
  if (!ref || !attempt) throw new Error("MISSING_ADMISSION_RECEIPT");
  const review = adminDb.collection("inbox_identity_reviews").doc(ref.id);
  await adminDb.runTransaction(async tx => {
    const receipt = await tx.get(ref);
    if (!receipt.exists || receipt.get("tenantId") !== event.tenantId || receipt.get("metaMessageId") !== event.eventKey)
      throw new Error("REVIEW_SCOPE_CHANGED");
    if (receipt.get("status") === "identity_review") return;
    if (receipt.get("status") !== "claimed" || receipt.get("attempts") !== attempt || receipt.get("admissionId"))
      throw new Error("REVIEW_CLAIM_CHANGED");
    // PII stays off the tenant-readable receipt. Never persist raw gateway payloads or signed URLs.
    tx.create(review, {
      tenantId:event.tenantId, channelId:event.channelId, privateOwner, status:"pending", reason:conflict.reason,
      receivedAt:new Date(event.receivedAtMs), createdAt:FieldValue.serverTimestamp(), contact:event.senderExternalId,
      text:event.text, messageType:event.messageType, providerEventId:event.providerEventId,
      mediaIds:event.attachments.map(item=>item.providerMediaId).filter(Boolean),
    });
    tx.update(ref, {status:"identity_review",lastError:FieldValue.delete(),updatedAt:FieldValue.serverTimestamp()});
  });
  return {status:"identity_review"};
}
