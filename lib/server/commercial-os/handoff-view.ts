import "server-only";
import { createHash } from "node:crypto";
import { Timestamp, type DocumentSnapshot, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { InboxHandoffUpdate } from "@/lib/inbox-handoff-context";
import { assertAssignedCommercialRecordAccess, canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { activeHandoff } from "@/lib/server/handoff-queue-state";
import { readAppointmentHandoff } from "@/lib/server/crm/appointment-handoff";
import { conversationMessageReference as messageReference } from "@/lib/server/crm/observation-receipt-identity";
import { TenantAccessError, type TenantMembership } from "@/lib/server/tenant";
import { conversationCaseRouteRef } from "./case-routing";
import { getCommercialHandoffPacket, type CommercialCase } from "./case-store";
import { getCaseFacts } from "./case-facts";
import { getCaseCommitments } from "./case-commitments";
import { commercialCrmGeneration } from "./crm-fields";
import { currentHandoffQuestion, currentHandoffReason, isHandoffId, isVisibleCommercialMessage, readCurrentHandoffSources, readHandoffChatAuthority } from "./handoff-evidence";

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const summaryLimit = 20;
const recentReplyLimit = 12;

function customerUpdate(snapshot: DocumentSnapshot, chat: DocumentSnapshot, after: Timestamp): InboxHandoffUpdate | null {
  const row = snapshot.data();
  if (!isVisibleCommercialMessage(row) || row.tenantId !== chat.get("tenantId") || row.chatId !== chat.id ||
      row.sender !== "client" || row.recoveredForHistory === true ||
      row.leadId && row.leadId !== chat.get("leadId") || !snapshot.createTime ||
      snapshot.createTime.valueOf() <= after.valueOf()) return null;
  const source = messageReference(snapshot.id, snapshot.createTime, snapshot.updateTime);
  if (!source) return null;
  const text = typeof row.text === "string" ? row.text.trim() : "";
  const preview = text.length > 320 ? `${text.slice(0, 319)}…` : text;
  return { text: preview || (row.type === "audio" ? "Mensagem de áudio" : "Mensagem sem texto"), source };
}

async function readInboxCustomerUpdate(tx: Transaction, db: Firestore, chat: DocumentSnapshot, original: DocumentSnapshot) {
  const originalAt = original.get("createdAt");
  if (!(originalAt instanceof Timestamp) || !original.createTime) return null;
  const newer = await tx.get(db.collection("messages").where("tenantId", "==", chat.get("tenantId"))
    .where("chatId", "==", chat.id).where("sender", "==", "client").where("createdAt", ">=", originalAt)
    .orderBy("createdAt", "desc").limit(recentReplyLimit));
  for (const row of newer.docs) {
    if (row.id === original.id) continue;
    const update = customerUpdate(row, chat, original.createTime);
    if (update) return update;
  }
  return null;
}

async function readInboxHandoff(tx: Transaction, db: Firestore, input: { tenantId: string; membership: TenantMembership;
  userId: string; canReadCrm: boolean }, chatDoc: DocumentSnapshot) {
  const { tenantId } = input;
  const chat = chatDoc.data();
  const chatId = chatDoc.id;
  const state = (await tx.get(db.collection("chat_state").doc(getChatStateDocId(tenantId, chatId)))).data();
  if (!chat || !chatDoc.createTime || state?.tenantId !== tenantId || state.chatId !== chatId ||
      state.handoffQueueActive !== true || !(state.handoffRequestedAt instanceof Timestamp) ||
      !isHandoffId(state.handoffSourceMessageId) ||
      state.handoffAckAuthorization?.sourceMessageId !== state.handoffSourceMessageId) return null;
  if (!activeHandoff(chat, state, chatDoc.createTime)) return null;
  const source = await tx.get(db.collection("messages").doc(state.handoffSourceMessageId));
  const message = source.data();
  // The recorded queue time is millisecond precision after older claims.
  if (!source.createTime || source.createTime.valueOf() < chatDoc.createTime.valueOf() ||
      source.createTime.toMillis() > state.handoffRequestedAt.toMillis() ||
      !isVisibleCommercialMessage(message) || message.tenantId !== tenantId || message.chatId !== chatId ||
      message.sender !== "client" || message.leadId && message.leadId !== chat.get("leadId")) return null;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const [appointmentRequest, update] = await Promise.all([
    readAppointmentHandoff(tx, db, { ...input, chat: chatDoc, source, reason: state.handoffQueueReason }),
    readInboxCustomerUpdate(tx, db, chatDoc, source),
  ]);
  return { text: text.length > 1200 ? `${text.slice(0, 1199)}…` : text || null,
    source: messageReference(source.id, source.createTime, source.updateTime),
    appointmentRequest, customerUpdate: update };
}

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
    if (!route) return { state: null, handoff: null, chatLeadId, inboxHandoff: await readInboxHandoff(tx, db, input, chatDoc) };
    if (route.tenantId !== tenantId || route.chatId !== chatId || !isHandoffId(route.activeCaseId)) throw new Error("invalid_conversation_route");
    const caseId = route.activeCaseId;
    const caseRef = db.collection("commercial_cases_v1").doc(hash(tenantId, caseId));
    const storedCase = (await tx.get(caseRef)).data();
    if (!storedCase) return { state: null, handoff: null, chatLeadId, inboxHandoff: null };
    if (storedCase.tenantId !== tenantId || storedCase.caseId !== caseId || storedCase.primaryChatId !== chatId ||
        storedCase.routeActive === false || !Number.isSafeInteger(storedCase.version) || storedCase.version < 1) {
      throw new Error("invalid_current_handoff_case");
    }
    const state = storedCase as CommercialCase;
    if (state.owner?.kind !== "human" || !state.lastHandoffTransferId) return { state, handoff: null, chatLeadId, inboxHandoff: null };
    const target = { tenantId, caseId };
    const [packet, facts, commitments, lead] = await Promise.all([
      getCommercialHandoffPacket({ ...target, transferId: state.lastHandoffTransferId }, db, tx),
      getCaseFacts(target, db, tx), getCaseCommitments(target, db, tx),
      canReadCrm && isHandoffId(chatLeadId) && chatLeadId === state.crmBinding?.leadId
        ? tx.get(db.collection("leads").doc(chatLeadId)) : null,
    ]);
    if (!packet) return { state, handoff: null, chatLeadId, inboxHandoff: null };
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
    const recentCustomerEvents = await tx.get(caseRef.collection("events").where("kind", "==", "customer_message")
      .where("version", ">", packet.caseVersion).where("version", "<=", state.version)
      .orderBy("version", "desc").limit(recentReplyLimit));
    const recentCustomerIds = [...new Set(recentCustomerEvents.docs.flatMap(event => {
      const row = event.data();
      return row.tenantId === tenantId && row.caseId === caseId && row.lateProjection !== true &&
        isHandoffId(row.referenceId) && row.referenceId !== packet.latestCustomerRequest?.messageId ? [row.referenceId] : [];
    }))];
    const [sources, recentCustomerMessages] = await Promise.all([
      readCurrentHandoffSources(tx, db, caseRef, { ...target, chatId, caseVersion: state.version }, [
        packet.latestCustomerRequest?.sourceId, ...quotes.map(item => item.sourceId),
        ...currentFacts.map(item => item.evidenceSourceId), ...currentCommitments.map(item => item.promiseSourceId),
      ]),
      recentCustomerIds.length ? tx.getAll(...recentCustomerIds.map(id => db.collection("messages").doc(id))) : [],
    ]);
    const latestCustomerRequest = currentHandoffQuestion(packet, sources);
    const requestSource = latestCustomerRequest && sources.get(latestCustomerRequest.sourceId);
    const customerMessage = latestCustomerRequest && requestSource
      ? messageReference(latestCustomerRequest.messageId, requestSource.messageCreatedAt, requestSource.messageUpdatedAt) : null;
    const newerThan = requestSource?.messageCreatedAt ?? chatDoc.createTime;
    const update = newerThan ? recentCustomerMessages.map(row => customerUpdate(row, chatDoc, newerThan)).find(Boolean) ?? null : null;
    const recentMessages = quotes.flatMap(quote => {
      const source = sources.get(quote.sourceId);
      return source?.kind === quote.kind && source.referenceId === quote.messageId && source.text
        ? [{ ...quote, text: source.text.slice(0, 1200) }] : [];
    });
    const handoff = { ...packet, latestCustomerRequest, customerMessage, customerUpdate: update,
      recentMessages, reason: currentHandoffReason(packet, latestCustomerRequest),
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
    return { state, handoff, chatLeadId, inboxHandoff: null };
  }, { readOnly: true });
}
