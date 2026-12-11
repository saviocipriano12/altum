import { createHash } from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isConversationMessageId } from "@/lib/conversation-source-link";
import { validMeetingUrl } from "@/lib/assisted-meeting-context";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { appointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";
import { normalizeAppointmentNoticeProof, sameAppointmentNoticeProof } from "@/lib/appointment-notice-proof";
import { assertAssignedCommercialRecordAccess, assertChatCommercialAccess } from "@/lib/server/commercial-access";
import { appointmentTimeZone } from "@/lib/server/commercial-os/appointment-wall-time";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { TenantAccessError } from "@/lib/server/tenant";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { appointmentCustomerReview, readAppointmentCustomerEvidence } from "./appointment-customer-evidence";
import { appointmentDateIso } from "./appointment-mutation";
import { isCurrentAiBookingConfirmation } from "./ai-appointment-confirmation";
import { isCurrentAiAppointmentStatus } from "./ai-appointment-status";
import { observationSnapshotVersion } from "./observation-receipt-identity";

export class AppointmentNoticeChanged extends Error {
  readonly code = "APPOINTMENT_NOTICE_CHANGED";
  constructor() { super("A reunião ou as mensagens mudaram. Confira a conversa e prepare o aviso atualizado."); }
}

type NoticeInput = { tenantId: string; chatId: string; appointmentId: string; userId: string };

async function readAppointmentNotice(tx: Transaction, input: NoticeInput) {
  const { tenantId, chatId, appointmentId, userId } = input;
  const membership = await assertTransactionalTenantAuthority(tx, {tenantId, userId, capability: "respond_inbox", module: "inbox"});
  await assertTenantModule(tenantId, "crm", tx);
  const appointment = await tx.get(adminDb.collection("appointments").doc(appointmentId));
  const data = appointment.data(), leadId = commercialRecordId(data?.leadId);
  const noticeKind = data && appointmentCustomerNoticeKind(data);
  if (!data || data.tenantId !== tenantId || data.sourceChatId !== chatId || !noticeKind || !leadId) return null;
  assertAssignedCommercialRecordAccess(membership, userId, data);

  const [lead, settings, context] = await Promise.all([
    tx.get(adminDb.collection("leads").doc(leadId)),
    tx.get(adminDb.collection("tenant_settings").doc(tenantId)),
    readAppointmentCustomerEvidence(tx, appointment, {tenantId, leadId}),
    assertChatCommercialAccess({tenantId, userId, chatId, membership, transaction: tx}),
  ]);
  if (!context || lead.get("tenantId") !== tenantId || lead.get("deletedAt") ||
    !data.sourceLeadGeneration?.isEqual?.(lead.createTime)) return null;
  assertAssignedCommercialRecordAccess(membership, userId, lead.data()!);

  const startAt = appointmentDateIso(data.startAt), endAt = appointmentDateIso(data.endAt);
  const timeZone = appointmentTimeZone(settings.get("timezone"));
  if (!startAt || !endAt || !timeZone || endAt <= startAt ||
    noticeKind !== "cancellation" && startAt <= new Date().toISOString()) return null;

  const start = new Date(startAt);
  const date = new Intl.DateTimeFormat("pt-BR", {timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric"}).format(start);
  const time = new Intl.DateTimeFormat("pt-BR", {timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset"}).format(start);
  const location = typeof data.location === "string" ? data.location.replace(/\s+/gu, " ").trim().slice(0, 180) : "";
  const link = typeof data.meetingUrl === "string" ? validMeetingUrl(data.meetingUrl) : null;
  const opening = noticeKind === "cancellation" ? `Olá! Sua reunião de ${date}, às ${time}, foi cancelada.`
    : noticeKind === "reschedule" ? `Olá! Sua reunião foi remarcada para ${date}, às ${time}.`
      : `Olá! Sua reunião ficou confirmada para ${date}, às ${time}.`;
  const draft = noticeKind === "cancellation" ? opening + "\nSe quiser combinar outro horário, me avise por aqui."
    : [opening, location ? "Local: " + location : "", link ? "Link da reunião: " + link : "",
      "Se precisar ajustar o horário, me avise por aqui."].filter(Boolean).join("\n");
  const chatData = context.chat.data()!;
  const destination = [chatData.channel, chatData.channelId, chatData.channelPhoneNumberId, chatData.channelExternalAccountId,
    chatData.contactPhone, chatData.contactExternalId];
  const revision = createHash("sha256").update(JSON.stringify([tenantId, chatId, appointmentId, userId,
    observationSnapshotVersion(context.chat.createTime), observationSnapshotVersion(appointment.updateTime),
    startAt, endAt, destination, draft, context.evidence])).digest("hex");
  return { draft, noticeKind, proof: {appointmentId, revision}, review: appointmentCustomerReview(appointment, input, context) };
}

export async function prepareAppointmentNotice(input: NoticeInput & { reviewedCustomerRevision: string | null }) {
  const current = await adminDb.runTransaction(tx => readAppointmentNotice(tx, input), {readOnly: true});
  if (!current) return null;
  if (current.review && current.review.revision !== input.reviewedCustomerRevision) return {customerReview: current.review, noticeKind: current.noticeKind};
  return { draft: current.draft, proof: current.proof, noticeKind: current.noticeKind };
}

export async function assertAppointmentNoticeAuthority(job: Record<string, unknown>, tx?: Transaction) {
  if (job.appointmentNoticeProof === undefined) return;
  const proof = normalizeAppointmentNoticeProof(job.appointmentNoticeProof);
  const tenantId = commercialRecordId(job.tenantId), chatId = commercialRecordId(job.chatId), userId = commercialRecordId(job.actorId);
  if (!proof || !tenantId || !chatId || !userId || job.kind !== "text") throw new AppointmentNoticeChanged();
  if (job.origin === "ai" && userId === "altum_ai" && isConversationMessageId(job.aiSourceMessageId)) {
    const sourceMessageId = job.aiSourceMessageId;
    const verify = proof.kind === "status" ? isCurrentAiAppointmentStatus : isCurrentAiBookingConfirmation;
    const check = (transaction: Transaction) => verify(transaction, {tenantId, chatId, sourceMessageId, proof, text: job.text});
    if (!(tx ? await check(tx) : await adminDb.runTransaction(check, {readOnly: true}))) throw new AppointmentNoticeChanged();
    return;
  }
  if (job.origin || proof.kind) throw new AppointmentNoticeChanged();
  const read = (transaction: Transaction) => readAppointmentNotice(transaction, {tenantId, chatId, userId, appointmentId: proof.appointmentId});
  try {
    const current = tx ? await read(tx) : await adminDb.runTransaction(read, {readOnly: true});
    if (!sameAppointmentNoticeProof(proof, current?.proof)) throw new AppointmentNoticeChanged();
  } catch (error) {
    if (error instanceof TenantAccessError) throw new AppointmentNoticeChanged();
    throw error;
  }
}
