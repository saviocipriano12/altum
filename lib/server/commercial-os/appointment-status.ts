import "server-only";
import type { DocumentReference, DocumentSnapshot, Firestore, Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commerceSnapshotDigest } from "@/lib/server/commerce/event-identity";
import { appointmentDateIso } from "@/lib/server/crm/appointment-mutation";
import { appointmentTimeZone } from "./appointment-wall-time";
import { indirectAgreementDetail } from "./case-history";
import { readScopedCaseStatusRequest, validCaseStatusId, type CaseStatusRequest } from "./case-status-request";
import { formatAppointmentSlot, offerFulfillmentConfirmationDigest as digest } from "./offer-fulfillment-confirmation";
import type { OperatingPlanVersion } from "./operating-plan";

const subject = "(?:(?:a|o) )?(?:(?:minha|meu|nossa|nosso) )?(?:visita|reuniao|consulta|atendimento|agendamento|compromisso)";
const offerName = "(?: (?:de|do|da) ([^!?]{2,90}))?";
const appointmentQuestions = [
  new RegExp(`^(?:que horas(?: (?:e|ficou|vai ser|sera))?|qual (?:e )?(?:o horario|o dia|a data)|(?:pra|para) (?:que horario|quando) ficou(?: marcad[oa])?|quando (?:e|ficou|vai ser|sera)|qual (?:e )?o status|como (?:esta|ficou)) (?:d[oa] )?${subject}${offerName}$`, "u"),
  new RegExp(`^${subject}${offerName} (?:ainda esta (?:marcad[oa]|confirmad[oa])|esta (?:marcad[oa]|confirmad[oa])|foi (?:confirmad[oa]|cancelad[oa]|remarcad[oa]))$`, "u"),
];

function normalized(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()
    .replace(/[?!.]+$/u, "").replace(/\s+/gu, " ").trim();
}

function normalizedCustomerRequest(text: string) {
  return normalized(text).replace(/^(?:oi|ola|bom dia|boa tarde|boa noite)[,! ]+/, "")
    .replace(/[, ]+por favor$/u, "").trim();
}

export type AppointmentChangeKind = "reschedule" | "cancel";
export type AppointmentChangeTarget = { id: string; generation: string };

const changeRequestPrefix = "(?:(?:eu )?(?:quero|gostaria de|preciso|posso|pode|poderia|podemos|vamos|da para|tem como) )?";
const appointmentChangeRequest = new RegExp([
  "^", changeRequestPrefix,
  "(remarcar|reagendar|cancelar|desmarcar|mudar o horario d[oa]|alterar o horario d[oa]) ",
  subject, "(?: (?:de|do|da) ([^!?,]{2,90}?))?", "(?:(?: (?:para|pra) |, ).{2,160})?$",
].join(""), "u");
const contextualReschedule = new RegExp(`^${changeRequestPrefix}(?:remarcar|reagendar)(?: (?:para|pra) [^!?]{2,160})?$`, "u");
const contextualCancellation = new RegExp(`^${changeRequestPrefix}(?:cancelar|desmarcar)(?: entao)?$`, "u");

export function parseAppointmentChangeRequest(text: string): { kind: AppointmentChangeKind; offerName?: string } | null {
  if (text.length > 400) return null;
  const match = appointmentChangeRequest.exec(normalizedCustomerRequest(text));
  if (!match) return null;
  return { kind: /^(cancelar|desmarcar)$/u.test(match[1]) ? "cancel" : "reschedule",
    ...(match[2] ? { offerName: match[2] } : {}) };
}

export function parseContextualAppointmentChange(text: string): { kind: AppointmentChangeKind } | null {
  if (text.length > 250) return null;
  const request = normalizedCustomerRequest(text).replace(/^e /u, "");
  if (contextualReschedule.test(request)) return { kind: "reschedule" };
  return contextualCancellation.test(request) ? { kind: "cancel" } : null;
}

type AppointmentDetailKind = "address" | "meeting_link";
type AppointmentInquiry = { offerName?: string; detail?: AppointmentDetailKind };
const detailQuestions = {
  address: "(?:qual (?:e )?o (?:endereco|local)|onde (?:e|vai ser|sera|fica)|me (?:manda|envia) o endereco|pode (?:mandar|enviar) o endereco)",
  meeting_link: "(?:qual (?:e )?o link|cade o link|me (?:manda|envia) o link|(?:pode )?(?:manda[r]?|enviar) o link|como (?:eu )?entro)",
} satisfies Record<AppointmentDetailKind, string>;
const detailKinds = Object.keys(detailQuestions) as AppointmentDetailKind[];
const explicitDetail = detailKinds.map(kind => ({ kind, pattern: new RegExp(`^${detailQuestions[kind]} (?:n[oa] |d[oa] )?${subject}${offerName}$`, "u") }));
const contextualDetail = detailKinds.map(kind => ({ kind, pattern: new RegExp(`^${detailQuestions[kind]}$`, "u") }));

