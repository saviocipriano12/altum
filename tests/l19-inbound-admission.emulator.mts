import assert from "node:assert/strict";
import { test, after } from "node:test";
import { createHmac } from "node:crypto";
import { appendFile } from "node:fs/promises";
assert.equal(process.env.FIREBASE_PROJECT_ID,"demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
process.env.META_APP_SECRET="FICTITIOUS_L19_APP_SECRET";
process.env.SECRET_ENCRYPTION_KEY="19".repeat(32);
process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS="0";
const {adminDb}=await import("../app/lib/server/firebase-admin");
const {POST}=await import("../app/api/webhooks/whatsapp/route");
const {processAiQueue}=await import("../lib/server/ai/queue");
const {allTenantModules}=await import("../lib/tenant-entitlements");
const {getDefaultPipelineStages}=await import("../lib/pipeline");
const run=process.env.L19_RUN_ID||Date.now().toString(36);assert(/^[a-zA-Z0-9_-]+$/.test(run));let seq=0;
const ctx=globalThis as typeof globalThis&{__l19BeforeEnqueue?:((input:{tenantId:string})=>Promise<void>)|null;__l19AfterEnqueue?:((input:{tenantId:string})=>Promise<void>)|null;__l16Inbound?:unknown};
assert(ctx.__l16Inbound,"Demo scheduling boundary must be preloaded; business services remain original");
const originalFetch=globalThis.fetch;globalThis.fetch=(input,init)=>{const url=new URL(input instanceof Request?input.url:String(input));assert(["127.0.0.1","localhost"].includes(url.hostname),"No external provider/model/media transport permitted");return originalFetch(input,init);};
async function fixture(name:string,kind:"official"|"gateway"="official") {
  const key="l19_"+run+"_"+name+"_"+ ++seq,f={tenantId:key+"_tenant",channelId:key+"_channel",phoneId:key+"_phone",sender:"991190"+String(seq).padStart(7,"0"),kind};
  await adminDb.collection("tenants").doc(f.tenantId).set({status:"active",billingStatus:"active"});
  await adminDb.collection("tenant_settings").doc(f.tenantId).set({tenantId:f.tenantId,aiEnabled:false,ai:{enabled:false}});
  await adminDb.collection("tenant_entitlements").doc(f.tenantId).set({tenantId:f.tenantId,mode:"custom",entitlementSource:"admin_fixture",modules:allTenantModules(true),limits:{}});
  await adminDb.collection("pipeline").doc(f.tenantId).set({tenantId:f.tenantId,stages:getDefaultPipelineStages()});
  await adminDb.collection("tenant_channels").doc(f.channelId).set({tenantId:f.tenantId,type:"whatsapp",provider:kind==="official"?"meta_whatsapp":"whatsapp_gateway",status:"active",accessToken:"FICTITIOUS_L19_GATEWAY_KEY",appSecret:process.env.META_APP_SECRET,phoneNumberId:f.phoneId,channelScope:"shared",distributionEnabled:false,metadata:{gatewayEndpoint:"https://l19-gateway.invalid",sessionId:key+"_session"}});
  return f;
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
function officialMessage(f:Fixture,id:string,offset=0){return{id:f.channelId+"_"+id,from:f.sender,timestamp:String(Math.floor(Date.now()/1000)-10+offset),type:"text",text:{body:"Fictitious L19 "+id}};}
function entry(f:Fixture,messages:ReturnType<typeof officialMessage>[]){return{id:f.tenantId+"_waba",changes:[{field:"messages",value:{messaging_product:"whatsapp",metadata:{phone_number_id:f.phoneId},contacts:[{wa_id:f.sender,profile:{name:"Fictitious "+f.sender}}],messages}}]};}
function body(f:Fixture,id:string){return f.kind==="official"?{object:"whatsapp_business_account",entry:[entry(f,[officialMessage(f,id)])]}:{channelId:f.channelId,from:f.sender,messageId:f.channelId+"_"+id,text:"Fictitious L19 "+id,timestamp:Date.now()};}
async function send(f:Fixture,payload:unknown){const raw=JSON.stringify(payload),headers:Record<string,string>={"content-type":"application/json"};if(f.kind==="official")headers["x-hub-signature-256"]="sha256="+createHmac("sha256",process.env.META_APP_SECRET!).update(raw).digest("hex");else headers.authorization="Bearer FICTITIOUS_L19_GATEWAY_KEY";const response=await POST(new Request("http://127.0.0.1/api/webhooks/whatsapp",{method:"POST",headers,body:raw}));return{status:response.status,body:await response.json()};}
async function state(f:Fixture){const result:Record<string,unknown>={};for(const c of["chats","messages","leads","jobs","whatsapp_webhook_events","lead_tasks","chat_outbound_jobs","crm_observation_jobs","inbound_admissions_internal"]){result[c]=(await adminDb.collection(c).where("tenantId","==",f.tenantId).get()).docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id));}return JSON.parse(JSON.stringify(result));}
async function evidence(name:string,fn:(d:Record<string,unknown>)=>Promise<void>){const d:Record<string,unknown>={};let error:string|null=null;try{await fn(d);}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+"/lab/l19-admission.jsonl",JSON.stringify({run,name,detail:d,error,pass:!error})+"\n");}}
async function failBeforeEnqueue(f:Fixture,payload:unknown){let injected=false;ctx.__l19BeforeEnqueue=async input=>{if(input.tenantId===f.tenantId&&!injected){injected=true;throw new Error("FICTITIOUS_L19_BEFORE_ENQUEUE");}};try{const response=await send(f,payload);assert(injected,"Fault boundary must be reached");return response;}finally{ctx.__l19BeforeEnqueue=null;}}

