import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import {initializeTestEnvironment,type RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc,updateDoc,deleteDoc} from 'firebase/firestore';
import {canAccessAssignedCommercialRecord,resolveCommercialAssigneeId} from '../lib/commercial-record-access';
import type {TenantMembership} from '../lib/server/tenant';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const root=process.env.L01_EVIDENCE!;let env:RulesTestEnvironment;
const roles:Record<string,{role:string;capabilities?:unknown}>={current:{role:'client_agent'},old:{role:'client_agent'},other:{role:'client_agent'},viewer:{role:'client_viewer'},owner:{role:'client_owner'},admin:{role:'client_admin'},revoked:{role:'client_agent',capabilities:[]},wide:{role:'client_agent',capabilities:['manage_commercial','view_team_records']},wideRevoked:{role:'client_agent',capabilities:['view_team_records']},customViewer:{role:'client_viewer',capabilities:['manage_commercial']},badCaps:{role:'client_agent',capabilities:42},legacyCaps:{role:'client_agent',capabilities:' EDIT_LEADS, MANAGE_COMMERCIAL '},normalizedCaps:{role:'client_agent',capabilities:[' Manage_Commercial ']},commaList:{role:'client_agent',capabilities:['edit_leads,manage_commercial']},foreign:{role:'client_owner'},agency:{role:'agency_admin'}};
const uid=(k:string)=>'l2r_'+k;
const cases:Record<string,Record<string,unknown>>={canonical:{assignedTo:uid('current'),ownerId:uid('old')},cleared:{assignedTo:null,ownerId:uid('old')},empty:{assignedTo:'',ownerId:uid('old')},invalid:{assignedTo:42,ownerId:uid('old')},legacy:{ownerId:uid('current'),ownerUserId:uid('old')},legacy2:{ownerId:null,ownerUserId:uid('current'),assignedUserId:uid('old')},legacy3:{assignedUserId:uid('current'),responsavelId:uid('old')},legacy4:{responsavelId:uid('current')},badLegacy:{ownerId:42,ownerUserId:uid('old')},whitespace:{assignedTo:' '+uid('old')+' '},revoked:{assignedTo:uid('revoked')},viewer:{assignedTo:uid('viewer')},customViewer:{assignedTo:uid('customViewer')},badCaps:{assignedTo:uid('badCaps')},legacyCaps:{assignedTo:uid('legacyCaps')},normalizedCaps:{assignedTo:uid('normalizedCaps')},commaList:{assignedTo:uid('commaList')}};
const budget=(lead='canonical',extra={})=>({tenantId:'l2r_A',leadId:'l2r_'+lead,ownerId:uid('owner'),titulo:'Fictitious draft',status:'Rascunho',...extra});
const db=(role:string)=>env.authenticatedContext(uid(role)).firestore();
async function state(){return env.withSecurityRulesDisabled(async c=>{const out:Record<string,unknown>={};for(const p of ['orcamentos/l2r_canonical','orcamentos/l2r_orphan',...Object.keys(cases).map(k=>'orcamentos/l2r_'+k),...Object.keys(cases).map(k=>'leads/l2r_'+k),...Object.keys(roles).map(k=>'orcamentos/l2r_new_'+k)]){const s=await getDoc(doc(c.firestore(),p));out[p]=s.exists()?s.data():null;}return out;});}
function check(id:string,role:string,allowed:boolean,fn:()=>Promise<unknown>){test(id,async()=>{const before=await state();let error:null|string=null;try{await fn();}catch(e){error=String((e as {code?:unknown}).code||e);}const after=await state();const pass=allowed?!error:error==='permission-denied'&&JSON.stringify(before)===JSON.stringify(after);await fs.appendFile(root+'/lab/l02-rules.jsonl',JSON.stringify({id,role,expectedAllowed:allowed,error,before,after,pass})+'\n');assert.equal(pass,true,id+' '+error);});}
before(async()=>{env=await initializeTestEnvironment({projectId:'demo-altum-qa-lab',firestore:{host:'127.0.0.1',port:8080,rules:await fs.readFile(process.env.L01_RULES_FILE!,'utf8')}});await env.clearFirestore();await env.withSecurityRulesDisabled(async c=>{const d=c.firestore();for(const [key,r]of Object.entries(roles)){await setDoc(doc(d,'users',uid(key)),{role:r.role,status:'active'});if(key!=='agency'){const tenantId=key==='foreign'?'l2r_B':'l2r_A';await setDoc(doc(d,'tenant_users',tenantId+'_'+uid(key)),{tenantId,userId:uid(key),status:'active',...r});}}for(const [key,assignment]of Object.entries(cases)){await setDoc(doc(d,'leads','l2r_'+key),{tenantId:'l2r_A',...assignment});await setDoc(doc(d,'orcamentos','l2r_'+key),budget(key));}await setDoc(doc(d,'orcamentos','l2r_orphan'),budget('missing'));});});
after(async()=>{await env.cleanup();});
for(const role of ['current','old','other','viewer','owner','admin','wide','wideRevoked','foreign','agency']){
 const allowed=['current','owner','admin','wide','agency'].includes(role);
 check('proposal-read-'+role,role,allowed,()=>getDoc(doc(db(role),'orcamentos','l2r_canonical')));
 check('proposal-update-'+role,role,allowed,()=>updateDoc(doc(db(role),'orcamentos','l2r_canonical'),{titulo:'Updated by '+role}));
 check('proposal-create-'+role,role,allowed,()=>setDoc(doc(db(role),'orcamentos','l2r_new_'+role),budget()));
}
for(const key of ['revoked','viewer','badCaps','customViewer','legacyCaps','normalizedCaps','commaList'])check('proposal-capability-'+key,key,['customViewer','legacyCaps','normalizedCaps'].includes(key),()=>getDoc(doc(db(key),'orcamentos','l2r_'+key)));
for(const key of ['revoked','viewer','badCaps','customViewer','legacyCaps','normalizedCaps','commaList']){
 check('capability-update-own-'+key,key,['customViewer','legacyCaps','normalizedCaps'].includes(key),()=>updateDoc(doc(db(key),'orcamentos','l2r_'+key),{titulo:'Own capability check'}));
 check('capability-create-own-'+key,key,['customViewer','legacyCaps','normalizedCaps'].includes(key),()=>setDoc(doc(db(key),'orcamentos','l2r_new_'+key),budget(key)));
}
for(const key of Object.keys(cases).filter(k=>!['revoked','viewer','badCaps','customViewer','legacyCaps','normalizedCaps','commaList'].includes(k))){
 for(const role of ['current','old']){
  const expected=role==='current'&&['canonical','legacy','legacy2','legacy3','legacy4'].includes(key);
  check('lead-precedence-'+key+'-'+role,role,expected,async()=>{const membership={role:'client_agent',status:'active',capabilities:[]} as TenantMembership;assert.equal(canAccessAssignedCommercialRecord(membership,uid(role),cases[key]),expected,'Application decision');await getDoc(doc(db(role),'leads','l2r_'+key));});
  check('proposal-precedence-'+key+'-'+role,role,expected,()=>getDoc(doc(db(role),'orcamentos','l2r_'+key)));
 }
}
for(const [field,value] of Object.entries({revision:99,status:'Aprovado',valorTotal:500,leadId:'l2r_viewer',ownerId:uid('current'),tenantId:'l2r_B',lastMutationId:'forged'}))check('protocol-protected-'+field,'current',false,()=>updateDoc(doc(db('current'),'orcamentos','l2r_canonical'),{[field]:value}));
check('sdk-no-approved-creation','current',false,()=>setDoc(doc(db('current'),'orcamentos','l2r_new_current'),budget('canonical',{status:'Aprovado',revision:1})));
check('orphan-read-owner','owner',true,()=>getDoc(doc(db('owner'),'orcamentos','l2r_orphan')));
check('orphan-read-seller','current',false,()=>getDoc(doc(db('current'),'orcamentos','l2r_orphan')));
check('orphan-edit-owner','owner',false,()=>updateDoc(doc(db('owner'),'orcamentos','l2r_orphan'),{titulo:'Invalid orphan edit'}));
check('delete-unassigned','old',false,()=>deleteDoc(doc(db('old'),'orcamentos','l2r_canonical')));
check('delete-assigned','current',true,()=>deleteDoc(doc(db('current'),'orcamentos','l2r_canonical')));
test('explicit canonical absence versus clearing',()=>{assert.equal(resolveCommercialAssigneeId({assignedTo:null,ownerId:'old'}),'');assert.equal(resolveCommercialAssigneeId({ownerId:null,ownerUserId:'new'}),'new');});
for(const [name,assignment] of Object.entries({personal:{assignedTo:uid('old'),channelScope:'personal',channelOwnerUserId:uid('current')},normalizedPersonal:{assignedTo:uid('old'),channelScope:' PERSONAL ',channelOwnerUserId:' '+uid('current')+' '},invalidPersonal:{assignedTo:uid('old'),channelScope:'personal',channelOwnerUserId:null}})){
 for(const role of ['current','old'])test('personal-proposal-'+name+'-'+role,async()=>{
  const id='l2r_'+name;await env.withSecurityRulesDisabled(async c=>{await setDoc(doc(c.firestore(),'leads',id),{tenantId:'l2r_A',...assignment});await setDoc(doc(c.firestore(),'orcamentos',id),budget(name));});
  const expected=role==='current'&&name!=='invalidPersonal';const membership={role:'client_agent',status:'active',capabilities:[]} as TenantMembership;
  assert.equal(canAccessAssignedCommercialRecord(membership,uid(role),assignment),expected);let error=null;try{await getDoc(doc(db(role),'orcamentos',id));}catch(e){error=String((e as {code?:unknown}).code||e);}
  await fs.appendFile(root+'/lab/l02-personal-proposal.jsonl',JSON.stringify({name,role,assignment,expected,error,pass:expected?error===null:error==='permission-denied'})+'\n');assert.equal(error===null,expected);if(!expected)assert.equal(error,'permission-denied');
 });
}
