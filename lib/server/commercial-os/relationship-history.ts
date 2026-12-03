import { adminDb } from "@/app/lib/server/firebase-admin";
import { listCanonicalContactMemberIds } from "@/lib/server/contact-profile";
import { historyChatAuthority, historyChatIdentity, listHistoryChatLinks, verifiedHistoryContact } from "./history-contact-authority";
import { getCommercialCaseContext, type CaseContextEvent } from "./case-context";
import type { CaseFact } from "./case-facts";
import type { CaseCommitment } from "./case-commitments";

export type RelatedCase = {
  caseId: string;
  chatId: string;
  identityBasis: "same_chat" | "verified_contact_alias" | "team_confirmed";
  historyAuthority: string;
  channel: string;
  version: number;
  events: CaseContextEvent[];
  facts: CaseFact[];
  commitments: CaseCommitment[];
  hasEarlierEvents: boolean;
};
export type RelationshipHistory = {
  canonicalContactId: string | null;
  currentChannel?: string;
  relatedCases: RelatedCase[];
  incomplete: boolean;
};

function checkedId(value: string, name: string) {
  const id = value.trim();
  if (!id || id.length > 240 || id.includes("/")) throw new Error(`invalid_${name}`);
  return id;
}

/** Discover by CRM contact, then authorize each conversation independently. */
export async function getRelationshipHistory(input: { tenantId: string; caseId: string; chatId: string }):
  Promise<RelationshipHistory> {
  const tenantId = checkedId(input.tenantId, "tenant_id");
  const caseId = checkedId(input.caseId, "case_id");
  const chatId = checkedId(input.chatId, "chat_id");
  const currentChat = await adminDb.collection("chats").doc(chatId).get();
  const currentIdentity = historyChatIdentity(currentChat.data(), tenantId);
  if (!currentIdentity) return { canonicalContactId: null, relatedCases: [], incomplete: false };
  const [canonicalContactId, links] = await Promise.all([verifiedHistoryContact(tenantId, currentIdentity), listHistoryChatLinks(tenantId, chatId)]);
  const chatIds = new Map<string, { authority: string; channel: string; basis: RelatedCase["identityBasis"] }>([
    [chatId, { authority: "same_chat", channel: currentIdentity.channel, basis: "same_chat" }],
  ]);
  let incomplete = links.incomplete;
  for (const otherId of links.ids) {
    const other = await adminDb.collection("chats").doc(otherId).get();
    const identity = historyChatIdentity(other.data(), tenantId);
    const authority = identity ? await historyChatAuthority(tenantId, [currentChat, other]) : null;
    if (identity && authority) chatIds.set(otherId, { authority, channel: identity.channel, basis: "team_confirmed" });
  }
  if (canonicalContactId) {
    const members = await listCanonicalContactMemberIds({ tenantId, contactId: canonicalContactId });
    incomplete ||= members.incomplete;
    for (const [index, memberId] of members.ids.entries()) {
      const chats = await adminDb.collection("chats").where("tenantId", "==", tenantId)
        .where("contactId", "==", memberId).limit(13).get();
      if (chats.size > 12) incomplete = true;
      for (const candidate of chats.docs) {
        if (chatIds.has(candidate.id)) continue;
        if (chatIds.size >= 13) { incomplete = true; break; }
        const identity = historyChatIdentity(candidate.data(), tenantId);
        const authority = identity ? await historyChatAuthority(tenantId, [currentChat, candidate]) : null;
        if (identity && authority) chatIds.set(candidate.id, { authority, channel: identity.channel, basis: "verified_contact_alias" });
      }
      if (chatIds.size >= 13) {
        if (index < members.ids.length - 1) incomplete = true;
        break;
      }
    }
  }
  const candidates: Array<{ caseId: string; chatId: string; basis: RelatedCase["identityBasis"];
    historyAuthority: string; channel: string; updatedAtMs: number }> = [];
  for (const [candidateChatId, access] of chatIds) {
    const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId)
      .where("primaryChatId", "==", candidateChatId).limit(13).get();
    if (cases.size > 12) incomplete = true;
    for (const row of cases.docs.slice(0, 12)) {
      const data = row.data();
      if (data.tenantId !== tenantId || data.primaryChatId !== candidateChatId ||
          typeof data.caseId !== "string" || data.caseId === caseId ||
          data.caseId.includes("/") || !data.caseId.trim()) continue;
      candidates.push({ caseId: data.caseId, chatId: candidateChatId,
        basis: access.basis,
        historyAuthority: access.authority, channel: access.channel,
        updatedAtMs: typeof data.updatedAt?.toMillis === "function" ? data.updatedAt.toMillis() : 0 });
    }
  }
  candidates.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.caseId.localeCompare(b.caseId));
  if (candidates.length > 6) incomplete = true;
  const relatedCases = await Promise.all(candidates.slice(0, 6).map(async (candidate): Promise<RelatedCase> => {
    const context = await getCommercialCaseContext({ tenantId, caseId: candidate.caseId, limit: 12 });
    return { caseId: candidate.caseId, chatId: candidate.chatId, identityBasis: candidate.basis,
      historyAuthority: candidate.historyAuthority, channel: candidate.channel, version: context.version,
      events: context.events, facts: context.facts, commitments: context.commitments,
      hasEarlierEvents: context.hasEarlierEvents };
  }));
  return { canonicalContactId, currentChannel: currentIdentity.channel, relatedCases, incomplete };
}
