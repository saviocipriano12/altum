import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { hasRecentEvolutionSessionProof } from "@/app/lib/server/whatsapp-channel";
import { hasActiveEvolutionWebhookBinding } from "@/lib/server/messaging/evolution-webhook-binding";
import { isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import { normalizeCommercialOffer } from "@/lib/commercial-offer";
import { operatingPlanRefs, type OperatingPlanVersion } from "./operating-plan";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";

export type CommercialOsReadinessBlocker = {
  code: "runtime_disabled" | "model_unavailable" | "plan_not_active" | "entry_assignment_missing" |
    "entry_assignment_invalid" | "agent_missing" | "human_handoff_missing" | "human_assignment_unavailable" | "channel_not_operational" |
    "whatsapp_connection_unverified" | "knowledge_source_unavailable" | "offer_source_unavailable" | "offer_source_missing" | "offer_next_step_unavailable" |
    "catalog_connection_unavailable" | "catalog_connection_ambiguous";
  detail: string;
};

export type CommercialOsActivationReadiness = {
  ready: boolean;
  tenantId: string;
  planVersionId: string | null;
  planRevision: number | null;
  evidence: {
    activeAgents: number;
    activeHumans: number;
    operationalChannels: string[];
    knowledgeSources: string[];
    offerSources: string[];
    catalogConnectionId: string | null;
  };
  blockers: CommercialOsReadinessBlocker[];
};

type RuntimeReadiness = { executionGate: boolean; modelAvailable: boolean };

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function clean(value: unknown, max = 240): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function runtimeReadiness(): RuntimeReadiness {
  return {
    executionGate: process.env.COMMERCIAL_OS_EXECUTION_ENABLED === "1",
    modelAvailable: Boolean(clean(process.env.OPENAI_API_KEY, 10_000)),
  };
}

function operationalChannel(row: DocumentData): boolean {
  if (clean(row.status, 40).toLowerCase() !== "active") return false;
  const type = clean(row.type, 40).toLowerCase();
  if (type !== "whatsapp") return false;
  const status = clean(row.connectionStatus, 40).toLowerCase();
  if (status) return status === "ready";
  if (row.routingReady === true) return true;
  return row.inboundReady === true && row.outboundReady === true;
}

function validKnowledgeSource(row: DocumentData | undefined, tenantId: string,
  expectedType: "faq" | "policy"): boolean {
  return Boolean(row && row.tenantId === tenantId && row.type === expectedType && row.useInAi !== false &&
    row.availability !== "paused" && !row.archivedAt && clean(row.content, 8_001).length > 0 &&
    clean(row.content, 8_001).length <= 8_000);
}

function validOfferSource(row: DocumentData | undefined, tenantId: string): boolean {
  if (!row || row.tenantId !== tenantId || row.type !== "catalog" || row.useInAi === false ||
      row.availability === "paused" || row.archivedAt || !clean(row.content, 8_001) ||
      clean(row.content, 8_001).length > 8_000) return false;
  const offer = normalizeCommercialOffer(row);
  return Boolean(offer.productName && offer.availability !== "paused");
}

export function evaluateCommercialOsActivation(input: {
  tenantId: string;
  plan: OperatingPlanVersion | null;
  planRevision: number | null;
  users: Array<{ id: string; data: DocumentData }>;
  channels: Array<{ id: string; data: DocumentData }>;
  knowledge: Map<string, DocumentData | undefined>;
  offers?: Map<string, DocumentData | undefined>;
  commerceConnections: Array<{ id: string; data: DocumentData }>;
  runtime: RuntimeReadiness;
  requireAssignedHandoff?: boolean;
  verifiedEvolutionChannels?: ReadonlySet<string>;
}): CommercialOsActivationReadiness {
  const blockers: CommercialOsReadinessBlocker[] = [];
  const plan = input.plan;
  if (!input.runtime.executionGate) blockers.push({ code: "runtime_disabled",
    detail: "A chave global de execução do novo motor está desligada." });
  if (!input.runtime.modelAvailable) blockers.push({ code: "model_unavailable",
    detail: "O provedor de modelo usado pelo novo motor não está configurado." });
  if (!plan || !Number.isSafeInteger(input.planRevision) || Number(input.planRevision) < 1) {
    blockers.push({ code: "plan_not_active", detail: "Nenhum plano operacional imutável está ativo." });
  }

  const agents = plan?.roles.flatMap((role) => role.assignees).filter((owner) => owner.kind === "agent") || [];
  if (!agents.length) blockers.push({ code: "agent_missing",
    detail: "O plano não possui nenhum colaborador de IA responsável por uma função." });
  if (!plan?.entryAssignment) blockers.push({ code: "entry_assignment_missing",
    detail: "O plano não definiu quem recebe um novo atendimento." });
  else {
    const role = plan.roles.find((item) => item.roleId === plan.entryAssignment?.roleId);
    const declared = role?.assignees.some((owner) => owner.kind === plan.entryAssignment?.assignee.kind &&
      owner.id === plan.entryAssignment?.assignee.id);
    if (!role || !declared || role.actions.send_text === "deny") blockers.push({ code: "entry_assignment_invalid",
      detail: "A entrada aponta para um responsável sem permissão para conduzir a conversa." });
  }

  const activeHumans = input.users.filter((row) => row.data.tenantId === input.tenantId &&
    row.data.status === "active");
  if (!activeHumans.length) blockers.push({ code: "human_handoff_missing",
    detail: "Não existe uma pessoa ativa para receber escaladas e exceções." });
  const humanAssignees = plan?.roles.flatMap((role) => role.assignees).filter((owner) => owner.kind === "human") || [];
  if (input.requireAssignedHandoff && activeHumans.length && !humanAssignees.length) blockers.push({
    code: "human_handoff_missing", detail: "Escolha quem da equipe deve receber as transferências no plano." });
  const responders = new Set(activeHumans.filter(({ data }) =>
    ["client_owner", "client_admin", "client_agent"].includes(data.role) &&
    getTenantCapabilities({ status: data.status, role: data.role,
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
      capabilitiesConfigured: Object.prototype.hasOwnProperty.call(data, "capabilities") } as TenantMembership)
      .includes("respond_inbox")).map(({ data }) => data.userId));
  if (humanAssignees.some((person) => !responders.has(person.id))) blockers.push({ code: "human_assignment_unavailable",
    detail: "Revise a equipe do plano. Há responsáveis inativos ou sem permissão para responder conversas." });
  const eligibleChannels = input.channels.filter((row) => row.data.tenantId === input.tenantId &&
    operationalChannel(row.data));
  const channels = eligibleChannels.filter(row => !isEvolutionWhatsAppProvider(row.data.provider) ||
    input.verifiedEvolutionChannels?.has(row.id));
  if (!channels.length && eligibleChannels.length) blockers.push({ code: "whatsapp_connection_unverified",
    detail: "Em Canais, atualize o status do WhatsApp por QR e confira se a sessão está vinculada à Altum para receber mensagens." });
  else if (!channels.length) blockers.push({ code: "channel_not_operational",
    detail: "Conecte um WhatsApp disponível para o atendimento deste plano." });

  const knowledgeSources = plan?.knowledgeSources || [];
  const invalidKnowledge = knowledgeSources.filter((source) =>
    !validKnowledgeSource(input.knowledge.get(source.documentId), input.tenantId, source.type));
  if (invalidKnowledge.length) blockers.push({ code: "knowledge_source_unavailable",
    detail: `Fontes de conhecimento indisponíveis ou inválidas: ${invalidKnowledge.map((row) => row.documentId).join(", ")}.` });

  const offersRequired = Boolean(plan?.roles.some((role) => role.roleId === "offers" &&
    role.assignees.some((owner) => owner.kind === "agent")));
  const offerSources = plan?.offerSources || [];
  if (offersRequired && !offerSources.length) blockers.push({ code: "offer_source_missing",
    detail: "O especialista de ofertas foi escalado sem uma base autorizada de produtos, serviços ou imóveis." });
  const invalidOffers = offerSources.filter((source) =>
    !validOfferSource(input.offers?.get(source.documentId), input.tenantId));
  if (invalidOffers.length) blockers.push({ code: "offer_source_unavailable",
    detail: `Ofertas indisponíveis, pausadas ou fora do tenant: ${invalidOffers.map((row) => row.documentId).join(", ")}.` });
  const requiredNextSteps = new Set(offerSources.flatMap((source) => source.allowedNextSteps || []));
  const hasRole = (roleId: string) => Boolean(plan?.roles.some((role) => role.roleId === roleId && role.assignees.length));
  if (requiredNextSteps.has("appointment") && !hasRole("scheduling")) blockers.push({
    code: "offer_next_step_unavailable", detail: "Há ofertas com agendamento permitido, mas nenhum responsável pelo papel scheduling." });
  if (requiredNextSteps.has("proposal") && !hasRole("proposal")) blockers.push({
    code: "offer_next_step_unavailable", detail: "Há ofertas com proposta permitida, mas nenhum responsável pelo papel proposal." });
  const invalidCheckout = offerSources.filter((source) => source.allowedNextSteps?.includes("checkout") &&
    !normalizeCommercialOffer(input.offers?.get(source.documentId)).checkoutUrl);
  if (invalidCheckout.length) blockers.push({ code: "offer_next_step_unavailable",
    detail: `Ofertas permitem checkout sem link HTTPS válido: ${invalidCheckout.map((row) => row.documentId).join(", ")}.` });
  if (requiredNextSteps.has("human_handoff") && !plan?.roles.some((role) =>
    role.assignees.some((owner) => owner.kind === "human"))) blockers.push({
    code: "offer_next_step_unavailable", detail: "Há ofertas com passagem humana permitida, mas nenhum humano foi declarado no plano." });

  const catalogRequired = Boolean(plan?.roles.some((role) => role.roleId === "catalog" &&
    role.assignees.some((owner) => owner.kind === "agent")));
  const catalogs = input.commerceConnections.filter((row) => row.data.tenantId === input.tenantId &&
    row.data.provider === "shopify" && row.data.status === "active");
  if (catalogRequired && !catalogs.length) blockers.push({ code: "catalog_connection_unavailable",
    detail: "O especialista de catálogo foi escalado sem uma loja Shopify ativa." });
  if (catalogRequired && catalogs.length > 1) blockers.push({ code: "catalog_connection_ambiguous",
    detail: "Há mais de uma loja ativa e o plano ainda não declarou qual catálogo usar." });

  return {
    ready: blockers.length === 0,
    tenantId: input.tenantId,
    planVersionId: plan?.versionId || null,
    planRevision: input.planRevision,
    evidence: {
      activeAgents: new Set(agents.map((owner) => owner.id)).size,
      activeHumans: activeHumans.length,
      operationalChannels: channels.map((row) => row.id),
      knowledgeSources: knowledgeSources.map((source) => source.documentId),
      offerSources: offerSources.map((source) => source.documentId),
      catalogConnectionId: catalogRequired && catalogs.length === 1 ? catalogs[0].id : null,
    },
    blockers,
  };
}

async function readActivationEvidence(db: Firestore, tx: Transaction, tenantId: string,
  plan: OperatingPlanVersion, planRevision: number, runtime: RuntimeReadiness, requireAssignedHandoff = false) {
  const knowledgeSources = plan.knowledgeSources || [], offerSources = plan.offerSources || [];
  const [usersSnapshot, channelsSnapshot, commerceSnapshot, ...sourceSnapshots] = await Promise.all([
    tx.get(db.collection("tenant_users").where("tenantId", "==", tenantId).limit(81)),
    tx.get(db.collection("tenant_channels").where("tenantId", "==", tenantId).limit(41)),
    tx.get(db.collection("ecommerce_connections").where("tenantId", "==", tenantId).limit(101)),
    ...[...knowledgeSources, ...offerSources].map((source) => tx.get(db.collection("kb_docs").doc(source.documentId))),
  ]);
  if (usersSnapshot.size > 80 || channelsSnapshot.size > 40 || commerceSnapshot.size > 100) {
    throw new Error("activation_evidence_incomplete");
  }
  const nowMs = Date.now();
  const verified = await Promise.all(channelsSnapshot.docs.filter(row =>
    isEvolutionWhatsAppProvider(row.get("provider")) && operationalChannel(row.data()) && hasRecentEvolutionSessionProof(row, nowMs))
    .map(async row => await hasActiveEvolutionWebhookBinding(row, tx) ? row.id : null));
  const verifiedEvolutionChannels = new Set(verified.filter(id => id !== null));
  const knowledge = new Map(knowledgeSources.map((source, index) => [source.documentId, sourceSnapshots[index].data()]));
  const offers = new Map(offerSources.map((source, index) => [source.documentId, sourceSnapshots[index + knowledgeSources.length].data()]));
  return evaluateCommercialOsActivation({ tenantId, plan, planRevision,
    users: usersSnapshot.docs.map((row) => ({ id: row.id, data: row.data() })),
    channels: channelsSnapshot.docs.map((row) => ({ id: row.id, data: row.data() })), knowledge, offers,
    commerceConnections: commerceSnapshot.docs.map((row) => ({ id: row.id, data: row.data() })), runtime, requireAssignedHandoff, verifiedEvolutionChannels });
}

export function reviewCommercialOsActivation(input: { plan: OperatingPlanVersion; planRevision: number }, db = adminDb) {
  return db.runTransaction((tx) => readActivationEvidence(db, tx, input.plan.tenantId, input.plan,
    input.planRevision, runtimeReadiness(), true), { readOnly: true });
}

export function commercialOsActivationRefs(db: Firestore, tenantId: string) {
  const headRef = db.collection("commercial_os_activation_heads_v1").doc(digest(tenantId));
  return { headRef, recordRef: (activationId: string) => headRef.collection("records").doc(digest(activationId)) };
}

export function isCommercialOsManaged(settings: DocumentData | undefined): boolean {
  return settings?.commercialOs?.executor === "commercial_os" &&
    ["active", "suspended"].includes(settings.commercialOs.activation?.status);
}

export function isCommercialOsSuspended(settings: DocumentData | undefined): boolean {
  return isCommercialOsManaged(settings) && settings?.commercialOs.executionEnabled === false &&
    settings.commercialOs.activation?.status === "suspended";
}

export function isCertifiedCommercialOsExecution(input: {
  settings: DocumentData | undefined;
  planHead: DocumentData | undefined;
  activation: DocumentData | undefined;
  executionGate?: boolean;
}): boolean {
  const marker = input.settings?.commercialOs?.activation;
  return (input.executionGate ?? process.env.COMMERCIAL_OS_EXECUTION_ENABLED === "1") &&
    input.settings?.ai?.enabled === false && input.settings?.commercialOs?.executionEnabled === true &&
    input.settings.commercialOs.executor === "commercial_os" && marker?.status === "active" &&
    input.activation?.status === "active" && typeof marker.certificateId === "string" &&
    marker.certificateId.length > 0 && marker.certificateId === input.activation.certificateId &&
    marker.planVersionId === input.activation.planVersionId && marker.planRevision === input.activation.planRevision &&
    input.planHead?.activeVersionId === input.activation.planVersionId &&
    input.planHead?.revision === input.activation.planRevision;
}

/** Actions from before a suspension cannot gain authority from a later certificate. */
export function actionMatchesCommercialOsActivation(action: { activationCertificateId?: string },
  activation: DocumentData | undefined): boolean {
  return action.activationCertificateId === undefined
    ? activation?.requiresActionCertificate !== true
    : action.activationCertificateId === activation?.certificateId;
}

export async function suspendCommercialOsExecution(input: {
  tenantId: string; suspensionId: string; expectedCertificateId: string; requestedBy: string; reason: string;
}, db: Firestore = adminDb) {
  const { tenantId, suspensionId, expectedCertificateId, requestedBy, reason } = input;
  if ([tenantId, suspensionId, expectedCertificateId, requestedBy].some((value) =>
    !value || value !== clean(value) || value.includes("/")) || !reason || reason !== clean(reason, 500)) {
    throw new Error("invalid_commercial_os_suspension");
  }
  const { headRef } = commercialOsActivationRefs(db, tenantId);
  const suspensionRef = headRef.collection("suspensions").doc(digest(suspensionId));
  const settingsRef = db.collection("tenant_settings").doc(tenantId);
  return db.runTransaction(async (tx) => {
    const [head, previous, settings] = await Promise.all([
      tx.get(headRef), tx.get(suspensionRef), tx.get(settingsRef),
    ]);
    const record = { tenantId, suspensionId, certificateId: expectedCertificateId, requestedBy, reason };
    if (previous.exists) {
      const saved = previous.data();
      if (Object.entries(record).some(([key, value]) => saved?.[key] !== value)) {
        throw new Error("commercial_os_suspension_id_conflict");
      }
      return { status: "duplicate" as const, suspensionId, currentStatus: head.data()?.status ?? null };
    }
    const activation = head.data();
    if (activation?.tenantId !== tenantId || activation.status !== "active" ||
        activation.certificateId !== expectedCertificateId ||
        !settings.exists || settings.data()?.commercialOs?.activation?.certificateId !== expectedCertificateId) {
      throw new Error("stale_commercial_os_certificate");
    }
    const now = FieldValue.serverTimestamp();
    tx.create(suspensionRef, { ...record, createdAt: now });
    tx.update(headRef, { status: "suspended", suspensionId, requiresActionCertificate: true, updatedAt: now });
    tx.update(settingsRef, { "ai.enabled": false, "commercialOs.executionEnabled": false,
      "commercialOs.activation.status": "suspended", updatedAt: now });
    return { status: "suspended" as const, suspensionId, currentStatus: "suspended" };
  });
}

/**
 * Certifies the complete operating boundary and atomically hands exclusivity from the legacy AI to the new motor.
 * Merely writing executionEnabled is therefore insufficient to produce a valid activation certificate.
 */
export async function certifyAndEnableCommercialOs(input: {
  tenantId: string; activationId: string; expectedPlanRevision: number; requestedBy: string;
  expectedSuspensionId?: string;
  firstActivation?: { versionId: string; draftRevision?: number };
}, options: { db?: Firestore; runtime?: RuntimeReadiness } = {}) {
  const db = options.db || adminDb;
  const tenantId = clean(input.tenantId), activationId = clean(input.activationId), requestedBy = clean(input.requestedBy);
  if (!tenantId || tenantId.includes("/") || !activationId || activationId.includes("/") || !requestedBy ||
      !Number.isSafeInteger(input.expectedPlanRevision) || input.expectedPlanRevision < 1) {
    throw new Error("invalid_commercial_os_activation");
  }
  const settingsRef = db.collection("tenant_settings").doc(tenantId);
  const { headRef: planHeadRef, versionRef, draftRef, activationRef: planActivationRef } = operatingPlanRefs(db, tenantId);
  const { headRef: activationHeadRef, recordRef } = commercialOsActivationRefs(db, tenantId);
  const first = input.firstActivation, draftRevision = first?.draftRevision;
  if (first && (input.expectedSuspensionId || !first.versionId || first.versionId !== clean(first.versionId) ||
      first.versionId.includes("/") || draftRevision !== undefined &&
      (!Number.isSafeInteger(draftRevision) || draftRevision < 1))) throw new Error("invalid_commercial_os_activation");
  return db.runTransaction(async (tx) => {
    const [planHeadSnapshot, existingActivation, activationHead, settingsSnapshot] = await Promise.all([
      tx.get(planHeadRef), tx.get(recordRef(activationId)), tx.get(activationHeadRef), tx.get(settingsRef),
    ]);
    const planHead = planHeadSnapshot.data();
    const currentActivation = activationHead.data();
    if (existingActivation.exists) {
      const previous = existingActivation.data();
      if (previous?.tenantId !== tenantId || previous?.activationId !== activationId ||
          previous?.planRevision !== input.expectedPlanRevision ||
          previous?.requestedBy !== requestedBy ||
          (previous?.firstActivation ?? false) !== Boolean(first) ||
          (first && (previous?.planVersionId !== first.versionId || previous?.draftRevision !== draftRevision)) ||
          previous?.resumedSuspensionId !== input.expectedSuspensionId) throw new Error("activation_id_conflict");
      const stillAuthorized = currentActivation?.tenantId === tenantId &&
        currentActivation.certificateId === previous.certificateId &&
        isCertifiedCommercialOsExecution({ settings: settingsSnapshot.data(), planHead, activation: currentActivation,
          executionGate: options.runtime?.executionGate });
      return { status: "duplicate" as const, report: previous.readiness as CommercialOsActivationReadiness,
        certificateId: stillAuthorized ? previous.certificateId as string : null };
    }
    if (first && (currentActivation || isCommercialOsManaged(settingsSnapshot.data()))) throw new Error("commercial_os_already_activated");
    const currentSuspensionId = currentActivation?.status === "suspended" ? currentActivation.suspensionId : undefined;
    if ((currentActivation && currentActivation.tenantId !== tenantId) ||
        (currentActivation?.status === "suspended" && !clean(currentSuspensionId)) ||
        currentSuspensionId !== input.expectedSuspensionId) throw new Error("stale_commercial_os_suspension");
    const publishesDraft = first !== undefined && draftRevision !== undefined;
    if (publishesDraft) {
      const draft = (await tx.get(draftRef)).data();
      if (draft?.tenantId !== tenantId || draft.versionId !== first.versionId || draft.revision !== draftRevision) {
        throw new Error("stale_draft_revision");
      }
      if ((planHead && planHead.tenantId !== tenantId) || (planHead?.revision ?? 0) !== input.expectedPlanRevision - 1) {
        throw new Error("stale_plan_revision");
      }
    } else if (planHead?.tenantId !== tenantId || planHead.revision !== input.expectedPlanRevision ||
        !clean(planHead.activeVersionId) || (first && first.versionId !== planHead.activeVersionId)) {
      throw new Error("stale_plan_revision");
    }
    if (currentSuspensionId) {
      const settings = settingsSnapshot.data();
      if (!isCommercialOsSuspended(settings) || settings?.ai?.enabled !== false ||
          settings.commercialOs.activation.certificateId !== currentActivation?.certificateId) {
        throw new Error("stale_commercial_os_suspension");
      }
    }
    const versionId = publishesDraft ? first.versionId : planHead!.activeVersionId as string;
    const planSnapshot = await tx.get(versionRef(versionId));
    const plan = planSnapshot.data() as OperatingPlanVersion | undefined;
    if (!plan || plan.tenantId !== tenantId || plan.versionId !== versionId) {
      throw new Error("active_plan_missing");
    }
    const revision = input.expectedPlanRevision;
    const report = await readActivationEvidence(db, tx, tenantId, plan, revision, options.runtime || runtimeReadiness(), Boolean(first));
    if (!report.ready) return { status: "blocked" as const, report };

    const certificateId = digest(tenantId, activationId, String(revision));
    const now = FieldValue.serverTimestamp();
    const certificate = { tenantId, activationId, certificateId, requestedBy,
      planVersionId: plan.versionId, planRevision: revision, status: "active", readiness: report,
      ...(first ? { firstActivation: true } : {}),
      ...(publishesDraft ? { draftRevision } : {}),
      ...(currentSuspensionId ? { resumedSuspensionId: currentSuspensionId } : {}),
      ...(first || currentActivation?.requiresActionCertificate === true ? { requiresActionCertificate: true } : {}),
      createdAt: now };
    if (publishesDraft) {
      tx.set(planHeadRef, { tenantId, activeVersionId: versionId, revision, updatedAt: now });
      tx.create(planActivationRef(`first:${activationId}`), { tenantId, versionId, revision,
        activationId: `first:${activationId}`, createdAt: now, requestedBy });
    }
    tx.create(recordRef(activationId), certificate);
    tx.set(activationHeadRef, { ...certificate, updatedAt: now });
    tx.set(settingsRef, { ai: { enabled: false }, commercialOs: { executionEnabled: true,
      executor: "commercial_os", activation: { certificateId, planVersionId: plan.versionId,
        planRevision: revision, status: "active" } }, updatedAt: now }, { merge: true });
    return { status: "activated" as const, report, certificateId };
  });
}

async function readCertifiedCommercialOsActivation(tenantId: string, db: Firestore) {
  const settingsRef = db.collection("tenant_settings").doc(tenantId);
  const { headRef: planHeadRef } = operatingPlanRefs(db, tenantId);
  const { headRef: activationHeadRef } = commercialOsActivationRefs(db, tenantId);
  const [settingsSnapshot, planHeadSnapshot, activationSnapshot] = await Promise.all([
    settingsRef.get(), planHeadRef.get(), activationHeadRef.get(),
  ]);
  const activation = activationSnapshot.data();
  return isCertifiedCommercialOsExecution({ settings: settingsSnapshot.data(), planHead: planHeadSnapshot.data(), activation })
    ? activation : undefined;
}

export async function hasCertifiedCommercialOsExecution(tenantId: string, db: Firestore = adminDb,
  expectedCertificateId?: string): Promise<boolean> {
  const activation = await readCertifiedCommercialOsActivation(tenantId, db);
  return Boolean(activation && (expectedCertificateId === undefined || activation.certificateId === expectedCertificateId));
}

/** A job approved before the current activation cannot create a new outbound action after a suspension. */
export async function commercialOsOutboundJobCertificate(tenantId: string, jobCreatedAt: unknown, db: Firestore): Promise<string> {
  const activation = await readCertifiedCommercialOsActivation(tenantId, db);
  if (!activation) throw new Error("commercial_os_not_exclusive_executor");
  if (activation.requiresActionCertificate === true) {
    const activatedAt = activation.createdAt;
    if (!(jobCreatedAt instanceof Timestamp) || !(activatedAt instanceof Timestamp) ||
        jobCreatedAt.seconds < activatedAt.seconds || jobCreatedAt.seconds === activatedAt.seconds &&
          jobCreatedAt.nanoseconds <= activatedAt.nanoseconds) throw new Error("stale_action_activation");
  }
  return activation.certificateId as string;
}
