import { z } from "zod";
import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialOfferSteps, commercialSegments, type CommercialPlanSummary, type CommercialSetup,
  type CommercialSetupState } from "@/lib/commercial-operating-plan";
import { handoffDestinationRef, isHandoffResponder, isHandoffWhatsAppChannel, readHandoffDestination } from "./handoff-destination";
import { commercialOsActivationRefs, isCommercialOsManaged, reviewCommercialOsActivation } from "./activation-readiness";
import { createOperatingPlanVersion, getActiveOperatingPlan, operatingPlanRefs, type OperatingPlanDraft,
  type OperatingPlanVersion, type OperatingRole } from "./operating-plan";

const setupId = z.string().min(1).max(240).refine((value) => value.trim() === value && !value.includes("/"));
const question = z.string().trim().min(2).max(240).endsWith("?");
const offerSteps = z.enum(commercialOfferSteps.map(({ id }) => id));
const setupForm = z.strictObject({
  name: z.string().trim().min(1).max(160),
  segment: z.enum(commercialSegments.map(({ id }) => id)),
  entry: z.enum(["agent", "human"]),
  handoffUserId: z.union([setupId, z.literal("")]),
  responseMode: z.enum(["review", "automatic"]),
  shopify: z.boolean(),
  knowledge: z.array(z.strictObject({ documentId: setupId, type: z.enum(["faq", "policy"]) })).max(100),
  offers: z.array(z.strictObject({ documentId: setupId, allowedNextSteps: z.array(offerSteps).max(4) })).max(100),
  intake: z.array(z.strictObject({ label: z.string().trim().min(1).max(160), question })).max(40),
  clarification: z.union([question, z.literal("")]),
});

export const commercialSetupRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), versionId: setupId, draftRevision: z.number().int().nonnegative(), form: setupForm }),
  z.strictObject({ action: z.literal("activate"), activationId: setupId, versionId: setupId,
    activeRevision: z.number().int().nonnegative(), draftRevision: z.number().int().positive().optional(),
    acknowledge: z.literal(true) }),
  z.strictObject({ action: z.literal("handoff_notification"), revision: z.number().int().nonnegative(),
    destination: z.strictObject({ userId: setupId, channelId: setupId, phone: z.string().min(1).max(32) }).nullable() }),
]);

function planSummary(plan: OperatingPlanVersion): CommercialPlanSummary {
  const sendText = plan.roles.find((role) => role.roleId === plan.entryAssignment?.roleId)?.actions.send_text;
  return { versionId: plan.versionId, name: plan.name, businessType: plan.businessType,
    entry: plan.entryAssignment?.assignee.kind ?? null,
    responseMode: sendText === "execute" ? "automatic" : sendText === "propose" ? "review" : null,
    roles: plan.roles.map((role) => role.roleId) };
}

function draftForm(plan: OperatingPlanVersion): CommercialSetup {
  return { name: plan.name, segment: commercialSegments.find(({ id }) => id === plan.businessType)?.id ?? "other",
    entry: plan.entryAssignment?.assignee.kind ?? "agent",
    handoffUserId: plan.roles.find(({ roleId }) => roleId === "handoff")?.assignees[0]?.id ?? "",
    responseMode: planSummary(plan).responseMode ?? "review",
    shopify: plan.roles.some(({ roleId }) => roleId === "catalog"),
    knowledge: plan.knowledgeSources ?? [],
    offers: (plan.offerSources ?? []).map((source) => ({ documentId: source.documentId,
      allowedNextSteps: source.allowedNextSteps ?? [] })),
    intake: plan.intakeFields.map(({ label, question }) => ({ label, question })),
    clarification: plan.clarificationPrompts?.[0]?.question ?? "" };
}

