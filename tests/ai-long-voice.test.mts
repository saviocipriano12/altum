import {test} from "node:test";
import assert from "node:assert/strict";
import {waitingForExample,quotedExercise,quotedNarrative,simplePixQuestion,verifiedTrialQuestion} from "../lib/server/ai/voice-context.ts";
import {enrollmentAfterLink} from "../lib/server/ai/service-evidence.ts";
import {requestsSelectedPurchaseLink} from "../lib/shopify-conversation-catalog.ts";

test("future voice is not an already heard example",()=>{
  assert.equal(waitingForExample("Vou te mandar uma frase em português. Me diga só se entendeu a palavra relacionada a viagem, sem mudar nada no cadastro."),"Pode mandar a frase.");
  assert.equal(waitingForExample("Vou te mandar um áudio. Me diz o preço também"),null);
  assert.equal(waitingForExample("Vou te mandar uma frase. Me diga o tema: viagem"),null);
  assert.equal(waitingForExample("Já mandei a frase, me diga o assunto"),null);
});

const setup={sender:"client",type:"text",text:"As duas próximas gravações são exemplos, me diga o assunto."};
const clip={sender:"client",type:"audio",text:"A viagem é um exemplo."};
const agent={sender:"agent",type:"text",text:"Pode mandar."};

test("examples have an explicit end and require a verified voice transcript",()=>{
  assert.ok(quotedExercise([setup,agent],"audio",true));
  assert.ok(quotedExercise([setup,agent,clip,agent],"audio",true));
  assert.equal(quotedExercise([setup,agent,clip,agent,clip],"audio",true),false);
  assert.equal(quotedExercise([setup,agent,{...setup,text:"Mudando de assunto"}],"audio",true),false);
  assert.equal(quotedExercise([setup,agent],"audio",false),false);
  assert.equal(quotedExercise([setup,agent],"text",true),false);
  assert.equal(quotedExercise([agent,clip],"audio",true),false);
});
test("quoted language does not disable payment or commercial questions",()=>{
  assert.ok(quotedNarrative(true,"O traslado não estava incluído no preço da viagem."));
  assert.equal(quotedNarrative(false,"O traslado não estava incluído no preço da viagem."),false);
  for(const q of ["Qual o preço?","Diz o preço do plano","O preço é R$ 20","Quero ver o preço","Confirma o preço no Pix"]) {
    assert.equal(quotedNarrative(true,q),false,q);
  }
});
test("a general payment-method question cannot confirm a transfer or ask for a credential",()=>{
  for(const q of ["Sabe se dá pra pagar via Pix?","Vocês aceitam Pix?","Posso pagar por Pix?"])assert.ok(simplePixQuestion(q),q);
  for(const q of ["Já mandei Pix","Qual a chave Pix?","Vocês aceitam Pix? Quero reembolso","Manda o Pix","Pix caiu?","Não aceitam Pix?"])assert.equal(simplePixQuestion(q),false,q);
});
test("trial cost is not the course fee and never implies a booking",()=>{
  const active={content:"Há aula experimental gratuita, com horário confirmado somente pela secretaria."};
  const q="Mas tem aula de teste antes? Quanto custa?";
  assert.match(verifiedTrialQuestion(q,[active])!,/gratuita.*secretaria/);
  assert.equal(verifiedTrialQuestion(q,[active,{content:"A aula experimental custa 50 reais."}]),null);
  assert.equal(verifiedTrialQuestion(q,[{...active,useInAi:false}]),null);
  assert.equal(verifiedTrialQuestion("A aula experimental é gratuita? E o curso, quanto custa?",[active]),null);
  assert.equal(verifiedTrialQuestion("Quero marcar agora uma aula experimental. Quanto custa?",[active]),null);
});
test("a saved course link is not a registration receipt",()=>{
  const context={productId:"gid://shopify/Product/100",productName:"Inglês",selection:{},connectionId:"school",updatedAt:new Date().toISOString()};
  const q="me passa o link do curso pra eu guardar";
  assert.ok(requestsSelectedPurchaseLink(q,context));
  assert.equal(requestsSelectedPurchaseLink(q,null),false);
  assert.equal(requestsSelectedPurchaseLink("não "+q,context),false);
  assert.match(enrollmentAfterLink("O link já vale como matrícula?","",[{content:"A secretaria confirma inscrições."}])!,/não confirma.*secretaria/);
});

import {explicitPriceSearch} from "../lib/server/ai/service-agent.ts";
import {budgetScenario} from "../lib/catalog-discovery.ts";
import {hasCurrentInboundEnrichment,inboundSourceProof,conversationAudioTranscript} from "../lib/server/ai/inbound-enrichment-source.ts";

test("explicit offer names are copied from the request and never guessed from a pronoun",()=>{
  const question="Quero saber o valor do curso Inglês para Viagens.";
  assert.deepEqual(explicitPriceSearch(question),{kind:"product_search",query:"Inglês para Viagens",evidence:question,confidence:1});
  assert.equal(explicitPriceSearch("Qual o valor desse?"),null);
  assert.equal(explicitPriceSearch("Qual o valor do curso dele?"),null);
  assert.equal(explicitPriceSearch("Quero saber o valor do curso Inglês ou Português"),null);
});

