import test from "node:test";
import assert from "node:assert/strict";
import { serviceEngineFor, respectsServicePilot, servicePilotFor,serviceRequest } from "../lib/ai-service-pilot.ts";
import { resolveServiceTurn } from "../lib/server/ai/service-agent.ts";
import type {ConversationAgentResult as Plan} from "../lib/server/ai/router.ts";
import {catalogTurnFallback} from "../lib/shopify-conversation-catalog.ts";

const scope={tenantId:"account",chatId:"chat",rollout:{mode:"automatic" as const, rolloutPercent:100,agentVersion:"v2",exclusiveTest:{tenantId:"account",chatIds:["chat"]}}};
const grant=JSON.stringify({tenantId:"account",chatId:"chat",profile:"mini"});
test("pilot requires a server opt-in and a single exact matching chat",()=>{
  assert.equal(servicePilotFor(scope,grant),"mini");
  for(const wrong of [undefined,"", "{",grant.replace("mini","unknown"),grant.replace("account","other"),grant.replace(':"chat"',':"other"')])
    assert.equal(servicePilotFor(scope,wrong),undefined);
  for(const altered of [{tenantId:"other"},{chatId:"chat2"},{rollout:undefined},
    {rollout:{...scope.rollout,mode:"shadow" as const}},{rollout:{...scope.rollout,exclusiveTest:{tenantId:"account",chatIds:["chat","other"]}}}])
    assert.equal(servicePilotFor({...scope,...altered},grant),undefined);
  assert.equal(serviceRequest("full",[]).store,false);
});

test("a pinned pilot cannot silently switch responders; the engine release never grants send rights",()=>{
  const release=JSON.stringify({version:"service_v2",tenantId:"account",profile:"full"});
  const multi={...scope,rollout:{...scope.rollout,agentVersion:"service_v2",exclusiveTest:{tenantId:"account",chatIds:["chat","other"]}}};
  assert.equal(serviceEngineFor(scope,grant,release),"mini");
  assert.equal(respectsServicePilot(multi,grant),false);
  assert.equal(respectsServicePilot({...multi,rollout:{...multi.rollout,exclusiveTest:undefined}},grant),false);
  assert.equal(serviceEngineFor(multi,grant,release),undefined);
  assert.equal(serviceEngineFor(multi,undefined,release),"full");
  assert.equal(serviceEngineFor({...multi,chatId:"outside"},undefined,release),undefined);
  assert.equal(serviceEngineFor({...multi,rollout:{...multi.rollout,rolloutPercent:0}},undefined,release),undefined);
  assert.equal(serviceEngineFor(scope,undefined,release),undefined);
  assert.equal(serviceEngineFor(multi,undefined,release.replace("account","other")),undefined);
});
const request:Plan={provider:"openai",model:"test",decision:"respond",reason:"test",responseText:"Qual o tamanho?",confidence:1,
  answerMode:"verified_only",messageIntent:"catalog_request",fallbackUsed:false,inputTokens:10,
  catalogSearch:{kind:"product_search",query:"Aurora",evidence:"Aurora",confidence:1}};
const base={text:"Aurora manga curta",history:"Aurora manga curta",initial:request,selected:false,canRead:true,
  read:async()=>{throw Error("unexpected read")},revise:async()=>{throw Error("unexpected model")}};
test("conversational turns, handoffs and denied reads cannot reach the store", async()=>{
  const direct={...request,answerMode:"direct" as const,messageIntent:"memory_question" as const,catalogSearch:undefined,responseText:"O passeio é em novembro."};
  assert.equal((await resolveServiceTurn({...base,initial:direct})).plan.responseText,direct.responseText);
  assert.equal((await resolveServiceTurn({...base,initial:{...request,decision:"handoff"}})).catalog,null);
  assert.equal((await resolveServiceTurn({...base,canRead:false})).catalog?.status,"catalog_plan_unverified");
});
test("the agent can repair an unsupported proposal once without a speculative lookup",async()=>{
  const invalid={...request,catalogSearch:{kind:"product_search",query:"Outro",evidence:"Outro",confidence:1}};
  const reads:unknown[]=[];
  const result=await resolveServiceTurn({...base,initial:invalid,revise:async()=>request,
    read:async i=>{reads.push(i.interpretation);return catalogTurnFallback("selection","Qual tamanho?")}});
  assert.deepEqual(reads,[request.catalogSearch]);
  assert.equal(result.plan.inputTokens,20);
});
test("a failed search never loops or repeats the same query",async()=>{
  let reads=0;
  const result=await resolveServiceTurn({...base,read:async()=>{reads++;return {...catalogTurnFallback("not_found",""),needsInterpretation:true}},revise:async()=>request});
  assert.equal(reads,1);
  assert.equal(result.catalog?.status,"catalog_plan_unverified");
});
test("unsupported extra prices and links never replace the store's verified answer",async()=>{
  const fact={...catalogTurnFallback("in_stock","Aurora custa R$ 99,90."),verifiedPrice:true,decision:"respond" as const};
  for(const responseText of ["Aurora custa R$ 1,00.","Aurora custa R$ 99,90. https://wrong.invalid","Pedido criado. Aurora custa R$ 99,90."]){
    const result=await resolveServiceTurn({...base,initial:{...request,answerMode:"combine"},read:async()=>fact,
      revise:async()=>({...request,catalogSearch:undefined,answerMode:"direct",responseText})});
    assert.equal(result.catalog?.responseText,fact.responseText);
  }
});

