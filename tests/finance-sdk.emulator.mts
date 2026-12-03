import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import {initializeTestEnvironment,type RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {doc,getDoc,getDocs,collection,query,where,setDoc,updateDoc,deleteDoc,serverTimestamp} from 'firebase/firestore';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const run=process.env.FIN_SDK_RUN_ID||'candidate';assert(/^[a-zA-Z0-9_-]+$/.test(run));
const prefix='fin_sdk_'+run+'_',tenant=prefix+'A',foreignTenant=prefix+'B',uid=(key:string)=>prefix+key;
let env:RulesTestEnvironment;
const roles:Record<string,{role:string;capabilities?:unknown}>={seller:{role:'client_agent'},other:{role:'client_agent'},viewer:{role:'client_viewer'},reader:{role:'client_viewer',capabilities:['view_team_records']},owner:{role:'client_owner'},admin:{role:'client_admin'},revoked:{role:'client_agent',capabilities:[]},foreign:{role:'client_owner'},agency:{role:'agency_admin'},blocked:{role:'client_agent'}};
const db=(key:string)=>key==='anonymous'?env.unauthenticatedContext().firestore():env.authenticatedContext(uid(key)).firestore();
const ref=(key:string,record='own')=>doc(db(key),'financeiro',prefix+record);
async function state(){return env.withSecurityRulesDisabled(async c=>{const snap=await getDocs(collection(c.firestore(),'financeiro'));return Object.fromEntries(snap.docs.filter(d=>d.id.startsWith(prefix)).map(d=>[d.id,d.data()]).sort(([a],[b])=>String(a).localeCompare(String(b))));});}
function check(name:string,allowed:boolean,action:()=>Promise<unknown>){test(name,async()=>{const before=await state();let error:string|null=null;try{await action();}catch(e){error=String((e as {code?:unknown}).code||e);}const after=await state();const pass=allowed?error===null:error==='permission-denied'&&JSON.stringify(before)===JSON.stringify(after);await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/finance-sdk.jsonl',JSON.stringify({name,run,allowed,error,before,after,pass})+'\n');assert.equal(pass,true,name+' '+error);});}
before(async()=>{
  env=await initializeTestEnvironment({projectId:'demo-altum-qa-lab',firestore:{host:'127.0.0.1',port:8080,rules:await fs.readFile(process.env.L01_RULES_FILE!,'utf8')}});
  await env.withSecurityRulesDisabled(async c=>{const d=c.firestore();
    for(const [key,r]of Object.entries(roles)){await setDoc(doc(d,'users',uid(key)),{role:r.role,status:key==='blocked'?'blocked':'active'});if(key!=='agency'){const tid=key==='foreign'?foreignTenant:tenant;await setDoc(doc(d,'tenant_users',tid+'_'+uid(key)),{tenantId:tid,userId:uid(key),status:'active',...r});}}
    await setDoc(doc(d,'leads',prefix+'lead'),{tenantId:tenant,assignedTo:uid('seller'),ownerId:uid('other')});
    for(const [key,extra]of Object.entries({own:{ownerId:uid('seller')},viewer:{ownerId:uid('viewer')},revoked:{ownerId:uid('revoked')},blocked:{ownerId:uid('blocked')},conflict:{assignedTo:uid('other'),ownerId:uid('seller')},cleared:{assignedTo:null,ownerId:uid('seller')},lead:{leadId:prefix+'lead',ownerId:uid('other')},orphan:{leadId:prefix+'missing',ownerId:uid('seller')},malformed:{leadId:42,ownerId:uid('seller')},other:{ownerId:uid('other')}}))await setDoc(doc(d,'financeiro',prefix+key),{tenantId:tenant,clientId:tenant,leadId:null,descricao:'Fictitious financial record',categoria:'Fictitious',valor:100,status:'pendente',legacyExtra:{keep:true},...extra});
  });
});
after(async()=>{await env.cleanup();});
for(const [actor,record,allowed]of [
  ['seller','own',true],['seller','other',false],['foreign','own',false],['viewer','viewer',true],['viewer','other',false],['reader','other',true],['owner','other',true],['admin','other',true],['anonymous','own',false],['blocked','blocked',false],['seller','conflict',false],['other','conflict',true],['seller','cleared',false],['seller','lead',true],['other','lead',false],['seller','orphan',false],['owner','orphan',true],['seller','malformed',false],['revoked','revoked',true],
]as const)check('read-'+actor+'-'+record,allowed,()=>getDoc(ref(actor,record)));
check('global agency keeps actual client-detail SDK query',true,()=>getDocs(query(collection(db('agency'),'financeiro'),where('clientId','==',tenant))));
check('tenant manager keeps team query',true,()=>getDocs(query(collection(db('owner'),'financeiro'),where('tenantId','==',tenant))));
check('canonical responsible can edit metadata preserving legacy fields',true,()=>updateDoc(ref('seller'),{descricao:'Fictitious authorized edit',categoria:'Fictitious updated',updatedAt:serverTimestamp(),updatedBy:uid('seller')}));
check('current lead assignee can edit metadata',true,()=>updateDoc(ref('seller','lead'),{descricao:'Fictitious current assignee'}));
check('tenant manager can edit team metadata',true,()=>updateDoc(ref('owner','other'),{descricao:'Fictitious manager edit'}));
for(const [actor,record]of [['viewer','viewer'],['reader','other'],['revoked','revoked'],['blocked','blocked'],['foreign','own'],['seller','other'],['seller','conflict'],['seller','cleared'],['other','lead'],['owner','orphan'],['owner','malformed']]as const)check('deny-write-'+actor+'-'+record,false,()=>updateDoc(ref(actor,record),{descricao:'Fictitious denied edit'}));
for(const [field,value]of Object.entries({tenantId:foreignTenant,leadId:prefix+'missing',ownerId:uid('other'),assignedTo:uid('seller'),valor:500,status:'pago',paidOccurrenceId:'forged',dataPagamento:'2099-01-01',updatedBy:uid('other'),descricao:42,categoria:{invalid:true}}))check('protect-'+field,false,()=>updateDoc(ref('seller'),{[field]:value}));
check('SDK cannot bypass financial creation service',false,()=>setDoc(doc(db('seller'),'financeiro',prefix+'created'),{tenantId:tenant,ownerId:uid('seller'),descricao:'Fictitious unsourced amount',valor:10,status:'pago'}));
check('SDK cannot delete financial history',false,()=>deleteDoc(ref('seller')));
check('legacy extras remain intact after metadata edit',true,async()=>{const s=await getDoc(ref('seller'));assert.deepEqual(s.data()?.legacyExtra,{keep:true});});
test('existing SDK identity loses write access when membership is revoked',async()=>{
  const client=db('seller'),member=tenant+'_'+uid('seller');
  await env.withSecurityRulesDisabled(c=>updateDoc(doc(c.firestore(),'tenant_users',member),{status:'blocked'}));
  const before=await state();let code:string|null=null;
  try{await updateDoc(doc(client,'financeiro',prefix+'own'),{descricao:'Fictitious after revocation'});}catch(e){code=String((e as {code?:unknown}).code);}
  finally{await env.withSecurityRulesDisabled(c=>updateDoc(doc(c.firestore(),'tenant_users',member),{status:'active'}));}
  assert.equal(code,'permission-denied');assert.deepEqual(await state(),before);
  await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/finance-sdk.jsonl',JSON.stringify({name:'current-membership-revoked',run,before,after:await state(),code,pass:true})+'\n');
});
test('foreign lead cannot authorize a tenant financial write even for its manager',async()=>{
  await env.withSecurityRulesDisabled(async c=>{await setDoc(doc(c.firestore(),'leads',prefix+'foreignLead'),{tenantId:foreignTenant,assignedTo:uid('seller')});await setDoc(doc(c.firestore(),'financeiro',prefix+'crossLead'),{tenantId:tenant,leadId:prefix+'foreignLead',ownerId:uid('seller'),descricao:'Fictitious contradictory linkage'});});
  const before=await state();let code:string|null=null;try{await updateDoc(ref('owner','crossLead'),{descricao:'Fictitious denied foreign source'});}catch(e){code=String((e as {code?:unknown}).code);}
  assert.equal(code,'permission-denied');assert.deepEqual(await state(),before);
  await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/finance-sdk.jsonl',JSON.stringify({name:'foreign-lead-denied',run,before,after:await state(),code,pass:true})+'\n');
});

test('no-lead personal metadata does not replace the financial assignee',async()=>{
  await env.withSecurityRulesDisabled(c=>setDoc(doc(c.firestore(),'financeiro',prefix+'personal'),{tenantId:tenant,leadId:null,ownerId:uid('other'),channelScope:'personal',channelOwnerUserId:uid('seller'),descricao:'Fictitious channel metadata'}));
  const before=await state();let code:string|null=null;try{await getDoc(ref('seller','personal'));}catch(e){code=String((e as {code?:unknown}).code);}
  assert.equal(code,'permission-denied');assert.deepEqual(await state(),before);
  await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/finance-sdk.jsonl',JSON.stringify({name:'finance-canonical-not-channel',run,before,after:await state(),code,pass:true})+'\n');
});
