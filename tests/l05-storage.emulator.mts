import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import { adminAuth, adminDb } from '../app/lib/server/firebase-admin';

assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');
assert.equal(process.env.FIREBASE_STORAGE_EMULATOR_HOST,'127.0.0.1:9199');
const tenant='l5s_A', project='demo-altum-qa-lab', bucket=project+'.appspot.com', root='http://127.0.0.1:9199/v0/b/'+bucket+'/o', tokens:Record<string,string>={};
const uid=(key:string)=>'l5s_'+key;
const roles:Record<string,string>={owner:'client_owner',admin:'client_admin',seller:'client_agent',viewer:'client_viewer',agency:'agency_admin',missing:'client_owner'};
let sequence=0;
async function upload(key:string,label:string,t=tenant,prefix='chat-media',fileOwner=uid(key)){
  const name=prefix==='chat-media'?`${prefix}/${t}/l5s_chat/${fileOwner}/${label}.txt`:prefix==='meeting-media'?`${prefix}/${t}/${fileOwner}/${label}.webm`:`chats/l5s_internal/${label}.webm`;
  const boundary='l05_fictitious_boundary',type=prefix==='chat-media'?'text/plain':'audio/webm';
  const metadata={name,contentType:type,metadata:{tenantId:t,chatId:'l5s_chat',uploadedBy:uid(key)}};
  const body=`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\nFictitious L05 bytes\r\n--${boundary}--\r\n`;
  const r=await fetch(root+'?uploadType=multipart&name='+encodeURIComponent(name),{method:'POST',headers:{authorization:'Bearer '+tokens[key],'content-type':'multipart/related; boundary='+boundary,'x-goog-upload-protocol':'multipart'},body});
  return {name,status:r.status,body:await r.text()};
}
async function objects(){const r=await fetch(root,{headers:{authorization:'Bearer owner'}});assert.equal(r.status,200);const body=await r.json();return (body.items||[]).map((x:{name:string,size:string})=>({name:x.name,size:x.size})).sort((a:{name:string},b:{name:string})=>a.name.localeCompare(b.name));}
async function read(key:string,name:string){const r=await fetch(root+'/'+encodeURIComponent(name)+'?alt=media',{headers:{authorization:'Bearer '+tokens[key]}});return {status:r.status,body:await r.text()};}
async function record(id:string,fn:(detail:Record<string,unknown>)=>Promise<void>,deny=false){
 const before=await objects(),detail:Record<string,unknown>={};let error:string|null=null;
 try{await fn(detail);if(deny)assert.deepEqual(await objects(),before,'Rejected storage operation must not persist bytes');}
 catch(e){error=String(e);throw e;}
 finally{await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/l05-storage.jsonl',JSON.stringify({id,before,after:await objects(),detail,error,pass:!error})+'\n');}
}
before(async()=>{
 const deadline=Date.now()+45000;let ready=false;
 while(Date.now()<deadline){try{ready=(await fetch(root,{headers:{authorization:'Bearer owner'}})).status===200;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,200));}assert(ready,'Storage emulator ready');
 for(const [key,role] of Object.entries(roles)){
  try{await adminAuth.createUser({uid:uid(key),email:key+'@l05-storage.invalid',password:'Fictitious-L05-only'});}catch(e){assert.equal((e as {code?:string}).code,'auth/uid-already-exists');}
  const login=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:key+'@l05-storage.invalid',password:'Fictitious-L05-only',returnSecureToken:true})});assert.equal(login.status,200);tokens[key]=(await login.json()).idToken;
  if(key!=='missing')await adminDb.collection('users').doc(uid(key)).set({role,status:'active'});
  await adminDb.collection('tenant_users').doc(tenant+'_'+uid(key)).set({tenantId:tenant,userId:uid(key),role,status:'active'});
 }
});
after(async()=>{await adminDb.terminate();});
for(const key of ['owner','admin','seller'])test('active own upload and bytes '+key,()=>record('positive-'+key,async detail=>{
 const r=await upload(key,'positive-'+(++sequence));detail.upload=r;assert.equal(r.status,200);const result=await read(key,r.name);detail.read=result;assert.equal(result.status,200);assert.equal(result.body,'Fictitious L05 bytes');
}));
test('same issued token denied upload and preexisting read after global block',async()=>{
 const existing=await upload('owner','before-block-'+(++sequence));assert.equal(existing.status,200);const user=adminDb.collection('users').doc(uid('owner')),member=adminDb.collection('tenant_users').doc(tenant+'_'+uid('owner')),membership=(await member.get()).data();
 await user.update({status:'blocked'});
 try{await record('blocked-global',async detail=>{const r=await upload('owner','blocked-'+(++sequence));detail.upload=r;assert.equal(r.status,403);const result=await read('owner',existing.name);detail.read=result;assert.equal(result.status,403);assert.deepEqual((await member.get()).data(),membership);},true);}
 finally{await user.update({status:'active'});}
 await record('restored-global',async()=>{assert.equal((await read('owner',existing.name)).status,200);});
});
test('membership block still denies active global user',async()=>{
 const ref=adminDb.collection('tenant_users').doc(tenant+'_'+uid('seller'));await ref.update({status:'blocked'});
 try{await record('blocked-membership',async detail=>{const r=await upload('seller','membership-'+(++sequence));detail.upload=r;assert.equal(r.status,403);},true);}finally{await ref.update({status:'active'});}
});
for(const [key,t,owner] of [['seller','l5s_B',uid('seller')],['seller',tenant,uid('owner')],['viewer',tenant,uid('viewer')],['missing',tenant,uid('missing')]])test('negative tenant owner role or missing profile '+key+' '+t+' '+owner,()=>record('negative-'+key+'-'+t+'-'+owner,async detail=>{const r=await upload(key,'negative-'+(++sequence),t,'chat-media',owner);detail.upload=r;assert.equal(r.status,403);},true));
test('meeting upload active and global blocked',async()=>{
 assert.equal((await upload('seller','meeting-active-'+(++sequence),tenant,'meeting-media')).status,200);const ref=adminDb.collection('users').doc(uid('seller'));await ref.update({status:'blocked'});
 try{await record('meeting-blocked',async()=>{assert.equal((await upload('seller','meeting-blocked-'+(++sequence),tenant,'meeting-media')).status,403);},true);}finally{await ref.update({status:'active'});}
});
test('agency internal media preserves active role and block',async()=>{
 assert.equal((await upload('agency','agency-active-'+(++sequence),tenant,'chats')).status,200);const ref=adminDb.collection('users').doc(uid('agency'));await ref.update({status:'blocked'});
 try{await record('agency-blocked',async()=>{assert.equal((await upload('agency','agency-blocked-'+(++sequence),tenant,'chats')).status,403);},true);}finally{await ref.update({status:'active'});}
});
