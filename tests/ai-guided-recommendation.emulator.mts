import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("a recommendation only becomes a CRM selection after acceptance and the updated link stays on the selected product", async () => {
  const inputs = ["Ele veste G, tenho só 180 reais e não curte gola polo. O que tem aí?",
    "E qual dessas é melhor pro calor?", "Vou nessa que vc recomendou, esquece a foto e me passa o link",
    "Opa é GG na verdade, corrige pra mim"];
  const report = await collectHandlerBaseline({shopify:true, modelLedConversation:true, corpusCaseId:"shop-product-direct-link",
    catalogScenario:{id:"guided-recommendation", configuredSales:true, inputs, modelFailureAt:[1],
      productNames:["Aurora","Horizonte","Clássica","Premium"],
      productUrls:["aurora","horizonte","classica","premium"].map(slug=>"https://shop.fixture.invalid/products/"+slug),
      productPrices:["149.90","169.90","99.90","210.00"],
      productTags:[["gola redonda"],["gola redonda","respirável"],["gola polo"],["gola redonda"]],
      mockPlans:Object.fromEntries(inputs.map((text,i)=>[text,{
        messageIntent:["catalog_request","business_question","catalog_request","customer_update"][i],
        catalogDirective:{action:["search","none","purchase_link","none"][i],
          query:i===0?"camiseta tamanho G até 180 reais sem gola polo":"",evidence:text,confidence:0.95},
      }]))}});
  const turns=report.catalogProbe!.turns;
  assert.equal(report.paidModelCalls,0);
  assert.deepEqual(report.blockedNetwork,[]);
  assert.equal(report.sourceUnchanged,true);
  for (const t of turns) {
    assert.equal(t.delivered.length,1);
    assert.equal(t.delivered[0].recipient,"5511000000088");
    assert.ok(!["won","ganho"].includes(t.stage));
  }
  assert.match(turns[0].delivered[0].text,/Aurora.*149,90[\s\S]*Horizonte.*169,90/);
  assert.match(turns[1].result.reason,/provider_fallback_contingency:shopify_live_guided_options/);
  assert.match(turns[1].delivered[0].text,/Horizonte.*respirável/);
  assert.equal(turns[1].interest,null);
  assert.match(turns[2].delivered[0].text,/horizonte\?variant=9111\b/);
  assert.match(turns[3].delivered[0].text,/GG[\s\S]*horizonte\?variant=9112\b/);
  assert.equal(turns[3].interest.variantId,"gid://shopify/ProductVariant/9112");
  assert.equal(turns[3].modelRequests.length, 0, "pure correction reads the store without a second interpretation");
  assert.equal(turns[3].requests.length, 1, "one fresh stock/price check");
});
