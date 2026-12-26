import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb: db } = await import("../app/lib/server/firebase-admin.ts");
const { fetchKbDocs } = await import("../lib/server/ai/agent.ts");
const tenantId = "qa_docs_" + randomUUID();
const refs = Array.from({length:368}, (_,i)=>db.collection("kb_docs").doc(tenantId+"_"+String(i).padStart(3,"0")));
after(async () => {
  const cleanup = db.batch();
  for (const ref of refs) cleanup.delete(ref);
  await cleanup.commit();
  await db.terminate();
});
test("busca antes oculta após documento 200 respeita empresa e publicação", async () => {
  const create=db.batch();
  refs.forEach((ref,i)=> create.create(ref,{tenantId:i===367 ? tenantId+"_other":tenantId,
    type:i>=365?"catalog":"faq", content:i>=365?"Violino Orquestral Granada":"Qual é o endereço?",tags:i>=365?["violino","granada"]:[],
    useInAi:i!==366,productName:i>=365?"Violino Orquestral Granada":null}));
  await create.commit();
  const result=await fetchKbDocs(tenantId,"Qual o preço do violino orquestral Granada?");
  assert.equal(result.complete,true);
  assert.equal(result.hasConfiguredOffer,true);
  assert.equal(result.docs[0]?.id, refs[365].id);
  assert.ok(!result.docs.some(d=>d.id===refs[366].id || d.id===refs[367].id));
  await refs[365].update({useInAi:false});
  assert.equal((await fetchKbDocs(tenantId,"Violino")).hasConfiguredOffer,false);
});