test("L19 positive official text persists one tenant message and one durable admission",()=>evidence("positive-official",async d=>{const f=await fixture("positive_official"),before=await state(f),response=await send(f,body(f,"one")),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(after.messages.length,1);assert.equal(after.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message").length,1);assert.equal(after.chat_outbound_jobs.length,0);}));
test("a company managed by the new engine keeps one observation across replay and never queues the old engine", async () => {
  const f = await fixture("commercial_managed");
  await adminDb.collection("tenant_settings").doc(f.tenantId).update({
    commercialOs: { executor: "commercial_os", executionEnabled: false, activation: { status: "suspended" } },
  });
  const payload = body(f, "managed");
  assert.equal((await send(f, payload)).status, 200);
  assert.equal((await send(f, payload)).status, 200);
  const saved = await state(f);
  const observations = await adminDb.collection("commercial_os_observation_jobs_v1").where("tenantId", "==", f.tenantId).get();
  assert.equal(saved.messages.length, 1);
  assert.equal(saved.inbound_admissions_internal.length, 1);
  assert.equal(observations.size, 1);
  assert.equal(observations.docs[0].get("messageId"), saved.messages[0].id);
  assert.equal(observations.docs[0].get("inboundEventKey"), saved.messages[0].inboundEventKey);
  assert.equal(aiJobs(saved).length, 0);
  assert.equal(saved.chat_outbound_jobs.length, 0);
});
test("L19 O03 official batch admits both messages from the same value",()=>evidence("O03-batch-messages",async d=>{const f=await fixture("O03"),payload={object:"whatsapp_business_account",entry:[entry(f,[officialMessage(f,"one",0),officialMessage(f,"two",1)])]},before=await state(f),response=await send(f,payload),after=await state(f);Object.assign(d,{f,payload,before,response,after});assert.equal(response.status,200);assert.equal(after.messages.length,2);assert.equal(after.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message").length,2);}));
test("L19 O04 official batch preserves independent tenants and channel entries",()=>evidence("O04-batch-tenants",async d=>{const a=await fixture("O04_A"),b=await fixture("O04_B"),payload={object:"whatsapp_business_account",entry:[entry(a,[officialMessage(a,"one")]),entry(b,[officialMessage(b,"one")])]},response=await send(a,payload),as=await state(a),bs=await state(b);Object.assign(d,{a,b,payload,response,as,bs});assert.equal(response.status,200);assert.equal(as.messages.length,1);assert.equal(bs.messages.length,1);assert.equal(as.messages[0].tenantId,a.tenantId);assert.equal(bs.messages[0].tenantId,b.tenantId);}));
test("L19 positive generic text preserves the current legitimate gateway contract",()=>evidence("positive-generic",async d=>{const f=await fixture("positive_generic","gateway"),response=await send(f,body(f,"one")),after=await state(f);Object.assign(d,{f,response,after});assert.equal(response.status,200);assert.equal(after.messages.length,1);assert.equal(after.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message").length,1);}));
test("L19 G09 immediate retry cannot acknowledge an incomplete generic job as complete",()=>evidence("G09-immediate-retry",async d=>{const f=await fixture("G09_retry","gateway"),payload=body(f,"one"),first=await failBeforeEnqueue(f,payload),failed=await state(f);assert.equal(first.status,500);assert.equal(failed.messages.length,1);assert.equal(failed.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message").length,0);const retry=await send(f,payload),after=await state(f),jobs=after.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message");Object.assign(d,{f,payload,first,failed,retry,after});assert(retry.status>=500||jobs.length===1,"A successful acknowledgement requires a durable job, not duplicate_claimed alone");assert.equal(after.messages.length,1);}));
test("L19 generic orphan is recovered by the original worker without another HTTP delivery",()=>evidence("G09-autonomous-recovery",async d=>{const f=await fixture("G09_worker","gateway"),payload=body(f,"one"),first=await failBeforeEnqueue(f,payload),failed=await state(f);assert.equal(first.status,500);assert.equal(failed.messages.length,1);const worker=await processAiQueue({limit:30,drain:true}),after=await state(f);Object.assign(d,{f,payload,first,failed,worker,after,noSecondDelivery:true});assert.equal(after.messages.length,1);assert.equal(after.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message").length,1);assert.equal(after.chat_outbound_jobs.length,0);}));
async function admissions(f:Fixture){return (await adminDb.collection("inbound_admissions_internal").where("tenantId","==",f.tenantId).get()).docs;}
function aiJobs(s:Awaited<ReturnType<typeof state>>){return s.jobs.filter((j:{type:string})=>j.type==="ai_incoming_message");}

test("L19 all changes and sender-specific contacts are admitted without name leakage",()=>evidence("all-changes-contacts",async d=>{
 const f=await fixture("changes"),otherSender="9911998887776",one=entry(f,[officialMessage(f,"one")]),second=entry(f,[{...officialMessage(f,"two",1),from:otherSender}]);
 (second.changes[0].value.contacts as unknown[])=[{wa_id:f.sender,profile:{name:"Wrong first contact"}},{wa_id:otherSender,profile:{name:"Correct second contact"}}];
 one.changes.push(second.changes[0]);const response=await send(f,{object:"whatsapp_business_account",entry:[one]}),after=await state(f);Object.assign(d,{f,response,after});
 assert.equal(response.status,200);assert.equal(after.messages.length,2);assert.equal(after.chats.length,2);assert.equal(after.chats.find((c:{contactPhone:string})=>c.contactPhone===otherSender).contactName,"Correct second contact");
}));
test("L19 sequential batch replay preserves message revisions and durable job uniqueness",()=>evidence("batch-replay",async d=>{
 const f=await fixture("replay"),payload={entry:[entry(f,[officialMessage(f,"one"),officialMessage(f,"two",1)])]},first=await send(f,payload),before=await state(f),replay=await send(f,payload),after=await state(f);Object.assign(d,{f,first,replay,before,after});
 assert.equal(first.status,200);assert.equal(replay.status,200);assert.equal(after.messages.length,2);assert.equal(aiJobs(after).length,2);assert.deepEqual(after.messages,before.messages);assert.equal(after.inbound_admissions_internal.filter((r:{status:string})=>r.status==="done").length,2);
}));
test("L19 concurrent official deliveries never acknowledge incomplete admission or duplicate writes",()=>evidence("concurrent-replay",async d=>{
 const f=await fixture("concurrent"),payload=body(f,"one"),responses=await Promise.all([send(f,payload),send(f,payload),send(f,payload)]),after=await state(f);Object.assign(d,{f,responses,after});
 assert(responses.some(r=>r.status===200));assert(responses.every(r=>r.status===200||r.status>=500));assert.equal(after.messages.length,1);assert.equal(aiJobs(after).length,1);assert.equal((await admissions(f)).length,1);
}));
test("L19 invalid official HMAC rejects the whole batch before business persistence",()=>evidence("invalid-signature",async d=>{
 const f=await fixture("bad_signature"),raw=JSON.stringify({entry:[entry(f,[officialMessage(f,"one"),officialMessage(f,"two")])]}),response=await POST(new Request("http://127.0.0.1/api/webhooks/whatsapp",{method:"POST",headers:{"content-type":"application/json","x-hub-signature-256":"sha256="+"0".repeat(64)},body:raw})),after=await state(f);Object.assign(d,{f,status:response.status,after});assert.equal(response.status,401);for(const rows of Object.values(after))assert.equal((rows as unknown[]).length,0);
}));
test("L19 contradictory app signature in another managed entry cannot cause partial business effects",()=>evidence("mixed-secret-rejection",async d=>{
 const a=await fixture("signature_A"),b=await fixture("signature_B");await adminDb.collection("tenant_channels").doc(b.channelId).update({appSecret:"FICTITIOUS_OTHER_APP_SECRET"});
 const response=await send(a,{entry:[entry(a,[officialMessage(a,"one")]),entry(b,[officialMessage(b,"one")])]}),as=await state(a),bs=await state(b);Object.assign(d,{a,b,response,as,bs});assert.equal(response.status,401);assert.equal(as.messages.length,0);assert.equal(as.leads.length,0);assert.equal(bs.messages.length,0);assert.equal(as.whatsapp_webhook_events.length,0);
}));
test("L19 partial batch returns retryable failure and autonomous worker recovers only the failed admission",()=>evidence("partial-batch-recovery",async d=>{
 const a=await fixture("partial_A"),b=await fixture("partial_B"),payload={entry:[entry(a,[officialMessage(a,"one")]),entry(b,[officialMessage(b,"one")])]},first=await failBeforeEnqueue(a,payload),beforeA=await state(a),beforeB=await state(b);
 const worker=await processAiQueue({limit:30,drain:true}),afterA=await state(a),afterB=await state(b);Object.assign(d,{a,b,first,beforeA,beforeB,worker,afterA,afterB,noSecondDelivery:true});assert.equal(first.status,503);assert.equal(aiJobs(beforeA).length,0);assert.equal(aiJobs(beforeB).length,1);assert.equal(aiJobs(afterA).length,1);assert.equal(aiJobs(afterB).length,1);assert.equal(afterA.messages.length,1);assert.equal(afterB.messages.length,1);
}));
test("L19 official message survives enqueue failure and recovers without another HTTP delivery",()=>evidence("official-autonomous",async d=>{
 const f=await fixture("official_orphan"),first=await failBeforeEnqueue(f,body(f,"one")),before=await state(f),worker=await processAiQueue({limit:30,drain:true}),after=await state(f);Object.assign(d,{f,first,before,worker,after});assert.equal(first.status,500);assert.equal(before.messages.length,1);assert.equal(aiJobs(before).length,0);assert.equal(aiJobs(after).length,1);assert.equal(after.inbound_admissions_internal[0].status,"done");assert.equal(after.whatsapp_webhook_events[0].status,"processed");
}));
test("L19 lost confirmation after queue commit retries idempotently",()=>evidence("lost-confirmation",async d=>{
 const f=await fixture("lost_confirm","gateway");let injected=false;ctx.__l19AfterEnqueue=async input=>{if(input.tenantId===f.tenantId&&!injected){injected=true;throw new Error("FICTITIOUS_L19_AFTER_JOB_COMMIT");}};
 let first;try{first=await send(f,body(f,"one"));}finally{ctx.__l19AfterEnqueue=null;}assert(injected);const before=await state(f),worker=await processAiQueue({limit:30,drain:true}),after=await state(f);Object.assign(d,{f,first,before,worker,after});assert.equal(first.status,500);assert.equal(aiJobs(before).length,1);assert.equal(aiJobs(after).length,1);assert.equal(after.inbound_admissions_internal[0].status,"done");
}));
test("L19 expired handoff lease is recovered by the existing scheduled worker",()=>evidence("expired-handoff-lease",async d=>{
 const f=await fixture("expired","gateway"),first=await failBeforeEnqueue(f,body(f,"one")),refs=await admissions(f);await refs[0].ref.update({status:"processing",token:"FICTITIOUS_INTERRUPTED_WORKER",availableAt:new Date(Date.now()-1000)});const before=await state(f),worker=await processAiQueue({limit:30,drain:true}),after=await state(f);Object.assign(d,{f,first,before,worker,after});assert.equal(aiJobs(after).length,1);assert.equal(after.inbound_admissions_internal[0].status,"done");assert.equal(after.inbound_admissions_internal[0].token,undefined);
}));
test("L19 live handoff lease is not acknowledged as complete or taken over",()=>evidence("live-handoff-lease",async d=>{
 const f=await fixture("live_lease","gateway"),payload=body(f,"one");await failBeforeEnqueue(f,payload);const refs=await admissions(f);await refs[0].ref.update({status:"processing",token:"FICTITIOUS_LIVE_WORKER",availableAt:new Date(Date.now()+60000)});const before=await state(f),retry=await send(f,payload),after=await state(f);Object.assign(d,{f,before,retry,after});assert(retry.status>=500);assert.equal(aiJobs(after).length,0);assert.equal(after.inbound_admissions_internal[0].token,"FICTITIOUS_LIVE_WORKER");assert.deepEqual(after.messages,before.messages);
 // End only this fixture's lease so it cannot interfere with later worker calls.
 await refs[0].ref.update({status:"reconciliation_required"});
}));
for(const mutation of ["disabled","tenant","chat","recreated","owner"] as const)test("L19 recovery holds changed "+mutation+" identity without redirecting to another tenant",()=>evidence("identity-hold-"+mutation,async d=>{
 const f=await fixture("hold_"+mutation,"gateway"),first=await failBeforeEnqueue(f,body(f,"one")),before=await state(f),channel=adminDb.collection("tenant_channels").doc(f.channelId),snapshot=await channel.get();
 if(mutation==="disabled")await channel.update({status:"disabled"});
 if(mutation==="tenant")await channel.update({tenantId:f.tenantId+"_different"});
 if(mutation==="owner")await channel.update({channelScope:"personal",ownerUserId:"FICTITIOUS_OTHER_OWNER"});
 if(mutation==="recreated"){await channel.delete();await channel.set(snapshot.data()!);}
 if(mutation==="chat")await adminDb.collection("chats").doc(before.messages[0].chatId).update({tenantId:f.tenantId+"_different"});
 const worker=await processAiQueue({limit:30,drain:true}),after=await state(f);Object.assign(d,{f,first,before,worker,after});assert.equal(aiJobs(after).length,0);assert.equal(after.inbound_admissions_internal[0].status,"reconciliation_required");assert.equal(after.messages.length,1);assert.equal((await adminDb.collection("jobs").where("tenantId","==",f.tenantId+"_different").get()).size,0);
}));
test("L19 completed admissions cannot crowd a pending orphan out of the worker query",()=>evidence("terminal-does-not-crowd",async d=>{
 const f=await fixture("crowding","gateway"),first=await failBeforeEnqueue(f,body(f,"one")),batch=adminDb.batch();for(let i=0;i<35;i++)batch.set(adminDb.collection("inbound_admissions_internal").doc(f.tenantId+"_done_"+i),{tenantId:f.tenantId,status:"done",availableAt:new Date(1)});await batch.commit();
 const worker=await processAiQueue({limit:1,drain:false}),after=await state(f);Object.assign(d,{f,first,worker,after});assert.equal(aiJobs(after).length,1);assert.equal(after.inbound_admissions_internal.filter((r:{messageId?:string,status:string})=>r.messageId&&r.status==="done").length,1);
}));
test("L19 stale message and replay stay terminal without normal consumers",()=>evidence("stale-terminal-replay",async d=>{
 const f=await fixture("stale"),fresh=officialMessage(f,"fresh",2),old=officialMessage(f,"old",-20);await send(f,{entry:[entry(f,[fresh])]});const response=await send(f,{entry:[entry(f,[old])]}),before=await state(f),replay=await send(f,{entry:[entry(f,[old])]}),after=await state(f);Object.assign(d,{f,response,before,replay,after});assert.equal(response.status,200);assert.equal(response.body.outOfOrder,true);assert.equal(aiJobs(after).length,1);assert.equal(after.messages.length,2);assert.deepEqual(after.messages,before.messages);assert.equal(after.whatsapp_webhook_events.filter((r:{status:string})=>r.status==="processed_out_of_order").length,1);
}));
test("L19 official opt-out remains terminal without AI job and replay creates no duplicate event",()=>evidence("optout-terminal",async d=>{
 const f=await fixture("optout"),message={...officialMessage(f,"stop"),text:{body:"parar"}},payload={entry:[entry(f,[message])]},response=await send(f,payload),before=await state(f),replay=await send(f,payload),after=await state(f),events=await adminDb.collection("lead_events").where("tenantId","==",f.tenantId).where("type","==","whatsapp_opt_out").get();Object.assign(d,{f,response,before,replay,after,eventIds:events.docs.map(s=>s.id)});assert.equal(response.body.status,"ok_opt_out");assert.equal(aiJobs(after).length,0);assert.equal(after.chats[0].doNotContact,true);assert.equal(after.chats[0].aiPaused,true);assert.equal(after.whatsapp_webhook_events[0].status,"processed_opt_out");assert.equal(events.size,1);
}));
test("L19 official media metadata survives atomic handoff without external transport",()=>evidence("media-metadata",async d=>{
 const f=await fixture("media"),message={...officialMessage(f,"image"),type:"image",image:{id:"FICTITIOUS_MEDIA_ONLY",mime_type:"image/png",caption:"Fictitious image"}},response=await send(f,{entry:[entry(f,[message])]}),after=await state(f);Object.assign(d,{f,response,after,mediaTransport:"deferred; not certified"});assert.equal(response.status,200);assert.equal(after.messages[0].type,"image");assert.equal(after.messages[0].mediaId,"FICTITIOUS_MEDIA_ONLY");assert.equal(aiJobs(after).length,1);
}));
test("L19 admission write rejection cannot leave a newly persisted message without its outbox",()=>evidence("atomic-write-rejection",async d=>{
 const f=await fixture("atomic","gateway"),chatRef=adminDb.collection("chats").doc(f.channelId+"_chat"),messageRef=adminDb.collection("messages").doc(f.channelId+"_message"),receiptRef=adminDb.collection("whatsapp_webhook_events").doc(f.channelId+"_receipt");
 await chatRef.set({tenantId:f.tenantId,channelId:f.channelId});await receiptRef.set({tenantId:f.tenantId,status:"claimed"});const {getWhatsAppChannelById}=await import("../app/lib/server/whatsapp-channel"),{persistInboundMessageWithAdmission}=await import("../lib/server/messaging/inbound-admission");
 const channel=await getWhatsAppChannelById(f.channelId);assert(channel);
 await assert.rejects(()=>persistInboundMessageWithAdmission({messageRef,receiptRef,channel,leadId:null,outOfOrder:false,message:{tenantId:f.tenantId,channelId:f.channelId,chatId:chatRef.id,sender:"client",source:"whatsapp_gateway",inboundEventKey:"fictitious_atomic",invalidUndefined:undefined}}));
 const after=await state(f);Object.assign(d,{f,after});assert.equal((await messageRef.get()).exists,false);assert.equal((await adminDb.collection("inbound_admissions_internal").doc(receiptRef.id).get()).exists,false);
}));
test("L19 wrong generic token leaves no message, receipt, lead or handoff",()=>evidence("gateway-token-rejection",async d=>{
 const f=await fixture("bad_token","gateway"),response=await POST(new Request("http://127.0.0.1/api/webhooks/whatsapp",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer FICTITIOUS_WRONG"},body:JSON.stringify(body(f,"one"))})),after=await state(f);Object.assign(d,{f,status:response.status,after});assert.equal(response.status,401);for(const rows of Object.values(after))assert.equal((rows as unknown[]).length,0);
}));

test("L19 agency environment channel keeps its legitimate official admission and replay",()=>evidence("agency-env-positive",async d=>{
 const seed=await fixture("agency_seed"),f={...seed,tenantId:"ALTUM_AGENCY",channelId:"agency_env_default"};
 await adminDb.collection("tenant_channels").doc(seed.channelId).delete();
 for(const c of["tenants","tenant_settings","tenant_entitlements","pipeline"])await adminDb.collection(c).doc(f.tenantId).set({...((await adminDb.collection(c).doc(seed.tenantId).get()).data()!),tenantId:f.tenantId});
 const oldPhone=process.env.META_PHONE_ID,oldToken=process.env.META_WA_TOKEN;process.env.META_PHONE_ID=f.phoneId;process.env.META_WA_TOKEN="FICTITIOUS_L19_AGENCY_TOKEN";
 try{const payload=body(f,"agency"),first=await send(f,payload),before=await state(f),replay=await send(f,payload),after=await state(f);Object.assign(d,{f,first,replay,before,after});assert.equal(first.status,200);assert.equal(replay.status,200);assert.equal(after.messages.length,1);assert.equal(aiJobs(after).length,1);assert.equal(after.messages[0].tenantId,"ALTUM_AGENCY");assert.equal(after.inbound_admissions_internal[0].channelSource,"agency_env");assert.deepEqual(after.messages,before.messages);}
 finally{if(oldPhone===undefined)delete process.env.META_PHONE_ID;else process.env.META_PHONE_ID=oldPhone;if(oldToken===undefined)delete process.env.META_WA_TOKEN;else process.env.META_WA_TOKEN=oldToken;}
}));
test("L19 messages and delivery statuses in different changes are all processed exactly once",()=>evidence("messages-and-statuses",async d=>{
 const f=await fixture("statuses"),one=entry(f,[officialMessage(f,"one"),officialMessage(f,"two",1)]),change=entry(f,[]).changes[0];
 const statuses=[{id:f.channelId+"_out1",status:"delivered",timestamp:String(Math.floor(Date.now()/1000)),recipient_id:f.sender},{id:f.channelId+"_out2",status:"read",timestamp:String(Math.floor(Date.now()/1000)),recipient_id:f.sender}];
 (one.changes[0].value as unknown as Record<string,unknown>).statuses=[statuses[0]];(change.value as unknown as Record<string,unknown>).statuses=[statuses[1]];one.changes.push(change);
 const response=await send(f,{entry:[one]}),before=(await adminDb.collection("whatsapp_delivery_events").where("tenantId","==",f.tenantId).get()).docs.map(s=>({id:s.id,...s.data()})),replay=await send(f,{entry:[one]}),after=(await adminDb.collection("whatsapp_delivery_events").where("tenantId","==",f.tenantId).get()).docs.map(s=>({id:s.id,...s.data()})),db=await state(f);Object.assign(d,{f,response,replay,before,after,db});assert.equal(response.status,200);assert.equal(replay.status,200);assert.equal(db.messages.length,2);assert.equal(aiJobs(db).length,2);assert.equal(before.length,4);assert.equal(after.length,4);assert.equal(after.filter(s=>"recordType" in s&&s.recordType==="event").length,2);
}));
test("L19 superseded recovery lease cannot overwrite another worker's terminal receipt",()=>evidence("lease-fence",async d=>{
 const f=await fixture("fencing","gateway"),first=await failBeforeEnqueue(f,body(f,"one")),refs=await admissions(f),receipt=adminDb.collection("whatsapp_webhook_events").doc(refs[0].id),{dispatchInboundAdmission}=await import("../lib/server/messaging/inbound-admission");
 let release!:()=>void,entered!:()=>void,held=false;const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;}),timer=setTimeout(()=>release(),10000);
 ctx.__l19BeforeEnqueue=async input=>{if(input.tenantId===f.tenantId&&!held){held=true;entered();await gate;}};
 try{const stale=dispatchInboundAdmission(receipt).then(result=>({result,error:null}),error=>({result:null,error:String(error)}));await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error("LAB lease barrier not reached")),5000))]);await refs[0].ref.update({availableAt:new Date(Date.now()-1000)});const worker=await processAiQueue({limit:30,drain:true}),terminal=await state(f);release();const staleResult=await stale,after=await state(f);Object.assign(d,{f,first,worker,terminal,staleResult,after});assert(staleResult.error?.includes("INBOUND_ADMISSION_LEASE_LOST"));assert.equal(aiJobs(after).length,1);assert.equal(after.inbound_admissions_internal[0].status,"done");assert.equal(after.whatsapp_webhook_events[0].status,"processed");assert.deepEqual(after.whatsapp_webhook_events,terminal.whatsapp_webhook_events);}
 finally{release();clearTimeout(timer);ctx.__l19BeforeEnqueue=null;}
}));

test("L19 autonomous retry does not duplicate genuine task and note automation effects",()=>evidence("automation-effects-idempotent",async d=>{
 const f=await fixture("automation_retry","gateway");
 await adminDb.collection("tenant_entitlements").doc(f.tenantId).update({"limits.automationsPerMonth":1000});
 await adminDb.collection("automations").doc(f.channelId+"_rule").set({tenantId:f.tenantId,name:"Fictitious L19 rule",enabled:true,status:"active",trigger:"message_received",conditions:{},actions:[{type:"create_task",title:"Fictitious task",sequenceOrder:1},{type:"add_note",text:"Fictitious note",sequenceOrder:2}]});
 const payload=body(f,"one"),first=await failBeforeEnqueue(f,payload),before=await state(f),notesBefore=await adminDb.collection("lead_notes").where("tenantId","==",f.tenantId).get(),worker=await processAiQueue({limit:30,drain:true}),after=await state(f),notesAfter=await adminDb.collection("lead_notes").where("tenantId","==",f.tenantId).get();Object.assign(d,{f,first,before,worker,after,noteIdsBefore:notesBefore.docs.map(s=>s.id),noteIdsAfter:notesAfter.docs.map(s=>s.id)});
 assert.equal(first.status,500);assert.equal(before.lead_tasks.filter((t:{source:string,title:string})=>t.source==="tenant_automation"&&t.title==="Fictitious task").length,1);assert.equal(notesBefore.size,1);assert.equal(after.lead_tasks.filter((t:{source:string,title:string})=>t.source==="tenant_automation"&&t.title==="Fictitious task").length,1);assert.deepEqual(after.lead_tasks,before.lead_tasks);assert.equal(notesAfter.size,1);assert.equal(aiJobs(after).length,1);assert.equal(after.chat_outbound_jobs.length,0);
}));

after(async()=>{ctx.__l19BeforeEnqueue=null;ctx.__l19AfterEnqueue=null;globalThis.fetch=originalFetch;await adminDb.terminate();});
