import { createHash } from "node:crypto";
import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { KNOWLEDGE_FILE_TEXT_LIMIT, KNOWLEDGE_TEXT_LIMIT, readKnowledgeFileMetadata } from "@/lib/knowledge-file";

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
  file?: unknown;
  type: unknown;
  content: string;
  tags: string[];
};

export async function publishKnowledgeText(input: KnowledgePublication) {
  const { tenantId, userId, userName, requestId, docId, expectedRevision, type, content, tags } = input;
  const file = readKnowledgeFileMetadata(input.file);
  if (input.file !== undefined && !file) {
    throw new RouteAuthError(400, "knowledge_file_invalid", "Escolha um arquivo válido para esta fonte.");
  }
  if (type !== "faq" && type !== "policy") {
    throw new RouteAuthError(400, "knowledge_type_invalid", "Escolha pergunta frequente ou política.");
  }
  if (content.length > KNOWLEDGE_FILE_TEXT_LIMIT) {
    throw new RouteAuthError(400, "knowledge_content_too_long", "Use até 8.000 caracteres no título e no conteúdo somados.");
  }
  if (!requestId || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) {
    throw new RouteAuthError(400, "knowledge_request_invalid", "A publicação precisa de um identificador válido.");
  }
  if (docId && (typeof expectedRevision !== "string" || !/^\d+:\d{1,9}$/.test(expectedRevision))) {
    throw new RouteAuthError(400, "knowledge_revision_missing", "Atualize a biblioteca para editar a versão publicada.");
  }

  const key = createHash("sha256").update(JSON.stringify([tenantId, userId, requestId])).digest("hex");
  const signatureData = [docId ?? null, expectedRevision ?? null, type, content, tags];
  if (file) signatureData.push(file);
  const signature = createHash("sha256").update(JSON.stringify(signatureData)).digest("hex");
  const target = adminDb.collection("kb_docs").doc(docId || `knowledge_${key}`);
  const receipt = adminDb.collection("jobs").doc(`knowledge_publication_${key}`);
  const fileIndex = (digest: string) => adminDb.collection("jobs").doc("knowledge_file_" +
    createHash("sha256").update(JSON.stringify([tenantId, digest])).digest("hex"));

  const replayedSource = await adminDb.runTransaction(async transaction => {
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
      return snapshot;
    }
    if (docId && (!snapshot.exists || knowledgeRevision(snapshot.updateTime) !== expectedRevision)) {
      throw new RouteAuthError(409, "knowledge_revision_conflict", "A fonte mudou durante a edição. Confira qual versão está publicada.");
    }
    if (!docId && snapshot.exists) {
      throw new RouteAuthError(409, "knowledge_request_conflict", "Já existe uma fonte ligada a esta tentativa.");
    }
    const earlierFile = readKnowledgeFileMetadata(existing?.knowledgeFile);
    if (!earlierFile && !file && content.length > KNOWLEDGE_TEXT_LIMIT) {
      throw new RouteAuthError(400, "knowledge_content_too_long", "Use até 1.600 caracteres no título e no conteúdo somados.");
    }
    const indexRef = file ? fileIndex(file.digest) : null;
    if (indexRef) {
      const index = (await transaction.get(indexRef)).data();
      if (index?.tenantId === tenantId && typeof index.docId === "string" && index.docId !== target.id) {
        const published = (await transaction.get(adminDb.collection("kb_docs").doc(index.docId))).data();
        if (published?.tenantId === tenantId && readKnowledgeFileMetadata(published.knowledgeFile)?.digest === file?.digest) {
          throw new RouteAuthError(409, "knowledge_file_already_published", "Este arquivo já tem uma fonte na biblioteca.");
        }
      }
      transaction.set(indexRef, { tenantId, type: "knowledge_file", status: "done", docId: target.id,
        updatedAt: FieldValue.serverTimestamp() });
      if (earlierFile && earlierFile.digest !== file?.digest) transaction.delete(fileIndex(earlierFile.digest));
    }
    const fields = { type, content, tags, ...(file ? { knowledgeFile: file } : {}),
      updatedAt: FieldValue.serverTimestamp(), updatedBy: userId, updatedByName: userName };
    if (docId) {
      transaction.update(target, fields);
    } else {
      transaction.create(target, { ...fields, tenantId, createdAt: FieldValue.serverTimestamp(), createdBy: userId, createdByName: userName });
    }
    transaction.create(receipt, { type: "knowledge_publication", tenantId, userId, signature, docId: target.id,
      status: "done", createdAt: FieldValue.serverTimestamp() });
    return null;
  });

  const committed = replayedSource ?? await target.get();
  const data = committed.data();
  if (data?.tenantId !== tenantId || (data.type !== "faq" && data.type !== "policy") ||
      typeof data.content !== "string") {
    throw new RouteAuthError(409, "knowledge_revision_conflict", "A fonte publicada mudou. Confira a biblioteca antes de continuar.");
  }
  const publishedFile = readKnowledgeFileMetadata(data.knowledgeFile);
  return {
    docId: target.id,
    replayed: replayedSource !== null,
    item: {
      id: target.id,
      type: data.type,
      content: data.content.trim().slice(0, publishedFile ? KNOWLEDGE_FILE_TEXT_LIMIT : KNOWLEDGE_TEXT_LIMIT),
      tags: Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === "string") : [],
      editRevision: knowledgeRevision(committed.updateTime),
      file: publishedFile,
      createdAt: data.createdAt || null,
      updatedAt: data.updatedAt || null,
    },
  };
}
