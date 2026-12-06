import assert from "node:assert/strict";
import {after,test} from "node:test";
import {appendFile} from "node:fs/promises";
import type {HandlerEffect} from "../lib/server/ai/handler-continuation";
import {Transaction} from "firebase-admin/firestore";
assert.equal(process.env.FIREBASE_PROJECT_ID,"demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
const {adminDb:db}=await import("../app/lib/server/firebase-admin");
const {completeHandlerEffects,prepareHandlerHandoffEffects,resumeHandlerEffects,processPendingHandoffFinalizations,HandlerContinuationReviewError}=await import("../lib/server/ai/handler-continuation");
const {deliverAiHandoffAcknowledgement}=await import("../lib/server/ai/handoff-delivery");
const {enqueueIncomingMessageJob,processAiJobNow}=await import("../lib/server/ai/queue");
const {runLeadAutomations}=await import("../lib/server/automations");
const {getChatStateDocId}=await import("../lib/server/chat-state-identity");
const {getConversationTurnDocId}=await import("../lib/server/ai/turn-coordinator");
const {allTenantModules}=await import("../lib/tenant-entitlements");
const {getLeadMemoryDocId,getConversationRuntimeDocId}=await import("../lib/server/ai/runtime-state");
const run=process.env.L23_RUN_ID||"local";let sequence=0;
const originalFetch=globalThis.fetch;let externalAttempts=0;
globalThis.fetch=async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));if(["127.0.0.1","localhost","[::1]"].includes(url.hostname))return originalFetch(input,init);externalAttempts++;assert.fail("No external provider or model in L23: "+url.hostname);};
async function fixture(){
 const id="l23_"+run+"_"+ ++sequence,tenantId=id+"_A",chatId=id+"_chat",messageId=id+"_message",leadId=id+"_lead",owner=id+"_seller";
 await db.collection("tenants").doc(tenantId).set({status:"active",billingStatus:"active",name:"Fictitious L23"});
 await db.collection("tenant_entitlements").doc(tenantId).set({tenantId,mode:"custom",modules:allTenantModules(true),limits:{}});
 await db.collection("tenant_settings").doc(tenantId).set({tenantId,businessProfileId:"generic",ai:{enabled:true,businessSummary:"Loja fictícia de testes",handoffNotifyEnabled:false,operatingProfile:{autonomyMode:"autonomous",preferredProviders:["altum_rules"]}}});
 await db.collection("users").doc(owner).set({status:"active",role:"client_owner",name:"Fictitious seller"});
 await db.collection("tenant_users").doc(tenantId+"_"+owner).set({tenantId,userId:owner,status:"active",role:"client_owner"});
 await db.collection("leads").doc(leadId).set({tenantId,nome:"Fictitious lead",status:"novo",assignedTo:owner});
 await db.collection("chats").doc(chatId).set({tenantId,channel:"site_chat",leadId,assignedTo:owner,contactName:"Fictitious lead",status:"open",lastClientMessageAt:new Date()});
 await db.collection("messages").doc(messageId).set({tenantId,chatId,leadId,sender:"client",text:"Quero falar com uma pessoa, por favor.",type:"text",channel:"site_chat",createdAt:new Date()});
 await db.collection("chat_state").doc(getChatStateDocId(tenantId,chatId)).set({tenantId,chatId,aiEnabled:true,humanOwnerUserId:null});
 await db.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId,chatId)).set({tenantId,chatId,latestMessageId:messageId});
 return{id,tenantId,chatId,messageId,leadId,owner};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;

