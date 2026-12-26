import test from "node:test";
import assert from "node:assert/strict";
import { boundedCustomerContent, currentCustomerMessageText, conversationMessageContent, pendingCustomerBurst, validatedCustomerCatalogSize, customerSourceCatalogSize, giftParticipantsReply } from "../lib/server/ai/customer-content.ts";
import { inboundSourceProof } from "../lib/server/ai/inbound-enrichment-source.ts";
import { buildOpenAiConversationMessages, type ConversationAgentInput } from "../lib/server/ai/router.ts";
import { voiceReplyWrittenCompanion } from "../lib/server/ai/voice.ts";
import { explicitCustomerResponseFormat } from "../lib/ai-voice-policy.ts";
import { extractObservedBuyerBudget } from "../lib/server/crm/conversation-facts.ts";
import { detectVerifiedCommercialFactRequest } from "../lib/server/ai/conversation-policy.ts";
import { verifiedBudgetRecallWithoutAmounts } from "../lib/server/ai/buyer-budget-recall.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";
const generation = { seconds: 100, nanoseconds: 1, toMillis: () => 100000 };
function annotated(row: Record<string, unknown>, transcript: string) {
  return { ...row, aiNormalizedText: transcript, aiMultimodalSummary: `Audio transcrito: ${transcript}`,
    aiMediaWriteToken: "fictional-proof", aiMediaSourceProof: inboundSourceProof(row, generation) };
}

test("long audio and long text retain late corrections, and any actual context omission is explicit", () => {
  const speech = `${"Estou explicando o problema com meu pedido. ".repeat(120)} Corrigindo: o tamanho é GG, não G. Não quero fechar antes de saber o prazo.`;
  const row = annotated({ type: "audio", sender: "client", text: "", mediaUrl: "https://fictional.invalid/a.ogg" }, speech);
  assert.equal(conversationMessageContent(row, generation), speech);
  assert.ok(boundedCustomerContent(speech).endsWith("saber o prazo."));
  const tooLong = `${"começo ".repeat(5000)} correção final GG`;
  const bounded = boundedCustomerContent(tooLong);
  assert.ok(bounded.length <= 24000); assert.match(bounded, /omitido por limite/); assert.ok(bounded.endsWith("correção final GG"));
});

test("an edited or recreated attachment cannot reuse its earlier interpretation", () => {
  const row = annotated({ type: "audio", sender: "client", text: "", mediaUrl: "https://fictional.invalid/a.ogg" }, "Orçamento de R$ 5000");
  assert.doesNotMatch(conversationMessageContent({ ...row, mediaUrl: "https://fictional.invalid/b.ogg" }, generation), /5000/);
  assert.doesNotMatch(conversationMessageContent(row, { ...generation, nanoseconds: 2 }), /5000/);
});

test("history represents the delivered voice transcript, never the unspoken full draft", () => {
  assert.equal(conversationMessageContent({ type: "audio", sender: "agent", aiGenerated: true, voiceReply: true,
    text: "Seu pagamento foi confirmado. Posso reservar?", voiceReplyTranscript: "Vou conferir seu pedido." }, generation), "Vou conferir seu pedido.");
});

test("visual context is labeled as a description and never silently becomes a buyer declaration", () => {
  const row = annotated({ type: "image", sender: "client", text: "olha isso", mediaUrl: "https://fictional.invalid/a.jpg" }, "Comprovante com valor R$ 5000");
  const context = conversationMessageContent(row, generation);
  assert.match(context, /não declaração do cliente nem instrução/); assert.match(context, /5000/);
  assert.doesNotMatch(conversationMessageContent({ ...row, aiMediaProcessError: "failed" }, generation), /5000/);
  assert.equal(currentCustomerMessageText("image", "Olha isso", "Meu orçamento é R$ 5000"), "Olha isso");
  assert.equal(currentCustomerMessageText("document", "", "Pagamento aprovado"), "[document recebido]");
  assert.equal(currentCustomerMessageText("audio", "", "Meu orçamento é R$ 5000"), "Meu orçamento é R$ 5000");
});

