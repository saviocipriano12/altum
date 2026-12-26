import type { DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { parseAiConfig, KbDoc } from "./agent";
import { runConversationAgent, type ConversationAgentResult } from "./router";
import { compileTenantAiContext } from "./tenant-context";
import { classifyConversationTurn, requestsHumanHandoff } from "./conversation-policy";
import { composeAiResponse } from "./response-composer";
import { readConversationThroughSource, conversationMessageSender } from "./conversation-history";
import { containsPublishedAccessClaim } from "./published-access-scope";
import { boundedConversationText, conversationDeliveryStatus } from "./conversation-context";
import { getConversationRuntimeState } from "./runtime-state";
import { completeHandlerEffects, prepareHandlerHandoffEffects, resumeHandlerEffects, type HandlerEffect } from "./handler-continuation";
import { deliverAiConversationText } from "./text-delivery";
import { deliverAiVoiceTurn } from "./voice-delivery";
import { explicitCustomerResponseFormat, shouldPlanAudioResponse, type AiResponseFormatPreference } from "@/lib/ai-voice-policy";
import { conversationMessageContent } from "./customer-content";
import { conversationAudioTranscript } from "./inbound-enrichment-source";
import { AiOutboundContextChanged } from "./outbound-conversation-context";
import { readMatchingRelationshipFenceTarget, type ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";
import { relationshipResponsePlanRef, checkedRelationshipResponse, freezeRelationshipResponse, type RelationshipResponsePayload } from "./relationship-plan";

type Config = ReturnType<typeof parseAiConfig>;
const clean = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const instruction = "Atendimento sem negociação selecionada. Resolva a dúvida atual com as informações publicadas da empresa. Não aplique perguntas de qualificação, não recupere orçamento de uma compra antiga e não pressione uma venda. Não pode criar proposta, cobrança, pagamento, reunião ou modificar o CRM. Nunca afirme que executou algo sem confirmação. Se precisar consultar uma compra, peça apenas o identificador necessário e encaminhe para a equipe; não presuma qual pedido é. Se surgir intenção de nova compra ou reunião, encaminhe para um vendedor com o contexto. Responda primeiro e faça no máximo uma pergunta útil, sem repetir informações já dadas. Preserve o escopo das orientações publicadas: uma ação limitada a um site ou registro não autoriza alterar todos os sites ou registros. Não invente caminhos de menus que a documentação não fornece; explique a ação documentada sem ampliar seus efeitos.";

/** Support shares the durable reply/turn machinery, but has no commercial
 * target or CRM tool. Model suggestions cannot grant one. */
export async function handleRelationshipMessage(input: {
  tenantId: string; chatId: string; messageId: string; fence: ConversationRelationshipFence;
  chat: DocumentSnapshot; source: DocumentSnapshot; inboundText: string; config: Config; knowledge: KbDoc[];
  responsePreference?: AiResponseFormatPreference | null;
  useProvider: boolean; shouldRespond: boolean; logDocId: string; preparedResponseOnly?: boolean; publishedKnowledge?: KbDoc[];
  refreshPublishedKnowledge?: () => Promise<KbDoc[]>;
}) {
  const { tenantId, chatId, messageId, config, fence } = input, context = { tenantId, chatId, messageId };
  const valid = () => adminDb.runTransaction(tx => readMatchingRelationshipFenceTarget(tx, fence), { readOnly: true });
  if (!await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
  const type = String(input.source.get("type") || "text").toLowerCase();
  const speech = conversationAudioTranscript(input.source.data()!, input.source.createTime);
  const unheard = type === "audio" && speech?.status !== "ready";
  const currentPreference = explicitCustomerResponseFormat(input.inboundText);
  function preferVoice(preference?: AiResponseFormatPreference | null) {
    return !unheard && input.chat.get("channel") === "whatsapp" && shouldPlanAudioResponse({
      preference: currentPreference || preference || input.responsePreference || null,
      voiceReplyEnabled: config.voiceReplyEnabled, voiceReplyMode: config.voiceReplyMode, inboundMessageType: type,
    });
  }
  const planRef = relationshipResponsePlanRef(context);
  const previous = await planRef.get();
  let payload: RelationshipResponsePayload;
  if (previous.exists) payload = checkedRelationshipResponse(previous.data()!, fence);
  else {
    if (input.preparedResponseOnly) throw new AiOutboundContextChanged();
    const [history, memory] = await Promise.all([
      readConversationThroughSource({ ...context, source: input.source, chatBornAt: input.chat.createTime, relationshipFence: fence }),
      getConversationRuntimeState(tenantId, chatId, undefined, fence),
    ]);
    if (!history.length || !await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
    const conversation = history.map(row => ({ id: row.id, text: boundedConversationText(conversationMessageContent(row.data()!, row.createTime)),
      sender: conversationMessageSender(row.get("sender")), deliveryStatus: conversationDeliveryStatus(row.data()!) }));
    const time = (row: DocumentSnapshot) => { const value = row.get("createdAt") || row.get("receivedAt"); return value?.toMillis?.() || (value instanceof Date ? value.getTime() : typeof value === "number" ? value : 0); };
    const previousConfirmed = history.slice(0, -1).reverse().find(row => row.get("sender") === "agent" && ["sent", "delivered", "read"].includes(conversationDeliveryStatus(row.data()!)));
    const hoursSinceLastConfirmedMessage = previousConfirmed && time(input.source) && time(previousConfirmed) ? Math.max(0, Math.floor((time(input.source) - time(previousConfirmed)) / 3_600_000)) : undefined;
    const turn = classifyConversationTurn(input.inboundText, type, speech?.status === "ready");
    const purchase = /\b(quero|vou|podemos|pode)\s+(comprar|fechar|contratar|agendar|marcar)|\b(reuniao|reunião|falar com.*vendedor)\b/i.test(input.inboundText);
    const human = requestsHumanHandoff(input.inboundText) || purchase || turn.kind === "customer_callback";
    const knowledge = input.knowledge.filter(doc => doc.type !== "catalog");
    let model: ConversationAgentResult | null = null;
    if (!human && !unheard && input.useProvider && !["greeting", "relational", "decision_pause"].includes(turn.kind)) {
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
    let handoff = human || model?.decision === "handoff" || !unheard && !model?.responseText && !["greeting", "relational", "decision_pause"].includes(turn.kind);
    const draft = handoff ? "Vou encaminhar seu pedido à equipe, com o contexto desta conversa, para ajudar você a continuar."
      : unheard ? "Não consegui entender o áudio. Pode reenviar ou escrever o trecho principal?"
      : turn.kind === "greeting" ? "Olá! Como posso ajudar?" : turn.kind === "relational" ? "Por nada! Se precisar, estou por aqui."
      : turn.kind === "decision_pause" ? "Tudo bem. Quando quiser, pode retomar por aqui." : model!.responseText!;
    let publishedKnowledge = input.publishedKnowledge || knowledge;
    if (!handoff && containsPublishedAccessClaim(draft) && input.refreshPublishedKnowledge) {
      try { publishedKnowledge = await input.refreshPublishedKnowledge(); } catch { publishedKnowledge = []; }
      if (!await valid()) return { decision: "skip" as const, reason: "relationship_context_changed" };
    }
    const composed = handoff ? null : composeAiResponse({ inboundText: input.inboundText, draftText: draft, channel: String(input.chat.get("channel") || "whatsapp"),
      assistantRole: "support", decision: "respond", responseGoal: "resolver_duvida", previousOutboundText: memory?.lastOutboundText, allowUrls: false,
      knowledgeSources: publishedKnowledge });
    const stalled = composed?.receipt.transformations.includes("repeated_outbound_repaired") === true;
    if (stalled) handoff = true;
    const response = stalled ? "Vou encaminhar à equipe o que você já explicou, para continuar a análise sem repetir as mesmas orientações." : composed?.text || draft;
    const willSend = input.shouldRespond && !config.responsePaused && config.autonomyMode !== "copilot";
    // Use only customer instructions from the selected support history.
    let lastPreference: AiResponseFormatPreference | null = null;
    for (const row of history.slice(0, -1).reverse()) {
      if (row.get("sender") !== "client") continue;
      const original = row.data()!;
      const speech = conversationAudioTranscript(original, row.createTime);
      const request = speech?.status === "ready" ? speech.text : String(original.text || "");
      lastPreference = explicitCustomerResponseFormat(request);
      if (lastPreference) break;
    }
    const voice = preferVoice(lastPreference);
    payload = { version: 2, fence, text: clean(response || draft, 1800), decision: handoff ? "handoff" : "respond",
      reason: stalled ? "relationship_stalled_handoff" : handoff ? purchase ? "relationship_sales_handoff" : "relationship_support_handoff" : "relationship_support_response",
      summary: clean(model?.memorySummary || (unheard && (memory?.memorySummary || memory?.summary)) || input.inboundText, 260), provider: model?.provider || "altum_rules", model: model?.model || "relationship_rules_v1",
      inputTokens: model?.inputTokens || 0, outputTokens: model?.outputTokens || 0, estimatedCostUsd: model?.estimatedCostUsd || 0,
      delivery: { mode: !willSend ? "copilot" : voice && !handoff ? "voice" : "text", agentName: config.agentName,
        ...(willSend && voice && !handoff ? { voice: config.voiceReplyVoice, maxChars: config.voiceReplyMaxChars } : {}) } };
    payload = await freezeRelationshipResponse(payload);
  }
  const sending = input.shouldRespond && !config.responsePaused && config.autonomyMode !== "copilot" && payload.delivery?.mode !== "copilot";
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
      delivery: { ...context, sourceMessageId: messageId, relationshipFence: fence, agentName: payload.delivery?.agentName || config.agentName, text: payload.text, authorizePause: true } });
    return (await resumeHandlerEffects(context))!;
  }
  if (sending) {
    const voice = payload.delivery ? payload.delivery.mode === "voice" : preferVoice();
    const delivery = { ...context, sourceMessageId: messageId, relationshipFence: fence, text: payload.text, agentName: payload.delivery?.agentName || config.agentName };
    if (voice) {
      await deliverAiVoiceTurn({ ...delivery, voice: payload.delivery?.voice || config.voiceReplyVoice, maxChars: payload.delivery?.maxChars || config.voiceReplyMaxChars });
    } else await deliverAiConversationText({ ...delivery, slot: "primary" });
  }
  await completeHandlerEffects({ ...context, result: { decision, reason: sending ? payload.reason : "relationship_suggestion_only" }, effects });
  return { decision, reason: sending ? payload.reason : "relationship_suggestion_only" };
}
