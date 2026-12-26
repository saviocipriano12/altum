import {scenarios} from "./long-voice-scenarios.mts";
import {appendFileSync,writeFileSync} from "node:fs";
import {collectHandlerBaseline} from "./handler-baseline.mts";
import {storeProbes} from "./store-probes.mts";
import {openMissionSpend} from "./mission-spend.mts";

const [probe,label,mode,scope]=process.argv.slice(2);
if(!["loja","school"].includes(probe)||!/^v\d{1,2}$/.test(label)||mode!=="--paid"||!process.env.OPENAI_API_KEY||
  process.env.FIREBASE_SERVICE_ACCOUNT_KEY||process.env.GOOGLE_APPLICATION_CREDENTIALS) throw Error("Ambiente inválido");
const recheck=scope==="recheck";
const verify=scope==="verify" && probe==="school";
const focusedVoice=scope==="contrast" || verify;
const long=scope==="long"||recheck||focusedVoice;
if(long)process.env.CYPRIAN_VOICE_DEC26="long-voice-eval";
const base = new URL("../../../../outputs/voz-piloto-qa/"+probe+"-"+label+".jsonl",import.meta.url);
const ledger=openMissionSpend();
const start=ledger.snapshot();ledger.close();
if(start.frozenReason||start.remainingMicrousd<81000)throw Error("Saldo insuficiente");
const school=storeProbes.school;
const s=probe==="school";
const inputs=s?[...school.inputs.slice(0,15),"A gravação substitui uma aula presencial?", "Me manda o link do curso de novo.",
  "[voz]", "Só pra conferir, de quem é a viagem para o Chile e de quem é a do Peru?", "Antes de decidir queria a aula de teste, tem custo?",
  "[voz]", "Pode deixar anotado que é melhor de manhã."]:
  ["[voz]","Qual a mais barata das opções que cabem?", "Qual a diferença da Aurora para a Horizonte?", "[voz]",
    "Gostei da Horizonte, quanto ela custa mesmo?", "Se eu levar duas, cabe no meu limite?", "[voz]",
    "Quanto sobra dos meus cento e oitenta se eu pegar só uma?", "Não manda foto. Quero ver o link da que escolhi.",
    "Vou pensar com calma. Não me chama, eu volto.", "[voz]", "E pra quem era o presente mesmo?", "Qual era meu limite?",
    "[voz]", "Se eu mudar pra GG, altera o preço?", "Prefiro a G mesmo. Qual era o valor?", "[voz]",
    "Você já recebeu o pagamento ou eu ainda preciso pagar?", "Ainda não comprei. Não manda mais nada, por favor."];
const audioFixtures:Record<number,string>={};
for(const i of s?[0,3,6,9,12,14,17,20]:[0,3,6,10,13,16]){
  inputs[i]="[voz "+i+"]";audioFixtures[i]=probe+"-"+i+".ogg";
}
if(long){
  for(const k of Object.keys(audioFixtures))delete audioFixtures[Number(k)];
  inputs.splice(0,inputs.length,...scenarios[probe]);
  inputs.forEach((turn,i)=>{if(turn.endsWith(".ogg")){audioFixtures[i]=turn;inputs[i]="[voz "+i+"]"}});
}
const indices=verify ? [0,6,24,25,26] : focusedVoice ? (s?[0,6,17,18,19,20,21,22,23,24,25,26,27,36,44]:[0,3,4,6,8,10,11,12,24,25,34,38,41,42]) : recheck && s ? [0,1,2,3,6,7,10,11,12,13,14,15,17,18,19,20,21,22,23,24,25,26,27,35,36,38,41,44,47,48] : scope==="focused"?(s?[0,14,15]:[0,3,4,5,6,7,8,13,14,15,16,17]):inputs.map((_,i)=>i);
const recordings:Record<number,string>={};
indices.forEach((source,i)=>{if(audioFixtures[source])recordings[i]=audioFixtures[source]});
process.env.FIRESTORE_EMULATOR_HOST="127.0.0.1:8080";
process.env.OPENAI_TRANSCRIPTION_MODEL="gpt-4o-mini-transcribe";
writeFileSync(base,"",{flag:"wx"});
try{
const report=await collectHandlerBaseline({shopify:true,paidModel:true,serviceProfile:"mini",modelLedConversation:true,
  corpusCaseId:"shop-product-direct-link",audioFixtures:recordings,progress:row=>appendFileSync(base,JSON.stringify({...row,sourceIndex:indices[Number(row.index)]})+"\n"),
  catalogScenario:{id:"voice-"+probe,inputs:indices.map(i=>inputs[i]),configuredSales:true,ageBeforeTurn:long?(s?(verify?{}:{[indices.indexOf(36)]:21}):{[indices.indexOf(10)]:6,[indices.indexOf(41)]:15}):scope==="focused"?(s?{1:10}:{7:6}):s?{12:10}:{10:6},
    productNames:s?school.productNames:["Aurora","Horizonte","Clássica","Premium"],
    productTags:s?school.productTags:[["camisa","gola redonda"],["camisa","gola redonda","respirável"],["camisa","gola polo"],["camisa","gola redonda"]],
    productPrices:s?school.productPrices:["149.90","169.90","99.90","210.00"],
    productUrls:(s?school.slugs:["aurora","horizonte","classica","premium"]).map(n=>"https://shop.fixture.invalid/products/"+n),
    ...(s?{store:school}:{})
  }});
const valid=report.sourceUnchanged && !report.blockedNetwork.length && !report.externalBusinessEffectsExecuted &&
 !report.paidErrors.length && report.paidModelCalls===report.paidReceipts.length && report.paidModelCalls>0 &&
 report.audioReceipts.length===Object.keys(recordings).length && !report.passiveProbe.deliveryWhilePaused &&
 report.catalogProbe?.turns.length===indices.length && report.catalogProbe.turns.every(t=>t.delivered.every(d=>d.recipient==="5511000000088"));
const receipt={transportValid:valid,turns:indices.length,speech:report.audioReceipts.length,calls:report.paidModelCalls,
  model:report.paidReceipts[0]?.model, modelMicrousd:report.paidReceipts.reduce((sum,r)=>sum+r.chargedUpperBoundMicrousd,0),
  audioMicrousd:report.audioReceipts.reduce((sum,r)=>sum+r.cost,0),synthetic:true,publicSamples:Object.values(recordings).filter(n=>n.startsWith("public-")).length,realDelivery:false};
appendFileSync(base,JSON.stringify(receipt)+"\n");
console.log(receipt);process.exit(valid?0:2);
}catch(error){console.error("QA",error instanceof Error?error.message.replace(/sk-\S+/g,"***").slice(0,130):"error");process.exit(1)}
