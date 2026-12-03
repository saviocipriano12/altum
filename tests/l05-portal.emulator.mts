import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import { adminAuth, adminDb } from '../app/lib/server/firebase-admin';
import { requirePortalRequestUser, PortalAuthError } from '../app/lib/server/portal-auth';
import { GET as me } from '../app/api/client-portal/me/route';
import { GET as dashboard } from '../app/api/client-portal/dashboard/route';

assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
const tenantId='l5_A', tokens:Record<string,string>={}, evidence=process.env.L01_EVIDENCE!;
const keys=['member','legacy','agency','viewer','legacyNoProfile'];
const uid=(key:string)=>'l5_'+key;
const req=(key:string,requested=false,path='me')=>new Request('http://127.0.0.1/api/client-portal/'+path+(requested?'?tenantId='+tenantId:''),{headers:{authorization:'Bearer '+tokens[key]}});
async function state(){
  const out:Record<string,unknown>={};
  for(const c of ['users','tenant_users','client_portal_users','tenants','tenant_settings','tenant_entitlements','jobs','audit_logs']){
    const s=await adminDb.collection(c).get();out[c]=s.docs.sort((a,b)=>a.id.localeCompare(b.id)).map(d=>({id:d.id,data:d.data()}));
  }
  return JSON.parse(JSON.stringify(out));
}
async function record(id:string,run:(details:Record<string,unknown>)=>Promise<void>){
  const before=await state(),details:Record<string,unknown>={};let error:string|null=null;
  try{await run(details);assert.deepEqual(await state(),before,'Read or denial must not mutate business state');}
  catch(e){error=String(e);throw e;}
  finally{await fs.appendFile(evidence+'/lab/l05-portal.jsonl',JSON.stringify({id,before,after:await state(),details,error,pass:!error})+'\n');}
}
before(async()=>{
  const deadline=Date.now()+45000;let ready=false;
  while(Date.now()<deadline){try{ready=(await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-altum-qa-lab/config')).status===200;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  assert(ready,'Auth emulator ready');
  await adminDb.collection('tenants').doc(tenantId).set({name:'Fictitious L05',billingStatus:'active'});
  await adminDb.collection('tenant_settings').doc(tenantId).set({tenantId,name:'Fictitious L05',ai:{enabled:false}});
  for(const key of keys){
    const role=key==='agency'?'agency_admin':key==='viewer'?'client_viewer':'client_owner';
    try{await adminAuth.createUser({uid:uid(key),email:key+'@l05.invalid',password:'Fictitious-L05-only',emailVerified:true});}catch(e){assert.equal((e as {code?:string}).code,'auth/uid-already-exists');}
    const login=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:key+'@l05.invalid',password:'Fictitious-L05-only',returnSecureToken:true})});
    assert.equal(login.status,200);tokens[key]=(await login.json()).idToken;
    if(key!=='legacyNoProfile')await adminDb.collection('users').doc(uid(key)).set({role,status:'active'});
    if(['member','viewer'].includes(key))await adminDb.collection('tenant_users').doc(tenantId+'_'+uid(key)).set({tenantId,userId:uid(key),role,status:'active',isDefault:true});
    if(['legacy','legacyNoProfile'].includes(key))await adminDb.collection('client_portal_users').doc(uid(key)).set({tenantId,clientId:tenantId,role,status:'active'});
  }
});
after(async()=>{await adminDb.terminate();});
for(const key of ['member','legacy','agency'])for(const requested of [false,true]){
  if(key==='agency'&&!requested)continue;
  test('active portal identity '+key+' '+requested,()=>record('active-'+key+'-'+requested,async detail=>{
    const user=await requirePortalRequestUser(req(key),requested?{tenantId}:undefined);detail.user={uid:user.uid,tenantId:user.tenantId,role:user.tenantRole};assert.equal(user.tenantId,tenantId);
  }));
}
for(const key of ['member','legacy','agency'])for(const requested of [false,true]){
  if(key==='agency'&&!requested)continue;
  test('global block denies portal '+key+' '+requested,async()=>{
    const ref=adminDb.collection('users').doc(uid(key));await ref.update({status:'blocked'});
    try{await record('blocked-'+key+'-'+requested,async()=>{
      await assert.rejects(requirePortalRequestUser(req(key),requested?{tenantId}:undefined),(e:unknown)=>e instanceof PortalAuthError&&e.status===403&&e.code==='blocked_portal_user');
    });}finally{await ref.update({status:'active'});}
  });
}
for(const handler of [me,dashboard])for(const requested of [false,true]){
  test('HTTP-shaped original '+handler.name+' block '+requested,async()=>{
    const ref=adminDb.collection('users').doc(uid('member'));await ref.update({status:'blocked'});
    try{await record('handler-block-'+(handler===me?'me':'dashboard')+'-'+requested,async detail=>{
      const response=await handler(req('member',requested));const body=await response.json();detail.response={status:response.status,body};assert.equal(response.status,403);assert.equal(body.code,'blocked_portal_user');assert(!('client' in body));
    });}finally{await ref.update({status:'active'});}
  });
}
test('same token revoked globally and restored without membership mutation',async()=>{
  const ref=adminDb.collection('users').doc(uid('member')),membership=adminDb.collection('tenant_users').doc(tenantId+'_'+uid('member')),before=(await membership.get()).data();
  await record('before-revocation',async()=>{assert.equal((await me(req('member'))).status,200);});
  await ref.update({status:'blocked'});
  try{await record('revoked-same-token',async()=>{assert.equal((await me(req('member'))).status,403);assert.deepEqual((await membership.get()).data(),before);});}
  finally{await ref.update({status:'active'});}
  await record('restored-same-token',async()=>{assert.equal((await me(req('member'))).status,200);});
});
test('viewer remains limited on financial dashboard',()=>record('viewer',async()=>{assert.equal((await me(req('viewer'))).status,200);assert.equal((await dashboard(req('viewer'))).status,403);}));
test('legacy profile absence preserves existing portal contract',()=>record('legacy-no-global-profile',async()=>{assert.equal((await me(req('legacyNoProfile'))).status,200);}));
test('legacy blocked portal profile stays denied with active global profile',async()=>{
  const ref=adminDb.collection('client_portal_users').doc(uid('legacy'));await ref.update({status:'blocked'});
  try{await record('legacy-own-block',async()=>{assert.equal((await me(req('legacy'))).status,403);});}finally{await ref.update({status:'active'});}
});
test('Auth disabled remains denied',async()=>{
  await adminAuth.updateUser(uid('member'),{disabled:true});
  try{await record('auth-disabled',async()=>{assert.equal((await me(req('member'))).status,401);});}finally{await adminAuth.updateUser(uid('member'),{disabled:false});}
});
test('requested foreign tenant denied without returning default tenant',()=>record('foreign-tenant',async()=>{const r=await me(new Request('http://127.0.0.1/api/client-portal/me?tenantId=l5_B',{headers:{authorization:'Bearer '+tokens.member}}));assert.equal(r.status,403);}));
test('unauthenticated portal denied',()=>record('no-token',async()=>{assert.equal((await me(new Request('http://127.0.0.1/api/client-portal/me'))).status,401);}));
