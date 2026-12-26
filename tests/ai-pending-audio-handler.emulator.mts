import test from "node:test";
import assert from "node:assert/strict";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";
test("Áudio faltando entre fragmentos impede a confirmação da variante",async()=>{
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
  const report = await collectHandlerBaseline({shopify:true, paidModel:false, modelLedConversation:true,
    missingAudioIndex:1,corpusCaseId:"shop-fragmented-selection"});
  assert.equal(report.sourceUnchanged,true);
  assert.equal(report.paidModelCalls,0);
  assert.equal(report.externalBusinessEffectsExecuted,false);
  const turn=report.catalogProbe!.turns[0];
  assert.equal(turn.result.reason,"audio_clarification");
  assert.equal(turn.modelRequests.length,0);
  assert.equal(turn.delivered.length,1);
  assert.match(turn.delivered[0].text,/áudio anterior/);
});
