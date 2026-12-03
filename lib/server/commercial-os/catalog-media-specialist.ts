import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { connectionConfigFromDoc, getCommerceProvider, readCommerceCredentials } from "@/lib/server/commerce/registry";
import { matchesShopifyConnectionLease, shopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import { SHOPIFY_PRODUCT_MEDIA_LIMIT, type LiveVariantMediaResult } from "@/lib/shopify-variant-media";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";
import type { CatalogVariantMediaEvidence } from "./catalog-specialist";
import type { CatalogVariantSelection } from "./catalog-selection";

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type VariantMediaLookup = (input: { tenantId: string; connectionId: string; productId: string;
  variantId: string }, db: Firestore) => Promise<LiveVariantMediaResult>;

export function catalogMediaSelectionSourceId(task: { taskKind?: unknown; sourceId?: unknown;
  selectionSourceId?: unknown } | undefined) {
  if (!task) return null;
  const source = task.taskKind === "catalog_variant_photo" || task.taskKind === "catalog_more_variant_media"
    ? task.selectionSourceId : task.sourceId;
  return typeof source === "string" && source ? source : null;
}

export function variantMediaEvidenceFromLive(input: { media: LiveVariantMediaResult;
  selection: Pick<CatalogVariantSelection, "connectionId" | "productId" | "variantId" | "customerSourceId"> }):
CatalogVariantMediaEvidence {
  const { media, selection } = input;
  const validUrl = (value: string) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch { return false; }
  };
  if (media.source !== "shopify_variant_media" || media.connectionId !== selection.connectionId ||
      media.productId !== selection.productId || media.variantId !== selection.variantId ||
      !Number.isFinite(Date.parse(media.checkedAt)) || media.images.length > SHOPIFY_PRODUCT_MEDIA_LIMIT ||
      !media.variantFound && media.images.length > 0 ||
      new Set(media.images.map((item) => item.mediaId)).size !== media.images.length ||
      media.images.some((item) => !/^gid:\/\/shopify\/MediaImage\/\d+$/.test(item.mediaId) ||
        !validUrl(item.url))) throw new Error("variant_media_source_mismatch");
  return { ...media, selectionSourceId: selection.customerSourceId,
    mediaState: !media.variantFound ? "variant_missing" : !media.mediaComplete ? "incomplete" :
      media.images.length ? "images" : "no_images" };
}

async function liveVariantMediaLookup(input: { connectionId: string; productId: string;
  variantId: string }, connection: FirebaseFirestore.DocumentData): Promise<LiveVariantMediaResult> {
  const provider = getCommerceProvider("shopify");
  if (!provider.lookupVariantMedia) throw new Error("variant_media_lookup_unsupported");
  return provider.lookupVariantMedia({ connection: connectionConfigFromDoc(input.connectionId, connection),
    credentials: readCommerceCredentials(connection.apiCredentials),
    productId: input.productId, variantId: input.variantId });
}

