import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {initializeTestEnvironment,type RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,setDoc,updateDoc,deleteDoc,getDoc,Timestamp} from 'firebase/firestore';
const root=process.env.L01_ROOT!,run=process.env.L01_RUN_ID!;
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
let env:RulesTestEnvironment;
const U={ownerA:'lr_ownerA',adminA:'lr_adminA',agentA:'lr_agentA',viewerA:'lr_viewerA',ownerB:'lr_ownerB',agency:'lr_agency',blocked:'lr_blocked'};
const proposal=(tenantId='lr_A',leadId='lr_leadA',ownerId=U.ownerA)=>({tenantId,leadId,ownerId,titulo:'Fictitious proposal',status:'Rascunho'});
const message=(extra:Record<string,unknown>={})=>({tenantId:'lr_A',chatId:'lr_chatA',leadId:'lr_leadA',sender:'agent',type:'text',text:'Fictitious operator text',status:'draft',createdAt:Timestamp.fromMillis(1793000000000),...extra});
const db=(key:keyof typeof U)=>env.authenticatedContext(U[key]).firestore();
async function state(paths:string[]){return env.withSecurityRulesDisabled(async c=>Object.fromEntries(await Promise.all(paths.map(async p=>{const s=await getDoc(doc(c.firestore(),p));return[p,s.exists()?s.data():null]}))));}
function action(id:string,finding:string,paths:string[],expectedAllowed:boolean,fn:()=>Promise<unknown>){test(id,async()=>{const before=await state(paths);let allowed=true,error:string|null=null;
 try{await fn()}catch(e){allowed=false;error=String((e as {code?:unknown}).code||e)}
 const after=await state(paths);const result={id,finding,run,expectedAllowed,allowed,error,before,after,pass:allowed===expectedAllowed&& (expectedAllowed||JSON.stringify(before)===JSON.stringify(after))};
 await fs.appendFile(path.join(root,'lab',run+'.evidence.jsonl'),JSON.stringify(result)+'\n');
 assert.equal(allowed,expectedAllowed,id);if(!expectedAllowed)assert.deepEqual(after,before,'Denied operation persisted changes');
});}
before(async()=>{env=await initializeTestEnvironment({projectId:'demo-altum-qa-lab',firestore:{host:'127.0.0.1',port:8080,rules:await fs.readFile(process.env.L01_RULES_FILE!,'utf8')}});
 await env.clearFirestore();
 await env.withSecurityRulesDisabled(async c=>{const d=c.firestore();const writes:Promise<unknown>[]=[];
 const roles={ownerA:'client_owner',adminA:'client_admin',agentA:'client_agent',viewerA:'client_viewer',ownerB:'client_owner',agency:'agency_admin',blocked:'client_owner'};
 for(const [key,uid] of Object.entries(U)){writes.push(setDoc(doc(d,'users',uid),{role:roles[key as keyof typeof roles],status:key==='blocked'?'blocked':'active'}));if(key!=='agency'){
  const tenantId=key==='ownerB'?'lr_B':'lr_A';writes.push(setDoc(doc(d,'tenant_users',tenantId+'_'+uid),{tenantId,userId:uid,role:roles[key as keyof typeof roles],status:'active'}));}}
 for(const suffix of ['A','B']){const tenantId='lr_'+suffix;writes.push(setDoc(doc(d,'tenants',tenantId),{name:'Fictitious '+suffix,status:'active'}),setDoc(doc(d,'leads','lr_lead'+suffix),{tenantId,assignedTo:suffix==='A'?U.agentA:U.ownerB}),setDoc(doc(d,'chats','lr_chat'+suffix),{tenantId,leadId:'lr_lead'+suffix,assignedTo:suffix==='A'?U.agentA:U.ownerB}));}
 writes.push(setDoc(doc(d,'orcamentos','lr_foreign_owner'),proposal('lr_B','lr_leadB',U.ownerA)),setDoc(doc(d,'orcamentos','lr_existing'),proposal()),setDoc(doc(d,'messages','lr_existing'),message()),setDoc(doc(d,'messages','lr_legacy_cross'),message({chatId:'lr_chatB'})));
 await Promise.all(writes);
 });
});
after(async()=>{await env.cleanup()});
for(const role of ['ownerA','adminA','agentA','agency'] as const){const id='lr_proposal_'+role;action('P01-'+role,'A2A-02',['orcamentos/'+id],true,()=>setDoc(doc(db(role),'orcamentos',id),proposal()));}
for(const [from,to,lead] of [['ownerA','lr_B','lr_leadB'],['ownerB','lr_A','lr_leadA']] as const){const id='lr_cross_'+from;action('P02-'+from,'A2A-02',['orcamentos/'+id],false,()=>setDoc(doc(db(from),'orcamentos',id),proposal(to,lead,U[from])));}
action('P03-cross-lead','A2A-02',['orcamentos/lr_bad_lead'],false,()=>setDoc(doc(db('ownerA'),'orcamentos','lr_bad_lead'),proposal('lr_A','lr_leadB')));
action('P04-missing-lead','A2A-02',['orcamentos/lr_no_lead'],false,()=>setDoc(doc(db('ownerA'),'orcamentos','lr_no_lead'),proposal('lr_A','missing')));
action('P05-foreign-update-ownerId','A2A-02',['orcamentos/lr_foreign_owner'],false,()=>updateDoc(doc(db('ownerA'),'orcamentos','lr_foreign_owner'),{titulo:'unauthorized'}));
action('P06-foreign-delete-ownerId','A2A-02',['orcamentos/lr_foreign_owner'],false,()=>deleteDoc(doc(db('ownerA'),'orcamentos','lr_foreign_owner')));
action('P07-foreign-read-ownerId','A2A-02',[],false,()=>getDoc(doc(db('ownerA'),'orcamentos','lr_foreign_owner')));
action('P08-own-update','A2A-02',['orcamentos/lr_existing'],true,()=>updateDoc(doc(db('ownerA'),'orcamentos','lr_existing'),{titulo:'Legitimate update'}));
action('P09-tenant-rebind','A2A-02',['orcamentos/lr_existing'],false,()=>updateDoc(doc(db('ownerA'),'orcamentos','lr_existing'),{tenantId:'lr_B',leadId:'lr_leadB'}));
action('P10-lead-rebind','A2A-02',['orcamentos/lr_existing'],false,()=>updateDoc(doc(db('ownerA'),'orcamentos','lr_existing'),{leadId:'lr_leadB'}));
action('P11-owner-change','A2A-02',['orcamentos/lr_existing'],false,()=>updateDoc(doc(db('ownerA'),'orcamentos','lr_existing'),{ownerId:U.ownerB}));
action('P12-blocked','A2A-02',['orcamentos/lr_blocked'],false,()=>setDoc(doc(db('blocked'),'orcamentos','lr_blocked'),proposal()));
for(const role of ['ownerA','adminA','agency'] as const){const id='lr_message_'+role;action('M01-'+role,'A2A-13',['messages/'+id],true,()=>setDoc(doc(db(role),'messages',id),message({senderId:U[role]})));}
const denied:Record<string,Record<string,unknown>>={cross_chat:{chatId:'lr_chatB'},cross_tenant:{tenantId:'lr_B',chatId:'lr_chatB',leadId:'lr_leadB'},wrong_tenant:{tenantId:'lr_B'},missing_chat:{chatId:'missing'},wrong_lead:{leadId:'lr_leadB'},wrong_sender:{sender:'client'},foreign_sender_id:{senderId:U.ownerB},provider_receipt:{externalMessageId:'fake-receipt'},invalid_type:{type:'unexpected'},media_sdk:{type:'image'},invalid_text:{text:{value:'not string'}},invalid_timestamp:{createdAt:123}};
for(const [key,patch] of Object.entries(denied)){const id='lr_invalid_'+key;action('M02-'+key,'A2A-13',['messages/'+id],false,()=>setDoc(doc(db('ownerA'),'messages',id),message(patch)));}
action('M03-note','A2A-13',['messages/lr_note'],true,()=>setDoc(doc(db('adminA'),'messages','lr_note'),message({type:'internal_note'})));
action('M04-activity','A2A-13',['messages/lr_activity'],true,()=>setDoc(doc(db('ownerA'),'messages','lr_activity'),message({type:'activity'})));
action('M05-operator-update','A2A-13',['messages/lr_existing'],true,()=>updateDoc(doc(db('ownerA'),'messages','lr_existing'),{text:'Updated local text'}));
action('M06-chat-rebind','A2A-13',['messages/lr_existing'],false,()=>updateDoc(doc(db('ownerA'),'messages','lr_existing'),{chatId:'lr_chatB'}));
action('M07-tenant-rebind','A2A-13',['messages/lr_existing'],false,()=>updateDoc(doc(db('ownerA'),'messages','lr_existing'),{tenantId:'lr_B',chatId:'lr_chatB'}));
action('M08-legacy-cross-read','A2A-13',[],false,()=>getDoc(doc(db('ownerB'),'messages','lr_legacy_cross')));
action('M09-agent-read-valid','A2A-13',[],true,()=>getDoc(doc(db('agentA'),'messages','lr_existing')));
action('M10-viewer-write','A2A-13',['messages/lr_viewer_write'],false,()=>setDoc(doc(db('viewerA'),'messages','lr_viewer_write'),message()));
action('M11-delete-local','A2A-13',['messages/lr_note'],true,()=>deleteDoc(doc(db('ownerA'),'messages','lr_note')));
