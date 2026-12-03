import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { inboundMessageTime } from "@/lib/server/messaging/inbound-message-timing";
import { matchesCommercialCrmBinding, prepareCommercialCrmField, readCommercialCrmBinding,
  type CommercialCrmField } from "./crm-fields";
import { operatingPlanRefs, type OperatingPlanVersion } from "./operating-plan";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution } from "./activation-readiness";

export type FactMode = "inferred" | "stated" | "human_correction";
export type CaseFact = {
  tenantId: string;
  caseId: string;
  key: string;
  value: unknown;
  mode: FactMode;
  revisionId: string;
  revision: number;
  evidenceSourceId: string;
  evidenceEventVersion: number;
  caseVersion: number;
  crmField?: CommercialCrmField;
  actorId?: string;
  actorName?: string;
  updatedAt: unknown;
};

function id(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${name}`);
  return normalized;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function caseFactRef(caseRef: FirebaseFirestore.DocumentReference, key: string) {
  return caseRef.collection("facts").doc(digest(key));
}

export function commitCaseFact(tx: Transaction, caseRef: FirebaseFirestore.DocumentReference,
  factRef: FirebaseFirestore.DocumentReference, fact: CaseFact) {
  tx.update(caseRef, { version: fact.caseVersion, updatedAt: fact.updatedAt });
  tx.set(factRef, fact);
  tx.create(factRef.collection("revisions").doc(digest(fact.revisionId)),
    { ...fact, valueHash: jsonValue(fact.value).hash, createdAt: fact.updatedAt });
}

function jsonValue(value: unknown): { value: unknown; hash: string } {
  const serialized = JSON.stringify(value);
  if (!serialized || serialized.length > 8000) throw new Error("invalid_fact_value");
  const parsed = JSON.parse(serialized) as unknown;
  return { value: parsed, hash: createHash("sha256").update(serialized).digest("hex") };
}

/** A fact is a projection with an append-only revision history and a source event. */
export async function recordCaseFact(input: {
  tenantId: string; caseId: string; key: string; value: unknown; mode: FactMode;
  revisionId: string; evidenceSourceId: string; expectedCaseVersion: number;
  intakePlan?: { versionId: string; revision: number; certificateId?: string };
}, db: Firestore = adminDb): Promise<{ status: "recorded" | "duplicate"; fact: CaseFact }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const key = id(input.key, "fact_key"), revisionId = id(input.revisionId, "revision_id");
  const evidenceSourceId = id(input.evidenceSourceId, "evidence_source_id");
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(key)) throw new Error("invalid_fact_key");
  if (!["inferred", "stated", "human_correction"].includes(input.mode)) throw new Error("invalid_fact_mode");
  if (!Number.isSafeInteger(input.expectedCaseVersion) || input.expectedCaseVersion < 1) throw new Error("invalid_expected_version");
  const normalized = jsonValue(input.value);
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const evidenceRef = caseRef.collection("events").doc(digest(evidenceSourceId));
  const factRef = caseFactRef(caseRef, key);
  const revisionRef = factRef.collection("revisions").doc(digest(revisionId));
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, evidenceSnapshot, factSnapshot, revisionSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(evidenceRef), tx.get(factRef), tx.get(revisionRef),
    ]);
    const currentCase = caseSnapshot.data(), evidence = evidenceSnapshot.data(), current = factSnapshot.data();
    if (!currentCase || currentCase.tenantId !== tenantId || currentCase.caseId !== caseId) throw new Error("case_not_found");
    if (revisionSnapshot.exists) {
      const previous = revisionSnapshot.data();
      if (previous?.tenantId !== tenantId || previous?.caseId !== caseId || previous?.key !== key ||
          previous?.revisionId !== revisionId || previous?.valueHash !== normalized.hash ||
          previous?.mode !== input.mode || previous?.evidenceSourceId !== evidenceSourceId) throw new Error("fact_revision_conflict");
      return { status: "duplicate" as const, fact: previous as CaseFact };
    }
    if (currentCase.version !== input.expectedCaseVersion) throw new Error("stale_case_version");
    if (currentCase.routeActive === false) throw new Error("inactive_case");
    if (!evidence || evidence.tenantId !== tenantId || evidence.caseId !== caseId ||
        evidence.sourceId !== evidenceSourceId || !Number.isSafeInteger(evidence.version) ||
        evidence.version > currentCase.version) throw new Error("invalid_fact_evidence");
    if (input.mode === "human_correction" ? evidence.kind !== "human_message" :
        evidence.kind !== "customer_message" && evidence.kind !== "human_message") throw new Error("invalid_fact_evidence_kind");
    if (current && (current.tenantId !== tenantId || current.caseId !== caseId || current.key !== key)) throw new Error("fact_scope_conflict");
    if (current && evidence.version <= current.evidenceEventVersion) throw new Error("stale_fact_evidence");
    if (current?.mode === "human_correction" && input.mode !== "human_correction") {
      if (current.value !== "" || input.mode !== "stated" || !input.intakePlan) throw new Error("fact_requires_human_correction");
      const message = await tx.get(db.collection("messages").doc(id(evidence.referenceId, "reference_id")));
      const earliest = inboundMessageTime(message.data(), message.createTime, "earliest");
      if (message.get("tenantId") !== tenantId || message.get("chatId") !== currentCase.primaryChatId || message.get("sender") !== "client" ||
          !(current.updatedAt instanceof Timestamp) || !earliest || earliest.toMillis() <= current.updatedAt.toMillis()) {
        throw new Error("fact_withdrawal_requires_new_message");
      }
    }
    if (current && current.mode !== "inferred" && input.mode === "inferred") throw new Error("fact_confidence_downgrade");
    let crmField: CommercialCrmField | undefined = input.mode === "human_correction" ? current?.crmField : undefined;
    let canProject = input.mode === "human_correction";
    if (input.intakePlan) {
      const { versionId, revision } = input.intakePlan;
      const { headRef, versionRef } = operatingPlanRefs(db, tenantId);
      const [head, version] = await Promise.all([tx.get(headRef), tx.get(versionRef(versionId))]);
      const plan = version.data() as OperatingPlanVersion | undefined;
      if (head.get("tenantId") !== tenantId || head.get("activeVersionId") !== versionId || head.get("revision") !== revision ||
          plan?.tenantId !== tenantId || plan.versionId !== versionId) throw new Error("stale_fact_plan");
      const field = plan.intakeFields.find(({ fieldId }) => fieldId === key);
      if (!field || input.mode !== "stated" || evidence.kind !== "customer_message" || evidence.requiresHumanReview === true) {
        throw new Error("invalid_intake_fact_scope");
      }
      crmField = { label: field.label, segment: plan.businessType, planVersionId: versionId, planRevision: revision };
      if (currentCase.crmBinding || input.intakePlan.certificateId) {
        const [activation, settings] = await Promise.all([
          tx.get(commercialOsActivationRefs(db, tenantId).headRef), tx.get(db.collection("tenant_settings").doc(tenantId)),
        ]);
        canProject = activation.get("tenantId") === tenantId && isCertifiedCommercialOsExecution({
          activation: activation.data(), settings: settings.data(), planHead: head.data(),
        });
        if (activation.get("status") === "suspended" || input.intakePlan.certificateId &&
            (!canProject || activation.get("certificateId") !== input.intakePlan.certificateId)) {
          throw new Error("stale_fact_activation");
        }
      }
    }
    const now = FieldValue.serverTimestamp();
    const fact: CaseFact = { tenantId, caseId, key, value: normalized.value, mode: input.mode, revisionId,
      revision: (current?.revision ?? 0) + 1, evidenceSourceId, evidenceEventVersion: evidence.version,
      caseVersion: currentCase.version + 1, updatedAt: now, ...(crmField ? { crmField } : {}) };
    let project: Awaited<ReturnType<typeof prepareCommercialCrmField>> | undefined;
    if (canProject && crmField && typeof fact.value === "string" && matchesCommercialCrmBinding(currentCase.crmBinding, evidence.crmBinding) &&
        typeof currentCase.primaryChatId === "string") {
      const chat = await tx.get(db.collection("chats").doc(currentCase.primaryChatId));
      const liveBinding = await readCommercialCrmBinding(tx, db, tenantId, chat.data());
      if (!matchesCommercialCrmBinding(currentCase.crmBinding, liveBinding)) throw new Error("commercial_case_opportunity_changed");
      project = await prepareCommercialCrmField(tx, db, { tenantId, caseId, binding: currentCase.crmBinding,
        field: crmField, key, value: fact.value, revisionId, revision: fact.revision, evidenceSourceId,
        evidenceEventVersion: evidence.version, source: input.mode === "human_correction" ? "team" : "customer" });
    }
    project?.();
    commitCaseFact(tx, caseRef, factRef, fact);
    return { status: "recorded" as const, fact };
  });
}

export async function getCaseFacts(input: { tenantId: string; caseId: string }, db: Firestore = adminDb, tx?: Transaction): Promise<CaseFact[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const query = caseRef.collection("facts").limit(101);
  const snapshot = tx ? await tx.get(query) : await query.get();
  if (snapshot.size > 100) throw new Error("case_fact_limit_exceeded");
  return snapshot.docs.map((row) => {
    const fact = row.data();
    if (fact.tenantId !== tenantId || fact.caseId !== caseId) throw new Error("fact_scope_conflict");
    return fact as CaseFact;
  });
}
