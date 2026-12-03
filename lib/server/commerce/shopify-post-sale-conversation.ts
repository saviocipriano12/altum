import "server-only";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import { activityDateIso } from "@/lib/crm-activity";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { historyChatIdentity, verifiedHistoryContact } from "@/lib/server/commercial-os/history-contact-authority";
import { assertHumanChatActor, HumanOutboundAuthorityError } from "@/lib/server/human-outbound-authority";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { TenantAccessError } from "@/lib/server/tenant";
import { normalizePostSaleDraftProof, samePostSaleDraftProof, type PostSaleDraftProof } from "@/lib/post-sale-draft-proof";
import { readShopifyPostSaleTaskOrder, shopifyPostSaleOrderNumber,
  shopifyPostSaleTaskWorkflow } from "./shopify-post-sale-task";

const validId = (id: unknown): id is string => typeof id === "string" && /^[^/\s]{1,180}$/.test(id);

export class PostSaleConversationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class PostSaleOutboundAuthorityError extends Error {
  readonly code = "POST_SALE_AUTHORITY_REVOKED";
  constructor() { super("O retorno mudou desde a preparação. Confira o pedido e prepare um novo rascunho."); }
}

type ConversationInput = { tenantId: string; taskId: string; userId: string; chatId?: string };
type WhatsAppTarget = { channelId: string; phone: string; phoneNumberId: string };

/** Resolve the buyer from authenticated Shopify evidence at the time of opening the return. */
export async function findPostSaleConversation(input: ConversationInput) {
  const result = await adminDb.runTransaction((tx) => readPostSaleConversation(tx, input), { readOnly: true });
  return result.proof ? { chatId: result.chatId, draft: result.draft, proof: result.proof } : { chatId: result.chatId };
}

async function readPostSaleConversation(tx: Transaction, input: ConversationInput): Promise<{
  chatId: string; target: WhatsAppTarget; proof?: PostSaleDraftProof; draft?: string;
}> {
  const { tenantId, taskId, userId, chatId } = input;
  if (![tenantId, taskId, userId].every(validId) || (chatId !== undefined && !validId(chatId))) {
    throw new PostSaleConversationError(400, "Retorno inválido.");
  }
  const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId, module: "crm", capability: "edit_leads" });
  const task = await tx.get(adminDb.collection("lead_tasks").doc(taskId));
  const leadId = task.get("leadId");
  if (task.get("tenantId") !== tenantId || task.get("metadata.workflow") !== shopifyPostSaleTaskWorkflow || !validId(leadId)) {
    throw new PostSaleConversationError(404, "Retorno não encontrado.");
  }
  const lead = await tx.get(adminDb.collection("leads").doc(leadId));
  const leadData = lead.data();
  if (!leadData || leadData.tenantId !== tenantId) throw new PostSaleConversationError(404, "Retorno não encontrado.");
  assertAssignedCommercialRecordAccess(membership, userId, leadData);
  assertAssignedCommercialRecordAccess(membership, userId, task.data()!);
  const proof = task.get("status") === "pending" ? await readShopifyPostSaleTaskOrder(tx, adminDb, tenantId, task, lead) : null;
  if (!proof) throw new PostSaleConversationError(409, "Este retorno depende de uma entrega confirmada pela Shopify.");
  const customerPhone = proof.observed.customerPhone;
  const buyerPhone = normalizePhoneBR(typeof customerPhone === "string" ? customerPhone : null);
  const orderNumber = shopifyPostSaleOrderNumber(proof.observed.orderNumber);
  if (!orderNumber || !/^\d{11,15}$/.test(buyerPhone) ||
      normalizePhoneBR(typeof leadData.telefone === "string" ? leadData.telefone : null) !== buyerPhone) {
    throw new PostSaleConversationError(409, "Confira o número do comprador na ficha do cliente.");
  }
  const rows = await tx.get(adminDb.collection("chats").where("tenantId", "==", tenantId).where("leadId", "==", leadId).limit(51));
  if (rows.size > 50) throw new PostSaleConversationError(409, "Há várias conversas vinculadas. Confira o WhatsApp na ficha do cliente.");
  let match: { chatId: string; target: WhatsAppTarget } | null = null;
  for (const chat of rows.docs) {
    const data = chat.data(), identity = historyChatIdentity(data, tenantId);
    if (data.deletedAt || data.archivedAt || data.status === "archived" ||
        identity?.channel !== "whatsapp" || identity.phone !== buyerPhone || !validId(identity.channelId)) continue;
    const channel = await tx.get(adminDb.collection("tenant_channels").doc(identity.channelId));
    const phoneNumberId = String(channel.get("phoneNumberId") || "").trim() || channel.id;
    if (channel.get("tenantId") !== tenantId || channel.get("type") !== "whatsapp" || channel.get("status") !== "active" ||
        (data.channelPhoneNumberId && data.channelPhoneNumberId !== phoneNumberId) ||
        !await verifiedHistoryContact(tenantId, identity, (ref) => tx.get(ref))) continue;
    try {
      await assertHumanChatActor(tenantId, chat.id, userId, tx);
    } catch (error) {
      if (error instanceof HumanOutboundAuthorityError) continue;
      throw error;
    }
    if (match) throw new PostSaleConversationError(409, "Há mais de uma conversa de WhatsApp verificada para este retorno. Confira o canal na ficha do cliente.");
    match = { chatId: chat.id, target: { channelId: channel.id, phone: buyerPhone, phoneNumberId } };
  }
  if (!match || (chatId && match.chatId !== chatId)) {
    throw new PostSaleConversationError(409, "Não foi possível confirmar o WhatsApp do comprador para este retorno.");
  }
  if (!chatId) return match;

  const dueAt = Date.parse(activityDateIso(task.get("dueAt")) || "");
  if (!Number.isFinite(dueAt) || dueAt > Date.now()) {
    throw new PostSaleConversationError(409, "O rascunho estará disponível quando chegar a data do retorno.");
  }
  const revision = task.updateTime;
  if (!revision) throw new PostSaleConversationError(409, "Não foi possível confirmar a versão do retorno.");
  return { ...match, proof: { taskId, sourceEventId: proof.sourceEventId,
    taskRevision: `${revision.seconds}:${revision.nanoseconds}` },
    draft: `Oi! Tudo bem? Estou passando para saber se chegou tudo certinho com o pedido ${orderNumber}. Se precisar de ajuda, pode me chamar por aqui.` };
}

export async function assertPostSaleOutboundAuthority(job: Record<string, unknown>, tx?: Transaction, target?: WhatsAppTarget) {
  if (job.postSaleProof === undefined) return;
  const proof = normalizePostSaleDraftProof(job.postSaleProof);
  const { tenantId, chatId, actorId } = job;
  if (!proof || !validId(tenantId) || !validId(chatId) || !validId(actorId) || job.kind !== "text" || job.origin) {
    throw new PostSaleOutboundAuthorityError();
  }
  const read = (transaction: Transaction) => readPostSaleConversation(transaction,
    { tenantId, taskId: proof.taskId, userId: actorId, chatId });
  try {
    const current = tx ? await read(tx) : await adminDb.runTransaction(read, { readOnly: true });
    if (!samePostSaleDraftProof(proof, current.proof) || (tx && (!target ||
        target.channelId !== current.target.channelId || target.phoneNumberId !== current.target.phoneNumberId ||
        normalizePhoneBR(target.phone) !== current.target.phone))) throw new PostSaleOutboundAuthorityError();
  } catch (error) {
    if (error instanceof PostSaleConversationError || error instanceof TenantAccessError) throw new PostSaleOutboundAuthorityError();
    throw error;
  }
}
