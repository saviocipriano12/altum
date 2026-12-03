import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseOwner } from "./case-store";

export type CommercialActionKind = "send_text" | "send_media";
export type ActionAuthority = "deny" | "propose" | "execute";
export type IntakeField = { fieldId: string; label: string; question: string; required: boolean };
export type ClarificationPrompt = { promptId: string; label: string; question: string };
export type ConfirmationPrompt = { promptId: string; label: string; template: string; factIds: string[] };
export type KnowledgeSource = { documentId: string; type: "faq" | "policy" };
export type OfferNextStep = "checkout" | "appointment" | "proposal" | "human_handoff";
export type OfferSource = { documentId: string; allowedNextSteps?: OfferNextStep[] };
export type OperatingRole = {
  roleId: string;
  assignees: CaseOwner[];
  actions: Record<CommercialActionKind, ActionAuthority>;
};
export type OperatingPlanVersion = {
  tenantId: string;
  versionId: string;
  name: string;
  businessType: string;
  roles: OperatingRole[];
  entryAssignment?: { roleId: string; assignee: CaseOwner };
  intakeFields: IntakeField[];
  clarificationPrompts?: ClarificationPrompt[];
  confirmationPrompts?: ConfirmationPrompt[];
  knowledgeSources?: KnowledgeSource[];
  offerSources?: OfferSource[];
  createdAt: unknown;
};
export type ActiveOperatingPlan = { plan: OperatingPlanVersion; revision: number };
export type OperatingPlanDraft = { tenantId: string; versionId: string; revision: number; savedBy: string };

