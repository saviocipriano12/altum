import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import { getWhatsAppChannelById, readEvolutionSessionTarget, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { toDate } from "@/lib/server/chat-operations";
import { tenantTrashSnapshotId } from "@/lib/server/tenant-trash-identity";
import { whatsappChatIdentityId } from "@/lib/server/whatsapp-chat-identity";
import type { DocumentSnapshot } from "firebase-admin/firestore";
import { recoverEvolutionInboundMessage } from "./evolution-inbound-recovery";
import { assertEvolutionHistorySession } from "./evolution-pairing";
import { EvolutionMessagingProvider } from "./evolution-provider";
import { parseEvolutionWebhook } from "./evolution-webhook";

function directInboundEvent(raw: unknown, since: number, until: number) {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const key = row.key as Record<string, unknown> | undefined;
  if (key?.fromMe !== false || typeof key.remoteJid !== "string") return null;
  const phoneIdentity = /@lid$/i.test(key.remoteJid) ? [key.remoteJidAlt, key.senderPn] : [key.remoteJid];
  const phones = new Set(phoneIdentity.flatMap(value => {
    const match = typeof value === "string" && /^(\d{7,15})@(?:s\.whatsapp\.net|c\.us)$/i.exec(value);
    return match ? [match[1]] : [];
  }));
  if (phones.size !== 1) return null;
  const event = parseEvolutionWebhook({ event: "messages.upsert", data: row });
  if (event?.kind !== "message" || event.isGroup || !phones.has(event.from) || !event.messageId ||
      !event.occurredAtMs || event.occurredAtMs < since || event.occurredAtMs > until) return null;
  return event;
}

async function loadRecentlyDeletedChats(tenantId: string, since: number) {
  const trash = await adminDb.collection("tenant_trash").where("tenantId", "==", tenantId).where("entity", "==", "chat")
    .select("entityId", "createdAt").limit(501).get();
  if (trash.size > 500) throw new Error("evolution_history_trash_window_unverified");
  const recent = trash.docs.filter(row => (toDate(row.get("createdAt"))?.getTime() ?? since) >= since);
  const refs = recent.flatMap(row => {
    const id = row.get("entityId");
    return typeof id === "string" && id ? [row.ref.collection("documents").doc(tenantTrashSnapshotId({ collection: "chats", id }))] : [];
  });
  const snapshots = refs.length ? await adminDb.getAll(...refs) : [];
  const archived = new Set<string>();
  for (const row of snapshots) {
    const chat = row.get("data");
    if (!chat || chat.tenantId !== tenantId || (chat.channel && chat.channel !== "whatsapp")) continue;
    const phone = normalizePhone(String(chat.contactPhoneNormalized || chat.contactPhone || ""));
    if (phone) archived.add(`${chat.channelId || ""}:${phone}`);
  }
  return archived;
}

async function recoverChannel(channel: WhatsAppChannelConfig, since: number, until: number, archived: Set<string>) {
  const generation = await assertEvolutionHistorySession(channel);
  const rows = await new EvolutionMessagingProvider(channel).findRecentMessages({ since, until });
  const events = rows.map(row => directInboundEvent(row, since, until)).filter(event => event !== null)
    .sort((left, right) => left.occurredAtMs! - right.occurredAtMs!);
  const recoveredChats = new Map<string, DocumentSnapshot>();
  let imported = 0;
  for (const event of events) {
    if (archived.has(`${channel.id}:${event.from}`) || archived.has(`:${event.from}`)) continue;
    const chatId = whatsappChatIdentityId({ tenantId: channel.tenantId, channelId: channel.id, phone: event.from });
    const chat = recoveredChats.get(chatId);
    if (!await recoverEvolutionInboundMessage(channel, chat ?? null, event, generation)) continue;
    imported++;
    if (!chat) {
      const saved = await adminDb.collection("chats").doc(chatId).get();
      if (saved.get("historyRecoverySourceId")) recoveredChats.set(chatId, saved);
    }
  }
  return imported;
}

/** Recover first contacts missed by the webhook, only on a team-wide Inbox refresh. */
export async function recoverRecentEvolutionInbox(tenantId: string) {
  if (!/^[\w-]{1,180}$/.test(tenantId)) throw new Error("Empresa invalida.");
  const leaseRef = adminDb.collection("integration_sync_state").doc(`${tenantId}_evolution_inbox`);
  const granted = await adminDb.runTransaction(async tx => {
    const state = await tx.get(leaseRef);
    if (state.exists && state.get("tenantId") !== tenantId) throw new Error("Sincronizacao fora da empresa.");
    if ((toDate(state.get("nextAttemptAt"))?.getTime() || 0) > Date.now()) return false;
    tx.set(leaseRef, { tenantId, nextAttemptAt: new Date(Date.now() + 90_000) }, { merge: true });
    return true;
  });
  if (!granted) return { status: "throttled", imported: 0 };

  const rows = await adminDb.collection("tenant_channels").where("tenantId", "==", tenantId).get();
  const channels = await Promise.all(rows.docs.filter(row => readEvolutionSessionTarget(row.id, row.data())).map(async row => {
    const channel = await getWhatsAppChannelById(row.id);
    return channel?.provider === "evolution" ? channel : null;
  }));
  const active = channels.filter((channel): channel is WhatsAppChannelConfig => channel?.tenantId === tenantId);
  if (!active.length) return { status: "not_applicable", imported: 0 };
  const until = Date.now(), since = until - 24 * 60 * 60_000;
  const archived = await loadRecentlyDeletedChats(tenantId, since);
  const results = await Promise.allSettled(active.map(channel => recoverChannel(channel, since, until, archived)));
  const imported = results.reduce((total, result) => total + (result.status === "fulfilled" ? result.value : 0), 0);
  const status = results.some(result => result.status === "rejected") ? "partial_error" : "ok";
  await leaseRef.update({ lastCompletedAt: new Date(), lastImported: imported, lastStatus: status });
  return { status, imported };
}
