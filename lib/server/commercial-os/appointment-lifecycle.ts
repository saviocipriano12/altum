import { FieldValue, type DocumentSnapshot, type Firestore, type Transaction } from "firebase-admin/firestore";
import { appointmentTimeZone } from "./appointment-wall-time";
import { fulfillmentNoticeJobId, offerFulfillmentConfirmationDigest as digest, renderOfferFulfillmentConfirmation,
  type AppointmentNoticeChange, type OfferFulfillmentConfirmationProof } from "./offer-fulfillment-confirmation";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";

export type AppointmentLifecycleEvent = {
  status: "scheduled" | "canceled" | "completed" | "no_show" | "draft";
  version: number;
  startAt: string | null;
  endAt: string | null;
};

const statuses = new Set(["scheduled", "canceled", "completed", "no_show", "draft"]);

export function normalizeAppointmentLifecycleEvent(value: unknown): AppointmentLifecycleEvent | undefined {
  if (!value || typeof value !== "object") return;
  const data = value as AppointmentLifecycleEvent;
  if (!statuses.has(data.status) || !Number.isSafeInteger(data.version) || data.version < 1) return;
  const date = (input: unknown) => typeof input === "string" && Number.isFinite(Date.parse(input)) ? input : null;
  return { status: data.status, version: data.version, startAt: date(data.startAt), endAt: date(data.endAt) };
}

export const appointmentLifecycleSourceId = (appointmentId: string, version: number) =>
  `appointment:${appointmentId}:${version}`;

const appointmentStatus = (value: unknown) => value === "confirmed" ? "scheduled" : value;
const identifier = (value: unknown): value is string => typeof value === "string" && /^[^/\s]{1,240}$/.test(value);

