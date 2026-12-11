import {createHash} from "node:crypto";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {matchesConversationCommercialFence, type ConversationCommercialFence} from "./conversation-commercial-context";
import {AgentCommercialContextChanged} from "./agent-commercial-task";
import {prepareConversationCommercialAction} from "@/lib/server/commercial-agent-actions";
import {prepareNeutralDraftOutcome} from "@/lib/server/ai/learning-outcomes";
import {normalizeTenantAiOperatingProfile} from "@/lib/server/ai/operating-layer";
import {aiConversationTextIdentity} from "@/lib/server/ai/text-delivery";
import {getChatStateDocId} from "@/lib/server/chat-state-identity";
import {assertChatStateScope} from "@/lib/chat-state-scope";
import {hasTenantModule, normalizeTenantEntitlements} from "@/lib/tenant-entitlements";
import {observationSnapshotVersion} from "./observation-receipt-identity";
import type {PendingAppointmentChange} from "@/lib/appointment-request";
import {combineAppointmentDayAndHour, readAppointmentDayOnly, readAppointmentHourOnly, readExplicitAppointmentPreference, type CustomerAppointmentPreference} from "@/lib/appointment-preference";
import {appointmentTimeZone} from "@/lib/appointment-clock";
import {readAiBookingReceipt} from "./ai-appointment-confirmation";
import {hasAppointmentConflict} from "./appointment-availability";
import {isConversationMessageId} from "@/lib/conversation-source-link";
import {resolveCommercialAgentDeadlines} from "@/lib/commercial-agent-action";

export type ConversationDraftInput = {
  tenantId: string; leadId: string; conversationFence?: ConversationCommercialFence;
  kind: "proposal" | "appointment"; title: string; summary: string | null;
  slot?: {startAt: string; endAt: string};
  requestedByCustomer?: true;
};

async function readCustomerAppointmentMessage(tx: FirebaseFirestore.Transaction, fence: ConversationCommercialFence, summary: string | null) {
  const [chatState, settings, entitlements, message] = await tx.getAll(
    adminDb.collection("chat_state").doc(getChatStateDocId(fence.tenantId, fence.chatId)),
    adminDb.collection("tenant_settings").doc(fence.tenantId),
    adminDb.collection("tenant_entitlements").doc(fence.tenantId),
    adminDb.collection("messages").doc(fence.messageId),
  );
  assertChatStateScope(chatState.data(), fence.tenantId, fence.chatId);
  const state = chatState.data(), ai = settings.get("ai");
  const text = message.get("text") || message.get("message") || message.get("body") || message.get("content") || message.get("caption");
  if (!settings.exists || ai?.enabled === false || ai?.responsePaused === true ||
    normalizeTenantAiOperatingProfile(ai?.operatingProfile).autonomyMode === "copilot" || state?.aiEnabled === false ||
    state?.humanOwnerUserId || state?.pausedUntil?.toMillis?.() > Date.now() || message.get("deletedAt") ||
    message.get("sender") !== "client" || message.get("type") !== "text" ||
    typeof text !== "string" || text.replace(/\s+/g, " ").trim().slice(0, 1400) !== summary ||
    (entitlements.exists && !hasTenantModule(normalizeTenantEntitlements(fence.tenantId, entitlements.data()), "crm"))) {
    throw new AgentCommercialContextChanged();
  }
  const born = message.createTime!;
  return {message, timeZone: settings.get("timezone"), sourceMessageGeneration: `${String(born.seconds).padStart(12, "0")}:${String(born.nanoseconds).padStart(9, "0")}`,
    sourceMessageRevision: observationSnapshotVersion(message.updateTime)};
}

