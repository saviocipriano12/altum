import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getCommercialCaseContext } from "./case-context";
import { blockCatalogSpecialistTask, runCatalogSpecialistTask,
  type CatalogBlock, type CatalogLookup } from "./catalog-specialist";
import { interpretCatalogSearch } from "./catalog-search-model";
import { catalogMediaSelectionSourceId, runCatalogVariantMediaTask, type VariantMediaLookup } from "./catalog-media-specialist";
import { runCatalogPurchaseTask, type PurchaseCatalogLookup } from "./catalog-purchase-specialist";
import { runCatalogAlternativesTask, type AlternativesCatalogLookup } from "./catalog-alternatives-specialist";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Selects a single live shop in this tenant; multiple active shops require an explicit plan choice. */
export async function selectCatalogConnection(input: { tenantId: string }, db: Firestore = adminDb): Promise<string> {
  const rows = await db.collection("ecommerce_connections").where("tenantId", "==", input.tenantId).limit(101).get();
  if (rows.size > 100) throw new Error("catalog_connection_selection_incomplete");
  const active = rows.docs.filter((row) => row.data().provider === "shopify" && row.data().status === "active");
  if (!active.length) throw new Error("catalog_connection_unavailable");
  if (active.length !== 1) throw new Error("catalog_connection_ambiguous");
  return active[0].id;
}

/** Turns a pending specialist task into source-backed catalog evidence without operator-supplied search parameters. */
export async function runPendingCatalogTask(input: { tenantId: string; caseId: string; taskId: string },
  options: { db?: Firestore; interpret?: typeof interpretCatalogSearch; lookup?: CatalogLookup;
  lookupVariantMedia?: VariantMediaLookup; lookupPurchase?: PurchaseCatalogLookup;
  lookupAlternatives?: AlternativesCatalogLookup } = {}) {
  const db = options.db || adminDb;
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  const task = (await caseRef.collection("tasks").doc(digest(input.taskId)).get()).data();
  if (!task || task.tenantId !== input.tenantId || task.caseId !== input.caseId || task.taskId !== input.taskId ||
      task.roleId !== "catalog" || task.assignedTo?.kind !== "agent") throw new Error("catalog_task_not_authorized");
  if (task.status === "completed") return { status: "duplicate" as const, evidence: task.result };
  if (task.status !== "pending") throw new Error("catalog_task_not_pending");
  const context = await getCommercialCaseContext({ tenantId: input.tenantId, caseId: input.caseId, limit: 80 }, db);
  if (!context.active || context.version !== task.caseVersion) throw new Error("stale_catalog_task");
  const source = context.events.find((event) => event.sourceId === task.sourceId);
  if (!source || (source.kind !== "customer_message" && source.kind !== "specialist_result")) {
    throw new Error("catalog_task_source_missing");
  }
  const block = async (status: CatalogBlock["status"], reasonCode: CatalogBlock["reasonCode"]) => {
    const outcome = await blockCatalogSpecialistTask({ ...input,
      block: { source: "catalog_blocked", status, reasonCode } }, db);
    return { status: outcome.status, evidence: outcome.result };
  };
  if (task.taskKind === "catalog_purchase_link") {
    if (typeof task.selectionSourceId !== "string" || !task.selectionSourceId) {
      throw new Error("purchase_task_not_authorized");
    }
    try {
      return await runCatalogPurchaseTask({ ...input, selectionSourceId: task.selectionSourceId },
        db, options.lookupPurchase);
    } catch (error) {
      if (error instanceof Error && ["stale_purchase_task", "purchase_task_not_authorized",
        "purchase_result_conflict"].includes(error.message)) throw error;
      return block("needs_attention", "lookup_unavailable");
    }
  }
  if (task.taskKind === "catalog_variant_alternatives") {
    if (typeof task.selectionSourceId !== "string" || !task.selectionSourceId) {
      throw new Error("alternatives_task_not_authorized");
    }
    try {
      return await runCatalogAlternativesTask({ ...input, selectionSourceId: task.selectionSourceId },
        db, options.lookupAlternatives);
    } catch (error) {
      if (error instanceof Error && ["stale_alternatives_task", "alternatives_task_not_authorized",
        "alternatives_result_conflict"].includes(error.message)) throw error;
      return block("needs_attention", "lookup_unavailable");
    }
  }
  const selectionSourceId = catalogMediaSelectionSourceId(task);
  const variantSelection = context.catalogVariantSelections.find((item) => item.customerSourceId === selectionSourceId);
  if (["catalog_variant_photo", "catalog_more_variant_media"].includes(task.taskKind) && !variantSelection) {
    throw new Error("variant_media_task_not_authorized");
  }
  if (variantSelection) {
    try {
      return await runCatalogVariantMediaTask({ ...input, selectionSourceId: variantSelection.customerSourceId },
        db, options.lookupVariantMedia);
    } catch (error) {
      if (error instanceof Error && ["stale_variant_media_task", "variant_media_task_not_authorized",
        "variant_media_result_conflict"].includes(error.message)) throw error;
      return block("needs_attention", "lookup_unavailable");
    }
  }
  let connectionId: string;
  try { connectionId = await selectCatalogConnection({ tenantId: input.tenantId }, db); }
  catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "catalog_connection_ambiguous") return block("needs_attention", "connection_ambiguous");
    if (code === "catalog_connection_selection_incomplete") return block("needs_attention", "connection_selection_incomplete");
    if (code === "catalog_connection_unavailable") return block("needs_attention", "connection_unavailable");
    throw error;
  }
  let searchQuery: string;
  try {
    searchQuery = await (options.interpret || interpretCatalogSearch)({
      customerText: source.message?.text || "", specialistRequest: task.request,
    });
  } catch {
    return block("needs_attention", "model_unavailable");
  }
  if (!searchQuery) return block("needs_clarification", "missing_search_query");
  try { return await runCatalogSpecialistTask({ ...input, connectionId, searchQuery }, db, options.lookup); }
  catch (error) {
    if (error instanceof Error && ["stale_catalog_task", "catalog_task_not_authorized", "catalog_task_result_conflict"].includes(error.message)) {
      throw error;
    }
    return block("needs_attention", "lookup_unavailable");
  }
}
