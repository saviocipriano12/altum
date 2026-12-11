import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { hasWhatsAppOptOut, readTimestampMs } from "@/lib/server/whatsapp-compliance";

type Row = Record<string, unknown>;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";

export class ContactOptOutError extends Error {
  constructor() { super("CONTACT_OPT_OUT: contato revogou o consentimento; envio automatico cancelado."); }
}

/** This is customer consent, not an exception to human control or an opt-in.
 * A transaction caller tracks these reads before recording a provider attempt.
 * Already accepted external requests cannot be recalled by a local transaction. */
export async function assertAutomaticContactConsent(job: Row, transaction?: Transaction, acceptedAt?: unknown) {
  const ecommerce = job.ecommerceAuthority as { automatic?: boolean } | undefined;
  const automatic = job.origin === "ai" || job.origin === "automation" || job.kind === "campaign_delivery" || ecommerce?.automatic === true || job.scheduledFollowUpId !== undefined;
  if (!automatic || job.kind === "handoff_alert" || job.kind === "social_reply") return;
  const tenantId = clean(job.tenantId), chatId = clean(job.chatId);
  if (!tenantId || !chatId) throw new Error("Falha de integridade: envio automatico sem empresa/conversa.");
  const chatRef = adminDb.collection("chats").doc(chatId);
  const chat = transaction ? await transaction.get(chatRef) : await chatRef.get();
  const row = chat.data();
  if (!chat.exists || row?.tenantId !== tenantId) throw new Error("Falha de integridade: conversa automatica fora do tenant.");
  // These flags already encode contact policy. Never use aiPaused as consent:
  // human takeover and its explicitly authorized ack have a separate contract.
  if (hasWhatsAppOptOut(row)) throw new ContactOptOutError();
  const leadId = clean(row.leadId);
  const leadRef = leadId ? adminDb.collection("leads").doc(leadId) : null;
  const lead = leadRef ? (transaction ? await transaction.get(leadRef) : await leadRef.get()) : null;
  if (lead?.exists && lead.data()?.tenantId !== tenantId) throw new Error("Falha de integridade: contato automatico fora do tenant.");
  if (lead?.exists && hasWhatsAppOptOut(lead.data() || {})) throw new ContactOptOutError();
  const cutoff = Math.max(readTimestampMs(row.optOutAt) || 0, readTimestampMs(lead?.data()?.optOutAt) || 0);
  if (!cutoff) return;
  const queuedAt = readTimestampMs(acceptedAt ?? job.createdAt);
  if (queuedAt !== null && queuedAt <= cutoff) throw new ContactOptOutError();
  // A later retry/queue must not resurrect an AI answer for a pre-opt-out turn.
  const sourceId = clean(job.aiSourceMessageId);
  if (sourceId) {
    const ref = adminDb.collection("messages").doc(sourceId);
    const source = transaction ? await transaction.get(ref) : await ref.get();
    if (!source.exists || source.data()?.tenantId !== tenantId || source.data()?.chatId !== chatId) throw new Error("Falha de integridade: origem automatica fora do tenant.");
    const sourceAt = readTimestampMs(source.createTime);
    if (sourceAt === null || sourceAt <= cutoff) throw new ContactOptOutError();
  }
}
