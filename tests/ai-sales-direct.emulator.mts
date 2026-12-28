import assert from "node:assert/strict";
import test from "node:test";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("known buyer starts directly with a shirt and can choose from the first answer",async()=>{
  const report=await collectHandlerBaseline({shopify:true,serviceProfile:"mini",modelLedConversation:true,
    corpusCaseId:"shop-product-direct-link",catalogScenario:{id:"store-direct",configuredSales:true,
      pilotHandoffPaused:true,reception:{agent:"Flávia",brand:"Loja Aurora",contactName:"Sávio Cipriano"},
      inputs:["Boa tarde, tem camisa do Flamengo masculina?", "A segunda", "Boa tarde"],
      productNames:["Camisa Flamengo Titular","Camisa Flamengo Reserva","Camisa Vasco"],
      productTags:[["masculina"],["masculina"],["masculina"]]}});
  assert.equal(report.paidModelCalls,0);
  assert.equal(report.externalEffectsExecuted,false);
  assert.deepEqual(report.blockedNetwork,[]);
  const turns=report.catalogProbe!.turns;
  const messages=turns.map(t=>t.delivered.map(m=>m.text).join(" "));
  assert.match(messages[0],/^(Bom dia|Boa tarde|Boa noite), Sávio!.*Flávia/);
  assert.match(messages[0],/Flamengo Reserva/);
  assert.doesNotMatch(messages[0],/Vasco|Como posso te chamar/);
  assert.match(turns[1].context?.productName || "",/Reserva/);
  assert.doesNotMatch(messages[1],/Flávia|Como posso te chamar/);
  assert.match(messages[2],/Sávio/);
  assert.doesNotMatch(messages[2],/Flávia|Como posso te chamar/);
  for (const t of turns) assert.equal(t.modelRequests.length,0);
});
