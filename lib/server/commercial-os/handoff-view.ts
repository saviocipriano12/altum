import "server-only";
import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertAssignedCommercialRecordAccess, canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import { TenantAccessError, type TenantMembership } from "@/lib/server/tenant";
import { conversationCaseRouteRef } from "./case-routing";
import { getCommercialHandoffPacket, type CommercialCase } from "./case-store";
import { getCaseFacts } from "./case-facts";
import { getCaseCommitments } from "./case-commitments";
import { commercialCrmGeneration } from "./crm-fields";
import { currentHandoffQuestion, currentHandoffReason, isHandoffId, readCurrentHandoffSources, readHandoffChatAuthority } from "./handoff-evidence";

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const summaryLimit = 20;

/** Expose current facts and tasks for the active conversation while retaining the transfer snapshot for audit. */
export async function readActiveCommercialHandoff(input: { tenantId: string; chatId: string; membership: TenantMembership;
  userId: string; canReadCrm: boolean }, db: Firestore = adminDb) {
  const { tenantId, chatId, membership, userId, canReadCrm } = input;
  return db.runTransaction(async tx => {
    const [chatDoc, routeDoc] = await tx.getAll(db.collection("chats").doc(chatId), conversationCaseRouteRef(db, tenantId, chatId));
    const chat = chatDoc.data(), route = routeDoc.data();
    if (!chat) throw new TenantAccessError("chat_not_found", "Conversa não encontrada.");
    if (chat.tenantId !== tenantId) throw new TenantAccessError("chat_tenant_mismatch", "Conversa fora desta empresa.");
    const authority = await readHandoffChatAuthority(tx, db, tenantId, chat);
    if (!authority) throw new TenantAccessError("chat_channel_tenant_mismatch", "O canal desta conversa não pertence a esta empresa.");
    assertAssignedCommercialRecordAccess(membership, userId, authority);
    const chatLeadId: unknown = chat.leadId;
    if (!route) return { state: null, handoff: null, chatLeadId };
    if (route.tenantId !== tenantId || route.chatId !== chatId || !isHandoffId(route.activeCaseId)) throw new Error("invalid_conversation_route");
    const caseId = route.activeCaseId;
    const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
    const storedCase = (await tx.get(caseRef)).data();
    if (!storedCase) return { state: null, handoff: null, chatLeadId };
    if (storedCase.tenantId !== tenantId || storedCase.caseId !== caseId || storedCase.primaryChatId !== chatId ||
        storedCase.routeActive === false || !Number.isSafeInteger(storedCase.version) || storedCase.version < 1) {
      throw new Error("invalid_current_handoff_case");
    }
    const state = storedCase as CommercialCase;
    if (state.owner?.kind !== "human" || !state.lastHandoffTransferId) return { state, handoff: null, chatLeadId };
    const target = { tenantId, caseId };
    const [packet, facts, commitments, lead] = await Promise.all([
      getCommercialHandoffPacket({ ...target, transferId: state.lastHandoffTransferId }, db, tx),
      getCaseFacts(target, db, tx), getCaseCommitments(target, db, tx),
      canReadCrm && isHandoffId(chatLeadId) && chatLeadId === state.crmBinding?.leadId
        ? tx.get(db.collection("leads").doc(chatLeadId)) : null,
    ]);
    if (!packet) return { state, handoff: null, chatLeadId };
    if (packet.to.kind !== "human" || packet.to.id !== state.owner.id || packet.caseVersion >= state.version) {
      throw new Error("invalid_current_handoff_packet");
    }
    const leadData = lead?.data();
    const leadIsVisible = !!(lead && leadData?.tenantId === tenantId && !leadData.deletedAt && !leadData.archivedAt &&
      commercialCrmGeneration(lead) === state.crmBinding?.generation && canAccessAssignedCommercialRecord(membership, userId, leadData));
    const currentFacts = facts.filter(fact => fact.caseVersion <= state.version && fact.value !== "" && fact.value != null &&
      (!fact.crmField || leadIsVisible)).slice(0, summaryLimit);
    const currentCommitments = commitments.filter(item => item.caseVersion <= state.version &&
      ["open", "reported_done", "escalated"].includes(item.status)).sort((a, b) => a.dueAtMs - b.dueAtMs).slice(0, summaryLimit);
    const quotes = packet.recentMessages.slice(-10);
    const sources = await readCurrentHandoffSources(tx, db, caseRef, { ...target, chatId, caseVersion: state.version }, [
      packet.latestCustomerRequest?.sourceId, ...quotes.map(item => item.sourceId),
      ...currentFacts.map(item => item.evidenceSourceId), ...currentCommitments.map(item => item.promiseSourceId),
    ]);
    const latestCustomerRequest = currentHandoffQuestion(packet, sources);
    const recentMessages = quotes.flatMap(quote => {
      const source = sources.get(quote.sourceId);
      return source?.kind === quote.kind && source.referenceId === quote.messageId && source.text
        ? [{ ...quote, text: source.text.slice(0, 1200) }] : [];
    });
    const handoff = { ...packet, latestCustomerRequest, recentMessages, reason: currentHandoffReason(packet, latestCustomerRequest),
      facts: currentFacts.flatMap(fact => {
        const source = sources.get(fact.evidenceSourceId);
        if (!source || source.version !== fact.evidenceEventVersion ||
            !(source.kind === "customer_message" || source.kind === "human_message" ||
              source.crmCorrection && fact.mode === "human_correction")) return [];
        const value = typeof fact.value === "string" ? fact.value : JSON.stringify(fact.value) ?? "";
        return [{ key: fact.key, label: fact.crmField?.label ?? fact.key, value: value.slice(0, 400),
          mode: fact.mode, evidenceSourceId: fact.evidenceSourceId }];
      }),
      openCommitments: currentCommitments.flatMap(item => sources.has(item.promiseSourceId) ? [{
        commitmentId: item.commitmentId, title: item.title.slice(0, 300), dueAtMs: item.dueAtMs,
        status: item.status, assignedTo: item.assignedTo, promiseSourceId: item.promiseSourceId,
      }] : []),
    };
    return { state, handoff, chatLeadId };
  }, { readOnly: true });
}