test("an active assistant without business information hands off instead of asking the visitor to configure it", async () => {
  const f = await fixture();
  await db.collection("tenant_settings").doc(f.tenantId).update({ "ai.businessSummary": "" });
  await db.collection("messages").doc(f.messageId).update({ text: "Quais são as condições para contratar o serviço?" });
  const queued = await enqueueIncomingMessageJob({
    tenantId: f.tenantId, chatId: f.chatId, messageId: f.messageId, dedupeKey: f.messageId, debounceMs: 0,
  });
  await processAiJobNow(queued.jobId);
  const state = await db.collection("chat_state").doc(getChatStateDocId(f.tenantId, f.chatId)).get();
  assert.equal(state.get("pauseReason"), "handoff_requested");
  assert.equal(state.get("handoffQueueActive"), true);
  const replies = await db.collection("messages").where("chatId", "==", f.chatId).where("sender", "==", "agent").get();
  assert.equal(replies.size, 1);
  assert.match(replies.docs[0].get("text"), /pedido foi registrado|encaminhei seu pedido/i);
  assert.doesNotMatch(replies.docs[0].get("text"), /configure a descrição/i);
  assert.equal(externalAttempts, 0);
});
async function state(f:Fixture){const out:Record<string,unknown>={};for(const col of["chats","messages","leads","chat_state","jobs","chat_outbound_jobs","crm_observation_jobs","lead_tasks","ai_logs","ai_usage_ledger","ai_learning_events","ai_conversation_state","ai_lead_memory"]){const snap=await db.collection(col).where("tenantId","==",f.tenantId).get();out[col]=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id));}return JSON.parse(JSON.stringify(out));}
async function record(name:string,f:Fixture,fn:(detail:Record<string,unknown>)=>Promise<void>){const before=await state(f),detail:Record<string,unknown>={};let error:string|null=null;try{await fn(detail);}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+"/lab/l23-handoff.jsonl",JSON.stringify({name,run,before,detail,after:await state(f),pass:!error,error,externalAttempts})+"\n");}}
function automation(f:Fixture):Extract<HandlerEffect,{kind:"automation"}>{return{kind:"automation",input:{tenantId:f.tenantId,chatId:f.chatId,leadId:f.leadId,sourceMessageId:f.messageId,trigger:"ai_next_action",aiNextAction:"assumir_handoff_humano",actorId:"ai_sales_agent",actorName:"Fictitious AI"}};}
function effects(f:Fixture):HandlerEffect[]{return[
 {kind:"log",input:{logDocId:f.id+"_log",data:{tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,decision:"handoff",outboundText:"Pedido encaminhado"}}},
 {kind:"usage",input:{tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,aiLogId:f.id+"_log",scope:"conversation",provider:"altum_rules",model:"rules-local",agentId:"fictitious-l23",decision:"handoff",estimatedCostUsd:0}},
 automation(f),
 {kind:"runtime",input:{tenantId:f.tenantId,chatId:f.chatId,leadId:f.leadId,inboundText:"Quero humano",outboundText:"Pedido encaminhado",decision:"handoff",reason:"human_request",nextAction:"assumir_handoff_humano",sourceMessageId:f.messageId}},
 {kind:"memory",input:{tenantId:f.tenantId,leadId:f.leadId,inboundText:"Quero humano",nextAction:"assumir_handoff_humano",sourceMessageId:f.messageId}},
 ];}
test("L23 handoff acknowledged under original pause ends its real continuation",async()=>{const f=await fixture();await record("tail-after-ack",f,async d=>{const ack=await deliverAiHandoffAcknowledgement({tenantId:f.tenantId,chatId:f.chatId,sourceMessageId:f.messageId,text:"Pedido encaminhado",agentName:"Fictitious assistant",authorizePause:true});d.ack=ack;const result=await completeHandlerEffects({...f,result:{decision:"handoff",reason:"human_request"},effects:effects(f)});assert.equal(result.decision,"handoff");const tails=await db.collection("jobs").where("tenantId","==",f.tenantId).where("type","==","ai_handler_continuation").get();assert.equal(tails.size,1);assert.equal(tails.docs[0].data().status,"done");assert.equal(externalAttempts,0);});});
test("L23 original incoming worker finalizes actual handoff without a model",async()=>{const f=await fixture();await record("full-worker-handoff",f,async d=>{const queued=await enqueueIncomingMessageJob({tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,dedupeKey:f.messageId,debounceMs:0});d.queued=queued;d.result=await processAiJobNow(queued.jobId);const root=(await db.collection("jobs").doc(queued.jobId).get()).data()!;d.root=root;assert.equal(root.status,"done");const tails=await db.collection("jobs").where("tenantId","==",f.tenantId).where("type","==","ai_handler_continuation").get();assert.equal(tails.size,1);assert.equal(tails.docs[0].data().status,"done");const pause=(await db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId)).get()).data()!;assert.equal(pause.aiEnabled,false);const out=await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get();assert.equal(out.size,1);assert.equal(externalAttempts,0);});});
test("L23 human control still refuses direct commercial signal admission",async()=>{const f=await fixture();await db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId)).update({aiEnabled:false,humanOwnerUserId:f.owner,pauseReason:"human_takeover"});await record("human-commercial-guard",f,async d=>{const before=await state(f);const effect=automation(f);assert.equal(effect.kind,"automation");await assert.rejects(runLeadAutomations(effect.input),/CRM_STAGE_AI_SIGNAL_HUMAN_CONTROL/);assert.deepEqual(await state(f),before);d.refused=true;});});
test("L23 ordinary non-handoff tail still completes and replays without recounting",async()=>{const f=await fixture();await record("ordinary-tail-positive",f,async d=>{const plan={...f,result:{decision:"respond"as const,reason:"fictitious_ordinary"},effects:[{kind:"log"as const,input:{logDocId:f.id+"_ordinary",data:{tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,decision:"respond"}}}]};assert.equal((await completeHandlerEffects(plan)).decision,"respond");const before=await state(f);assert.equal((await completeHandlerEffects(plan)).decision,"respond");assert.deepEqual(await state(f),before);d.replay=true;});});

