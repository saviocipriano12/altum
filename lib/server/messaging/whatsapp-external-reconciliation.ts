import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelById } from "@/app/lib/server/whatsapp-channel";
import { isEvolutionWhatsAppProvider } from "./registry";
import { parseEvolutionWebhook, type EvolutionInbound } from "./evolution-webhook";
import { EvolutionMessagingProvider } from "./evolution-provider";
import { recoverEvolutionInboundMessage } from "./evolution-inbound-recovery";
import { assertEvolutionHistorySession } from "./evolution-pairing";
import { persistExternalWhatsAppMessage } from "./whatsapp-external-message";

/** Recovery only: published webhooks remain the primary message transport.
 * Never send, mark read, run AI, change accounts or import another recipient. */
export async function reconcileExternalWhatsAppMessages(tenantId: string, chatId: string) {
  const chatRef = adminDb.collection("chats").doc(chatId);
  const chatSnapshot = await chatRef.get();
  const chat = chatSnapshot.data();
  if (!chat || chat.tenantId !== tenantId || chat.channel !== "whatsapp") return { status: "not_applicable", imported: 0 };
  const channel = await getWhatsAppChannelById(String(chat.channelId || ""));
  if (!channel || channel.tenantId !== tenantId || !isEvolutionWhatsAppProvider(channel.provider)) return { status: "not_applicable", imported: 0 };
  const leaseRef = adminDb.collection("chat_external_sync").doc(`${tenantId}_${chatId}`);
  const granted = await adminDb.runTransaction(async tx => {
    const data = (await tx.get(leaseRef)).data();
    if (data && (data.tenantId !== tenantId || data.chatId !== chatId)) throw new Error("Sincronizacao fora do escopo.");
    if ((data?.nextAttemptAt?.toMillis?.() || 0) > Date.now()) return false;
    tx.set(leaseRef, { tenantId, chatId, nextAttemptAt: new Date(Date.now() + 10_000) }, { merge: true });
    return true;
  });
  if (!granted) return { status: "throttled", imported: 0 };
  const rawPhone = String(chat.groupJid || chat.contactPhone || "");
  const phone = rawPhone.includes("@") ? rawPhone : rawPhone.replace(/\D/g, "");
  const jid = phone.includes("@") ? phone : `${phone.replace(/\D/g, "")}@s.whatsapp.net`;
  if (!phone) return { status: "not_applicable", imported: 0 };
  const now = Date.now(), since = now - 24 * 60 * 60_000;
  const provider = new EvolutionMessagingProvider(channel);
  const generation = await assertEvolutionHistorySession(channel).catch(() => null);
  if (!generation) return { status: "unavailable", imported: 0 };
  // Evolution filters by remoteJid only. Recent direct rows also cover verified phone aliases on @lid messages.
  const batches = await Promise.all([provider.findRecentMessages({ since, until: now, remoteJid: jid }),
    ...(!chat.groupJid ? [provider.findRecentMessages({ since, until: now })] : [])]).catch(() => null);
  if (!batches) return { status: "unavailable", imported: 0 };
  const existing = await adminDb.collection("messages").where("chatId", "==", chatId).orderBy("createdAt", "desc").limit(200).get();
  const ids = new Set(existing.docs.filter(doc => doc.get("tenantId") === tenantId && (!doc.get("channelId") || doc.get("channelId") === channel.id))
    .map(doc => `${doc.get("sender") === "client" ? "in" : "out"}:${doc.get("inboundMetaMessageId") || doc.get("metaMessageId") || ""}`));
  const events: EvolutionInbound[] = [];
  for (const raw of batches.flat()) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const key = row.key as Record<string, unknown> | undefined;
    if (typeof key?.fromMe !== "boolean" || key.remoteJid !== jid && key.remoteJidAlt !== jid) continue;
    const event = parseEvolutionWebhook({ event: "messages.upsert", data: row });
    if (event?.kind === "message" && event.from === phone && event.messageId && event.occurredAtMs &&
        event.occurredAtMs >= since && event.occurredAtMs <= now) events.push(event);
  }
  const importedMessages: { id: string; occurredAtMs: number }[] = [];
  for (const event of events.sort((a, b) => (a.occurredAtMs ?? 0) - (b.occurredAtMs ?? 0))) {
    const key = `${event.fromMe ? "out" : "in"}:${event.messageId}`;
    if (ids.has(key) || event.occurredAtMs === null) continue;
    let importedId: string | false = false;
    if (event.fromMe) {
      const result = await persistExternalWhatsAppMessage(channel, event, { prepareMedia: false, recovery: { chat: chatSnapshot, channelGeneration: generation } });
      if (result.status === "ok_external_message") importedId = result.messageId;
    } else {
      importedId = await recoverEvolutionInboundMessage(channel, chatSnapshot, event, generation);
    }
    if (importedId) importedMessages.push({ id: importedId, occurredAtMs: event.occurredAtMs });
    ids.add(key);
  }
  const imported = importedMessages.length;
  await leaseRef.update({ lastCompletedAt: new Date(), lastImported: imported });
  return { status: "ok", imported, importedMessages, recentWindowOnly: true };
}