export function parseContextualAppointmentDetail(text: string): AppointmentDetailKind | "schedule" | null {
  if (text.length > 250) return null;
  const question = normalizedCustomerRequest(text).replace(/^e /u, "");
  if (indirectAgreementDetail(question) === "date") return "schedule";
  return contextualDetail.find(({ pattern }) => pattern.test(question))?.kind ?? null;
}

export function parseAppointmentStatusRequest(text: string): AppointmentInquiry | null {
  if (text.length > 250) return null;
  const question = normalizedCustomerRequest(text).replace(/^(?:(?:pode )?me lembra(?:r)?)[,: ]+/u, "");
  for (const { kind, pattern } of explicitDetail) {
    const match = pattern.exec(question);
    if (match) return { detail: kind, ...(match[1] ? { offerName: match[1] } : {}) };
  }
  for (const pattern of appointmentQuestions) {
    const match = pattern.exec(question);
    if (match) return match[1] ? { offerName: match[1] } : {};
  }
  return null;
}

export function appointmentStatusEnabled(plan: OperatingPlanVersion) {
  return plan.roles.some((role) => role.roleId === "scheduling" && role.assignees.length > 0) ||
    plan.offerSources?.some((source) => source.allowedNextSteps?.includes("appointment")) === true;
}

type AppointmentStatus = "scheduled" | "confirmed" | "canceled" | "completed" | "no_show";
const appointmentStatuses = new Set<AppointmentStatus>(["scheduled", "confirmed", "canceled", "completed", "no_show"]);
export type AppointmentStatusProof = {
  triggerSourceId: string;
  appointmentId: string;
  offerName: string;
  status: AppointmentStatus;
  slot: { startAt: string; endAt: string; timeZone: string } | null;
  authorityHash: string;
  scheduleAnchorSourceId?: string;
  detail?: { kind: AppointmentDetailKind; value: string | null; anchorSourceId?: string };
};

export function renderAppointmentStatus(proof: AppointmentStatusProof) {
  const subject = `o compromisso de ${proof.offerName}`;
  if (proof.status === "canceled") return `Na Agenda, ${subject} está cancelado. Se quiser combinar outro horário, me avise por aqui.`;
  if (proof.status === "completed") return `Na Agenda, ${subject} consta como concluído.`;
  if (proof.status === "no_show") return `Na Agenda, ${subject} consta como não realizado por falta de comparecimento. Se quiser remarcar, me avise por aqui.`;
  if (proof.detail?.value) {
    return proof.detail.kind === "address"
      ? `O endereço registrado para ${subject} é ${proof.detail.value}`
      : `Este é o link registrado para ${subject}:\n${proof.detail.value}`;
  }
  if (!proof.slot) throw new Error("missing_verified_appointment_slot");
  const status = proof.status === "confirmed" ? "confirmado" : "agendado";
  return `Na Agenda, ${subject} está ${status} para ${formatAppointmentSlot(proof.slot)}.`;
}

export function appointmentStatusPayloadHash(text: string, proof: AppointmentStatusProof) {
  return commerceSnapshotDigest([text, proof]);
}

const contextBoundaries = new Set(["customer_message", "assistant_message", "human_message", "automation_message", "owner_transferred", "specialist_result"]);

