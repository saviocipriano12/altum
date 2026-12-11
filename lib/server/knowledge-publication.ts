import { createHash } from "node:crypto";
import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";

export function knowledgeRevision(updateTime?: Timestamp) {
  return updateTime ? `${updateTime.seconds}:${updateTime.nanoseconds}` : null;
}

type KnowledgePublication = {
  tenantId: string;
  userId: string;
  userName: string;
  requestId: string | null;
  docId?: string;
  expectedRevision?: unknown;
  type: unknown;
  content: string;
  tags: string[];
};

export async function publishKnowledgeText(input: KnowledgePublication) {
  const { tenantId, userId, userName, requestId, docId, expectedRevision, type, content, tags } = input;
  if (type !== "faq" && type !== "policy") {
    throw new RouteAuthError(400, "knowledge_type_invalid", "Escolha pergunta frequente ou política.");
  }
  if (content.length > 1600) {
    throw new RouteAuthError(400, "knowledge_content_too_long", "Use até 1.600 caracteres no título e no conteúdo somados.");
  }
  if (!requestId || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) {
    throw new RouteAuthError(400, "knowledge_request_invalid", "A publicação precisa de um identificador válido.");
  }
  if (docId && (typeof expectedRevision !== "string" || !/^\d+:\d{1,9}$/.test(expectedRevision))) {
    throw new RouteAuthError(400, "knowledge_revision_missing", "Atualize a biblioteca para editar a versão publicada.");
  }

  const key = createHash("sha256").update(JSON.stringify([tenantId, userId, requestId])).digest("hex");
  const signature = createHash("sha256").update(JSON.stringify([docId ?? null, expectedRevision ?? null, type, content, tags])).digest("hex");
  const target = adminDb.collection("kb_docs").doc(docId || `knowledge_${key}`);
  const receipt = adminDb.collection("jobs").doc(`knowledge_publication_${key}`);

  return adminDb.runTransaction(async transaction => {
    const [previous, snapshot] = await transaction.getAll(receipt, target);
    const existing = snapshot.data();
    if (existing && (existing.tenantId !== tenantId || String(existing.type).toLowerCase() === "catalog")) {
      throw new RouteAuthError(403, "knowledge_target_forbidden", "Esta fonte está fora da base de conhecimento desta empresa.");
    }
    if (previous.exists) {
      const saved = previous.data();
      if (saved?.type !== "knowledge_publication" || saved.tenantId !== tenantId || saved.userId !== userId ||
          saved.docId !== target.id || saved.signature !== signature) {
        throw new RouteAuthError(409, "knowledge_request_conflict", "Esta tentativa está vinculada a outra publicação.");
      }
      if (!snapshot.exists) {
        throw new RouteAuthError(409, "knowledge_revision_conflict", "A fonte publicada por esta tentativa foi removida.");
      }
      return { docId: target.id, replayed: true };
    }
    const fields = { type, content, tags, updatedAt: FieldValue.serverTimestamp(), updatedBy: userId, updatedByName: userName };
    if (docId) {
      if (!snapshot.exists || knowledgeRevision(snapshot.updateTime) !== expectedRevision) {
        throw new RouteAuthError(409, "knowledge_revision_conflict", "A fonte mudou durante a edição. Confira qual versão está publicada.");
      }
      transaction.update(target, fields);
    } else {
      if (snapshot.exists) {
        throw new RouteAuthError(409, "knowledge_request_conflict", "Já existe uma fonte ligada a esta tentativa.");
      }
      transaction.create(target, { ...fields, tenantId, createdAt: FieldValue.serverTimestamp(), createdBy: userId, createdByName: userName });
    }
    transaction.create(receipt, { type: "knowledge_publication", tenantId, userId, signature, docId: target.id,
      status: "done", createdAt: FieldValue.serverTimestamp() });
    return { docId: target.id, replayed: false };
  });
}
