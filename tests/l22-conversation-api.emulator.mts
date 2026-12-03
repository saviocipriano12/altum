import assert from "node:assert/strict";
import {before,after,test} from "node:test";
import {appendFile} from "node:fs/promises";
import {Timestamp} from "firebase-admin/firestore";
assert.equal(process.env.FIREBASE_PROJECT_ID,"demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:9099");
const {adminDb:db,adminAuth}=await import("../app/lib/server/firebase-admin");
const {GET:messages}=await import("../app/api/tenant/[tenantId]/chats/[chatId]/messages/route");
const {GET:chats}=await import("../app/api/tenant/[tenantId]/chats/route");
const {encodeConversationCursor}=await import("../lib/server/conversation-pagination");
const {mergeMessageRevision}=await import("../lib/inbox-message-revision");
const {allTenantModules}=await import("../lib/tenant-entitlements");
const run=process.env.L22_RUN_ID||"local";assert(/^[a-zA-Z0-9_-]{1,30}$/.test(run));let sequence=0;
type Mode="same-ms"|"micro"|"mixed";
type Item={id:string;revision?:string;createdAt?:unknown;text?:string};
type Page={items:Item[];hasMore:boolean;nextCursor:string|null;oldestCursor:string|null;newestCursor:string|null;missingIds?:string[]};
async function fixture(mode:Mode,count=67){
 const prefix="l22_"+run+"_"+ ++sequence,tenantId=prefix+"_A",foreign=prefix+"_B",chatId=prefix+"_chat",uid=prefix+"_owner",seconds=1760000000;
 const email=uid+"@l22.invalid",password="Fictitious-L22-only";await adminAuth.createUser({uid,email,password});
 const login=await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})});assert.equal(login.status,200);const token=(await login.json()).idToken as string;
 await db.collection("users").doc(uid).set({role:"client_owner",status:"active",name:"Fictitious L22"});
 await db.collection("tenant_users").doc(tenantId+"_"+uid).set({tenantId,userId:uid,role:"client_owner",status:"active"});
 await db.collection("tenants").doc(tenantId).set({status:"active",billingStatus:"active"});
 await db.collection("tenant_entitlements").doc(tenantId).set({tenantId,mode:"custom",modules:allTenantModules(true),limits:{}});
 await db.collection("chats").doc(chatId).set({tenantId,channel:"site_chat",assignedTo:uid,contactName:"Fictitious L22",lastMessageTime:new Timestamp(seconds,123000000)});
 const rows=Array.from({length:count},(_,i)=>({id:prefix+"_m_"+String((i*31)%count).padStart(3,"0"),seconds,nanoseconds:mode==="same-ms"?123000000:mode==="micro"?123000000+i*1000:120000000+Math.floor(i/4)*1000000+(i%4)*1000}));
 const batch=db.batch();for(const row of rows)batch.set(db.collection("messages").doc(row.id),{tenantId,chatId,sender:"client",text:"Fictitious "+row.id,type:"text",createdAt:new Timestamp(row.seconds,row.nanoseconds)});await batch.commit();
 rows.sort((a,b)=>a.seconds-b.seconds||a.nanoseconds-b.nanoseconds||Buffer.compare(Buffer.from(a.id),Buffer.from(b.id)));
 return{prefix,tenantId,foreign,chatId,uid,token,rows,seconds};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function state(f:Fixture){const out:Record<string,unknown>={};for(const name of["messages","chats","jobs","crm_observation_jobs"]){const snap=await db.collection(name).where("tenantId","==",f.tenantId).get();out[name]=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id));}return JSON.parse(JSON.stringify(out));}
