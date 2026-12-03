import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import {adminDb as db} from '../app/lib/server/firebase-admin';
import {commitManualLeadCreationOccurrence} from '../lib/server/crm/intake-occurrence';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const tenantId='l2i_A',current='l2i_current',old='l2i_old',admin='l2i_admin';
before(async()=>{await db.collection('tenants').doc(tenantId).set({status:'active',billingStatus:'active'});for(const uid of [current,old,admin]){const role=uid===admin?'agency_admin':'agency_agent';await db.collection('users').doc(uid).set({role,status:'active'});await db.collection('tenant_users').doc(tenantId+'_'+uid).set({tenantId,userId:uid,role,status:'active'});}});
after(async()=>{await db.terminate();});
for(const [name,actorId,assignment,allowed]of [
 ['canonical-current',current,{assignedTo:current,ownerId:old},true],
 ['canonical-old',old,{assignedTo:current,ownerId:old},false],
 ['cleared-old',old,{assignedTo:null,ownerId:old},false],
 ['empty-old',old,{assignedTo:'',ownerId:old},false],
 ['invalid-old',old,{assignedTo:42,ownerId:old},false],
 ['legacy-current',current,{ownerId:current,ownerUserId:old},true],
 ['legacy-old',old,{ownerId:current,ownerUserId:old},false],
 ['agency-admin',admin,{assignedTo:current,ownerId:old},true],
] as const){test('intake-'+name,async()=>{const leadRef=db.collection('leads').doc('l2i_'+name),eventRef=leadRef.collection('events').doc('created');const refs=[leadRef,eventRef,db.collection('jobs').doc('crm_intake_created_created')];const snapshot=async()=>Promise.all(refs.map(async r=>{const d=await r.get();return {path:r.path,exists:d.exists,data:d.data()??null};}));
 // Each occurrence has its own durable event/job identity.
 const event=leadRef.collection('events').doc('l2i_'+name),job=db.collection('jobs').doc('crm_intake_created_l2i_'+name);refs[1]=event;refs[2]=job;
 const before=await snapshot();let error=null;try{await db.runTransaction(tx=>commitManualLeadCreationOccurrence(tx,{leadRef,eventRef:event,actorId,actorName:'Fictitious agency actor',producer:'agency_leads',record:{tenantId,nome:'Fictitious lead',sourceType:'manual',pipelineStage:'captado',...assignment}}));}catch(e){error=String(e);}const after=await snapshot();await fs.appendFile(process.env.L01_EVIDENCE!+'/lab/l02-intake.jsonl',JSON.stringify({name,actorId,allowed,before,after,error})+'\n');assert.equal(error===null,allowed);if(!allowed)assert.deepEqual(after,before);else assert.equal(after[2].data?.initialOwnerId,current);});}
