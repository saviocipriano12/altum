import { createHash } from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CommercialCrmFieldRevision } from "@/lib/commercial-operating-plan";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { assertTenantRole } from "@/lib/server/tenant";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { caseFactRef, commitCaseFact, type CaseFact } from "./case-facts";
import { commercialCrmFieldRef, commercialCrmGeneration, matchesCommercialCrmBinding, prepareCommercialCrmField } from "./crm-fields";
import { commercialProviderDispatchFenceRef } from "./provider-dispatch-fence";

export class CommercialCrmFieldReviewError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type FieldScope = { tenantId: string; leadId: string; caseId: string; key: string; userId: string };
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

async function readField(tx: Transaction, scope: FieldScope, edit = false) {
  const { tenantId, leadId, caseId, key, userId } = scope;
  const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId, module: "crm",
    ...(edit ? { capability: "edit_leads" as const } : {}) });
  assertTenantRole(membership, "client_viewer");
  const leadRef = adminDb.collection("leads").doc(leadId);
  const lead = await tx.get(leadRef);
  const generation = commercialCrmGeneration(lead);
  const unavailable = new CommercialCrmFieldReviewError(404, "Este dado da conversa não está disponível nesta oportunidade.");
  if (!generation || lead.get("tenantId") !== tenantId) throw unavailable;
  assertAssignedCommercialRecordAccess(membership, userId, lead.data()!);
  const binding = { leadId, generation };
  const caseRef = adminDb.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const factRef = caseFactRef(caseRef, key);
  const [caseSnapshot, factSnapshot, projected] = await tx.getAll(caseRef, factRef,
    commercialCrmFieldRef(leadRef, tenantId, caseId, generation));
  const currentCase = caseSnapshot.data();
  const fact = factSnapshot.data() as CaseFact | undefined;
  const field = projected.get("fields")?.[factRef.id];
  if (currentCase?.tenantId !== tenantId || currentCase.caseId !== caseId || !Number.isSafeInteger(currentCase.version) ||
      !matchesCommercialCrmBinding(currentCase.crmBinding, binding) || projected.get("tenantId") !== tenantId ||
      projected.get("caseId") !== caseId || projected.get("leadId") !== leadId || projected.get("leadGeneration") !== generation ||
      fact?.tenantId !== tenantId || fact.caseId !== caseId || fact.key !== key || !fact.crmField ||
      !field || field.key !== key || field.revisionId !== fact.revisionId || field.revision !== fact.revision ||
      typeof fact.value !== "string" || field.value !== fact.value) throw unavailable;
  return { caseRef, currentCase, factRef, fact, projected, binding };
}

export async function listCommercialCrmFieldRevisions(scope: FieldScope) {
  return adminDb.runTransaction(async (tx) => {
    const { factRef } = await readField(tx, scope);
    const rows = await tx.get(factRef.collection("revisions").orderBy("revision", "desc").limit(21));
    const revisions = rows.docs.slice(0, 20).flatMap((row): CommercialCrmFieldRevision[] => {
      const record = row.data();
      if (record.tenantId !== scope.tenantId || record.caseId !== scope.caseId || record.key !== scope.key ||
          typeof record.value !== "string") return [];
      return [{ revision: record.revision, value: record.value,
        source: record.mode === "human_correction" ? "team" : "customer", actorName: record.actorName || null,
        updatedAtMs: record.createdAt?.toMillis?.() || 0 }];
    });
    return { revisions, hasEarlier: rows.size > 20 };
  }, { readOnly: true });
}

export async function correctCommercialCrmField(scope: FieldScope & { requestId: string; expectedRevision: number;
  value: string; userName: string }) {
  const { tenantId, caseId, key, requestId, expectedRevision, value, userId, userName } = scope;
  const revisionId = `crm-correction:${requestId}`;
  return adminDb.runTransaction(async (tx) => {
    const { caseRef, currentCase, factRef, fact, projected, binding } = await readField(tx, scope, true);
    const revision = await tx.get(factRef.collection("revisions").doc(digest(revisionId)));
    if (revision.exists) {
      if (revision.get("tenantId") !== tenantId || revision.get("caseId") !== caseId || revision.get("key") !== key ||
          revision.get("revisionId") !== revisionId || revision.get("actorId") !== userId ||
          revision.get("revision") !== expectedRevision + 1 || revision.get("value") !== value) {
        throw new CommercialCrmFieldReviewError(409, "Essa solicitação já foi usada. Confira o dado na ficha.");
      }
      return { changed: true };
    }
    if (fact.revision !== expectedRevision) {
      throw new CommercialCrmFieldReviewError(409, "Este dado mudou. Confira o valor atual antes de salvar.");
    }
    if (fact.mode === "human_correction" && fact.value === value) return { changed: false };
    if (currentCase.routeActive !== false && typeof currentCase.primaryChatId === "string") {
      const fence = await tx.get(commercialProviderDispatchFenceRef({ tenantId, chatId: currentCase.primaryChatId }));
      if (["dispatching", "uncertain"].includes(fence.get("status")) && Number(fence.get("expiresAtMs")) > Date.now()) {
        throw new CommercialCrmFieldReviewError(409, "Há um envio em andamento. Aguarde para salvar a correção.");
      }
    }
    const now = FieldValue.serverTimestamp();
    const version = currentCase.version + 1;
    const evidenceSourceId = `crm-field:${digest(key, requestId)}`;
    const updated: CaseFact = { ...fact, value, mode: "human_correction", revision: fact.revision + 1, revisionId,
      actorId: userId, actorName: userName.slice(0, 140), evidenceSourceId, evidenceEventVersion: version,
      caseVersion: version, updatedAt: now };
    const project = await prepareCommercialCrmField(tx, adminDb, { tenantId, caseId, binding, field: fact.crmField!,
      key, value, revisionId, revision: updated.revision, evidenceSourceId, evidenceEventVersion: version, source: "team" }, projected);
    project();
    commitCaseFact(tx, caseRef, factRef, updated);
    tx.create(caseRef.collection("events").doc(digest(evidenceSourceId)), { tenantId, caseId, sourceId: evidenceSourceId,
      kind: "system_event", type: "crm_field_corrected", referenceId: revision.id, crmBinding: binding,
      version, actorId: userId, createdAt: now });
    return { changed: true };
  });
}