async function evidence(name:string,f:Fixture,fn:(detail:Record<string,unknown>)=>Promise<void>){const before=await state(f),detail:Record<string,unknown>={};let error:string|null=null;try{await fn(detail);}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+"/lab/l22-api.jsonl",JSON.stringify({name,run,tenantId:f.tenantId,before,detail,after:await state(f),pass:!error,error})+"\n");}}
async function page(f:Fixture,query:string){const res=await messages(new Request("http://127.0.0.1/l22?limit=25"+query,{headers:{authorization:"Bearer "+f.token}}),{params:Promise.resolve({tenantId:f.tenantId,chatId:f.chatId})});const body=await res.json();assert.equal(res.status,200,JSON.stringify(body));return body as Page;}
before(async()=>{assert.equal((await fetch("http://127.0.0.1:9099/emulator/v1/projects/demo-altum-qa-lab/config")).status,200);});
for(const mode of["same-ms","micro","mixed"]as const)for(const direction of["older","newer"]as const)test("L22 API complete "+direction+" traversal "+mode,async()=>{
 const f=await fixture(mode);await evidence(direction+"-"+mode,f,async d=>{
  let cursor=direction==="newer"?encodeConversationCursor((f.seconds-1)*1000,"before_first"):null;
  const ids:string[]=[],pages:Page[]=[],before=await state(f);let terminal=false;
  for(let n=0;n<8;n++){
   const p=await page(f,cursor?"&direction="+direction+"&cursor="+encodeURIComponent(cursor):"");pages.push(p);d.pages=pages;
   const pageIds=p.items.map(m=>m.id),expectedPage=[...pageIds].sort((a,b)=>f.rows.findIndex(r=>r.id===a)-f.rows.findIndex(r=>r.id===b));assert.deepEqual(pageIds,expectedPage,"each response uses complete chronological ordering");
   assert(pageIds.every(id=>!ids.includes(id)),"no repeated page boundary");ids.push(...pageIds);
   if(!p.hasMore){terminal=true;break;}assert(p.nextCursor&&p.nextCursor!==cursor,"cursor must progress");cursor=p.nextCursor;
  }
  assert(terminal,"history must terminate");assert.equal(ids.length,f.rows.length);assert.deepEqual([...ids].sort(),f.rows.map(r=>r.id).sort());assert.deepEqual(await state(f),before);
 });
});
test("L22 newest cursor preserves exact microsecond boundary and empty poll",async()=>{const f=await fixture("micro");await evidence("precise-empty-poll",f,async d=>{const initial=await page(f,"");const decoded=JSON.parse(Buffer.from(initial.newestCursor!,"base64url").toString());const last=f.rows.at(-1)!;d.cursor=decoded;assert.equal(decoded.version,2);assert.equal(decoded.seconds,last.seconds);assert.equal(decoded.nanoseconds,last.nanoseconds);const next=await page(f,"&direction=newer&cursor="+encodeURIComponent(initial.newestCursor!));d.next=next;assert.equal(next.items.length,0);assert.equal(next.hasMore,false);assert.equal(next.newestCursor,initial.newestCursor);});});
test("L22 v1 cursor resolves matching scoped document precision",async()=>{const f=await fixture("micro");await evidence("legacy-v1-anchor",f,async d=>{const pivot=f.rows[30],v1=encodeConversationCursor(f.seconds*1000+123,pivot.id)!;const p=await page(f,"&direction=newer&cursor="+encodeURIComponent(v1));d.page=p;assert.deepEqual(p.items.map(i=>i.id),f.rows.slice(31,56).map(r=>r.id));});});
test("L22 v1 cursor remains usable after its document was deleted",async()=>{const f=await fixture("same-ms");await evidence("legacy-v1-deleted",f,async d=>{const pivot=f.rows[30];await db.collection("messages").doc(pivot.id).delete();const p=await page(f,"&direction=newer&cursor="+encodeURIComponent(encodeConversationCursor(f.seconds*1000+123,pivot.id)!));d.page=p;assert.deepEqual(p.items.map(i=>i.id),f.rows.slice(31,56).map(r=>r.id));});});
test("L22 forged legacy anchor from foreign tenant cannot influence scoped timestamp",async()=>{const f=await fixture("micro");await evidence("foreign-v1-anchor",f,async d=>{const id=f.prefix+"_foreign";await db.collection("messages").doc(id).set({tenantId:f.foreign,chatId:f.chatId,createdAt:new Timestamp(f.seconds,123900000),text:"Never disclose"});const p=await page(f,"&direction=newer&cursor="+encodeURIComponent(encodeConversationCursor(f.seconds*1000+123,id)!));d.page=p;assert.deepEqual(p.items.map(i=>i.id),f.rows.slice(0,25).map(r=>r.id));assert(p.items.every(i=>i.text!=="Never disclose"));});});
test("L22 by-ID revisions preserve newer state and cross-tenant denial",async()=>{const f=await fixture("micro");await evidence("revision-and-isolation",f,async d=>{const target=f.rows[0].id;const one=await page(f,"&id="+target);await db.collection("messages").doc(target).update({text:"Updated fictitious"});const two=await page(f,"&id="+target);assert(two.items[0].revision!>one.items[0].revision!);assert.equal(mergeMessageRevision(two.items[0],one.items[0]).text,"Updated fictitious");const foreign=f.prefix+"_cross";await db.collection("messages").doc(foreign).set({tenantId:f.foreign,chatId:f.chatId,text:"Not allowed",createdAt:new Timestamp(f.seconds,123000000)});const r=await messages(new Request("http://127.0.0.1/?id="+foreign,{headers:{authorization:"Bearer "+f.token}}),{params:Promise.resolve({tenantId:f.tenantId,chatId:f.chatId})});d.status=r.status;assert.equal(r.status,403);const missing=await page(f,"&id="+f.prefix+"_missing");assert.deepEqual(missing.missingIds,[f.prefix+"_missing"]);});});
test("L22 invalid cursor, missing identity and revoked membership leave state intact",async()=>{const f=await fixture("micro");await evidence("negative-authority",f,async d=>{const before=await state(f);const ctx={params:Promise.resolve({tenantId:f.tenantId,chatId:f.chatId})};const invalid=await messages(new Request("http://127.0.0.1/?cursor=invalid",{headers:{authorization:"Bearer "+f.token}}),ctx);assert.equal(invalid.status,400);const missing=await messages(new Request("http://127.0.0.1/"),ctx);assert.equal(missing.status,401);await db.collection("tenant_users").doc(f.tenantId+"_"+f.uid).update({status:"blocked"});const denied=await messages(new Request("http://127.0.0.1/",{headers:{authorization:"Bearer "+f.token}}),ctx);d.status=[invalid.status,missing.status,denied.status];assert.equal(denied.status,403);assert.deepEqual(await state(f),before);});});
test("L22 actual compact chat API traverses microsecond rows once",async()=>{const f=await fixture("micro",0);await evidence("chat-list-micro",f,async d=>{await db.collection("chats").doc(f.chatId).delete();const expected:string[]=[],batch=db.batch();for(let i=0;i<63;i++){const id=f.prefix+"_c_"+String((i*31)%67).padStart(3,"0");expected.push(id);batch.set(db.collection("chats").doc(id),{tenantId:f.tenantId,channel:"site_chat",assignedTo:f.uid,contactName:"Fictitious chat",lastMessageTime:new Timestamp(f.seconds,123000000+i*1000)});}await batch.commit();let cursor:string|null=null;const ids:string[]=[],pages:unknown[]=[];for(let n=0;n<6;n++){const p=new URLSearchParams({view:"compact",limit:"25"});if(cursor)p.set("cursor",cursor);const res=await chats(new Request("http://127.0.0.1/?"+p,{headers:{authorization:"Bearer "+f.token}}),{params:Promise.resolve({tenantId:f.tenantId})});const body=await res.json();pages.push(body);d.pages=pages;assert.equal(res.status,200);const incoming=body.items.map((m:Item)=>m.id)as string[];assert(incoming.every(id=>!ids.includes(id)));ids.push(...incoming);if(!body.hasMore)break;assert(body.nextCursor&&body.nextCursor!==cursor);cursor=body.nextCursor;}assert.deepEqual(ids,expected.reverse());});});
after(async()=>{await db.terminate();});
