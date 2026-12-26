import test from "node:test";
import assert from "node:assert/strict";
import {resolveServiceTurn} from "../lib/server/ai/service-agent";
import {publishedScheduleIntro,publishedLessonTerms} from "../lib/server/ai/service-evidence";
import {customerSourceCatalogSize} from "../lib/server/ai/customer-content";
import {budgetScenario,buyerCeiling,quoteSubtotal,isCoolingComparison,isMenuReference} from "../lib/catalog-discovery";
import {requestsSelectedPurchaseLink,alternateSizeInquiry,checkAlternateSize,selectedCatalogIntent} from "../lib/shopify-conversation-catalog";
import {normalizeShopifyLiveCatalog} from "../lib/shopify-live-catalog";

const selected={connectionId:"demo",productId:"gid://shopify/Product/1",productName:"Horizonte",selection:{Tamanho:"G"},updatedAt:new Date().toISOString()};
const sources=[{content:"O curso Inglês para Viagens é online ao vivo, terças e quintas das 19h às 20h, durante oito semanas. Aulas gravadas disponíveis por 30 dias."}];

test("schedule must match both the question and an active source",()=>{
  const offer="Temos o curso Inglês para Viagens.";
  assert.match(publishedScheduleIntro(offer,"Ele precisa praticar inglês",sources)!,/terças e quintas/);
  assert.equal(publishedScheduleIntro(offer,"Eu preciso de italiano",sources),null);
  assert.equal(publishedScheduleIntro(offer,"Ele precisa de inglês",[{...sources[0],useInAi:false}]),null);
  assert.equal(publishedLessonTerms("A gravação substitui a aula presencial?",sources),null);
});
test("pure buyer recall is separate from product amounts",async()=>{
  const recall=async (responseText:string, observedBuyerBudget?:string)=>resolveServiceTurn({
    observedBuyerBudget, text:"Qual era meu limite?",history:"",canRead:true,selected:true,
    initial:{provider:"openai",model:"test",decision:"respond",reason:"test",responseText,confidence:1,
      messageIntent:"memory_question",answerMode:"direct",fallbackUsed:false},
    read:async()=>{throw Error("unexpected store")},revise:async()=>null});
  assert.equal((await recall("Seu limite era de R$ 180.","180 reais")).catalog,null);
  for(const text of ["Seu limite era R$ 181.","Seu limite era R$ 180. Custa R$ 180.","O produto custa R$ 180."])
    assert.ok((await recall(text,"180 reais")).catalog);
  assert.ok((await recall("Seu limite era R$ 180.")).catalog);
});
test("spoken budget and size must be customer statements",()=>{
  const text="Ele usa tamanho médio. Meu limite é cento e oitenta reais. Não gosto de gola polo. Me responde por texto, tá?";
  assert.equal(buyerCeiling(text),18000);
  const size=(text:string,sender="client")=>customerSourceCatalogSize(undefined,[{sender,text}]);
  assert.equal(size(text),"M");
  assert.equal(size(text,"agent"),null);
  for(const v of ["Presente grande","Tamanho médio ou grande","Não quero tamanho grande","Ele usa tamanho pequeno?"]) assert.equal(size(v),null,v);
  assert.deepEqual(selectedCatalogIntent("Peraí, eu falei errado. É tamanho grande, letra G. Não quero duas, é uma só."),{kind:"size",value:"G"});
  assert.equal(selectedCatalogIntent("Corrigindo, é tamanho grande, letra P."),null);
  assert.deepEqual(selectedCatalogIntent("Pera aí, eu falei errado. É tamanho grande, letra G."),{kind:"size",value:"G"});
});
test("compare only, no purchase authorization",()=>{
  const heat="Ele corre no calor, então prefiro a que tem tecido respirável. Qual você indica?";
  assert.equal(isCoolingComparison(heat),true);
  assert.equal(isCoolingComparison("Não quero tecido respirável. Qual você indica?"),false);
  assert.equal(isMenuReference("Qual a diferença da Aurora para a Horizonte?"),true);
  assert.equal(requestsSelectedPurchaseLink(heat,selected),false);
});
test("repeated links stay anchored to the chosen item and variant",()=>{
  for(const text of ["Não manda foto. Quero ver o link da que escolhi.","Agora quero só o link da Horizonte no tamanho grande. Sem fotos, por favor."])
    assert.equal(requestsSelectedPurchaseLink(text,selected),true);
  for(const text of ["Não quero o link da que escolhi.","Agora quero só o link da Outra no tamanho grande.","Agora quero só o link da Horizonte no tamanho pequeno."])
    assert.equal(requestsSelectedPurchaseLink(text,selected),false);
  assert.equal(requestsSelectedPurchaseLink("Me manda o link do curso de novo.",{...selected,productName:"Curso de inglês"}),true);
  assert.equal(requestsSelectedPurchaseLink("Me manda o link do curso de novo.",null),false);
});
test("hypothetical price check binds fresh size prices, never changes selection",()=>{
  const q="Se eu mudar pra GG, altera o preço?";
  assert.equal(alternateSizeInquiry(q),"GG");
  assert.equal(selectedCatalogIntent(q),null);
  const catalog=normalizeShopifyLiveCatalog({shop:{currencyCode:"BRL"},products:{pageInfo:{hasNextPage:false},nodes:[{
    id:selected.productId,title:"Horizonte",status:"ACTIVE",onlineStoreUrl:"https://fixture.invalid/h",
    variants:{pageInfo:{hasNextPage:false},nodes:["G","GG"].map((value,i)=>({id:"gid://shopify/ProductVariant/"+(10+i),
     price:"169.90",title:value,inventoryPolicy:"DENY",sellableOnlineQuantity:2,availableForSale:true,inventoryQuantity:2,
     selectedOptions:[{name:"Tamanho",value}]}))}}]}},"demo",new Date().toISOString());
  const turn=checkAlternateSize(catalog,selected,"GG",true);
  assert.match(turn.responseText,/169,90.*mesmo preço/);
  assert.equal(turn.context,null);
  assert.equal(selected.selection.Tamanho,"G");
  for(const change of [{currency:"USD"},{checkedAt:"2020-01-01"},{connectionId:"other"}])
    assert.equal(checkAlternateSize({...catalog,...change},selected,"GG",true).verifiedPrice,false);
});
test("subtotal checks distinguish hypothetical quantity from selection",()=>{
  assert.deepEqual(budgetScenario("Se eu levar duas, cabe no meu limite?"),{units:2,ceiling:null});
  assert.deepEqual(budgetScenario("Quanto sobra dos meus cento e oitenta se eu pegar só uma?"),{units:1,ceiling:18000});
  assert.equal(budgetScenario("Se eu levar duas, confirma a compra?"),null);
  const brief={size:"M",ceilingCents:18000,avoidPolo:true,units:1,deliveryPending:false};
  assert.match(quoteSubtotal(brief,16990),/Sobram R\$\s*10,10/);
  assert.match(quoteSubtotal({...brief,units:2},16990),/339,80.*159,80/);
});