test("a quote excluding delivery is not a cart update",()=>{
  assert.deepEqual(budgetScenario("Ainda quero uma unidade, pode fazer a conta sem incluir frete?"),{units:1,ceiling:null});
  assert.equal(budgetScenario("Quero uma unidade, fazer a conta com frete?"),null);
  assert.equal(budgetScenario("Quero uma unidade, fazer a conta sem frete e fechar o pedido"),null);
});

test("elapsed time alone preserves the transcript, modifying the source invalidates it",()=>{
  const stamp={toMillis:()=>50};
  const original={type:"audio",sender:"client",createdAt:{seconds:12,nanoseconds:0},mediaUrl:"https://example.invalid/test.ogg"};
  const saved={...original,aiMediaSourceProof:inboundSourceProof(original,stamp),aiMediaWriteToken:"qa",aiNormalizedText:"É para o Rafael."};
  assert.equal(conversationAudioTranscript(saved,stamp)?.status,"ready");
  assert.equal(hasCurrentInboundEnrichment({...saved,createdAt:{seconds:11,nanoseconds:0}},stamp),false);
  assert.equal(hasCurrentInboundEnrichment({...saved,mediaUrl:"https://example.invalid/other.ogg"},stamp),false);
  assert.equal(hasCurrentInboundEnrichment(saved,{toMillis:()=>51}),false);
});

import {selectionRecap,collarInquiry,readCollar} from "../lib/shopify-conversation-catalog.ts";
import type {LiveCatalogResult} from "../lib/shopify-live-catalog.ts";

const chosen={connectionId:"a",productId:"1",productName:"Camisa Horizonte",updatedAt:new Date().toISOString(),selection:{Tamanho:"G"}};
test("a recap is only a remembered interest, never a link, price or order",()=>{
  const q="O que já sabe sobre meu pedido, sem os links?";
  assert.match(selectionRecap(q,chosen)!,/Horizonte, tamanho G.*não confirma/);
  assert.equal(selectionRecap(q,null),null);
  assert.equal(selectionRecap(q,{...chosen,pendingProducts:[{id:"2",name:"B"}]}),null);
  assert.equal(selectionRecap("Me resume meu pedido e confirma o pagamento",chosen),null);
  assert.equal(selectionRecap(q,{...chosen,productName:"https://example.invalid"}),null);
});
test("collar requires fresh, consistent merchant evidence in the selected store",()=>{
  assert.ok(collarInquiry("Ela é gola polo?"));
  assert.equal(collarInquiry("Ela é gola polo? E qual o prazo?"),false);
  const catalog:LiveCatalogResult={source:"shopify_live",connectionId:"a",checkedAt:new Date().toISOString(),currency:"BRL",productsComplete:true,
    products:[{id:"1",name:"Camisa Horizonte",description:"",onlineStoreUrl:"https://shop.fixture.invalid/products/horizonte",
      status:"ACTIVE",tags:["gola redonda"],tagsComplete:true,variants:[],variantsComplete:true,imageUrl:null}]};
  assert.match(readCollar(catalog,chosen).responseText,/Horizonte tem gola redonda/);
  for(const test of [{...catalog,connectionId:"b"},{...catalog,checkedAt:new Date(0).toISOString()},
    {...catalog,products:[{...catalog.products[0],tagsComplete:false}]},
    {...catalog,products:[{...catalog.products[0],tags:["gola polo","gola redonda"]}]}]) {
    assert.match(readCollar(test,chosen).responseText,/Não consegui confirmar/);
  }
});

import {resolveServiceTurn} from "../lib/server/ai/service-agent.ts";
test("an introductory learning goal with a published schedule never needs a speculative catalog retry",async()=>{
  const text="Oi, aqui é a Rosa. Meu filho Enzo vai viajar pro Chile em outubro e precisa destravar o inglês. Eu tô no trabalho, responde por escrito, por favor.";
  const schedule="O curso Inglês para Viagens é online ao vivo, terças e quintas das 19h às 20h, durante oito semanas.";
  const fail=async()=>{throw Error("Unexpected lookup or replanning")};
  for(const responseText of ["Posso te orientar com o Inglês para Viagens, online ao vivo, terças e quintas das 19h às 20h, por oito semanas. Para o Enzo, você quer a turma completa ou a aula experimental gratuita?",
    "Temos o Inglês para Viagens online ao vivo, às terças e quintas, das 19h às 20h, com gravações por 30 dias. Para eu indicar o melhor caminho, me diga quando ele quer começar."]){
    const result=await resolveServiceTurn({text,history:text,selected:false,canRead:true,read:fail,revise:fail,
      knowledgeSources:[{content:"Escola de idiomas. "+schedule+" Aulas gravadas ficam disponíveis por 30 dias."}],
      initial:{provider:"openai",model:"fixture",fallbackUsed:false,confidence:1,decision:"respond",reason:"test",messageIntent:"catalog_request",answerMode:"verified_only",
        catalogSearch:{kind:"product_search",evidence:text,query:"Inglês para Viagens",confidence:1},responseText}});
    assert.equal(result.catalog,null);
    assert.equal(result.plan.catalogSearch,undefined);
    assert.equal(result.plan.responseText,schedule);
  }
});
