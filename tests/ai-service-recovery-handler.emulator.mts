import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
test("temporary model failure gives an honest notice without pausing the chat, and the next message can be answered", async () => {
  const report = await collectHandlerBaseline({ shopify: true, modelLedConversation: true, catalogScenario: {
    id: "temporary-service-failure", productNames: ["Camisa Aurora preta"], inputs: ["Qual é seu nome?", "Boa tarde"], modelFailureAt: [0],
  } });
  assert.equal(report.sourceUnchanged, true); assert.deepEqual(report.blockedNetwork, []); assert.equal(report.paidModelCalls, 0);
  const [failed, next] = report.catalogProbe!.turns;
  assert.match(failed.result.reason, /provider_temporarily_unavailable/); assert.equal(failed.result.decision, "respond");
  assert.ok(failed.delivered.some(message => /falha temporária/.test(message.text)));
  assert.equal(failed.aiEnabled, true); assert.notEqual(next.result.reason, "chat_ai_paused");
  assert.equal(next.delivered.length, 1); assert.equal(next.aiEnabled, true);
  assert.ok(report.catalogProbe!.turns.every(turn => turn.stage === "captado"));
});
