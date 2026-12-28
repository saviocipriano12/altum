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
  assert.equal(delay("Olá",1100),600);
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

import { alternativeGarmentTitle, modelListSubject, matchesNamedRequest, productDisplayName, catalogRequestText } from "../lib/shopify-conversation-catalog.ts";
import { unverifiedCatalogClaim } from "../lib/ai-model-led-conversation.ts";

test("a greeting with a product and a nickname must lead to a verifiable choice",()=>{
  const request="Boa noite vocês tem camisa do galo ?";
  const title=alternativeGarmentTitle(namedGarmentSearch(request)!);
  assert.equal(title,"camisa Atlético Mineiro");
  assert.ok(matchesNamedRequest(title!,"Camisa Atlético-Mineiro Reserva"));
  assert.ok(!matchesNamedRequest(title!,"Camisa Atlético de Madrid"));
  assert.ok(!alternativeGarmentTitle("galo"));
  assert.ok(!alternativeGarmentTitle("camisa galo de barcelos"));
  assert.ok(unverifiedCatalogClaim("Temos sim camisa do Galo. Qual modelo você quer ver?"));
  assert.ok(unverifiedCatalogClaim("Temos camisa do Galo."));
  assert.equal(productDisplayName("Camisa Atlético Mineiro 26\\27"),"Atlético Mineiro 26/27");
  assert.equal(catalogRequestText("vocês têm do Galo?",{awaitingTeam:true,requestedText:"camisa tamanho G"} as any).includes("tamanho G"),true);
});
test("a request for options reuses the recent subject, never an unrelated order or stale topic",()=>{
  const list="Quais modelos você tem disponível?";
  for(const [question,result] of [["Boa noite vocês tem camisa do galo ?","camisa do galo"],["Vocês têm tênis de corrida?","tênis corrida"],["Tem fone bluetooth?","fone bluetooth"],["Quero ver sofás","sofás"]]) {
    assert.equal(modelListSubject(list,question,37000),result);
    assert.equal(modelListSubject(list,question,86400000),null);
    assert.equal(modelListSubject("E o prazo de entrega?",question,5000),null);
  }
  for(const q of ["Cancela meu pedido","Quero falar com atendente","Tem camisa do Galo tamanho G?","Tem desconto?", "Tem café ou chá?"])assert.equal(modelListSubject(list,q,5000),null);
});

import {displayedChoice,usableCommerceContext,requestsSelectedPurchaseLink} from "../lib/shopify-conversation-catalog.ts";

test("a customer may choose a model, then refer back to its number with a size",()=>{
  const options = ["Solar","Lunar"].map((name,index)=>({id:"gid://shopify/Product/"+(index+1),name}));
  const menu={connectionId:"fake",productId:"",productName:"",selection:{},updatedAt:new Date().toISOString(),pendingProducts:options};
  assert.equal(displayedChoice("a segunda",menu)?.id,options[1].id);
  const chosen=usableCommerceContext({...menu,productId:options[1].id,productName:"Lunar",pendingProducts:undefined,shownOptions:options});
  assert.deepEqual(displayedChoice("Quero a segunda no G",chosen),{id:options[1].id,size:"G"});
  assert.deepEqual(displayedChoice("a primeira tamanho M",chosen),{id:options[0].id,size:"M"});
  for(const message of ["2","entrega na segunda","a segunda não","a segunda ou a primeira","duas no G","2 camisas","a primeira do outro time","a terceira no G","a segunda no G?"])
    assert.equal(displayedChoice(message,chosen),null,message);
  assert.equal(displayedChoice("segunda no G",{...chosen!,productId:"gid://shopify/Product/90"}),null);
  assert.equal(displayedChoice("segunda no G",usableCommerceContext({...chosen,updatedAt:"2001-01-01"})),null);
  const pending={...chosen!,selection:{Tamanho:"G"},awaitingPurchaseLink:true};
  // An explicit intention to buy can trigger a fresh variant check without a prior pitch.
  assert.ok(requestsSelectedPurchaseLink("Quero comprar",pending));
  assert.ok(requestsSelectedPurchaseLink("Quero comprar",{...pending,awaitingPurchaseLink:false}));
  for(const text of ["pode mandar o link","sim, quero fechar"]) {
    assert.equal(requestsSelectedPurchaseLink(text,pending),true,text);
    assert.equal(requestsSelectedPurchaseLink(text,{...pending,awaitingPurchaseLink:false}),false,text);
  }
  for(const text of ["Quero comprar outra","Ainda não quero comprar","Quero comprar mas não no G","Quero comprar duas","Não mande o link"])
    assert.equal(requestsSelectedPurchaseLink(text,pending),false,text);
});

