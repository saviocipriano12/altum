import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {openMissionSpend} from "./mission-spend.mts";

const fixtures:Record<string,string> = JSON.parse(readFileSync(new URL("./voice-fixtures.json",import.meta.url),"utf8"));
const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
export function fixtureAudio(name:string) {
  if(!/^(school|loja|public)-\d+\.ogg$/.test(name)||!Object.hasOwn(fixtures,name)) throw Error("Fixture inexistente");
  const bytes=readFileSync(new URL("../../../../outputs/voz-piloto-qa/"+name,import.meta.url));
  if(hash(bytes)!==fixtures[name] || bytes.length>500000) throw Error("Áudio diferente da amostra aprovada");
  return "data:audio/ogg;base64,"+bytes.toString("base64");
}

export async function paidFixtureTranscription(name:string, callId:string, original:typeof fetch, apiKey:string, body?:BodyInit|null){
  if(!apiKey || !(body instanceof FormData) || body.get("model")!=="gpt-4o-mini-transcribe" ||
      body.get("language")!=="pt" || body.get("response_format")!=="json" || Array.from(body.keys()).length!==4)
    throw Error("Formato de transcrição inesperado");
  const file=body.get("file");
  if(!(file instanceof Blob)||!Object.hasOwn(fixtures,name)||hash(Buffer.from(await file.arrayBuffer()))!==fixtures[name])throw Error("Amostra inválida");
  if(name.startsWith("public-") && (process.env.CYPRIAN_VOICE_DEC26!=="long-voice-eval" || !callId.startsWith("qa_rebuild_handler_voice26_")))throw Error("Fora do teste de voz");
  const ledger=openMissionSpend();
  try{
    // 16k context at max input rate ($3/M) plus 2k output ($5/M).
    ledger.reserve({callId, fingerprint:fixtures[name],maximumMicrousd:58000});
    try {
      const started=Date.now();
      const res=await original("https://api.openai.com/v1/audio/transcriptions",{method:"POST",headers:{Authorization:"Bearer "+apiKey},body,
        redirect:"error",signal:AbortSignal.timeout(30000)});
      if(!res.ok)throw Error("Transcrição HTTP "+res.status);
      const data=await res.json();
      const receiptId=res.headers.get("x-request-id");
      const i=data.usage?.input_tokens,o=data.usage?.output_tokens;
      if(!receiptId||!Number.isSafeInteger(i)||!Number.isSafeInteger(o)||i<1||i>16000||o<0||o>2000)throw Error("Uso de áudio sem recibo válido");
      const cost=i*3+o*5;
      const state=ledger.settle({callId,actualMicrousd:cost,receiptId});
      if(state.frozenReason)throw Error("Revisar gasto");
      return {name,ms:Date.now()-started,cost,text:String(data.text||"")};
    }catch(err){ledger.markUncertain(callId);throw err;}
  }finally{ledger.close()}
}
