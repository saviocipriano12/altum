import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

function id(value: string, field: string) {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

export function commercialProviderMessageBindingRef(input: {
  tenantId: string; phoneNumberId: string; externalMessageId: string;
}, db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), phoneNumberId = id(input.phoneNumberId, "phone_number_id");
  const externalMessageId = id(input.externalMessageId, "external_message_id");
  return db.collection("commercial_provider_message_bindings_v1").doc(createHash("sha256")
    .update(JSON.stringify([tenantId, phoneNumberId, externalMessageId])).digest("hex"));
}
