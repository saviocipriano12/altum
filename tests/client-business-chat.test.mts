import assert from "node:assert/strict";
import test from "node:test";
import { appendBusinessTurn, businessAnswer, businessChatHistory, businessChatKey, restoreBusinessChat, restoreBusinessChatInput } from "../lib/client-business-chat.ts";

test("uma pergunta interrompida e um rascunho são recuperados sem aceitar armazenamento inválido", () => {
  assert.deepEqual(restoreBusinessChatInput(JSON.stringify({ pending: { id: "rascunho", question: " Quais clientes? " } })), {
    draft: "", pending: { id: "rascunho", question: "Quais clientes?" },
  });
  assert.deepEqual(restoreBusinessChatInput(JSON.stringify({ draft: " Qual o próximo passo? ", pending: { id: 42 } })), {
    draft: " Qual o próximo passo? ", pending: null,
  });
  assert.deepEqual(restoreBusinessChatInput('{"pending":'), { draft: "", pending: null });
});

test("assistant history is scoped to the signed-in account, company and access", () => {
  const key = businessChatKey("company-a", "user-a", "company");
  assert.notEqual(key, businessChatKey("company-b", "user-a", "company"));
  assert.notEqual(key, businessChatKey("company-a", "user-b", "company"));
  assert.notEqual(key, businessChatKey("company-a", "user-a", "personal"));
  const formerHistory = JSON.stringify([{ role: "assistant", text: "Former shared history" }]);
  assert.deepEqual(restoreBusinessChat(formerHistory, "company"), []);
  const answer = businessAnswer({ answer: "Company data", scope: "company" }, "company");
  const saved = JSON.stringify([{ id: "t1", question: "How are sales?", answer }]);
  assert.deepEqual(restoreBusinessChat(saved, "personal"), []);
  assert.equal(restoreBusinessChat(saved, "company").length, 1);
});

test("only completed turns enter request history and zero metrics are retained", () => {
  const answer = businessAnswer({ answer: "Answer", scope: "personal", metrics: { wins: 0, invalid: "N/A" } }, "personal");
  assert(answer);
  const turns = Array.from({ length: 18 }, (_, i) => ({ id: String(i), question: `Question ${i}`, answer }))
    .reduce<ReturnType<typeof restoreBusinessChat>>((all, turn) => appendBusinessTurn(all, turn), []);
  assert.deepEqual(answer.metrics, { wins: 0 });
  assert.equal(turns.length, 15);
  assert.equal(businessChatHistory(turns).length, 8);
  assert.equal(businessChatHistory(turns)[0]?.text, "Question 14");
});
