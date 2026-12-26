import { FieldValue } from "firebase-admin/firestore";
import { qualificationEvidenceAllowsUpdate } from "@/lib/crm-qualification-policy";
import { randomUUID } from "node:crypto";
import { observationSourceBinding, sameObservationOccurrence, type ObservationSourceBinding } from "./observation-source-binding";
import { crmObservationIdentity } from "@/lib/crm-observation-identity";
import { commercialObservationReceiptIdentity, observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { extractObservedBuyerCompany, extractObservedCommercialFacts, readContextualBuyerBudget } from "@/lib/server/crm/conversation-facts";
import { readBuyerIntent, detectBuyerIntent, type BuyerIntent } from "@/lib/buyer-intent";
import { buyerIntentFence, buyerIntentSourceMatches, intentVersion } from "./buyer-intent";
import { readContractContactFollowUp } from "@/lib/server/ai/published-offer";
import { classifyConversationTurn } from "@/lib/server/ai/conversation-policy";
import { conversationDeliveryStatus, isConversationReplyTurn, isUnconfirmedConversationTurn,
  isUndeliveredConversationTurn } from "@/lib/server/ai/conversation-context";
import { syncLeadCommercialState } from "@/lib/server/crm/operations";
import { getUnambiguousConversationLead, matchesConversationCommercialFence, messageInCommercialTarget, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { observedMessageContent, hasCurrentInboundEnrichment } from "@/lib/server/ai/inbound-enrichment-source";
import { commercialReadStatus } from "@/lib/crm-read-state";
import { projectCommercialReadIssues } from "@/lib/server/crm/read-issues";
import { recordCommercialReadFailure } from "@/lib/server/crm/read-state";
import { observeSemanticCommercialFacts, semanticObservationStillCurrent } from "@/lib/server/crm/semantic-observation";
import type { SemanticMessage } from "@/lib/server/crm/semantic-extraction";
import { applySelectedCatalogSize, selectedCatalogIntent, usableCommerceContext } from "@/lib/shopify-conversation-catalog";

type ChatMessage = {
  id: string;
  sender: "client" | "agent" | "system";
  text: string;
  createdAt: unknown;
  storedAt?: FirebaseFirestore.Timestamp;
  kind: string;
  enrichmentToken: string;
  deliveryStatus: string;
};

function clean(value: unknown, max = 800) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function sender(value: unknown): ChatMessage["sender"] {
  const normalized = clean(value, 30).toLowerCase();
  return normalized === "client" || normalized === "system" ? normalized : "agent";
}

function timestamp(value: unknown) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && "toDate" in value && typeof value.toDate === "function") return value.toDate().getTime();
  if (typeof value === "object" && "_seconds" in value && typeof value._seconds === "number") return value._seconds * 1000;
  return 0;
}

function normalizeMessages(rows: FirebaseFirestore.DocumentSnapshot[]) {
  return rows
    .map((doc): ChatMessage => {
      const data = doc.data() as Record<string, unknown>;
      const content = observedMessageContent(data, doc.createTime);
      return {
        id: doc.id,
        sender: sender(data.sender),
        text: clean(content.text, 4000),
        kind: content.kind,
        enrichmentToken: content.enrichmentToken,
        deliveryStatus: conversationDeliveryStatus(data),
        createdAt: data.createdAt || data.receivedAt || null,
        storedAt: doc.createTime,
      };
    })
    .filter(message => message.text && isConversationReplyTurn(message))
    .sort((a, b) => timestamp(a.createdAt) - timestamp(b.createdAt) ||
      (a.storedAt?.seconds || 0) - (b.storedAt?.seconds || 0) ||
      (a.storedAt?.nanoseconds || 0) - (b.storedAt?.nanoseconds || 0))
    .slice(-80);
}

