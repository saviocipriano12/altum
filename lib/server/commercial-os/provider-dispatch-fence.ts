import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

function id(value: string, field: string) {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

export function commercialProviderDispatchFenceRef(input: { tenantId: string; chatId: string },
  db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), chatId = id(input.chatId, "chat_id");
  return db.collection("commercial_provider_dispatch_fences_v1").doc(createHash("sha256")
    .update(JSON.stringify([tenantId, chatId])).digest("hex"));
}
