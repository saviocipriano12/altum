import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
test("an invalid initial continuation is repaired once into a verified search instead of asking again for the provided product", async () => {
  const report = await collectHandlerBaseline({ shopify: true, modelLedConversation: true,
    invalidInitialCatalogPlan: true, corpusCaseId: "shop-product-direct-link",
    catalogScenario: { id: "plan-repair", inputs: ["Quero a Aurora preta M"], productNames: ["Camisa Aurora preta"] } });
  assert.equal(report.sourceUnchanged, true); assert.deepEqual(report.blockedNetwork, []);
  const first = report.catalogProbe!.turns[0];
  assert.equal(first.result.reason, "shopify_live_in_stock");
  assert.equal(first.delivered.length, 1); assert.match(first.delivered[0].text, /Aurora/);
  assert.match(first.delivered[0].text, /149,90/);
  assert.doesNotMatch(first.delivered[0].text, /nome do produto|produto ou modelo/i);
  assert.equal(first.requests.length, 1); assert.equal(first.modelRequests.length, 3);
  assert.equal(first.aiEnabled, true);
});
