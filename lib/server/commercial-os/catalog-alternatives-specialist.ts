import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { matchesShopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import type { LiveCatalogResult, LiveCatalogVariant } from "@/lib/shopify-live-catalog";
import { catalogSizeInquiry, catalogVariantsInSize, type CatalogProductSelection, type CatalogVariantSelection } from "./catalog-selection";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";
import { readCommercialShopifyCatalog, type ShopifyCatalogLookup } from "./catalog-live-read";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type CatalogAlternative = {
  variantId: string;
  title: string;
  options: Array<{ name: string; value: string }>;
  price: string | null;
  availability: "in_stock" | "backorder_possible";
};

export type CatalogAlternativesEvidence = {
  source: "shopify_variant_alternatives";
  connectionId: string;
  connectionLease?: string;
  selectionSourceId: string;
  productId: string;
  excludedVariantId: string | null;
  requestedSize?: string;
  sizeState?: "listed" | "not_listed" | "out_of_stock" | "unknown";
  productName: string;
  checkedAt: string;
  currency: string;
  requestedVariant?: Pick<LiveCatalogVariant, "title" | "availability"> & { price?: LiveCatalogVariant["price"] };
  alternativesState: "available" | "none" | "incomplete";
  alternatives: CatalogAlternative[];
};

export type AlternativesCatalogLookup = ShopifyCatalogLookup<{ productId: string }>;

const sizeOrder = new Map([ ["pp", 0], ["xs", 0], ["p", 1], ["s", 1], ["m", 2],
  ["g", 3], ["l", 3], ["gg", 4], ["xl", 4], ["xgg", 5], ["xxl", 5], ["2xl", 5], ["2gg", 5],
  ["3xl", 6], ["3gg", 6], ["4xl", 7], ["4gg", 7], ["5xl", 8], ["5gg", 8], ["6xl", 9], ["6gg", 9] ]);

function normalizeOption(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

function isSize(name: string) {
  return /^(?:tamanho|size|numeracao)$/.test(normalizeOption(name));
}

function compareVariants(selected: LiveCatalogVariant | undefined, requestedSize: string | undefined,
  a: LiveCatalogVariant, b: LiveCatalogVariant) {
  if (a.availability !== b.availability) return a.availability === "in_stock" ? -1 : 1;
  const matchingOptions = (variant: LiveCatalogVariant) => (selected?.options || []).filter((option) => !isSize(option.name) &&
    variant.options.some((other) => normalizeOption(other.name) === normalizeOption(option.name) &&
      normalizeOption(other.value) === normalizeOption(option.value))).length;
  const difference = matchingOptions(b) - matchingOptions(a);
  if (difference) return difference;
  const size = (variant: LiveCatalogVariant) => normalizeOption(variant.options.find((option) => isSize(option.name))?.value || "");
  const wanted = requestedSize || (selected ? size(selected) : "");
  const numeric = /^\d{1,3}$/.test(wanted);
  const rank = (value: string) => numeric ? /^\d{1,3}$/.test(value) ? Number(value) : undefined : sizeOrder.get(value);
  const wantedRank = rank(wanted);
  if (wantedRank === undefined) return 0;
  const distance = (variant: LiveCatalogVariant) => Math.abs((rank(size(variant)) ?? 2_000) - wantedRank);
  return distance(a) - distance(b);
}

type AlternativesSelection = Pick<CatalogVariantSelection, "connectionId" | "productId" | "customerSourceId"> &
  ({ variantId: string; requestedSize?: string } | { requestedSize: string });

export function alternativesEvidenceFromLive(input: {
  catalog: LiveCatalogResult;
  selection: AlternativesSelection;
}): CatalogAlternativesEvidence {
  const { catalog, selection } = input;
  if (catalog.source !== "shopify_live" || catalog.connectionId !== selection.connectionId ||
      !Number.isFinite(Date.parse(catalog.checkedAt)) || !catalog.productsComplete || catalog.products.length !== 1) {
    throw new Error("alternatives_catalog_source_mismatch");
  }
  const product = catalog.products[0];
  if (product.id !== selection.productId || product.status.toUpperCase() !== "ACTIVE") {
    throw new Error("alternatives_catalog_product_mismatch");
  }
  const excludedVariantId = "variantId" in selection ? selection.variantId : null;
  const requestedSize = "requestedSize" in selection ? selection.requestedSize : undefined;
  const selected = product.variants.find((variant) => variant.id === excludedVariantId);
  const complete = product.variantsComplete && new Set(product.variants.map(({ id }) => id)).size === product.variants.length;
  const purchasable = (variant: LiveCatalogVariant) =>
    variant.availability === "in_stock" || variant.availability === "backorder_possible";
  const sizeMatches = requestedSize ? catalogVariantsInSize(product.variants, requestedSize) : [];
  const availableSizes = sizeMatches.filter(purchasable);
  const sizeState: NonNullable<CatalogAlternativesEvidence["sizeState"]> =
    !complete ? "unknown" : availableSizes.length ? "listed"
      : sizeMatches.some((variant) => variant.availability === "unknown") ? "unknown"
        : !sizeMatches.length ? "not_listed" : "out_of_stock";
  const identity = { source: "shopify_variant_alternatives" as const, connectionId: selection.connectionId,
    selectionSourceId: selection.customerSourceId, productId: selection.productId,
    excludedVariantId, productName: product.name, checkedAt: catalog.checkedAt,
    ...(requestedSize ? { requestedSize, sizeState } : {}),
    currency: catalog.currency, ...(selected && !requestedSize ? {
      requestedVariant: { title: selected.title, availability: selected.availability, price: selected.price },
    } : {}) };
  if (!complete) return { ...identity, alternativesState: "incomplete", alternatives: [] };
  const eligible = requestedSize ? product.variants : product.variants.filter((variant) => variant.id !== excludedVariantId);
  const alternatives = (availableSizes.length ? availableSizes : eligible.filter(purchasable))
    .sort((a, b) => compareVariants(selected, requestedSize, a, b))
    .slice(0, 6)
    .map((variant): CatalogAlternative => ({ variantId: variant.id, title: variant.title,
      options: variant.options, price: variant.price,
      availability: variant.availability === "in_stock" ? "in_stock" : "backorder_possible" }));
  const hasUnknown = eligible.some((variant) => variant.availability === "unknown");
  const alternativesState = alternatives.length ? "available" : hasUnknown ? "incomplete" : "none";
  return { ...identity, alternativesState, alternatives };
}

/** Re-reads the exact product and persists only purchasable alternatives. */
export async function runCatalogAlternativesTask(input: { tenantId: string; caseId: string; taskId: string;
  selectionSourceId: string }, db: Firestore = adminDb,
lookup?: AlternativesCatalogLookup): Promise<{
  status: "completed" | "duplicate"; evidence: CatalogAlternativesEvidence;
}> {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(input.taskId));
  const variantRef = caseRef.collection("catalog_variant_selections").doc(digest(input.selectionSourceId));
  const productRef = caseRef.collection("catalog_selections").doc(digest(input.selectionSourceId));
  const eventRef = caseRef.collection("events").doc(digest(`task-result:${input.taskId}`));
  const [taskFirst, variantFirst, productFirst] = await Promise.all([taskRef.get(), variantRef.get(), productRef.get()]);
  const task = taskFirst.data();
  const productSelection = productFirst.data() as CatalogProductSelection | undefined;
  const productScoped = !variantFirst.exists && !!productSelection?.requestedSize && task?.sourceId === input.selectionSourceId;
  const selectionRef = productScoped ? productRef : variantRef;
  const selection = productScoped ? productSelection : variantFirst.data() as CatalogVariantSelection | undefined;
  if (task?.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
      task.roleId !== "catalog" || task.assignedTo?.kind !== "agent" ||
      task.taskKind !== "catalog_variant_alternatives" || task.selectionSourceId !== input.selectionSourceId ||
      selection?.tenantId !== input.tenantId || selection.caseId !== input.caseId ||
      selection.customerSourceId !== input.selectionSourceId) throw new Error("alternatives_task_not_authorized");
  if (task.status === "completed") {
    if (task.result?.source !== "shopify_variant_alternatives" ||
        task.result.selectionSourceId !== input.selectionSourceId) throw new Error("alternatives_result_conflict");
    return { status: "duplicate", evidence: task.result as CatalogAlternativesEvidence };
  }
  if (task.status !== "pending") throw new Error("alternatives_task_not_pending");
  const requestedSize = task.requestedSize;
  if (requestedSize !== undefined && (productScoped || typeof requestedSize !== "string" ||
      catalogSizeInquiry(`tamanho ${requestedSize}`) !== requestedSize)) {
    throw new Error("alternatives_task_not_authorized");
  }
  const { catalog, connectionRef, connectionLease } = await readCommercialShopifyCatalog({
    tenantId: input.tenantId, connectionId: selection.connectionId, productId: selection.productId,
  }, db, lookup);
  const result = alternativesEvidenceFromLive({ catalog, selection: "variantId" in selection
    ? { ...selection, ...(requestedSize ? { requestedSize } : {}) }
    : { ...selection, requestedSize: selection.requestedSize! } });
  const evidence = { ...result, connectionLease };
  const { headRef } = operatingPlanRefs(db, input.tenantId);
  return db.runTransaction(async (tx) => {
    const [taskSnap, selectionSnap, caseSnap, headSnap, connectionSnap, eventSnap] = await Promise.all([
      tx.get(taskRef), tx.get(selectionRef), tx.get(caseRef), tx.get(headRef),
      tx.get(connectionRef), tx.get(eventRef),
    ]);
    const currentTask = taskSnap.data(), currentSelection = selectionSnap.data();
    const state = caseSnap.data(), head = headSnap.data(), currentConnection = connectionSnap.data();
    if (currentTask?.tenantId !== input.tenantId || currentTask.caseId !== input.caseId ||
        currentTask.taskId !== input.taskId || currentTask.taskKind !== "catalog_variant_alternatives" ||
        currentTask.selectionSourceId !== input.selectionSourceId || currentTask.requestedSize !== requestedSize ||
        currentTask.roleId !== "catalog" ||
        currentTask.assignedTo?.kind !== "agent" || currentSelection?.tenantId !== input.tenantId ||
        currentSelection.caseId !== input.caseId || currentSelection.customerSourceId !== input.selectionSourceId ||
        currentSelection.connectionId !== evidence.connectionId || currentSelection.productId !== evidence.productId ||
        (productScoped ? currentTask.sourceId !== input.selectionSourceId || currentSelection.requestedSize !== evidence.requestedSize
          : currentSelection.variantId !== evidence.excludedVariantId)) throw new Error("alternatives_task_not_authorized");
    if (currentTask.status === "completed") {
      if (currentTask.result?.source !== "shopify_variant_alternatives" ||
          currentTask.result.selectionSourceId !== input.selectionSourceId) throw new Error("alternatives_result_conflict");
      return { status: "duplicate" as const, evidence: currentTask.result as CatalogAlternativesEvidence };
    }
    if (currentTask.status !== "pending" || state?.tenantId !== input.tenantId || state.caseId !== input.caseId ||
        state.version !== currentTask.caseVersion || state.routeActive === false ||
        head?.tenantId !== input.tenantId || head.activeVersionId !== currentTask.planVersionId ||
        head.revision !== currentTask.planRevision || eventSnap.exists) throw new Error("stale_alternatives_task");
    if (!matchesShopifyConnectionLease(selection.connectionId, input.tenantId, currentConnection, connectionLease)) {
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
