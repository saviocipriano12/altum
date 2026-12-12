import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import { appendFile, writeFile } from 'node:fs/promises';
import type { WorkStore } from "next/dist/server/app-render/work-async-storage.external.js";
import type { RequestStore } from "next/dist/server/app-render/work-unit-async-storage.external.js";

process.env.SECRET_ENCRYPTION_KEY='59'.repeat(32);
process.env.META_APP_SECRET='fictitious-l08-secret';
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
Object.assign(globalThis, { AsyncLocalStorage });
const {adminAuth,adminDb}=await import('../app/lib/server/firebase-admin');
const {queueAiConversationText}=await import('../lib/server/ai/text-delivery');
const {queueTenantChatText,processChatOutboundJobs}=await import('../lib/server/chat-outbound');
const {getConversationTurnDocId}=await import('../lib/server/ai/turn-coordinator');
const {POST:inbound}=await import('../app/api/webhooks/whatsapp/route');
const {workAsyncStorage}=await import("next/dist/server/app-render/work-async-storage.external.js");
const {workUnitAsyncStorage}=await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const {sendTenantChatText}=await import('../lib/server/chat-dispatch');
const {queueWaitingReplyAutomationMessage}=await import('../lib/server/automation-message-delivery');
const {pauseForAiHandoff,deliverAiHandoffAcknowledgement}=await import('../lib/server/ai/handoff-delivery');
const {queueTenantCampaignRecipient}=await import('../lib/server/chat-outbound');
const {admitCampaignRun}=await import('../lib/server/campaign-run-admission');
const {normalizeOutboundCampaign}=await import('../lib/server/outbound-campaigns');
const {hasCampaignPhoneOptOut}=await import('../lib/server/whatsapp-campaign-opt-out');
const { GET: listConversations } = await import("../app/api/tenant/[tenantId]/chats/route");
const { GET: readConversation } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/route");
const { POST: updateAssistant } = await import("../app/api/tenant/[tenantId]/chats/[chatId]/ai-state/route");
const runId=process.env.L08_RUN_ID||Date.now().toString(36);
assert(/^[a-zA-Z0-9_-]{1,40}$/.test(runId));
const networkFetch=globalThis.fetch;
const calls:Array<{url:string;body:unknown}>=[];
globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(['127.0.0.1','localhost','[::1]'].includes(url.hostname))return networkFetch(input,init);
  assert.equal(url.hostname,'graph.facebook.com','Only fake Meta transport is allowed');
  assert.equal(init?.method,'POST');
  calls.push({url:url.href,body:typeof init?.body==='string'?JSON.parse(init.body):null});
  return Response.json({messages:[{id:'fictitious_l08_'+runId+'_'+calls.length}]});
};
type Fixture=Awaited<ReturnType<typeof fixture>>;
let sequence=0;
async function fixture(){
  const id='l8_'+runId+'_'+(++sequence),tenant=id+'_A',chat=id+'_chat',lead=id+'_lead',channel=id+'_channel',source=id+'_source',phone='992000'+String(sequence).padStart(7,'0'),phoneId=id+'_phone';
  await adminDb.collection('tenants').doc(tenant).set({name:'Fictitious L08',status:'active',billingStatus:'active'});
  await adminDb.collection('tenant_settings').doc(tenant).set({tenantId:tenant,modules:{inbox:true,whatsapp:true},ai:{enabled:true}});
  await adminDb.collection('tenant_channels').doc(channel).set({tenantId:tenant,type:'whatsapp',provider:'meta_whatsapp',status:'active',phoneNumberId:phoneId,accessToken:'fictitious-token',appSecret:process.env.META_APP_SECRET,wabaId:id+'_waba',channelScope:'shared'});
  await adminDb.collection('chats').doc(chat).set({tenantId:tenant,channel:'whatsapp',channelId:channel,channelPhoneNumberId:phoneId,contactExternalId:phone,contactPhone:phone,contactName:'Fictitious recipient',leadId:lead,status:'open',lastClientMessageAt:new Date()});
  await adminDb.collection('leads').doc(lead).set({tenantId:tenant,nome:'Fictitious lead',telefone:phone,status:'novo'});
  await adminDb.collection('messages').doc(source).set({tenantId:tenant,chatId:chat,sender:'client',text:'Fictitious source',channelId:channel,createdAt:new Date()});
  await adminDb.collection('ai_conversation_turns_v2').doc(getConversationTurnDocId(tenant,chat)).set({tenantId:tenant,chatId:chat,latestMessageId:source});
  return{id,tenant,chat,lead,channel,source,phone,phoneId};
}
async function queue(f:Fixture){return queueAiConversationText({tenantId:f.tenant,chatId:f.chat,sourceMessageId:f.source,slot:'primary',text:'Fictitious approved answer',agentName:'Fictitious assistant'});}
async function state(f:Fixture){
  const out:Record<string,unknown>={};
  for(const col of ['chats','leads','messages','lead_events','chat_state','chat_outbound_jobs','chat_outbound_locks','ai_conversation_turns_v2','crm_observation_jobs']){
    const s=await adminDb.collection(col).where('tenantId','==',f.tenant).get();out[col]=s.docs.map(d=>({id:d.id,...d.data()}));
  }
  return JSON.parse(JSON.stringify(out));
}
async function record(id:string,f:Fixture,fn:()=>Promise<void>){const before=await state(f),n=calls.length;let error:string|null=null;try{await fn();}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+'/lab/l08-optout.jsonl',JSON.stringify({id,runId,before,after:await state(f),transport:calls.slice(n),pass:!error,error})+'\n');}}
async function receive(f:Fixture, message: string){
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: f.id + '_waba', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: f.phoneId },
      contacts: [{ wa_id: f.phone, profile: { name: 'Fictitious recipient' } }],
      messages: [{ from: f.phone, id: f.id + '_inbound', timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text', text: { body: message } }],
    } }] }],
  };
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', process.env.META_APP_SECRET!).update(body).digest('hex');
  const request = new Request('http://127.0.0.1/inbound', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + signature }, body,
  });
  const response = await workAsyncStorage.run({ afterContext: { after() {} } } as WorkStore, () =>
    workUnitAsyncStorage.run({ type: 'request', phase: 'action' } as RequestStore, () => inbound(request)));
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function optout(f:Fixture, message = 'PARAR'){
  assert.equal((await receive(f, message)).status,'ok_opt_out');
  assert.equal(await hasCampaignPhoneOptOut(f.tenant,f.phone),true);
}
before(async()=>{const deadline=Date.now()+45000;while(Date.now()<deadline){try{if((await fetch('http://'+process.env.FIRESTORE_EMULATOR_HOST+'/')).status<500)return;}catch{}await new Promise(r=>setTimeout(r,200));}assert.fail('Firestore not ready');});
after(async()=>{globalThis.fetch=networkFetch;await writeFile(process.env.L01_EVIDENCE!+'/lab/l08-transport-'+runId+'.json',JSON.stringify(calls,null,2),{flag:'wx'});await adminDb.terminate();});
test('positive AI delivery remains functional with fictitious transport',async()=>{const f=await fixture(),j=await queue(f);await record('positive-ai',f,async()=>{const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,1);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,'completed');});});
test('signed PARAR stops an already accepted AI response and replay stays terminal',async()=>{const f=await fixture(),j=await queue(f);await record('signed-optout',f,async()=>{await optout(f);assert.equal((await adminDb.collection('chats').doc(f.chat).get()).data()?.doNotContact,true);const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n,'No automatic provider attempt after opt-out');const job=(await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data();assert.equal(job?.status,'dead_letter');assert.equal(job?.errorCode,'CONTACT_OPT_OUT');assert.equal(job?.providerAttemptStartedAt,undefined);await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n);});});
test('a signed WhatsApp message stops queued AI when the customer asks in a full sentence', async () => {
  const f = await fixture(), job = await queue(f);
  await record('explicit-stop-in-conversation', f, async () => {
    await optout(f, 'Obrigada, mas não me mande mais mensagens, por favor.');
    const savedChat = await adminDb.collection('chats').doc(f.chat).get();
    const savedLead = await adminDb.collection('leads').doc(f.lead).get();
    assert.equal(savedChat.get('doNotContact'), true);
    assert.equal(savedLead.get('whatsappOptOut'), true);
    const before = calls.length;
    await processChatOutboundJobs({ jobId: job.jobId, limit: 1 });
    const stopped = await adminDb.collection('chat_outbound_jobs').doc(job.jobId).get();
    assert.equal(stopped.get('errorCode'), 'CONTACT_OPT_OUT');
    assert.equal(stopped.get('providerAttemptStartedAt'), undefined);
    assert.equal(calls.length, before);
  });
});

