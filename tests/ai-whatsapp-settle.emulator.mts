import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CONVERSATION_TURN_COLLECTION, getConversationTurnDocId } from "../lib/server/ai/turn-coordinator.ts";

test("only the pilot queue credits elapsed admission time and never advances twice on replay",async()=>{
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_PROJECT_ID,"demo-altum-qa-lab");
  assert.ok(!process.env.FIREBASE_SERVICE_ACCOUNT_KEY && !process.env.GOOGLE_APPLICATION_CREDENTIALS);
  const {adminDb:db}=await import("../app/lib/server/firebase-admin.ts");
  const {enqueueIncomingMessageJob}=await import("../lib/server/ai/queue.ts");
  const tenantId="qa_settle_"+randomUUID(), pilot=tenantId+"_pilot", other=tenantId+"_other";
  const original=process.env.CYPRIAN_SERVICE_PILOT, delay=process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS;
  const refs:FirebaseFirestore.DocumentReference[]=[];
  process.env.CYPRIAN_SERVICE_PILOT=JSON.stringify({tenantId,chatId:pilot,profile:"mini"});
  delete process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS;
  try {
    const examples=[[pilot,"Olá",2000],[other,"Olá",3500],[pilot,"eu queria",3500],[pilot,"Qual o preço?",2000],[pilot,"Qual o preço?",4500]] as const;
    for (const [i,[chatId,text,max]] of examples.entries()) {
      if(i===4) process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS="4500";
      const messageId=tenantId+"_"+i;
      const source=db.collection("messages").doc(messageId);
      const turn=db.collection(CONVERSATION_TURN_COLLECTION).doc(getConversationTurnDocId(tenantId,chatId));
      refs.push(source,turn);
      await source.set({tenantId,chatId,type:"text",sender:"client",createdAt:new Date(),text});
      const payload={tenantId,chatId,messageId,source:"webhook_whatsapp"};
      const first=await enqueueIncomingMessageJob(payload);
      const job=db.collection("jobs").doc(first.jobId);
      refs.push(job);
      const record=await job.get();
      const ms=record.get("settleDelayMs");
      if(max===2000) assert.ok(ms>=600 && ms<=max); else assert.equal(ms,max);
      const replay=await enqueueIncomingMessageJob(payload);
      assert.equal(replay.created,false);
      assert.equal((await job.get()).get("availableAt").toMillis(),record.get("availableAt").toMillis());
      assert.equal((await turn.get()).get("latestMessageId"),messageId);
    }
  } finally {
    if(original===undefined) delete process.env.CYPRIAN_SERVICE_PILOT; else process.env.CYPRIAN_SERVICE_PILOT=original;
    if(delay===undefined) delete process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS; else process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS=delay;
    for (const ref of refs) await ref.delete();
    for (const collection of ["jobs","metrics"]) {
      const own=await db.collection(collection).where("tenantId","==",tenantId).get();
      for(const doc of own.docs) await doc.ref.delete();
    }
  }
});
