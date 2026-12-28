import assert from "node:assert/strict";
import test from "node:test";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("store reception welcomes the buyer, remembers their name and keeps the Shopify selection",async()=>{
  const report=await collectHandlerBaseline({shopify:true,serviceProfile:"mini",modelLedConversation:true,
    corpusCaseId:"shop-product-direct-link",catalogScenario:{id:"store-welcome",configuredSales:true,
      pilotHandoffPaused:true,reception:{agent:"Flávia",brand:"Loja Aurora"},
      inputs:["Boa tarde","Me chamo Júlia", "Boa tarde, tem camisa do Flamengo masculina?", "A segunda","Uso G","Qual seu nome?", "Quero falar com um vendedor"],
      productNames:["Camisa Flamengo Titular","Camisa Flamengo Reserva","Camisa Vasco"],
      productTags:[["masculina"],["masculina"],["masculina"]]}});
  assert.equal(report.paidModelCalls,0);
  assert.equal(report.externalEffectsExecuted,false);
  assert.deepEqual(report.blockedNetwork,[]);
  const turns=report.catalogProbe!.turns;
  const messages=turns.map(t=>t.delivered.map(m=>m.text).join(" "));
  assert.match(messages[0],/^(Bom dia|Boa tarde|Boa noite).*Flávia.*assistente virtual da Loja Aurora/);
  assert.match(messages[0],/Como posso te chamar/);
  assert.match(messages[1],/Júlia/);
  assert.match(messages[2],/Flamengo Reserva/);
  assert.doesNotMatch(messages[2],/Vasco|Como posso te chamar|Flávia/);
  assert.match(turns[3].context?.productName || "",/Reserva/);
  assert.equal(turns[4].context?.selection?.Tamanho,"G");
  assert.match(messages[5],/Flávia/);
  assert.match(messages[6],/humano está pausado/);
  for(const i of [0,1,2,5]) assert.equal(turns[i].modelRequests.length,0);
});
