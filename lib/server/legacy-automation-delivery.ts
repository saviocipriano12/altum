import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertAutomationOperationalAuthority } from "@/lib/server/automation-operational-authority";
import { normalizeAutomationDoc } from "@/lib/server/automations";
import { normalizeOutboundText } from "@/lib/server/chat-outbound-payload";
import { InboundAutomationPreparingError } from "@/lib/server/automation-inbound-execution";

type Row = Record<string, unknown>;
const valid = (v: unknown): v is string => typeof v === "string" && !!v && v === v.trim() && v.length <= 500 && !v.includes("/");
const time = (v: unknown) => v instanceof Date ? v.getTime() : v && typeof v === "object" && "toMillis" in v && typeof v.toMillis === "function" ? v.toMillis() : 0;
const equal = (a: unknown, b: unknown) => !!a && typeof a === "object" && "isEqual" in a && typeof a.isEqual === "function" && !!b && a.isEqual(b);
export class LegacyAutomationDeliveryError extends Error {
  constructor() { super("Falha de integridade: fonte/plano da automacao legada revogado ou sem prova; revisar envio."); }
}

export async function prepareLegacyAutomationDelivery(input: {
  tenantId: string; chatId: string; automationId: string; text: string;
  kind: "waiting_reply" | "scheduled"; actionIndex?: number; waitingSinceMs?: number;
  scheduledJobId?: string; schedulerClaimToken?: string;
}) {
  if (![input.tenantId, input.chatId, input.automationId].every(valid)) throw new LegacyAutomationDeliveryError();
  await assertAutomationOperationalAuthority(input.tenantId);
  const [config, chat] = await adminDb.getAll(adminDb.collection("automations").doc(input.automationId), adminDb.collection("chats").doc(input.chatId));
  const current = config.data(), conversation = chat.data();
  if (!current || current.tenantId !== input.tenantId || current.enabled === false || current.status === "paused" || !config.updateTime ||
      !conversation || conversation.tenantId !== input.tenantId || !chat.createTime || !valid(conversation.leadId)) throw new LegacyAutomationDeliveryError();
  const plan = normalizeAutomationDoc(input.automationId, current);
  const actions = [...plan.actions].sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));
  const text = normalizeOutboundText(input.text);
  const lead = await adminDb.collection("leads").doc(conversation.leadId).get();
  if (!lead.exists || lead.data()?.tenantId !== input.tenantId || !lead.createTime) throw new LegacyAutomationDeliveryError();
  const proof: Row = { legacyAutomationProtocol: 1, legacyAutomationConfigVersion: config.updateTime,
    legacyAutomationChatGeneration: chat.createTime, legacyAutomationLeadId: lead.id, legacyAutomationLeadGeneration: lead.createTime };
  if (input.kind === "waiting_reply") {
    if (plan.trigger !== "waiting_for_reply" || !Number.isSafeInteger(input.waitingSinceMs) || !Number.isSafeInteger(input.actionIndex) ||
        Number(input.actionIndex) < 0 || time(conversation.lastClientMessageAt) !== input.waitingSinceMs ||
        time(conversation.lastAgentMessageAt) >= Number(input.waitingSinceMs) || actions[input.actionIndex!]?.type !== "send_message" ||
        normalizeOutboundText(actions[input.actionIndex!]?.text || "") !== text) throw new LegacyAutomationDeliveryError();
  } else {
    if (!valid(input.scheduledJobId) || !valid(input.schedulerClaimToken)) throw new LegacyAutomationDeliveryError();
    const scheduled = await adminDb.collection("jobs").doc(input.scheduledJobId).get(), row = scheduled.data();
    if (!row || row.type !== "automation_scheduled_action" || row.tenantId !== input.tenantId || row.chatId !== input.chatId ||
        row.leadId !== lead.id || row.automationId !== input.automationId || row.status !== "processing" || row.claimToken !== input.schedulerClaimToken ||
        row.legacyScheduleProtocol !== 1 || !equal(row.legacyScheduleConfigVersion, config.updateTime) ||
        time(row.leaseUntil) <= Date.now() || time(row.executeAfter) > Date.now() || row.action?.type !== "send_message" ||
        normalizeOutboundText(row.action?.text || "") !== text || !scheduled.createTime ||
        !actions.some(action => action.type === "send_message" && normalizeOutboundText(action.text || "") === text)) throw new LegacyAutomationDeliveryError();
    proof.legacyAutomationScheduleGeneration = scheduled.createTime;
  }
  return proof;
}

/** Only the two legacy variants reach this guard. Modern inbound/stage/proposal
 * jobs retain their stronger, independent source/plan contracts. */
