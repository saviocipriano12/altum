import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {appendFile} from 'node:fs/promises';
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const {adminDb}=await import('../app/lib/server/firebase-admin');
const {enqueueIncomingMessageJob,processAiQueue}=await import('../lib/server/ai/queue');
const {getChatStateDocId}=await import('../lib/server/chat-state-identity');
const run=process.env.L16_RUN_ID||Date.now().toString(36);assert(/^[a-zA-Z0-9_-]+$/.test(run));
test('Actual queue selects due pending work by declared availableAt and priority without selecting terminal or future work',async()=>{
  const tenantId='l16_'+run+'_selection',due=new Date(Date.now()-60000),future=new Date(Date.now()+3600000),jobs:Record<string,string>={},original=adminDb.runTransaction.bind(adminDb),claimed:string[]=[];
  await adminDb.collection('tenants').doc(tenantId).set({status:'active',billingStatus:'active'});
  for(const [name,priority,availableAt]of[['late-priority',90,due],['first-priority',1,due],['future',1,future],['terminal',1,new Date(1)]]as const){
    const chatId=tenantId+'_'+name,messageId=chatId+'_message';await adminDb.collection('chats').doc(chatId).set({tenantId,channel:'site_chat'});await adminDb.collection('messages').doc(messageId).set({tenantId,chatId,sender:'client',text:'Fictitious queue selection',createdAt:new Date()});await adminDb.collection('chat_state').doc(getChatStateDocId(tenantId,chatId)).set({tenantId,chatId,aiEnabled:false,humanOwnerUserId:'fictitious-human'});
    const job=await enqueueIncomingMessageJob({tenantId,chatId,messageId,priority,debounceMs:0});jobs[name]=job.jobId;await adminDb.collection('jobs').doc(job.jobId).update({availableAt,...(name==='terminal'?{status:'done',decision:'skip'}:{})});
  }
  const read=async()=>JSON.parse(JSON.stringify((await adminDb.collection('jobs').where('tenantId','==',tenantId).get()).docs.map(d=>({id:d.id,...d.data()}))));const before=await read();
  adminDb.runTransaction=(async(callback,options)=>{const result=await original(callback,options);if(result&&typeof result==='object'&&'id'in result&&'originNotAfter'in result&&typeof result.id==='string')claimed.push(result.id);return result;})as typeof adminDb.runTransaction;
  let error:string|null=null;
  try{const result=await processAiQueue({limit:1}),after=await read();await appendFile(process.env.L01_EVIDENCE!+'/lab/l16-queue-selection.jsonl',JSON.stringify({run,tenantId,before,result,after,claimed,scope:'Original queue, current state/claim and disabled-AI handling; no fake selection or handler result. Fresh project state required. Numeric ascending priority is the existing query contract, not a new product priority policy.'})+'\n');assert.equal(claimed.length,1);assert.equal(claimed[0],jobs['first-priority']);assert.equal(after.find((j:{id:string})=>j.id===jobs['first-priority']).status,'done');assert.equal(after.find((j:{id:string})=>j.id===jobs['late-priority']).status,'pending');assert.equal(after.find((j:{id:string})=>j.id===jobs.future).status,'pending');assert.equal(after.find((j:{id:string})=>j.id===jobs.terminal).status,'done');}catch(e){error=String(e);throw e;}finally{adminDb.runTransaction=original;if(error)await appendFile(process.env.L01_EVIDENCE!+'/lab/l16-queue-selection-errors.jsonl',JSON.stringify({run,error,claimed,after:await read()})+'\n');}
});
after(async()=>{await adminDb.terminate();});
