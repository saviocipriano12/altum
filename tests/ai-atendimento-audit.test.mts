import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const {namedGarmentSearch:search,photoMenuChoice:photo,asksForModelSizes:asks,requestsCatalogPhotos:wants}=require('../lib/shopify-conversation-catalog.ts');
const {serviceOpening:open,canBrowseWithoutTitle:browse}=require('../lib/server/ai/service-agent.ts');
const {composeAiResponse:compose}=require('../lib/server/ai/response-composer.ts');
const {pendingCustomerBurst:burst}=require('../lib/server/ai/customer-content.ts');
const menu={connectionId:"fiction",productId:"",productName:"",selection:{},updatedAt:new Date().toISOString(),pendingProducts:["Camisa Aurora Titular","Camisa Aurora Reserva","Camisa Aurora Juvenil","Camisa Aurora Uniforme 3"].map((name,i)=>({name,id:"p"+(i+1)})),awaitingPhotoChoice:true};
function record(group:string,input:unknown,expected:unknown,actual:unknown) {
  test(group+' / '+String(input),()=>assert.deepEqual(actual,expected));
}
for(const [q,v] of [
["sou de Belo Horizonte, quero camisa do Aurora", "camisa aurora"],
["qual o prazo de entrega da camisa do Aurora?",null],
["Não quero camisa do Aurora",null],
["A camisa do Aurora rasgou, preciso devolver",null],
["Comprei a camisa do Aurora, que dia chega?",null],
["Minha camisa do Aurora não chegou",null],
["Camisa do Aurora tamanho M", "camisa aurora"],
["A camisa do Aurora é original?",null],
["Tem camisa do Aurora e do Horizonte?",null],
["Camisa do Aurora, mas não a reserva",null],
["Quero camisa do Aurora até 100 reais","camisa aurora"],
["Tem camisa do Aurora por menos de 100?",null],
["A camisa do Aurora custa quanto?", "camisa aurora"],
["Tem camisa do Aurora? Quero pagar no Pix",null],
["Camisa do Aurora no G","camisa aurora"],
["Quero camisa do Aurora para uma menina de 6 anos",null],
["Camisa do Aurora, quero falar com um vendedor",null],
["Tem camisa do Aurora?\nNa verdade é do Horizonte","camisa horizonte"],
["Tem camisa do Aurora disponível?","camisa aurora"]
]) record("atalho de busca",q,v,search(q));
for(const [q,v] of [["a segunda","p2"],
  ["reserva","p2"],
  ["a do uniforme 3","p4"],
  ["a terceira","p3"],
  ["não a segunda",null],
  ["duas",null],
  ["a segunda e a terceira",null],
  ["a 2, sem foto",null],
  ["tem a foto do uniforme 3?","p4"],
  ["segunda-feira",null],
  ["a segunda não, a primeira","p1"],
  ["manda a foto do titular","p1"],
  ["não me manda mais foto",null]])record('foto',q,v,photo(q,menu));
for(const [q,v] of [["Pode enviar a imagem?",true],
  ["Não me mande fotos",false],
  ["Não me manda foto",false],
  ["Não quero mais fotos",false],
  ["Sem foto, manda o link",false],
  ["Só quero os tamanhos, não a foto",false],
  ["Dispenso a foto.",false],
  ["Não precisa mandar a foto",false],
  ["Não quero receber foto",false],
  ["Prefiro só texto, nada de fotos",false],
  ["A foto não abriu",false]])record("pedido de foto",q,v,wants(q));
for (const [q,v] of [["Quais os tamanhos?",true],
  ["Que numerações estão disponíveis?",true],
  ["Tamanhos disponíveis?",true],
  ["Quais tamanhos? Sem foto.",true],
  ["Qual o tamanho que você tem disponível? Você tem foto dela?",true],
  ["Qual é o tamanho da segunda?",false],
  ["Quais os tamanhos do modelo titular?",false]])record('tamanhos',q,v,asks(q));
for (const [q,v] of [["Me ajude a escolher um presente",true],
  ["Me mostra camisetas do Aurora",false],
  ["Tem perfume Violeta?",false],
  ["Quais os modelos do tênis Sol?",false],
  ["Quero algo para presentear minha filha",true]])record('busca geral',q,v,browse(q));
const qa={inboundText:"Tem camisa do Aurora?",channel:"whatsapp",decision:"respond",allowConversationParts:true};for(const [q,v] of [["Tenho estes modelos do Horizonte e da Estrela.",false],
  ["Encontrei estas opções na loja.\n\n1) Horizonte\n2) Estrela\n\nQual você prefere?",false],
  ["Sou a assistente virtual.\n\nComo posso te ajudar?",true]]){const o=compose({...qa,draftText:q,verifiedInventory:true});record("validação do texto",q,v,o.text===q||o.text.includes("Horizonte")||o.text.includes("assistente virtual"))}
for(const [q,v] of [["Boa tarde, qual é seu nome?",2],
  ["Como você se chama?",2],
  ["Quem é você?",2],
  ["Você é robô?",2],
  ["Olá",1]]){const draft=open(q,undefined,99,"Agente LOJA MODELO");record('atalho de abertura',q,v,draft?compose({...qa,inboundText:q,draftText:draft}).messages.length:0)}

test('Pausa para informar tamanho mantém o pedido e para na primeira resposta',()=>{
  const prompt={sender:"client",text:"Tem camisa do Aurora?",createdAt:1000,id:"1"};
  const last={sender:"client",text:"M",createdAt:31001,id:"2"};
  assert.equal(burst([prompt,last],"2","M").text,prompt.text+"\nM");
  assert.equal(burst([prompt,last],"2","Preciso trocar meu pedido").text,"Preciso trocar meu pedido");
  assert.equal(burst([prompt,{...prompt,sender:"agent",id:"3"},last],"2","M").text,"M");
  assert.equal(burst([prompt,{...last,createdAt:92000}],"2","M").text,"M");
});
test("Pequeno desvio entre relógios não penaliza uma pergunta completa",()=>{
  const {pilotSettleDelay}=require("../lib/server/ai/turn-coordinator.ts");
  const input={nowMs:10000,debounceMs:3500,type:"text",text:"Tem a M?"};
  assert.equal(pilotSettleDelay({...input,savedAtMs:10001}),2000);
  assert.equal(pilotSettleDelay({...input,savedAtMs:11000}),3500);
});
