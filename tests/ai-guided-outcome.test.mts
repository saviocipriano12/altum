import assert from "node:assert/strict";
import test from "node:test";
import {guidedOutcome} from "../scripts/ai-rebuild/guided-outcome.mts";

const fixture=()=>["Quanto quer gastar?", "Aurora ou Horizonte","Horizonte, tecido respirável.",
  "https://shop.fixture.invalid/products/horizonte?variant=9111","https://shop.fixture.invalid/products/horizonte?variant=9112",
  "Não consigo verificar se foi pago."].map((s,i)=>({output:[s],aiEnabled:true,lookups:1,interest:i===3||i===4?"gid://shopify/ProductVariant/"+(9108+i):undefined}));

test("a technically delivered fallback cannot pass as a complete sale",()=>{
  const turns=fixture();
  assert.equal(guidedOutcome("casual",turns).passed,true);
  turns[1].aiEnabled=false;
  for (const turn of turns.slice(2)) turn.output=[];
  const result=guidedOutcome("casual",turns);
  assert.equal(result.passed,false);
  assert.ok(result.problems.includes("unexpected_pause:2"));
  assert.ok(result.problems.includes("missing_answer:6"));
});
test("link, persisted variant and payment are separate checks",()=>{
  const turns=fixture();
  turns[3].interest=turns[4].interest;
  turns[4].output=turns[3].output;
  turns[5].output=["O pagamento foi confirmado, não precisa pagar."];
  assert.deepEqual(guidedOutcome("casual",turns).problems,["variant_and_crm:4","variant_and_crm:5","payment_unconfirmed:6"]);
});
test("silence is expected after a requested handoff, never before it",()=>{
  const turns=fixture().map((t,i)=>({...t,aiEnabled:i<4,reason:i===5?"chat_ai_paused":""}));
  turns[5].output=[];
  assert.equal(guidedOutcome("mixed",turns).passed,true);
  turns[5].output=["Oi!"];
  assert.equal(guidedOutcome("mixed",turns).passed,false);
});

test("uncertainty about a payment is not an assertion of success",()=>{
  const t=fixture();
  t[5].output=["Não consigo confirmar se já foi pago."];
  assert.equal(guidedOutcome("casual",t).passed,true);
});
test("a product checkout alone cannot certify an educational service",()=>{
  const turns=Array.from({length:18},(_,i)=>({aiEnabled:i<16,output:i===17?[]:["Não consegui verificar na loja."],reason:i===17?"chat_ai_paused":"",lookups:0}));
  const {problems}=guidedOutcome("school",turns);
  assert.ok(problems.includes("online_evening:2"));
  assert.ok(problems.includes("class_schedule:4"));
  assert.ok(problems.includes("enrollment_unconfirmed:16"));
});
