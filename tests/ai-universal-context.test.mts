import test from "node:test";
import assert from "node:assert/strict";
import { buildConversationAgentPrompt, buildOpenAiConversationMessages, type ConversationAgentInput } from "../lib/server/ai/router.ts";
import { catalogDiscoveryTurn, isCatalogTurn, restoreCatalogDiscoveryContext, catalogRequestText, catalogFollowup } from "../lib/shopify-conversation-catalog.ts";

const base: ConversationAgentInput = { tenantId: "fictional-continuity", chatId: "fictional-chat", inboundMessageId: "current",
  inboundText: "Podemos continuar de onde paramos?", channel: "whatsapp", toneOfVoice: "natural", businessSummary: "Negócio fictício",
  guardrails: [], tier: "essential", autonomyMode: "copilot", reasoningLevel: "balanced", responseStyle: "concise", conversation: [], kbDocs: [], preferredProviders: ["openai"] };

for (const [business, fact] of [
  ["roupas", "Quero camisa do Atlético Mineiro tamanho G."],
  ["móveis", "Quero o armário Aurora branco para entregar em Betim."],
  ["clínica", "Quero avaliação odontológica; só posso comparecer às quintas depois das 16h."],
  ["consultoria", "Minha empresa tem oito vendedores e o orçamento é R$ 3 mil por mês."],
  ["software", "Preciso de acesso para doze pessoas e integração com nosso ERP."],
]) test(`a longer ${business} conversation retains the customer's original requirements`, () => {
  const conversation: ConversationAgentInput["conversation"] = [{ id: "requirements", sender: "client", text: fact },
    ...Array.from({ length: 48 }, (_, index) => ({ id: `detail-${index}`, sender: index % 2 ? "agent" as const : "client" as const,
      text: `Detalhe adicional da conversa ${index}.` })), { id: "current", sender: "client", text: base.inboundText }];
  assert.ok(buildOpenAiConversationMessages({ ...base, conversation }).some(message => message.content.includes(fact)));
  assert.ok(buildConversationAgentPrompt({ ...base, conversation }).userPrompt.includes(fact));
});

test("a natural full-sentence answer stays in the active catalog discovery flow", () => {
  const discovery = catalogDiscoveryTurn("Estou buscando uma camisa de time, vocês têm?", null, "fictional-store");
  assert.ok(discovery?.context?.awaitingTeam);
  for (const answer of ["Queria ver a do Atlético Mineiro", "Eu estava pensando em comprar uma camisa do Real Madrid", "Gostaria de conhecer as opções que vocês têm do Cruzeiro"]) {
    assert.equal(isCatalogTurn(answer, discovery.context), true, answer);
  }
  assert.equal(isCatalogTurn("quero cancelar meu pedido", discovery.context), false);
});

test("a legacy stuck discovery recovers the buyer's team and size, never the assistant's claim", () => {
  const previous = catalogDiscoveryTurn("camisa de time G", null, "fictional-store")!.context;
  const recovered = restoreCatalogDiscoveryContext(previous, [
    { sender: "client", text: "Estou buscando uma camisa de time, vocês tem?" },
    { sender: "agent", text: "De qual time?" },
    { sender: "client", text: "Queria ver a do Atlético Mineiro" },
    { sender: "agent", text: "Temos Flamengo disponível" },
    { sender: "client", text: "Pode me mandar as que vocês disponível para eu ver as opções" },
    { sender: "client", text: "Tamanho G" },
  ]);
  const request = catalogRequestText("G", recovered);
  assert.match(request, /Atlético Mineiro/); assert.match(request, /\bG\b/);
  assert.doesNotMatch(request, /Flamengo|mandar|opções/);
});

test("size supplied while choosing a model remains in the pending choice", () => {
  const context = { connectionId: "fictional-store", productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(),
    pendingProducts: [{ id: "gid://shopify/Product/1", name: "Camisa Atlético Mineiro" }], requestedText: "camisa Atlético Mineiro" };
  const sized = catalogFollowup("Tamanho G", context).turn;
  assert.match(sized?.context?.requestedText || "", /Atlético Mineiro.*G/);
  assert.doesNotMatch(sized?.responseText || "", /qual time|qual tamanho/i);
});

test("later corrections and the latest source remain visible without importing future turns", () => {
  const conversation: ConversationAgentInput["conversation"] = [{ id: "original", sender: "client", text: "O orçamento é R$ 3 mil." },
    ...Array.from({ length: 35 }, (_, index) => ({ id: `old-${index}`, sender: "client" as const, text: "Mais um detalhe do projeto." })),
    { id: "correction", sender: "client", text: "Corrigindo: são R$ 5 mil, não R$ 3 mil." },
    { id: "current", sender: "client", text: base.inboundText }, { id: "future", sender: "client", text: "FATO FUTURO NÃO DISPONÍVEL" }];
  const messages = buildOpenAiConversationMessages({ ...base, conversation });
  assert.ok(messages.some(message => message.content.includes("Corrigindo: são R$ 5 mil")));
  assert.ok(messages.some(message => message.content.includes("correcao posterior do cliente prevalece")));
  assert.equal(messages.some(message => message.content.includes("FATO FUTURO")), false);
});
