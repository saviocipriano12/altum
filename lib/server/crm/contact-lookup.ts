import { createHash } from "node:crypto";
import { FieldPath } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone, normalizePhoneBR } from "@/app/lib/server/phone";

const CRM_CONTACT_LOOKUP_VERSION = 1;

function lookupScope(tenantId: string) {
  return `${CRM_CONTACT_LOOKUP_VERSION}:${tenantId}`;
}
const contactMatchFields = ["tenantId", "email", "telefone", "phoneIncludesCountryCode",
  "assignedTo", "ownerId", "ownerUserId", "assignedUserId", "responsavelId", "channelScope", "channelOwnerUserId"];

type ContactIdentity = { email: string; phone: string };
type MatchOptions = { exceptLeadId?: string; phoneLength?: 40 | 60 };

function trim(value: unknown, length: number) {
  return typeof value === "string" ? value.trim().slice(0, length) : "";
}

function storedIdentity(record: FirebaseFirestore.DocumentData, phoneLength: number): ContactIdentity {
  const phone = trim(record.telefone, phoneLength);
  return {
    email: trim(record.email, 180).toLowerCase(),
    phone: record.phoneIncludesCountryCode === true ? normalizePhone(phone) : normalizePhoneBR(phone),
  };
}

function identityToken(tenantId: string, kind: string, value: string) {
  return createHash("sha256").update(JSON.stringify([tenantId, kind, value])).digest("hex");
}

function identityTokens(tenantId: string, identity: ContactIdentity, phoneLength: number) {
  const tokens: string[] = [];
  if (identity.email) tokens.push(identityToken(tenantId, "email", identity.email));
  if (identity.phone) tokens.push(identityToken(tenantId, `phone:${phoneLength}`, identity.phone));
  return tokens;
}

/** Store the normalized lookup alongside the source values in the same write. */
export function crmContactLookupFields(record: FirebaseFirestore.DocumentData) {
  const { tenantId } = record;
  if (typeof tenantId !== "string" || !tenantId) return {};
  const primary = storedIdentity(record, 60);
  const legacyEdit = storedIdentity(record, 40);
  return {
    crmContactLookupScope: lookupScope(tenantId),
    crmContactLookupTokens: [
      ...identityTokens(tenantId, primary, 60),
      ...(legacyEdit.phone ? [identityToken(tenantId, "phone:40", legacyEdit.phone)] : []),
    ],
  };
}

export function crmContactLookupForPatch(record: FirebaseFirestore.DocumentData, patch: FirebaseFirestore.DocumentData) {
  return ["email", "telefone", "phoneIncludesCountryCode"].some(field => field in patch)
    ? crmContactLookupFields({ ...record, ...patch }) : {};
}

export function crmContactLookupMatches(record: FirebaseFirestore.DocumentData) {
  const expected = crmContactLookupFields(record);
  const saved = record.crmContactLookupTokens;
  return Boolean(expected.crmContactLookupTokens && record.crmContactLookupScope === expected.crmContactLookupScope
    && Array.isArray(saved) && saved.length === expected.crmContactLookupTokens.length
    && expected.crmContactLookupTokens.every((value, index) => value === saved[index]));
}

/** Use the index when the entire tenant has entries. Incomplete legacy data keeps
 * using the same normalized comparison until the backfill has covered it. */
export async function readCrmContactAdmission(tx: FirebaseFirestore.Transaction, tenantId: string,
  identity: ContactIdentity, { exceptLeadId, phoneLength = 60 }: MatchOptions = {}) {
  const leads = adminDb.collection("leads").where("tenantId", "==", tenantId);
  const tokens = identityTokens(tenantId, identity, phoneLength);
  if (!tokens.length) return { count: (await tx.get(leads.count())).data().count, duplicate: undefined };
  const [totalSnapshot, indexedSnapshot] = await Promise.all([
    tx.get(leads.count()),
    tx.get(leads.where("crmContactLookupScope", "==", lookupScope(tenantId)).count()),
  ]);
  const total = totalSnapshot.data().count;
  if (!total) return { count: total, duplicate: undefined };
  const indexed = indexedSnapshot.data().count;
  const candidates = total === indexed
    ? adminDb.collection("leads").where("crmContactLookupTokens", "array-contains-any", tokens)
    : leads;
  const snapshot = await tx.get(candidates.select(...contactMatchFields));
  const duplicate = snapshot.docs.find(doc => {
    const data = doc.data();
    if (doc.id === exceptLeadId || data.tenantId !== tenantId) return false;
    const stored = storedIdentity(data, phoneLength);
    return Boolean((identity.email && stored.email === identity.email) || (identity.phone && stored.phone === identity.phone));
  });
  return { count: total, duplicate };
}

/** Recompute in the transaction so a simultaneous edit cannot publish stale keys. */
export async function backfillCrmContactLookupPage(tenantId: string, cursor: string | undefined, apply: boolean) {
  const size = 150;
  let query = adminDb.collection("leads").where("tenantId", "==", tenantId).orderBy(FieldPath.documentId())
    .select("tenantId", "email", "telefone", "phoneIncludesCountryCode", "crmContactLookupScope", "crmContactLookupTokens")
    .limit(size);
  if (cursor) query = query.startAfter(cursor);
  return adminDb.runTransaction(async tx => {
    const page = await tx.get(query);
    const pending = page.docs.filter(doc => !crmContactLookupMatches(doc.data()));
    if (apply) {
      for (const doc of pending) tx.update(doc.ref, crmContactLookupFields(doc.data()));
    }
    return { inspected: page.size, pending: pending.length, nextCursor: page.size === size ? page.docs.at(-1)?.id : undefined };
  }, apply ? { readOnly: false } : { readOnly: true });
}
