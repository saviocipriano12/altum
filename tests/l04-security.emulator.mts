import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc } from 'firebase/firestore';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { GET as historyHandler } from '../app/api/tenant/[tenantId]/chats/[chatId]/messages/route';
import { GET as chatsHandler } from '../app/api/tenant/[tenantId]/chats/route';
import { GET as searchHandler } from '../app/api/tenant/[tenantId]/search/route';
import { GET as channelsHandler } from '../app/api/tenant/[tenantId]/channels/route';
import { GET as eventsHandler } from '../app/api/tenant/[tenantId]/chats/events/route';
import { commandPorts } from '../lib/server/command-center/repository';
import { encryptSecret } from '../app/lib/server/secret-crypto';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
const E = process.env.L01_EVIDENCE!, tenantId = 'l4_A', projectId = 'demo-altum-qa-lab';
const db = getFirestore(initializeApp({ projectId }, 'l04-fixture'));
let environment: RulesTestEnvironment;
const tokens: Record<string,string> = {};
const roles: Record<string,string> = { old: 'client_agent', current: 'client_agent', other: 'client_agent', owner: 'client_owner', viewer: 'client_viewer', foreign: 'client_owner', agency: 'agency_admin' };
const uid = (key: string) => 'l4_' + key;
const context = { params: Promise.resolve({ tenantId }) };
const chatContext = (chatId='l4_personal') => ({ params: Promise.resolve({ tenantId, chatId }) });
const httpBase=process.env.L04_HTTP_BASE;
if(httpBase)assert.equal(httpBase,'http://127.0.0.1:48233');
async function throughHttp(req:Request,path?:string){const url=new URL(req.url);return fetch(httpBase+(path||url.pathname)+url.search,{headers:req.headers,signal:req.signal});}
const history=async(req:Request,ctx:ReturnType<typeof chatContext>)=>httpBase?throughHttp(req,'/api/tenant/'+tenantId+'/chats/'+(await ctx.params).chatId+'/messages'):historyHandler(req,ctx);
const chats=async(req:Request,ctx:typeof context)=>httpBase?throughHttp(req):chatsHandler(req,ctx);
const search=async(req:Request,ctx:typeof context)=>httpBase?throughHttp(req):searchHandler(req,ctx);
const channels=async(req:Request,ctx:typeof context)=>httpBase?throughHttp(req):channelsHandler(req,ctx);
const events=async(req:Request,ctx:typeof context)=>httpBase?throughHttp(req):eventsHandler(req,ctx);
const request = (key: string, path='') => new Request('http://127.0.0.1/api/tenant/' + tenantId + path, { headers: { authorization: 'Bearer ' + tokens[key] } });
const client = (key: string) => environment.authenticatedContext(uid(key)).firestore();
async function snapshot() {
  const out: Record<string,unknown> = {};
  for (const collection of ['chats','messages','jobs','orcamentos']) {
    const s=await db.collection(collection).get();out[collection]=s.docs.sort((a,b)=>a.id.localeCompare(b.id)).map(d=>({id:d.id,data:d.data()}));
  }
  return JSON.parse(JSON.stringify(out));
}
async function record(id: string, fn: (detail: Record<string,unknown>)=>Promise<void>, noWrite=false) {
  const before=await snapshot(),detail:Record<string,unknown>={};let error: string|null=null;
  try { await fn(detail); if(noWrite)assert.deepEqual(await snapshot(),before); }
  catch(e){error=String(e);throw e;}
  finally{await fs.appendFile(E+'/lab/l04-security.jsonl',JSON.stringify({id,error,pass:!error,before,after:await snapshot(),detail})+'\n');}
}
before(async()=>{
  const deadline=Date.now()+45000;let ready=false;
  while(Date.now()<deadline){try{ready=(await fetch('http://127.0.0.1:9099/emulator/v1/projects/'+projectId+'/config')).status===200;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,250));}
  assert(ready,'Auth emulator readiness');
  if(httpBase){const end=Date.now()+90000;let ready=false;while(Date.now()<end){try{const r=await fetch(httpBase+'/api/tenant/'+tenantId+'/channels',{signal:AbortSignal.timeout(Math.max(1,end-Date.now()))});assert.equal(r.status,401);ready=true;break;}catch(e){if((e as {cause?:{code?:string}}).cause?.code!=='ECONNREFUSED')throw e;}await new Promise(r=>setTimeout(r,250));}assert(ready,'Real Next readiness');}
  environment=await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:8080,rules:await fs.readFile(process.env.L01_RULES_FILE!,'utf8')}});
  const auth=getAuth();
  for(const [key,role] of Object.entries(roles)){
    const email=key+'@l04.invalid',password='Fictitious-L04-only';
    try{await auth.createUser({uid:uid(key),email,password});}catch(e){assert.equal((e as {code?:string}).code,'auth/uid-already-exists');}
    const login=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});assert.equal(login.status,200);tokens[key]=(await login.json()).idToken;
    await db.collection('users').doc(uid(key)).set({role,status:'active',name:'Fictitious '+key});
    if(key!=='agency'){const t=key==='foreign'?'l4_B':tenantId;await db.collection('tenant_users').doc(t+'_'+uid(key)).set({tenantId:t,userId:uid(key),role,status:'active'});}
  }
  for(const t of [tenantId,'l4_B']){await db.collection('tenants').doc(t).set({name:'Fictitious '+t,status:'active',billingStatus:'active'});await db.collection('tenant_settings').doc(t).set({tenantId:t,ai:{enabled:false}});}
  process.env.SECRET_ENCRYPTION_KEY='11'.repeat(32);
  for(const [id,scope,owner,t] of [['personal','personal','current',tenantId],['shared','shared','current',tenantId],['foreign','personal','current','l4_B']])await db.collection('tenant_channels').doc('l4_'+id).set({tenantId:t,type:'whatsapp',status:'active',provider:'meta_whatsapp',phoneNumberId:'fictitious-'+id,channelScope:scope,ownerUserId:uid(owner),displayName:'Fictitious '+id,accessToken:'FICTITIOUS_L04_ACCESS',refreshToken:'FICTITIOUS_L04_REFRESH',appSecret:'FICTITIOUS_L04_APP_SECRET',metadata:{pixelId:'fictitious-pixel',access_token:'FICTITIOUS_L04_METADATA',apiKey:'FICTITIOUS_L04_API_KEY'}});
  await db.collection('tenant_channels').doc('l4_encrypted').set({tenantId,type:'whatsapp',provider:'meta_whatsapp',status:'active',channelScope:'shared',phoneNumberId:'fictitious-encrypted',accessToken:encryptSecret('FICTITIOUS_L04_ENCRYPTED')});
  for(const [id,channelId,name] of [['personal','l4_personal','L04personalprobe'],['shared','l4_shared','L04sharedprobe'],['cross','l4_foreign','L04crossprobe'],['missing','l4_removed','L04missingprobe'],['legacy','','L04legacyprobe']]){
    await db.collection('chats').doc('l4_'+id).set({tenantId,channelId,channel:'site_chat',assignedTo:uid('old'),ownerId:uid('old'),channelScope:'shared',channelOwnerUserId:uid('old'),contactName:name,lastMessage:'Fictitious inbound',status:'open',aiPaused:true,lastMessageTime:Timestamp.now(),createdAt:Timestamp.now()});
    await db.collection('messages').doc('l4_message_'+id).set({tenantId,chatId:'l4_'+id,sender:'client',type:'text',text:'Fictitious message '+id,createdAt:Timestamp.now()});
  }
});
after(async()=>{await environment?.cleanup();await db.terminate();});
for(const key of Object.keys(roles)){
  const allowed=['current','owner','agency'].includes(key);
  for(const collection of ['chats','messages'])test('transferred '+collection+' SDK '+key,()=>record('transferred-'+collection+'-'+key,async detail=>{
    let error:null|string=null;try{await getDoc(doc(client(key),collection,collection==='chats'?'l4_personal':'l4_message_personal'));}catch(e){error=String((e as {code?:string}).code||e);}detail.error=error;detail.expectedAllowed=allowed;assert.equal(error===null,allowed);if(!allowed)assert.equal(error,'permission-denied');
  },true));
  test('transferred history API '+key,()=>record('history-'+key,async detail=>{const r=await history(request(key,'/chats/l4_personal/messages'),chatContext());const body=await r.json();detail.response={status:r.status,body};assert.equal(r.status,allowed?200:403);if(allowed)assert(body.items.some((x:{id:string})=>x.id==='l4_message_personal'));},true));
  if(key!=='foreign')for(const endpoint of ['list','search','repository'] as const)test('transferred '+endpoint+' '+key,()=>record(endpoint+'-'+key,async detail=>{
    if(endpoint==='repository'){const access=await commandPorts.access(uid(key),tenantId),row=await commandPorts.conversation(tenantId,'l4_personal');detail.row=row;assert.equal(Boolean(row&&access.canRead(row)),allowed);return;}
    const r=endpoint==='list'?await chats(request(key,'/chats?view=compact'),context):await search(request(key,'/search?q=L04personalprobe'),context);const body=await r.json();detail.response={status:r.status,body};assert.equal(r.status,200);const items=endpoint==='list'?body.items:body.chats;assert.equal(items.some((x:{id:string})=>x.id==='l4_personal'),allowed);
  },true));
}
for(const key of ['old','current','viewer','owner','foreign'])for(const id of ['personal','encrypted'])test('private SDK '+id+' '+key,()=>record('private-'+id+'-'+key,async()=>{
  await assert.rejects(getDoc(doc(client(key),'tenant_channels','l4_'+id)),(e:unknown)=>(e as {code?:string}).code==='permission-denied');
},true));
for(const key of ['current','owner','agency'])test('sanitized channels API '+key,()=>record('projection-'+key,async detail=>{
  const r=await channels(request(key,'/channels'),context),body=await r.json();detail.response={status:r.status,body};assert.equal(r.status,200);assert(body.items.length);
  const text=JSON.stringify(body);for(const marker of ['FICTITIOUS_L04_ACCESS','FICTITIOUS_L04_REFRESH','FICTITIOUS_L04_APP_SECRET','FICTITIOUS_L04_METADATA','FICTITIOUS_L04_API_KEY','enc:v1:'])assert(!text.includes(marker),'Private marker/ciphertext exposed');
  assert(body.items.some((x:{metadata?:{pixelId?:string}})=>x.metadata?.pixelId==='fictitious-pixel'));
},true));
test('agency private SDK authority preserved',()=>record('private-agency',async()=>{assert((await getDoc(doc(client('agency'),'tenant_channels','l4_personal'))).exists());},true));
for(const id of ['cross','missing'])test('invalid channel closed SDK and API '+id,()=>record('invalid-'+id,async detail=>{
  await assert.rejects(getDoc(doc(client('owner'),'chats','l4_'+id)),(e:unknown)=>(e as {code?:string}).code==='permission-denied');
  const r=await history(request('owner','/chats/l4_'+id+'/messages'),chatContext('l4_'+id));detail.status=r.status;assert.equal(r.status,403);
},true));
for(const id of ['shared','legacy'])test('legitimate assigned '+id,()=>record('legitimate-'+id,async()=>{
  assert((await getDoc(doc(client('old'),'chats','l4_'+id))).exists());const r=await history(request('old','/chats/l4_'+id+'/messages'),chatContext('l4_'+id));assert.equal(r.status,200);
},true));
test('transfer without chat update immediately revokes SDK API and scoped SSE',()=>record('live-transfer',async detail=>{
  const channel=db.collection('tenant_channels').doc('l4_personal'),chat=db.collection('chats').doc('l4_personal');await channel.update({ownerUserId:uid('old')});const original=(await chat.get()).data();
  const abort=new AbortController(),req=new Request('http://127.0.0.1/api/tenant/'+tenantId+'/chats/events?chatId=l4_personal',{headers:{authorization:'Bearer '+tokens.old},signal:abort.signal}),timer=setTimeout(()=>abort.abort(),25000);
  const response=await events(req,context);assert.equal(response.status,200);const reader=response.body!.getReader();let text='';
  try{
    while(!text.includes('"kind":"ready"')){const part=await reader.read();assert(!part.done);text+=new TextDecoder().decode(part.value);}
    await channel.update({ownerUserId:uid('current')});await db.collection('messages').doc('l4_after_transfer').set({tenantId,chatId:'l4_personal',sender:'client',type:'text',text:'Fictitious after transfer',createdAt:Timestamp.now()});
    while(!text.includes('"kind":"closed"')){const part=await reader.read();if(part.done)break;text+=new TextDecoder().decode(part.value);}
    assert(text.includes('"kind":"closed"'));assert(!text.includes('l4_after_transfer'));detail.frames=text;
    await assert.rejects(getDoc(doc(client('old'),'chats','l4_personal')),(e:unknown)=>(e as {code?:string}).code==='permission-denied');assert((await getDoc(doc(client('current'),'chats','l4_personal'))).exists());
    assert.equal((await history(request('old'),chatContext())).status,403);assert.equal((await history(request('current'),chatContext())).status,200);assert.deepEqual((await chat.get()).data(),original);
  }finally{clearTimeout(timer);abort.abort();await reader.cancel().catch(()=>{});}
}));
for(const [name,channelId] of [['number',42],['space',' l4_personal '],['slash','bad/path']] as const)test('invalid channel identity '+name,()=>record('invalid-id-'+name,async detail=>{
  const id='l4_bad_'+name;await db.collection('chats').doc(id).set({tenantId,channelId,assignedTo:uid('old'),channelScope:'shared'});
  await assert.rejects(getDoc(doc(client('old'),'chats',id)),(e:unknown)=>(e as {code?:string}).code==='permission-denied');
  const r=await history(request('old'),chatContext(id));detail.status=r.status;assert.equal(r.status,403);
}));
test('channel outside first hundred retains current authority in list',()=>record('wide-channel-map',async detail=>{
  const batch=db.batch();for(let i=0;i<105;i++)batch.set(db.collection('tenant_channels').doc('l4_aaa_'+i),{tenantId,channelScope:'shared',type:'whatsapp',status:'inactive'});
  batch.set(db.collection('tenant_channels').doc('l4_zzz_personal'),{tenantId,channelScope:'personal',ownerUserId:uid('current'),type:'whatsapp',status:'inactive'});
  batch.set(db.collection('chats').doc('l4_wide_personal'),{tenantId,channelId:'l4_zzz_personal',assignedTo:uid('old'),channelScope:'shared',channel:'site_chat',contactName:'L04wideprobe',lastMessageTime:Timestamp.now()});await batch.commit();
  for(const key of ['old','current']){const r=await chats(request(key,'/chats?view=compact'),context),body=await r.json();assert.equal(r.status,200);assert.equal(body.items.some((x:{id:string})=>x.id==='l4_wide_personal'),key==='current');detail[key]={status:r.status,ids:body.items.map((x:{id:string})=>x.id)};}
}));
test('metadata variants and authenticated URLs are never reflected',()=>record('metadata-variants',async detail=>{
  const ref=db.collection('tenant_channels').doc('l4_000_metadata');await ref.set({tenantId,type:'whatsapp',status:'inactive',channelScope:'shared',metadata:{pixelId:'fictitious-pixel',API_KEY:'FICTITIOUS_VARIANT_KEY',refresh_token:'FICTITIOUS_VARIANT_REFRESH',note:encryptSecret('FICTITIOUS_CIPHERTEXT'),gatewayEndpoint:'https://fictitious.invalid/send?api_key=FICTITIOUS_URL_KEY'}});
  const original=(await ref.get()).data(),r=await channels(request('owner','/channels'),context),body=await r.json();detail.response={status:r.status,body};assert.equal(r.status,200);const item=body.items.find((x:{id:string})=>x.id===ref.id);assert(item);assert.deepEqual(item.metadata,{pixelId:'fictitious-pixel'});assert.deepEqual((await ref.get()).data(),original);
}));
