import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
test("one real handler turn consumes four durable customer fragments and selects the requested variant without four replies", async () => {
  const report = await collectHandlerBaseline({ shopify: true, modelLedConversation: true, corpusCaseId: "shop-fragmented-selection" });
  assert.equal(report.sourceUnchanged, true); assert.equal(report.paidModelCalls, 0); assert.equal(report.externalBusinessEffectsExecuted, false);
  assert.deepEqual(report.blockedNetwork, []);
  const turns = report.catalogProbe!.turns;
  assert.equal(turns.length, 1); assert.equal(turns[0].inputText, "G");
  assert.equal(turns[0].context?.selection.Tamanho, "G"); assert.equal(turns[0].result.reason, "shopify_live_in_stock");
  assert.equal(turns[0].delivered.length, 1); assert.match(turns[0].delivered[0].text, /149,90/);
  const prompt = turns[0].modelRequests[0].messages.at(-1)!.content;
  assert.match(prompt, /Quero comprar\nAurora\npreta\nG/);
});
