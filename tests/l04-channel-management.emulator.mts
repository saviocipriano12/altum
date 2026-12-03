import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {initializeApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
import {doc,getDoc} from 'firebase/firestore';
import {initializeTestEnvironment,type RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {POST,GET,DELETE} from '../app/api/tenant/[tenantId]/channels/route';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const db=getFirestore(initializeApp({projectId:'demo-altum-qa-lab'},'l04-management')),tenantId='l4m_A',tokens:Record<string,string>={},E=process.env.L01_EVIDENCE!;
let rules:RulesTestEnvironment;
const context={params:Promise.resolve({tenantId})},base=process.env.L04_HTTP_BASE;
if(base)assert.equal(base,'http://127.0.0.1:48233');
before(async()=>{
 process.env.SECRET_ENCRYPTION_KEY='11'.repeat(32);
 rules=await initializeTestEnvironment({projectId:'demo-altum-qa-lab',firestore:{host:'127.0.0.1',port:8080,rules:await fs.readFile(process.env.L01_RULES_FILE!,'utf8')}});
 await db.collection('tenants').doc(tenantId).set({status:'active',billingStatus:'active'});
 for(const key of ['owner','seller']){const uid='l4m_'+key,email=key+'@l04-management.invalid',password='Fictitious-L04-Management';try{await getAuth().createUser({uid,email,password});}catch(e){assert.equal((e as {code?:string}).code,'auth/uid-already-exists');}const r=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});assert.equal(r.status,200);tokens[key]=(await r.json()).idToken;const role=key==='owner'?'client_owner':'client_agent';await db.collection('users').doc(uid).set({role,status:'active',name:'Fictitious '+key});await db.collection('tenant_users').doc(tenantId+'_'+uid).set({tenantId,userId:uid,role,status:'active'});}
});
after(async()=>{await rules.cleanup();await db.terminate();});
async function invoke(key:string,method:'GET'|'POST'|'DELETE',body?:unknown){const req=new Request((base||'http://127.0.0.1')+'/api/tenant/'+tenantId+'/channels',{method,headers:{authorization:'Bearer '+tokens[key],'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const r=base?await fetch(req):await ({GET,POST,DELETE}[method])(req,context);return {status:r.status,body:await r.json()};}
async function state(){const s=await db.collection('tenant_channels').where('tenantId','==',tenantId).get();return s.docs.map(d=>({id:d.id,...d.data()}));}
test('L04 authorized channel configuration CRUD remains available',async()=>{
 const before=await state(),detail:Record<string,unknown>={};
 // Messenger draft has no subscription/transport operation in this handler.
 const created=await invoke('owner','POST',{type:'messenger',status:'draft',displayName:'Fictitious draft',accessToken:'FICTITIOUS_ONLY_CONFIGURATION',metadata:{pixelId:'fake-pixel'}});detail.created=created;assert.equal(created.status,200);const id=created.body.channelId;assert.equal(typeof id,'string');
 const ref=db.collection('tenant_channels').doc(id),stored=(await ref.get()).data()!;assert(String(stored.accessToken).startsWith('enc:v1:'));assert.notEqual(stored.accessToken,'FICTITIOUS_ONLY_CONFIGURATION');
 await assert.rejects(getDoc(doc(rules.authenticatedContext('l4m_owner').firestore(),'tenant_channels',id)),(e:unknown)=>(e as {code?:string}).code==='permission-denied');
 const publicRead=await invoke('owner','GET');detail.publicRead=publicRead;assert.equal(publicRead.status,200);assert(!JSON.stringify(publicRead.body).includes('FICTITIOUS_ONLY_CONFIGURATION'));assert(!JSON.stringify(publicRead.body).includes('enc:v1:'));
 const edited=await invoke('owner','POST',{channelId:id,type:'messenger',status:'draft',displayName:'Edited fictitious draft'});detail.edited=edited;assert.equal(edited.status,200);assert.equal((await ref.get()).get('accessToken'),stored.accessToken);
 const denied=await invoke('seller','POST',{channelId:id,type:'messenger',displayName:'Forbidden'});detail.denied=denied;assert.equal(denied.status,403);assert.equal((await ref.get()).get('displayName'),'Edited fictitious draft');
 const removed=await invoke('owner','DELETE',{channelId:id});detail.removed=removed;assert.equal(removed.status,200);assert.equal((await ref.get()).exists,false);
 await fs.appendFile(E+'/lab/l04-channel-management.jsonl',JSON.stringify({id:'authorized-CRUD',before,after:await state(),detail,pass:true})+'\n');
});
test('L04 seller configuration refusal leaves no persistence',async()=>{const before=await state(),r=await invoke('seller','POST',{type:'messenger',displayName:'Forbidden new channel'});assert.equal(r.status,403);assert.deepEqual(await state(),before);await fs.appendFile(E+'/lab/l04-channel-management.jsonl',JSON.stringify({id:'seller-denial',before,after:await state(),response:r,pass:true})+'\n');});
