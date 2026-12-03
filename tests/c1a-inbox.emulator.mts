import assert from 'node:assert/strict';

import {before,after,test} from 'node:test';

import fs from 'node:fs/promises';

import path from 'node:path';

import {Timestamp} from 'firebase-admin/firestore';

import {adminDb as db,adminAuth} from '@/app/lib/server/firebase-admin';

import {GET as streamHandler} from '@/app/api/tenant/[tenantId]/chats/events/route';

import {GET as publicHistory} from '@/app/api/public/chats/[chatId]/messages/route';

import {GET as historyHandler} from '@/app/api/tenant/[tenantId]/chats/[chatId]/messages/route';

import {GET as adminHistory} from '@/app/api/admin/chats/[chatId]/messages/route';

import {readInboxEventStream,type InboxLiveEvent} from '@/lib/inbox-event-stream';

import {createInboxLiveQueue} from '@/lib/inbox-live-queue';

const root=process.env.C1A_ROOT!,run=process.env.C1A_RUN_ID!,base='http://127.0.0.1:48233';

assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');

assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');

assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');

const prefix='ca_'+run.replace(/[^a-zA-Z0-9_]/g,'_')+'_';

const id=(s:string)=>prefix+s;const tokens:Record<string,string>={};const publicToken='fictitious-C1A-public-token';

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

async function until(check:()=>boolean,why:string,ms=30000){const end=Date.now()+ms;while(!check()){assert(Date.now()<end,'Timed out: '+why);await sleep(30);}}

async function snapshot(){const out:Record<string,unknown>={};for(const collection of ['tenants','users','tenant_users','tenant_channels','chats','messages','jobs','crm_observation_jobs']){const q=await db.collection(collection).get();out[collection]=q.docs.filter(d=>d.id.startsWith(prefix)||String(d.get('tenantId')||'').startsWith(prefix)).map(d=>({id:d.id,data:d.data()})).sort((a,b)=>a.id.localeCompare(b.id));}return out;}

async function evidence(key:string,surface:string,fn:(d:Record<string,unknown>)=>Promise<void>){const before=await snapshot(),started=Date.now(),detail:Record<string,unknown>={};let error:string|null=null;try{await fn(detail);}catch(e){error=String(e);throw e;}finally{await fs.appendFile(path.join(root,'lab',run+'.evidence.jsonl'),JSON.stringify({id:key,finding:'A2A-13',surface,run,startedAt:new Date(started).toISOString(),durationMs:Date.now()-started,pass:error===null,error,before,after:await snapshot(),detail})+'\n');}}

function req(url:string,role='ownerA',signal?:AbortSignal){return new Request(base+url,{headers:role?{authorization:'Bearer '+(tokens[role]||'invalid-fictitious-token')}:{},signal});}

const eventsUrl=(chat='chatA',tenant='A',extra='')=>`/api/tenant/${id(tenant)}/chats/events?chatId=${id(chat)}${extra}`;

const historyUrl=(chat='chatA',tenant='A',extra='')=>`/api/tenant/${id(tenant)}/chats/${id(chat)}/messages${extra}`;

async function assertScopedItems(items:Array<{id:string}>,tenant='A',chat='chatA'){assert(items.length>0);const docs=await db.getAll(...items.map(m=>db.collection('messages').doc(m.id)));for(const doc of docs){assert(doc.exists);assert.equal(doc.get('tenantId'),id(tenant));assert.equal(doc.get('chatId'),id(chat));}}

async function message(name:string,tenant='A',chat='chatA',extra:Record<string,unknown>={}){await db.collection('messages').doc(id(name)).set({tenantId:id(tenant),chatId:id(chat),sender:'client',type:'text',text:'FICTITIOUS '+name,createdAt:Timestamp.fromMillis(1793000000000),...extra});}

