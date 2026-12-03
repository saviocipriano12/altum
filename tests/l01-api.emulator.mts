import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Timestamp} from 'firebase-admin/firestore';
import {adminDb as db,adminAuth} from '@/app/lib/server/firebase-admin';
import {GET as publicHistory} from '@/app/api/public/chats/[chatId]/messages/route';
import {GET as authenticatedHistory} from '@/app/api/tenant/[tenantId]/chats/[chatId]/messages/route';
import {POST as createProposal} from '@/app/api/tenant/[tenantId]/budgets/route';
import {PATCH as patchProposal} from '@/app/api/tenant/[tenantId]/budgets/[budgetId]/route';
import {enqueueIncomingMessageJob} from '@/lib/server/ai/queue';
const root=process.env.L01_ROOT!,run=process.env.L01_RUN_ID!;
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
const tokens:Record<string,string>={};const publicToken='fictitious-public-token-L01';
async function snapshot(){const state:Record<string,unknown>={};for(const name of ['orcamentos','messages','chats','jobs','crm_observation_jobs']){const s=await db.collection(name).get();state[name]=s.docs.filter(d=>d.id.startsWith('la_')||String(d.data().tenantId||'').startsWith('la_')).map(d=>({id:d.id,data:d.data()}));}return state;}
async function evidence(id:string,finding:string,fn:(detail:Record<string,unknown>)=>Promise<void>){const before=await snapshot();const detail:Record<string,unknown>={};let error:string|null=null;try{await fn(detail)}catch(e){error=String(e);throw e}finally{await fs.appendFile(path.join(root,'lab',run+'.evidence.jsonl'),JSON.stringify({id,finding,run,pass:!error,error,before,after:await snapshot(),detail})+'\n');}}
const request=(url:string,role:string,body?:unknown)=>new Request('http://127.0.0.1:8080'+url,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+tokens[role],'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function history(params:string,role='ownerB'){return authenticatedHistory(request('/api/tenant/la_B/chats/la_chatB/messages'+params,role),{params:Promise.resolve({tenantId:'la_B',chatId:'la_chatB'})});}
before(async()=>{
 await fs.mkdir(path.join(root,'lab'),{recursive:true});
 for(const name of ['jobs','crm_observation_jobs','ai_conversation_turns','ai_conversation_turns_v2']){const s=await db.collection(name).get();for(const doc of s.docs)if(String(doc.data().tenantId||'').startsWith('la_'))await doc.ref.delete();}
 for(const [key,role,tenantId] of [['ownerA','client_owner','la_A'],['ownerB','client_owner','la_B'],['adminA','client_admin','la_A'],['agentA','client_agent','la_A']] as const){
  const uid='la_'+key,email=key.toLowerCase()+'@l01.invalid';try{await adminAuth.createUser({uid,email,password:'fictitious-local-password-001'})}catch(e){if((e as {code?:string}).code!=='auth/uid-already-exists'&&(e as {code?:string}).code!=='auth/email-already-exists')throw e}
  const res=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic-l01',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:'fictitious-local-password-001',returnSecureToken:true})});const auth=await res.json();assert.equal(res.status,200);tokens[key]=auth.idToken;
  await db.collection('users').doc(uid).set({role,status:'active',name:'Fictitious '+key,email});
  await db.collection('tenant_users').doc(tenantId+'_'+uid).set({tenantId,userId:uid,role,status:'active',capabilities:['manage_commercial','respond_inbox','view_crm','view_inbox'],capabilitiesConfigured:true});
 }
 for(const suffix of ['A','B']){const tenantId='la_'+suffix;await db.collection('tenants').doc(tenantId).set({name:'Fictitious '+suffix,status:'active',billingStatus:'active'});await db.collection('leads').doc('la_lead'+suffix).set({tenantId,nome:'Fictitious Lead '+suffix,assignedTo:'la_agentA',ownerId:'la_owner'+suffix,stage:'captado'});await db.collection('chats').doc('la_chat'+suffix).set({tenantId,leadId:'la_lead'+suffix,assignedTo:'la_agentA',publicAccessToken:publicToken,channel:'site_chat',aiPaused:true});}
 const rows=[['la_good','la_B','la_chatB','client','text'],['la_media','la_B','la_chatB','client','image'],['la_forged','la_A','la_chatB','agent','text'],['la_other_chat','la_B','la_chatA','agent','text']];
 for(let i=0;i<rows.length;i++){const [id,tenantId,chatId,sender,type]=rows[i];await db.collection('messages').doc(id).set({tenantId,chatId,sender,type,text:'Fictitious '+id,mediaId:type==='image'?'fictitious-media-id':null,channel:'site_chat',createdAt:Timestamp.fromMillis(1793000000000+i*1000)});}
});
after(async()=>{await fs.writeFile(path.join(root,'lab',run+'.final-state.json'),JSON.stringify(await snapshot(),null,2));await db.terminate();});
test('H01-public-history-excludes-legacy-cross',()=>evidence('H01','A2A-13',async d=>{const r=await publicHistory(new Request('http://127.0.0.1:8080/api/public/chats/la_chatB/messages?token='+publicToken),{params:Promise.resolve({chatId:'la_chatB'})});const b=await r.json();d.response={status:r.status,body:b};assert.equal(r.status,200);assert.deepEqual(b.items.map((m:{id:string})=>m.id).sort(),['la_good','la_media']);assert.equal((await db.collection('messages').doc('la_forged').get()).exists,true,'Legacy record must be preserved');}));
test('H02-authenticated-history-survives-poison',()=>evidence('H02','A2A-13',async d=>{const r=await history('');const b=await r.json();d.response={status:r.status,body:b};assert.equal(r.status,200);assert.deepEqual(b.items.map((m:{id:string})=>m.id).sort(),['la_good','la_media']);assert.match(b.items.find((m:{id:string})=>m.id==='la_media').mediaUrl,/\/api\/tenant\/la_B\/chats\/la_chatB\/messages\/la_media\/media/);}));
test('H03-explicit-foreign-id-still-denied',()=>evidence('H03','A2A-13',async d=>{const r=await history('?id=la_forged');d.status=r.status;assert.equal(r.status,403);}));
test('H04-wrong-tenant-identity-denied',()=>evidence('H04','A2A-13',async d=>{const r=await history('','ownerA');d.status=r.status;assert.equal(r.status,403);}));
test('H05-wrong-public-token-denied',()=>evidence('H05','A2A-13',async d=>{const r=await publicHistory(new Request('http://127.0.0.1:8080/api/public/chats/la_chatB/messages?token=invalid'),{params:Promise.resolve({chatId:'la_chatB'})});d.status=r.status;assert.equal(r.status,404);}));
test('H06-newer-history-remains-scoped',()=>evidence('H06','A2A-13',async d=>{const r=await history('?direction=newer&since=1792999999999');const b=await r.json();d.response={status:r.status,body:b};assert.equal(r.status,200);assert.deepEqual(b.items.map((m:{id:string})=>m.id).sort(),['la_good','la_media']);}));
test('PAPI01-legitimate-owner-admin-seller',()=>evidence('PAPI01','A2A-02',async d=>{const responses=[];for(const role of ['ownerA','adminA','agentA']){const r=await createProposal(request('/api/tenant/la_A/budgets',role,{leadId:'la_leadA',titulo:'Fictitious '+role,status:'Rascunho',valorTotal:1}),{params:Promise.resolve({tenantId:'la_A'})});const b=await r.json();responses.push({role,status:r.status,body:b});assert.equal(r.status,200);const stored=(await db.collection('orcamentos').doc(b.id).get()).data();assert.equal(stored?.tenantId,'la_A');assert.equal(stored?.leadId,'la_leadA');}d.responses=responses;}));
test('PAPI02-ownerId-does-not-authorize-other-tenant',()=>evidence('PAPI02','A2A-02',async d=>{const before=(await db.collection('orcamentos').where('tenantId','==','la_B').get()).size;const r=await createProposal(request('/api/tenant/la_B/budgets','ownerA',{leadId:'la_leadB',ownerId:'la_ownerA',titulo:'Must not persist'}),{params:Promise.resolve({tenantId:'la_B'})});d.status=r.status;assert.equal(r.status,403);assert.equal((await db.collection('orcamentos').where('tenantId','==','la_B').get()).size,before);}));
test('PAPI03-cross-lead-denied-no-writes',()=>evidence('PAPI03','A2A-02',async d=>{const before=await snapshot();const r=await createProposal(request('/api/tenant/la_A/budgets','ownerA',{leadId:'la_leadB',titulo:'Wrong lead'}),{params:Promise.resolve({tenantId:'la_A'})});d.status=r.status;assert.equal(r.status,403);assert.deepEqual(await snapshot(),before);}));
test('PAPI04-foreign-patch-denied-no-effects',()=>evidence('PAPI04','A2A-02',async d=>{await db.collection('orcamentos').doc('la_foreign_proposal').set({tenantId:'la_B',leadId:'la_leadB',ownerId:'la_ownerA',titulo:'Fictitious original',status:'Rascunho',revision:0});const before=await snapshot();const r=await patchProposal(request('/api/tenant/la_B/budgets/la_foreign_proposal','ownerA',{titulo:'Must not persist',expectedRevision:0}),{params:Promise.resolve({tenantId:'la_B',budgetId:'la_foreign_proposal'})});d.status=r.status;assert.equal(r.status,403);assert.deepEqual(await snapshot(),before);}));
test('Q01-original-inbound-queue-and-observer-stay-scoped',()=>evidence('Q01','A2A-13',async d=>{const one=await enqueueIncomingMessageJob({tenantId:'la_B',chatId:'la_chatB',messageId:'la_good',source:'l01_simulated_admission',dedupeKey:'la_legitimate_admission'});const two=await enqueueIncomingMessageJob({tenantId:'la_B',chatId:'la_chatB',messageId:'la_good',source:'l01_simulated_admission',dedupeKey:'la_legitimate_admission'});d.queue={one,two};assert.equal(one.created,true);assert.equal(two.created,false);const job=(await db.collection('jobs').doc(one.jobId).get()).data();assert.equal(job?.tenantId,'la_B');assert.equal(job?.chatId,'la_chatB');assert.equal(job?.messageId,'la_good');const observations=await db.collection('crm_observation_jobs').where('tenantId','==','la_B').where('messageId','==','la_good').get();d.observations=observations.docs.map(s=>({id:s.id,...s.data()}));assert.equal(observations.size,1);assert.equal((await db.collection('jobs').where('messageId','==','la_forged').get()).size,0);}));
test('PAPI05-legitimate-patch-owner-admin-seller',()=>evidence('PAPI05','A2A-02',async d=>{const responses=[];for(const role of ['ownerA','adminA','agentA']){const id='la_patch_'+run.replace(/[^A-Za-z0-9_]/g,'_')+'_'+role;await db.collection('orcamentos').doc(id).set({tenantId:'la_A',leadId:'la_leadA',ownerId:'la_ownerA',titulo:'Original',status:'Rascunho',revision:0});const req=new Request(request('/api/tenant/la_A/budgets/'+id,role,{titulo:'Updated '+role,expectedRevision:0}),{method:'PATCH'});const r=await patchProposal(req,{params:Promise.resolve({tenantId:'la_A',budgetId:id})});const body=await r.json();responses.push({role,status:r.status,body});assert.equal(r.status,200);const stored=(await db.collection('orcamentos').doc(id).get()).data();assert.equal(stored?.titulo,'Updated '+role);assert.equal(stored?.revision,1);}d.responses=responses;}));
test('H07-older-and-newer-pages-with-distinct-timestamps',()=>evidence('H07','A2A-13',async d=>{
 const chatId='la_page_'+run.replace(/[^A-Za-z0-9_]/g,'_');await db.collection('chats').doc(chatId).set({tenantId:'la_B',leadId:'la_leadB',assignedTo:'la_ownerB',channel:'site_chat'});
 const batch=db.batch();const expected:string[]=[];for(let i=0;i<61;i++){const id=chatId+'_'+String(i).padStart(3,'0');expected.push(id);batch.set(db.collection('messages').doc(id),{tenantId:'la_B',chatId,sender:'client',text:'Fictitious page '+i,type:'text',createdAt:Timestamp.fromMillis(1793100000000+i*1000)});batch.set(db.collection('messages').doc(id+'_legacy'),{tenantId:'la_A',chatId,sender:'agent',text:'Fictitious inconsistent record',createdAt:Timestamp.fromMillis(1793100000005+i*1000)});}await batch.commit();
 async function page(query:string){const r=await authenticatedHistory(request('/api/tenant/la_B/chats/'+chatId+'/messages?limit=25'+query,'ownerB'),{params:Promise.resolve({tenantId:'la_B',chatId})});const b=await r.json();assert.equal(r.status,200);return b;}
 let cursor:string|null=null;const older:string[]=[];const pages:unknown[]=[];for(let n=0;n<5;n++){const b=await page(cursor?'&direction=older&cursor='+encodeURIComponent(cursor):'');older.push(...b.items.map((m:{id:string})=>m.id));pages.push({direction:'older',ids:b.items.map((m:{id:string})=>m.id),hasMore:b.hasMore});if(!b.hasMore)break;assert(b.nextCursor&&b.nextCursor!==cursor);cursor=b.nextCursor;}
 const first=await page('');cursor=first.oldestCursor;const newer:string[]=[];for(let n=0;n<5;n++){const b=await page('&direction=newer&cursor='+encodeURIComponent(cursor!));newer.push(...b.items.map((m:{id:string})=>m.id));pages.push({direction:'newer',ids:b.items.map((m:{id:string})=>m.id),hasMore:b.hasMore});if(!b.hasMore)break;assert(b.nextCursor&&b.nextCursor!==cursor);cursor=b.nextCursor;}
 d.pages=pages;d.scope='61 legitimate + 61 inconsistent, distinct millisecond timestamps; no assertion of F09 precision repair';assert.deepEqual([...older].sort(),[...expected].sort());assert.equal(new Set(older).size,61);assert.equal(newer.length,24);assert.equal(new Set(newer).size,24);assert(newer.every(id=>expected.includes(id)));
}));

test('H08-newer-history-drains-every-page-without-cross-tenant-records',()=>evidence('H08','A2A-13',async detail=>{
 const chatId='la_drain_'+run.replace(/[^A-Za-z0-9_]/g,'_');
 const start=1793200000000;
 await db.collection('chats').doc(chatId).set({tenantId:'la_B',leadId:'la_leadB',channel:'site_chat'});
 const batch=db.batch(),expected:string[]=[];
 for(let n=0;n<76;n++){
  const id=chatId+'_'+String(n).padStart(3,'0');expected.push(id);
  batch.set(db.collection('messages').doc(id),{tenantId:'la_B',chatId,sender:'client',type:'text',text:'Legitimate page '+n,createdAt:Timestamp.fromMillis(start+n*1000)});
  batch.set(db.collection('messages').doc(id+'_foreign'),{tenantId:'la_A',chatId,sender:'client',type:'text',text:'Must not project',createdAt:Timestamp.fromMillis(start+n*1000+1)});
 }
 await batch.commit();
 const seen:string[]=[],pages:unknown[]=[];let cursor:string|null=null,finished=false;
 for(let n=0;n<10;n++){
  const query=cursor?'&cursor='+encodeURIComponent(cursor):'&since='+(start-1);
  const response=await authenticatedHistory(request('/api/tenant/la_B/chats/'+chatId+'/messages?direction=newer&limit=25'+query,'ownerB'),{params:Promise.resolve({tenantId:'la_B',chatId})});
  assert.equal(response.status,200);const body=await response.json();
  const ids=body.items.map((item:{id:string})=>item.id);seen.push(...ids);pages.push({ids,hasMore:body.hasMore,nextCursor:body.nextCursor});
  if(!body.hasMore){finished=true;break;}
  assert(body.nextCursor&&body.nextCursor!==cursor);cursor=body.nextCursor;
 }
 detail.pages=pages;detail.scope='Original authenticated handler, four ascending pages, distinct millisecond timestamps; F09 remains independent';
 assert(finished,'Pagination must reach its terminal page');assert.equal(pages.length,4);
 assert.deepEqual(seen,expected);assert.equal(new Set(seen).size,76);
}));

test('PAPI06-proposal-mutation-service-retains-assignment-authorization',()=>evidence('PAPI06','A2A-02-adjacent-compatibility',async detail=>{
 const leadId='la_unassigned_'+run,proposalId='la_unassigned_proposal_'+run;
 await db.collection('leads').doc(leadId).set({tenantId:'la_A',assignedTo:'la_ownerA',ownerId:'la_ownerA',nome:'Other fictitious portfolio'});
 await db.collection('orcamentos').doc(proposalId).set({tenantId:'la_A',leadId,ownerId:'la_agentA',titulo:'Untouched',status:'Rascunho',revision:0});
 const before=await snapshot();
 const create=await createProposal(request('/api/tenant/la_A/budgets','agentA',{leadId,titulo:'Must not persist'}),{params:Promise.resolve({tenantId:'la_A'})});
 assert.equal(create.status,403);assert.deepEqual(await snapshot(),before);
 const patch=await patchProposal(new Request(request('/api/tenant/la_A/budgets/'+proposalId,'agentA',{titulo:'Must not persist',expectedRevision:0}),{method:'PATCH'}),{params:Promise.resolve({tenantId:'la_A',budgetId:proposalId})});
 assert.equal(patch.status,403);assert.deepEqual(await snapshot(),before);
 detail.responses={create:create.status,patch:patch.status};detail.scope='Original route delegates to commitProposalMutation; no Rules scope expansion or L02 correction';
}));