export async function getCommercialSetupState(tenantId: string): Promise<CommercialSetupState> {
  const { draftRef, versionRef } = operatingPlanRefs(adminDb, tenantId);
  const [active, draftSnap, activationSnap, settingsSnap, users, channels, destination] = await Promise.all([
    getActiveOperatingPlan({ tenantId }), draftRef.get(), commercialOsActivationRefs(adminDb, tenantId).headRef.get(),
    adminDb.collection("tenant_settings").doc(tenantId).get(),
    adminDb.collection("tenant_users").where("tenantId", "==", tenantId).get(),
    adminDb.collection("tenant_channels").where("tenantId", "==", tenantId).get(),
    handoffDestinationRef(tenantId).get(),
  ]);
  const activation = activationSnap.data();
  const execution = activation?.tenantId === tenantId && ["active", "suspended"].includes(activation.status)
    ? activation.status as "active" | "suspended" : null;
  if (activation && !execution || !execution && isCommercialOsManaged(settingsSnap.data())) {
    throw new Error("invalid_activation_scope");
  }
  const people = [...new Map(users.docs.flatMap((row): Array<[string, { id: string; name: string }]> => {
    const data = row.data();
    return isHandoffResponder(data, tenantId) ? [[data.userId, { id: data.userId,
      name: String(data.name || data.displayName || data.email || data.userId).slice(0, 160) }]] : [];
  })).values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const state = { tenantId, execution, activeRevision: active?.revision ?? 0,
    activePlan: active ? planSummary(active.plan) : null, draft: null, people, sources: [], review: null,
    handoffNotification: { ...readHandoffDestination(destination.data(), tenantId), channels: channels.docs.flatMap((row) =>
      isHandoffWhatsAppChannel(row.data(), tenantId) ? [{ id: row.id, name: String(row.get("displayName") || row.id).slice(0, 160) }] : []) } };
  if (execution) return state;
  const draft = draftSnap.data() as OperatingPlanDraft | undefined;
  if (draft && (draft.tenantId !== tenantId || !setupId.safeParse(draft.versionId).success ||
      !Number.isSafeInteger(draft.revision) || draft.revision < 1)) throw new Error("invalid_draft_scope");
  const [version, sourceRows] = await Promise.all([
    draft ? versionRef(draft.versionId).get() : null,
    adminDb.collection("kb_docs").where("tenantId", "==", tenantId).get(),
  ]);
  const stored = version?.data() as OperatingPlanVersion | undefined;
  if (draft && (!stored || stored.tenantId !== tenantId || stored.versionId !== draft.versionId)) throw new Error("invalid_draft_scope");
  const candidate = stored ?? active?.plan;
  const sources = sourceRows.docs.flatMap((row): CommercialSetupState["sources"] => {
    const data = row.data();
    if (!["faq", "policy", "catalog"].includes(data.type) || data.useInAi === false ||
        data.availability === "paused" || data.archivedAt) return [];
    return [{ id: row.id, name: String(data.title || data.productName || row.id).slice(0, 160), type: data.type }];
  }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const review = candidate ? await reviewCommercialOsActivation({ plan: candidate,
    planRevision: state.activeRevision + (stored ? 1 : 0) }) : null;
  return { ...state, people, sources, draft: draft && stored ? { revision: draft.revision,
    plan: planSummary(stored), form: draftForm(stored) } : null,
    review: review ? { ready: review.ready, blockers: review.blockers } : null };
}

export async function saveCommercialSetup(tenantId: string, userId: string,
  input: Extract<z.infer<typeof commercialSetupRequest>, { action: "save" }>) {
  const form = input.form;
  if (form.entry === "human" && !form.handoffUserId) throw new Error("entry_assignment_missing");
  if (form.handoffUserId) {
    const people = await adminDb.collection("tenant_users").where("tenantId", "==", tenantId)
      .where("userId", "==", form.handoffUserId).get();
    if (!people.docs.some((row) => isHandoffResponder(row.data(), tenantId, form.handoffUserId))) throw new Error("human_assignment_unavailable");
  }
  const selected = [...form.knowledge, ...form.offers.map((offer) => ({ documentId: offer.documentId, type: "catalog" }))];
  const rows = selected.length ? await adminDb.getAll(...selected.map(({ documentId }) => adminDb.collection("kb_docs").doc(documentId))) : [];
  if (rows.some((row, index) => row.get("tenantId") !== tenantId || row.get("type") !== selected[index].type ||
    row.get("useInAi") === false || row.get("availability") === "paused" || row.get("archivedAt"))) throw new Error("source_unavailable");

  const sales = { kind: "agent" as const, id: "atendimento" };
  const human = form.handoffUserId ? { kind: "human" as const, id: form.handoffUserId } : null;
  const permission = form.responseMode === "automatic" ? "execute" as const : "propose" as const;
  const roles: OperatingRole[] = [{ roleId: "sales",
    assignees: form.entry === "human" && human ? [sales, human] : [sales],
    actions: { send_text: permission, send_media: permission } }];
  if (human) roles.push({ roleId: "handoff", assignees: [human], actions: { send_text: "deny", send_media: "deny" } });
  const steps = new Set(form.offers.flatMap(({ allowedNextSteps }) => allowedNextSteps));
  const specialists = [
    ["knowledge", form.knowledge.length > 0], ["offers", form.offers.length > 0], ["catalog", form.shopify],
    ["scheduling", steps.has("appointment")], ["proposal", steps.has("proposal")],
  ] as const;
  for (const [roleId, selectedRole] of specialists) {
    if (selectedRole) roles.push({ roleId, assignees: [{ kind: "agent", id: roleId }],
      actions: { send_text: "deny", send_media: "deny" } });
  }
  const result = await createOperatingPlanVersion({ tenantId, versionId: input.versionId, name: form.name,
    businessType: form.segment, roles, entryAssignment: { roleId: "sales", assignee: form.entry === "human" ? human! : sales },
    knowledgeSources: form.knowledge, offerSources: form.offers,
    intakeFields: form.intake.map(({ label, question }) => ({ fieldId: `campo-${createHash("sha256")
      .update(JSON.stringify([form.segment, label.normalize("NFC").toLowerCase(), question.normalize("NFC").toLowerCase()]))
      .digest("hex")}`, label, question, required: false })),
    clarificationPrompts: form.clarification ? [{ promptId: "esclarecer", label: "Esclarecer pedido", question: form.clarification }] : [],
    draft: { expectedRevision: input.draftRevision, savedBy: userId } });
  return { ...result, revision: input.draftRevision + 1 };
}