const plan=(f:Fixture)=>({...f,result:{decision:"handoff"as const,reason:"human_request"},effects:effects(f)});
const ack=(f:Fixture)=>deliverAiHandoffAcknowledgement({tenantId:f.tenantId,chatId:f.chatId,sourceMessageId:f.messageId,text:"Pedido encaminhado",agentName:"Fictitious assistant",authorizePause:true});
async function tail(f:Fixture){const docs=await db.collection("jobs").where("tenantId","==",f.tenantId).where("type","==","ai_handler_continuation").get();assert.equal(docs.size,1);return docs.docs[0];}
async function assertHandoffTerminal(f:Fixture){const row=(await tail(f)).data();assert.equal(row.status,"done");assert.equal(row.handoffFinalization.meaning,"observations_complete_pending_commercial_effects_cancelled");assert.equal(row.handoffObservation.meaning,"transfer_observation_not_commercial_memory");assert.equal(row.handoffObservation.messageId,f.messageId);for(const item of Object.values(row.effects)as Array<{status:string;effect:{kind:string}}>)assert.equal(item.status,["automation","runtime","memory"].includes(item.effect.kind)?"cancelled":"done");return row;}
async function withTailFault(field:string,value:unknown,run:()=>Promise<unknown>){const original=Transaction.prototype.update;let injected=false;Transaction.prototype.update=(function(this:FirebaseFirestore.Transaction,...args:Parameters<FirebaseFirestore.Transaction["update"]>){const patch=args[1]as unknown as Record<string,unknown>;if(!injected&&args[0].parent.id==="jobs"&&args[0].id.startsWith("handler_tail_")&&patch?.[field]===value){injected=true;throw new Error("FICTITIOUS_L23_TAIL_PERSISTENCE_FAILURE");}return Reflect.apply(original,this,args);})as typeof original;try{await run();}finally{Transaction.prototype.update=original;}assert(injected,"fault boundary must be reached");}
test("L23 seller memory and decisions survive handoff finalization and replay",async()=>{const f=await fixture();await ack(f);const memory=db.collection("ai_lead_memory").doc(getLeadMemoryDocId(f.tenantId,f.leadId)),runtime=db.collection("ai_conversation_state").doc(getConversationRuntimeDocId(f.tenantId,f.chatId));await memory.set({tenantId:f.tenantId,leadId:f.leadId,nextAction:"seller_current",summary:"Seller owns this memory"});await runtime.set({tenantId:f.tenantId,chatId:f.chatId,nextAction:"seller_current",stage:"seller_stage"});await db.collection("leads").doc(f.leadId).update({nextAction:"seller_current"});await db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId)).update({updatedBy:f.owner,pauseReason:"human_takeover"});await record("seller-state-preserved",f,async d=>{const m=(await memory.get()).data(),r=(await runtime.get()).data(),lead=(await db.collection("leads").doc(f.leadId).get()).data();await completeHandlerEffects(plan(f));d.tail=await assertHandoffTerminal(f);const before=await state(f);await resumeHandlerEffects(f);assert.deepEqual(await state(f),before);assert.deepEqual((await memory.get()).data(),m);assert.deepEqual((await runtime.get()).data(),r);assert.deepEqual((await db.collection("leads").doc(f.leadId).get()).data(),lead);});});
test("L23 unconfirmed handoff cannot fabricate a completion receipt",async()=>{const f=await fixture();await record("missing-ack-refused",f,async d=>{const before=await state(f);await assert.rejects(completeHandlerEffects(plan(f)),HandlerContinuationReviewError);assert.deepEqual(await state(f),before);d.refused=true;});});
for(const boundary of["effects.0.status","effects.1.status","status"])test("L23 recovers after local receipt failure "+boundary,async()=>{const f=await fixture();await ack(f);await record("retry-"+boundary,f,async d=>{await withTailFault(boundary,"done",()=>assert.rejects(completeHandlerEffects(plan(f))));d.interrupted=(await tail(f)).data();assert.equal(d.interrupted&&((d.interrupted as{status:string}).status),"pending");await resumeHandlerEffects(f);d.final=await assertHandoffTerminal(f);const usage=await db.collection("ai_usage_ledger").where("tenantId","==",f.tenantId).get();assert.equal(usage.size,1);const messages=await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get();assert.equal(messages.size,1);});});
test("L23 original incoming retry reaches terminal root and tail after finalization fault",async()=>{const f=await fixture();await record("worker-terminal-retry",f,async d=>{const queued=await enqueueIncomingMessageJob({tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,dedupeKey:f.messageId,debounceMs:0});await withTailFault("effects.1.status","done",async()=>{d.first=await processAiJobNow(queued.jobId);});const root=db.collection("jobs").doc(queued.jobId);d.beforeRetry=(await root.get()).data();assert.equal((await root.get()).data()?.status,"retrying");await root.update({availableAt:new Date(0)});d.retry=await processAiJobNow(queued.jobId);assert.equal((await root.get()).data()?.status,"done");d.tail=await assertHandoffTerminal(f);assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,1);assert.equal((await db.collection("ai_usage_ledger").where("tenantId","==",f.tenantId).get()).size,1);});});
test("L23 periodic original consumer closes confirmed tail after terminal superseded root",async()=>{const f=await fixture();await ack(f);await withTailFault("effects.1.status","done",()=>assert.rejects(completeHandlerEffects(plan(f))));const root=db.collection("jobs").doc(f.id+"_terminal_root");await root.set({tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,type:"ai_incoming_message",status:"done",decision:"skip",decisionReason:"superseded"});await db.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(f.tenantId,f.chatId)).update({latestMessageId:f.id+"_newer"});await record("terminal-root-pending-tail",f,async d=>{d.result=await processPendingHandoffFinalizations({tenantId:f.tenantId,limit:5});assert.equal((d.result as{completed:number}).completed,1);d.tail=await assertHandoffTerminal(f);assert.equal((await root.get()).data()?.decisionReason,"superseded");assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,1);});});
test("L23 recreated source cannot inherit the old handoff completion",async()=>{const f=await fixture();await ack(f);await withTailFault("effects.1.status","done",()=>assert.rejects(completeHandlerEffects(plan(f))));await db.collection("messages").doc(f.messageId).delete();await db.collection("messages").doc(f.messageId).set({tenantId:f.tenantId,chatId:f.chatId,sender:"client",text:"Different occurrence",createdAt:new Date()});await record("source-generation-refused",f,async d=>{const before=await state(f);await assert.rejects(resumeHandlerEffects(f),HandlerContinuationReviewError);assert.deepEqual(await state(f),before);d.refused=true;});});