function inferObservation(input: { source: "client" | "agent"; text: string; fields: Record<string, string> }) {
  const text = clean(input.text, 4000);
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const hasProposal = /\b(proposta|orcamento)\b/.test(normalized);
  const hasMeeting = /\b(reuniao|agenda|agendar|call|demonstracao|demonstracao)\b/.test(normalized);
  const hasExplicitSchedule = /\b(agendad[ao]|confirmad[ao]|marcad[ao])\b/.test(normalized) && hasMeeting;
  const hasProposalSent = /\b(enviei|enviamos|segue|mandei)\b/.test(normalized) && hasProposal;
  const hasHumanRequest = /\b(falar com (uma )?pessoa|atendente|consultor|humano)\b/.test(normalized);
  const requestsProposal = /\b(?:(?:quero|preciso(?: de)?|gostaria de)(?:\s+(?:receber|ver|solicitar|pedir))?|(?:pode|podem)\s+(?:me\s+)?(?:enviar|mandar|passar|preparar|fazer))\s+(?:(?:um|uma|o|a)\s+)?(?:proposta|orcamento)\b/.test(normalized);
  const requestsMeeting = /\b(?:quero|preciso|gostaria|vamos|pode|podemos)\b.{0,60}\b(?:reuniao|agendar|call|demonstracao)\b/.test(normalized);
  const factualFieldCount = Object.values(input.fields).filter(Boolean).length;
  if (/\b(nao|talvez|se|poderia)\b/.test(normalized) || text.includes("?")) {
    return { nextAction: "", confidence: 0.4, reason: "sem_compromisso_comercial_confirmado", canAdvanceStage: false };
  }

  if (input.source === "agent" && hasProposalSent) {
    return {
      nextAction: "acompanhar_retorno_da_proposta",
      confidence: 0.9,
      reason: "responsavel_registrou_envio_de_proposta",
      canAdvanceStage: true,
    };
  }
  if (input.source === "agent" && hasExplicitSchedule) {
    return {
      nextAction: "agendar_proximo_passo",
      confidence: 0.9,
      reason: "responsavel_registrou_reuniao_agendada",
      canAdvanceStage: true,
    };
  }
  if (input.source === "client" && hasHumanRequest) {
    return {
      nextAction: "assumir_handoff_humano",
      confidence: 0.9,
      reason: "cliente_pediu_atendimento_humano",
      canAdvanceStage: false,
    };
  }
  if (input.source === "client" && requestsMeeting) {
    return {
      nextAction: "agendar_proximo_passo",
      confidence: 0.82,
      reason: "cliente_sinalizou_interesse_em_reuniao",
      canAdvanceStage: true,
    };
  }
  if (input.source === "client" && requestsProposal) {
    return {
      nextAction: "preparar_proposta_comercial",
      confidence: 0.8,
      reason: "cliente_sinalizou_interesse_em_proposta",
      canAdvanceStage: true,
    };
  }
  return {
    nextAction: factualFieldCount ? "aprofundar_oportunidade" : "",
    confidence: factualFieldCount ? 0.64 : 0.45,
    reason: factualFieldCount ? "fatos_comerciais_identificados" : "conversa_sem_fato_comercial_novo",
    canAdvanceStage: false,
  };
}

function buildFieldPatch(input: {
  fields: Record<string, string>;
  lead: Record<string, unknown>;
  messageId: string;
  chatId: string;
  source: "client" | "agent";
  evidence: Record<string, { messageId: string; excerpt: string; occurredAtMs: number; kind: string; enrichmentToken: string; sourceOrder?: string; sourceRevision?: string }>;
}) {
  const fields = input.fields;
  const existingCustom = input.lead.customFields && typeof input.lead.customFields === "object"
    ? { ...(input.lead.customFields as Record<string, unknown>) }
    : {};
  const existingEvidence = input.lead.aiFieldEvidence && typeof input.lead.aiFieldEvidence === "object"
    ? { ...(input.lead.aiFieldEvidence as Record<string, unknown>) }
    : {};
  const mappings: Array<[string, string]> = [
    ["nicho", "businessType"],
    ["objetivo_principal", "primaryGoal"],
    ["orcamento", "budgetBand"],
    ["urgencia", "urgency"],
    ["cidade", "city"],
    ["canais_atuais", "currentChannels"],
    ["tamanho_time", "teamSize"],
    ["servico_interesse", "serviceInterest"],
    ["decisor", "decisionMaker"],
    ["maturidade_digital", "digitalMaturity"],
    ["necessidade", "need"],
    ["prazo", "deadline"],
    ["objecao_principal", "dominantObjection"],
    ["email_para_minuta", "contractEmail"],
  ];

  let changed = false;
  const identityPatch: Record<string, unknown> = {};
  for (const [crmField, extractedField] of mappings) {
    const value = clean(fields[extractedField], 320);
    if (!value && !(extractedField === "budgetBand" && fields.budgetBand === "")) continue;
    const previous = clean(existingCustom[crmField], 320);
    const priorEvidence = existingEvidence[`custom.${crmField}`] as Record<string, unknown> | undefined;
    const evidence = input.evidence[extractedField];
    // Keep legacy/manual values without provenance; older jobs cannot overwrite newer facts.
    const sameEvidence = previous === value && priorEvidence?.messageId === evidence?.messageId &&
      priorEvidence?.sourceOrder === evidence?.sourceOrder && priorEvidence?.sourceRevision === evidence?.sourceRevision;
    const previousAt = Number(priorEvidence?.occurredAtMs || 0);
    const olderEvidence = evidence && (previousAt > evidence.occurredAtMs ||
      (previousAt === evidence.occurredAtMs && typeof priorEvidence?.sourceOrder === "string" &&
        typeof evidence.sourceOrder === "string" && priorEvidence.sourceOrder > evidence.sourceOrder));
    if (!evidence || !qualificationEvidenceAllowsUpdate(priorEvidence, evidence.sourceOrder) ||
        (previous && !priorEvidence) || olderEvidence || sameEvidence) continue;
    existingCustom[crmField] = value;
    existingEvidence[`custom.${crmField}`] = {
      ...(priorEvidence?.automaticAfter ? { automaticAfter: priorEvidence.automaticAfter } : {}),
      value,
      chatId: input.chatId,
      source: input.source === "client" ? "customer_message" : "human_commitment",
      messageId: evidence.messageId,
      excerpt: evidence.excerpt,
      occurredAtMs: evidence.occurredAtMs,
      contentKind: evidence.kind,
      enrichmentToken: evidence.enrichmentToken || null,
      sourceOrder: evidence.sourceOrder || null,
      sourceRevision: evidence.sourceRevision || null,
      updatedAt: FieldValue.serverTimestamp(),
    };
    changed = true;
  }

  const company = clean(fields.company, 180), companyEvidence = input.evidence.company;
  const priorCompany = existingEvidence.empresa as Record<string, unknown> | undefined;
  if (input.source === "client" && company && companyEvidence && !clean(input.lead.empresa, 180) &&
      qualificationEvidenceAllowsUpdate(priorCompany, companyEvidence.sourceOrder)) {
    identityPatch.empresa = company;
    existingEvidence.empresa = { ...(priorCompany?.automaticAfter ? { automaticAfter: priorCompany.automaticAfter } : {}),
      value: company, chatId: input.chatId, source: "customer_message", messageId: companyEvidence.messageId,
      excerpt: companyEvidence.excerpt, occurredAtMs: companyEvidence.occurredAtMs, contentKind: companyEvidence.kind,
      enrichmentToken: companyEvidence.enrichmentToken || null, sourceOrder: companyEvidence.sourceOrder || null,
      sourceRevision: companyEvidence.sourceRevision || null, updatedAt: FieldValue.serverTimestamp() };
    changed = true;
  }
  return changed ? { ...identityPatch, customFields: existingCustom, aiFieldEvidence: existingEvidence } : {};
}