function id(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${field}`);
  return normalized;
}

function label(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 160) throw new Error(`invalid_${field}`);
  return normalized;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function operatingPlanRefs(db: Firestore, tenantId: string) {
  const headRef = db.collection("commercial_operating_plan_heads_v1").doc(digest(tenantId));
  return { headRef, draftRef: headRef.collection("configuration").doc("draft"),
    versionRef: (versionId: string) => headRef.collection("versions").doc(digest(versionId)),
    activationRef: (activationId: string) => headRef.collection("activations").doc(digest(activationId)) };
}

function normalizeRole(role: OperatingRole): OperatingRole {
  const roleId = id(role.roleId, "role_id");
  if (!Array.isArray(role.assignees) || role.assignees.length > 16) throw new Error("invalid_role_assignees");
  const assignees = role.assignees.map((person): CaseOwner => {
    const assignee: CaseOwner = { kind: person.kind, id: id(person.id, "assignee_id") };
    if (assignee.kind !== "human" && assignee.kind !== "agent") throw new Error("invalid_role_assignee");
    return assignee;
  });
  if (new Set(assignees.map((person) => `${person.kind}:${person.id}`)).size !== assignees.length) {
    throw new Error("duplicate_role_assignee");
  }
  const text = role.actions?.send_text, media = role.actions?.send_media;
  if (!(["deny", "propose", "execute"].includes(text) && ["deny", "propose", "execute"].includes(media))) {
    throw new Error("invalid_action_authority");
  }
  return { roleId, assignees, actions: { send_text: text, send_media: media } };
}

function normalizeIntakeField(field: IntakeField): IntakeField {
  const fieldId = id(field.fieldId, "intake_field_id");
  if (!/^[a-z][a-z0-9_.-]{0,79}$/.test(fieldId)) throw new Error("invalid_intake_field_id");
  const question = field.question.trim();
  if (!question || question.length > 240 || !question.endsWith("?")) throw new Error("invalid_intake_question");
  return { fieldId, label: label(field.label, "intake_label"), question, required: field.required === true };
}

function normalizeClarificationPrompt(prompt: ClarificationPrompt): ClarificationPrompt {
  const promptId = id(prompt.promptId, "clarification_prompt_id");
  if (!/^[a-z][a-z0-9_.-]{0,79}$/.test(promptId)) throw new Error("invalid_clarification_prompt_id");
  const question = prompt.question.trim();
  if (!question || question.length > 240 || !question.endsWith("?")) {
    throw new Error("invalid_clarification_question");
  }
  return { promptId, label: label(prompt.label, "clarification_label"), question };
}

function normalizeConfirmationPrompt(prompt: ConfirmationPrompt, intakeFields: IntakeField[]): ConfirmationPrompt {
  const promptId = id(prompt.promptId, "confirmation_prompt_id");
  if (!/^[a-z][a-z0-9_.-]{0,79}$/.test(promptId)) throw new Error("invalid_confirmation_prompt_id");
  const template = prompt.template.trim();
  if (!template || template.length > 400 || !template.endsWith("?")) {
    throw new Error("invalid_confirmation_template");
  }
  if (!Array.isArray(prompt.factIds) || prompt.factIds.length < 1 || prompt.factIds.length > 4) {
    throw new Error("invalid_confirmation_facts");
  }
  const factIds = prompt.factIds.map((factId) => id(factId, "confirmation_fact_id"));
  if (new Set(factIds).size !== factIds.length ||
      factIds.some((factId) => !intakeFields.some((field) => field.fieldId === factId))) {
    throw new Error("invalid_confirmation_facts");
  }
  const placeholders = [...template.matchAll(/\{\{fact:([a-z][a-z0-9_.-]{0,79})\}\}/g)].map((match) => match[1]);
  if (template.replace(/\{\{fact:[a-z][a-z0-9_.-]{0,79}\}\}/g, "").includes("{{") ||
      placeholders.length !== factIds.length || new Set(placeholders).size !== placeholders.length ||
      placeholders.some((factId) => !factIds.includes(factId)) || factIds.some((factId) => !placeholders.includes(factId))) {
    throw new Error("invalid_confirmation_template");
  }
  return { promptId, label: label(prompt.label, "confirmation_label"), template, factIds };
}

/** Creates an immutable candidate. Activation is a separate compare-and-swap step. */
export async function createOperatingPlanVersion(input: {
  tenantId: string; versionId: string; name: string; businessType: string; roles: OperatingRole[];
  intakeFields?: IntakeField[]; clarificationPrompts?: ClarificationPrompt[];
  confirmationPrompts?: ConfirmationPrompt[];
  knowledgeSources?: KnowledgeSource[];
  offerSources?: OfferSource[];
  entryAssignment?: { roleId: string; assignee: CaseOwner };
  draft?: { expectedRevision: number; savedBy: string };
}, db: Firestore = adminDb): Promise<{ status: "created" | "duplicate"; plan: OperatingPlanVersion }> {
  const tenantId = id(input.tenantId, "tenant_id"), versionId = id(input.versionId, "version_id");
  const name = label(input.name, "plan_name"), businessType = label(input.businessType, "business_type");
  if (!Array.isArray(input.roles) || input.roles.length < 1 || input.roles.length > 32) throw new Error("invalid_roles");
  const roles = input.roles.map(normalizeRole);
  if (new Set(roles.map((role) => role.roleId)).size !== roles.length) throw new Error("duplicate_role_id");
  const entryAssignment = input.entryAssignment ? {
    roleId: id(input.entryAssignment.roleId, "entry_role_id"),
    assignee: { kind: input.entryAssignment.assignee.kind,
      id: id(input.entryAssignment.assignee.id, "entry_assignee_id") },
  } : undefined;
  if (entryAssignment && !roles.some((role) => role.roleId === entryAssignment.roleId &&
      role.assignees.some((person) => person.kind === entryAssignment.assignee.kind &&
        person.id === entryAssignment.assignee.id))) throw new Error("invalid_entry_assignment");
  if (input.intakeFields && (!Array.isArray(input.intakeFields) || input.intakeFields.length > 40)) {
    throw new Error("invalid_intake_fields");
  }
  const intakeFields = (input.intakeFields || []).map(normalizeIntakeField);
  if (new Set(intakeFields.map((field) => field.fieldId)).size !== intakeFields.length) throw new Error("duplicate_intake_field");
  if (input.clarificationPrompts &&
      (!Array.isArray(input.clarificationPrompts) || input.clarificationPrompts.length > 20)) {
    throw new Error("invalid_clarification_prompts");
  }
  const clarificationPrompts = (input.clarificationPrompts || []).map(normalizeClarificationPrompt);
  if (new Set(clarificationPrompts.map((prompt) => prompt.promptId)).size !== clarificationPrompts.length) {
    throw new Error("duplicate_clarification_prompt");
  }
  if (input.confirmationPrompts &&
      (!Array.isArray(input.confirmationPrompts) || input.confirmationPrompts.length > 20)) {
    throw new Error("invalid_confirmation_prompts");
  }
  const confirmationPrompts = (input.confirmationPrompts || [])
    .map((prompt) => normalizeConfirmationPrompt(prompt, intakeFields));
  if (new Set(confirmationPrompts.map((prompt) => prompt.promptId)).size !== confirmationPrompts.length) {
    throw new Error("duplicate_confirmation_prompt");
  }
  if (input.knowledgeSources && (!Array.isArray(input.knowledgeSources) || input.knowledgeSources.length > 100)) {
    throw new Error("invalid_knowledge_sources");
  }
  const knowledgeSources = (input.knowledgeSources || []).map((source): KnowledgeSource => {
    const documentId = id(source.documentId, "knowledge_document_id");
    if (source.type !== "faq" && source.type !== "policy") throw new Error("invalid_knowledge_source_type");
    return { documentId, type: source.type };
  });
  if (new Set(knowledgeSources.map((source) => source.documentId)).size !== knowledgeSources.length) {
    throw new Error("duplicate_knowledge_source");
  }
  if (input.offerSources && (!Array.isArray(input.offerSources) || input.offerSources.length > 100)) {
    throw new Error("invalid_offer_sources");
  }
  const offerSources = (input.offerSources || []).map((source): OfferSource => {
    const allowed = source.allowedNextSteps || [];
    if (!Array.isArray(allowed) || allowed.length > 4 ||
        allowed.some((step) => !["checkout", "appointment", "proposal", "human_handoff"].includes(step)) ||
        new Set(allowed).size !== allowed.length) throw new Error("invalid_offer_next_steps");
    return { documentId: id(source.documentId, "offer_document_id"), allowedNextSteps: [...allowed] };
  });
  if (new Set(offerSources.map((source) => source.documentId)).size !== offerSources.length) {
    throw new Error("duplicate_offer_source");
  }
  const { versionRef, draftRef } = operatingPlanRefs(db, tenantId);
  const ref = versionRef(versionId);
  const draft = input.draft;
  if (draft && (!Number.isSafeInteger(draft.expectedRevision) || draft.expectedRevision < 0 ||
      id(draft.savedBy, "draft_owner") !== draft.savedBy)) throw new Error("invalid_draft_revision");
  return db.runTransaction(async (tx) => {
    const [snapshot, draftSnapshot] = await Promise.all([tx.get(ref), draft ? tx.get(draftRef) : Promise.resolve(null)]);
    const previousDraft = draftSnapshot?.data();
    if (previousDraft && (previousDraft.tenantId !== tenantId || !Number.isSafeInteger(previousDraft.revision) ||
        previousDraft.revision < 1)) throw new Error("invalid_draft_scope");
    if (snapshot.exists) {
      const previous = snapshot.data() as OperatingPlanVersion;
      if (previous.tenantId !== tenantId || previous.versionId !== versionId || previous.name !== name ||
          previous.businessType !== businessType || JSON.stringify(previous.roles) !== JSON.stringify(roles) ||
          JSON.stringify(previous.intakeFields || []) !== JSON.stringify(intakeFields) ||
          JSON.stringify(previous.clarificationPrompts || []) !== JSON.stringify(clarificationPrompts) ||
          JSON.stringify(previous.confirmationPrompts || []) !== JSON.stringify(confirmationPrompts) ||
          JSON.stringify(previous.knowledgeSources || []) !== JSON.stringify(knowledgeSources) ||
          JSON.stringify(previous.offerSources || []) !== JSON.stringify(offerSources) ||
          JSON.stringify(previous.entryAssignment || null) !== JSON.stringify(entryAssignment || null)) {
        throw new Error("plan_version_conflict");
      }
      if (draft && (previousDraft?.versionId !== versionId || previousDraft.revision !== draft.expectedRevision + 1 ||
          previousDraft.savedBy !== draft.savedBy)) throw new Error("stale_draft_revision");
      return { status: "duplicate" as const, plan: previous };
    }
    if (draft && (previousDraft?.revision ?? 0) !== draft.expectedRevision) throw new Error("stale_draft_revision");
    const plan: OperatingPlanVersion = { tenantId, versionId, name, businessType, roles, intakeFields,
      clarificationPrompts, confirmationPrompts, knowledgeSources,
      offerSources,
      ...(entryAssignment ? { entryAssignment } : {}),
      createdAt: FieldValue.serverTimestamp() };
    tx.create(ref, plan);
    if (draft) tx.set(draftRef, { tenantId, versionId, revision: draft.expectedRevision + 1,
      savedBy: draft.savedBy, savedAt: FieldValue.serverTimestamp() });
    return { status: "created" as const, plan };
  });
}

/** Atomic activation revokes authority from actions prepared under earlier revisions. */
export async function activateOperatingPlanVersion(input: {
  tenantId: string; versionId: string; expectedRevision: number; activationId: string;
}, db: Firestore = adminDb): Promise<{ status: "activated" | "duplicate"; revision: number }> {
  const tenantId = id(input.tenantId, "tenant_id"), versionId = id(input.versionId, "version_id");
  const activationId = id(input.activationId, "activation_id");
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new Error("invalid_expected_revision");
  const { headRef, versionRef, activationRef } = operatingPlanRefs(db, tenantId);
  const recordRef = activationRef(activationId);
  return db.runTransaction(async (tx) => {
    const [headSnapshot, versionSnapshot, activationSnapshot] = await Promise.all([
      tx.get(headRef), tx.get(versionRef(versionId)), tx.get(recordRef),
    ]);
    const head = headSnapshot.data();
    if (head && (head.tenantId !== tenantId || !Number.isSafeInteger(head.revision))) throw new Error("invalid_plan_head");
    const plan = versionSnapshot.data();
    if (!plan || plan.tenantId !== tenantId || plan.versionId !== versionId) throw new Error("plan_version_not_found");
    if (activationSnapshot.exists) {
      const previous = activationSnapshot.data();
      if (previous?.tenantId !== tenantId || previous?.versionId !== versionId ||
          previous?.activationId !== activationId) throw new Error("activation_id_conflict");
      return { status: "duplicate" as const, revision: previous.revision as number };
    }
    if ((head?.revision ?? 0) !== input.expectedRevision) throw new Error("stale_plan_revision");
    const revision = input.expectedRevision + 1, now = FieldValue.serverTimestamp();
    const next = { tenantId, activeVersionId: versionId, revision, updatedAt: now };
    if (headSnapshot.exists) tx.update(headRef, next);
    else tx.create(headRef, next);
    tx.create(recordRef, { tenantId, versionId, activationId, revision, createdAt: now });
    return { status: "activated" as const, revision };
  });
}

export function checkActionAuthority(plan: OperatingPlanVersion, roleId: string, assignee: CaseOwner,
  kind: CommercialActionKind): { roleId: string; authority: ActionAuthority } {
  const role = plan.roles.find((item) => item.roleId === roleId);
  if (!role || !Array.isArray(role.assignees) ||
      !role.assignees.some((person) => person.kind === assignee.kind && person.id === assignee.id)) {
    throw new Error("action_not_authorized_by_plan");
  }
  const authority = role.actions?.[kind];
  if (authority !== "propose" && authority !== "execute") throw new Error("action_not_authorized_by_plan");
  return { roleId: role.roleId, authority };
}

export function getOperatingPlanReturnAgent(plan: OperatingPlanVersion): CaseOwner | null {
  const entry = plan.entryAssignment;
  const role = plan.roles.find(({ roleId }) => roleId === entry?.roleId);
  if (!entry || !role || role.actions.send_text === "deny") return null;
  const agents = role.assignees.filter((person) => person.kind === "agent");
  if (entry.assignee.kind === "agent") return agents.find((person) => person.id === entry.assignee.id) ?? null;
  return agents.length === 1 ? agents[0] : null;
}

export async function getActiveOperatingPlan(input: { tenantId: string },
  db: Firestore = adminDb): Promise<ActiveOperatingPlan | null> {
  const tenantId = id(input.tenantId, "tenant_id");
  const { headRef, versionRef } = operatingPlanRefs(db, tenantId);
  const head = (await headRef.get()).data();
  if (!head) return null;
  if (head.tenantId !== tenantId || !Number.isSafeInteger(head.revision) || head.revision < 1) throw new Error("invalid_plan_head");
  const plan = (await versionRef(id(head.activeVersionId, "active_version_id")).get()).data();
  if (!plan || plan.tenantId !== tenantId || plan.versionId !== head.activeVersionId) throw new Error("active_plan_missing");
  return { plan: plan as OperatingPlanVersion, revision: head.revision };
}