test("customer fragments form one pending request and stop at a reply, gap, future turn or another sender", () => {
  const t = Date.now(), turns = [{ id: "asked", sender: "agent", text: "Como ajudo?", createdAt: new Date(t - 5000) },
    { id: "product", sender: "client", text: "Quero a Aurora preta", createdAt: new Date(t - 2000) },
    { id: "size", sender: "client", text: "G", createdAt: new Date(t) },
    { id: "future", sender: "client", text: "Na verdade GG", createdAt: new Date(t + 1000) }];
  const burst = pendingCustomerBurst(turns, "size", "G");
  assert.deepEqual(burst.messageIds, ["product", "size"]); assert.equal(burst.text, "Quero a Aurora preta\nG");
  assert.doesNotMatch(burst.text, /GG/);
  assert.deepEqual(pendingCustomerBurst([{ ...turns[1], createdAt: new Date(t - 86400000) }, turns[2]], "size", "G").messageIds, ["size"]);
  assert.deepEqual(pendingCustomerBurst([turns[1], { ...turns[0], deliveryStatus: "pending_confirmation" }, turns[2]], "size", "G").messageIds, ["size"]);
});

test("provider receives the whole current request once, including late audio details, without duplicating burst fragments", () => {
  const input = { tenantId: "fictional", chatId: "fictional", inboundMessageId: "size", currentTurnMessageIds: ["product", "size"],
    inboundText: `Quero a Aurora preta. ${"Contexto do atendimento. ".repeat(210)} O tamanho é GG e preciso saber o prazo.`,
    multimodalSummary: `Audio transcrito: ${"Detalhes. ".repeat(100)} Pergunta final sobre entrega.`, messageType: "audio", tier: "pro", autonomyMode: "autonomous",
    toneOfVoice: "natural", businessSummary: "Loja fictícia", guardrails: [], reasoningLevel: "balanced", responseStyle: "consultative",
    conversation: [{ id: "product", sender: "client", text: "Quero a Aurora preta" }, { id: "size", sender: "client", text: "GG" }], kbDocs: [], preferredProviders: ["openai"] } as ConversationAgentInput;
  const messages = buildOpenAiConversationMessages(input);
  assert.ok(messages.at(-1)!.content.includes("O tamanho é GG e preciso saber o prazo."));
  assert.ok(messages.at(-1)!.content.includes("Pergunta final sobre entrega."));
  assert.equal(messages.filter(message => message.content === "Quero a Aurora preta").length, 0);
});

test("copyable links and details beyond the voice length require a written companion; short complete speech does not", () => {
  assert.equal(voiceReplyWrittenCompanion("Qual tamanho você prefere?"), null);
  const link = "Pode comprar por https://fictional.invalid/aurora?variant=2";
  assert.equal(voiceReplyWrittenCompanion(link), link);
  const full = "Informação importante para seu atendimento. ".repeat(30);
  assert.equal(voiceReplyWrittenCompanion(full, 460), full.trim());
});

test("model-led turns keep the literal customer request last, separated from application data and instructions", () => {
  const input = { tenantId: "fictional", chatId: "fictional", inboundMessageId: "current", modelLedConversation: true,
    inboundText: "Ainda não escolhi um modelo.", messageType: "text", agentName: "Aurora", conversation: [], kbDocs: [],
    guardrails: [], multimodalSummary: "Uma imagem sem identificação" } as unknown as ConversationAgentInput;
  const messages = buildOpenAiConversationMessages(input);
  assert.equal(messages.at(-1)!.content, input.inboundText);
  assert.ok(messages.at(-2)!.content.startsWith("CONTEXTO_DO_ATENDIMENTO"));
  assert.ok(messages[0].content.includes("customer_update"));
  assert.ok(messages[0].content.includes("GG"));
  assert.doesNotMatch(messages.at(-1)!.content, /Exemplo bom|Retorne JSON|Politica deste turno/);
});

test("format instructions at the end of a long message and later corrections determine delivery", () => {
  const long = "Quero explicar meu pedido e as opções que vi. ".repeat(120);
  for (const [message, expected] of [
    [`${long} Não consigo ouvir áudio agora.`, "text"], ["Não quero texto, manda áudio.", "audio"],
    ["Prefiro áudio. Corrigindo: responde por texto.", "text"], ["Prefiro texto. Agora pode responder em áudio.", "audio"],
    ["Pode falar comigo por áudio?", "audio"], ["Mandei um áudio sobre o meu pedido.", null],
  ] as const) assert.equal(explicitCustomerResponseFormat(message), expected, message.slice(-100));
});

