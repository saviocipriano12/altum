import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("a real-time price never grants CRM write to an incompletely configured role", async () => {
  const text = "Quero uma camisa Aurora preta masculina G";
  const report = await collectHandlerBaseline({ shopify: true, modelLedConversation: true, corpusCaseId: "shop-product-direct-link",
    catalogScenario: { id: "restricted", inputs: [text], productNames: ["Camisa Aurora preta", "Camisa Aurora preta II"],
      productTags: [["masculina"], ["feminina"]], mockPlans: { [text]: { messageIntent: "catalog_request",
        catalogSearch: { kind: "product_search", query: "camisa Aurora preta masculina", evidence:text, confidence:0.99 } } } } });
  assert.equal(report.sourceUnchanged, true);
  assert.equal(report.paidModelCalls, 0);
  assert.deepEqual(report.blockedNetwork, []);
  const turn = report.catalogProbe!.turns[0];
  assert.equal(turn.context?.productId, "gid://shopify/Product/901");
  assert.equal(turn.context?.selection.Tamanho, "G");
  assert.equal(turn.delivered.length, 1);
  assert.match(turn.delivered[0].text, /149,90/);
  assert.equal(turn.interest, null);
  assert.equal(turn.stage, "captado");
});
