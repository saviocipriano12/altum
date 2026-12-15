import { adminDb } from "@/app/lib/server/firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { getBusinessProfilePipelineStages } from "@/lib/business-profiles";
import {
  getPipelineStageDefinition,
  getPipelineStageIndex,
  normalizePipelineStageId,
  normalizePipelineStages,
  validateCustomizedPipelineStages,
  type PipelineStageDefinition,
} from "@/lib/pipeline";
import { getTenantSettings } from "@/lib/server/tenant";

/** Only known configuration defects may become a permanent funnel denial.
 * Transport, permission and unexpected failures retain their original identity. */
export class TenantPipelineConfigurationError extends Error {}

export class InvalidPipelineStageError extends Error {
  constructor() { super("Esta etapa nao pertence ao funil atual da empresa. Atualize a tela e escolha uma etapa valida."); }
}

export function assertPipelineStageExists(stages: PipelineStageDefinition[], stageId: string) {
  if (!stageId || !stages.some(stage => stage.id === stageId)) throw new InvalidPipelineStageError();
}

/** Same direct/legacy/profile precedence as the reader, but inside the effect
 * transaction: a concurrent funnel edit must invalidate an accepted mutation. */
export async function loadTenantPipelineInTransaction(tx: FirebaseFirestore.Transaction, tenantId: string) {
  const direct = await tx.get(adminDb.collection("pipeline").doc(tenantId));
  let snapshot = direct;
  if (!direct.exists) {
    const legacy = await tx.get(adminDb.collection("pipeline").where("tenantId", "==", tenantId).limit(2));
    if (legacy.size > 1) throw new TenantPipelineConfigurationError("Funil ambiguo: revisar configuracao antes da mutacao.");
    snapshot = legacy.docs[0] || direct;
  }
  if (snapshot.exists) {
    if (snapshot.data()?.tenantId && snapshot.data()?.tenantId !== tenantId) throw new TenantPipelineConfigurationError("Funil de outra empresa.");
    const invalid = validateCustomizedPipelineStages(snapshot.data()?.stages);
    if (invalid) throw new TenantPipelineConfigurationError(`Funil invalido para mutacao: ${invalid}`);
    return { stages: normalizePipelineStages(snapshot.data()?.stages),
      version: `${snapshot.ref.path}:${snapshot.updateTime!.seconds}:${snapshot.updateTime!.nanoseconds}` };
  }
  let settings = await tx.get(adminDb.collection("tenant_settings").doc(tenantId));
  if (!settings.exists) {
    const legacy = await tx.get(adminDb.collection("tenant_settings").where("tenantId", "==", tenantId).limit(2));
    if (legacy.size > 1) throw new TenantPipelineConfigurationError("Configuracao empresarial ambigua.");
    settings = legacy.docs[0] || settings;
  }
  if (settings.data()?.tenantId && settings.data()?.tenantId !== tenantId) throw new TenantPipelineConfigurationError("Configuracao de outra empresa.");
  return { stages: getBusinessProfilePipelineStages(settings.data()?.businessProfileId),
    version: settings.exists ? `${settings.ref.path}:${settings.updateTime!.seconds}:${settings.updateTime!.nanoseconds}` : "default-business-profile" };
}

export type TenantPipelineOwner = {
  userId: string;
  name: string;
  email: string;
  role: string;
  team: string;
  availability: string;
};

export type LeadStagePolicy = {
  stageId: string;
  stageLabel: string;
  slaHours: number | null;
  followUpHours: number | null;
  ownerUserId: string | null;
  ownerName: string | null;
  stageUpdatedAt: unknown;
  slaDueAt: string | null;
  slaBreached: boolean;
};

