import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { matchesShopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import type { LiveCatalogResult } from "@/lib/shopify-live-catalog";
import type { LiveVariantMediaResult } from "@/lib/shopify-variant-media";
import type { CatalogPurchaseEvidence } from "./catalog-purchase-specialist";
import type { CatalogAlternativesEvidence } from "./catalog-alternatives-specialist";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";
import { explicitCatalogSize } from "./catalog-selection";
import { readCommercialShopifyCatalog, type ShopifyCatalogLookup } from "./catalog-live-read";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type CatalogEvidence = {
  source: "shopify_live";
  connectionId: string;
  connectionLease?: string;
  checkedAt: string;
  searchQuery: string;
  currency: string;
  requestedSize?: string;
  searchState: "candidates" | "no_results" | "incomplete";
  productsComplete: boolean;
  candidates: Array<{
    productId: string; name: string; status: string; productUrl: string | null;
    productImage: { url: string; scope: "product" } | null;
    variantsComplete: boolean;
    variants: Array<{ variantId: string; title: string; options: Array<{ name: string; value: string }>;
      price: string | null; availability: "in_stock" | "out_of_stock" | "backorder_possible" | "unknown" }>;
  }>;
};

export type CatalogBlock = {
  source: "catalog_blocked";
  status: "needs_clarification" | "needs_attention";
  reasonCode: "missing_search_query" | "connection_unavailable" | "connection_ambiguous" |
    "connection_selection_incomplete" | "model_unavailable" | "lookup_unavailable";
};
export type CatalogVariantMediaEvidence = LiveVariantMediaResult & {
  selectionSourceId: string;
  connectionLease?: string;
  additionalPhotos?: true;
  requestedPhoto?: true;
  mediaState: "images" | "no_images" | "variant_missing" | "incomplete";
};
export type CatalogTaskResult = CatalogEvidence | CatalogVariantMediaEvidence | CatalogPurchaseEvidence |
  CatalogAlternativesEvidence | CatalogBlock;

/** A search returns evidence and candidates, never a guessed product or variant choice. */
export function catalogEvidenceFromLive(input: { catalog: LiveCatalogResult; connectionId: string; searchQuery: string }): CatalogEvidence {
  const { catalog, connectionId, searchQuery } = input;
  if (catalog.source !== "shopify_live" || catalog.connectionId !== connectionId ||
      !Number.isFinite(Date.parse(catalog.checkedAt)) || catalog.products.length > 6) {
    throw new Error("invalid_catalog_source");
  }
  return {
    source: "shopify_live", connectionId, checkedAt: catalog.checkedAt, searchQuery,
    currency: catalog.currency,
    searchState: !catalog.productsComplete ? "incomplete" : catalog.products.length ? "candidates" : "no_results",
    productsComplete: catalog.productsComplete,
    candidates: catalog.products.map((product) => ({
      productId: product.id, name: product.name, status: product.status,
      productUrl: product.onlineStoreUrl,
      // Shopify's featuredMedia belongs to the product. It does not prove the selected variant's photo.
      productImage: product.imageUrl ? { url: product.imageUrl, scope: "product" as const } : null,
      variantsComplete: product.variantsComplete,
      variants: product.variants.map((variant) => ({
        variantId: variant.id, title: variant.title, options: variant.options,
        price: variant.price, availability: variant.availability,
      })),
    })),
  };
}

export type CatalogLookup = ShopifyCatalogLookup<{ query: string }>;

/** Runs a read-only specialist lookup, then persists its result only while the case and plan are current. */
export async function runCatalogSpecialistTask(input: {
  tenantId: string; caseId: string; taskId: string; connectionId: string; searchQuery: string;
}, db: Firestore = adminDb, lookup?: CatalogLookup): Promise<{ status: "completed" | "duplicate"; evidence: CatalogEvidence }> {
  const searchQuery = input.searchQuery.trim();
  if (!searchQuery || searchQuery.length > 300) throw new Error("invalid_catalog_search_query");
  if (!input.connectionId || input.connectionId.includes("/") || input.connectionId.length > 180) {
    throw new Error("invalid_catalog_connection_id");
  }
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const resultSourceId = `task-result:${input.taskId}`;
  const resultEventRef = caseRef.collection("events").doc(digest(resultSourceId));
  const first = (await taskRef.get()).data();
  if (!first || first.tenantId !== input.tenantId || first.caseId !== input.caseId ||
      first.taskId !== input.taskId || first.roleId !== "catalog" || first.assignedTo?.kind !== "agent") {
    throw new Error("catalog_task_not_authorized");
  }
  if (first.status === "completed") {
    if (first.result?.connectionId !== input.connectionId || first.result?.searchQuery !== searchQuery) {
      throw new Error("catalog_task_result_conflict");
    }
    return { status: "duplicate", evidence: first.result as CatalogEvidence };
  }
  if (first.status !== "pending") throw new Error("catalog_task_not_pending");
  const { catalog, connectionRef, connectionLease } = await readCommercialShopifyCatalog({
    tenantId: input.tenantId, connectionId: input.connectionId, query: searchQuery,
  }, db, lookup);
  const baseEvidence = { ...catalogEvidenceFromLive({ catalog, connectionId: input.connectionId, searchQuery }), connectionLease };
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [taskSnapshot, caseSnapshot, headSnapshot, connectionSnapshot, resultEventSnapshot] = await Promise.all([
      tx.get(taskRef), tx.get(caseRef), tx.get(headRef),
      tx.get(connectionRef),
      tx.get(resultEventRef),
    ]);
    const task = taskSnapshot.data(), state = caseSnapshot.data(), head = headSnapshot.data();
    const currentConnection = connectionSnapshot.data();
    if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
        task.roleId !== "catalog" || task.assignedTo?.kind !== "agent") throw new Error("catalog_task_not_authorized");
    if (task.status === "completed") {
      if (task.result?.connectionId !== input.connectionId || task.result?.searchQuery !== searchQuery) {
        throw new Error("catalog_task_result_conflict");
      }
      return { status: "duplicate" as const, evidence: task.result as CatalogEvidence };
    }
    if (task.status !== "pending" || state?.tenantId !== input.tenantId || state?.caseId !== input.caseId ||
        state.version !== task.caseVersion || state.routeActive === false ||
        head?.tenantId !== input.tenantId || head.activeVersionId !== task.planVersionId ||
        head.revision !== task.planRevision) throw new Error("stale_catalog_task");
    if (resultEventSnapshot.exists) throw new Error("catalog_result_event_conflict");
    if (!matchesShopifyConnectionLease(input.connectionId, input.tenantId, currentConnection, connectionLease)) {
      throw new Error("catalog_connection_changed");
    }
    const source = (await tx.get(caseRef.collection("events").doc(digest(task.sourceId)))).data();
    let requestedSize = null;
    if (source?.kind === "customer_message" && source.tenantId === input.tenantId && source.caseId === input.caseId &&
        source.sourceId === task.sourceId && typeof source.referenceId === "string" && !source.requiresHumanReview &&
        typeof state.primaryChatId === "string" && state.primaryChatId) {
      const message = (await tx.get(db.collection("messages").doc(source.referenceId))).data();
      if (message?.tenantId === input.tenantId && message.sender === "client" && message.chatId === state.primaryChatId &&
          typeof message.text === "string") requestedSize = explicitCatalogSize(message.text);
    }
    const evidence = requestedSize ? { ...baseEvidence, requestedSize } : baseEvidence;
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "triage", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.update(taskRef, { status: "completed", result: evidence, completedCaseVersion: version, updatedAt: now });
    tx.create(resultEventRef, { tenantId: input.tenantId, caseId: input.caseId, sourceId: resultSourceId,
      kind: "specialist_result", referenceId: input.taskId, roleId: "catalog", version, createdAt: now });
    return { status: "completed" as const, evidence };
  });
}

