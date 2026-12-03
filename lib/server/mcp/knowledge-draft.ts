import "server-only";

import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { CommandError } from "@/lib/server/command-center/security";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { assertMcpDraftScopes } from "./draft-authority";
import { validateTransactionalMcpAccessToken } from "./oauth";

type Authority = {
  tenantId: string;
  actorId: string;
  request: Request;
  rawMcpToken?: string;
};

const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export async function assertKnowledgeDraftAuthority(tx: FirebaseFirestore.Transaction, input: Authority, draft: Record<string, unknown>) {
  await assertTransactionalTenantAuthority(tx, { tenantId: input.tenantId, userId: input.actorId, capability: "manage_ai", module: "ai" });
  if (!input.rawMcpToken) return null;
  const token = await validateTransactionalMcpAccessToken(tx, input.request, input.rawMcpToken);
  if (token.tenantId !== input.tenantId || token.userId !== input.actorId) throw new CommandError("FORBIDDEN", 403);
  assertMcpDraftScopes(token.grant.scopes, draft);
  return token;
}

export async function applyApprovedKnowledgeDraft(input: Authority & {
  expectedDraft: FirebaseFirestore.DocumentSnapshot;
  actorName: string;
}) {
  const ref = input.expectedDraft.ref;
  return adminDb.runTransaction(async tx => {
    const current = await tx.get(ref);
    const draft = current.data();
    if (!draft || draft.tenantId !== input.tenantId || draft.type !== "upsert_kb_document"
      || !current.createTime?.isEqual(input.expectedDraft.createTime!)) throw new CommandError("DRAFT_STATE_CHANGED", 409);
    await assertKnowledgeDraftAuthority(tx, input, draft);
    if (draft.status === "applied" && draft.knowledgeMutation?.protocol === 1) {
      return { documentId: String(draft.knowledgeMutation.documentId), replayed: true };
    }
    if (draft.status !== "approved_pending_apply" || draft.appliedAt
      || !current.updateTime?.isEqual(input.expectedDraft.updateTime!)) throw new CommandError("DRAFT_STATE_CHANGED", 409);

    const proposed = draft.proposedChange as Record<string, unknown> | undefined;
    const content = clean(proposed?.content, 8000);
    if (!proposed || !content) throw new RouteAuthError(409, "knowledge_content_empty", "Conteudo vazio.");
    const requestedId = clean(proposed.documentId, 180);
    if (requestedId.includes("/")) throw new RouteAuthError(404, "knowledge_not_found", "Documento nao encontrado.");
    const operationId = createHash("sha256").update(JSON.stringify([input.tenantId, ref.id,
      current.createTime.seconds, current.createTime.nanoseconds])).digest("hex");
    const doc = adminDb.collection("kb_docs").doc(requestedId || "mcp_kb_" + operationId);
    if (requestedId) {
      const existing = await tx.get(doc);
      if (!existing.exists || existing.get("tenantId") !== input.tenantId) throw new RouteAuthError(404, "knowledge_not_found", "Documento nao encontrado.");
    }
    const patch = {
      tenantId: input.tenantId, type: clean(proposed.type, 20) || "faq", content,
      tags: Array.isArray(proposed.tags) ? proposed.tags.map(item => clean(item, 80)).filter(Boolean).slice(0, 30) : [],
      productName: clean(proposed.productName, 160) || null, sku: clean(proposed.sku, 120) || null,
      priceFrom: typeof proposed.priceFrom === "number" ? proposed.priceFrom : null,
      priceTo: typeof proposed.priceTo === "number" ? proposed.priceTo : null,
      currency: clean(proposed.currency, 3).toUpperCase() || "BRL",
      inventoryQuantity: typeof proposed.inventoryQuantity === "number" ? proposed.inventoryQuantity : null,
      checkoutUrl: clean(proposed.checkoutUrl, 1200) || null,
      availability: clean(proposed.availability, 30) || "active", useInAi: true,
      updatedAt: FieldValue.serverTimestamp(), updatedBy: input.actorId, updatedByName: input.actorName,
    };
    if (requestedId) tx.set(doc, patch, { merge: true });
    else tx.create(doc, { ...patch, createdAt: FieldValue.serverTimestamp(), createdBy: input.actorId });
    const application = { documentId: doc.id, type: patch.type, productName: patch.productName };
    tx.update(ref, { status: "applied", appliedAt: FieldValue.serverTimestamp(), appliedBy: input.actorId,
      appliedByName: input.actorName, updatedAt: FieldValue.serverTimestamp(), application,
      knowledgeMutation: { protocol: 1, documentId: doc.id } });
    tx.create(adminDb.collection("audit_logs").doc("mcp_kb_" + operationId), {
      type: "mcp_supervised_action_applied", action: "upsert_kb_document", actorId: input.actorId, actorName: input.actorName,
      tenantId: input.tenantId, draftId: ref.id, target: draft.target || null, after: application, createdAt: FieldValue.serverTimestamp(),
    });
    return { documentId: doc.id, replayed: false };
  });
}
