import "server-only";
import {createHash, randomUUID} from "node:crypto";
import {FieldValue, Timestamp, type DocumentSnapshot, type Transaction} from "firebase-admin/firestore";
import {adminDb} from "@/app/lib/server/firebase-admin";
import {normalizePhone} from "@/app/lib/server/phone";
import {getWhatsAppChannelForTenant, isOfficialWhatsAppProvider, listWhatsAppMessageTemplates} from "@/app/lib/server/whatsapp-channel";
import {commercialRecordId} from "@/lib/client-commercial-navigation";
import {scheduledWhatsAppChannelUnavailable, type ScheduledFollowUpStatus} from "@/lib/scheduled-follow-up-agenda";
import {hasWhatsAppCampaignPermission, hasWhatsAppOptOut} from "@/lib/server/whatsapp-compliance";
import {ContactOptOutError} from "@/lib/server/contact-delivery-consent";
import {assertHumanChatActor, assertHumanChatRecordActor, HumanChatChannelInactiveError} from "@/lib/server/human-outbound-authority";
import {assertAssignedCommercialRecordAccess} from "@/lib/server/commercial-access";
import {assertTenantCapability, isTenantBillingBlocked, TenantAccessError} from "@/lib/server/tenant";
import {commitChatOutboundEnqueue} from "@/lib/server/chat-outbound-enqueue";
import {createChatOutboundFingerprint, createChatOutboundIdentity} from "@/lib/server/chat-outbound-idempotency";
import {normalizeOutboundText} from "@/lib/server/chat-outbound-payload";
import {normalizeOutboundTemplate} from "@/lib/server/chat-outbound-template";
import {getChatStateDocId} from "@/lib/server/chat-state-identity";
import {proactiveChatActivity, proactiveContactRestricted, proactiveTime, summarizeProactiveChatActivity} from "@/lib/server/ai/proactive-activity";
import {readUnambiguousConversationLead} from "./conversation-commercial-context";
import {assertTenantModule} from "@/lib/server/tenant-entitlements";
import {observationSnapshotVersion} from "./observation-receipt-identity";
import {assertAutomaticFollowUpPolicy, AutomaticFollowUpUnavailable, type AutomaticFollowUpProof} from "./automatic-follow-up-policy";
import {scheduledFollowUpJobType, scheduledFollowUpReplyReason} from "./scheduled-follow-up-reply";

export {scheduledFollowUpJobType};
export const scheduledFollowUpConnectionChanged = "A conexão do WhatsApp mudou depois do agendamento.";
const type = scheduledFollowUpJobType;
const alreadyScheduled = "Já existe um retorno programado para esta oportunidade. Confira a Agenda.";
type Context = {tenantId: string; chatId: string; userId: string};
type Target = {channelId: string; phone: string; phoneNumberId: string};
type Content = {kind: "text"; text: string} |
  {kind: "template"; templateName: string; languageCode: string; displayText: string; templateId: string};
