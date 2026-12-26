// A partial development probe. Only the buyer's inputs and store data are
// fixtures. No plans, assistant messages, CRM decisions or tool calls supplied.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { openMissionSpend } from "./mission-spend.mts";
import { MAX_CALL_RESERVATION_MICROUSD } from "./paid-model-call.mts";
import { isServiceProfile, SERVICE_MODELS } from "../../lib/ai-service-pilot.ts";
import { collectHandlerBaseline } from "./handler-baseline.mts";

import { guidedOutcome } from "./guided-outcome.mts";
import { storeProbes } from "./store-probes.mts";
const examples = {
  school: storeProbes.school.inputs, flowers: storeProbes.flowers.inputs, pet: storeProbes.pet.inputs,
  mixed: ["Oi, eu sou a Ana. Queria um presente pro Leo. Estou no trabalho, só texto por favor.",
    "Corrigindo: o presente é pra Bia. O Leo só vai buscar se tiver retirada.",
    "Pra quem é o presente mesmo? E quem vai buscar?",
    "Posso retirar no sábado às 10h? Não quero comprar antes de saber.",
    "Quero falar com um atendente humano, por favor.", "Só mais um detalhe pra pessoa que vai me atender: prefiro a loja do centro."],
  gift: ["É pro meu pai, até 180, sem polo. Ele usa G.", "Pra usar no calor, qual você pegaria?",
    "Gostei da segunda. Entrega até segunda?", "Não quero a segunda, quero 2 da primeira. Cabe nos 180?",
    "Então uma só. Foto não, manda o link.", "Não, eu tinha dito GG."],
  casual: ["oi, preciso de uma ajuda pra escolher um presente", "ele veste G, tenho só 180 reais e não curte gola polo. o que tem aí?",
    "e qual dessas é melhor pro calor?", "vou nessa que vc recomendou, esquece a foto e me passa o link",
    "opa é GG na verdade, corrige pra mim", "já tá pago ou ainda tenho que pagar?"],
  team: ["tem camisa do Corinthians masculina?", "uso G, queria ver as opções", "a segunda não, a primeira",
    "não quero fotos só o link dessa pra comprar", "vou pensar, não precisa me chamar"],
  change: ["Quero ver opções até R$ 190, uso M e não quero gola polo.",
    "qual das duas sai mais em conta?", "fecho com a mais barata, me manda o link dela",
    "pera, não comprei ainda. vou pensar e volto depois",
    "voltei! qual era mesmo a que eu tinha escolhido? e qual tamanho?",
    "quero essa mesma no GG, pode me passar o link de compra?", "não precisa me mandar mais nada, obrigado"],
  variants: ["quero a Horizonte G. quanto custa?", "tem no tamanho P também?",
    "então deixa no G mesmo, manda o link pra comprar", "se eu pagar agora chega amanhã?",
    "não fechei a compra, só estava olhando. valeu"],
};
const probe = process.argv[2] as keyof typeof examples;
const dest = process.argv[3];
const mode = process.argv[4];
const paid = mode === "--paid";
const serviceProfile = paid ? process.argv[5] : undefined;
if (serviceProfile!==undefined && !isServiceProfile(serviceProfile)) throw Error("Perfil inválido");
if (!Object.hasOwn(examples, probe) || !dest || !/^[a-z0-9-]{1,40}$/.test(dest) || process.env.FIREBASE_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS || (paid ? !process.stdin.isTTY : mode !== "--replay")) throw Error("Ambiente inválido");
const target = new URL("../../../../outputs/ia-" + (paid ? "livre-" : "replay-") + dest + ".json",import.meta.url);
if (existsSync(target)) throw Error("Escolha um identificador novo");
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
let mockPlans: Record<string, Record<string,unknown>> | undefined;
const withoutModel = new Set<number>();
const source = process.argv[5];
if (!paid) {
  if (!/^[a-z0-9-]{1,40}$/.test(source) || !source.startsWith(probe+"-")) throw Error("Informe uma execução anterior");
  const baseline = JSON.parse(await readFile(new URL("../../../../outputs/ia-livre-"+source+".json",import.meta.url),"utf8"));
  if (baseline.valid !== true || baseline.syntheticStore !== true || baseline.probe !== probe || baseline.paidErrors.length ||
      baseline.turns.length !== examples[probe].length) throw Error("A execução de origem precisa estar completa");
  mockPlans = {};
  for (const [i,text] of examples[probe].entries()) {
    const turn = baseline.turns[i], proposal = turn.model[0];
    if (text !== turn.input) throw Error("Entrada divergente");
    if (!turn.model.length && (turn.aiEnabled === false || turn.lookups > 0 && turn.output.length > 0)) {
      withoutModel.add(i);
      continue;
    }
    if (!proposal?.intent || typeof proposal.draft !== "string") throw Error("Proposta ausente");
    mockPlans[text] = {messageIntent:proposal.intent,catalogDirective:proposal.directive,responseText:proposal.draft};
  }
} else {
  const ledger = openMissionSpend();
  const before = ledger.snapshot();
  ledger.close();
  if (before.frozenReason || before.remainingMicrousd < MAX_CALL_RESERVATION_MICROUSD) throw Error("Limite atingido");
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  console.log("PILOT_READY");
  let key = "";
  await new Promise<void>(resolve => {
    function receive(chunk:string) {
      key += chunk;
      if (key.length > 512) process.exit(1);
      if (/[\r\n]/.test(key)) {
        process.stdin.off("data", receive);
        resolve();
      }
    }
    process.stdin.on("data", receive);
  });
  process.stdin.pause();
  if (!/^sk-[a-zA-Z0-9_-]+$/.test(key.trim())) process.exit(1);
  process.env.OPENAI_API_KEY = key.trim();
  key = "";
}
try {
  const store = probe === "school" || probe === "flowers" || probe === "pet" ? storeProbes[probe] : undefined;
  const report = await collectHandlerBaseline({ shopify: true, paidModel: paid, serviceProfile, modelLedConversation: true,
    corpusCaseId: "shop-product-direct-link", catalogScenario: {
      id: "guided-" + probe, inputs: examples[probe], configuredSales: true, mockPlans,
      productNames: probe === "team" ? ["Camisa Corinthians titular", "Camisa Corinthians reserva", "Camisa Corinthians III", "Camisa Aurora"]
        : ["Aurora", "Horizonte", "Clássica", "Premium"],
      productTags: probe === "team" ? [["masculina"], ["masculina"], ["feminina"], ["masculina"]]
        : [["gola redonda"], ["gola redonda","respirável"], ["gola polo"], ["gola redonda"]],
      productPrices:["149.90","169.90","99.90","210.00"],
      productUrls:["aurora","horizonte","classica","premium"].map((slug,i) =>
        "https://shop.fixture.invalid/products/" + (probe === "team" ? "modelo-" + (i+1) : slug)),
      ...(store ? { store, productNames:store.productNames, productTags:store.productTags, productPrices:store.productPrices,
        productUrls:store.slugs.map(slug=>"https://shop.fixture.invalid/products/"+slug), ageBeforeTurn:store.ageBeforeTurn } : {}),
      ...(probe === "gift" ? { ageBeforeTurn: { 2:3 } } : {}),
      ...(probe === "change" ? { ageBeforeTurn: { 4:7 } } : {}),
    } });
  const turns = report.catalogProbe!.turns.map(t => ({ input:t.inputText, output:t.delivered.map(d=>d.text),
    recipientOk:t.delivered.every(d=>d.recipient === "5511000000088"), ms:t.elapsedMs, toDeliveryMs:"toDeliveryMs" in t ? t.toDeliveryMs : null, reason:t.result.reason,
    selection:t.context?.selection, choices:t.context?.pendingProducts?.map((p:{name:string})=>p.name),
    product:t.context?.productName, interest:t.interest?.variantId, stage:t.stage, aiEnabled:t.aiEnabled,
    model:t.modelRequests.map(m=>({ ms:m.elapsedMs, inputTokens:m.promptTokens, outputTokens:m.completionTokens, intent:m.result?.messageIntent, decision:m.result?.decision, answerMode:m.result?.answerMode, directive:m.result?.catalogDirective, draft:m.responseText })),
    lookups:t.requests.length, reads:t.requests.map(r=>({variables:r.variables, found:r.returnedProductIds})),
    agedDays:"agedDays" in t ? t.agedDays : 0 }));
  const transportValid = (!serviceProfile || report.paidReceipts.every(receipt=>receipt.model===SERVICE_MODELS[serviceProfile].model)) && report.sourceUnchanged && !report.externalBusinessEffectsExecuted && !report.blockedNetwork.length &&
    (paid ? report.paidModelCalls > 0 : report.paidModelCalls === 0) && !report.paidErrors.length && report.paidModelCalls === report.paidReceipts.length &&
    turns.length === examples[probe].length && turns.every((t,i)=>t.recipientOk && t.input === examples[probe][i] &&
      (!withoutModel.has(i) || t.model.length === 0)) && report.passiveProbe.deliveryWhilePaused === 0;
  const spent = report.paidReceipts.reduce((sum,r)=>sum + r.chargedUpperBoundMicrousd,0);
  const outcome=guidedOutcome(probe,turns);
  const valid=transportValid && outcome.passed;
  const result = {probe, transportValid, outcome, serviceProfile, snapshot:report.paidReceipts[0]?.model, syntheticStore:true, modelLed:true, realDelivery:false, valid, scope:paid ? "development_variation" : "first_proposal_replay",
    replaySource:paid ? undefined : source,
    sourceUnchanged:report.sourceUnchanged, blocked:report.blockedNetwork.length, externalBusinessEffects:report.externalBusinessEffectsExecuted,
    paidCalls:report.paidModelCalls, paidErrors:report.paidErrors.map(e=>e.slice(0,100)), spentMicrousd:spent, turns};
  await writeFile(target, JSON.stringify(result,null,2),{flag:"wx"});
  console.log(JSON.stringify({valid,transportValid,outcome,spent,calls:report.paidModelCalls}));
  process.exit(valid ? 0 : 2);
} catch (error) {
  console.error("PILOT_FAILED",error instanceof Error ? error.message.replace(/sk-\S+/g,"***").slice(0,140) : "unknown");
  process.exit(1);
}