test("clarifications need no read, skip is respected and fabricated receipts cannot pass as advice",async()=>{
  const plan={...request,catalogSearch:undefined,answerMode:"direct" as const,responseText:"Quanto pretende gastar?"};
  assert.equal((await resolveServiceTurn({...base,initial:plan})).catalog,null);
  assert.equal((await resolveServiceTurn({...base,initial:{...request,decision:"skip"}})).plan.decision,"skip");
  for (const responseText of ["Seu pedido já foi criado.","Pagamento confirmado!","Agendei a reunião."]) {
    const result=await resolveServiceTurn({...base,canRead:false,initial:{...plan,messageIntent:"other",responseText}});
    assert.equal(result.catalog?.status,"catalog_plan_unverified");
  }
});

test("unconfirmed booking is never repaired using a store lookup", async () => {
  const turn = await resolveServiceTurn({...base,initial:{...request, catalogSearch:undefined,
    messageIntent:"business_question", responseText:"Sua aula foi agendada para quinta."}});
  assert.equal(turn.catalog,null);
  assert.equal(turn.blockedReason,"unverified_booking");
  assert.doesNotMatch(turn.plan.responseText || "",/foi agendada|loja/i);
});

test("informa a gratuidade da aula sem criar uma reserva ou consultar o estoque", async () => {
  const turn = await resolveServiceTurn({...base,text:"Posso fazer uma aula de teste sem pagar?",
    knowledgeSources:[{content:"Há aula experimental gratuita, com horário confirmado somente pela secretaria."}],
    initial:{...request,catalogSearch:undefined,messageIntent:"business_question",responseText:"Sim, tem aula experimental gratuita. O horário é confirmado só pela secretaria."}});
  assert.equal(turn.catalog,null);
  assert.equal(turn.plan.responseText,"A aula experimental é gratuita. A secretaria confirma o horário.");
});

test("um preço com nome explícito pode ser consultado mesmo se o modelo omitir a busca", async () => {
  const initial={...request,catalogSearch:undefined};
  const reads:unknown[]=[];
  for (const text of ["me passa o preço do curso Inglês para Viagens", "valor da Cama Nuvem"]) {
    await resolveServiceTurn({...base, initial,text,read:async i=>{reads.push((i.interpretation as {query:string}).query);return catalogTurnFallback("in_stock","Preço consultado.");}});
  }
  assert.deepEqual(reads,["Inglês para Viagens","Cama Nuvem"]);
  assert.equal((await resolveServiceTurn({...base,initial,canRead:false,text:"valor da Cama Nuvem"})).catalog?.status,"catalog_plan_unverified");
});
test("as dúvidas sobre políticas publicadas dispensam consulta ao estoque", async () => {
  const knowledgeSources = [{content:"O curso de férias é online, terças e quintas das 19h às 20h. Aulas gravadas ficam disponíveis por 15 dias. Material digital incluído."}];
  for(const [text,draft,expected] of [
    ["Quais os outros dias e o horário?", "Além de terça, tem quinta também. O horário é das 19h às 20h.", "quinta"],
    ["E o material, preciso comprar por fora?", "O material é digital.", "incluído"],
    ["Tem gravação?", "Sim, por 30 dias.", "15 dias"],
    ["Por quanto tempo dá pra ver depois?", "Fica disponível por 30 dias.", "15 dias"]
  ]){
    const result = await resolveServiceTurn({...base,text,knowledgeSources,initial:{...request,catalogSearch:undefined,messageIntent:"business_question",responseText:draft}});
    assert.equal(result.catalog,null);
    assert.ok(result.plan.responseText?.includes(expected));
  }
});

test("a request for a named product cannot be fulfilled with an unfiltered sample", async()=>{
  for (const item of ["Tênis Aurora Flex", "Perfume Violeta", "Cafeteira Solar", "Camisa Horizonte Azul"]) {
    const text="Vocês têm "+item+"?";
    const browse={...request,catalogSearch:undefined,catalogBrowse:{evidence:text,confidence:1}};
    const corrected={...request,catalogSearch:{kind:"product_search",query:item,evidence:item,confidence:1}};
    let reads=0, repairs=0;
    const result=await resolveServiceTurn({...base,text,history:text,initial:browse,
      read:async task=>{
        reads++;
        assert.equal(task.catalogBrowse,undefined);
        assert.deepEqual(task.interpretation,corrected.catalogSearch);
        return catalogTurnFallback("product_selection","Qual versão?");
      },
      revise:async ({toolFeedback})=>{repairs++;assert.equal(toolFeedback?.reason,"invalid_evidence");return corrected;}});
    assert.equal(result.catalog?.status,"product_selection");
    assert.equal(reads,1);
    assert.equal(repairs,1);
  }
});

test("a failed exact lookup cannot degrade to browsing or an old selection",async()=>{
  const text="Me mostra opções do Aurora";
  for(const repair of [{catalogBrowse:{evidence:text,confidence:1}},
    {catalogContinuation:{action:"continue_selection",evidence:text,confidence:1}}]) {
    let reads=0;
    const result=await resolveServiceTurn({...base,text,selected:true,
      read:async()=>{reads++;return {...catalogTurnFallback("not_found",""),needsInterpretation:true};},
      revise:async()=>({...request,catalogSearch:undefined,...repair})});
    assert.equal(reads,1);
    assert.equal(result.catalog?.status,"catalog_plan_unverified");
  }
});

test("general shopping help still permits a bounded discovery read",async()=>{
  const text="Me ajude a escolher um presente para meu pai, até 180 reais. Ele usa G.";
  const result=await resolveServiceTurn({...base,text,initial:{...request,catalogSearch:undefined,catalogBrowse:{evidence:text,confidence:1}},
    read:async task=>{assert.ok(task.catalogBrowse);return catalogTurnFallback("guided_options","Opções");}});
  assert.equal(result.catalog?.status,"guided_options");
});