async function checkedCustomerPreference(tx: FirebaseFirestore.Transaction, fence: ConversationCommercialFence,
  appointmentId: string, owner: unknown, slot: ReturnType<typeof readExplicitAppointmentPreference>): Promise<CustomerAppointmentPreference | null> {
  const checkedAt = new Date().toISOString();
  if (!slot || slot.startAt <= checkedAt) return null;
  const conflict = await hasAppointmentConflict(tx, adminDb, {
    tenantId: fence.tenantId, leadId: fence.leadId, appointmentId,
    ownerUserId: typeof owner === "string" && owner ? owner : null, ...slot,
  });
  return {...slot, checkedAt, conflict, sourceMessageId: fence.messageId};
}

const appointmentChangeReceipt = (fence: ConversationCommercialFence) => adminDb.collection("leads").doc(fence.leadId)
  .collection("events").doc("appointment_request_change_" + createHash("sha256")
    .update(JSON.stringify([fence.tenantId, fence.chatId, observationSnapshotVersion(fence.chatGeneration), fence.messageId])).digest("hex"));

function conversationAppointments(fence: ConversationCommercialFence) {
  return adminDb.collection("appointments").where("tenantId", "==", fence.tenantId).where("leadId", "==", fence.leadId)
    .where("status", "in", ["draft", "canceled", "scheduled", "confirmed"])
    .where("sourceChatId", "==", fence.chatId).where("requestedByCustomer", "==", true);
}

function expiredAppointmentRequest(appointment: FirebaseFirestore.DocumentSnapshot) {
  return appointment.get("status") === "canceled" && appointment.get("cancelReason") === "ai_suggestion_expired" &&
    appointment.get("canceledByCustomer") !== true;
}

function singlePendingAppointment(rows: FirebaseFirestore.QuerySnapshot, fence: ConversationCommercialFence) {
  const matching = rows.docs.filter(row => row.get("source") === "altum_agent_v2" &&
    row.get("sourceLeadGeneration")?.isEqual?.(fence.leadGeneration));
  const now = Date.now();
  if (matching.some(row => ["scheduled", "confirmed"].includes(row.get("status")) &&
    Date.parse(row.get("endAt") || row.get("startAt")) >= now)) return null;
  const undated = matching.filter(row => !row.get("startAt") && !row.get("endAt"));
  const drafts = undated.filter(row => row.get("status") === "draft");
  const candidates = drafts.length ? drafts : undated.filter(expiredAppointmentRequest);
  return candidates.length === 1 ? candidates[0] : null;
}

export async function findPendingCustomerAppointment(fence: ConversationCommercialFence) {
  const [receipt, drafts] = await Promise.all([appointmentChangeReceipt(fence).get(), conversationAppointments(fence).get()]);
  if (receipt.exists) {
    const referenceId = receipt.get("referenceId");
    return isConversationMessageId(referenceId) && receipt.get("tenantId") === fence.tenantId &&
      observationSnapshotVersion(fence.messageVersion) === receipt.get("sourceMessageRevision") ? referenceId : null;
  }
  return singlePendingAppointment(drafts, fence)?.id ?? null;
}

