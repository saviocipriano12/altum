import "server-only";
import {createHash} from "node:crypto";
import {FieldValue, Timestamp, type DocumentSnapshot, type Transaction} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {matchesAiAppointmentHours} from "@/lib/ai-appointment-hours";
import {type CustomerAppointmentPreference} from "@/lib/appointment-preference";
import {appointmentRequestHourQuestion, isAppointmentBookingPrompt} from "@/lib/appointment-request";
import {normalizeAppointmentNoticeProof, type AppointmentNoticeProof} from "@/lib/appointment-notice-proof";
import {resolveCommercialAssigneeId} from "@/lib/commercial-record-access";
import {isConversationMessageId} from "@/lib/conversation-source-link";
import {assertAssignedCommercialRecordAccess} from "@/lib/server/commercial-access";
import {TenantAccessError} from "@/lib/server/tenant";
import {assertTransactionalTenantAuthority} from "@/lib/server/tenant-operation-authority";
import {normalizeTenantAiOperatingProfile} from "@/lib/server/ai/operating-layer";
import {aiConversationTextIdentity} from "@/lib/server/ai/text-delivery";
import {getChatStateDocId} from "@/lib/server/chat-state-identity";
import {readAppointmentCustomerEvidence} from "./appointment-customer-evidence";
import {AppointmentChangeError, prepareAppointmentReservation, runAppointmentTransaction} from "./appointment-mutation";
import {prepareAutomaticGoogleCalendarUpdate} from "./google-calendar-appointment";
import {GoogleCalendarError, googleCalendarConnectionRef, queryGoogleCalendarAvailability, withGoogleCalendarAccess} from "./google-calendar";
import {matchesConversationCommercialFence, type ConversationCommercialFence} from "./conversation-commercial-context";
import {observationSnapshotVersion} from "./observation-receipt-identity";

export type AiBookingReceipt = {
  text: string; proof: AppointmentNoticeProof; sourceMessageId: string; version: number; evidence: string; startAt: string; endAt: string; destination: string;
};
type AiBookingAttempt = {confirmation: AiBookingReceipt | null; slotOccupied: boolean};
const needsReview: AiBookingAttempt = {confirmation: null, slotOccupied: false};
type Slot = Pick<CustomerAppointmentPreference, "startAt" | "endAt" | "timeZone">;
const availabilityLifetime = 30_000;

function bookingDestination(chat: DocumentSnapshot) {
  return createHash("sha256").update(JSON.stringify([chat.createTime?.seconds, chat.createTime?.nanoseconds,
    chat.get("channel"), chat.get("channelId"), chat.get("channelPhoneNumberId"), chat.get("channelExternalAccountId"),
    chat.get("contactPhone"), chat.get("contactExternalId")])).digest("hex");
}

export function readAiBookingReceipt(appointment: DocumentSnapshot, sourceMessageId: string): AiBookingReceipt | null {
  const receipt = appointment.get("aiConfirmation") as Partial<AiBookingReceipt> | undefined;
  const proof = normalizeAppointmentNoticeProof(receipt?.proof);
  if (!receipt || !proof || proof.appointmentId !== appointment.id || appointment.get("status") !== "confirmed"
      || receipt.sourceMessageId !== sourceMessageId || receipt.version !== appointment.get("version")
      || typeof receipt.text !== "string" || !receipt.text || typeof receipt.evidence !== "string" || typeof receipt.destination !== "string"
      || typeof receipt.startAt !== "string" || typeof receipt.endAt !== "string"
      || receipt.startAt !== appointment.get("startAt") || receipt.endAt !== appointment.get("endAt")) return null;
  return {text: receipt.text, proof, sourceMessageId, version: receipt.version!, evidence: receipt.evidence, startAt: receipt.startAt, endAt: receipt.endAt, destination: receipt.destination};
}

