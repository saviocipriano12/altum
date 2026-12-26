import assert from "node:assert/strict";
import test from "node:test";
import { serviceOpening } from "../lib/server/ai/service-agent.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";
import { pilotSettleDelay } from "../lib/server/ai/turn-coordinator.ts";
import { catalogPhotosDeclined, photoMenuChoice, namedGarmentSearch, asksForModelSizes } from "../lib/shopify-conversation-catalog.ts";

test("a new greeting after days is not consent to restart the old order",()=>{
  const old="Quero a camisa do União tamanho G";
  const open=serviceOpening("Olá",old,85,"Ana");
  assert.ok(open);
  assert.doesNotMatch(open,/União|camisa|tamanho/);
  assert.equal(serviceOpening("Oi, e aquela camisa?",old,85,"Ana"),null);
  assert.equal(serviceOpening("Olá",old,0,"Ana"),null);
  assert.equal(serviceOpening("Qual seu nome?",old,0,"Ana"),null);
});

test("identity opens the conversation in two parts, without duplicating voice",()=>{
  const inboundText="Boa tarde, qual é seu nome ?";
  const draftText=serviceOpening(inboundText,"Olá",0,"Agente LOJA FICTÍCIA")!;
  const request={inboundText,draftText,channel:"whatsapp",decision:"respond",allowConversationParts:true};
  const text=composeAiResponse(request);
  assert.equal(text.messages.length,2,JSON.stringify(text));
  assert.match(text.messages[0],/virtual/);
  assert.match(text.messages[1],/ajudar hoje\?/);
  assert.equal(text.receipt.questionCount,1);
  for(const overrides of [{audioDelivery:true},{channel:"instagram"},{allowConversationParts:false},
    {draftText:"Vou conferir."},{draftText:"1) Aurora\n2) União\n\nQual você prefere?"}]) {
    assert.equal(composeAiResponse({...request,...overrides}).messages.length,1);
  }
});

test("a team in the current request is literal evidence, support and refusals are not",()=>{
  assert.equal(namedGarmentSearch("Legal, hoje eu estou procurando uma camisa do Atlético Mineiro você tem ?"),"camisa atlético mineiro");
  assert.equal(namedGarmentSearch("Vocês têm camiseta do União Central tamanho GG?"),"camiseta união central");
  for(const text of ["Não quero a camisa do União", "Cancelar pedido da camisa do União", "Camisa do meu time", "Camisa do Aurora ou do União?"])
    assert.equal(namedGarmentSearch(text),null,text);
  assert.equal(asksForModelSizes("Então, qual o tamanho que você tem disponível? Você tem foto dela?"),true);
  assert.equal(asksForModelSizes("Qual o tamanho da segunda?"),false);
});

test("the pilot credits admission latency only on complete, fresh WhatsApp turns",()=>{
  const delay = (text:string,elapsed:number,type="text",debounceMs=3500)=>pilotSettleDelay({nowMs:50_000,savedAtMs:50_000-elapsed,type,text,debounceMs});
  assert.equal(delay("Olá",1100),900);
  assert.equal(delay("Tem foto?",1300),700);
  assert.equal(delay("",2300,"audio"),600);
  assert.equal(delay("Tem foto?",1200,"text",0),0);
  for (const text of ["quero uma...", "o tamanho é", "mas", "a do"]) assert.equal(delay(text,1200),3500);
  for (const elapsed of [-100,32_000,NaN]) assert.equal(delay("Olá",elapsed),3500);
  assert.equal(delay("2",950),1050);
});

test("refusal survives a stale menu choice until the buyer asks for photos again",()=>{
  const history = [{sender:"client",text:"Não me mande fotos"},{sender:"agent",text:"Quer ver uma foto?"}];
  assert.equal(catalogPhotosDeclined("a segunda",history),true);
  assert.equal(catalogPhotosDeclined("Agora pode me mandar uma foto?",history),false);
});
test("photo is associated with one chosen model, not numbers or names outside the displayed list",()=>{
  const menu={connectionId:"shop",productId:"",productName:"",updatedAt:new Date().toISOString(),selection:{},
    pendingProducts:[{name:"Aurora Titular",id:"a"},{name:"Aurora Reserva",id:"b"}],awaitingPhotoChoice:true};
  for(const text of ["2", "a segunda", "me mostra a reserva", "manda a foto da segunda, por favor"]) {
    assert.equal(photoMenuChoice(text,menu),"b",text);
  }
  for(const text of ["Aurora", "não a segunda", "2 unidades", "segunda-feira", "1 ou 2", "outro clube","sem foto", "número 3"]) {
    assert.equal(photoMenuChoice(text,menu),null,text);
  }
  assert.equal(photoMenuChoice("2",{...menu,awaitingPhotoChoice:false}),null);
});