async function openStream(chat='chatA',tenant='A',role='ownerA',http=true,extra=''){

 const controller=new AbortController();const admissionDeadline=setTimeout(()=>controller.abort(new Error('LAB SSE admission timeout')),30000);let r:Response;try{r=http?await fetch(req(eventsUrl(chat,tenant,extra),role,controller.signal)):await streamHandler(req(eventsUrl(chat,tenant,extra),role,controller.signal),{params:Promise.resolve({tenantId:id(tenant)})});}finally{clearTimeout(admissionDeadline);}

 assert.equal(r.status,200);assert.match(r.headers.get('content-type')||'',/text\/event-stream/);assert(r.body);

 const events:InboxLiveEvent[]=[];let ended=false;let error:string|null=null;

 const reading=readInboxEventStream(r.body,e=>events.push(e)).catch(e=>{if(!controller.signal.aborted)error=String(e);}).finally(()=>{ended=true;});

 return {events,controller,get ended(){return ended;},get error(){return error;},ids:()=>events.flatMap(e=>e.kind==='messages'?e.ids:[]),ready:()=>until(()=>events.some(e=>e.kind==='ready')||ended,'stream ready').then(()=>{assert(events.some(e=>e.kind==='ready'),'Closed before ready: '+JSON.stringify(events));assert.equal(error,null);}),stop:async()=>{controller.abort();await reading;},closed:()=>until(()=>events.some(e=>e.kind==='closed')&&ended,'stream closed')};

}

before(async()=>{

 for(const [name,role,tenant] of [['ownerA','client_owner','A'],['ownerB','client_owner','B'],['agent','client_agent','A'],['admin','agency_admin',''],['agencyAgent','agency_agent','']] as const){

  const uid=id(name),email=uid.toLowerCase()+'@c1a.invalid',password='fictitious-C1A-password-001';

  await adminAuth.createUser({uid,email,password});

  const r=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic-c1a',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true})});const b=await r.json();assert.equal(r.status,200);tokens[name]=b.idToken;

  await db.collection('users').doc(uid).set({role,status:'active',email,name:'Fictitious '+name});

  if(tenant)await db.collection('tenant_users').doc(id(tenant)+'_'+uid).set({tenantId:id(tenant),userId:uid,role,status:'active',capabilities:['respond_inbox','view_inbox','view_crm'],capabilitiesConfigured:true});

 }

 for(const tenant of ['A','B']){

  await db.collection('tenants').doc(id(tenant)).set({name:'Fictitious '+tenant,status:'active',billingStatus:'active'});

  await db.collection('chats').doc(id('chat'+tenant)).set({tenantId:id(tenant),ownerId:id('agencyAgent'),assignedTo:id('agent'),publicAccessToken:publicToken,channel:'site_chat',lastMessageTime:Timestamp.fromMillis(1793000000000),aiPaused:true});

  await message('good'+tenant,tenant,'chat'+tenant,{reactions:{'ok':'fictitious-user'}});

 }

 await db.collection('tenant_channels').doc(id('channel')).set({tenantId:id('A'),channelScope:'personal',ownerUserId:id('agent')});

 await db.collection('chats').doc(id('personal')).set({tenantId:id('A'),assignedTo:id('agent'),channelId:id('channel'),channelScope:'personal',channelOwnerUserId:id('agent'),lastMessageTime:Timestamp.fromMillis(1793000000000),aiPaused:true});

 await message('personalGood','A','personal');

 await message('media','A','chatA',{type:'image',mediaId:'fictitious-media'});
 await fs.writeFile(path.join(root,'lab',run+'.fixtures.json'),JSON.stringify({prefix,project:'demo-altum-qa-lab',identities:['ownerA','ownerB','agent','admin','agencyAgent'].map(id),transport:'loopback only; no provider services',initial:await snapshot()},null,2));

});

after(async()=>{await fs.writeFile(path.join(root,'lab',run+'.final-state.json'),JSON.stringify(await snapshot(),null,2));await db.terminate();});

test('S01 direct handler legitimate ready, text and media IDs',{timeout:90000},()=>evidence('S01','DIRECT_HANDLER',async d=>{await message('media','A','chatA',{type:'image',mediaId:'fictitious-media'});const s=await openStream('chatA','A','ownerA',false);try{await s.ready();assert(s.ids().includes(id('goodA')));assert(s.ids().includes(id('media')));d.events=s.events;}finally{await s.stop();}}));