async function verifyGoogleAvailability(tenantId: string, slot: Slot) {
  const configured = await googleCalendarConnectionRef(tenantId).get();
  const key = configured.get("aiBookingKey");
  if (typeof key !== "string" || !key || !configured.get("calendar.id")) return null;
  try {
    const {current, accessToken} = await withGoogleCalendarAccess(undefined, tenantId);
    if (current.aiBookingKey !== key || !current.calendar?.id || !current.revision) return null;
    const result = await queryGoogleCalendarAvailability(accessToken, current.calendar.id, slot.startAt, slot.endAt);
    return result === "free" || result === "busy"
      ? {result, key, revision: current.revision, calendarId: current.calendar.id, checkedAt: Date.now()}
      : null;
  } catch (error) {
    if (!(error instanceof GoogleCalendarError)) console.warn("AI appointment calendar verification failed");
    return null;
  }
}

function confirmationText(slot: Slot) {
  const start = new Date(slot.startAt);
  const date = new Intl.DateTimeFormat("pt-BR", {timeZone: slot.timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric"}).format(start);
  const time = new Intl.DateTimeFormat("pt-BR", {timeZone: slot.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset"}).format(start);
  return "Sua reunião ficou confirmada para " + date + ", às " + time + ". Se precisar ajustar o horário, me avise por aqui.";
}

async function readAiBookingEvidence(tx: Transaction, appointment: DocumentSnapshot, input: {tenantId: string; leadId: string; sourceMessageId: string}) {
  const evidence = await readAppointmentCustomerEvidence(tx, appointment, input);
  if (!evidence || evidence.source.get("type") !== "text") return null;
  const update = appointment.get("customerRequestUpdate");
  if (!update) return evidence.source.id === input.sourceMessageId && !evidence.newer.length ? evidence : null;

  const latest = evidence.newer[0];
  const replyTime = latest?.get("createdAt");
  const sourceMessageId = appointment.get("aiBookingPromptSourceMessageId");
  if (update.kind !== "preference" || update.messageId !== input.sourceMessageId || latest?.id !== update.messageId ||
      latest.get("type") !== "text" || latest.get("deletedAt") || !(replyTime instanceof Timestamp) ||
      evidence.newer.slice(1).some(row => row.get("createdAt")?.toMillis?.() >= replyTime.toMillis()) ||
      update.messageRevision !== observationSnapshotVersion(latest.updateTime) ||
      !isConversationMessageId(sourceMessageId)) return null;

  const chatId = evidence.chat.id;
  const identity = aiConversationTextIdentity({tenantId: input.tenantId, chatId, sourceMessageId, slot: "primary"});
  const [prompt, job] = await tx.getAll(adminDb.collection("messages").doc(identity.messageId),
    adminDb.collection("chat_outbound_jobs").doc(identity.jobId));
  const completedAt = job.get("completedAt");
  if (job.get("tenantId") !== input.tenantId || job.get("chatId") !== chatId || job.get("origin") !== "ai" ||
      job.get("aiSourceMessageId") !== sourceMessageId || job.get("status") !== "completed" || job.get("messageId") !== identity.messageId ||
      !(completedAt instanceof Timestamp) || completedAt.toMillis() > replyTime.toMillis() ||
      prompt.get("tenantId") !== input.tenantId || prompt.get("chatId") !== chatId || prompt.get("senderId") !== "altum_ai" ||
      prompt.get("aiGenerated") !== true || prompt.get("deletedAt") || !["sent", "delivered", "read"].includes(prompt.get("deliveryStatus")) ||
      !isAppointmentBookingPrompt(prompt.get("text")) || job.get("text") !== prompt.get("text")) return null;
  if (update.daySourceMessageId) {
    const dateSource = evidence.newer[1] ?? evidence.source;
    if (prompt.get("text") !== appointmentRequestHourQuestion || dateSource.id !== sourceMessageId ||
        dateSource.id !== update.daySourceMessageId || dateSource.get("deletedAt") ||
        update.daySourceRevision !== observationSnapshotVersion(dateSource.updateTime)) return null;
  }
  return evidence;
}

export async function confirmCustomerAppointmentWithAi(input: {
  fence: ConversationCommercialFence; initialChat: DocumentSnapshot; appointmentId: string; preference: CustomerAppointmentPreference;
}): Promise<AiBookingAttempt> {
  const {fence, initialChat, appointmentId, preference} = input;
  if (preference.sourceMessageId !== fence.messageId || preference.conflict || Date.parse(preference.startAt) <= Date.now()) return needsReview;
  const settingsRef = adminDb.collection("tenant_settings").doc(fence.tenantId);
  const settingsBefore = (await settingsRef.get()).data();
  if (!settingsBefore || !matchesAiAppointmentHours(preference, settingsBefore)) return needsReview;
  const availability = await verifyGoogleAvailability(fence.tenantId, preference);
  if (!availability) return needsReview;
  const destination = bookingDestination(initialChat);
  try {
    const result = await runAppointmentTransaction(async tx => {
      if (!await matchesConversationCommercialFence(tx, fence)) return null;
      const [appointment, settings, connection, lead, state] = await tx.getAll(
        adminDb.collection("appointments").doc(appointmentId), settingsRef, googleCalendarConnectionRef(fence.tenantId),
        adminDb.collection("leads").doc(fence.leadId), adminDb.collection("chat_state").doc(getChatStateDocId(fence.tenantId, fence.chatId)),
      );
      const data = appointment.data(), hours = settings.data();
      if (!data || data.tenantId !== fence.tenantId || data.leadId !== fence.leadId || data.sourceChatId !== fence.chatId ||
          data.requestedByCustomer !== true || data.source !== "altum_agent_v2") return null;
      const previous = readAiBookingReceipt(appointment, fence.messageId);
      if (previous) return previous;
      if (data.status !== "draft" || data.startAt || data.endAt ||
          data.customerAppointmentPreference?.sourceMessageId !== fence.messageId ||
          data.customerAppointmentPreference?.startAt !== preference.startAt || data.customerAppointmentPreference?.endAt !== preference.endAt ||
          data.customerAppointmentPreference?.timeZone !== preference.timeZone || !hours || !matchesAiAppointmentHours(preference, hours) ||
          hours.ai?.enabled === false || hours.ai?.responsePaused === true ||
          normalizeTenantAiOperatingProfile(hours.ai?.operatingProfile).autonomyMode === "copilot" ||
          state.get("aiEnabled") === false || state.get("humanOwnerUserId") || state.get("pausedUntil")?.toMillis?.() > Date.now() ||
          connection.get("aiBookingKey") !== availability.key || connection.get("revision") !== availability.revision ||
          connection.get("calendar.id") !== availability.calendarId || Date.now() - availability.checkedAt > availabilityLifetime ||
          Date.parse(preference.startAt) <= Date.now()) return null;

      const owner = typeof data.ownerUserId === "string" ? data.ownerUserId : "";
      if (!/^[^/\s]{1,180}$/.test(owner) || !lead.exists || lead.get("tenantId") !== fence.tenantId ||
          resolveCommercialAssigneeId(lead.data()!) !== owner) return null;
      const operator = await assertTransactionalTenantAuthority(tx, {
        tenantId: fence.tenantId, userId: owner, capability: "edit_leads", module: "crm",
      });
      assertAssignedCommercialRecordAccess(operator, owner, lead.data()!);
      const evidence = await readAiBookingEvidence(tx, appointment, {tenantId: fence.tenantId, leadId: fence.leadId, sourceMessageId: fence.messageId});
      if (!evidence || bookingDestination(evidence.chat) !== destination) return null;

      const reviewId = data.reviewActionId;
      if (typeof reviewId !== "string" || !/^agent_review_[a-f0-9]{64}$/.test(reviewId)) return null;
      const review = await tx.get(adminDb.collection("commercial_agent_actions").doc(reviewId));
      if (review.get("tenantId") !== fence.tenantId || review.get("leadId") !== fence.leadId || review.get("referenceId") !== appointmentId ||
          review.get("sourceMessageId") !== (data.reviewOriginMessageId || data.sourceMessageId) || review.get("status") !== "pending_approval") return null;

      const appointments = await tx.get(adminDb.collection("appointments").where("tenantId", "==", fence.tenantId).where("leadId", "==", fence.leadId));
      if (appointments.docs.some(row => row.id !== appointmentId && ["scheduled", "confirmed"].includes(row.get("status") || "scheduled") &&
          Date.parse(row.get("endAt") || row.get("startAt") || "") > Date.now())) return null;
      if (availability.result === "busy") return "occupied" as const;

      const next = {status: "confirmed", startAt: preference.startAt, endAt: preference.endAt};
      const aiBookingCalendarKey = createHash("sha256").update(JSON.stringify([fence.tenantId, availability.calendarId])).digest("hex");
      const reserve = await prepareAppointmentReservation(tx, {...next, tenantId: fence.tenantId, appointmentId,
        leadId: fence.leadId, ownerUserId: owner, aiBookingCalendarKey});
      const publication = await prepareAutomaticGoogleCalendarUpdate(tx, appointment, {...data, ...next}, owner);
      const version = Number(data.version || 0) + 1;
      const text = confirmationText(preference);
      const revision = createHash("sha256").update(JSON.stringify([appointment.ref.path, version, evidence.evidence,
        fence.messageId, next.startAt, next.endAt, text])).digest("hex");
      const receipt: AiBookingReceipt = {text, version, proof: {appointmentId, revision}, sourceMessageId: fence.messageId, evidence: evidence.evidence,
        startAt: next.startAt, endAt: next.endAt, destination};
      const now = FieldValue.serverTimestamp();
      tx.update(appointment.ref, {...next, version, aiConfirmation: receipt, aiBookingCalendarKey, approvedBy: "ai_sales_agent",
        requiresCustomerConfirmation: false, reviewedCustomerEvidence: evidence.evidence, updatedAt: now, updatedBy: "ai_sales_agent"});
      tx.update(review.ref, {status: "approved", reviewNote: "Horário confirmado pela IA conforme a disponibilidade consultada.",
        reviewedBy: "ai_sales_agent", reviewedAt: now, updatedAt: now});
      tx.create(lead.ref.collection("events").doc("appointment_ai_confirmed_" + appointmentId), {
        tenantId: fence.tenantId, appointmentId, sourceMessageId: fence.messageId, type: "appointment_updated",
        title: "Reunião confirmada pela IA", detail: text, actorId: "ai_sales_agent", actorName: "Assistente Cyprian", createdAt: now,
      });
      reserve();
      publication();
      return receipt;
    });
    return result === "occupied" ? {confirmation: null, slotOccupied: true} : {confirmation: result, slotOccupied: false};
  } catch (error) {
    if (error instanceof AppointmentChangeError) return {confirmation: null, slotOccupied: error.code === "appointment_conflict"};
    if (error instanceof TenantAccessError) return needsReview;
    throw error;
  }
}

export async function isCurrentAiBookingConfirmation(tx: Transaction, input: {
  tenantId: string; chatId: string; sourceMessageId: string; proof: AppointmentNoticeProof; text: unknown;
}) {
  const appointment = await tx.get(adminDb.collection("appointments").doc(input.proof.appointmentId));
  const data = appointment.data(), leadId = data?.leadId;
  if (!data || data.tenantId !== input.tenantId || data.sourceChatId !== input.chatId ||
      data.approvedBy !== "ai_sales_agent" || typeof leadId !== "string" || Date.parse(data.startAt || "") <= Date.now()) return false;
  const receipt = readAiBookingReceipt(appointment, input.sourceMessageId);
  if (!receipt || receipt.proof.revision !== input.proof.revision || receipt.text !== input.text) return false;
  const evidence = await readAiBookingEvidence(tx, appointment, {tenantId: input.tenantId, leadId, sourceMessageId: input.sourceMessageId});
  return evidence?.evidence === receipt.evidence && bookingDestination(evidence.chat) === receipt.destination;
}
