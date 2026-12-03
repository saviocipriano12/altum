import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type DocumentReference, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import { findContactProfile, resolveCanonicalContactId } from "@/lib/server/contact-profile";
import { assertAssignedCommercialRecordAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";

type Read = (ref: DocumentReference) => Promise<DocumentSnapshot>;
const direct: Read = (ref) => ref.get();
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function historyChatIdentity(data: DocumentData | undefined, tenantId: string) {
  if (!data || data.tenantId !== tenantId || data.isGroup === true || data.groupJid) return null;
  const channel = String(data.channel || "").toLowerCase();
  if (!["whatsapp", "instagram", "messenger"].includes(channel)) return null;
  return { contactId: String(data.contactId || ""), phone: normalizePhoneBR(String(data.contactPhone || "")),
    externalId: String(data.contactExternalId || ""), channel, channelId: String(data.channelId || "") };
}

/** A CRM contact reference requires agreement with the persisted provider alias. */
export async function verifiedHistoryContact(tenantId: string, identity: NonNullable<ReturnType<typeof historyChatIdentity>>, read = direct) {
  if (!identity.contactId) return null;
  const alias = identity.channel === "whatsapp"
    ? { phone: identity.phone }
    : { channel: identity.channel, externalProfileId: identity.externalId };
  const [fromAlias, fromStoredId] = await Promise.all([findContactProfile({ tenantId, ...alias }, read),
    resolveCanonicalContactId({ tenantId, contactId: identity.contactId }, read)]);
  return fromAlias && fromStoredId === fromAlias.id ? fromAlias.id : null;
}

function endpoint(snapshot: DocumentSnapshot, identity: NonNullable<ReturnType<typeof historyChatIdentity>>) {
  const generation = snapshot.createTime;
  const address = identity.channel === "whatsapp" ? identity.phone : identity.externalId;
  if (!generation || !address || !identity.channelId || identity.channelId.includes("/")) return null;
  return digest(snapshot.id, String(generation.seconds), String(generation.nanoseconds), identity.channel,
    identity.channelId, address, String(snapshot.get("channelPhoneNumberId") || ""));
}

const tenantLinks = (tenantId: string) => adminDb.collection("commercial_history_chat_links_v1").doc(digest(tenantId));
const activeLinks = (tenantId: string, chatId: string) => tenantLinks(tenantId).collection("chats")
  .doc(digest(chatId)).collection("active_links");

function linkRef(tenantId: string, first: string, second: string) {
  return tenantLinks(tenantId).collection("links").doc(digest(...[first, second].sort()));
}

export async function listHistoryChatLinks(tenantId: string, chatId: string) {
  const rows = await activeLinks(tenantId, chatId).limit(13).get();
  return { ids: rows.docs.slice(0, 12).flatMap((snapshot): string[] => {
    const data = snapshot.data();
    const other = data.otherChatId;
    if (data.tenantId !== tenantId || data.chatId !== chatId || other === chatId) return [];
    return typeof other === "string" && other && !other.includes("/") ? [other] : [];
  }), incomplete: rows.size > 12 };
}

function channelPolicy(snapshot: DocumentSnapshot, tenantId: string) {
  const data = snapshot.data();
  if (data?.tenantId !== tenantId || data.status === "archived" || data.deletedAt) return null;
  return digest(snapshot.id, String(snapshot.createTime?.seconds), String(snapshot.createTime?.nanoseconds),
    String(data.provider || ""), String(data.phoneNumberId || ""), String(data.pageId || ""),
    String(data.instagramAccountId || ""), String(data.channelScope || ""), String(data.ownerUserId || ""));
}

async function pairDetails(tenantId: string, chats: [DocumentSnapshot, DocumentSnapshot], read: Read) {
  const identities = chats.map((chat) => historyChatIdentity(chat.data(), tenantId));
  const [first, second] = identities;
  if (!first || !second) return null;
  const [contact, otherContact] = await Promise.all(identities.map((identity) => verifiedHistoryContact(tenantId, identity!, read)));
  if (!contact || !otherContact) return null;
  const [left, right] = chats;
  const a = endpoint(left, first), b = endpoint(right, second);
  if (!a || !b) return null;
  if (contact === otherContact && first.channel === "whatsapp" && second.channel === "whatsapp" && first.phone === second.phone) {
    return { mode: "same_address" as const, fingerprint: digest(...[a, b].sort()), channels: [] };
  }
  const channels = await Promise.all([first, second].map((identity) => read(adminDb.collection("tenant_channels").doc(identity.channelId))));
  const policies = channels.map((channel) => channelPolicy(channel, tenantId));
  if (policies.some((policy) => !policy)) return null;
  return { mode: "team_confirmed" as const, fingerprint: digest(...[digest(a, contact), digest(b, otherContact)].sort(),
    ...policies.map(String).sort()), channels };
}

/** Cross-address history requires an active, endpoint-bound team verification. */
export async function historyChatAuthority(tenantId: string, chats: [DocumentSnapshot, DocumentSnapshot], read = direct) {
  if (chats[0].id === chats[1].id) return historyChatIdentity(chats[0].data(), tenantId) ? "same_chat" : null;
  const pair = await pairDetails(tenantId, chats, read);
  if (!pair) return null;
  if (pair.mode === "same_address") return pair.fingerprint;
  const link = (await read(linkRef(tenantId, chats[0].id, chats[1].id))).data();
  return link?.tenantId === tenantId && link.status === "active" && link.fingerprint === pair.fingerprint &&
    typeof link.revision === "number" ? digest(pair.fingerprint, String(link.revision)) : null;
}

export class HistoryLinkError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function changeHistoryChatLink(input: { tenantId: string; chatId: string; otherChatId: string; userId: string;
  operation: "verify" | "revoke"; requestId: string; reason?: string }) {
  const { tenantId, userId, chatId, otherChatId } = input;
  return adminDb.runTransaction(async (tx) => {
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId, module: "inbox", capability: "manage_settings" });
    const [first, second] = await tx.getAll(adminDb.collection("chats").doc(chatId), adminDb.collection("chats").doc(otherChatId));
    if (!historyChatIdentity(first.data(), tenantId) || !historyChatIdentity(second.data(), tenantId) || chatId === otherChatId) {
      throw new HistoryLinkError(404, "Confira o link da outra conversa desta empresa.");
    }
    const ref = linkRef(tenantId, chatId, otherChatId);
    const command = ref.collection("revisions").doc(digest(input.requestId));
    const [previous, duplicate] = await tx.getAll(ref, command);
    const status = input.operation === "verify" ? "active" : "revoked";
    if (duplicate.exists) {
      if (duplicate.get("actorId") !== userId || duplicate.get("status") !== status || duplicate.get("reason") !== (input.reason || null) ||
          duplicate.get("revision") !== previous.get("revision")) throw new HistoryLinkError(409, "O vínculo mudou. Confira antes de enviar outra confirmação.");
      return { status };
    }
    if (input.operation === "revoke" && (!previous.exists || previous.get("tenantId") !== tenantId)) {
      throw new HistoryLinkError(404, "O vínculo informado não foi encontrado.");
    }
    // CRM merging can change independently. Revocation must also work after a relationship has already changed.
    const pair = input.operation === "verify" ? await pairDetails(tenantId, [first, second], (ref) => tx.get(ref)) : null;
    if (input.operation === "verify" && (!pair || pair.mode !== "team_confirmed")) {
      throw new HistoryLinkError(409, "Confira a identidade no CRM e o canal das duas conversas antes de confirmar o vínculo.");
    }
    if (pair) {
      for (const [index, chat] of [first, second].entries()) {
        const channel = pair.channels[index];
        assertAssignedCommercialRecordAccess(membership, userId, { ...chat.data(), channelScope: channel?.get("channelScope"),
          channelOwnerUserId: channel?.get("ownerUserId") });
      }
    }
    const revision = Number(previous.get("revision") || 0) + 1;
    const now = FieldValue.serverTimestamp();
    const update = { tenantId, chatIds: [chatId, otherChatId].sort(), status, revision,
      fingerprint: pair?.fingerprint ?? previous.get("fingerprint") ?? null,
      actorId: userId, reason: input.reason || null, updatedAt: now };
    tx.set(ref, update);
    tx.create(command, update);
    for (const [current, other] of [[chatId, otherChatId], [otherChatId, chatId]]) {
      const pointer = activeLinks(tenantId, current).doc(ref.id);
      if (status === "active") tx.set(pointer, { tenantId, chatId: current, otherChatId: other });
      else tx.delete(pointer);
    }
    return { status };
  });
}
