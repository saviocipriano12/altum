import test from "node:test";
import assert from "node:assert/strict";
import {localGreeting,salesReception} from "../lib/server/ai/sales-reception.ts";
const now=new Date("2026-12-28T16:00:00Z");
const input={brand:"Loja Aurora",agent:"Flávia",now,inbound:"Oi, tudo bem?"};
test("uses local time at all greeting boundaries",()=>{
  for(const [utc,expected] of [[7,"Boa noite"],[8,"Bom dia"],[14,"Bom dia"],[15,"Boa tarde"],[20,"Boa tarde"],[21,"Boa noite"]] as const)
    assert.equal(localGreeting(new Date(Date.UTC(2026,11,28,utc))),expected);
  assert.equal(localGreeting(now,"Invalid/Zone"),"Olá");
});
test("offers the name question once and respects a refusal",()=>{
  const first=salesReception(input)!;
  assert.match(first.reply,/Boa tarde! Sou a Flávia/);
  assert.match(first.reply,/Como posso te chamar/);
  for(const inbound of ["Não","Prefiro não dizer","Oi","Me chamo Vitória","Marina"]) {
    const next=salesReception({...input,inbound,previousReply:first.reply})!;
    assert.doesNotMatch(next.reply,/Como posso te chamar/);
    assert.ok(next.reply);
  }
});
test("known customers are recognized and non-names are not spoken",()=>{
  assert.match(salesReception({...input,displayName:"SÁVIO CIPRIANO"})!.reply,/Boa tarde, Sávio!/);
  for(const displayName of ["Loja do João","5511912345678","Cliente","@apelido","🤖"]) {
    assert.equal(salesReception({...input,displayName})!.askName,true);
  }
});
test("prioritizes the product and preserves a fresh explicit introduction",()=>{
  const r=salesReception({...input,preferredName:"Carlos",inbound:"Me chamo Ana e quero a camisa do Flamengo"})!;
  assert.equal(r.stated,"Ana");
  assert.equal(r.reply,"");
  assert.match(r.welcome,/Boa tarde, Ana!/);
  for (const inbound of ["Boa tarde, tem camisa do Flamengo?","Uso G","Flamengo","Quanto fica?","Não quero mais","Quero falar com um vendedor"]) {
    assert.equal(salesReception({...input,inbound,previousReply:"Como posso te chamar?"})!.reply,"");
  }
});

test("handles split introductions and does not greet twice or take a club for a first name",()=>{
  const prior={...input,previousReply:"Como posso te chamar?",recentReplies:["Boa tarde! Sou a Flávia, assistente virtual da Loja Aurora."]};
  assert.doesNotMatch(salesReception(prior)!.reply,/Flávia|Como posso te chamar/);
  for(const inbound of ["Santos","Bahia","Uniforme","Preço","Foto"])
    assert.equal(salesReception({...prior,inbound})!.reply,"");
});
