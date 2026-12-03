import assert from 'node:assert/strict';
import {test,before,after} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {initializeApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
if(process.env.FIREBASE_PROJECT_ID!=='demo-altum-qa-lab'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8080'||process.env.FIREBASE_AUTH_EMULATOR_HOST!=='127.0.0.1:9099')throw Error('Demo only');
const app=initializeApp({projectId:'demo-altum-qa-lab'}),db=getFirestore(app),auth=getAuth(app),tenant='l5http_A',tokens={},base='http://127.0.0.1:48233',evidence=process.env.L01_EVIDENCE;
const uid=k=>'l5http_'+k;
async function request(key,endpoint='me',requested=false,timeout=20000){return fetch(base+'/api/client-portal/'+endpoint+(requested?'?tenantId='+tenant:''),{headers:key?{authorization:'Bearer '+tokens[key]}:{},signal:AbortSignal.timeout(timeout)});}
async function snapshot(){const out={};for(const c of ['users','tenant_users','client_portal_users','tenant_settings','jobs','audit_logs']){const s=await db.collection(c).get();out[c]=s.docs.sort((a,b)=>a.id.localeCompare(b.id)).map(d=>({id:d.id,data:d.data()}));}return JSON.parse(JSON.stringify(out));}
async function record(id,fn){const before=await snapshot(),details={};let error=null;try{await fn(details);assert.deepEqual(await snapshot(),before);}catch(e){error=String(e);throw e;}finally{fs.appendFileSync(path.join(evidence,'lab/l05-next-http.jsonl'),JSON.stringify({id,before,after:await snapshot(),details,error,pass:!error})+'\n');}}
before(async()=>{
 const startupDeadline=Date.now()+60000,log=process.env.L05_NEXT_STDOUT;
 if(log){while(Date.now()<startupDeadline&&(!fs.existsSync(log)||!fs.readFileSync(log,'utf8').includes('Ready in')))await new Promise(r=>setTimeout(r,200));assert(fs.existsSync(log)&&fs.readFileSync(log,'utf8').includes('Ready in'),'Next startup readiness marker');}
 // Cold route compilation is separate from the business request budget.
 for(const endpoint of ['me','dashboard']){
  const started=Date.now(),r=await request(null,endpoint,false,45000);
  fs.appendFileSync(path.join(evidence,'lab/l05-http-readiness.jsonl'),JSON.stringify({endpoint,status:r.status,durationMs:Date.now()-started})+'\n');
  assert.equal(r.status,401,'Real Next protected route readiness');
 }
 await db.collection('tenants').doc(tenant).set({name:'Fictitious L05 HTTP',billingStatus:'active'});await db.collection('tenant_settings').doc(tenant).set({tenantId:tenant,ai:{enabled:false}});
 for(const [key,role] of Object.entries({member:'client_owner',viewer:'client_viewer',legacy:'client_owner',agency:'agency_admin'})){
  try{await auth.createUser({uid:uid(key),email:key+'@l05-http.invalid',password:'Fictitious-L05-only'});}catch(e){assert.equal(e.code,'auth/uid-already-exists');}
  const r=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:key+'@l05-http.invalid',password:'Fictitious-L05-only',returnSecureToken:true})});assert.equal(r.status,200);tokens[key]=(await r.json()).idToken;
  await db.collection('users').doc(uid(key)).set({role,status:'active'});
  if(['member','viewer'].includes(key))await db.collection('tenant_users').doc(tenant+'_'+uid(key)).set({tenantId:tenant,userId:uid(key),role,status:'active',isDefault:true});
  if(key==='legacy')await db.collection('client_portal_users').doc(uid(key)).set({tenantId:tenant,clientId:tenant,role,status:'active'});
 }
});
after(async()=>{await db.terminate();});
for(const key of ['member','legacy','agency'])for(const requested of [false,true]){
 if(key==='agency'&&!requested)continue;
 test('Next legitimate portal '+key+' '+requested,()=>record('positive-'+key+'-'+requested,async d=>{const r=await request(key,'me',requested),body=await r.json();d.response={status:r.status,tenantId:body.portalUser?.tenantId};assert.equal(r.status,200);assert.equal(body.portalUser.tenantId,tenant);}));
 for(const endpoint of ['me','dashboard'])test('Next global block '+key+' '+requested+' '+endpoint,async()=>{
  const ref=db.collection('users').doc(uid(key));await ref.update({status:'blocked'});
  try{await record('negative-'+key+'-'+requested+'-'+endpoint,async d=>{const r=await request(key,endpoint,requested),body=await r.json();d.response={status:r.status,body};assert.equal(r.status,403);assert.equal(body.code,'blocked_portal_user');assert(!body.client);});}finally{await ref.update({status:'active'});}
 });
}
test('Next unauthenticated portal',()=>record('unauthenticated',async()=>{assert.equal((await request(null)).status,401);}));
test('Next viewer me permitted financial dashboard denied',()=>record('viewer',async()=>{assert.equal((await request('viewer')).status,200);assert.equal((await request('viewer','dashboard')).status,403);}));
test('Next same token recovered after temporary global block',async()=>{
 const ref=db.collection('users').doc(uid('member'));
 assert.equal((await request('member')).status,200);await ref.update({status:'blocked'});
 try{await record('blocked',async()=>{assert.equal((await request('member')).status,403);});}finally{await ref.update({status:'active'});}
 await record('recovered',async()=>{assert.equal((await request('member')).status,200);});
});
