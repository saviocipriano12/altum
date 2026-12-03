import { FieldValue, type DocumentData, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { legacyWhatsAppChatIdentityId, whatsappChatIdentityId } from "@/lib/whatsapp-chat-id.mjs";

export { whatsappChatIdentityId };

type WhatsAppChatScope = { tenantId: string; channelId: string; phone: string };

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function toMillis(value: unknown) {
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    return value.toDate().getTime();
  }
  return Number.MAX_SAFE_INTEGER;
}

export function whatsappChatIdentityRefs(scope: WhatsAppChatScope) {
  const collection = adminDb.collection("chat_identities");
  const identityId = whatsappChatIdentityId(scope);
  const legacyId = legacyWhatsAppChatIdentityId(scope);
  return { ref: collection.doc(identityId), legacy: identityId === legacyId ? null : collection.doc(legacyId) };
}

export function matchesWhatsAppChatIdentity(data: DocumentData | undefined, scope: WhatsAppChatScope) {
  return data?.tenantId === scope.tenantId && data.channelId === scope.channelId && data.contactPhone === scope.phone &&
    (!data.channel || data.channel === "whatsapp");
}

function matchesChat(data: DocumentData | undefined, scope: WhatsAppChatScope, requireExactChannel?: boolean) {
  if (!data) return false;
  const channelId = clean(data.channelId);
  return clean(data.tenantId) === scope.tenantId && clean(data.contactPhone) === scope.phone &&
    (!data.channel || data.channel === "whatsapp") && (channelId === scope.channelId || (!channelId && !requireExactChannel));
}

export async function resolveCanonicalWhatsAppChat(input: WhatsAppChatScope & {
  createData: Record<string, unknown>;
  requireExactChannel?: boolean;
}) {
  const { ref: identityRef, legacy: legacyRef } = whatsappChatIdentityRefs(input);
  const chatsRef = adminDb.collection("chats");
  const candidates = chatsRef.where("contactPhone", "==", input.phone).where("tenantId", "==", input.tenantId);
  const exact = await candidates.where("channelId", "==", input.channelId).limit(20).get();
  const matching = exact.docs.filter(document => matchesChat(document.data(), input, true));
  if (!input.requireExactChannel && matching.length === 0) {
    const samePhone = await candidates.limit(2).get();
    const only = samePhone.docs[0];
    if (samePhone.size === 1 && !clean(only.get("channelId")) && matchesChat(only.data(), input)) matching.push(only);
  }
  matching.sort((left, right) => toMillis(left.data().createdAt) - toMillis(right.data().createdAt));

  return adminDb.runTransaction(async (transaction) => {
    const identity = await transaction.get(identityRef);
    const primaryChatId = clean(identity.get("chatId"));
    const legacyData = !primaryChatId && legacyRef ? (await transaction.get(legacyRef)).data() : undefined;
    const trustedLegacy = matchesWhatsAppChatIdentity(legacyData, input) ? legacyData : undefined;
    const mappedChatId = primaryChatId || clean(trustedLegacy?.chatId);
    let mapped: DocumentSnapshot | undefined;
    if (mappedChatId) {
      mapped = await transaction.get(chatsRef.doc(mappedChatId));
      if (mapped.exists && !matchesChat(mapped.data(), input, input.requireExactChannel)) {
        throw new Error("Identidade WhatsApp aponta para outra empresa, canal ou contato.");
      }
    }

    let chat = mapped?.exists ? mapped : undefined;
    if (!chat && matching[0]) {
      const previous = await transaction.get(matching[0].ref);
      if (previous.exists && matchesChat(previous.data(), input, input.requireExactChannel)) chat = previous;
    }
    chat ??= await transaction.get(chatsRef.doc(identityRef.id));
    const chatRef = chat.ref;
    const created = !chat.exists;
    if (!created && !matchesChat(chat.data(), input, input.requireExactChannel)) {
      throw new Error("Conversa WhatsApp fora do escopo solicitado.");
    }
    if (created) transaction.set(chatRef, input.createData);

    if (identity.get("chatId") !== chatRef.id) {
      transaction.set(identityRef, {
        tenantId: input.tenantId,
        channel: "whatsapp",
        channelId: input.channelId,
        contactPhone: input.phone,
        chatId: chatRef.id,
        createdAt: identity.get("createdAt") ?? trustedLegacy?.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    return { chatRef, created, duplicateRefs: matching.filter(document => document.id !== chatRef.id).map(document => document.ref) };
  });
}