/** A customer's newer preference changes the draft and its review, without reserving a slot. */
export async function changePendingCustomerAppointment(fence: ConversationCommercialFence, appointmentId: string,
  kind: PendingAppointmentChange, summary: string, previousPrompt?: {id: string; askedForHour: boolean}) {
  return adminDb.runTransaction(async tx => {
    if (!await matchesConversationCommercialFence(tx, fence)) throw new AgentCommercialContextChanged();
    const {message, timeZone, sourceMessageGeneration, sourceMessageRevision} = await readCustomerAppointmentMessage(tx, fence, summary);
    const receiptRef = appointmentChangeReceipt(fence);
    const appointmentRef = adminDb.collection("appointments").doc(appointmentId);
    const [receipt, appointment] = await tx.getAll(receiptRef, appointmentRef);
    const occurred = message.get("createdAt");
    if (!(occurred instanceof Timestamp)) throw new AgentCommercialContextChanged();
    const requestedDay = kind === "preference" ? readAppointmentDayOnly(summary, occurred.toMillis(), timeZone) : null;
    if (receipt.exists) {
      if (receipt.get("tenantId") !== fence.tenantId || receipt.get("referenceId") !== appointmentId ||
        receipt.get("sourceMessageRevision") !== sourceMessageRevision || receipt.get("changeKind") !== kind ||
        appointment.get("customerRequestUpdate.messageId") !== fence.messageId) throw new AgentCommercialContextChanged();
      const confirmation = kind === "preference" ? readAiBookingReceipt(appointment, fence.messageId) : null;
      if (!confirmation && appointment.get("status") !== (kind === "cancel" ? "canceled" : "draft")) throw new AgentCommercialContextChanged();
      return {confirmation, preference: (appointment.get("customerAppointmentPreference") as CustomerAppointmentPreference | undefined) ?? null,
        canAutoConfirm: Boolean(appointment.get("aiBookingPromptSourceMessageId")), requestedDay};
    }
    const originalId = appointment.get("sourceMessageId"), reviewId = appointment.get("reviewActionId");
    if (!isConversationMessageId(originalId) ||
      typeof reviewId !== "string" || !/^agent_review_[a-f0-9]{64}$/.test(reviewId)) throw new AgentCommercialContextChanged();
    const [original, review] = await tx.getAll(adminDb.collection("messages").doc(originalId), adminDb.collection("commercial_agent_actions").doc(reviewId));
    const [drafts, newer] = await Promise.all([tx.get(conversationAppointments(fence)),
      tx.get(adminDb.collection("messages").where("tenantId", "==", fence.tenantId).where("chatId", "==", fence.chatId)
        .where("sender", "==", "client").where("createdAt", ">", occurred).orderBy("createdAt", "desc").limit(1))]);
    const originalTime = original.get("createdAt"), previousTime = appointment.get("customerRequestUpdate.occurredAt") ?? originalTime;
    const expired = expiredAppointmentRequest(appointment);
    if (singlePendingAppointment(drafts, fence)?.id !== appointmentId || !newer.empty || !(previousTime instanceof Timestamp) ||
      occurred.toMillis() <= previousTime.toMillis() || original.get("tenantId") !== fence.tenantId || original.get("chatId") !== fence.chatId ||
      original.get("sender") !== "client" || original.get("deletedAt") ||
      observationSnapshotVersion(original.updateTime) !== appointment.get("sourceMessageRevision") ||
      (expired ? review.get("status") !== "expired" || review.get("expirationReason") !== "approval_window_elapsed" : review.get("status") !== "pending_approval") ||
      review.get("tenantId") !== fence.tenantId || review.get("leadId") !== fence.leadId || review.get("type") !== "review_appointment" ||
      review.get("referenceCollection") !== "appointments" || review.get("referenceId") !== appointmentId ||
      review.get("sourceMessageId") !== (appointment.get("reviewOriginMessageId") || originalId)) throw new AgentCommercialContextChanged();
    const previousRequest = appointment.get("customerRequestUpdate.messageId") || originalId;
    const followsAppointmentPrompt = isConversationMessageId(previousRequest) && previousPrompt &&
      aiConversationTextIdentity({tenantId: fence.tenantId, chatId: fence.chatId, sourceMessageId: previousRequest, slot: "primary"}).messageId === previousPrompt.id;
    let slot = kind === "preference" ? readExplicitAppointmentPreference(summary, occurred.toMillis(), timeZone) : null;
    let dayEvidence: {daySourceMessageId: string; daySourceRevision: string} | undefined;
    if (!slot && kind === "preference" && followsAppointmentPrompt && previousPrompt.askedForHour && readAppointmentHourOnly(summary)) {
      const prior = previousRequest === originalId ? original : await tx.get(adminDb.collection("messages").doc(previousRequest));
      const priorRevision = observationSnapshotVersion(prior.updateTime);
      const expectedRevision = prior.id === originalId ? appointment.get("sourceMessageRevision") : appointment.get("customerRequestUpdate.messageRevision");
      const day = appointment.get("customerAppointmentDay");
      if (prior.get("tenantId") === fence.tenantId && prior.get("chatId") === fence.chatId && prior.get("sender") === "client" &&
          prior.get("type") === "text" && !prior.get("deletedAt") && prior.get("createdAt")?.isEqual?.(previousTime) &&
          priorRevision && priorRevision === expectedRevision && typeof day?.date === "string" && day.timeZone === appointmentTimeZone(timeZone)) {
        slot = combineAppointmentDayAndHour(day.date, summary, occurred.toMillis(), timeZone);
        if (slot) dayEvidence = {daySourceMessageId: prior.id, daySourceRevision: priorRevision};
      }
    }
    const customerAppointmentPreference = await checkedCustomerPreference(tx, fence, appointmentId, appointment.get("ownerUserId"), slot);
    const canAutoConfirm = Boolean(customerAppointmentPreference && followsAppointmentPrompt);
    const now = FieldValue.serverTimestamp();
    const cancel = kind === "cancel";
    const renewed = expired && !cancel ? await prepareConversationCommercialAction(tx, {
      tenantId: fence.tenantId, leadId: fence.leadId, chatId: fence.chatId, conversationFence: fence,
      type: "review_appointment", title: "Revisar pedido de reunião atualizado", detail: summary,
      referenceCollection: "appointments", referenceId: appointmentId, dedupeKey: `appointment:${appointmentId}:renewal`,
      payload: {requiresCustomerConfirmation: true},
    }) : null;
    tx.update(appointmentRef, {customerAppointmentPreference: customerAppointmentPreference ?? FieldValue.delete(),
      customerAppointmentDay: requestedDay ?? FieldValue.delete(), customerRequestUpdate: {kind, text: summary, messageId: fence.messageId,
      messageGeneration: sourceMessageGeneration, messageRevision: sourceMessageRevision, occurredAt: occurred, ...dayEvidence},
      aiBookingPromptSourceMessageId: canAutoConfirm ? previousRequest : FieldValue.delete(),
      ...(cancel ? {status: "canceled", canceledByCustomer: true, cancelReason: "customer_request_withdrawn"} : {}),
      ...(renewed ? {status: "draft", cancelReason: FieldValue.delete(), reviewActionId: renewed.result.id, reviewOriginMessageId: fence.messageId} : {}),
      version: FieldValue.increment(1), updatedAt: now});
    if (!expired) tx.update(review.ref, cancel ? {status: "rejected", reviewNote: "O cliente retirou o pedido de reunião.",
      reviewedBy: "ai_sales_agent", reviewedAt: now, updatedAt: now} : {detail: summary, updatedAt: now,
      ...resolveCommercialAgentDeadlines("review_appointment", new Date()), escalationLevel: 0});
    renewed?.write();
    tx.create(receiptRef, {tenantId: fence.tenantId, type: cancel ? "ai_appointment_request_withdrawn" : "ai_appointment_request_updated",
      title: cancel ? "Cliente retirou o pedido de reunião" : "Cliente alterou o pedido de reunião", changeKind: kind,
      referenceId: appointmentId, referenceCollection: "appointments", evidenceMessageId: fence.messageId, sourceMessageRevision,
      sourceChatId: fence.chatId, actorId: "ai_sales_agent", actorName: "AI Sales Agent", createdAt: now});
    return {confirmation: null, preference: customerAppointmentPreference, canAutoConfirm, requestedDay};
  });
}

