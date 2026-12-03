import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { matchesShopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import type { LiveCatalogResult } from "@/lib/shopify-live-catalog";
import type { CatalogVariantSelection } from "./catalog-selection";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";
import { readCommercialShopifyCatalog, type ShopifyCatalogLookup } from "./catalog-live-read";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type CatalogPurchaseEvidence = {
  source: "shopify_purchase_link";
  connectionId: string;
  connectionLease?: string;
  selectionSourceId: string;
  productId: string;
  variantId: string;
  productName: string;
  variantTitle: string;
  checkedAt: string;
  availability: "in_stock" | "backorder_possible" | "out_of_stock" | "unknown";
  purchaseState: "ready" | "unavailable" | "incomplete";
  purchaseUrl: string | null;
};

export type PurchaseCatalogLookup = ShopifyCatalogLookup<{ productId: string }>;

function exactPurchaseUrl(productUrl: string | null, variantId: string): string | null {
  const match = /^gid:\/\/shopify\/ProductVariant\/(\d+)$/.exec(variantId);
  if (!match || !productUrl) return null;
  try {
    const url = new URL(productUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.searchParams.set("variant", match[1]);
    url.hash = "";
    return url.href;
  } catch { return null; }
}

export function purchaseEvidenceFromLive(input: { catalog: LiveCatalogResult;
  selection: Pick<CatalogVariantSelection, "connectionId" | "productId" | "variantId" | "customerSourceId"> }):
CatalogPurchaseEvidence {
  const { catalog, selection } = input;
  if (catalog.source !== "shopify_live" || catalog.connectionId !== selection.connectionId ||
      !Number.isFinite(Date.parse(catalog.checkedAt)) || !catalog.productsComplete || catalog.products.length !== 1) {
    throw new Error("purchase_catalog_source_mismatch");
  }
  const product = catalog.products[0];
  if (product.id !== selection.productId || product.status.toUpperCase() !== "ACTIVE") {
    throw new Error("purchase_catalog_product_mismatch");
  }
  const variant = product.variants.find((item) => item.id === selection.variantId);
  if (!variant || !product.variantsComplete) {
    return { source: "shopify_purchase_link", connectionId: selection.connectionId,
      selectionSourceId: selection.customerSourceId, productId: selection.productId,
      variantId: selection.variantId, productName: product.name, variantTitle: variant?.title || "",
      checkedAt: catalog.checkedAt, availability: variant?.availability || "unknown",
      purchaseState: "incomplete", purchaseUrl: null };
  }
  const purchaseUrl = exactPurchaseUrl(product.onlineStoreUrl, variant.id);
  const purchaseState = variant.availability === "out_of_stock" ? "unavailable"
    : purchaseUrl && ["in_stock", "backorder_possible"].includes(variant.availability) ? "ready"
      : "incomplete";
  return { source: "shopify_purchase_link", connectionId: selection.connectionId,
    selectionSourceId: selection.customerSourceId, productId: selection.productId,
    variantId: selection.variantId, productName: product.name, variantTitle: variant.title,
    checkedAt: catalog.checkedAt, availability: variant.availability, purchaseState,
    purchaseUrl: purchaseState === "ready" ? purchaseUrl : null };
}

/** Rechecks the exact selected variant before a purchase link can be offered. */
export async function runCatalogPurchaseTask(input: { tenantId: string; caseId: string; taskId: string;
  selectionSourceId: string }, db: Firestore = adminDb,
lookup?: PurchaseCatalogLookup): Promise<{
  status: "completed" | "duplicate"; evidence: CatalogPurchaseEvidence;
}> {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const selectionRef = caseRef.collection("catalog_variant_selections").doc(digest(input.selectionSourceId));
  const eventRef = caseRef.collection("events").doc(digest(`task-result:${input.taskId}`));
  const [taskFirst, selectionFirst] = await Promise.all([taskRef.get(), selectionRef.get()]);
  const task = taskFirst.data(), selection = selectionFirst.data() as CatalogVariantSelection | undefined;
  if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
      task.roleId !== "catalog" || task.assignedTo?.kind !== "agent" ||
      task.taskKind !== "catalog_purchase_link" || task.selectionSourceId !== input.selectionSourceId ||
      selection?.tenantId !== input.tenantId || selection.caseId !== input.caseId ||
      selection.customerSourceId !== input.selectionSourceId) throw new Error("purchase_task_not_authorized");
  if (task.status === "completed") {
    if (task.result?.source !== "shopify_purchase_link" ||
        task.result.selectionSourceId !== input.selectionSourceId) throw new Error("purchase_result_conflict");
    return { status: "duplicate", evidence: task.result as CatalogPurchaseEvidence };
  }
  if (task.status !== "pending") throw new Error("purchase_task_not_pending");
  const { catalog, connectionRef, connectionLease } = await readCommercialShopifyCatalog({
    tenantId: input.tenantId, connectionId: selection.connectionId, productId: selection.productId,
  }, db, lookup);
  const evidence = { ...purchaseEvidenceFromLive({ catalog, selection }), connectionLease };
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [taskSnap, selectionSnap, caseSnap, headSnap, connectionSnap, eventSnap] = await Promise.all([
      tx.get(taskRef), tx.get(selectionRef), tx.get(caseRef), tx.get(headRef),
      tx.get(connectionRef), tx.get(eventRef),
    ]);
    const currentTask = taskSnap.data(), currentSelection = selectionSnap.data();
    const state = caseSnap.data(), head = headSnap.data(), currentConnection = connectionSnap.data();
    if (currentTask?.tenantId !== input.tenantId || currentTask.caseId !== input.caseId ||
        currentTask.taskId !== input.taskId || currentTask.roleId !== "catalog" ||
        currentTask.assignedTo?.kind !== "agent" || currentTask.taskKind !== "catalog_purchase_link" ||
        currentTask.selectionSourceId !== input.selectionSourceId ||
        currentSelection?.tenantId !== input.tenantId || currentSelection.caseId !== input.caseId ||
        currentSelection.customerSourceId !== input.selectionSourceId ||
        currentSelection.connectionId !== evidence.connectionId || currentSelection.productId !== evidence.productId ||
        currentSelection.variantId !== evidence.variantId) throw new Error("purchase_task_not_authorized");
    if (currentTask.status === "completed") {
      if (currentTask.result?.source !== "shopify_purchase_link" ||
          currentTask.result.selectionSourceId !== input.selectionSourceId) throw new Error("purchase_result_conflict");
      return { status: "duplicate" as const, evidence: currentTask.result as CatalogPurchaseEvidence };
    }
    if (currentTask.status !== "pending" || state?.tenantId !== input.tenantId || state.caseId !== input.caseId ||
        state.version !== currentTask.caseVersion || state.routeActive === false ||
        head?.tenantId !== input.tenantId || head.activeVersionId !== currentTask.planVersionId ||
        head.revision !== currentTask.planRevision || eventSnap.exists) throw new Error("stale_purchase_task");
    if (!matchesShopifyConnectionLease(selection.connectionId, input.tenantId, currentConnection, connectionLease)) {
      throw new Error("catalog_connection_changed");
    }
    const now = FieldValue.serverTimestamp(), version = state.version + 1;
    tx.update(caseRef, { version, updatedAt: now,
      ...commercialWorkflowPatch({ state: "triage", caseVersion: version,
        sourceKind: "task", sourceId: input.taskId }) });
    tx.update(taskRef, { status: "completed", result: evidence,
      completedCaseVersion: version, updatedAt: now });
    tx.create(eventRef, { tenantId: input.tenantId, caseId: input.caseId,
      sourceId: `task-result:${input.taskId}`, kind: "specialist_result", referenceId: input.taskId,
      roleId: "catalog", version, createdAt: now });
    return { status: "completed" as const, evidence };
  });
}