test("L23 failing handoff plan admission precedes acknowledgement and retry closes both jobs",async()=>{
 const f=await fixture();await record("plan-admission-before-ack",f,async d=>{
  const queued=await enqueueIncomingMessageJob({tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,dedupeKey:f.messageId,debounceMs:0});
  const original=Transaction.prototype.create;let injected=false;
  Transaction.prototype.create=(function(this:FirebaseFirestore.Transaction,...args:Parameters<FirebaseFirestore.Transaction["create"]>){
   if(!injected&&args[0].parent.id==="jobs"&&(args[1]as{type?:string}).type==="ai_handler_continuation"){injected=true;throw new Error("FICTITIOUS_L23_PLAN_ADMISSION_FAILURE");}
   return Reflect.apply(original,this,args);
  })as typeof original;
  try{d.first=await processAiJobNow(queued.jobId);}finally{Transaction.prototype.create=original;}
  assert(injected);d.interrupted=await state(f);
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,0,"no acknowledgement may precede its recoverable continuation plan");
  assert.equal((await db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId)).get()).data()?.aiEnabled,true);
  const root=db.collection("jobs").doc(queued.jobId);assert.equal((await root.get()).data()?.status,"retrying");await root.update({availableAt:new Date(0)});
  d.retry=await processAiJobNow(queued.jobId);assert.equal((await root.get()).data()?.status,"done");d.tail=await assertHandoffTerminal(f);
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,1);
 });
});


