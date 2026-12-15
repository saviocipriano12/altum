import { createHash } from "node:crypto";
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { parseAiConfig, KbDoc } from "./agent";
import { runConversationAgent, type ConversationAgentResult } from "./router";
import { compileTenantAiContext } from "./tenant-context";
import { classifyConversationTurn, requestsHumanHandoff } from "./conversation-policy";
import { composeAiResponse } from "./response-composer";
import { readConversationThroughSource, conversationMessageSender } from "./conversation-history";
import { boundedConversationText, conversationDeliveryStatus } from "./conversation-context";
import { getConversationRuntimeState } from "./runtime-state";
import { completeHandlerEffects, prepareHandlerHandoffEffects, resumeHandlerEffects, type HandlerEffect } from "./handler-continuation";
import { deliverAiConversationText } from "./text-delivery";
import { deliverAiConversationVoice } from "./voice-delivery";
import { AiVoicePreparationError } from "./voice-delivery-errors";
import { aiOutboundContextDigest, checkedRelationshipFence, AiOutboundContextChanged } from "./outbound-conversation-context";
import { readMatchingRelationshipFenceTarget, type ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";

type Config = ReturnType<typeof parseAiConfig>;
type Payload = { version: 1; fence: ConversationRelationshipFence; text: string; decision: "respond" | "handoff"; reason: string;
  summary: string; provider: ConversationAgentResult["provider"]; model: string; inputTokens: number; outputTokens: number; estimatedCostUsd: number };
const clean = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const instruction = "Atendimento sem negociação selecionada. Resolva a dúvida atual com as informações publicadas da empresa. Não aplique perguntas de qualificação, não recupere orçamento de uma compra antiga e não pressione uma venda. Não pode criar proposta, cobrança, pagamento, reunião ou modificar o CRM. Nunca afirme que executou algo sem confirmação. Se precisar consultar uma compra, peça apenas o identificador necessário e encaminhe para a equipe; não presuma qual pedido é. Se surgir intenção de nova compra ou reunião, encaminhe para um vendedor com o contexto. Responda primeiro e faça no máximo uma pergunta útil, sem repetir informações já dadas.";
function checkedPayload(row: FirebaseFirestore.DocumentData, fence: ConversationRelationshipFence): Payload {
  const payload = row.payload as Payload;
  if (!payload || payload.version !== 1 || !["respond", "handoff"].includes(payload.decision) || typeof payload.text !== "string" || !payload.text.trim() || payload.text.length > 2400 ||
      typeof payload.summary !== "string" || typeof payload.reason !== "string" || row.digest !== aiOutboundContextDigest(payload) ||
      aiOutboundContextDigest(checkedRelationshipFence(payload.fence)) !== aiOutboundContextDigest(fence)) throw new AiOutboundContextChanged();
  return payload;
}

/** Support shares the durable reply/turn machinery, but has no commercial
 * target or CRM tool. Model suggestions cannot grant one. */
export async function handleRelationshipMessage(input: {
  tenantId: string; chatId: string; messageId: string; fence: ConversationRelationshipFence;
  chat: DocumentSnapshot; source: DocumentSnapshot; inboundText: string; config: Config; knowledge: KbDoc[];
  useProvider: boolean; shouldRespond: boolean; logDocId: string;
}) {
  const { tenantId, chatId, messageId, config, fence } = input, context = { tenantId, chatId, messageId };
  const valid = () => adminDb.runTransaction(tx => readMatchingRelationshipFenceTarget(tx, fence), { readOnly: true });
  if (!await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
  const planRef = adminDb.collection("ai_relationship_turns").doc(createHash("sha256").update(JSON.stringify([tenantId, chatId, messageId])).digest("hex"));
  const previous = await planRef.get();
  let payload: Payload;
  if (previous.exists) payload = checkedPayload(previous.data()!, fence);
  else {
    const [history, memory] = await Promise.all([
      readConversationThroughSource({ ...context, source: input.source, chatBornAt: input.chat.createTime, relationshipFence: fence }),
      getConversationRuntimeState(tenantId, chatId, undefined, fence),
    ]);
    if (!history.length || !await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
    const conversation = history.map(row => ({ id: row.id, text: boundedConversationText(String(row.get("text") || row.get("aiNormalizedText") || "")),
      sender: conversationMessageSender(row.get("sender")), deliveryStatus: conversationDeliveryStatus(row.data()!) }));
    const time = (row: DocumentSnapshot) => { const value = row.get("createdAt") || row.get("receivedAt"); return value?.toMillis?.() || (value instanceof Date ? value.getTime() : typeof value === "number" ? value : 0); };
    const previousConfirmed = history.slice(0, -1).reverse().find(row => row.get("sender") === "agent" && ["sent", "delivered", "read"].includes(conversationDeliveryStatus(row.data()!)));
    const hoursSinceLastConfirmedMessage = previousConfirmed && time(input.source) && time(previousConfirmed) ? Math.max(0, Math.floor((time(input.source) - time(previousConfirmed)) / 3_600_000)) : undefined;
    const turn = classifyConversationTurn(input.inboundText, String(input.source.get("type") || "text"), Boolean(input.source.get("aiNormalizedText")));
    const purchase = /\b(quero|vou|podemos|pode)\s+(comprar|fechar|contratar|agendar|marcar)|\b(reuniao|reunião|falar com.*vendedor)\b/i.test(input.inboundText);
    const human = requestsHumanHandoff(input.inboundText) || purchase || turn.kind === "customer_callback";
    const knowledge = input.knowledge.filter(doc => doc.type !== "catalog");
    let model: ConversationAgentResult | null = null;
    if (!human && input.useProvider && !["greeting", "relational", "decision_pause"].includes(turn.kind)) {
      const tenantContext = compileTenantAiContext({ tenantId, agentName: config.agentName, assistantRole: "support", businessSummary: config.businessSummary,
        objective: "Resolver a solicitação atual e encaminhar o que exigir a equipe.", toneOfVoice: config.toneOfVoice, commercialBrain: {}, guardrails: [...config.guardrails, instruction], mandatoryQuestions: [], escalationTopics: config.escalationTopics });
      const result = await runConversationAgent({ ...context, inboundText: input.inboundText, inboundMessageId: messageId,
        agentName: config.agentName, assistantRole: "support", tenantContext, tenantContextConfigured: config.tenantContextConfigured, hoursSinceLastConfirmedMessage,
        supervisorInstruction: instruction, runtimeStateSummary: memory?.summary || memory?.memorySummary || undefined,
        channel: String(input.chat.get("channel") || "whatsapp"), messageType: String(input.source.get("type") || "text"),
        contactName: clean(input.chat.get("contactName"), 80), toneOfVoice: config.toneOfVoice, businessSummary: config.businessSummary,
        objective: "Resolver a solicitação de suporte atual.", guardrails: [...config.guardrails, instruction], mandatoryQuestions: [], escalationTopics: config.escalationTopics,
        playbookOffers: [], playbookScripts: [], tier: config.tier, autonomyMode: config.autonomyMode, reasoningLevel: config.reasoningLevel,
        responseStyle: config.responseStyle, conversation, kbDocs: knowledge, preferredProviders: config.preferredProviders }, config.runtimePolicy);
      model = result.result;
    }
    if (!await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
    let handoff = human || model?.decision === "handoff" || !model?.responseText && !["greeting", "relational", "decision_pause"].includes(turn.kind);
    const draft = handoff ? "Vou encaminhar seu pedido à equipe, com o contexto desta conversa, para ajudar você a continuar."
      : turn.kind === "greeting" ? "Olá! Como posso ajudar?" : turn.kind === "relational" ? "Por nada! Se precisar, estou por aqui."
      : turn.kind === "decision_pause" ? "Tudo bem. Quando quiser, pode retomar por aqui." : model!.responseText!;
    const composed = handoff ? null : composeAiResponse({ inboundText: input.inboundText, draftText: draft, channel: String(input.chat.get("channel") || "whatsapp"),
      assistantRole: "support", decision: "respond", responseGoal: "resolver_duvida", previousOutboundText: memory?.lastOutboundText, allowUrls: false });
    const stalled = composed?.receipt.transformations.includes("repeated_outbound_repaired") === true;
    if (stalled) handoff = true;
    const response = stalled ? "Vou encaminhar à equipe o que você já explicou, para continuar a análise sem repetir as mesmas orientações." : composed?.text || draft;
    payload = { version: 1, fence, text: clean(response || draft, 1800), decision: handoff ? "handoff" : "respond",
      reason: stalled ? "relationship_stalled_handoff" : handoff ? purchase ? "relationship_sales_handoff" : "relationship_support_handoff" : "relationship_support_response",
      summary: clean(model?.memorySummary || input.inboundText, 260), provider: model?.provider || "altum_rules", model: model?.model || "relationship_rules_v1",
      inputTokens: model?.inputTokens || 0, outputTokens: model?.outputTokens || 0, estimatedCostUsd: model?.estimatedCostUsd || 0 };
    payload = await adminDb.runTransaction(async tx => {
      if (!await readMatchingRelationshipFenceTarget(tx, fence)) throw new AiOutboundContextChanged();
      const existing = await tx.get(planRef);
      if (existing.exists) return checkedPayload(existing.data()!, fence);
      tx.create(planRef, { tenantId, chatId, messageId, payload, digest: aiOutboundContextDigest(payload), createdAt: FieldValue.serverTimestamp() });
      return payload;
    });
  }
  const sending = input.shouldRespond && !config.responsePaused && config.autonomyMode !== "copilot";
  const decision = sending ? payload.decision : "skip" as const;
  const effects: HandlerEffect[] = [
    { kind: "log", input: { logDocId: input.logDocId, data: { ...context, decision, reason: sending ? payload.reason : "relationship_suggestion_only", contextMode: "relationship",
      commercialSelectionId: fence.selectionId, inboundText: clean(input.inboundText, 1400), outboundText: sending ? payload.text : "", suggestedResponse: payload.text,
      provider: payload.provider, model: payload.model, handlerCompletionVersion: 1, aiGenerated: true } } },
    { kind: "usage", input: { ...context, scope: "conversation", provider: payload.provider, model: payload.model, agentId: "relationship_support", aiLogId: input.logDocId,
      decision, inputTokens: payload.inputTokens, outputTokens: payload.outputTokens, estimatedCostUsd: payload.estimatedCostUsd } },
    { kind: "runtime", input: { tenantId, chatId, relationshipFence: fence, leadId: null, sourceMessageId: messageId,
      sourceOccurredAtMs: input.source.createTime!.toMillis(), inboundText: input.inboundText, outboundText: sending ? payload.text : "", decision,
      reason: payload.reason, stage: payload.decision === "handoff" ? "handoff" : "discovery", summary: payload.summary, memorySummary: payload.summary, activeSpecialist: "support" } },
  ];
  if (sending && payload.decision === "handoff") {
    await prepareHandlerHandoffEffects({ ...context, result: { decision: "handoff", reason: payload.reason }, effects,
      delivery: { ...context, sourceMessageId: messageId, relationshipFence: fence, agentName: config.agentName, text: payload.text, authorizePause: true } });
    return (await resumeHandlerEffects(context))!;
  }
  if (sending) {
    const voice = config.voiceReplyEnabled && input.chat.get("channel") === "whatsapp" && (config.voiceReplyMode === "always" || input.source.get("type") === "audio");
    const delivery = { ...context, sourceMessageId: messageId, relationshipFence: fence, text: payload.text, agentName: config.agentName };
    if (voice) {
      try { await deliverAiConversationVoice({ ...delivery, voice: config.voiceReplyVoice, maxChars: config.voiceReplyMaxChars }); }
      catch (error) { if (!(error instanceof AiVoicePreparationError)) throw error; await deliverAiConversationText({ ...delivery, slot: "primary" }); }
    } else await deliverAiConversationText({ ...delivery, slot: "primary" });
  }
  await completeHandlerEffects({ ...context, result: { decision, reason: sending ? payload.reason : "relationship_suggestion_only" }, effects });
  return { decision, reason: sending ? payload.reason : "relationship_suggestion_only" };
}