/** A stable draft, its review, audit and neutral outcome share one source/commit. */
export async function createConversationCommercialDraft(input: ConversationDraftInput) {
  return (await persistConversationCommercialDraft(input)).id;
}

export async function prepareCustomerAppointmentRequest(input: Omit<ConversationDraftInput, "kind" | "requestedByCustomer" | "slot">) {
  return persistConversationCommercialDraft({...input, kind: "appointment", requestedByCustomer: true});
}

async function persistConversationCommercialDraft(input: ConversationDraftInput) {
  const fence = input.conversationFence;
  if (!fence || fence.tenantId !== input.tenantId || fence.leadId !== input.leadId) throw new AgentCommercialContextChanged();
  if (input.slot && (!Number.isFinite(Date.parse(input.slot.startAt)) || !Number.isFinite(Date.parse(input.slot.endAt)) || Date.parse(input.slot.endAt) <= Date.parse(input.slot.startAt))) throw new Error("CRM_DRAFT_SLOT_INVALID");
  const generation = (stamp: FirebaseFirestore.Timestamp) => [stamp.seconds, stamp.nanoseconds];
  const id = `agent_draft_${createHash("sha256").update(JSON.stringify([input.tenantId, input.leadId, generation(fence.leadGeneration), fence.chatId, generation(fence.chatGeneration), fence.messageId, input.kind])).digest("hex")}`;
  const collection = input.kind === "proposal" ? "orcamentos" : "appointments";
  const ref = adminDb.collection(collection).doc(id), leadRef = adminDb.collection("leads").doc(input.leadId);
  const eventRef = leadRef.collection("events").doc(`draft_created_${id}`);
  return adminDb.runTransaction(async tx => {
    if (!await matchesConversationCommercialFence(tx, fence)) throw new AgentCommercialContextChanged();
    let requestSource: Awaited<ReturnType<typeof readCustomerAppointmentMessage>> | null = null;
    if (input.requestedByCustomer) {
      if (input.kind !== "appointment" || input.slot) throw new Error("CRM_CUSTOMER_REQUEST_DRAFT_INVALID");
      requestSource = await readCustomerAppointmentMessage(tx, fence, input.summary);
    }
    const occurred = requestSource?.message.get("createdAt");
    const requestedDay = input.summary && occurred instanceof Timestamp
      ? readAppointmentDayOnly(input.summary, occurred.toMillis(), requestSource?.timeZone) : null;
    const saved = await tx.get(ref), lead = (await tx.get(leadRef)).data()!, receipt = await tx.get(eventRef);
    if (saved.exists) {
      if (saved.data()?.tenantId !== input.tenantId || saved.data()?.leadId !== input.leadId || saved.data()?.sourceMessageId !== fence.messageId || !saved.data()?.sourceLeadGeneration?.isEqual(fence.leadGeneration)) throw new Error("CRM_AGENT_DRAFT_IDENTITY_CONFLICT");
      if (requestSource) {
        const confirmation = readAiBookingReceipt(saved, fence.messageId);
        if (confirmation && saved.get("sourceMessageRevision") === requestSource.sourceMessageRevision) return {id, confirmation, customerAppointmentPreference: null, requestedDay};
        const acceptedReviewId = saved.get("reviewActionId");
        if (saved.get("requestedByCustomer") !== true || saved.get("status") !== "draft" ||
          saved.get("sourceMessageRevision") !== requestSource.sourceMessageRevision ||
          typeof acceptedReviewId !== "string" || !/^agent_review_[a-f0-9]{64}$/.test(acceptedReviewId)) throw new AgentCommercialContextChanged();
        const review = await tx.get(adminDb.collection("commercial_agent_actions").doc(acceptedReviewId));
        if (review.get("status") !== "pending_approval" || review.get("tenantId") !== input.tenantId ||
          review.get("referenceId") !== id || review.get("sourceMessageId") !== fence.messageId) throw new AgentCommercialContextChanged();
      }
      return {id, confirmation: null, customerAppointmentPreference: (saved.get("customerAppointmentPreference") as CustomerAppointmentPreference | undefined) ?? null, requestedDay};
    }
    if (receipt.exists) {
      if (receipt.data()?.tenantId !== input.tenantId || receipt.data()?.referenceId !== id || receipt.data()?.referenceCollection !== collection) throw new Error("CRM_AGENT_DRAFT_RECEIPT_CONFLICT");
      // An accepted draft was subsequently removed; reprocessing is not restore.
      throw new AgentCommercialContextChanged();
    }
    const ownerId = lead.assignedTo || lead.ownerId || lead.ownerUserId || null, ownerName = lead.ownerName || lead.owner || null;
    const leadName = lead.nome || lead.name || null, leadCompany = lead.empresa || lead.company || null;
    const slot = input.summary && occurred instanceof Timestamp
      ? readExplicitAppointmentPreference(input.summary, occurred.toMillis(), requestSource?.timeZone) : null;
    const customerAppointmentPreference = await checkedCustomerPreference(tx, fence, id, ownerId, slot);
    const action = await prepareConversationCommercialAction(tx, {
      tenantId: input.tenantId, leadId: input.leadId, chatId: fence.chatId, conversationFence: fence,
      type: input.kind === "proposal" ? "review_proposal" : "review_appointment",
      title: input.kind === "proposal" ? "Revisar proposta preparada pela IA" :
        requestSource ? "Revisar pedido de reunião" : "Confirmar horário sugerido pela IA",
      detail: input.summary, referenceCollection: collection, referenceId: id,
      dedupeKey: `${input.kind}:${id}`, payload: {requiresCustomerConfirmation: input.kind === "appointment"},
    }, {collection, id});
    const writeOutcome = await prepareNeutralDraftOutcome(tx, {tenantId: input.tenantId, leadId: input.leadId,
      referenceId: id, type: input.kind, sourceMessageId: fence.messageId, sourceLeadGeneration: fence.leadGeneration});
    const common = {tenantId: input.tenantId, leadId: input.leadId, leadName, leadCompany,
      source: "altum_agent_v2", sourceChatId: fence.chatId, sourceMessageId: fence.messageId, sourceLeadGeneration: fence.leadGeneration,
      createdBy: "ai_sales_agent", createdByName: "AI Sales Agent", version: 1, reviewActionId: action.result.id,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()};
    tx.create(ref, input.kind === "proposal" ? {...common, clientId: input.tenantId, clientName: "Cliente ALTUM",
      titulo: input.title, tipo: "Proposta consultiva", status: "Rascunho", valorTotal: null, validade: null,
      resumo: input.summary, ownerId, owner: ownerName} : {...common, title: leadName ? `Reunião com ${leadName}` : input.title, type: "reuniao", status: "draft",
      startAt: input.slot?.startAt || null, endAt: input.slot?.endAt || null, slotSource: input.slot ? "provided_for_review" : null, requiresCustomerConfirmation: true,
      location: null, meetingUrl: null, notes: input.summary, ownerUserId: ownerId, ownerName,
      ...(requestSource ? {requestedByCustomer: true, sourceMessageGeneration: requestSource.sourceMessageGeneration,
        sourceMessageRevision: requestSource.sourceMessageRevision} : {}),
      ...(requestedDay ? {customerAppointmentDay: requestedDay} : {}),
      ...(customerAppointmentPreference ? {customerAppointmentPreference} : {})});
    action.write(); writeOutcome();
    tx.create(eventRef, {
      tenantId: input.tenantId, type: input.kind === "proposal" ? "ai_proposal_draft_prepared" : "ai_appointment_draft_prepared",
      title: input.kind === "proposal" ? "Rascunho de proposta preparado" : "Sugestão de agenda preparada",
      referenceId: id, referenceCollection: collection, evidenceMessageId: fence.messageId, sourceChatId: fence.chatId,
      actorId: "ai_sales_agent", actorName: "AI Sales Agent", createdAt: FieldValue.serverTimestamp(),
    });
    return {id, confirmation: null, customerAppointmentPreference, requestedDay};
  });
}
