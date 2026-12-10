import "server-only";

import { createHash } from "node:crypto";
import { FieldValue, type Transaction, type WriteBatch } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";

export const WHATSAPP_CAMPAIGN_PHONE_OPT_OUT = "Este número está bloqueado para campanhas no WhatsApp.";

export function campaignPhoneOptOutRef(tenantId: string, phone: string) {
  const digits = normalizePhone(phone);
  if (!tenantId || /@g\.us$/i.test(phone.trim()) || !/^[1-9]\d{9,14}$/.test(digits)) return null;
  const key = createHash("sha256").update(JSON.stringify([tenantId, digits])).digest("hex");
  return adminDb.collection("whatsapp_campaign_opt_outs_internal").doc(key);
}

export function appendCampaignPhoneOptOut(batch: WriteBatch | Transaction, input: {
  tenantId: string;
  phone: string;
  source: "whatsapp_keyword" | "crm_import";
  sourceId: string;
}) {
  const ref = campaignPhoneOptOutRef(input.tenantId, input.phone);
  if (!ref) return false;
  batch.set(ref, {
    tenantId: input.tenantId,
    source: input.source,
    sourceId: input.sourceId,
    recordedAt: FieldValue.serverTimestamp(),
  });
  return true;
}

export async function hasCampaignPhoneOptOut(tenantId: string, phone: string, tx?: Transaction) {
  const ref = campaignPhoneOptOutRef(tenantId, phone);
  return ref ? (await (tx ? tx.get(ref) : ref.get())).exists : false;
}