/** Ends a task with a visible, actionable result when no reliable catalog lookup can be made. */
export async function blockCatalogSpecialistTask(input: {
  tenantId: string; caseId: string; taskId: string; block: CatalogBlock;
}, db: Firestore = adminDb): Promise<{ status: "completed" | "duplicate"; result: CatalogBlock }> {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const sourceId = `task-result:${input.taskId}`;
  const eventRef = caseRef.collection("events").doc(digest(sourceId));
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [taskSnapshot, caseSnapshot, headSnapshot, eventSnapshot] = await Promise.all([
      tx.get(taskRef), tx.get(caseRef), tx.get(headRef), tx.get(eventRef),
    ]);
    const task = taskSnapshot.data(), state = caseSnapshot.data(), head = headSnapshot.data();
    if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
        task.roleId !== "catalog" || task.assignedTo?.kind !== "agent") throw new Error("catalog_task_not_authorized");
    if (task.status === "completed") {
      if (JSON.stringify(task.result) !== JSON.stringify(input.block)) throw new Error("catalog_task_result_conflict");
      return { status: "duplicate" as const, result: input.block };
    }
    if (task.status !== "pending" || state?.tenantId !== input.tenantId || state?.caseId !== input.caseId ||
        state.version !== task.caseVersion || state.routeActive === false ||
        head?.tenantId !== input.tenantId || head.activeVersionId !== task.planVersionId ||
        head.revision !== task.planRevision || eventSnapshot.exists) throw new Error("stale_catalog_task");
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "triage", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.update(taskRef, { status: "completed", result: input.block,
      completedCaseVersion: version, updatedAt: now });
    tx.create(eventRef, { tenantId: input.tenantId, caseId: input.caseId, sourceId,
      kind: "specialist_result", referenceId: input.taskId, roleId: "catalog", version, createdAt: now });
    return { status: "completed" as const, result: input.block };
  });
}
