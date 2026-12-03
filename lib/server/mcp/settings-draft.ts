import "server-only";
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { applyBusinessProfileStarterKit } from "@/lib/server/business-profile-provisioning";
import type { TenantCapability } from "@/lib/server/tenant";
import { assertTransactionalTenantAuthority, readTransactionalTenantSettings } from "@/lib/server/tenant-operation-authority";
import { validateTransactionalMcpAccessToken } from "./oauth";
import { assertMcpDraftScopes } from "./draft-authority";
import { CommandError } from "@/lib/server/command-center/security";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const clean = (value: unknown, max = 80) => typeof value === "string" ? value.trim().slice(0, max) : "";

const settingsCapabilities: Record<string, TenantCapability> = {
    update_business_settings: "manage_settings", configure_lead_fields: "manage_settings",
    upsert_team: "manage_users", configure_commercial_sla: "manage_settings",
    prepare_operational_onboarding: "manage_settings", update_ai_commercial_profile: "manage_ai", ai_behavior_update: "manage_ai",
  };
export function isSettingsDraftType(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(settingsCapabilities, value);
}

/** Also used by autonomous approval: a rejected effect must not leave an
 * approval produced by an actor whose authority had already been revoked. */
export async function assertSettingsDraftAuthority(tx: FirebaseFirestore.Transaction, input: {
  tenantId: string; userId: string; draft: Record<string, unknown>; request: Request; rawMcpToken?: string;
}) {
  const type = input.draft.type;
  if (!isSettingsDraftType(type)) throw new CommandError("DRAFT_STATE_CHANGED", 409);
  await assertTransactionalTenantAuthority(tx, { tenantId: input.tenantId, userId: input.userId, capability: settingsCapabilities[type],
    ...(type === "configure_lead_fields" ? { module: "crm" as const } :
      ["update_ai_commercial_profile", "ai_behavior_update"].includes(type) ? { module: "ai" as const } : {}) });
  if (!input.rawMcpToken) return null;
  const token = await validateTransactionalMcpAccessToken(tx, input.request, input.rawMcpToken);
  if (token.tenantId !== input.tenantId || token.userId !== input.userId) throw new CommandError("FORBIDDEN", 403);
  assertMcpDraftScopes(token.grant.scopes, input.draft);
  return token;
}

/** Current authority, settings, completion receipt and audit share one commit.
 * Retains the existing approved-draft policy and settings fields. This is not
 * a migration or an expansion of the executor's capabilities. */
export async function applyApprovedSettingsDraft(input: {
  tenantId: string; draftId: string; expectedDraft: FirebaseFirestore.DocumentSnapshot;
  actorId: string; actorName: string; request: Request; rawMcpToken?: string;
  // Trusted server-only builders preserve the route's existing value contract.
  // They must be pure: Firestore may retry them with a fresh settings snapshot.
  build?: (context: { settings: FirebaseFirestore.DocumentData | null; proposed: Record<string, unknown> }) => {
    patch: Record<string, unknown>; application: Record<string, unknown>;
  };
}) {
  const ref = adminDb.collection("mcp_action_drafts").doc(input.draftId);
  if (input.expectedDraft.ref.path !== ref.path) throw new CommandError("DRAFT_STATE_CHANGED", 409);
  return adminDb.runTransaction(async tx => {
    const current = await tx.get(ref), draft = current.data();
    if (!draft || draft.tenantId !== input.tenantId || !isSettingsDraftType(draft.type) ||
      draft.status !== "approved_pending_apply" || draft.appliedAt || !current.updateTime?.isEqual(input.expectedDraft.updateTime!) ||
      !current.createTime?.isEqual(input.expectedDraft.createTime!)) throw new CommandError("DRAFT_STATE_CHANGED", 409);
    await assertSettingsDraftAuthority(tx, {tenantId: input.tenantId, userId: input.actorId, draft,
      request: input.request, rawMcpToken: input.rawMcpToken});
    const settings = await readTransactionalTenantSettings(tx, input.tenantId);
    const proposed = record(draft.proposedChange);
    let patch: Record<string, unknown> | null = null;
    let application: Record<string, unknown>;
    if (draft.type === "prepare_operational_onboarding") {
      application = { ...await applyBusinessProfileStarterKit({ tenantId: input.tenantId,
        businessProfileId: clean(proposed.businessProfileId, 40), overwriteExisting: proposed.overwriteExisting === true,
        actorId: input.actorId, actorName: input.actorName }, tx) };
    } else if (input.build) {
      ({ patch, application } = input.build({ settings, proposed }));
    } else if (draft.type === "update_business_settings" || draft.type === "configure_lead_fields") {
      patch = draft.type === "update_business_settings" ? record(proposed.patch) : {
        crm: { leadFields: Array.isArray(proposed.fields) ? proposed.fields.map(item => clean(record(item).id)).filter(Boolean) : [],
          leadFieldDefinitions: Array.isArray(proposed.fields) ? proposed.fields : [], updatedByMcpAt: FieldValue.serverTimestamp() },
      };
      application = { patch };
    } else throw new CommandError("DRAFT_STATE_CHANGED", 409);
    const id = "mcp_settings_" + createHash("sha256").update(JSON.stringify([input.tenantId, input.draftId,
      current.createTime!.seconds, current.createTime!.nanoseconds])).digest("hex");
    if (patch) tx.set(adminDb.collection("tenant_settings").doc(input.tenantId), { ...patch, tenantId: input.tenantId,
      updatedAt: FieldValue.serverTimestamp(), updatedBy: input.actorId, updatedByName: input.actorName }, { merge: true });
    tx.update(ref, { status: "applied", appliedAt: FieldValue.serverTimestamp(), appliedBy: input.actorId,
      appliedByName: input.actorName, updatedAt: FieldValue.serverTimestamp(), application });
    tx.create(adminDb.collection("audit_logs").doc(id), draft.type === "ai_behavior_update" ? {
      type: "mcp_action_draft_applied", actorId: input.actorId, actorName: input.actorName,
      tenantId: input.tenantId, draftId: input.draftId, target: "tenant_settings.ai",
      before: application.before, after: application.after, createdAt: FieldValue.serverTimestamp(),
    } : { type: "mcp_supervised_action_applied", action: draft.type,
      actorId: input.actorId, actorName: input.actorName, tenantId: input.tenantId, draftId: input.draftId,
      target: draft.target || null, after: application, createdAt: FieldValue.serverTimestamp() });
    return application;
  });
}
