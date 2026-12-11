import "server-only";

import { Timestamp, type DocumentSnapshot, type Firestore, type Transaction } from "firebase-admin/firestore";
import { appointmentDateIso, appointmentTimeZone } from "@/lib/appointment-clock";
import { appointmentHandoffKind, appointmentHandoffReasons, type InboxAppointmentRequest } from "@/lib/inbox-handoff-context";
import { formatAppointmentSlot } from "@/lib/server/commercial-os/offer-fulfillment-confirmation";
import { canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import type { TenantMembership } from "@/lib/server/tenant";
import type { ConversationCommercialFence } from "./conversation-commercial-context";
import { observationSnapshotVersion } from "./observation-receipt-identity";

const activeStatuses = new Set(["scheduled", "confirmed"]);

export async function prepareAppointmentHandoffTask(tx: Transaction, db: Firestore, fence: ConversationCommercialFence, reasonCode: string) {
  const kind = appointmentHandoffKind(reasonCode);
  if (!kind) return null;
  const candidates = await tx.get(db.collection("appointments").where("tenantId", "==", fence.tenantId)
    .where("leadId", "==", fence.leadId).where("sourceChatId", "==", fence.chatId).limit(25));
  const now = Date.now();
  const matches = candidates.size < 25 ? candidates.docs.filter(row => {
    const generation = row.get("sourceLeadGeneration");
    const start = appointmentDateIso(row.get("startAt")), end = appointmentDateIso(row.get("endAt"));
    return row.createTime.valueOf() >= fence.chatGeneration.valueOf() && generation instanceof Timestamp &&
      generation.isEqual(fence.leadGeneration) && activeStatuses.has(row.get("status")) &&
      start && end && start < end && Date.parse(start) > now;
  }) : [];
  const selected = matches.length === 1 ? matches[0] : null;
  return {
    kind, sourceMessageRevision: observationSnapshotVersion(fence.messageVersion),
    target: selected ? { id: selected.id, generation: observationSnapshotVersion(selected.createTime) } : null,
  };
}

const statusLabels: Record<string, string> = {
  scheduled: "Agendado", confirmed: "Confirmado", canceled: "Cancelado", completed: "Realizado", no_show: "Não realizado",
};

export async function readAppointmentHandoff(tx: Transaction, db: Firestore, input: {
  tenantId: string; chat: DocumentSnapshot; source: DocumentSnapshot; reason: unknown; membership: TenantMembership;
  userId: string; canReadCrm: boolean;
}): Promise<InboxAppointmentRequest | null> {
  const { tenantId, chat, source, reason, membership, userId, canReadCrm } = input;
  const kind = appointmentHandoffKind(reason);
  const leadId = chat.get("leadId");
  if (!kind || !canReadCrm || typeof leadId !== "string" || !leadId || leadId.includes("/")) return null;

  const [lead, tasks] = await Promise.all([
    tx.get(db.collection("leads").doc(leadId)),
    tx.get(db.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId)
      .where("sourceChatId", "==", chat.id).where("sourceMessageId", "==", source.id).where("reasonCode", "==", appointmentHandoffReasons[kind]).limit(2)),
  ]);
  const leadData = lead.data(), task = tasks.size === 1 ? tasks.docs[0] : null;
  const generation = task?.get("sourceLeadGeneration");
  const binding = task?.get("appointmentRequest");
  if (!leadData || leadData.tenantId !== tenantId || leadData.deletedAt || leadData.archivedAt ||
      !canAccessAssignedCommercialRecord(membership, userId, leadData) ||
      !lead.createTime || !(generation instanceof Timestamp) || !generation.isEqual(lead.createTime) ||
      task?.get("source") !== "ai_sales_agent" || task?.get("type") !== "handoff" || binding?.kind !== kind ||
      binding.sourceMessageRevision !== observationSnapshotVersion(source.updateTime)) return null;

  const target = binding.target;
  if (typeof target?.id !== "string" || !/^[^/\s]{1,180}$/.test(target.id)) return { kind, appointment: null };
  const [appointment, settings] = await Promise.all([
    tx.get(db.collection("appointments").doc(target.id)),
    tx.get(db.collection("tenant_settings").doc(tenantId)),
  ]);
  const row = appointment.data(), appointmentLead = row?.sourceLeadGeneration;
  if (!row || !appointment.createTime || observationSnapshotVersion(appointment.createTime) !== target.generation ||
      row.tenantId !== tenantId || row.leadId !== leadId || row.sourceChatId !== chat.id ||
      !(appointmentLead instanceof Timestamp) || !appointmentLead.isEqual(lead.createTime) ||
      !canAccessAssignedCommercialRecord(membership, userId, row)) return { kind, appointment: null };

  const status = typeof row.status === "string" && Object.hasOwn(statusLabels, row.status) ? row.status : "";
  const startAt = appointmentDateIso(row.startAt), endAt = appointmentDateIso(row.endAt);
  const timeZone = appointmentTimeZone(settings.get("timezone"));
  const schedule = activeStatuses.has(status) && startAt && endAt && startAt < endAt && timeZone
    ? formatAppointmentSlot({ startAt, endAt, timeZone }) : null;
  return { kind, appointment: {
    id: appointment.id, leadId, title: typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 180) : "Compromisso",
    statusLabel: statusLabels[status] || null, schedule,
  } };
}
