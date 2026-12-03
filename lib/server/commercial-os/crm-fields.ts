import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CommercialCrmFieldGroup } from "@/lib/commercial-operating-plan";

export type CommercialCrmBinding = { leadId: string; generation: string };
export type CommercialCrmField = { label: string; segment: string; planVersionId: string; planRevision: number };

export const commercialCrmFieldCollection = "commercial_case_fields_v1";
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function commercialCrmFieldRef(leadRef: FirebaseFirestore.DocumentReference, tenantId: string,
  caseId: string, generation: string) {
  return leadRef.collection(commercialCrmFieldCollection).doc(hash(tenantId, caseId, generation));
}

export function commercialCrmGeneration(snapshot: FirebaseFirestore.DocumentSnapshot) {
  const created = snapshot.createTime;
  const restored = snapshot.get("commercialCrmRestoredGeneration");
  if (typeof snapshot.get("restorationTrashId") === "string" && typeof restored === "string" &&
      /^\d+:\d{1,9}$/.test(restored)) return restored;
  return created ? `${created.seconds}:${created.nanoseconds}` : null;
}

export async function readCommercialCrmBinding(tx: Transaction, db: Firestore, tenantId: string, chat?: DocumentData) {
  const leadId = chat?.leadId;
  if (!chat || chat.tenantId !== tenantId || chat.isGroup === true || chat.groupJid || typeof leadId !== "string" ||
      !leadId || leadId.length > 240 || leadId.includes("/")) return null;
  const lead = await tx.get(db.collection("leads").doc(leadId));
  const generation = commercialCrmGeneration(lead);
  return lead.get("tenantId") === tenantId && generation ? { leadId, generation } : null;
}

export function matchesCommercialCrmBinding(a?: CommercialCrmBinding | null, b?: CommercialCrmBinding | null) {
  return !!a && !!b && a.leadId === b.leadId && a.generation === b.generation;
}

export async function prepareCommercialCrmField(tx: Transaction, db: Firestore, input: {
  tenantId: string; caseId: string; binding: CommercialCrmBinding; field: CommercialCrmField;
  key: string; value: string; revisionId: string; revision: number; evidenceSourceId: string;
  evidenceEventVersion: number; source: "customer" | "team";
}, loaded?: FirebaseFirestore.DocumentSnapshot) {
  const { tenantId, caseId, binding, key, field, ...fact } = input;
  const { leadId, generation } = binding;
  const ref = commercialCrmFieldRef(db.collection("leads").doc(leadId), tenantId, caseId, generation);
  const previous = (loaded ?? await tx.get(ref)).data();
  if (previous && (previous.tenantId !== tenantId || previous.leadId !== leadId ||
      previous.caseId !== caseId || previous.leadGeneration !== generation)) throw new Error("commercial_crm_field_scope_conflict");
  const values = previous?.fields || {};
  const fieldKey = hash(key);
  if (values[fieldKey] && values[fieldKey].revision >= fact.revision) throw new Error("commercial_crm_field_revision_conflict");
  return () => tx.set(ref, { tenantId, caseId, leadId, leadGeneration: generation,
    fields: { ...values, [fieldKey]: { key, ...field, ...fact } }, updatedAt: FieldValue.serverTimestamp() });
}

/** Values appear in the opportunity that actually received the message. */
export async function readCommercialCrmFields(tenantId: string, leadId: string, generation: string | null,
  db: Firestore = adminDb): Promise<CommercialCrmFieldGroup[]> {
  if (!generation) return [];
  const rows = await db.collection("leads").doc(leadId).collection(commercialCrmFieldCollection)
    .where("leadGeneration", "==", generation).limit(25).get();
  return rows.docs.filter((row) => row.get("tenantId") === tenantId && row.get("leadId") === leadId &&
    typeof row.get("caseId") === "string" && row.id === hash(tenantId, row.get("caseId"), generation))
    .flatMap((row) => {
      const fields = Object.values(row.get("fields") || {}).flatMap((item) => {
        const field = item as CommercialCrmFieldGroup["fields"][number];
        return field && typeof field.key === "string" && typeof field.label === "string" && typeof field.value === "string" &&
          Number.isSafeInteger(field.revision) && field.revision > 0 && ["customer", "team"].includes(field.source)
          ? [{ key: field.key, label: field.label, value: field.value, source: field.source, revision: field.revision }] : [];
      });
      const updatedAtMs = row.get("updatedAt")?.toMillis?.() || 0;
      return fields.length ? [{ caseId: row.get("caseId") as string, updatedAtMs, fields }] : [];
    }).sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}