test('S02 HTTP SSE contradictory records before limit neither leak nor close',{timeout:90000},()=>evidence('S02','REAL_NEXT_HTTP_SSE',async d=>{const b=db.batch();for(let n=0;n<130;n++)b.set(db.collection('messages').doc(id('foreign'+n)),{tenantId:id('B'),chatId:id('chatA'),sender:'agent',text:'FICTITIOUS FOREIGN SENTINEL '+n,createdAt:Timestamp.fromMillis(1793001000000+n)});b.set(db.collection('messages').doc(id('missingTenant')),{chatId:id('chatA'),text:'FICTITIOUS MISSING TENANT',createdAt:Timestamp.fromMillis(1793002000000)});await b.commit();const s=await openStream();try{await s.ready();assert(s.ids().includes(id('goodA')));assert(s.ids().includes(id('media')));assert(!s.events.some(e=>e.kind==='closed'));assert(s.ids().every(i=>[id('goodA'),id('media')].includes(i)));d.events=s.events;d.legacyRetained=(await db.collection('messages').doc(id('foreign0')).get()).exists;assert(d.legacyRetained);}finally{await s.stop();}}));

test('S03 legacy append ignored, valid update delivered once without closing',{timeout:90000},()=>evidence('S03','REAL_NEXT_HTTP_SSE',async d=>{const s=await openStream();try{await s.ready();const start=s.events.length;await message('foreignLive','B','chatA');await message('liveA','A','chatA',{text:'FICTITIOUS live revision',createdAt:Timestamp.fromMillis(1793010000000)});await until(()=>s.ids().includes(id('liveA')),'legitimate live update');assert(!s.events.some(e=>e.kind==='closed'));assert(!s.ids().includes(id('foreignLive')));assert.equal(s.ids().filter(i=>i===id('liveA')).length,1);d.events=s.events.slice(start);d.allEvents=s.events;}finally{await s.stop();}}));

test('S04 reconnect plus original parser/queue resolves legitimate IDs',{timeout:90000},()=>evidence('S04','REAL_NEXT_HTTP_SSE_AND_ORIGINAL_QUEUE',async d=>{let s=await openStream();await s.ready();await s.stop();await message('whileDisconnected','A','chatA',{createdAt:Timestamp.fromMillis(1793011000000)});s=await openStream('chatA','A','ownerA',true,'&oldestMs=1793000000000');const seen:string[]=[];const responses:unknown[]=[];const q=createInboxLiveQueue({messages:async ids=>{const u=historyUrl('chatA','A','?'+ids.map(i=>'id='+encodeURIComponent(i)).join('&'));const r=await fetch(req(u));const b=await r.json();assert.equal(r.status,200);await assertScopedItems(b.items);assert.equal(b.chatId,id('chatA'));responses.push({status:r.status,ids:b.items.map((m:{id:string})=>m.id)});seen.push(...b.items.map((m:{id:string})=>m.id));},chats:async()=>{},failed:()=>{throw Error('Unexpected consumer failure');},delayMs:1});try{await s.ready();q.messages(s.ids());q.messages(s.ids());await until(()=>seen.includes(id('whileDisconnected')),'consumer after reconnect');assert.equal(new Set(seen).size,seen.length);assert(!seen.some(i=>i.includes('foreign')));d.events=s.events;d.responses=responses;d.scope='Manual reconnect exercises transport and original consumer queue, not React hook lifecycle/browser';}finally{q.stop();await s.stop();}}));

test('S05 membership revocation closes established SSE and denies reconnect',{timeout:90000},()=>evidence('S05','REAL_NEXT_HTTP_SSE',async d=>{const ref=db.collection('tenant_users').doc(id('A')+'_'+id('ownerA'));const s=await openStream();try{await s.ready();await ref.update({status:'blocked'});await db.collection('chats').doc(id('chatA')).update({lastMessageTime:Timestamp.now()});await s.closed();const r=await fetch(req(eventsUrl()));assert.equal(r.status,403);d.events=s.events;d.reconnectStatus=r.status;}finally{await s.stop();await ref.update({status:'active'});}}));

