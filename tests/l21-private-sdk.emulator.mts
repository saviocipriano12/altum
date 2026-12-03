import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {readFile,appendFile} from "node:fs/promises";
import {initializeTestEnvironment,type RulesTestEnvironment} from "@firebase/rules-unit-testing";
import {doc,getDoc,setDoc,updateDoc,deleteDoc} from "firebase/firestore";
assert.equal(process.env.FIREBASE_PROJECT_ID,"demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
const{adminDb}=await import("../app/lib/server/firebase-admin");
const run=process.env.L21_RUN_ID||Date.now().toString(36);let rules:RulesTestEnvironment;
before(async()=>{rules=await initializeTestEnvironment({projectId:"demo-altum-qa-lab",firestore:{host:"127.0.0.1",port:8080,rules:await readFile(process.env.L01_RULES_FILE!,"utf8")}});});
for(const role of["agency_owner","client_owner","client_agent","client_viewer"])for(const collection of["legacy_whatsapp_operations","legacy_whatsapp_recipients"]){
 test("L21 private receipt SDK denied "+role+" "+collection,async()=>{
  const uid="l21sdk_"+run+"_"+role,tenantId="l21sdk_"+run+"_tenant",id=uid+"_"+collection;
  await adminDb.collection("users").doc(uid).set({role,status:"active"});await adminDb.collection("tenant_users").doc(tenantId+"_"+uid).set({tenantId,userId:uid,role:role==="agency_owner"?"client_owner":role,status:"active"});
  const ref=adminDb.collection(collection).doc(id),before={tenantId,actorId:uid,operationId:"fictional_operation",status:"held"};await ref.set(before);
  const db=rules.authenticatedContext(uid,{role}).firestore(),target=doc(db,collection,id),created=doc(db,collection,id+"_new");
  for(const operation of[()=>getDoc(target),()=>setDoc(created,before),()=>updateDoc(target,{status:"completed"}),()=>deleteDoc(target)])
    await assert.rejects(operation(),(error:unknown)=>(error as{code?:string}).code==="permission-denied");
  assert.deepEqual((await ref.get()).data(),before);assert.equal((await adminDb.collection(collection).doc(id+"_new").get()).exists,false);
  await appendFile(process.env.L01_EVIDENCE!+"/lab/l21-private-sdk.jsonl",JSON.stringify({role,collection,uid,tenantId,before,after:(await ref.get()).data(),readCreateUpdateDeleteDenied:true,pass:true})+"\n");
 });
}
after(async()=>{await rules.cleanup();await adminDb.terminate();});