test("uncertain recording equivalence answers the policy gap without inventing attendance",async()=>{
  const answer=await resolveServiceTurn({text:"A gravação substitui uma aula presencial?",history:"",canRead:true,selected:true,knowledgeSources:sources,
    initial:{provider:"openai",model:"test",decision:"respond",reason:"test",responseText:"As aulas gravadas ficam disponíveis por 30 dias.",confidence:1,
      messageIntent:"business_question",answerMode:"verified_only",fallbackUsed:false},
    read:async()=>{throw Error("unexpected store")},revise:async()=>{throw Error("unexpected model")}});
  assert.equal(answer.catalog,null);
  assert.match(answer.plan.responseText!,/Não tenho confirmação.*30 dias/);
});

test("delivery question without shipping integration does not collect a postcode or promise delivery",async()=>{
  const result=await resolveServiceTurn({text:"Ainda não paguei. Entrega até sexta?",history:"",canRead:true,selected:true,
    initial:{provider:"openai",model:"test",decision:"respond",reason:"test",responseText:"Me envie o CEP que eu verifico.",confidence:1,
      messageIntent:"business_question",answerMode:"direct",fallbackUsed:false},
    read:async()=>{throw Error("unexpected store")},revise:async()=>{throw Error("unexpected model")}});
  assert.doesNotMatch(result.plan.responseText!,/CEP|eu verifico|até sexta/i);
  assert.match(result.plan.responseText!,/antes de pagar/);
  assert.deepEqual(selectedCatalogIntent("Prefiro a G mesmo. Qual era o valor?"),{kind:"size",value:"G"});
});