test('S06 blocked user closes stream instead of being ignored',{timeout:90000},()=>evidence('S06','REAL_NEXT_HTTP_SSE',async d=>{const ref=db.collection('users').doc(id('ownerA'));const s=await openStream();try{await s.ready();await ref.update({status:'blocked'});await message('afterBlocked');await s.closed();assert(!s.ids().includes(id('afterBlocked')));d.events=s.events;const r=await fetch(req(eventsUrl()));d.status=r.status;assert.equal(r.status,403);}finally{await s.stop();await ref.update({status:'active'});}}));

test('S07 personal channel transfer rechecks current authority',{timeout:90000},()=>evidence('S07','REAL_NEXT_HTTP_SSE',async d=>{const ref=db.collection('tenant_channels').doc(id('channel'));const s=await openStream('personal','A','agent');try{await s.ready();assert(s.ids().includes(id('personalGood')));await ref.update({ownerUserId:id('ownerA')});await message('afterTransfer','A','personal');await s.closed();assert(!s.ids().includes(id('afterTransfer')));const r=await fetch(req(eventsUrl('personal'),'agent'));assert.equal(r.status,403);d.events=s.events;d.status=r.status;}finally{await s.stop();await ref.update({ownerUserId:id('agent')});}}));

test('S08 chat tenant transfer closes old tenant stream',{timeout:90000},()=>evidence('S08','REAL_NEXT_HTTP_SSE',async d=>{const ref=db.collection('chats').doc(id('chatA'));const s=await openStream();try{await s.ready();await ref.update({tenantId:id('B'),lastMessageTime:Timestamp.now()});await s.closed();const r=await fetch(req(eventsUrl()));assert.equal(r.status,403);d.events=s.events;d.status=r.status;}finally{await s.stop();await ref.update({tenantId:id('A')});}}));

test('S09 missing/invalid token and chat/tenant mismatch denied',{timeout:90000},()=>evidence('S09','HTTP_AND_DIRECT_HANDLER',async d=>{const cases=[{url:eventsUrl(),role:'',want:401},{url:eventsUrl(),role:'invalid',want:401},{url:eventsUrl(),role:'ownerB',want:403},{url:eventsUrl('absent'),role:'ownerA',want:403},{url:eventsUrl('chatB'),role:'ownerA',want:403}];const results=[];for(const c of cases){const r=await fetch(req(c.url,c.role));results.push({url:c.url,role:c.role,status:r.status,body:await r.json()});assert.equal(r.status,c.want);}const direct=await streamHandler(req(eventsUrl('chatB')),{params:Promise.resolve({tenantId:id('A')})});assert.equal(direct.status,403);d.responses=results;d.directStatus=direct.status;}));

test('S10 second tenant remains independent',{timeout:90000},()=>evidence('S10','REAL_NEXT_HTTP_SSE',async d=>{const s=await openStream('chatB','B','ownerB');try{await s.ready();assert.deepEqual(s.ids(),[id('goodB')]);await message('foreignToB','A','chatB');await message('liveB','B','chatB',{createdAt:Timestamp.now()});await until(()=>s.ids().includes(id('liveB')),'tenant B live');assert(!s.ids().includes(id('foreignToB')));assert(!s.events.some(e=>e.kind==='closed'));d.events=s.events;}finally{await s.stop();}}));

test('A01 global admin selects either tenant; contradictory records omitted',{timeout:90000},()=>evidence('A01','DIRECT_HANDLER_AND_REAL_HTTP',async d=>{const out=[];for(const tenant of ['A','B']){const chatId=id('chat'+tenant),url='/api/admin/chats/'+chatId+'/messages';const direct=await adminHistory(req(url,'admin'),{params:Promise.resolve({chatId})});const r=await fetch(req(url,'admin'));const b=await r.json(),bd=await direct.json();assert.equal(r.status,200);assert.equal(direct.status,200);assert.deepEqual(b,bd);assert(b.items.length>0);assert(b.items.every((m:{tenantId:string,chatId:string})=>m.tenantId===id(tenant)&&m.chatId===chatId));assert.deepEqual(b.items.find((m:{id:string})=>m.id===id('good'+tenant)).reactions,{ok:['fictitious-user']});out.push({tenant,status:r.status,body:b});}d.responses=out;}));