export async function assertLegacyAutomationDeliveryAllowed(job: Row, tx: Transaction) {
  if (job.origin !== "automation" || job.automationInboundExecutionId || job.automationSourceMessageId || job.stageAutomationProtocol || job.automationProposalSourceId) return;
  if (![job.tenantId, job.chatId, job.automationId].every(valid) || job.legacyAutomationProtocol !== 1 ||
      !valid(job.legacyAutomationLeadId)) throw new LegacyAutomationDeliveryError();
  const tenantId = String(job.tenantId), chatId = String(job.chatId), automationId = String(job.automationId);
  await assertAutomationOperationalAuthority(tenantId, tx);
  const [config, chat, lead] = await Promise.all([
    tx.get(adminDb.collection("automations").doc(automationId)), tx.get(adminDb.collection("chats").doc(chatId)),
    tx.get(adminDb.collection("leads").doc(job.legacyAutomationLeadId)),
  ]);
  const current = config.data(), conversation = chat.data();
  if (!current || current.tenantId !== tenantId || current.enabled === false || current.status === "paused" ||
      !equal(job.legacyAutomationConfigVersion, config.updateTime) || !conversation || conversation.tenantId !== tenantId ||
      !equal(job.legacyAutomationChatGeneration, chat.createTime) || conversation.leadId !== lead.id ||
      !lead.exists || lead.data()?.tenantId !== tenantId || !equal(job.legacyAutomationLeadGeneration, lead.createTime) ||
      ["resolved", "archived"].includes(String(conversation.status || ""))) throw new LegacyAutomationDeliveryError();
  const plan = normalizeAutomationDoc(automationId, current);
  const text = normalizeOutboundText(job.text);
  if (job.scheduledAutomationJobId) {
    if (!valid(job.scheduledAutomationJobId)) throw new LegacyAutomationDeliveryError();
    const source = await tx.get(adminDb.collection("jobs").doc(job.scheduledAutomationJobId)), row = source.data();
    if (!row || !equal(job.legacyAutomationScheduleGeneration, source.createTime) || row.type !== "automation_scheduled_action" ||
        row.tenantId !== tenantId || row.chatId !== chatId || row.leadId !== lead.id || row.automationId !== automationId ||
        row.legacyScheduleProtocol !== 1 || !equal(row.legacyScheduleConfigVersion, job.legacyAutomationConfigVersion) ||
        row.action?.type !== "send_message" ||
        normalizeOutboundText(row.action?.text || "") !== text || time(row.executeAfter) > Date.now() ||
        !plan.actions.some(action => action.type === "send_message" && normalizeOutboundText(action.text || "") === text)) throw new LegacyAutomationDeliveryError();
    if (row.status === "processing" && (time(row.leaseUntil) > Date.now() || row.schedulerProtocolVersion === 1 && Number(row.attempts || 0) < 3)) throw new InboundAutomationPreparingError();
    if (row.status !== "done" || row.messageId !== job.messageId) throw new LegacyAutomationDeliveryError();
    return;
  }
  const actions = [...plan.actions].sort((a, b) => Number(a.sequenceOrder || 0) - Number(b.sequenceOrder || 0));
  if (plan.trigger !== "waiting_for_reply" || !Number.isSafeInteger(job.automationWaitingSinceMs) || !Number.isSafeInteger(job.automationActionIndex) ||
      Number(job.automationActionIndex) < 0 || time(conversation.lastClientMessageAt) !== job.automationWaitingSinceMs ||
      actions[Number(job.automationActionIndex)]?.type !== "send_message" || normalizeOutboundText(actions[Number(job.automationActionIndex)]?.text || "") !== text) throw new LegacyAutomationDeliveryError();
  if (time(conversation.lastAgentMessageAt) < Number(job.automationWaitingSinceMs)) return;
  // Enqueue/ack itself advances the operational agent timestamp. Require a
  // persisted same-interval job/message proof, never a tail ID by itself.
  if (valid(conversation.outboundTailJobId)) {
    const tail = await tx.get(adminDb.collection("chat_outbound_jobs").doc(conversation.outboundTailJobId)), row = tail.data();
    if (row?.tenantId === tenantId && row.chatId === chatId && row.origin === "automation" && row.legacyAutomationProtocol === 1 &&
        row.automationWaitingSinceMs === job.automationWaitingSinceMs && equal(conversation.lastAgentMessageAt, row.createdAt)) return;
  }
  if (valid(conversation.lastAgentMessageId)) {
    const reply = await tx.get(adminDb.collection("messages").doc(conversation.lastAgentMessageId)), row = reply.data();
    if (row?.tenantId === tenantId && row.chatId === chatId && row.automationGenerated === true && row.automationWaitingSinceMs === job.automationWaitingSinceMs &&
        equal(conversation.lastAgentMessageAt, row.agentAcknowledgedAt) && valid(row.outboundJobId)) {
      const accepted = await tx.get(adminDb.collection("chat_outbound_jobs").doc(row.outboundJobId)), acceptedRow = accepted.data();
      if (acceptedRow?.tenantId === tenantId && acceptedRow.chatId === chatId && acceptedRow.messageId === reply.id &&
          acceptedRow.origin === "automation" && acceptedRow.legacyAutomationProtocol === 1 && acceptedRow.automationWaitingSinceMs === job.automationWaitingSinceMs) return;
    }
  }
  throw new LegacyAutomationDeliveryError();
}