/** Reads exact variant media and records evidence only while the task, case and plan remain current. */
export async function runCatalogVariantMediaTask(input: { tenantId: string; caseId: string; taskId: string;
  selectionSourceId: string }, db: Firestore = adminDb,
lookup?: VariantMediaLookup): Promise<{
  status: "completed" | "duplicate"; evidence: CatalogVariantMediaEvidence;
}> {
  const caseRef = db.collection("commercial_cases_v1").doc(hash(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(hash(input.taskId));
  const selectionRef = caseRef.collection("catalog_variant_selections").doc(hash(input.selectionSourceId));
  const eventRef = caseRef.collection("events").doc(hash(`task-result:${input.taskId}`));
  const [taskFirst, selectionFirst] = await Promise.all([taskRef.get(), selectionRef.get()]);
  const task = taskFirst.data(), selection = selectionFirst.data() as CatalogVariantSelection | undefined;
  const additionalPhotos = task?.taskKind === "catalog_more_variant_media";
  const requestedPhoto = task?.taskKind === "catalog_variant_photo";
  if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
      task.roleId !== "catalog" || task.assignedTo?.kind !== "agent" ||
      catalogMediaSelectionSourceId(task) !== input.selectionSourceId || selection?.tenantId !== input.tenantId ||
      selection.caseId !== input.caseId || selection.customerSourceId !== input.selectionSourceId) {
    throw new Error("variant_media_task_not_authorized");
  }
  if (task.status === "completed") {
    if (task.result?.source !== "shopify_variant_media" ||
        task.result.selectionSourceId !== input.selectionSourceId) throw new Error("variant_media_result_conflict");
    return { status: "duplicate", evidence: task.result as CatalogVariantMediaEvidence };
  }
  if (task.status !== "pending") throw new Error("variant_media_task_not_pending");
  const connectionRef = db.collection("ecommerce_connections").doc(selection.connectionId);
  const connectionFirst = (await connectionRef.get()).data();
  if (connectionFirst?.tenantId !== input.tenantId) throw new Error("catalog_connection_unavailable");
  const connectionLease = shopifyConnectionLease(selection.connectionId, connectionFirst);
  const lookupInput = { tenantId: input.tenantId, connectionId: selection.connectionId,
    productId: selection.productId, variantId: selection.variantId };
  const media = await (lookup ? lookup(lookupInput, db) : liveVariantMediaLookup(lookupInput, connectionFirst));
  const evidence = { ...variantMediaEvidenceFromLive({ media, selection }), connectionLease,
    ...(additionalPhotos ? { additionalPhotos: true as const } : {}),
    ...(requestedPhoto ? { requestedPhoto: true as const } : {}) };
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [taskSnap, selectionSnap, caseSnap, headSnap, connectionSnap, eventSnap] = await Promise.all([
      tx.get(taskRef), tx.get(selectionRef), tx.get(caseRef), tx.get(headRef),
      tx.get(connectionRef), tx.get(eventRef),
    ]);
    const currentTask = taskSnap.data(), currentSelection = selectionSnap.data();
    const state = caseSnap.data(), head = headSnap.data(), connection = connectionSnap.data();
    if (currentTask?.tenantId !== input.tenantId || currentTask.caseId !== input.caseId ||
        currentTask.taskId !== input.taskId || currentTask.roleId !== "catalog" ||
        currentTask.assignedTo?.kind !== "agent" || currentTask.taskKind !== task.taskKind || currentTask.sourceId !== task.sourceId ||
        catalogMediaSelectionSourceId(currentTask) !== input.selectionSourceId ||
        currentSelection?.tenantId !== input.tenantId || currentSelection.caseId !== input.caseId ||
        currentSelection.customerSourceId !== input.selectionSourceId ||
        currentSelection.connectionId !== evidence.connectionId ||
        currentSelection.productId !== evidence.productId || currentSelection.variantId !== evidence.variantId) {
      throw new Error("variant_media_task_not_authorized");
    }
    if (currentTask.status === "completed") {
      if (currentTask.result?.source !== "shopify_variant_media" ||
          currentTask.result.selectionSourceId !== input.selectionSourceId) throw new Error("variant_media_result_conflict");
      return { status: "duplicate" as const, evidence: currentTask.result as CatalogVariantMediaEvidence };
    }
    if (currentTask.status !== "pending" || state?.tenantId !== input.tenantId || state.caseId !== input.caseId ||
        state.version !== currentTask.caseVersion || state.routeActive === false ||
        head?.tenantId !== input.tenantId || head.activeVersionId !== currentTask.planVersionId ||
        head.revision !== currentTask.planRevision || eventSnap.exists) throw new Error("stale_variant_media_task");
    if (!matchesShopifyConnectionLease(selection.connectionId, input.tenantId, connection, connectionLease)) {
      throw new Error("catalog_connection_changed");
    }
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "triage", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.update(taskRef, { status: "completed", result: evidence, completedCaseVersion: version, updatedAt: now });
    tx.create(eventRef, { tenantId: input.tenantId, caseId: input.caseId,
      sourceId: `task-result:${input.taskId}`, kind: "specialist_result", referenceId: input.taskId,
      roleId: "catalog", version, createdAt: now });
    return { status: "completed" as const, evidence };
  });
}