test('A02 agency agent ownership and client/admin separation preserved',{timeout:90000},()=>evidence('A02','REAL_NEXT_HTTP',async d=>{const url='/api/admin/chats/'+id('chatA')+'/messages',r=await fetch(req(url,'agencyAgent'));assert.equal(r.status,200);const ref=db.collection('chats').doc(id('chatA'));await ref.update({ownerId:id('admin')});try{const denied=await fetch(req(url,'agencyAgent'));assert.equal(denied.status,403);const client=await fetch(req(url));assert.equal(client.status,403);const absent=await fetch(req('/api/admin/chats/'+id('absent')+'/messages','admin'));assert.equal(absent.status,404);d.statuses={owner:r.status,nonowner:denied.status,client:client.status,absent:absent.status};}finally{await ref.update({ownerId:id('agencyAgent')});}}));

test('R01 public and authenticated histories omit contradictory legacy records',{timeout:90000},()=>evidence('R01','DIRECT_HANDLER_AND_REAL_HTTP',async d=>{const chatId=id('chatA'),pub='/api/public/chats/'+chatId+'/messages?token='+publicToken;const directPub=await publicHistory(new Request(base+pub),{params:Promise.resolve({chatId})});const directAuth=await historyHandler(req(historyUrl()),{params:Promise.resolve({tenantId:id('A'),chatId})});const httpPub=await fetch(base+pub),httpAuth=await fetch(req(historyUrl()));const responses=[];for(const r of [directPub,directAuth,httpPub,httpAuth]){assert.equal(r.status,200);const b=await r.json();assert(b.items.length>0);await assertScopedItems(b.items);assert.equal(b.chatId,chatId);assert(!JSON.stringify(b).includes('FOREIGN SENTINEL'));responses.push({status:r.status,body:b});}d.responses=responses;}));

test('R02 explicit IDs fail closed for foreign tenant/chat, mixed selection',{timeout:90000},()=>evidence('R02','REAL_NEXT_HTTP',async d=>{await message('sameTenantWrongChat','A','personal');const responses=[];for(const ids of [[id('foreign0')],[id('sameTenantWrongChat')],[id('goodA'),id('foreign0')]]){const r=await fetch(req(historyUrl('chatA','A','?'+ids.map(i=>'id='+i).join('&'))));const b=await r.json();assert.equal(r.status,403);assert(!b.items);responses.push({ids,status:r.status,body:b});}const good=await fetch(req(historyUrl('chatA','A','?id='+id('goodA'))));const b=await good.json();assert.equal(good.status,200);assert.deepEqual(b.items.map((m:{id:string})=>m.id),[id('goodA')]);d.responses=responses;d.positive={status:good.status,body:b};}));

