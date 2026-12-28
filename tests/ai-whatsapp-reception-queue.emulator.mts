import assert from "node:assert/strict";
import test from "node:test";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

test("WhatsApp queue completes the greeting once, then searches the store and keeps the selected shirt",async()=>{
  const report=await collectHandlerBaseline({shopify:true,serviceProfile:"mini",modelLedConversation:true,
    corpusCaseId:"shop-product-direct-link",catalogScenario:{id:"queue-reception",configuredSales:true,
      viaWhatsappQueue:true, pilotHandoffPaused:true,reception:{agent:"Flávia",brand:"Loja Aurora",contactName:"Sávio Cipriano"},
      inputs:["Boa tarde", "Tem camisa do Flamengo masculina?", "A segunda", "Uso G"],
      productNames:["Camisa Flamengo Titular","Camisa Flamengo Reserva","Camisa Vasco"],
      productTags:[["masculina"],["masculina"],["masculina"]]}});
  assert.equal(report.paidModelCalls,0);
  assert.equal(report.externalEffectsExecuted,false);
  assert.deepEqual(report.blockedNetwork,[]);
  const turns=report.catalogProbe!.turns;
  const messages=turns.map(t=>t.delivered.map(m=>m.text).join(" "));
  assert.equal(turns[0].result.reason,"store_reception");
  assert.equal(turns[0].modelRequests.length,0);
  assert.equal(turns[0].requests.length,0);
  assert.match(messages[0],/^(Bom dia|Boa tarde|Boa noite), Sávio!.*Flávia/);
  assert.equal(messages[0].match(/Flávia/g)?.length,1);
  assert.ok(turns[1].requests.length>0);
  assert.match(messages[1],/Flamengo Reserva/);
  assert.doesNotMatch(messages[1],/Vasco|Como posso te chamar|Flávia/);
  assert.match(turns[2].context?.productName || "",/Reserva/);
  assert.equal(turns[3].context?.selection?.Tamanho,"G");
  assert.match(messages[3],/Reserva.*G/);
});
