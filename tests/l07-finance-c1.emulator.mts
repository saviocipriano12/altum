import assert from 'node:assert/strict';
import { before,after,test } from 'node:test';
import { appendFile } from 'node:fs/promises';
import { Timestamp,FieldValue } from 'firebase-admin/firestore';
import { adminDb,adminAuth } from '../app/lib/server/firebase-admin';
import { GET as list,POST as create } from '../app/api/tenant/[tenantId]/finance/route';
import { PATCH as patch } from '../app/api/tenant/[tenantId]/finance/[financeId]/route';
import { commitManualFinanceMutation } from '../lib/server/crm/finance-paid-occurrence';
import { TenantAccessError } from '../lib/server/tenant';
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
const run=process.env.L07_RUN_ID||Date.now().toString(36);assert(/^[A-Za-z0-9_-]{1,40}$/.test(run));
const id=(key:string)=>'l7c1_'+run+'_'+key,tenant=id('A'),otherTenant=id('B'),uid=(key:string)=>id('user_'+key),tokens:Record<string,string>={};
const roles:Record<string,string>={seller:'client_agent',other:'client_agent',viewer:'client_viewer',teamReader:'client_viewer',owner:'client_owner',admin:'client_admin',agency:'agency_owner',revoked:'client_owner',foreign:'client_owner'};
function request(key:string,body?:Record<string,unknown>,method=body?'PATCH':'GET'){return new Request('http://127.0.0.1/api/tenant/'+tenant+'/finance',{method,headers:{authorization:'Bearer '+tokens[key],'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});}
const context={params:Promise.resolve({tenantId:tenant})};
async function change(key:string,record:string,text='Fictitious edit'){return patch(request(key,{descricao:text}),{params:Promise.resolve({tenantId:tenant,financeId:record})});}
async function visible(key:string,record:string){const r=await list(request(key),context);assert.equal(r.status,200);const body=await r.json();return body.items.some((x:{id:string})=>x.id===record);}
async function state(){const out:Record<string,unknown>={};for(const c of ['financeiro','leads','jobs','audit_logs']){const s=await adminDb.collection(c).get();out[c]=s.docs.filter(d=>d.data().tenantId===tenant||d.id.startsWith('l7c1_'+run+'_')).map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id));}for(const key of ['mine','other']){const e=await adminDb.collection('leads').doc(id('lead_'+key)).collection('events').get();out[key+'Events']=e.docs.map(d=>({id:d.id,...d.data()}));}return JSON.parse(JSON.stringify(out));}
async function record(label:string,fn:(detail:Record<string,unknown>)=>Promise<void>,noWrite=false){const before=await state(),detail:Record<string,unknown>={};let error:string|null=null;try{await fn(detail);if(noWrite)assert.deepEqual(await state(),before,'Denied operation cannot persist business changes');}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+'/lab/l07-c1.jsonl',JSON.stringify({label,run,before,after:await state(),detail,error,pass:!error})+'\n');}}
async function direct(actor:string,recordId:string){const s=await adminDb.collection('financeiro').doc(recordId).get();assert(s.updateTime);return commitManualFinanceMutation({tenantId:tenant,financeId:recordId,expectedVersion:s.updateTime,patch:{descricao:'Fictitious direct mutation',updatedAt:FieldValue.serverTimestamp()},changes:['Fictitious description'],actorId:uid(actor),actorName:'Fictitious actor'});}
before(async()=>{
  const until=Date.now()+45000;while(Date.now()<until){try{if((await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-altum-qa-lab/config')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  for(const t of [tenant,otherTenant]){await adminDb.collection('tenants').doc(t).set({name:'Fictitious finance C1',status:'active',billingStatus:'active'});await adminDb.collection('tenant_settings').doc(t).set({tenantId:t,ai:{enabled:false}});}
  for(const [key,role]of Object.entries(roles)){
    const email=uid(key)+'@l07.invalid',password='Fictitious-L07-C1-only';await adminAuth.createUser({uid:uid(key),email,password});await adminDb.collection('users').doc(uid(key)).set({role,status:'active',name:'Fictitious '+key});
    if(key!=='agency')await adminDb.collection('tenant_users').doc((key==='foreign'?otherTenant:tenant)+'_'+uid(key)).set({tenantId:key==='foreign'?otherTenant:tenant,userId:uid(key),role,status:'active',...(key==='revoked'?{capabilities:[]}:key==='teamReader'?{capabilities:['view_team_records']}:{})});
    const r=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});assert.equal(r.status,200);tokens[key]=(await r.json()).idToken;
  }
  for(const key of ['mine','other'])await adminDb.collection('leads').doc(id('lead_'+key)).set({tenantId:tenant,nome:'Fictitious lead',assignedTo:uid(key==='mine'?'seller':'other'),ownerId:uid('other')});
  for(const key of ['missing','null','empty','self','viewer','conflict','unassigned','lead_mine','lead_other','owner_orphan','admin_orphan','agency_orphan','revoked','race','direct','profile','auth','missingprofile']){
    const own=['self','conflict','unassigned','race','profile','auth','missingprofile'].includes(key),row:Record<string,unknown>={tenantId:tenant,ownerId:uid(key==='viewer'?'viewer':key==='revoked'?'revoked':own?'seller':'other'),descricao:'Fictitious '+key,valor:100,status:'pendente',tipo:'Receita',createdAt:Timestamp.now()};
    if(key!=='missing')row.leadId=key==='empty'?'':key.startsWith('lead_')?id(key):null;
    if(key==='conflict')row.assignedTo=uid('other');if(key==='unassigned')row.assignedTo=null;
    await adminDb.collection('financeiro').doc(id('finance_'+key)).set(row);
  }
});
after(async()=>{await adminDb.terminate();});
for(const key of ['missing','null','empty'])test('C1 denies another responsible no-lead record '+key,()=>record('deny-'+key,async detail=>{const fid=id('finance_'+key);assert.equal(await visible('seller',fid),false);const r=await change('seller',fid);detail.status=r.status;assert.equal(r.status,403);},true));
test('C1 responsible reads and edits own no-lead record',()=>record('own-no-lead',async()=>{const fid=id('finance_self');assert.equal(await visible('seller',fid),true);assert.equal((await change('seller',fid)).status,200);assert.equal((await adminDb.collection('financeiro').doc(fid).get()).data()?.ownerId,uid('seller'));}));
test('current lead assignment outranks stale finance owner',()=>record('lead-positive',async()=>{const fid=id('finance_lead_mine');assert.equal(await visible('seller',fid),true);assert.equal((await change('seller',fid)).status,200);}));
test('unassigned lead-bound finance is not exposed or editable',()=>record('lead-negative',async()=>{const fid=id('finance_lead_other');assert.equal(await visible('seller',fid),false);assert.equal((await change('seller',fid)).status,403);},true));
for(const key of ['conflict','unassigned'])test('canonical assignment presence defeats stale owner '+key,()=>record('canonical-'+key,async()=>{const fid=id('finance_'+key);assert.equal(await visible('seller',fid),false);assert.equal((await change('seller',fid)).status,403);},true));
test('viewer can read own record but cannot edit without commercial capability',()=>record('viewer-read-write-separation',async()=>{const fid=id('finance_viewer');assert.equal(await visible('viewer',fid),true);assert.equal(await visible('viewer',id('finance_null')),false);assert.equal((await change('viewer',fid)).status,403);},true));
test('delegated team reading does not grant commercial editing',()=>record('team-reader',async()=>{assert.equal(await visible('teamReader',id('finance_null')),true);assert.equal((await change('teamReader',id('finance_null'))).status,403);},true));
test('explicitly empty capabilities prevent management edit',()=>record('capability-revoked',async()=>{assert.equal((await change('revoked',id('finance_revoked'))).status,403);},true));
test('foreign membership grants neither list nor edit access',()=>record('foreign',async()=>{assert.equal((await list(request('foreign'),context)).status,403);assert.equal((await change('foreign',id('finance_null'))).status,403);},true));
for(const role of ['owner','admin','agency'])test('authorized management retains team scope '+role,()=>record('management-'+role,async()=>{const fid=id('finance_'+role+'_orphan');assert.equal(await visible(role,fid),true);assert.equal((await change(role,fid)).status,200);}));
test('authorized creation without lead is owned, tenant-bound and immediately visible',()=>record('create-own',async detail=>{const r=await create(request('seller',{descricao:'Fictitious C1 creation',valor:20,tenantId:otherTenant,ownerId:uid('other')},'POST'),context),body=await r.json();detail.response={status:r.status,body};assert.equal(r.status,200);const row=(await adminDb.collection('financeiro').doc(body.id).get()).data();assert.equal(row?.tenantId,tenant);assert.equal(row?.ownerId,uid('seller'));assert.equal(row?.leadId,null);assert.equal(await visible('seller',body.id),true);}));
test('creation cannot select a lead assigned to another seller',()=>record('create-other-lead-denied',async()=>{const r=await create(request('seller',{descricao:'Fictitious denied creation',valor:20,leadId:id('lead_other')},'POST'),context);assert.equal(r.status,403);},true));
test('shared mutation service cannot bypass no-lead ownership',()=>record('direct-service',async()=>{await assert.rejects(direct('seller',id('finance_direct')),(e:unknown)=>e instanceof TenantAccessError);},true));
test('commercial capability revoked between route admission and effect prevents persistence',()=>record('late-capability',async detail=>{
  const member=adminDb.collection('tenant_users').doc(tenant+'_'+uid('seller')),old=(await member.get()).data()!,original=adminDb.runTransaction.bind(adminDb);let intercepted=false;
  adminDb.runTransaction=(async(callback,options)=>{if(!intercepted){intercepted=true;await member.update({capabilities:[]});}return original(callback,options);}) as typeof adminDb.runTransaction;
  try{const r=await change('seller',id('finance_race'));detail.status=r.status;assert(intercepted);assert.equal(r.status,403);}finally{adminDb.runTransaction=original;await member.set(old);}
},true));
for(const mode of ['profile','auth','missingprofile'])test('shared service requires current identity '+mode,()=>record('current-'+mode,async()=>{
  const profile=adminDb.collection('users').doc(uid('seller')),old=(await profile.get()).data()!;
  if(mode==='profile')await profile.update({status:'blocked'});if(mode==='auth')await adminAuth.updateUser(uid('seller'),{disabled:true});if(mode==='missingprofile')await profile.delete();
  try{await assert.rejects(direct('seller',id('finance_'+mode)),(e:unknown)=>e instanceof TenantAccessError);}finally{await profile.set(old);if(mode==='auth')await adminAuth.updateUser(uid('seller'),{disabled:false});}
},true));
for(const actor of ['seller','owner'])test('malformed lead reference is not no-lead authority '+actor,()=>record('malformed-'+actor,async()=>{
  const ref=adminDb.collection('financeiro').doc(id('malformed_'+actor));await ref.set({tenantId:tenant,ownerId:uid('seller'),leadId:42,descricao:'Fictitious malformed reference',status:'pendente'});
  const before=(await ref.get()).data();assert.equal((await change(actor,ref.id)).status,403);assert.deepEqual((await ref.get()).data(),before);
}));
test('removed lead is preserved and readable by management but cannot be edited',()=>record('removed-lead',async()=>{
  const ref=adminDb.collection('financeiro').doc(id('removed'));await ref.set({tenantId:tenant,ownerId:uid('seller'),leadId:id('removed_lead'),descricao:'Fictitious orphan',status:'pendente'});
  const before=(await ref.get()).data();assert.equal(await visible('owner',ref.id),true);assert.equal(await visible('seller',ref.id),false);assert.equal((await change('owner',ref.id)).status,403);assert.deepEqual((await ref.get()).data(),before);
}));
test('responsible can mark own no-lead finance paid without fabricating lead automation',()=>record('paid-no-lead',async detail=>{
  const fid=id('finance_self'),jobs=await adminDb.collection('jobs').where('tenantId','==',tenant).get();
  const r=await patch(request('seller',{status:'pago'}),{params:Promise.resolve({tenantId:tenant,financeId:fid})});detail.status=r.status;assert.equal(r.status,200);
  const row=(await adminDb.collection('financeiro').doc(fid).get()).data();assert.equal(row?.status,'pago');assert.equal(row?.paidOccurrenceId,undefined);assert.equal((await adminDb.collection('jobs').where('tenantId','==',tenant).get()).size,jobs.size);
}));
test('legitimate lead payment preserves financial receipt and repeated request is unchanged',()=>record('paid-lead-receipt',async detail=>{
  const fid=id('finance_lead_mine'),ctx={params:Promise.resolve({tenantId:tenant,financeId:fid})};
  const r=await patch(request('seller',{status:'pago'}),ctx);detail.status=r.status;detail.response=await r.json();assert.equal(r.status,200);
  const row=(await adminDb.collection('financeiro').doc(fid).get()).data();assert.equal(row?.status,'pago');assert.equal(row?.paidAuthority,'tenant_actor');assert.equal(typeof row?.paidOccurrenceId,'string');
  const root=(await adminDb.collection('jobs').doc(row!.paidOccurrenceId).get()).data();assert.equal(root?.tenantId,tenant);assert.equal(root?.leadId,id('lead_mine'));assert.equal(root?.actorId,uid('seller'));
  const event=(await adminDb.collection('leads').doc(id('lead_mine')).collection('events').doc(root!.sourceEventId).get()).data();assert.equal(event?.financePaidOccurrenceId,row?.paidOccurrenceId);
  const before=await state(),again=await patch(request('seller',{status:'pago'}),ctx);assert.equal(again.status,200);assert.equal((await again.json()).unchanged,true);assert.deepEqual(await state(),before);
}));
test('no-lead finance uses its assignee rather than unrelated personal channel metadata',()=>record('finance-canonical-not-channel',async()=>{
  const ref=adminDb.collection('financeiro').doc(id('personal_decoy'));await ref.set({tenantId:tenant,ownerId:uid('other'),leadId:null,channelScope:'personal',channelOwnerUserId:uid('seller'),descricao:'Fictitious legacy extra channel metadata',status:'pendente'});
  const before=(await ref.get()).data();assert.equal(await visible('seller',ref.id),false);assert.equal((await change('seller',ref.id)).status,403);assert.deepEqual((await ref.get()).data(),before);
}));