import {availableDisplayedModels,catalogFollowup,declinesOnlyLink} from "../lib/shopify-conversation-catalog.ts";

test("declining the link clears the offer and preserves the selection",()=>{
  const selected={connectionId:"demo",productId:"gid://shopify/Product/1",productName:"Solar",updatedAt:new Date().toISOString(),
    selection:{Tamanho:"M"},awaitingPurchaseLink:true};
  for(const text of ["não quero o link","sem link por favor","link não","Não manda o link, obrigado."]){
    const result=catalogFollowup(text,selected).turn!;
    assert.equal(result.status,"website_declined");
    assert.equal(result.context?.awaitingPurchaseLink,false);
    assert.deepEqual(result.context?.selection,selected.selection);
    assert.ok(!result.verifiedUrls?.length);
    assert.equal(requestsSelectedPurchaseLink("sim",result.context),false);
    const restored=usableCommerceContext(result.context);
    assert.equal(requestsSelectedPurchaseLink("Quero comprar",restored),false);
    assert.equal(requestsSelectedPurchaseLink("pode mandar o link",restored),true);
  }
  for(const text of ["não quero o link, me manda fotos","manda o link","sem link, qual o preço?"])assert.equal(declinesOnlyLink(text),false);
});

test("alternatives keep the requested size and menu order, even when the provider changes order",()=>{
  const shown=["A","B","C","D"].map((name,i)=>({id:"gid://shopify/Product/"+i,name}));
  const products=shown.map((item,i)=>({...item,status:"ACTIVE",onlineStoreUrl:"https://example.com",variantsComplete:true,
    variants:[{availability:"in_stock",options:[{name:"Tamanho",value:i===2?"P":"M"}]}]})).reverse();
  const pick=(rows:typeof products)=>availableDisplayedModels(shown,rows as any,shown[0].id,"M");
  assert.deepEqual(pick(products),[{position:2,name:"B"},{position:4,name:"D"}]);
  assert.deepEqual(pick(products.map(p=>({...p,variantsComplete:false}))),[]);
  assert.deepEqual(pick(products.map(p=>({...p,name:"renamed"}))),[]);
  assert.deepEqual(pick(products.map(p=>({...p,onlineStoreUrl:""}))),[]);
  assert.deepEqual(pick(products.map(p=>({...p,variants:[]}))),[]);
});

import { acceptedStoreLookup } from "../lib/shopify-conversation-catalog.ts";

test("a delivered offer to check the store resumes the buyer's request across a greeting", () => {
  const client = (text:string) => ({sender:"client",text});
  const agent = (text:string) => ({sender:"agent",text,deliveryStatus:"read"});
  const history = [
    client("Boa noite vocês tem camisa do galo ?"), agent("Qual modelo você quer ver?"),
    client("Quais modelos você tem disponível?"), agent("Quer que alguém da equipe confira?"),
    client("Boa noite"), agent("Boa noite! Posso te ajudar com a camisa do Galo. Se quiser, eu confiro os modelos disponíveis.")
  ];
  for (const answer of ["Pode conferir por favor", "sim", "Pode conferir, por favor.", "Pode olhar?", "Quais modelos?"])
    assert.equal(acceptedStoreLookup(answer,history,12000),"camisa do galo");
  for (const answer of ["não", "não, pode chamar", "quero um vendedor","pode mandar o link", "pode, mas do Vasco","pode cancelar","sim, no G"])
    assert.equal(acceptedStoreLookup(answer,history,4000),null);
  assert.equal(acceptedStoreLookup("sim",history,901000),null);
  for(const last of [agent("Quer que alguém da equipe confira os modelos?"),agent("Posso olhar os modelos da camisa do Vasco?"),
    agent("Posso consultar o pedido?"),agent("Posso conferir os modelos ou chamar a equipe?"),
    {...history.at(-1)!,deliveryStatus:"failed"},client("outro assunto")])
    assert.equal(acceptedStoreLookup("sim",[...history.slice(0,-1),last],2000),null);
  assert.equal(acceptedStoreLookup("pode",[client("Oi"),history.at(-1)!],1000),null);
  assert.equal(acceptedStoreLookup("sim",[client("Tem fone bluetooth?"),agent("Quer que eu consulte os modelos disponíveis?")],500),"fone bluetooth");
  assert.equal(acceptedStoreLookup("sim",[client("Tem camisa do Atlético Mineiro?"),history.at(-1)!],500),"camisa do atlético mineiro");
});
