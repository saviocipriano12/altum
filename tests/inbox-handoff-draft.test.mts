import assert from "node:assert/strict";
import test from "node:test";
import { buildInboxHandoffDraft } from "../lib/inbox-handoff-draft.ts";

const request = { id: "request", sender: "client", type: "text", text: "Gostaria de falar com alguém da equipe." } as const;
const acknowledgement = { id: "ack", sender: "agent", aiGenerated: true, type: "text", text: "Seu pedido foi enviado." } as const;
const followUp = { id: "later", sender: "client", type: "text", text: "Voltei. Alguém conseguiu olhar o meu pedido?" } as const;

const draft = (messages: Parameters<typeof buildInboxHandoffDraft>[0]["messages"], sourceMessageId: string = request.id) =>
  buildInboxHandoffDraft({ messages, contactName: "Marina Oliveira", sourceMessageId });

test("reads the current handoff and gives a returning customer a concrete next step", () => {
  assert.match(draft([request, acknowledgement]), /Oi, Marina! Sou da equipe e assumi seu atendimento/);
  assert.equal(draft([request, acknowledgement, followUp]),
    "Oi, Marina! Assumi seu atendimento. Vou conferir o que ficou pendente nesta conversa e te atualizar por aqui.");
  assert.equal(draft([request, acknowledgement, followUp], "missing"), "");
  assert.equal(draft([request, acknowledgement, followUp], "ack"), "");
});

test("avoids a handoff opening after a human reply or when the customer changes topics", () => {
  const record = { ...acknowledgement, id: "human", aiGenerated: false, text: "Já estou com o seu caso." };
  assert.equal(draft([request, acknowledgement, record, followUp]), "");
  assert.equal(draft([request, acknowledgement, { ...followUp, text: "Tem novidades da entrega do pedido #133?" }]), "");
  assert.equal(draft([request, acknowledgement, { ...followUp, text: "Algum retorno do pedido de reembolso?" }]), "");
  assert.equal(draft([request, acknowledgement, { ...followUp, type: "image" }]), "");
});