const jobs = () => adminDb.collection("jobs");
const chats = () => adminDb.collection("chats");
const digest = (fields: unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const outboundIdentity = (tenantId: string, chatId: string, id: string) =>
  createChatOutboundIdentity({tenantId, chatId, clientRequestId: "follow-up-" + id});

export class ScheduledFollowUpError extends Error {
  constructor(message: string, public status = 409) {super(message);}
}

export async function listAutomaticFollowUpTemplates(tenantId: string, channelId: string) {
  await assertTenantModule(tenantId, "whatsapp");
  const channel = await adminDb.collection("tenant_channels").doc(channelId).get();
  const phoneNumberId = commercialRecordId(channel.get("phoneNumberId"));
  if (channel.get("tenantId") !== tenantId || channel.get("type") !== "whatsapp" || !phoneNumberId ||
      channel.get("channelScope") === "personal" || !isOfficialWhatsAppProvider(channel.get("provider")) ||
      scheduledWhatsAppChannelUnavailable(channel.data())) throw new ScheduledFollowUpError("Escolha um WhatsApp oficial e compartilhado que esteja conectado.");
  return listTemplates(tenantId, {channelId, phone: "", phoneNumberId});
}

class ScheduledFollowUpConnectionError extends ScheduledFollowUpError {
  constructor() {super("O canal está desconectado. Reconecte para programar um novo retorno.");}
}

function inboundTime(chat: FirebaseFirestore.DocumentData) {
  return Math.max(proactiveTime(chat.lastClientMessageAt), proactiveTime(chat.lastInboundOccurredAtMs));
}

export function matchesScheduledWhatsAppConnection(row: FirebaseFirestore.DocumentData, channelId: string | null, createdAt?: Timestamp) {
  if (!channelId || row.destination?.channelId !== channelId || !createdAt) return false;
  if (row.channelGeneration !== undefined) return row.channelGeneration === observationSnapshotVersion(createdAt);
  // Older schedules predate this binding. A document created after the
  // schedule cannot be the channel on which that schedule was reviewed.
  const scheduledAt = row.createdAt;
  return scheduledAt instanceof Timestamp && (createdAt.seconds < scheduledAt.seconds ||
    createdAt.seconds === scheduledAt.seconds && createdAt.nanoseconds <= scheduledAt.nanoseconds);
}

async function readContext(tx: Transaction, input: Context, proof?: AutomaticFollowUpProof) {
  const membership = await assertHumanChatActor(input.tenantId, input.chatId, input.userId, tx).catch(error => {
    if (error instanceof HumanChatChannelInactiveError) throw new ScheduledFollowUpConnectionError();
    throw error;
  });
  await assertTenantModule(input.tenantId, "crm");
  if (proof) assertTenantCapability(membership, "manage_ai");
  if (await isTenantBillingBlocked(input.tenantId)) throw new ScheduledFollowUpError("O acesso desta empresa está suspenso.");
  const [chat, target] = await Promise.all([tx.get(chats().doc(input.chatId)), readUnambiguousConversationLead(tx, input)]);
  const data = chat.data();
  if (!data || !target.ok || data.leadId !== target.leadId || data.deletedAt ||
      ["resolved", "archived", "closed"].includes(String(data.status || "").toLowerCase())) {
    throw new ScheduledFollowUpError("Abra uma conversa ativa vinculada à oportunidade certa.");
  }
  const lead = await tx.get(adminDb.collection("leads").doc(target.leadId));
  const leadData = lead.data();
  if (!leadData || leadData.tenantId !== input.tenantId || proactiveContactRestricted(leadData) ||
      hasWhatsAppOptOut(leadData) || hasWhatsAppOptOut(data)) throw new ScheduledFollowUpError("O cliente está com restrição de contato.");
  assertAssignedCommercialRecordAccess(membership, input.userId, leadData);
  let destination: Target | null = null;
  let channelCreatedAt: Timestamp | undefined;
  if (data.channel === "whatsapp") {
    await assertTenantModule(input.tenantId, "whatsapp");
    const channelId = commercialRecordId(data.channelId);
    if (!channelId) throw new ScheduledFollowUpError("Conecte o número oficial desta conversa em Canais.");
    const channel = await tx.get(adminDb.collection("tenant_channels").doc(channelId));
    const phone = normalizePhone(data.contactPhone);
    const phoneNumberId = commercialRecordId(channel.get("phoneNumberId"));
    if (channel.get("tenantId") !== input.tenantId || channel.get("type") !== "whatsapp" ||
        !isOfficialWhatsAppProvider(channel.get("provider")) || !phoneNumberId ||
        data.channelPhoneNumberId && data.channelPhoneNumberId !== phoneNumberId) {
      throw new ScheduledFollowUpError("Use um número oficial de WhatsApp ativo para agendar o retorno.");
    }
    if (proof && channel.get("channelScope") === "personal") {
      throw new ScheduledFollowUpError("A retomada automática exige um canal compartilhado.");
    }
    if (scheduledWhatsAppChannelUnavailable(channel.data())) throw new ScheduledFollowUpConnectionError();
    if (!phone || normalizePhone(leadData.telefone) !== phone || !hasWhatsAppCampaignPermission(leadData)) {
      throw new ScheduledFollowUpError("Registre na ficha do cliente a autorização para mensagens de WhatsApp neste número.");
    }
    destination = {channelId, phone, phoneNumberId};
    channelCreatedAt = channel.createTime;
  } else if (data.channel !== "site_chat") {
    throw new ScheduledFollowUpError("O envio agendado está disponível no WhatsApp oficial e no chat do site.");
  }
  const policy = proof ? await assertAutomaticFollowUpPolicy(tx, {...input, chat, lead, proof}).catch(error => {
    if (error instanceof AutomaticFollowUpUnavailable) throw new ScheduledFollowUpError(error.message);
    throw error;
  }) : null;
  return {chat, data, target, destination, channelCreatedAt, policy};
}

async function listTemplates(tenantId: string, destination: Target) {
  const channel = await getWhatsAppChannelForTenant(tenantId, {channelId: destination.channelId, allowAgencyFallback: false});
  if (!channel || channel.id !== destination.channelId || channel.phoneNumberId !== destination.phoneNumberId ||
      !channel.wabaId || !isOfficialWhatsAppProvider(channel.provider)) throw new ScheduledFollowUpError("Confira a conexão do WhatsApp oficial.");
  const result = await listWhatsAppMessageTemplates(channel, AbortSignal.timeout(7_000));
  return result.templates.flatMap(item => {
    const body = item.components.find(component => component.type === "BODY")?.text;
    if (item.status !== "approved" || !item.id || typeof body !== "string" || !body.trim() || body.length > 1024 ||
        /\{\{/.test(body) || item.components.length !== 1) return [];
    return [{id: item.id, templateName: item.name, languageCode: item.language, displayText: normalizeOutboundText(body)}];
  });
}

function snapshotBindings(context: Awaited<ReturnType<typeof readContext>>) {
  const {chat, data, target, destination} = context;
  return {leadId: target.leadId, chatGeneration: observationSnapshotVersion(chat.createTime),
    leadGeneration: observationSnapshotVersion(target.generation), contactId: target.contactId,
    contactGeneration: observationSnapshotVersion(target.contactGeneration), selectionId: target.selectionId || "",
    destination, inboundAt: inboundTime(data), sourceMessageId: commercialRecordId(data.lastAgentMessageId),
    sourceAt: proactiveTime(data.lastAgentMessageAt), predecessor: data.outboundTailJobId || null};
}

function sourceFingerprint(source: DocumentSnapshot) {
  return digest([observationSnapshotVersion(source.createTime), source.get("chatId"), source.get("sender"),
    source.get("type"), source.get("text"), source.get("caption")]);
}

type FollowUpPeriod = {tenantId: string; chatId: string; leadId: string; leadGeneration: string; sourceAt: number};

async function readFollowUpPeriod(tx: Transaction, input: FollowUpPeriod) {
  const {tenantId, chatId, leadId, leadGeneration, sourceAt} = input;
  const conversations = await tx.get(proactiveChatActivity(tenantId, leadId));
  const {latestReplyAt, latestAgentAt} = summarizeProactiveChatActivity(conversations);
  if (latestReplyAt > sourceAt) throw new ScheduledFollowUpError(scheduledFollowUpReplyReason);
  if (latestAgentAt > sourceAt) throw new ScheduledFollowUpError("A equipe enviou uma mensagem mais recente. Confira as conversas da oportunidade.");
  const related = conversations.docs.flatMap(chat => {
    const scheduledId = commercialRecordId(chat.get("commercialFollowUpId"));
    return chat.id !== chatId && !chat.get("deletedAt") && chat.get("opportunityUnlinked") !== true &&
      !["resolved", "archived", "closed", "merged"].includes(String(chat.get("status") || "").toLowerCase()) &&
      scheduledId && /^[a-f0-9]{64}$/.test(scheduledId) ? [{chat, scheduledId}] : [];
  });
  if (!related.length) return [];
  const ids = new Set(related.map(({scheduledId}) => scheduledId));
  const schedules = await tx.getAll(...Array.from(ids, id => jobs().doc(id)));
  const scheduleById = new Map(schedules.map(schedule => [schedule.id, schedule]));
  return related.flatMap(({chat, scheduledId}) => {
    const schedule = scheduleById.get(scheduledId), other = schedule?.data();
    return schedule && other?.type === type && other.tenantId === tenantId && other.chatId === chat.id &&
      other.leadId === leadId && other.leadGeneration === leadGeneration &&
      ["scheduled", "queued", "attention"].includes(other.status) &&
      other.chatGeneration === observationSnapshotVersion(chat.createTime) &&
      other.sourceMessageId === chat.get("lastAgentMessageId") && other.inboundAt === inboundTime(chat.data()) &&
      other.sourceAt === sourceAt && proactiveTime(chat.get("lastAgentMessageAt")) === sourceAt ? [schedule] : [];
  });
}

export function scheduledFollowUpRevision(row: FirebaseFirestore.DocumentData) {
  if (typeof row.scheduleRevision === "string") return row.scheduleRevision;
  return row.createdAt instanceof Timestamp ? observationSnapshotVersion(row.createdAt) : null;
}

function publicSchedule(id: string, row: FirebaseFirestore.DocumentData, receipt?: FirebaseFirestore.DocumentData) {
  const {status, canCancelBeforeDelivery} = projectScheduledFollowUpStatus(id, row, receipt);
  return {id, revision: scheduledFollowUpRevision(row), status, canCancelBeforeDelivery, dueAt: new Date(proactiveTime(row.requestedFor || row.executeAfter)).toISOString(),
    reason: row.endReason || null, content: row.content as Content, ...(row.automatic ? {automatic: true} : {})};
}

export function projectScheduledFollowUpStatus(id: string, row: FirebaseFirestore.DocumentData, receipt?: FirebaseFirestore.DocumentData) {
  const evidence = receipt && receipt.tenantId === row.tenantId && receipt.chatId === row.chatId &&
    receipt.scheduledFollowUpId === id && receipt.messageId === row.outboundMessageId ? receipt : null;
  let status: ScheduledFollowUpStatus = row.status;
  if (status === "queued" || status === "attention") {
    if (evidence?.status === "completed") status = "sent";
    else if (evidence?.status === "reconciliation_required" ||
        (evidence?.status === "dead_letter" && evidence.providerAttemptStartedAt)) status = "attention";
  }
  return {status, canCancelBeforeDelivery: status === "scheduled" ||
    (status === "queued" && Boolean(evidence && !evidence.providerAttemptStartedAt))};
}

export async function readScheduledFollowUp(input: Context) {
  const membership = await assertHumanChatRecordActor(input.tenantId, input.chatId, input.userId);
  const chat = await chats().doc(input.chatId).get();
  const id = commercialRecordId(chat.get("commercialFollowUpId"));
  const current = id ? await jobs().doc(id).get() : null;
  const row = current?.data();
  let schedule: ReturnType<typeof publicSchedule> | null = null;
  const leadId = commercialRecordId(row?.leadId);
  if (current && row?.type === type && row.tenantId === input.tenantId && row.chatId === input.chatId &&
      row.chatGeneration === observationSnapshotVersion(chat.createTime) && leadId && chat.get("leadId") === leadId && !chat.get("deletedAt")) {
    await assertTenantModule(input.tenantId, "crm");
    const lead = await adminDb.collection("leads").doc(leadId).get();
    const leadData = lead.data();
    if (leadData && leadData.tenantId === input.tenantId && !leadData.deletedAt &&
        row.leadGeneration === observationSnapshotVersion(lead.createTime)) {
      assertAssignedCommercialRecordAccess(membership, input.userId, leadData);
      const outboundJobId = commercialRecordId(row.outboundJobId);
      const receipt = outboundJobId ? (await adminDb.collection("chat_outbound_jobs").doc(outboundJobId).get()).data() : undefined;
      schedule = publicSchedule(current.id, row, receipt);
    }
  }
  try {
    const context = await adminDb.runTransaction(async tx => {
      const context = await readContext(tx, input);
      const binding = snapshotBindings(context);
      const pending = schedule?.status === "scheduled" || schedule?.status === "queued";
      if (pending && row?.inboundAt < binding.inboundAt) {
        throw new ScheduledFollowUpError("O cliente respondeu. A fila vai cancelar a mensagem programada.");
      }
      if (pending && row?.destination &&
          !matchesScheduledWhatsAppConnection(row, context.destination?.channelId ?? null, context.channelCreatedAt)) {
        throw new ScheduledFollowUpError(scheduledFollowUpConnectionChanged);
      }
      if (!binding.inboundAt || !binding.sourceMessageId || binding.sourceAt <= binding.inboundAt) {
        throw new ScheduledFollowUpError("Envie uma resposta ao cliente antes de programar a retomada.");
      }
      if (row?.inboundAt === binding.inboundAt && (schedule?.status === "sent" || schedule?.status === "cancelled" && row.outboundJobId)) {
        throw new ScheduledFollowUpError("Aguarde uma nova resposta do cliente antes de programar outro retorno.");
      }
      const otherSchedules = await readFollowUpPeriod(tx, {tenantId: input.tenantId, chatId: input.chatId, ...binding});
      if (!pending && otherSchedules.length) throw new ScheduledFollowUpError(alreadyScheduled);
      return context;
    }, {readOnly: true});
    if (schedule?.status === "scheduled" || schedule?.status === "queued" || schedule?.status === "attention") {
      return {schedule, channel: null, templates: [], reason: null};
    }
    const templates = context.destination ? await listTemplates(input.tenantId, context.destination) : [];
    return {schedule, channel: context.data.channel, templates, reason: null};
  } catch (error) {
    if (!(error instanceof ScheduledFollowUpError)) throw error;
    return {schedule, channel: null, templates: [], reason: error.message,
      connectionRequired: error instanceof ScheduledFollowUpConnectionError};
  }
}

export async function scheduleCommercialFollowUp(input: Context & {
  hours: number; text?: string; templateId?: string; userName: string; automatic?: AutomaticFollowUpProof;
}) {
  if (![24, 48].includes(input.hours)) throw new ScheduledFollowUpError("Escolha 24 ou 48 horas.", 400);
  const current = await adminDb.runTransaction(tx => readContext(tx, input, input.automatic), {readOnly: true});
  let content: Content;
  if (current.destination) {
    const templateId = current.policy ? current.policy.whatsapp?.templateId : input.templateId;
    const selected = (await listTemplates(input.tenantId, current.destination)).find(item => item.id === templateId);
    if (!selected) throw new ScheduledFollowUpError("Escolha um modelo de texto aprovado no WhatsApp.", 400);
    const {id, ...template} = selected;
    content = {kind: "template", ...template, templateId: id};
  } else {
    const text = current.policy ? current.policy.siteText : input.text;
    if (typeof text !== "string" || !text.trim() || text.length > 1024) {
      throw new ScheduledFollowUpError("Escreva uma mensagem com até 1.024 caracteres.", 400);
    }
    content = {kind: "text", text: normalizeOutboundText(text)};
  }
  const hours = current.policy?.hours ?? input.hours;
  const binding = snapshotBindings(current);
  const channelGeneration = observationSnapshotVersion(current.channelCreatedAt);
  return adminDb.runTransaction(async tx => {
    const fresh = await readContext(tx, input, input.automatic);
    if (channelGeneration !== observationSnapshotVersion(fresh.channelCreatedAt)) {
      throw new ScheduledFollowUpError(scheduledFollowUpConnectionChanged);
    }
    if (digest([snapshotBindings(fresh)]) !== digest([binding])) throw new ScheduledFollowUpError("A conversa mudou. Revise antes de agendar.");
    if (!binding.sourceMessageId || !binding.inboundAt || binding.sourceAt <= binding.inboundAt) {
      throw new ScheduledFollowUpError("Envie uma resposta ao cliente antes de programar a retomada.");
    }
    if (input.automatic && Date.now() > binding.sourceAt + (hours + 24) * 3_600_000) {
      throw new ScheduledFollowUpError("O prazo da retomada automática venceu.");
    }
    const source = await tx.get(adminDb.collection("messages").doc(binding.sourceMessageId));
    if (source.get("tenantId") !== input.tenantId || source.get("chatId") !== input.chatId || source.get("sender") !== "agent" ||
        !["sent", "delivered", "read"].includes(source.get("deliveryStatus")) || source.get("deletedAt") || source.get("scheduledFollowUpId")) {
      throw new ScheduledFollowUpError("A última resposta precisa ter sido enviada antes de programar a retomada.");
    }
    const otherSchedules = await readFollowUpPeriod(tx, {tenantId: input.tenantId, chatId: input.chatId, ...binding});
    if (otherSchedules.length) throw new ScheduledFollowUpError(alreadyScheduled);
    const id = digest([type, input.tenantId, input.chatId, binding.chatGeneration, binding.inboundAt]);
    const ref = jobs().doc(id), existing = (await tx.get(ref)).data();
    if (existing) {
      if (existing.status === "scheduled" && digest([existing.content, existing.hours, existing.sourceMessageId, existing.automatic || null]) ===
          digest([content, hours, binding.sourceMessageId, input.automatic || null])) {
        if (existing.destination &&
            !matchesScheduledWhatsAppConnection(existing, fresh.destination?.channelId ?? null, fresh.channelCreatedAt)) {
          throw new ScheduledFollowUpError(scheduledFollowUpConnectionChanged);
        }
        return publicSchedule(id, existing);
      }
      if (input.automatic || existing.status !== "cancelled" || existing.outboundJobId) {
        throw new ScheduledFollowUpError("Já existe um retorno para este período de silêncio. Confira a conversa.");
      }
    }
    const requestedFor = new Date(Math.max(Date.now(), binding.sourceAt + hours * 3_600_000));
    const row = {type, status: "scheduled", tenantId: input.tenantId, chatId: input.chatId, scheduleRevision: randomUUID(),
      actorId: input.userId, actorName: input.userName, ...binding, content, hours,
      ...(input.automatic ? {automatic: input.automatic} : {}),
      ...(channelGeneration ? {channelGeneration} : {}),
      sourceFingerprint: sourceFingerprint(source),
      requestedFor, executeAfter: requestedFor,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()};
    tx.set(ref, row);
    tx.update(fresh.chat.ref, {commercialFollowUpId: id});
    return publicSchedule(id, row);
  });
}

export async function cancelScheduledFollowUp(input: Context & {id: string; revision?: string | null}) {
  if (!/^[a-f0-9]{64}$/.test(input.id)) throw new ScheduledFollowUpError("Retorno inválido.", 400);
  return adminDb.runTransaction(async tx => {
    const membership = await assertHumanChatRecordActor(input.tenantId, input.chatId, input.userId, tx);
    await assertTenantModule(input.tenantId, "crm");
    const ref = jobs().doc(input.id), row = (await tx.get(ref)).data();
    if (!row || row.type !== type || row.tenantId !== input.tenantId || row.chatId !== input.chatId) {
      throw new ScheduledFollowUpError("Retorno não encontrado.", 404);
    }
    const leadId = commercialRecordId(row.leadId);
    if (!leadId) throw new ScheduledFollowUpError("Retorno não encontrado.", 404);
    const [chat, lead] = await tx.getAll(chats().doc(input.chatId), adminDb.collection("leads").doc(leadId));
    const leadData = lead.data();
    if (!leadData || leadData.tenantId !== input.tenantId || leadData.deletedAt || chat.get("deletedAt") ||
        chat.get("leadId") !== leadId || row.chatGeneration !== observationSnapshotVersion(chat.createTime) ||
        row.leadGeneration !== observationSnapshotVersion(lead.createTime)) {
      throw new ScheduledFollowUpError("O vínculo com o cliente mudou. Confira o retorno na conversa.");
    }
    assertAssignedCommercialRecordAccess(membership, input.userId, leadData);
    if (input.revision != null && input.revision !== scheduledFollowUpRevision(row)) {
      throw new ScheduledFollowUpError("A programação mudou. Atualize a lista antes de cancelar.");
    }
    if (row.status === "cancelled") return publicSchedule(input.id, row);
    if (!["scheduled", "queued"].includes(row.status)) throw new ScheduledFollowUpError("O retorno já foi processado.");
    if (row.outboundJobId) {
      const outbound = await tx.get(adminDb.collection("chat_outbound_jobs").doc(row.outboundJobId));
      if (outbound.get("status") === "completed" || outbound.get("status") === "reconciliation_required") {
        throw new ScheduledFollowUpError("O envio já começou. Confira na conversa.");
      }
      if (outbound.get("providerAttemptStartedAt")) throw new ScheduledFollowUpError("O envio já começou. Confira na conversa.");
      if (outbound.get("status") === "ready" && outbound.get("scheduledFollowUpId") === input.id) {
        tx.update(outbound.ref, {status: "dead_letter", dueAt: null, errorCode: "FOLLOW_UP_CANCELLED",
          error: "Retorno cancelado pela equipe.", updatedAt: FieldValue.serverTimestamp()});
        tx.update(adminDb.collection("messages").doc(row.outboundMessageId), {status: "failed", deliveryStatus: "failed",
          deliveryErrorCode: "FOLLOW_UP_CANCELLED", deliveryError: "Retorno cancelado pela equipe."});
      }
    }
    tx.update(ref, {status: "cancelled", endReason: "Cancelado pela equipe.", updatedAt: FieldValue.serverTimestamp()});
    return publicSchedule(input.id, {...row, status: "cancelled", endReason: "Cancelado pela equipe."});
  });
}

function outgoing(row: FirebaseFirestore.DocumentData) {
  const content = row.content as Content;
  if (content.kind === "text") return {kind: "text", text: content.text, preview: content.text, template: null} as const;
  const template = normalizeOutboundTemplate(content);
  return {kind: "template", ...template, displayText: content.displayText, preview: content.displayText, template} as const;
}

async function readSilence(tx: Transaction, row: FirebaseFirestore.DocumentData, id: string, providerJob?: FirebaseFirestore.DocumentData) {
  const input = {tenantId: row.tenantId, chatId: row.chatId, userId: row.actorId};
  if (row.automatic && Date.now() > row.sourceAt + (row.hours + 24) * 3_600_000) {
    throw new ScheduledFollowUpError("O prazo da retomada automática venceu.");
  }
  const context = await readContext(tx, input, row.automatic);
  if (row.destination && !matchesScheduledWhatsAppConnection(row, context.destination?.channelId ?? null, context.channelCreatedAt)) {
    throw new ScheduledFollowUpError(scheduledFollowUpConnectionChanged);
  }
  const {predecessor, sourceAt, ...identity} = snapshotBindings(context);
  const ownQueue = providerJob && predecessor === row.outboundJobId && sourceAt === row.sourceAt;
  const baseline = {leadId: row.leadId, chatGeneration: row.chatGeneration, leadGeneration: row.leadGeneration,
    contactId: row.contactId, contactGeneration: row.contactGeneration, selectionId: row.selectionId, destination: row.destination,
    inboundAt: row.inboundAt, sourceMessageId: row.sourceMessageId};
  if (context.data.commercialFollowUpId !== id || digest([identity]) !== digest([baseline]) ||
      !ownQueue && (predecessor !== row.predecessor || sourceAt !== row.sourceAt)) {
    throw new ScheduledFollowUpError("A conversa mudou depois do agendamento.");
  }
  const source = await tx.get(adminDb.collection("messages").doc(row.sourceMessageId));
  if (!source.exists || source.get("deletedAt") || sourceFingerprint(source) !== row.sourceFingerprint ||
      (row.automatic && !["sent", "delivered", "read"].includes(source.get("deliveryStatus")))) {
    throw new ScheduledFollowUpError("A mensagem que originou o retorno mudou.");
  }
  const otherSchedules = await readFollowUpPeriod(tx, {...input, ...identity, leadGeneration: row.leadGeneration, sourceAt: row.sourceAt});
  if (otherSchedules.length) {
    const own = await tx.get(jobs().doc(id));
    const createdAt = own.createTime;
    if (!createdAt || otherSchedules.some(other => {
      const earlier = other.createTime;
      if (!earlier) return false;
      return other.get("status") === "attention" || earlier.seconds < createdAt.seconds ||
        earlier.seconds === createdAt.seconds && (earlier.nanoseconds < createdAt.nanoseconds ||
          earlier.nanoseconds === createdAt.nanoseconds && other.id < id);
    })) throw new ScheduledFollowUpError(alreadyScheduled);
  }
}

export async function assertScheduledFollowUpDelivery(job: FirebaseFirestore.DocumentData, tx: Transaction, target?: Target) {
  const id = job.scheduledFollowUpId;
  if (id === undefined) return;
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new ScheduledFollowUpError("Retorno sem identificação válida.");
  const schedule = await tx.get(jobs().doc(id)), row = schedule.data();
  if (!row || row.type !== type || row.status !== "queued" || row.tenantId !== job.tenantId || row.chatId !== job.chatId ||
      row.actorId !== job.actorId || row.outboundJobId !== outboundIdentity(row.tenantId, row.chatId, id).jobId ||
      row.outboundMessageId !== job.messageId || proactiveTime(row.requestedFor) > Date.now() ||
      row.destination && digest([row.destination]) !== digest([target])) {
    throw new ScheduledFollowUpError("O retorno programado perdeu a autorização.");
  }
  await readSilence(tx, row, id, job);
}

export async function verifyScheduledFollowUpTemplate(job: FirebaseFirestore.DocumentData) {
  const id = job.scheduledFollowUpId;
  if (id === undefined || job.kind !== "template") return;
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new ScheduledFollowUpError("Retorno sem identificação válida.");
  const row = (await jobs().doc(id).get()).data();
  if (row?.type !== type || row.status !== "queued" || row.tenantId !== job.tenantId || row.chatId !== job.chatId ||
      row.content?.kind !== "template" || !row.destination) throw new ScheduledFollowUpError("O retorno foi cancelado ou mudou.");
  const channelId = commercialRecordId(row.destination.channelId);
  const snapshot = channelId ? await adminDb.collection("tenant_channels").doc(channelId).get() : null;
  if (snapshot?.get("tenantId") !== row.tenantId || !matchesScheduledWhatsAppConnection(row, channelId, snapshot?.createTime)) {
    throw new ScheduledFollowUpError(scheduledFollowUpConnectionChanged);
  }
  const selected = (await listTemplates(row.tenantId, row.destination)).find(item => item.id === row.content.templateId);
  if (!selected || selected.displayText !== row.content.displayText || selected.templateName !== row.content.templateName ||
      selected.languageCode !== row.content.languageCode) throw new ScheduledFollowUpError("O modelo aprovado mudou. Revise o retorno.");
}

export async function runScheduledCommercialFollowUpPass(limit = 3) {
  const due = await jobs().where("type", "==", type).where("status", "in", ["scheduled", "queued"])
    .where("executeAfter", "<=", new Date()).orderBy("executeAfter", "asc").limit(limit).get();
  const counters = {sent: 0, cancelled: 0, pending: 0, attention: 0};
  const {processChatOutboundJobs} = await import("@/lib/server/chat-outbound");
  for (const doc of due.docs) {
    const row = doc.data();
    const identity = outboundIdentity(row.tenantId, row.chatId, doc.id);
    try {
      if (row.status === "scheduled") {
        await adminDb.runTransaction(tx => readSilence(tx, row, doc.id), {readOnly: true});
        const {preview, template, ...payload} = outgoing(row);
        const fingerprint = createChatOutboundFingerprint(template
          ? ["template-v1", row.tenantId, row.chatId, template, preview, doc.id]
          : ["text-v1", row.tenantId, row.chatId, preview, null, doc.id]);
        await commitChatOutboundEnqueue({tenantId: row.tenantId, chatId: row.chatId, identity, fingerprint,
          actor: {id: row.actorId, name: row.actorName}, replyToId: null, preview,
          stateId: getChatStateDocId(row.tenantId, row.chatId), pauseAi: false, preserveChatActivity: true,
          beforeCommit: async batch => {
            const saved = await doc.ref.get();
            if (saved.get("status") !== "scheduled" || !saved.updateTime?.isEqual(doc.updateTime)) {
              throw new ScheduledFollowUpError("O retorno já foi alterado.");
            }
            batch.update(doc.ref, {status: "queued", outboundJobId: identity.jobId, outboundMessageId: identity.messageId,
              updatedAt: FieldValue.serverTimestamp()}, {lastUpdateTime: saved.updateTime!});
          },
          build: () => ({message: {type: payload.kind, text: preview, channel: row.destination ? "whatsapp" : "site_chat",
            scheduledFollowUpId: doc.id}, job: {...payload, scheduledFollowUpId: doc.id}}),
        });
      }
      await processChatOutboundJobs({jobId: identity.jobId, limit: 1});
      const receipt = (await adminDb.collection("chat_outbound_jobs").doc(identity.jobId).get()).data();
      const status = receipt?.status === "completed" ? "sent" : receipt?.status === "reconciliation_required" ? "attention"
        : receipt?.status === "dead_letter" ? receipt.providerAttemptStartedAt ? "attention" : "cancelled" : null;
      if (!status) {
        await adminDb.runTransaction(async tx => {
          const current = await tx.get(doc.ref);
          if (current.get("status") === "queued" && current.get("outboundJobId") === identity.jobId) {
            const nextProbe = Math.max(Date.now() + 60_000, proactiveTime(receipt?.dueAt));
            tx.update(doc.ref, {executeAfter: new Date(nextProbe)});
          }
        });
        counters.pending++;
        continue;
      }
      const finalized = await adminDb.runTransaction(async tx => {
        const current = await tx.get(doc.ref);
        if (current.get("status") !== "queued") return false;
        const endReason = status === "cancelled" ? receipt?.errorCode === "FOLLOW_UP_CONTEXT_CHANGED"
          ? receipt.error : "O retorno perdeu a autorização." : null;
        tx.update(doc.ref, {status, endReason, updatedAt: FieldValue.serverTimestamp()});
        return true;
      });
      if (finalized) counters[status]++;
    } catch (error) {
      if (!(error instanceof ScheduledFollowUpError || error instanceof TenantAccessError || error instanceof ContactOptOutError)) {
        await adminDb.runTransaction(async tx => {
          const current = await tx.get(doc.ref);
          if (current.get("status") === "scheduled" && current.updateTime?.isEqual(doc.updateTime)) {
            tx.update(doc.ref, {executeAfter: new Date(Date.now() + 60_000)});
          }
        });
        counters.pending++;
        continue;
      }
      const cancelled = await adminDb.runTransaction(async tx => {
        const current = await tx.get(doc.ref);
        if (current.get("status") === "scheduled" && current.updateTime?.isEqual(doc.updateTime)) {
          tx.update(doc.ref, {status: "cancelled", endReason: error.message, updatedAt: FieldValue.serverTimestamp()});
          return true;
        }
        return false;
      });
      if (cancelled) counters.cancelled++;
    }
  }
  return counters;
}