test('quoting an unsubscribe phrase or changing how to receive a proposal keeps WhatsApp open', async () => {
  for (const text of [
    'O que significa “parar de receber mensagens” na configuração?',
    'Não quero receber a proposta por e-mail, pode mandar por aqui?',
  ]) {
    const f = await fixture();
    await record('ordinary-customer-message', f, async () => {
      await adminDb.collection('tenant_settings').doc(f.tenant).update({
        commercialOs: { executor: 'commercial_os', activation: { status: 'suspended' }, executionEnabled: false },
      });
      assert.equal((await receive(f, text)).status, 'ok');
      assert.equal(await hasCampaignPhoneOptOut(f.tenant, f.phone), false);
      assert.notEqual((await adminDb.collection('chats').doc(f.chat).get()).get('aiPaused'), true);
    });
  }
});

test('inbox shows the linked contact restriction, rejects resuming automation and preserves manual takeover', async () => {
  const f = await fixture();
  const uid = f.id + '_inbox_owner';
  const email = uid + '@l08.invalid', password = 'Fictitious-Inbox-L08-only';
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(authHost || '', /^127\.0\.0\.1:\d+$/);
  const chat = adminDb.collection('chats').doc(f.chat);
  const state = adminDb.collection('chat_state').doc(f.tenant + '_' + f.chat);
  const lead = adminDb.collection('leads').doc(f.lead);
  await Promise.all([
    adminAuth.createUser({ uid, email, password }),
    adminDb.collection('users').doc(uid).set({ uid, tenantId: f.tenant, role: 'client_owner', status: 'active' }),
    adminDb.collection('tenant_users').doc(f.tenant + '_' + uid).set({ tenantId: f.tenant, userId: uid, role: 'client_owner', status: 'active' }),
    chat.update({ lastMessageTime: new Date() }),
    state.set({ tenantId: f.tenant, chatId: f.chat, aiEnabled: true, lastJobStatus: 'retrying' }),
    lead.update({ whatsappOptOut: true }),
  ]);
  const login = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const params = Promise.resolve({ tenantId: f.tenant, chatId: f.chat });
  const headers = { authorization: 'Bearer ' + idToken, 'content-type': 'application/json' };
  const request = (path: string) => new Request('http://127.0.0.1/' + path, { headers });
  const post = (action: string) => updateAssistant(new Request('http://127.0.0.1/ai-state', {
    method: 'POST', headers, body: JSON.stringify({ action }),
  }), { params });
  try {
    const detail = await readConversation(request('chat'), { params });
    assert.equal(detail.status, 200, await detail.clone().text());
    assert.equal((await detail.json()).chat.automaticContactBlocked, true);
    for (const [filter, expected] of [['ai_paused', true], ['ai_active', false]] as const) {
      const list = await listConversations(request('chats?ai=' + filter), { params });
      assert.equal(list.status, 200, await list.clone().text());
      const listed = (await list.json()).items.find((item: { id: string }) => item.id === f.chat);
      assert.equal(Boolean(listed), expected);
      if (listed) assert.equal(listed.automaticContactBlocked, true);
    }
    const before = await state.get();
    for (const action of ['resume', 'retry']) {
      const response = await post(action);
      assert.equal(response.status, 409, await response.clone().text());
      assert.equal((await response.json()).code, 'contact_opt_out');
    }
    assert.ok((await state.get()).updateTime!.isEqual(before.updateTime!));
    assert.equal((await adminDb.collection('jobs').where('tenantId', '==', f.tenant).get()).size, 0);
    const takeover = await post('takeover');
    assert.equal(takeover.status, 200, await takeover.clone().text());
    assert.equal((await takeover.json()).state.humanOwnerUserId, uid);
    assert.equal((await lead.get()).get('whatsappOptOut'), true);
    assert.equal((await chat.get()).get('assignedTo'), uid);
  } finally {
    await adminAuth.deleteUser(uid);
  }
});
for(const location of ['chat','lead'] as const)test('current '+location+' consent blocks queued AI',async()=>{const f=await fixture(),j=await queue(f);await record('flag-'+location,f,async()=>{await adminDb.collection(location==='chat'?'chats':'leads').doc(location==='chat'?f.chat:f.lead).update({whatsappOptOut:true});const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.errorCode,'CONTACT_OPT_OUT');});});
test('manual message contract is preserved without adding an automatic opt-out exception',async()=>{const f=await fixture(),uid=f.id+'_operator';await adminAuth.createUser({uid,email:uid+'@l08.invalid',password:'Fictitious-L08-only'});await adminDb.collection('users').doc(uid).set({status:'active',role:'client_owner'});await adminDb.collection('tenant_users').doc(f.tenant+'_'+uid).set({tenantId:f.tenant,userId:uid,status:'active',role:'client_owner'});await adminDb.collection('chats').doc(f.chat).update({doNotContact:true});const j=await queueTenantChatText({tenantId:f.tenant,chatId:f.chat,text:'Fictitious human-authorized response',clientRequestId:f.id+'-manual',actor:{id:uid,name:'Fictitious operator'}});await record('manual-existing-contract',f,async()=>{const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,1);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,'completed');});});
test('consent revoked after preflight is checked in the attempt transaction',async()=>{
  const f=await fixture(),j=await queue(f);await record('transaction-cut',f,async()=>{
    const original=adminDb.runTransaction.bind(adminDb);let transactions=0;const n=calls.length;
    adminDb.runTransaction=(async(callback,options)=>{if(++transactions===2)await adminDb.collection('chats').doc(f.chat).update({doNotContact:true});return original(callback,options);}) as typeof adminDb.runTransaction;
    try{await processChatOutboundJobs({jobId:j.jobId,limit:1});}finally{adminDb.runTransaction=original;}
    assert(transactions>=2);assert.equal(calls.length,n);const job=(await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data();assert.equal(job?.errorCode,'CONTACT_OPT_OUT');assert.equal(job?.providerAttemptStartedAt,undefined);
  });
});
test('clearing booleans does not revive a pre-opt-out accepted response',async()=>{
  const f=await fixture(),j=await queue(f);await record('old-queue-cutoff',f,async()=>{
    await adminDb.collection('chats').doc(f.chat).update({optOutAt:new Date()});const n=calls.length;
    await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.errorCode,'CONTACT_OPT_OUT');
  });
});
test('requeue after cutoff cannot revive a pre-opt-out AI source',async()=>{
  const f=await fixture();await adminDb.collection('chats').doc(f.chat).update({optOutAt:new Date()});const j=await queue(f);
  await record('old-source-cutoff',f,async()=>{const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.errorCode,'CONTACT_OPT_OUT');});
});
test('a later source under explicitly clear fixture consent can be delivered',async()=>{
  const f=await fixture();await adminDb.collection('chats').doc(f.chat).update({optOutAt:new Date(Date.now()-60000)});const j=await queue(f);
  await record('new-source-positive',f,async()=>{const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,1);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,'completed');});
});
for(const blocked of [false,true])test('waiting automation delivery respects current consent '+blocked,async()=>{
  const f=await fixture(),rule=f.id+'_rule';await adminDb.collection('automations').doc(rule).set({tenantId:f.tenant,enabled:true,status:'active',trigger:'waiting_for_reply',actions:[{type:'send_message',text:'Fictitious waiting message'}]});
  const waitingSinceMs=Date.now()-3600000;await adminDb.collection('chats').doc(f.chat).update({lastClientMessageAt:new Date(waitingSinceMs)});await adminDb.collection('messages').doc(f.source).update({createdAt:new Date(waitingSinceMs)});
  const j=await queueWaitingReplyAutomationMessage({tenantId:f.tenant,chatId:f.chat,waitingSinceMs,actionIndex:0,automationId:rule,automationName:'Fictitious automation',text:'Fictitious waiting message'});
  await record('automation-'+blocked,f,async()=>{if(blocked)await adminDb.collection('leads').doc(f.lead).update({consent:{whatsapp:false}});const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,blocked?0:1);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,blocked?'dead_letter':'completed');});
});
test('direct automatic dispatcher cannot bypass current consent',async()=>{
  const f=await fixture();await adminDb.collection('chats').doc(f.chat).update({doNotContact:true});await record('direct-ai-denied',f,async()=>{const n=calls.length;await assert.rejects(sendTenantChatText({tenantId:f.tenant,chatId:f.chat,text:'Fictitious answer',actor:{id:'altum_ai',name:'Fictitious AI'},aiGenerated:true}),/CONTACT_OPT_OUT/);assert.equal(calls.length,n);});
});
test('handoff ack has no opt-out exemption and leaves human pause intact',async()=>{
  const f=await fixture(),input={tenantId:f.tenant,chatId:f.chat,sourceMessageId:f.source,text:'Fictitious handoff ack',agentName:'Fictitious AI'};
  const authorization=await pauseForAiHandoff(input);assert(authorization);await adminDb.collection('chats').doc(f.chat).update({doNotContact:true});
  await record('handoff-optout-denied',f,async()=>{const n=calls.length;await assert.rejects(deliverAiHandoffAcknowledgement({...input,authorization}),/entrega ainda nao foi confirmada/);assert.equal(calls.length,n);assert.equal((await adminDb.collection('chat_state').doc(f.tenant+'_'+f.chat).get()).data()?.aiEnabled,false);});
});
test('contradictory contact tenant fails closed without touching its consent',async()=>{
  const f=await fixture(),j=await queue(f);await adminDb.collection('leads').doc(f.lead).update({tenantId:f.id+'_other'});
  await record('cross-tenant-contact',f,async()=>{const before=(await adminDb.collection('leads').doc(f.lead).get()).data(),n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length,n);assert.deepEqual((await adminDb.collection('leads').doc(f.lead).get()).data(),before);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,'dead_letter');});
});
test('legitimate campaign transaction retains reservation, provider receipt and terminal replay',async()=>{
  const f=await fixture(),campaignId=f.id+'_campaign',actor={id:'fictitious-manager',name:'Fictitious manager'},ref=adminDb.collection('outbound_campaigns').doc(campaignId);
  await adminDb.collection('leads').doc(f.lead).update({whatsappCampaignConsent:{allowed:true,phone:f.phone}});
  await ref.set({tenantId:f.tenant,name:'Fictitious campaign',channelId:f.channel,messageTemplate:'Fictitious campaign answer',deliveryMode:'text',status:'active',maxRecipients:1});
  const snapshot=await ref.get(),campaign=normalizeOutboundCampaign({id:campaignId,data:snapshot.data()!}),due=new Date(Date.now()-1000).toISOString();
  const run=await admitCampaignRun({tenantId:f.tenant,campaignId,actor,clientRequestId:f.id+'-campaign',scheduledAt:new Date(due),plan:async()=>({campaign,campaignVersion:snapshot.updateTime!,queued:1,scheduledAt:due,summary:{sent:0,skipped:0,failed:0,selectedByLimit:1,totalMatched:1},jobs:[{leadIds:[f.lead],dueAt:due}]})});
  const request={campaignId,runId:run.runId,leadId:f.lead,channelId:f.channel,phone:f.phone,phoneNumberId:f.phoneId,provider:'meta_whatsapp',payload:{kind:'text' as const,text:'Fictitious campaign answer'},context:{campaignName:'Fictitious campaign',outboundType:'text'},leadName:'Fictitious lead',leadSource:'QA'};
  const j=await queueTenantCampaignRecipient({tenantId:f.tenant,chatId:f.chat,actor,request});
  await record('campaign-positive',f,async()=>{const n=calls.length;await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,1);assert.equal((await adminDb.collection('chat_outbound_jobs').doc(j.jobId).get()).data()?.status,'completed');await processChatOutboundJobs({jobId:j.jobId,limit:1});assert.equal(calls.length-n,1);assert((await adminDb.collection('leads').doc(f.lead).get()).data()?.lastOutboundCampaignAt);});
});