async function recentAppointmentAnchor(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: CaseStatusRequest, context: { triggerVersion: number; switchedAt: FirebaseFirestore.Timestamp | null; channelId: string;
    agentReturn: { transferId: string; caseVersion: number } | null }) {
  const events = await tx.get(caseRef.collection("events").where("version", "<", context.triggerVersion)
    .orderBy("version", "desc").limit(8));
  const event = events.docs.find((row) => {
    const kind = row.get("kind");
    const isAgentReturn = kind === "owner_transferred" && context.agentReturn &&
      row.get("version") === context.agentReturn.caseVersion && row.get("transferId") === context.agentReturn.transferId &&
      row.get("tenantId") === input.tenantId && row.get("caseId") === input.caseId && validCaseStatusId(row.get("actorId")) &&
      row.get("to.kind") === "agent" && row.get("from.kind") === "human";
    return contextBoundaries.has(kind) && !isAgentReturn;
  });
  if (!event || !["assistant_message", "human_message"].includes(event.get("kind")) ||
      event.get("requiresHumanReview") || event.get("lateProjection") ||
      (context.switchedAt && event.createTime.toMillis() <= context.switchedAt.toMillis()) ||
      event.get("tenantId") !== input.tenantId || event.get("caseId") !== input.caseId ||
      !validCaseStatusId(event.get("sourceId")) || !validCaseStatusId(event.get("referenceId"))) return null;
  const message = await tx.get(db.collection("messages").doc(event.get("referenceId")));
  const actionId = message.get("commercialActionId");
  if (message.get("tenantId") !== input.tenantId || message.get("chatId") !== input.chatId ||
      message.get("commercialCaseId") !== input.caseId || message.get("source") !== "commercial_os" ||
      message.get("sender") !== "agent" || message.get("channelId") !== context.channelId ||
      message.get("deletedAt") || message.get("deleted") === true || message.get("isDeleted") === true ||
      message.get("contentUnavailable") === true || message.get("isInternal") === true || message.get("internal") === true ||
      !validCaseStatusId(actionId) ||
      message.id !== digest(input.tenantId, input.caseId, actionId, "outbound") ||
      event.get("sourceId") !== "message:" + message.id) return null;
  const action = (await tx.get(caseRef.collection("actions").doc(digest(actionId)))).data();
  if (action?.tenantId !== input.tenantId || action.caseId !== input.caseId || action.actionId !== actionId ||
      action.kind !== "send_text" || !["accepted", "delivered"].includes(action.status) ||
      action.text !== message.get("text") || action.providerChannelId !== context.channelId || !action.providerReference ||
      action.providerReference !== message.get("metaMessageId")) return null;
  const confirmation = action.offerFulfillmentConfirmationProof;
  const appointmentId = action.appointmentStatusProof?.appointmentId ??
    (confirmation?.application?.kind === "appointment" ? confirmation.applicationRecordId : null);
  return validCaseStatusId(appointmentId) ? { appointmentId, sourceId: String(event.get("sourceId")) } : null;
}

function meetingLink(value: unknown) {
  if (typeof value !== "string" || value.length > 1200 || /[\s\p{Cc}\p{Cf}]/u.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    const publicHostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname) &&
      !/\.(localhost|local|internal|lan|home|test|invalid)$/i.test(url.hostname);
    return url.protocol === "https:" && publicHostname && !url.username && !url.password && !url.port ? url.href : null;
  } catch { return null; }
}

function appointmentDetail(kind: AppointmentDetailKind, data: FirebaseFirestore.DocumentData) {
  if (kind === "meeting_link") return meetingLink(data.meetingUrl);
  if (typeof data.location !== "string") return null;
  const address = data.location.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/gu, " ").trim();
  return address && address.length <= 240 ? address : null;
}