/**
 * Observes a conversation without replying to the customer. This deliberately
 * stays active while a human has paused automatic replies: pausing a bot must
 * never mean losing the commercial record of the conversation.
 */
export async function observeConversationCommercialState(input: {
  tenantId: string;
  chatId: string;
  messageId: string;
  actorId?: string | null;
  actorName?: string | null;
  expectedSourceBinding?: ObservationSourceBinding;
}) {
  const identity = crmObservationIdentity(input);
  if (!identity) return { observed: false, reason: "invalid_input" };
  const { tenantId, chatId, messageId } = identity;

  const [chatSnap, sourceMessageSnap] = await Promise.all([
    adminDb.collection("chats").doc(chatId).get(),
    adminDb.collection("messages").doc(messageId).get(),
  ]);
  if (!chatSnap.exists || !sourceMessageSnap.exists) return { observed: false, reason: "chat_or_message_missing" };
  if (input.expectedSourceBinding && (input.expectedSourceBinding.messageGeneration !== observationSnapshotVersion(sourceMessageSnap.createTime) ||
      input.expectedSourceBinding.messageRevision !== observationSnapshotVersion(sourceMessageSnap.updateTime) ||
      input.expectedSourceBinding.chatGeneration !== observationSnapshotVersion(chatSnap.createTime))) return { observed: false, reason: "conversation_commercial_context_changed" };

  const chat = chatSnap.data() as Record<string, unknown>;
  const sourceMessage = sourceMessageSnap.data() as Record<string, unknown>;
  const leadId = clean(chat.leadId, 180) || clean(sourceMessage.leadId, 180);
  const source = sender(sourceMessage.sender);
  if (clean(chat.tenantId, 180) !== tenantId || clean(sourceMessage.tenantId, 180) !== tenantId || clean(sourceMessage.chatId, 180) !== chatId || chat.isGroup === true || chat.conversationType === "group" || !leadId || source === "system") {
    return { observed: false, reason: "no_commercial_lead" };
  }
  if (isUndeliveredConversationTurn({ sender: source, deliveryStatus: conversationDeliveryStatus(sourceMessage) })) {
    return { observed: false, reason: "outbound_not_accepted" };
  }

  const commercialTarget = await getUnambiguousConversationLead({ tenantId, chatId });
  if (!commercialTarget.ok) return { observed: false, reason: commercialTarget.reason };
  if (!messageInCommercialTarget(sourceMessageSnap, commercialTarget)) return { observed: false, reason: "conversation_commercial_context_changed" };
  if (input.expectedSourceBinding && !sameObservationOccurrence(input.expectedSourceBinding, observationSourceBinding(sourceMessageSnap, chatSnap, commercialTarget)))
    return { observed: false, reason: "conversation_commercial_context_changed" };
  if (commercialTarget.leadId !== leadId || (clean(sourceMessage.leadId, 180) && sourceMessage.leadId !== leadId)) {
    return { observed: false, reason: "conversation_commercial_context_changed" };
  }
  const conversationFence: ConversationCommercialFence = { tenantId, chatId, leadId, leadGeneration: commercialTarget.generation,
    chatGeneration: commercialTarget.chatGeneration, contactId: commercialTarget.contactId, contactGeneration: commercialTarget.contactGeneration,
    messageId, messageVersion: sourceMessageSnap.updateTime!, ...(commercialTarget.selectionId ? { selectionId: commercialTarget.selectionId } : {}) };
  // Empty voice notes disappear from normalizeMessages. Without this guard,
  // a previous purchase request becomes the latest signal all over again.
  // A successful transcription reopens the observation atomically.
  const sourceContent = observedMessageContent(sourceMessage, sourceMessageSnap.createTime);
  if (source === "client" && String(sourceMessage.type).toLowerCase() === "audio" &&
      sourceContent.kind !== "audio_transcription" && !sourceContent.text.trim()) {
    return { observed: false, reason: "audio_transcript_unavailable" };
  }
  const sourceRevision = observationSnapshotVersion(sourceMessageSnap.updateTime);
  const observationWriteToken = randomUUID();
  const observationIdentity = commercialObservationReceiptIdentity({ tenantId, chatId, leadId, messageId,
    messageGeneration: observationSnapshotVersion(sourceMessageSnap.createTime), chatGeneration: observationSnapshotVersion(commercialTarget.chatGeneration),
    leadGeneration: observationSnapshotVersion(commercialTarget.generation), contactId: commercialTarget.contactId,
    contactGeneration: observationSnapshotVersion(commercialTarget.contactGeneration), sourceRevision,
    ...(commercialTarget.selectionId ? { selectionId: commercialTarget.selectionId } : {}) });
  const observationRef = adminDb.collection("crm_conversation_observations").doc(observationIdentity.receiptId);
  const eventRef = adminDb.collection("leads").doc(leadId).collection("events").doc(observationIdentity.eventId);

  const leadSnap = await adminDb.collection("leads").doc(leadId).get();
  if (!leadSnap.exists || clean(leadSnap.data()?.tenantId, 180) !== tenantId) {
    return { observed: false, reason: "lead_missing" };
  }

  const sourceTime = timestamp(sourceMessage.createdAt || sourceMessage.receivedAt);
  if (!sourceTime) return { observed: false, reason: "source_timestamp_missing" };
  const messagesSnap = await adminDb.collection("messages").where("tenantId", "==", tenantId)
    .where("chatId", "==", chatId).where("createdAt", "<=", new Date(sourceTime))
    .orderBy("createdAt", "desc").limit(80).get();
  const eligibleSources: FirebaseFirestore.DocumentSnapshot[] = messagesSnap.docs.filter(message => messageInCommercialTarget(message, commercialTarget));
  // A legacy numeric date may not match the timestamp-typed window query.
  // The exact, version-checked source is still part of this observation.
  if (!eligibleSources.some(message => message.id === sourceMessageSnap.id)) eligibleSources.push(sourceMessageSnap);
  if (source === "agent" && sourceMessage.aiGenerated === true && sourceMessage.aiSourceMessageId) {
    const origin = eligibleSources.find(doc => doc.id === sourceMessage.aiSourceMessageId);
    const row = origin?.data();
    if (row?.sender === "client" && String(row.type).toLowerCase() === "audio" &&
        observedMessageContent(row, origin?.createTime).kind !== "audio_transcription") {
      return { observed: false, reason: "audio_transcript_unavailable" };
    }
  }
  const timeline = normalizeMessages(eligibleSources);
  const sourceIndex = timeline.findIndex(message => message.id === messageId);
  const conversation = sourceIndex >= 0 ? timeline.slice(0, sourceIndex + 1) :
    timeline.filter(message => timestamp(message.createdAt) < sourceTime);
  const sourceText = clean(sourceContent.text, 4000);
  const latestBuyer = conversation.findLast(message => message.sender === "client");
  const timingMessage = source === "client" ? sourceMessageSnap : sourceMessage.aiGenerated === true && latestBuyer?.id === sourceMessage.aiSourceMessageId
    ? eligibleSources.find(doc => doc.id === latestBuyer?.id)
    : undefined;
  const timingRow = timingMessage?.data();
  const timingContent = timingRow && observedMessageContent(timingRow, timingMessage?.createTime);
  const timingKind = timingContent && classifyConversationTurn(timingContent.text, String(timingRow?.type || "text"),
    timingContent.kind === "audio_transcription").kind;
  const customerControlsTiming = timingKind === "decision_pause" || timingKind === "customer_callback";
  let buyerIntent: BuyerIntent | null = null;
  for (const item of conversation) {
    if (item.sender !== "client") continue;
    const detected = detectBuyerIntent(item.text), snapshot = eligibleSources.find(doc => doc.id === item.id);
    if (!detected || !snapshot?.createTime || !snapshot.updateTime) continue;
    buyerIntent = { schemaVersion: 1, ...detected, source: "customer_message", tenantId, leadId, chatId, messageId: item.id,
      messageVersion: intentVersion(snapshot.updateTime), messageGeneration: intentVersion(snapshot.createTime),
      leadGeneration: intentVersion(commercialTarget.generation), chatGeneration: intentVersion(commercialTarget.chatGeneration), selectionId: commercialTarget.selectionId || null,
      contactId: commercialTarget.contactId, contactGeneration: commercialTarget.contactGeneration ? intentVersion(commercialTarget.contactGeneration) : null,
      occurredAtMs: timestamp(item.createdAt), sourceOrder: `${String(snapshot.createTime.seconds).padStart(12, "0")}:${String(snapshot.createTime.nanoseconds).padStart(9, "0")}` };
  }
  const extracted: Record<string, string> = {};
  const evidence: Record<string, { messageId: string; excerpt: string; occurredAtMs: number; kind: string; enrichmentToken: string; sourceOrder?: string; sourceRevision?: string }> = {};
  let contractContextMessageIds: string[] = [];
  let budgetPromptId: string | undefined;
  for (const [index, item] of conversation.entries()) {
    if (item.sender !== "client") continue;
    const fields = extractObservedCommercialFacts(item.text);
    const company = extractObservedBuyerCompany(item.text);
    if (company) fields.company = company;
    const prompt = conversation[index - 1];
    const contextualBudget = fields.budgetBand === undefined ? readContextualBuyerBudget(item.text, prompt) : undefined;
    if (contextualBudget !== undefined) fields.budgetBand = contextualBudget;
    if (fields.budgetBand !== undefined) budgetPromptId = contextualBudget === undefined ? undefined : prompt.id;
    const contractContact = item.kind === "text" ? readContractContactFollowUp(conversation, index) : null;
    if (contractContact) {
      fields.contractEmail = contractContact.email;
      contractContextMessageIds = contractContact.contextMessageIds;
    }
    for (const [field, value] of Object.entries(fields)) {
      extracted[field] = value;
      evidence[field] = { messageId: item.id, excerpt: item.text, occurredAtMs: timestamp(item.createdAt), kind: item.kind, enrichmentToken: item.enrichmentToken };
    }
  }
  // Do not bridge an uncertain delivery by giving the extractor an apparently adjacent older prompt.
  const semanticTurns = conversation.slice(conversation.findLastIndex(isUnconfirmedConversationTurn) + 1);
  const semanticIds = new Set(semanticTurns.map(item => item.id));
  const semanticInput = { fence: conversationFence, snapshots: eligibleSources.filter(snapshot => semanticIds.has(snapshot.id)),
    messages: semanticTurns.map(item => ({ id: item.id, sender: item.sender as "client" | "agent", text: item.text, kind: item.kind as SemanticMessage["kind"],
      deliveryStatus: item.sender === "client" ? "" : item.deliveryStatus })) };
  const readSource = { messageId, chatId, occurredAtMs: sourceTime, sourceCreatedAtMs: sourceMessageSnap.createTime!.toMillis(),
    sourceRevision: `${sourceMessageSnap.updateTime!.seconds}:${sourceMessageSnap.updateTime!.nanoseconds}`,
    sourceOrder: `${String(sourceMessageSnap.createTime!.seconds).padStart(12, "0")}:${String(sourceMessageSnap.createTime!.nanoseconds).padStart(9, "0")}` };
  let semantic: Awaited<ReturnType<typeof observeSemanticCommercialFacts>>;
  try { semantic = await observeSemanticCommercialFacts(semanticInput); }
  catch (error) {
    await recordCommercialReadFailure(conversationFence, { ...readSource, status: "needs_review" });
    throw error;
  }
  const readState = { ...readSource, status: commercialReadStatus({ mediaType: String(sourceMessage.type || "text").toLowerCase(),
    mediaError: !!sourceMessage.aiMediaProcessError,
    mediaInterpreted: hasCurrentInboundEnrichment(sourceMessage, sourceMessageSnap.createTime) &&
      (sourceContent.kind === "audio_transcription" || !!sourceContent.mediaContext && !String(sourceMessage.aiMultimodalSummary || "").startsWith("[")),
    semanticStatus: semantic.status }) };
  if (semantic.status === "context_changed") return { observed: false, reason: "conversation_commercial_context_changed", leadId };
  const positions = new Map(conversation.map((item, index) => [item.id, index]));
  for (const fact of semantic.facts) {
    const item = conversation.find(item => item.id === fact.messageId);
    const previousIndex = positions.get(evidence[fact.field]?.messageId);
    const incomingIndex = positions.get(fact.messageId);
    if (!item || incomingIndex === undefined || (previousIndex !== undefined &&
        (previousIndex > incomingIndex || (previousIndex === incomingIndex && fact.field === "budgetBand")))) continue;
    const previousTurn = conversation[incomingIndex - 1];
    if (fact.field === "budgetBand" && previousTurn && isUnconfirmedConversationTurn(previousTurn)) continue;
    extracted[fact.field] = fact.value;
    evidence[fact.field] = { messageId: fact.messageId, excerpt: fact.excerpt, occurredAtMs: timestamp(item.createdAt), kind: fact.kind, enrichmentToken: item.enrichmentToken };
    if (fact.field === "budgetBand") budgetPromptId = undefined;
  }
  const observation = inferObservation({
    source: source === "client" ? "client" : "agent",
    text: sourceText,
    fields: source === "client" ? Object.fromEntries(Object.entries(extracted).filter(([field]) => evidence[field]?.messageId === messageId)) : {},
  });
  let canAdvanceStage = false;
  const writeResult = await adminDb.runTransaction(async (transaction) => {
    if (!await matchesConversationCommercialFence(transaction, conversationFence)) return "context_changed";
    if (!await semanticObservationStillCurrent(transaction, semanticInput, semantic)) return "context_changed";
    const [receipt, freshLead, previousEvent] = await Promise.all([
      transaction.get(observationRef),
      transaction.get(adminDb.collection("leads").doc(leadId)),
      transaction.get(eventRef),
    ]);
    if (receipt.exists && (receipt.data()?.identityVersion !== 2 || receipt.data()?.tenantId !== tenantId ||
        receipt.data()?.chatId !== chatId || receipt.data()?.leadId !== leadId || receipt.data()?.messageId !== messageId ||
        receipt.data()?.messageGeneration !== observationSnapshotVersion(sourceMessageSnap.createTime) ||
        receipt.data()?.chatGeneration !== observationSnapshotVersion(commercialTarget.chatGeneration) ||
        receipt.data()?.leadGeneration !== observationSnapshotVersion(commercialTarget.generation) ||
        receipt.data()?.contactId !== commercialTarget.contactId || receipt.data()?.contactGeneration !== observationSnapshotVersion(commercialTarget.contactGeneration) ||
        (receipt.data()?.selectionId || "") !== (commercialTarget.selectionId || "")))
      throw new Error("CRM_OBSERVATION_RECEIPT_IDENTITY_CONFLICT");
    if (receipt.exists && receipt.data()?.tenantId === tenantId && receipt.data()?.chatId === chatId && receipt.data()?.leadId === leadId &&
        receipt.data()?.messageId === messageId && receipt.data()?.sourceRevision === sourceRevision && clean(receipt.data()?.status, 40) === "completed" &&
        clean(receipt.data()?.enrichmentToken, 180) === sourceContent.enrichmentToken &&
        clean(receipt.data()?.semanticRunId, 100) === (semantic.runId || "")) return "already_observed";
    if (!freshLead.exists || clean(freshLead.data()?.tenantId, 180) !== tenantId) throw new Error("Lead comercial nao encontrado para observacao.");
    let commerceContextPatch: (ReturnType<typeof applySelectedCatalogSize> & { selectionEvidence: {
      messageId: string; occurredAt: string; source: "customer_message" } }) | null = null;
    let commerceInterestPatch: Record<string, unknown> | null = null;
    // A human can own replies while the customer changes the selected variant.
    // Reconcile only the same chat, active commercial selection and exact source.
    if (source === "client" && (sourceContent.kind === "text" || sourceContent.kind === "audio_transcription")) {
      const intent = selectedCatalogIntent(sourceText);
      if (intent?.kind === "size") {
        const currentChat = await transaction.get(adminDb.collection("chats").doc(chatId));
        const currentContext = usableCommerceContext(currentChat.data()?.commerceConversationContext);
        const interest = freshLead.data()?.commerceInterest;
        const boundToActive = currentContext?.leadId === leadId
          && (currentContext?.commercialSelectionId || "") === (commercialTarget.selectionId || "");
        const legacyInterestMatches = !currentContext?.leadId && !currentContext?.commercialSelectionId
          && interest?.chatId === chatId && interest?.productId === currentContext?.productId
          && interest?.connectionId === currentContext?.connectionId;
        const contextAt = Date.parse(currentContext?.updatedAt || "");
        const observedAt = sourceMessageSnap.createTime!.toMillis();
        if (currentContext?.productId && !currentContext.pendingProducts && Number.isFinite(contextAt)
          && observedAt > contextAt && sourceTime > contextAt
          && (boundToActive || legacyInterestMatches)
          && (!commercialTarget.selectedAfter || contextAt > commercialTarget.selectedAfter.toMillis())) {
          const revised = applySelectedCatalogSize(currentContext, intent.value, new Date(observedAt).toISOString());
          if (revised !== currentContext) {
            commerceContextPatch = { ...revised, selectionEvidence: {
              messageId, occurredAt: new Date(observedAt).toISOString(), source: "customer_message" as const,
            } };
            commerceInterestPatch = { ...(legacyInterestMatches ? interest : {}), ...commerceContextPatch,
              source: "shopify_live", chatId, variantId: null, status: "customer_selection_unverified", messageId };
          }
        }
      }
    }
    const evidenceIds = new Set([...Object.values(evidence).map(item => item.messageId), ...contractContextMessageIds]);
    if (buyerIntent) evidenceIds.add(buyerIntent.messageId);
    if (customerControlsTiming && timingMessage) evidenceIds.add(timingMessage.id);
    if (budgetPromptId) evidenceIds.add(budgetPromptId);
    const evidenceSources = eligibleSources.filter(doc => evidenceIds.has(doc.id));
    if (evidenceSources.length) {
      const currentSources = await transaction.getAll(...evidenceSources.map(doc => doc.ref));
      if (currentSources.some((doc, index) => !doc.exists || !evidenceSources[index].createTime || !evidenceSources[index].updateTime ||
          !doc.createTime?.isEqual(evidenceSources[index].createTime!) || !doc.updateTime?.isEqual(evidenceSources[index].updateTime!))) return "context_changed";
    }
    const priorIntent = readBuyerIntent(freshLead.data() || {});
    const priorSource = priorIntent ? await transaction.get(adminDb.collection("messages").doc(priorIntent.messageId)) : null;
    const priorValid = priorIntent && priorIntent.tenantId === tenantId && priorIntent.leadId === leadId &&
      await matchesConversationCommercialFence(transaction, buyerIntentFence(priorIntent)) && priorSource && buyerIntentSourceMatches(priorIntent, priorSource);
    const newerIntent = buyerIntent && (!priorValid || buyerIntent.messageId === priorIntent!.messageId ||
      buyerIntent.occurredAtMs > priorIntent!.occurredAtMs || buyerIntent.occurredAtMs === priorIntent!.occurredAtMs && buyerIntent.sourceOrder >= priorIntent!.sourceOrder);
    const intentPatch = newerIntent ? { aiBuyerIntent: buyerIntent } : !priorValid && priorIntent ? { aiBuyerIntent: FieldValue.delete() } : {};
    for (const item of Object.values(evidence)) {
      const original = evidenceSources.find(doc => doc.id === item.messageId);
      if (original?.createTime) item.sourceOrder = `${String(original.createTime.seconds).padStart(12, "0")}:${String(original.createTime.nanoseconds).padStart(9, "0")}`;
      if (original?.updateTime) item.sourceRevision = `${original.updateTime.seconds}:${original.updateTime.nanoseconds}`;
    }
    canAdvanceStage = !customerControlsTiming && observation.canAdvanceStage && sourceMessage.aiGenerated !== true && sourceMessage.automationGenerated !== true &&
      sourceTime >= timestamp(freshLead.data()?.aiLastConversationObservedMessageAt);
    const fieldPatch = buildFieldPatch({
      fields: extracted,
      lead: freshLead.data() as Record<string, unknown>,
      messageId,
      chatId,
      // Extract facts from customer messages only. Agent messages may
      // record commitments, but must never become evidence for customer facts.
      source: "client",
      evidence,
    });
    const readProjection = await projectCommercialReadIssues(transaction, freshLead.ref, freshLead.data()?.aiCommercialReadState, readState,
      `${freshLead.createTime!.seconds}:${freshLead.createTime!.nanoseconds}`);
    if (commerceContextPatch) transaction.update(adminDb.collection("chats").doc(chatId), { commerceConversationContext: commerceContextPatch });
    transaction.set(adminDb.collection("leads").doc(leadId), {
      ...fieldPatch,
      ...intentPatch,
      ...(commerceInterestPatch ? { commerceInterest: commerceInterestPatch } : {}),
      aiCommercialReadState: readProjection,
      ...(sourceContent.mediaContext && source === "client" && sourceTime >= timestamp(freshLead.data()?.aiLatestMediaInsight?.occurredAtMs) ? {
        aiLatestMediaInsight: { ...sourceContent.mediaContext, messageId, chatId, sourceOrder: readSource.sourceOrder, sourceRevision: readSource.sourceRevision, occurredAtMs: sourceTime, enrichmentToken: sourceContent.enrichmentToken },
      } : {}),
      aiLastConversationObservedAt: FieldValue.serverTimestamp(),
      ...(sourceTime >= timestamp(freshLead.data()?.aiLastConversationObservedMessageAt) ? {
        aiLastConversationMessageId: messageId, aiLastConversationSource: source,
      } : {}),
      ...(observation.nextAction && sourceTime >= timestamp(freshLead.data()?.aiLastConversationObservedMessageAt)
        ? { aiNextAction: observation.nextAction } : {}),
      aiLastConversationObservedMessageAt: new Date(Math.max(sourceTime, timestamp(freshLead.data()?.aiLastConversationObservedMessageAt))),
      ...(sourceTime >= timestamp(freshLead.data()?.aiLastConversationObservedMessageAt) ? { aiConversationObservation: {
        reason: observation.reason,
        confidence: observation.confidence,
        source,
        evidenceMessageId: messageId,
        updatedAt: FieldValue.serverTimestamp(),
      } } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(observationRef, {
      observationWriteToken,
      identityVersion: 2, sourceRevision,
      ...(commercialTarget.selectionId ? { selectionId: commercialTarget.selectionId } : {}),
      messageGeneration: observationSnapshotVersion(sourceMessageSnap.createTime),
      chatGeneration: observationSnapshotVersion(commercialTarget.chatGeneration), leadGeneration: observationSnapshotVersion(commercialTarget.generation),
      contactId: commercialTarget.contactId, contactGeneration: observationSnapshotVersion(commercialTarget.contactGeneration),
      tenantId,
      chatId,
      leadId,
      messageId,
      source,
      reason: observation.reason,
      confidence: observation.confidence,
      nextAction: observation.nextAction,
      extractedFields: extracted,
      enrichmentToken: sourceContent.enrichmentToken,
      contentKind: sourceContent.kind,
      semanticStatus: semantic.status,
      semanticRunId: semantic.runId || null,
      actorId: input.actorId || null,
      actorName: input.actorName || null,
      status: "crm_written",
      attempts: FieldValue.increment(1),
      createdAt: receipt.exists ? receipt.data()?.createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(adminDb.collection("ai_logs").doc(observationIdentity.logId), {
      tenantId,
      chatId,
      leadId,
      messageId,
      decision: "observe",
      ...(commercialTarget.selectionId ? { selectionId: commercialTarget.selectionId } : {}),
      reason: observation.reason,
      confidence: observation.confidence,
      nextAction: observation.nextAction,
      provider: "altum_crm_observer",
      model: "commercial_observer_v1",
      source,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    transaction.set(eventRef, {
      tenantId, chatId, sourceRevision, messageGeneration: observationSnapshotVersion(sourceMessageSnap.createTime),
      type: "crm_conversation_observed",
      title: "Inteligencia comercial atualizou o CRM",
      detail: observation.nextAction
        ? `Origem: ${source}. Proxima acao: ${observation.nextAction.replaceAll("_", " ")}.`
        : `Origem: ${source}. Nenhuma acao comercial nova foi inferida.`,
      reasonCode: observation.reason,
      evidenceMessageId: messageId,
      confidence: observation.confidence,
      actorId: input.actorId || "crm_conversation_observer",
      actorName: input.actorName || "Inteligencia Comercial Altum",
      createdAt: previousEvent.exists ? previousEvent.data()?.createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
    }, { merge: true });
    return "written";
  });
  if (writeResult !== "written") return { observed: false, reason: writeResult === "context_changed" ? "conversation_commercial_context_changed" : writeResult, leadId };

  const analysis = await syncLeadCommercialState({
    tenantId,
    leadId,
    actorId: input.actorId || "crm_conversation_observer",
    actorName: input.actorName || "Inteligencia Comercial Altum",
    allowStageAdvance: canAdvanceStage,
    customerControlsTiming,
    preserveManualScore: true,
    conversationFence,
  });
  // The facts receipt stays crm_written. The durable observation worker retries
  // derivation; a concurrent edit is not a completed commercial projection.
  if (!analysis) {
    if (!await adminDb.runTransaction(tx => matchesConversationCommercialFence(tx, conversationFence), { readOnly: true })) return { observed: false, reason: "conversation_commercial_context_changed", leadId };
    throw new Error("CRM_SNAPSHOT_CONFLICT: atualizar analise antes de concluir a observacao.");
  }
  const completed = await adminDb.runTransaction(async tx => {
    if (!await matchesConversationCommercialFence(tx, conversationFence)) return false;
    const currentReceipt = await tx.get(observationRef);
    if (currentReceipt.data()?.observationWriteToken !== observationWriteToken || currentReceipt.data()?.sourceRevision !== sourceRevision ||
        currentReceipt.data()?.tenantId !== tenantId || currentReceipt.data()?.chatId !== chatId || currentReceipt.data()?.leadId !== leadId) return false;
    tx.set(observationRef, { status: "completed", completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
  if (!completed) return { observed: false, reason: "conversation_commercial_context_changed", leadId };

  return {
    observed: true,
    leadId,
    nextAction: observation.nextAction,
    advancedStage: analysis.stageAdvanced,
  };
}
