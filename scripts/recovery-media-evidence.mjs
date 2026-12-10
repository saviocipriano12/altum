import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function version(value) {
  assert.ok(Number.isInteger(value?.seconds) && Number.isInteger(value?.nanoseconds), "Versão ausente no documento.");
  return `${value.seconds}:${value.nanoseconds}`;
}

function assertLocalDemo(projectId, bucketName) {
  assert.match(projectId, /^demo-[a-z0-9-]+$/);
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.equal(bucketName, projectId + ".appspot.com");
  for (const key of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_STORAGE_EMULATOR_HOST"]) {
    assert.match(process.env[key] || "", /^127\.0\.0\.1:\d{1,5}$/);
  }
}

async function readBinding(store, { tenantId, chatId, messageId }) {
  for (const id of [tenantId, chatId, messageId]) assert.match(id, /^[\w-]{1,240}$/);
  const message = store.collection("messages").doc(messageId);
  const chat = store.collection("chats").doc(chatId);
  return { message, chat, snapshots: await Promise.all([message.get(), chat.get()]) };
}

function attachmentIdentity(message, chat, scope) {
  const row = message.data();
  const conversation = chat.data();
  assert.ok(row && conversation && !row.deletedAt && !conversation.deletedAt, "Mensagem ou conversa indisponível.");
  assert.equal(chat.id, scope.chatId);
  assert.equal(message.id, scope.messageId);
  assert.equal(conversation.tenantId, scope.tenantId);
  assert.equal(row.tenantId, scope.tenantId);
  assert.equal(row.chatId, scope.chatId);
  const path = row.mediaUrl;
  assert.ok(typeof path === "string" && path.startsWith(`chat-media/${scope.tenantId}/${scope.chatId}/`), "Arquivo fora da conversa.");
  const fingerprint = sha256(JSON.stringify([
    scope.tenantId, scope.chatId, scope.messageId, conversation.channel, conversation.channelId, conversation.leadId,
    row.sender, row.type, row.createdAt, row.text, row.mediaId, row.mediaName, row.mediaMimeType, row.mediaSize, path,
  ]));
  return { path, fingerprint };
}

async function attachmentDigest(bucket, path) {
  const file = bucket.file(path);
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size);
  assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 32 * 1024 * 1024, "Tamanho do anexo inválido.");
  const [bytes] = await file.download();
  assert.equal(bytes.length, size, "Arquivo alterado durante a leitura.");
  return sha256(bytes);
}

export async function captureRecoveryMediaEvidence({ db, bucket, projectId, scope }) {
  assertLocalDemo(projectId, bucket.name);
  const { snapshots: [message, chat] } = await readBinding(db, scope);
  const binding = attachmentIdentity(message, chat, scope);
  const sourceGeneration = version(message.get("mediaSourceMessageGeneration"));
  assert.equal(sourceGeneration, version(message.createTime), "O anexo já estava sem vínculo na origem.");
  return { projectId, ...scope, ...binding, sourceGeneration, digest: await attachmentDigest(bucket, binding.path) };
}

export async function rebindRestoredMedia({ db, bucket, projectId, evidence }) {
  assertLocalDemo(projectId, bucket.name);
  assert.equal(evidence.projectId, projectId);
  const { message, chat, snapshots: [beforeMessage, beforeChat] } = await readBinding(db, evidence);
  const binding = attachmentIdentity(beforeMessage, beforeChat, evidence);
  assert.equal(binding.path, evidence.path, "Local do arquivo diferente da cópia.");
  assert.equal(binding.fingerprint, evidence.fingerprint, "Mensagem diferente da cópia.");
  assert.equal(await attachmentDigest(bucket, binding.path), evidence.digest, "Conteúdo do arquivo diferente da cópia.");
  return db.runTransaction(async tx => {
    const [currentMessage, currentChat] = await tx.getAll(message, chat);
    assert.equal(version(currentMessage.updateTime), version(beforeMessage.updateTime), "Mensagem alterada durante a conferência.");
    assert.equal(version(currentChat.updateTime), version(beforeChat.updateTime), "Conversa alterada durante a conferência.");
    const previous = version(currentMessage.get("mediaSourceMessageGeneration"));
    const restored = version(currentMessage.createTime);
    if (previous === restored) return { repaired: false, previous, restored };
    assert.equal(previous, evidence.sourceGeneration, "O vínculo anterior não corresponde à cópia.");
    tx.update(message, { mediaSourceMessageGeneration: currentMessage.createTime });
    return { repaired: true, previous, restored };
  });
}