function cleanText(value: unknown, max = 180) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  if (typeof value === "number") return new Date(value);
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export async function listTenantPipelineOwners(tenantId: string) {
  const snap = await adminDb.collection("tenant_users").where("tenantId", "==", tenantId).limit(80).get();
  return snap.docs
    .map((doc) => {
      const data = doc.data() as Record<string, unknown>;
      return {
        userId: cleanText(data.userId, 140),
        name: cleanText(data.name, 140) || cleanText(data.email, 180) || "Sem nome",
        email: cleanText(data.email, 180),
        role: cleanText(data.role, 40) || "client_viewer",
        team: cleanText(data.team, 80),
        availability: cleanText(data.availability, 20) || "online",
      } satisfies TenantPipelineOwner;
    })
    .filter((item) => item.userId)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export async function loadTenantPipelineStages(tenantId: string) {
  const direct = await adminDb.collection("pipeline").doc(tenantId).get();
  if (direct.exists) {
    const data = direct.data() as Record<string, unknown>;
    if ((data.tenantId || tenantId) === tenantId) {
      return normalizePipelineStages(data.stages);
    }
  }

  const querySnap = await adminDb.collection("pipeline").where("tenantId", "==", tenantId).limit(1).get();
  if (!querySnap.empty) {
    const data = querySnap.docs[0].data() as Record<string, unknown>;
    return normalizePipelineStages(data.stages);
  }

  const settings = await getTenantSettings(tenantId);
  return getBusinessProfilePipelineStages(settings?.businessProfileId);
}

export async function loadTenantPipelineConfig(tenantId: string) {
  const [stages, owners] = await Promise.all([loadTenantPipelineStages(tenantId), listTenantPipelineOwners(tenantId)]);
  return { stages, owners };
}

export async function saveTenantPipelineStages(input: {
  tenantId: string; stages: PipelineStageDefinition[]; actorId: string; actorName: string;
  expectedStages?: unknown; requestId?: unknown;
}) {
  const validationError = validateCustomizedPipelineStages(input.stages);
  if (validationError) throw new Error(validationError);
  const stages = normalizePipelineStages(input.stages), guarded = input.requestId !== undefined || input.expectedStages !== undefined;
  if (guarded && (typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{12,100}$/.test(input.requestId) || validateCustomizedPipelineStages(input.expectedStages))) {
    throw new RouteAuthError(400, "invalid_pipeline_attempt", "Atualize o editor antes de salvar o funil.");
  }
  if (guarded && !stages.some(stage => !stage.isTerminal)) throw new RouteAuthError(400, "pipeline_needs_open_stage", "Mantenha pelo menos uma etapa em andamento.");
  const expected = guarded ? normalizePipelineStages(input.expectedStages) : null;
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const fingerprint = digest({ stages, expected });
  const ref = adminDb.collection("pipeline").doc(input.tenantId);
  const receiptRef = guarded ? adminDb.collection("tenants").doc(input.tenantId).collection("pipeline_configuration_receipts").doc(digest([input.tenantId, input.actorId, input.requestId])) : null;
  return adminDb.runTransaction(async (transaction) => {
    if (guarded) await assertTransactionalTenantAuthority(transaction, { tenantId: input.tenantId, userId: input.actorId, capability: "manage_pipeline", module: "crm" });
    const receipt = receiptRef ? await transaction.get(receiptRef) : null;
    if (receipt?.exists) {
      if (receipt.get("fingerprint") !== fingerprint || receipt.get("actorId") !== input.actorId || receipt.get("tenantId") !== input.tenantId) throw new RouteAuthError(409, "pipeline_attempt_mismatch", "Esta tentativa já foi usada para outra alteração.");
    }
    let current: Awaited<ReturnType<typeof loadTenantPipelineInTransaction>>;
    try { current = await loadTenantPipelineInTransaction(transaction, input.tenantId); }
    catch (error) {
      if (receipt?.exists && error instanceof TenantPipelineConfigurationError) throw new RouteAuthError(409, "pipeline_current_unavailable", "Seu salvamento anterior foi confirmado, mas o funil atual precisa de revisão. Nenhuma alteração foi reaplicada.");
      if (error instanceof TenantPipelineConfigurationError) throw new RouteAuthError(409, "pipeline_changed", "O funil atual não pôde ser validado. Suas alterações não foram gravadas; preserve sua edição e confira a configuração.");
      throw error;
    }
    if (receipt?.exists) {
      return { stages: current.stages, replayed: true, isCurrent: JSON.stringify(current.stages) === JSON.stringify(stages) };
    }
    if (expected && JSON.stringify(current.stages) !== JSON.stringify(expected)) throw new RouteAuthError(409, "pipeline_changed", "O funil mudou desde que você abriu o editor. Suas alterações não foram gravadas; confira a versão atual.");
    const removedStages = current.stages.filter(stage => !stages.some(next => next.id === stage.id));
    const changedKinds = current.stages.filter(stage => stages.some(next => next.id === stage.id && Boolean(next.isTerminal) !== Boolean(stage.isTerminal)));
    if (removedStages.length) {
      const automations = await transaction.get(adminDb.collection("automations").where("tenantId", "==", input.tenantId));
      if (automations.docs.some(doc => doc.get("enabled") !== false && doc.get("status") !== "paused" && (doc.get("actions") || []).some((action: { type?: string; stageId?: string }) => action.type === "move_stage" && removedStages.some(stage => stage.id === normalizePipelineStageId(action.stageId, ""))))) {
        throw new RouteAuthError(409, "pipeline_stage_automation", "Uma automação ativa move oportunidades para uma etapa removida. Ajuste ou pause o fluxo antes de remover a etapa.");
      }
    }
    const followUp = await transaction.get(adminDb.collection("automatic_follow_up_policies").doc(input.tenantId));
    if (followUp.get("enabled") === true && !stages.some(stage => stage.id === normalizePipelineStageId(followUp.get("stageId"), "") && !stage.isTerminal)) {
      throw new RouteAuthError(409, "pipeline_stage_follow_up", "A retomada automática usa uma etapa que ficaria encerrada ou seria removida. Ajuste ou pause a retomada antes de salvar.");
    }
    // A configuration deletion is infrequent. Project only the two stage fields
    // once, so old case/spacing/accent variants cannot escape the same
    // normalization used by the CRM. No customer bodies are loaded or changed.
    const stageHeaders = removedStages.length || changedKinds.length ? await transaction.get(adminDb.collection("leads").where("tenantId", "==", input.tenantId).select("pipelineStage", "stage")) : null;
    for (const removed of [...removedStages, ...changedKinds]) {
      if (stageHeaders?.docs.some(doc => normalizePipelineStageId(doc.get("pipelineStage") || doc.get("stage")) === removed.id)) {
        throw new RouteAuthError(409, "pipeline_stage_in_use", `A etapa “${removed.label}” ainda tem oportunidades. Mova esses registros antes de remover a etapa ou mudar seu tipo.`);
      }
    }
    transaction.set(ref, {
      tenantId: input.tenantId, stages,
      // Manual configuration must survive future starter-kit/blueprint applications.
      blueprintManaged: false, starterKitManaged: false, customizationSource: "manual",
      updatedAt: FieldValue.serverTimestamp(), updatedBy: input.actorId, updatedByName: input.actorName,
    }, { merge: true });
    if (receiptRef) transaction.create(receiptRef, { tenantId: input.tenantId, actorId: input.actorId, fingerprint, createdAt: FieldValue.serverTimestamp() });
    return { stages, replayed: false, isCurrent: true };
  });
}

export function comparePipelineStages(currentStage: string, targetStage: string, stages: PipelineStageDefinition[]) {
  return getPipelineStageIndex(targetStage, stages) - getPipelineStageIndex(currentStage, stages);
}

export function buildLeadStagePolicy(input: {
  lead: Record<string, unknown>;
  stages: PipelineStageDefinition[];
}) {
  const currentStage = normalizePipelineStageId(input.lead.pipelineStage || input.lead.stage || "captado");
  const stage = getPipelineStageDefinition(currentStage, input.stages);
  const stageUpdatedAt = input.lead.stageUpdatedAt || input.lead.updatedAt || input.lead.createdAt || null;
  const stageStartDate = toDate(stageUpdatedAt);
  const slaDueAt =
    stageStartDate && typeof stage.slaHours === "number" && stage.slaHours > 0
      ? new Date(stageStartDate.getTime() + stage.slaHours * 3600_000).toISOString()
      : null;

  return {
    stageId: stage.id,
    stageLabel: stage.label,
    slaHours: typeof stage.slaHours === "number" ? stage.slaHours : null,
    followUpHours: typeof stage.followUpHours === "number" ? stage.followUpHours : null,
    ownerUserId: stage.ownerUserId || cleanText(input.lead.ownerId, 140) || null,
    ownerName: stage.ownerName || cleanText(input.lead.owner, 140) || null,
    stageUpdatedAt,
    slaDueAt,
    slaBreached: Boolean(slaDueAt && new Date(slaDueAt).getTime() <= Date.now()),
  } satisfies LeadStagePolicy;
}
