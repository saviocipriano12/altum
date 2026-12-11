import { createHash } from "node:crypto";
import type { InboxHandoffSource } from "@/lib/inbox-handoff-context";
export const observationSnapshotVersion = (value?: { seconds: number; nanoseconds: number } | null) => value ? `${value.seconds}:${value.nanoseconds}` : "";

export function conversationMessageReference(messageId: string, created?: FirebaseFirestore.Timestamp,
  updated?: FirebaseFirestore.Timestamp): InboxHandoffSource | null {
  if (!created) return null;
  return { messageId, generation: `${String(created.seconds).padStart(12, "0")}:${String(created.nanoseconds).padStart(9, "0")}`,
    revision: observationSnapshotVersion(updated) || null };
}
export function commercialObservationReceiptIdentity(input: {
  tenantId: string; chatId: string; leadId: string; messageId: string;
  messageGeneration: string; chatGeneration: string; leadGeneration: string;
  contactId: string | null; contactGeneration: string; sourceRevision: string; selectionId?: string;
}) {
  const context = ["crm-observation-v2", input.tenantId, input.chatId, input.leadId, input.messageId,
    input.messageGeneration, input.chatGeneration, input.leadGeneration, input.contactId, input.contactGeneration,
    ...(input.selectionId ? [input.selectionId] : [])];
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const key = hash(context);
  return { receiptId: `crmobs2_${key}`, logId: `crm_observer_${key}`, eventId: `crm_observer_${hash([...context, input.sourceRevision])}` };
}