/** Writes the case event and notice in the same transaction as the Agenda change. */
export async function recordCommercialAppointmentChange(tx: Transaction, db: Firestore, input: {
  appointment: DocumentSnapshot;
  tenantId: string;
  editorId: string;
  version: number;
  status: unknown;
  startAt: string | null;
  endAt: string | null;
}): Promise<boolean> {
  const { appointment, tenantId, editorId, version, startAt, endAt } = input;
  const current = appointment.data();
  const status = appointmentStatus(input.status);
  if (current?.source !== "commercial_os" || current.tenantId !== tenantId ||
      !statuses.has(String(status)) || !Number.isSafeInteger(version) || version < 2 ||
      (appointmentStatus(current.status) === status &&
        (status !== "scheduled" || current.startAt === startAt && current.endAt === endAt))) return false;
  const { commercialCaseId: caseId, commercialTaskId: taskId, commercialOsReviewId: reviewId,
    commercialOfferId: offerId, commercialOfferSourceHash: sourceHash, leadId } = current;
  if (![caseId, taskId, reviewId, offerId, leadId].every(identifier)) return false;
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const [caseDoc, reviewDoc, taskDoc, headDoc, settingsDoc] = await tx.getAll(caseRef,
    db.collection("commercial_os_fulfillment_reviews_v1").doc(reviewId), caseRef.collection("tasks").doc(digest(taskId)),
    operatingPlanRefs(db, tenantId).headRef, db.collection("tenant_settings").doc(tenantId));
  const review = reviewDoc.data(), state = caseDoc.data(), task = taskDoc.data(), head = headDoc.data();
  if (review?.tenantId !== tenantId || review.caseId !== caseId || review.taskId !== taskId || review.leadId !== leadId ||
      review.reviewId !== reviewId || review.fulfillmentKind !== "appointment" || review.status !== "applied" ||
      review.offerId !== offerId || review.sourceHash !== sourceHash || review.application?.appointmentId !== appointment.id ||
      !reviewDoc.createTime || !current.commercialOsReviewGeneration?.isEqual?.(reviewDoc.createTime) ||
      task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== taskId || task.status !== "completed" ||
      task.fulfillmentReviewStatus !== "applied" || task.fulfillmentApplication?.appointmentId !== appointment.id ||
      state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
      state.primaryChatId !== review.chatId || !identifier(review.chatId) || !Number.isSafeInteger(state.version)) return false;

  const previousVersion = current.commercialAppointmentScheduleVersion;
  const previousJobId = fulfillmentNoticeJobId(tenantId, caseId, taskId,
    Number.isSafeInteger(previousVersion) ? previousVersion : undefined);
  const [chatDoc, previousJob] = await tx.getAll(db.collection("chats").doc(review.chatId),
    db.collection("commercial_os_fulfillment_notice_jobs_v1").doc(previousJobId));
  const chat = chatDoc.data();
  const timeZone = appointmentTimeZone(settingsDoc.get("timezone"));
  const noticeKind = status === "canceled" && appointmentStatus(current.status) !== "canceled" ? "canceled"
    : status === "scheduled" ? "rescheduled" : null;
  const sourceId = appointmentLifecycleSourceId(appointment.id, version);
  const caseVersion = state.version + 1, now = FieldValue.serverTimestamp();
  const event = normalizeAppointmentLifecycleEvent({ status, version, startAt, endAt })!;
  const hasSlot = startAt && endAt && timeZone;
  const noticeJobId = noticeKind && hasSlot ? fulfillmentNoticeJobId(tenantId, caseId, taskId, version) : null;
  const destination = { phone: String(chat?.contactPhone || "").replace(/\D/g, ""),
    channelId: identifier(chat?.channelId) ? chat.channelId : "" };
  const canQueue = state.owner?.kind === "human" && state.owner.id === editorId &&
    chat?.tenantId === tenantId && chat.leadId === leadId && chat.channel === "whatsapp" && chat.isGroup !== true &&
    /^\d{10,15}$/.test(destination.phone) && Boolean(destination.channelId) &&
    head?.tenantId === tenantId && identifier(head.activeVersionId) && Number.isSafeInteger(head.revision);
  tx.create(caseRef.collection("events").doc(digest(sourceId)), { tenantId, caseId, sourceId, kind: "system_event",
    referenceId: appointment.id, version: caseVersion, appointmentChange: event, actorId: editorId,
    noticeJobId, createdAt: now });
  tx.update(caseRef, { version: caseVersion, updatedAt: now,
    ...(noticeJobId ? commercialWorkflowPatch({ state: canQueue ? "executing" : "awaiting_human",
      caseVersion, sourceKind: "event", sourceId: noticeJobId }) : {}) });
  const previous = previousJob.data();
  if (previous?.tenantId === tenantId && previous.caseId === caseId && previous.taskId === taskId &&
      previous.reviewId === reviewId && ["pending", "retry", "awaiting_approval"].includes(previous.status)) {
    tx.update(previousJob.ref, { status: "superseded", lastResult: "appointment_notice_superseded", updatedAt: now });
  }
  if (!noticeKind || !noticeJobId || !startAt || !endAt || !timeZone) return true;
  const change: AppointmentNoticeChange = { kind: noticeKind, version, destination };
  const proof: OfferFulfillmentConfirmationProof = {
    source: "offer_fulfillment_application", fulfillmentKind: "appointment",
    taskId, reviewId, offerId, offerName: review.offerName, sourceHash, applicationRecordId: appointment.id,
    applicationHash: digest("appointment_change", tenantId, appointment.id, change.kind, version, startAt, endAt, timeZone),
    appointmentChange: change, application: { kind: "appointment", startAt, endAt, timeZone },
  };
  tx.create(db.collection("commercial_os_fulfillment_notice_jobs_v1").doc(noticeJobId), {
    commercialFulfillmentNoticeJobSchema: 1, tenantId, caseId, taskId, reviewId, jobId: noticeJobId,
    chatId: review.chatId, leadId, reviewerId: editorId, fulfillmentKind: "appointment",
    offerId, sourceHash, proof, text: renderOfferFulfillmentConfirmation(proof),
    status: canQueue ? "pending" : "needs_attention", attempts: 0,
    ...(!canQueue ? { lastResult: "appointment_notice_sender_or_destination_changed" } : {}),
    planVersionId: head?.activeVersionId || review.planVersionId, planRevision: head?.revision || review.planRevision,
    createdAt: now, updatedAt: now,
  });
  return true;
}