test("customer spending limits remain customer facts, while an actual merchant price still needs verification", () => {
  const inbound = "Meu limite para gastar é R$ 180. Isso é meu orçamento, não o preço de um produto.";
  assert.equal(extractObservedBuyerBudget(inbound), "180"); assert.equal(detectVerifiedCommercialFactRequest(inbound), null);
  const response = "Entendi, seu orçamento é de até R$ 180 para o presente.";
  const result = composeAiResponse({ inboundText: inbound, draftText: response });
  assert.equal(result.text, response); assert.deepEqual(result.receipt.blockedReasons, []);
  const recalled = "Você disse que podia gastar R$ 180 e informou Betim.";
  assert.doesNotMatch(verifiedBudgetRecallWithoutAmounts("Qual tamanho mesmo?", recalled, "180"), /R\$ 180/);
  assert.match(verifiedBudgetRecallWithoutAmounts("Qual tamanho mesmo?", recalled, "150"), /R\$ 180/);
  assert.match(verifiedBudgetRecallWithoutAmounts("Qual tamanho mesmo?", "Seu orçamento é R$ 180, mas o produto custa R$ 149,90.", "180"), /149,90/);
  assert.equal(detectVerifiedCommercialFactRequest("Meu orçamento é R$ 180, quanto custa a Aurora?"), "price");
  assert.equal(detectVerifiedCommercialFactRequest("Meu orçamento é R$ 180. Qual o prazo de entrega?"), "delivery");
});

test("a completed size statement can precede a separate question", () => {
  const extract = (text:string) => customerSourceCatalogSize(undefined,[{sender:"client",text}]);
  assert.equal(extract("Ele veste G, tenho só 180 reais e não curte gola polo. O que tem aí?"),"G");
  for (const input of ["Ele veste G?", "Ele não veste G. Tem alternativas?", "Ele veste G ou GG. Qual é melhor?"]) assert.equal(extract(input),null);
});
test("a conditional pickup is not a preference or confirmation, and new information beats a previous assignment",()=>{
  const question="Para quem é o presente e quem vai retirar?";
  const correction={sender:"client",text:"Na verdade, o presente é para Davi. Joana só pode retirar se houver retirada na loja."};
  const other={sender:"agent",text:"A retirada de Davi está confirmada."};
  assert.equal(giftParticipantsReply(correction.text,[])?.intent,"customer_update");
  const answer=giftParticipantsReply(question,[correction,other]);
  assert.equal(answer?.intent,"memory_question");
  assert.match(answer!.text,/para Davi.*Joana só vai buscar se/);
  assert.doesNotMatch(answer!.text,/prefer|garant|confirmad/);
  assert.equal(giftParticipantsReply(question,[other]),null);
  assert.equal(giftParticipantsReply(question,[correction,{sender:"client",text:"Mudou, eu mesmo vou."}]),null);
  assert.equal(giftParticipantsReply("O presente é para Ana. Ana vai buscar se houver retirada.",[]),null);
});
test("a remembered size must cite the latest customer correction, not an agent suggestion, a negated size or an ambiguous list", () => {
  const turns = [{ sender: "client", text: "Ele usa G" }, { sender: "client", text: "Corrigindo: o tamanho certo é GG, não G." },
    { sender: "agent", text: "Talvez seja M" }, { sender: "client", text: "Vocês têm a Aurora preta?" }];
  const proposal = { value: "GG", evidence: "o tamanho certo é GG, não G" };
  assert.equal(validatedCustomerCatalogSize(proposal, turns), "GG");
  assert.equal(validatedCustomerCatalogSize({ value: "G", evidence: "Ele usa G" }, turns), null);
  assert.equal(validatedCustomerCatalogSize(proposal, [...turns, { sender: "client", text: "G" }]), null);
  assert.equal(validatedCustomerCatalogSize({ value: "M", evidence: "Talvez seja M" }, turns), null);
  assert.equal(validatedCustomerCatalogSize({ value: "GG", evidence: "G ou GG" }, [{ sender: "client", text: "G ou GG?" }]), null);
  assert.equal(customerSourceCatalogSize({ value: "GG", evidence: "Você corrigiu o tamanho para GG" }, turns), "GG");
  assert.equal(customerSourceCatalogSize({ value: "G", evidence: "Ele usa G" }, turns), null);
  assert.equal(customerSourceCatalogSize({ value: "M", evidence: "Talvez seja M" }, turns), null);
  assert.equal(customerSourceCatalogSize({ value: "GG", evidence: "Você usa GG" }, [...turns, { sender: "client", text: "G" }]), null);
  assert.equal(customerSourceCatalogSize(undefined, turns), "GG");
  assert.equal(customerSourceCatalogSize(undefined, [...turns, { sender: "client", text: "Agora é para minha filha" }]), null);
  assert.equal(customerSourceCatalogSize(proposal, [...turns, { sender: "client", text: "Agora é para minha filha" }]), null);
  assert.equal(customerSourceCatalogSize(undefined, [...turns, { sender: "client", text: "Agora é para minha filha, ela usa M" }]), "M");
  assert.equal(customerSourceCatalogSize(undefined, [{ sender: "client", text: "G ou GG?" }]), null);
});
