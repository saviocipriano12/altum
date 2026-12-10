import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertCurrentUserAuthority, CurrentUserAuthorityError } from "@/lib/server/current-user-authority";
import { assertTenantAccess, assertTenantCapability, TenantAccessError } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { currentChatAuthority } from "@/lib/server/current-chat-authority";

type Row = Record<string, unknown>;
const id = (value: unknown) => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 180 && !value.includes("/") ? value : "";

export class HumanOutboundAuthorityError extends TenantAccessError {
  constructor() { super("outbound_authority_revoked", "Autoridade do envio humano revogada. Revise o acesso atual a conversa."); }
}

export class HumanChatChannelInactiveError extends HumanOutboundAuthorityError {}

/** The retry requester is not the original author. Both need current authority
 * when a human-authored message reaches its durable provider-attempt fence. */
export function assertHumanChatActor(tenantId: string, chatId: string, actorId: string, tx?: Transaction, proposedChat?: Row) {
  return authorizeHumanChatActor(tenantId, chatId, actorId, true, tx, proposedChat);
}

// Reading or cancelling an existing operation still requires current ownership.
// This entry point is never used to create or deliver an outbound message.
export function assertHumanChatRecordActor(tenantId: string, chatId: string, actorId: string, tx?: Transaction) {
  return authorizeHumanChatActor(tenantId, chatId, actorId, false, tx);
}

async function authorizeHumanChatActor(tenantId: string, chatId: string, actorId: string, requireActiveChannel: boolean, tx?: Transaction, proposedChat?: Row) {
  if (![tenantId, chatId, actorId].every(id)) throw new HumanOutboundAuthorityError();
  try {
    if (tx) {
      await Promise.all([
        tx.get(adminDb.collection("users").doc(actorId)),
        tx.get(adminDb.collection("tenant_users").where("userId", "==", actorId).where("tenantId", "==", tenantId).limit(2)),
        tx.get(adminDb.collection("tenant_users").doc(`${tenantId}_${actorId}`)),
        tx.get(adminDb.collection("client_portal_users").doc(actorId)),
        tx.get(adminDb.collection("tenants").doc(tenantId)),
        tx.get(adminDb.collection("tenant_entitlements").doc(tenantId)),
      ]);
    }
    await assertCurrentUserAuthority(actorId);
    const membership = await assertTenantAccess(actorId, tenantId);
    await assertTenantModule(tenantId, "inbox");
    assertTenantCapability(membership, "respond_inbox");
    const ref = adminDb.collection("chats").doc(chatId), chat = tx ? await tx.get(ref) : await ref.get();
    const row = chat.exists ? chat.data() : tx ? proposedChat : undefined;
    if (row?.tenantId !== tenantId) throw new HumanOutboundAuthorityError();
    const channels = new Map<string, Row>();
    if (row.channelId != null && row.channelId !== "") {
      const channelId = id(row.channelId);
      if (!channelId) throw new HumanOutboundAuthorityError();
      const channelRef = adminDb.collection("tenant_channels").doc(channelId);
      const channel = tx ? await tx.get(channelRef) : await channelRef.get();
      if (!channel.exists || channel.get("tenantId") !== tenantId) throw new HumanOutboundAuthorityError();
      channels.set(channelId, channel.data()!);
    }
    const current = currentChatAuthority(tenantId, row, channels);
    if (!current) throw new HumanOutboundAuthorityError();
    assertAssignedCommercialRecordAccess(membership, actorId, current);
    if (requireActiveChannel && [...channels.values()].some(channel => channel.status !== "active")) throw new HumanChatChannelInactiveError();
    return membership;
  } catch (error) {
    if (error instanceof HumanOutboundAuthorityError) throw error;
    if (error instanceof TenantAccessError || error instanceof CurrentUserAuthorityError) throw new HumanOutboundAuthorityError();
    // A temporary Firestore/Auth error is recoverable and must not be reported
    // as proof of revocation or converted to a successful provider attempt.
    throw error;
  }
}

export async function assertHumanOutboundAuthority(job: Row, tx?: Transaction) {
  const tenantId = id(job.tenantId), chatId = id(job.chatId), retryActor = id(job.lastReprocessedBy);
  if (job.lastReprocessedBy != null && !retryActor) throw new HumanOutboundAuthorityError();
  if (retryActor) await assertHumanChatActor(tenantId, chatId, retryActor, tx);
  const ecommerce = job.ecommerceAuthority as { automatic?: boolean } | undefined;
  if (job.origin === "ai" || job.origin === "automation" || job.kind === "handoff_alert" || job.kind === "social_reply" || job.kind === "campaign_delivery" || ecommerce?.automatic === true) return;
  const actorId = id(job.actorId);
  if (!actorId) throw new HumanOutboundAuthorityError();
  if (actorId !== retryActor) await assertHumanChatActor(tenantId, chatId, actorId, tx);
}