/** Read the Agenda record and its accepted fulfillment, even when old messages have left the conversation window. */
async function readVerifiedAppointment(tx: Transaction, db: Firestore, caseRef: DocumentReference, input: CaseStatusRequest,
  changeKind?: AppointmentChangeKind) {
  const scope = await readScopedCaseStatusRequest(tx, db, caseRef, input);
  if (!scope) return null;
  const change = changeKind ? parseAppointmentChangeRequest(scope.customerText) : null;
  const contextualChange = changeKind && !change ? parseContextualAppointmentChange(scope.customerText) : null;
  if (changeKind && (change ?? contextualChange)?.kind !== changeKind) return null;
  const direct = change ?? parseAppointmentStatusRequest(scope.customerText);
  const detail = direct || contextualChange ? null : parseContextualAppointmentDetail(scope.customerText);
  const anchor = detail || contextualChange ? await recentAppointmentAnchor(tx, db, caseRef, input, { triggerVersion: scope.triggerVersion,
    switchedAt: scope.switchedAt, channelId: scope.identity.channelId, agentReturn: scope.agentReturn }) : null;
  const request: AppointmentInquiry | null = direct ?? (anchor ? (detail && detail !== "schedule" ? { detail } : {}) : null);
  if (!request) return null;
  const { tenantId, caseId, chatId, triggerSourceId } = input;
  const { binding, identity, lead, chatDoc, contactId } = scope;
  const appointments = db.collection("appointments");
  const [rows, settings] = await Promise.all([
    anchor ? tx.get(appointments.doc(anchor.appointmentId)).then(row => row.exists ? [row] : [])
      : tx.get(appointments.where("tenantId", "==", tenantId).where("commercialCaseId", "==", caseId)
        .where("leadId", "==", binding.leadId).limit(request.offerName ? 13 : 2)).then(snapshot => snapshot.docs),
    tx.get(db.collection("tenant_settings").doc(tenantId)),
  ]);
  if (!rows.length || rows.length > (request.offerName ? 12 : 1)) return { request, entry: null };
  const timeZone = appointmentTimeZone(settings.get("timezone"));
  const matches = await Promise.all(rows.map(async (row: DocumentSnapshot) => {
    const appointment = row.data()!;
    const { commercialOsReviewId: reviewId, commercialTaskId: taskId, commercialOfferId: offerId, status } = appointment;
    if (appointment.tenantId !== tenantId || appointment.commercialCaseId !== caseId || appointment.leadId !== binding.leadId ||
        appointment.source !== "commercial_os" || ![reviewId, taskId, offerId].every(validCaseStatusId) ||
        !appointmentStatuses.has(status) || !lead.createTime || !chatDoc.createTime || !row.createTime ||
        !appointment.sourceLeadGeneration?.isEqual?.(lead.createTime)) return null;
    const [reviewDoc, taskDoc] = await tx.getAll(db.collection("commercial_os_fulfillment_reviews_v1").doc(reviewId),
      caseRef.collection("tasks").doc(digest(taskId)));
    const review = reviewDoc.data(), task = taskDoc.data();
    if (review?.tenantId !== tenantId || review.caseId !== caseId || review.chatId !== chatId || review.leadId !== binding.leadId ||
        review.reviewId !== reviewId || review.taskId !== taskId || review.status !== "applied" || review.fulfillmentKind !== "appointment" ||
        review.offerId !== offerId || review.sourceHash !== appointment.commercialOfferSourceHash ||
        review.application?.appointmentId !== row.id || !reviewDoc.createTime ||
        !appointment.commercialOsReviewGeneration?.isEqual?.(reviewDoc.createTime) ||
        task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== taskId || task.taskKind !== "offer_appointment" ||
        task.status !== "completed" || task.fulfillmentReviewStatus !== "applied" ||
        task.fulfillmentApplication?.appointmentId !== row.id || task.result?.offerName !== review.offerName) return null;
    const name = typeof review.offerName === "string"
      ? review.offerName.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 90) : "";
    if (!name || (request.offerName && normalized(name) !== request.offerName)) return null;
    const active = status === "scheduled" || status === "confirmed";
    const startAt = appointmentDateIso(appointment.startAt), endAt = appointmentDateIso(appointment.endAt);
    if (active && (!timeZone || !startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt))) return null;
    const slot = active && startAt && endAt && timeZone ? { startAt, endAt, timeZone } : null;
    const authorityHash = commerceSnapshotDigest([chatId, chatDoc.createTime.seconds, chatDoc.createTime.nanoseconds, identity.channelId,
      chatDoc.get("channelPhoneNumberId") || "", identity.phone, contactId, binding.generation, reviewId, taskId,
      row.createTime.seconds, row.createTime.nanoseconds, appointment.commercialAppointmentScheduleVersion ?? null]);
    const proof: AppointmentStatusProof = { triggerSourceId, appointmentId: row.id, offerName: name, status, slot, authorityHash,
      ...(anchor && detail === "schedule" ? { scheduleAnchorSourceId: anchor.sourceId } : {}) };
    if (request.detail) {
      const value = active && slot && Date.parse(slot.endAt) > Date.now() ? appointmentDetail(request.detail, appointment) : null;
      proof.detail = { kind: request.detail, value, ...(anchor ? { anchorSourceId: anchor.sourceId } : {}) };
    }
    const target: AppointmentChangeTarget = { id: row.id, generation: `${row.createTime.seconds}:${row.createTime.nanoseconds}` };
    return { proof, target };
  }));
  const proven = matches.filter((item) => item !== null);
  const entry = proven.length === 1 ? proven[0] : null;
  if (entry?.proof.slot && entry.proof.detail && !entry.proof.detail.value) return { request, entry: null };
  return { request, entry };
}

export async function findAppointmentStatus(input: CaseStatusRequest, db: Firestore = adminDb) {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  return db.runTransaction(async (tx) => {
    const result = await readVerifiedAppointment(tx, db, caseRef, input);
    return result ? { request: result.request, proof: result.entry?.proof ?? null } : null;
  }, { readOnly: true });
}

export async function findAppointmentChangeTarget(input: CaseStatusRequest & { kind: AppointmentChangeKind }, db: Firestore = adminDb) {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  return db.runTransaction(async (tx) => (await readVerifiedAppointment(tx, db, caseRef, input, input.kind))?.entry?.target ?? null,
    { readOnly: true });
}

export async function verifyAppointmentStatusReply(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: Omit<CaseStatusRequest, "triggerSourceId"> & { proof: AppointmentStatusProof; text?: string }) {
  const current = (await readVerifiedAppointment(tx, db, caseRef, { ...input, triggerSourceId: input.proof.triggerSourceId }))?.entry?.proof;
  if (!current || commerceSnapshotDigest(current) !== commerceSnapshotDigest(input.proof) ||
      input.text !== renderAppointmentStatus(current)) throw new Error("stale_appointment_status_reply");
}
