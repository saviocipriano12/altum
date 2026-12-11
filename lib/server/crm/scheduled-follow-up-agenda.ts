import "server-only";

import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { scheduledWhatsAppChannelUnavailable, type ScheduledFollowUpAgendaItem, type ScheduledFollowUpAgendaPage, type ScheduledFollowUpView } from "@/lib/scheduled-follow-up-agenda";
import { canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import { currentChatAuthority, loadCurrentChatChannels } from "@/lib/server/current-chat-authority";
import { assertTenantAccess, assertTenantRole, hasTenantCapability } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { observationSnapshotVersion } from "./observation-receipt-identity";
import {
  matchesScheduledWhatsAppConnection,
  projectScheduledFollowUpStatus,
  scheduledFollowUpConnectionChanged,
  ScheduledFollowUpError,
  scheduledFollowUpJobType,
  scheduledFollowUpRevision,
} from "./scheduled-follow-up";

const pageSize = 25;
const openStatuses = ["scheduled", "queued", "attention"];
// Pending or uncertain records can have a receipt before the scheduler runs.
const historyStatuses = ["sent", "cancelled", "queued", "attention"];

function refs(collection: string, ids: unknown[]) {
  return [...new Set(ids.map(commercialRecordId))].flatMap(id => id ? [adminDb.collection(collection).doc(id)] : []);
}

export async function listScheduledFollowUps(input: {
  tenantId: string;
  userId: string;
  view: ScheduledFollowUpView;
  cursor: string | null;
}): Promise<ScheduledFollowUpAgendaPage> {
  const { tenantId, userId, view, cursor } = input;
  const membership = await assertTenantAccess(userId, tenantId);
  assertTenantRole(membership, "client_viewer");
  await Promise.all([assertTenantModule(tenantId, "crm"), assertTenantModule(tenantId, "inbox")]);
  const jobs = adminDb.collection("jobs");
  const direction = view === "open" ? "asc" : "desc";
  const query = jobs.where("type", "==", scheduledFollowUpJobType).where("tenantId", "==", tenantId)
    .where("status", "in", view === "open" ? openStatuses : historyStatuses)
    .orderBy("requestedFor", direction).orderBy(FieldPath.documentId(), direction).limit(pageSize + 1)
    .select("requestedFor", "status", "chatId", "leadId", "chatGeneration", "leadGeneration", "outboundJobId", "outboundMessageId",
      "endReason", "scheduleRevision", "createdAt", "channelGeneration", "destination.channelId", "automatic.revision");

  return adminDb.runTransaction(async transaction => {
    let pageQuery = query;
    if (cursor) {
      if (!/^[a-f0-9]{64}$/.test(cursor)) throw new ScheduledFollowUpError("Esta página de retornos é inválida.", 400);
      const previous = await transaction.get(jobs.doc(cursor));
      const requestedFor = previous.get("requestedFor");
      if (previous.get("tenantId") !== tenantId || previous.get("type") !== scheduledFollowUpJobType || !(requestedFor instanceof Timestamp)) {
        throw new ScheduledFollowUpError("Esta página de retornos é inválida.", 400);
      }
      pageQuery = query.startAfter(requestedFor, cursor);
    }
    const page = await transaction.get(pageQuery);
    const rows = page.docs.slice(0, pageSize);
    const chatRefs = refs("chats", rows.map(row => row.get("chatId")));
    const leadRefs = refs("leads", rows.map(row => row.get("leadId")));
    const outboundRefs = refs("chat_outbound_jobs", rows.map(row => row.get("outboundJobId")));
    const [chatDocs, leadDocs, outboundDocs] = await Promise.all([
      chatRefs.length ? transaction.getAll(...chatRefs, { fieldMask: [
        "tenantId", "leadId", "channel", "channelId", "channelScope", "channelOwnerUserId", "deletedAt", "status",
        "assignedTo", "ownerId", "ownerUserId", "assignedUserId", "responsavelId",
      ] }) : [],
      leadRefs.length ? transaction.getAll(...leadRefs, { fieldMask: [
        "tenantId", "nome", "deletedAt", "assignedTo", "ownerId", "ownerUserId", "assignedUserId", "responsavelId",
      ] }) : [],
      outboundRefs.length ? transaction.getAll(...outboundRefs, { fieldMask: [
        "tenantId", "chatId", "messageId", "scheduledFollowUpId", "status", "providerAttemptStartedAt",
      ] }) : [],
    ]);
    const chats = new Map(chatDocs.map(doc => [doc.id, doc]));
    const leads = new Map(leadDocs.map(doc => [doc.id, doc]));
    const outbound = new Map(outboundDocs.map(doc => [doc.id, doc]));
    const channels = await loadCurrentChatChannels(tenantId, chatDocs.flatMap(doc => doc.data() ?? []), transaction);
    const items: ScheduledFollowUpAgendaItem[] = [];
    for (const row of rows) {
      const data = row.data();
      const chat = chats.get(data.chatId);
      const lead = leads.get(data.leadId);
      const chatData = chat?.data();
      const leadData = lead?.data();
      if (!chatData || !leadData || chatData.deletedAt || chatData.status === "merged" || leadData.deletedAt ||
          leadData.tenantId !== tenantId || chatData.leadId !== data.leadId ||
          observationSnapshotVersion(chat?.createTime) !== data.chatGeneration ||
          observationSnapshotVersion(lead?.createTime) !== data.leadGeneration ||
          (chatData.channel !== "whatsapp" && chatData.channel !== "site_chat")) continue;
      const current = currentChatAuthority(tenantId, chatData, channels);
      if (!current || !canAccessAssignedCommercialRecord(membership, userId, current) ||
          !canAccessAssignedCommercialRecord(membership, userId, leadData)) continue;

      const { status, canCancelBeforeDelivery } = projectScheduledFollowUpStatus(row.id, { ...data, tenantId }, outbound.get(data.outboundJobId)?.data());
      const historical = status === "sent" || status === "cancelled";
      if (historical !== (view === "history")) continue;
      const date = data.requestedFor;
      if (!(date instanceof Timestamp)) continue;
      let reason = status === "cancelled" && typeof data.endReason === "string" ? data.endReason : null;
      if (canCancelBeforeDelivery && chatData.channel === "whatsapp") {
        const channelId = commercialRecordId(chatData.channelId);
        const channel = channelId ? channels.get(channelId) : undefined;
        if (scheduledWhatsAppChannelUnavailable(channel)) reason = "O WhatsApp está desconectado.";
        else if (!matchesScheduledWhatsAppConnection(data, channelId, channel?.documentCreatedAt)) {
          reason = scheduledFollowUpConnectionChanged;
        }
      }
      items.push({
        id: row.id,
        revision: scheduledFollowUpRevision(data),
        chatId: data.chatId,
        customerName: typeof leadData.nome === "string" && leadData.nome.trim() ? leadData.nome.trim().slice(0, 160) : "Cliente",
        channel: chatData.channel,
        dueAt: date.toDate().toISOString(),
        status,
        reason,
        canCancel: hasTenantCapability(membership, "respond_inbox") && canCancelBeforeDelivery,
        ...(data.automatic?.revision ? { automatic: true } : {}),
      });
    }
    return { items, nextCursor: page.size > pageSize ? rows[rows.length - 1].id : null };
  }, { readOnly: true });
}