test("L23 prepared acknowledgement admission failure recovers its frozen plan without replanning",async()=>{
 const f=await fixture();await record("prepared-ack-admission-recovery",f,async d=>{
  const queued=await enqueueIncomingMessageJob({tenantId:f.tenantId,chatId:f.chatId,messageId:f.messageId,dedupeKey:f.messageId,debounceMs:0});
  const original=db.batch.bind(db);let injected=false;
  db.batch=(()=>{const batch=original(),create=batch.create.bind(batch),commit=batch.commit.bind(batch);let containsAck=false;
   batch.create=((...args:Parameters<typeof batch.create>)=>{if(args[0].parent.id==="chat_outbound_jobs"&&(args[1]as{aiSourceMessageId?:string}).aiSourceMessageId===f.messageId)containsAck=true;return Reflect.apply(create,batch,args);})as typeof batch.create;
   batch.commit=(async()=>{if(containsAck&&!injected){injected=true;throw new Error("FICTITIOUS_L23_ACK_ADMISSION_FAILURE");}return commit();})as typeof batch.commit;return batch;
  })as typeof db.batch;
  try{d.first=await processAiJobNow(queued.jobId);}finally{db.batch=original;}
  assert(injected);const prepared=(await tail(f)).data();assert.equal(prepared.status,"pending");assert.equal(prepared.preparedHandoff.version,1);
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,0);
  const root=db.collection("jobs").doc(queued.jobId);await root.update({availableAt:new Date(0)});d.retry=await processAiJobNow(queued.jobId);
  assert.equal((await root.get()).data()?.status,"done");const final=await assertHandoffTerminal(f);assert.equal(final.planDigest,prepared.planDigest);
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,1);
 });
});

test("L23 superseded prepared handoff without acknowledgement closes without sending",async()=>{
 const f=await fixture();await prepareHandlerHandoffEffects({...plan(f),delivery:{tenantId:f.tenantId,chatId:f.chatId,sourceMessageId:f.messageId,text:"Pedido encaminhado",agentName:"Fictitious assistant",authorizePause:true}});
 await db.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(f.tenantId,f.chatId)).update({latestMessageId:f.id+"_newer"});
 await record("prepared-superseded-no-ack",f,async d=>{d.result=await processPendingHandoffFinalizations({tenantId:f.tenantId,limit:5});
  assert.equal((await tail(f)).data().status,"done");
  assert.equal((await tail(f)).data().handoffFinalization.acknowledgementOutcome,"cancelled_before_ack");
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,0);
 });
});