test('R03 distinct-time older/newer pagination and tenant scope',{timeout:90000},()=>evidence('R03','REAL_NEXT_HTTP',async d=>{const chatId=id('paged');await db.collection('chats').doc(chatId).set({tenantId:id('A'),assignedTo:id('agent'),lastMessageTime:Timestamp.now()});const batch=db.batch(),expected:string[]=[];for(let n=0;n<61;n++){const mid=id('page'+String(n).padStart(3,'0'));expected.push(mid);batch.set(db.collection('messages').doc(mid),{tenantId:id('A'),chatId,sender:'client',type:'text',text:'FICTITIOUS PAGE '+n,createdAt:Timestamp.fromMillis(1793020000000+n*1000)});batch.set(db.collection('messages').doc(mid+'_foreign'),{tenantId:id('B'),chatId,text:'FICTITIOUS FOREIGN PAGE',createdAt:Timestamp.fromMillis(1793020000005+n*1000)});}await batch.commit();const seen:string[]=[],pages:unknown[]=[];let cursor:string|null=null;for(let n=0;n<5;n++){const r=await fetch(req(historyUrl('paged','A','?limit=25'+(cursor?'&direction=older&cursor='+encodeURIComponent(cursor):''))));const b=await r.json();assert.equal(r.status,200);assert.equal(b.tenantId,id('A'));await assertScopedItems(b.items,'A','paged');seen.push(...b.items.map((m:{id:string})=>m.id));pages.push(b);if(!b.hasMore)break;assert(b.nextCursor!==cursor);cursor=b.nextCursor;}assert.deepEqual([...seen].sort(),[...expected].sort());assert.equal(new Set(seen).size,61);const first=pages[0] as {oldestCursor:string};const r=await fetch(req(historyUrl('paged','A','?limit=25&direction=newer&cursor='+encodeURIComponent(first.oldestCursor))));const b=await r.json();assert.equal(r.status,200);assert.equal(b.items.length,24);assert.equal(b.tenantId,id('A'));await assertScopedItems(b.items,'A','paged');d.pages=pages;d.newer=b;d.limitation='Distinct millisecond timestamps only. F09 equal/sub-millisecond cursor remains OPEN.';}));

test('S11 oldest window on reconnect and bounded event frames',{timeout:90000},()=>evidence('S11','REAL_NEXT_HTTP_SSE',async d=>{const s=await openStream('paged','A','ownerA',true,'&oldestMs=1793020030000');try{await s.ready();assert.equal(s.ids().length,31);assert.equal(new Set(s.ids()).size,31);assert(s.ids().every(i=>!i.endsWith('_foreign')));assert(s.events.every(e=>e.kind!=='messages'||e.ids.length<=100));d.events=s.events;}finally{await s.stop();}}));

test('S12 delete and update invalidations retain identity without duplicate IDs per batch',{timeout:90000},()=>evidence('S12','REAL_NEXT_HTTP_SSE',async d=>{await message('deletable');const s=await openStream();try{await s.ready();const start=s.events.length;await db.collection('messages').doc(id('deletable')).delete();await until(()=>s.events.slice(start).some(e=>e.kind==='messages'&&e.ids.includes(id('deletable'))),'delete invalidation');await db.collection('messages').doc(id('goodA')).update({text:'FICTITIOUS updated legitimate'});await until(()=>s.events.slice(start).some(e=>e.kind==='messages'&&e.ids.includes(id('goodA'))),'update invalidation');assert(s.events.every(e=>e.kind!=='messages'||new Set(e.ids).size===e.ids.length));assert(!s.events.some(e=>e.kind==='closed'));d.events=s.events.slice(start);}finally{await s.stop();}}));

test('Q01 original queue preserves IDs across fictitious 503 then HTTP recovery',{timeout:90000},()=>evidence('Q01','ORIGINAL_QUEUE_FAKE_503_THEN_REAL_HTTP',async d=>{let attempts=0,failures=0;const received:string[]=[];const batches:string[][]=[];const q=createInboxLiveQueue({delayMs:1,messages:async ids=>{attempts++;batches.push(ids);const r=attempts===1?Response.json({error:'FICTITIOUS 503 transport'},{status:503}):await fetch(req(historyUrl('chatA','A','?'+ids.map(i=>'id='+i).join('&'))));if(!r.ok)throw Error('HTTP '+r.status);const b=await r.json();await assertScopedItems(b.items);received.push(...b.items.map((m:{id:string})=>m.id));},chats:async()=>{},failed:()=>{failures++;}});try{q.messages([id('goodA')]);await until(()=>failures===1,'fictitious 503 observed');await until(()=>received.includes(id('goodA')),'retry preserves message identity');assert.equal(attempts,2);assert.equal(failures,1);assert.deepEqual(batches,[[id('goodA')],[id('goodA')]]);assert.deepEqual(received,[id('goodA')]);d.result={attempts,failures,batches,received,limitation:'503 is a local transport fixture; recovery reads original GET over real Next HTTP, not browser/provider outage'};}finally{q.stop();}}));
