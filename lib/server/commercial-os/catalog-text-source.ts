import { createHash } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { matchesShopifyConnectionLease, shopifyAuthorityDigest } from "@/lib/server/commerce/shopify-connection-authority";
import type { CatalogEvidence } from "./catalog-specialist";
import type { CatalogPurchaseEvidence } from "./catalog-purchase-specialist";
import type { CatalogAlternativesEvidence } from "./catalog-alternatives-specialist";

type CatalogTextEvidence = CatalogEvidence | CatalogPurchaseEvidence | CatalogAlternativesEvidence;

export type CatalogTextProof = {
  source: CatalogTextEvidence["source"];
  taskId: string;
  connectionId: string;
  connectionLease: string;
  checkedAt: string;
  resultHash: string;
};

const supportedOutcomes = new Set([
  "present_catalog_candidates", "present_purchase_link", "present_purchase_unavailable",
  "present_catalog_stock_status", "present_catalog_alternatives",
  "present_no_catalog_alternatives", "present_catalog_alternatives_incomplete",
]);

export function requiresCatalogTextProof(outcome: string) {
  return supportedOutcomes.has(outcome);
}

export function catalogTextProof(taskId: string, result: CatalogTextEvidence): CatalogTextProof | undefined {
  if (!result.connectionLease) return undefined;
  return { source: result.source, taskId, connectionId: result.connectionId,
    connectionLease: result.connectionLease, checkedAt: result.checkedAt,
    resultHash: shopifyAuthorityDigest(result) };
}

export function bindCatalogTextProof(payloadHash: string, proof?: CatalogTextProof) {
  return proof ? shopifyAuthorityDigest([payloadHash, proof]) : payloadHash;
}

function key(value: string) {
  return createHash("sha256").update(JSON.stringify([value])).digest("hex");
}

function validId(value: unknown): value is string {
  return typeof value === "string" && !!value && value.length <= 240 && !value.includes("/");
}

export async function verifyCatalogTextProof(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: { tenantId: string; caseId: string; actionId: string; version: number; proof: CatalogTextProof; nowMs: number }) {
  const { tenantId, caseId, actionId, version, proof, nowMs } = input;
  const checkedAt = Date.parse(proof.checkedAt);
  if (!validId(proof.taskId) || !validId(proof.connectionId) || !/^[a-f0-9]{64}$/.test(proof.resultHash) ||
      !Number.isFinite(checkedAt) || checkedAt > nowMs + 30_000 || nowMs - checkedAt > 5 * 60_000) {
    throw new Error("stale_catalog_text_proof");
  }
  const sourceId = `task-result:${proof.taskId}`;
  if (actionId !== `decision-${key(sourceId)}`) throw new Error("stale_catalog_text_proof");
  const [taskDoc, eventDoc, connectionDoc] = await tx.getAll(
    caseRef.collection("tasks").doc(key(proof.taskId)), caseRef.collection("events").doc(key(sourceId)),
    db.collection("ecommerce_connections").doc(proof.connectionId),
  );
  const task = taskDoc.data(), event = eventDoc.data(), result = task?.result as CatalogTextEvidence | undefined;
  if (task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== proof.taskId ||
      task.roleId !== "catalog" || task.status !== "completed" ||
      event?.tenantId !== tenantId || event.caseId !== caseId || event.sourceId !== sourceId ||
      event.kind !== "specialist_result" || event.roleId !== "catalog" || event.referenceId !== proof.taskId ||
      !Number.isSafeInteger(event.version) || event.version > version || task.completedCaseVersion !== event.version ||
      result?.source !== proof.source || result.connectionId !== proof.connectionId ||
      result.checkedAt !== proof.checkedAt || result.connectionLease !== proof.connectionLease ||
      shopifyAuthorityDigest(result) !== proof.resultHash ||
      !matchesShopifyConnectionLease(proof.connectionId, tenantId, connectionDoc.data(), proof.connectionLease)) {
    throw new Error("stale_catalog_text_proof");
  }
  if (result.source === "shopify_live") return result;
  if (task.taskKind !== (result.source === "shopify_purchase_link" ? "catalog_purchase_link" : "catalog_variant_alternatives") ||
      task.selectionSourceId !== result.selectionSourceId) throw new Error("stale_catalog_text_proof");
  const variantId = result.source === "shopify_purchase_link" ? result.variantId : result.excludedVariantId;
  if (!validId(result.selectionSourceId)) throw new Error("stale_catalog_text_proof");
  const selection = (await tx.get(caseRef.collection(variantId === null ? "catalog_selections" : "catalog_variant_selections")
    .doc(key(result.selectionSourceId)))).data();
  if (selection?.tenantId !== tenantId || selection.caseId !== caseId ||
      selection.customerSourceId !== result.selectionSourceId || selection.connectionId !== proof.connectionId ||
      selection.productId !== result.productId || (variantId !== null ? selection.variantId !== variantId
        : result.source !== "shopify_variant_alternatives" || !result.requestedSize ||
          selection.requestedSize !== result.requestedSize)) {
    throw new Error("stale_catalog_text_proof");
  }
  return result;
}

/** Pending decisions from before this proof existed need a new lookup. */
export async function rejectUnverifiedCatalogDecision(tx: Transaction, caseRef: DocumentReference,
  action: { tenantId: string; caseId: string; actionId: string; caseVersion: number }) {
  if (!/^decision-[a-f0-9]{64}$/.test(action.actionId)) return;
  const decisionId = action.actionId.slice("decision-".length);
  const record = (await tx.get(caseRef.collection("decisions").doc(decisionId))).data();
  if (record?.tenantId === action.tenantId && record.caseId === action.caseId &&
      record.caseVersion === action.caseVersion - 1 && requiresCatalogTextProof(record.decision?.outcome)) {
    throw new Error("catalog_text_proof_required");
  }
}
