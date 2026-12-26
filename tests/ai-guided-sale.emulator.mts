import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("guided sale through inbound, composition, intercepted transport and CRM with synthetic model plans", async () => {
  const inputs = ["É pro meu pai, até 180, sem polo. Ele usa G.", "Pra usar no calor, qual você pegaria?",
    "Gostei da segunda. Entrega até segunda?", "Não quero a segunda, quero 2 da primeira. Cabe nos 180?",
    "Então uma só. Foto não, manda o link.", "Não, eu tinha dito GG."];
  const report = await collectHandlerBaseline({ shopify:true, modelLedConversation:true, corpusCaseId:"shop-product-direct-link",
    catalogScenario:{ id:"guided-sale", configuredSales:true, inputs, ageBeforeTurn:{2:3},
      productNames:["Aurora","Horizonte","Clássica","Premium"],
      productPrices:["149.90","169.90","99.90","219.90"],
      productTags:[["gola redonda"],["gola redonda","respirável"],["gola polo"],["gola redonda"]],
      mockPlans: Object.fromEntries(inputs.map((text,i)=>[text, {
        messageIntent:i === 0 || i === 5 ? "customer_update" : "catalog_request",
        ...(i === 0 ? {catalogDirective:{action:"search",query:"camiseta camisa tamanho G até 180 sem polo",evidence:text,confidence:0.99,requestedSize:"G",sizeEvidence:"Ele usa G"}} : {}),
      }]))
    }});
  assert.equal(report.paidModelCalls,0);
  assert.deepEqual(report.blockedNetwork,[]);
  const turns = report.catalogProbe!.turns;
  console.log("Intercepção local", JSON.stringify(turns.map(t=>({input:t.inputText, output:t.delivered.map(d=>d.text),
    reason:t.result.reason, stage:t.stage, interest:t.interest?.variantId, ms:t.elapsedMs}))));
  assert.equal(report.sourceUnchanged,true);
  for (const turn of turns) {
    assert.equal(turn.delivered.length,1);
    assert.equal(turn.delivered[0].recipient,"5511000000088");
    assert.ok(!["won","ganho"].includes(turn.stage));
    assert.equal(turn.aiEnabled,true);
  }
  const delivered = turns.map(turn=>turn.delivered[0].text);
  assert.match(delivered[0],/Aurora.*149,90[\s\S]*Horizonte.*169,90/);
  assert.doesNotMatch(delivered[0],/Premium|Clássica/);
  assert.match(delivered[1],/Horizonte/);
  assert.equal(turns[1].interest,null);
  assert.match(delivered[2],/Horizonte.*não consigo confirmar/);
  assert.match(delivered[3],/299,80.*119,80/);
  assert.match(delivered[4],/variant=9011\b/);
  assert.match(delivered[5],/GG[\s\S]*variant=9012\b/);
  assert.equal(turns[5].interest.variantId,"gid://shopify/ProductVariant/9012");
});