const delivery=(f:Fixture)=>({tenantId:f.tenantId,chatId:f.chatId,sourceMessageId:f.messageId,text:"Pedido encaminhado",agentName:"Fictitious assistant",authorizePause:true});
test("L23 manual takeover cancels a prepared ack without changing seller state",async()=>{
 const f=await fixture();await prepareHandlerHandoffEffects({...plan(f),delivery:delivery(f)});
 const stateRef=db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId));
 await stateRef.update({aiEnabled:false,humanOwnerUserId:f.owner,pauseReason:"human_takeover",updatedBy:f.owner});
 await record("prepared-human-takeover",f,async d=>{const before=(await stateRef.get()).data();d.result=await processPendingHandoffFinalizations({tenantId:f.tenantId});
  const row=await assertHandoffTerminal(f);assert.equal(row.handoffFinalization.acknowledgementOutcome,"cancelled_before_ack");
  assert.equal(row.handoffObservation.outboundText,null);assert.deepEqual((await stateRef.get()).data(),before);
  assert.equal((await db.collection("messages").where("tenantId","==",f.tenantId).where("sender","==","agent").get()).size,0);
 });
});
test("L23 queued unattempted ack is cancelled atomically and cannot revive after human resumes",async()=>{
 const f=await fixture();await prepareHandlerHandoffEffects({...plan(f),delivery:delivery(f)});
 const {queueTenantHandoffAcknowledgement,processChatOutboundJobs}=await import("../lib/server/chat-outbound");
 const queued=await queueTenantHandoffAcknowledgement(delivery(f));
 const stateRef=db.collection("chat_state").doc(getChatStateDocId(f.tenantId,f.chatId));
 await stateRef.update({pauseReason:"human_takeover",updatedBy:f.owner});
 await record("queued-ack-cancelled-before-attempt",f,async d=>{const before=(await stateRef.get()).data();d.result=await processPendingHandoffFinalizations({tenantId:f.tenantId});
  const row=await assertHandoffTerminal(f);assert.equal(row.handoffFinalization.acknowledgementOutcome,"cancelled_before_ack");
  const outbound=(await db.collection("chat_outbound_jobs").doc(queued.jobId).get()).data()!;
  assert.equal(outbound.status,"dead_letter");assert.equal(outbound.errorCode,"HANDOFF_CANCELLED");assert.equal(outbound.providerAttemptStartedAt,undefined);
  assert.equal((await db.collection("messages").doc(queued.messageId).get()).data()?.agentAcknowledgedAt,undefined);
  assert.deepEqual((await stateRef.get()).data(),before);
  await stateRef.update({aiEnabled:true,humanOwnerUserId:null,pausedUntil:null,pauseReason:null});
  const resumedState=(await stateRef.get()).data();assert.equal((await resumeHandlerEffects(f))?.reason,"handoff_cancelled_before_ack");
  await processChatOutboundJobs({jobId:queued.jobId,limit:1});assert.equal((await db.collection("chat_outbound_jobs").doc(queued.jobId).get()).data()?.status,"dead_letter");
  assert.deepEqual((await stateRef.get()).data(),resumedState);assert.equal(externalAttempts,0);
 });
});
test("L23 unknown attempted handoff ends bookkeeping in explicit review without another provider attempt",async()=>{
 const f=await fixture(),channel=f.id+"_channel",phoneId=f.id+"_phone",phone="5511999912345";
 await db.collection("tenant_channels").doc(channel).set({tenantId:f.tenantId,type:"whatsapp",provider:"meta_whatsapp",status:"active",phoneNumberId:phoneId,accessToken:"fictitious-l23-token",channelScope:"shared"});
 await db.collection("chats").doc(f.chatId).update({channel:"whatsapp",channelId:channel,channelPhoneNumberId:phoneId,contactExternalId:phone,contactPhone:phone});
 await prepareHandlerHandoffEffects({...plan(f),delivery:delivery(f)});
 await record("unknown-ack-outcome-review",f,async d=>{const guardedFetch=globalThis.fetch;let attempts=0;
  globalThis.fetch=async(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));if(url.hostname==="graph.facebook.com"&&url.pathname.endsWith("/"+phoneId+"/messages")){assert.equal(init?.method,"POST");attempts++;throw new Error("FICTITIOUS_L23_PROVIDER_CONFIRMATION_LOST");}return guardedFetch(input,init);};
  try{
   await assert.rejects(resumeHandlerEffects(f),HandlerContinuationReviewError);
   const row=(await tail(f)).data();assert.equal(attempts,1);assert.equal(row.status,"reconciliation_required");assert.equal(row.handoffFinalization.acknowledgementOutcome,"unknown_reconciliation_required");
   assert.equal(row.handoffObservation.outboundText,null);for(const item of Object.values(row.effects)as Array<{status:string;effect:{kind:string}}>)assert.equal(item.status,["automation","runtime","memory"].includes(item.effect.kind)?"cancelled":"done");
   const log=(await db.collection("ai_logs").doc(f.id+"_log").get()).data()!;assert.equal(log.outboundText,"");assert.equal(log.plannedOutboundText,"Pedido encaminhado");
   const before=await state(f);await assert.rejects(resumeHandlerEffects(f),HandlerContinuationReviewError);assert.deepEqual(await state(f),before);assert.equal(attempts,1);
   assert.equal((await db.collection("ai_usage_ledger").where("tenantId","==",f.tenantId).get()).size,1);d.simulatedAttempts=attempts;
  }finally{globalThis.fetch=guardedFetch;}
 });
});

after(async()=>{globalThis.fetch=originalFetch;await db.terminate();});
