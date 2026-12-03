import {test} from "node:test";
import assert from "node:assert/strict";
import {createLegacyWhatsAppRequests} from "../lib/legacy-whatsapp-request";
function fixture(){let sequence=0;return createLegacyWhatsAppRequests(()=>"fake_request_"+ ++sequence);}
test("L21 request failure or concurrent invocation retains logical identity",()=>{const store=fixture(),a=store.begin({chatId:"fake",text:"same"}),b=store.begin({text:"same",chatId:"fake"});assert.deepEqual(a,b);});
test("L21 request success permits new legitimate identical content",()=>{const store=fixture(),a=store.begin({text:"repeat"});store.complete(a);assert.notEqual(store.begin({text:"repeat"}).id,a.id);});
test("L21 request different recipients and payloads remain distinct",()=>{const store=fixture();assert.notEqual(store.begin({chatId:"fakeA",text:"same"}).id,store.begin({chatId:"fakeB",text:"same"}).id);assert.notEqual(store.begin({chatId:"fakeA",text:"same"}).id,store.begin({chatId:"fakeA",text:"different"}).id);});
test("L21 stale completion cannot erase a newer unfinished operation",()=>{const store=fixture(),a=store.begin({text:"same"});store.complete(a);const b=store.begin({text:"same"});store.complete(a);assert.deepEqual(store.begin({text:"same"}),b);});
test("L21 identities are not shared by separate component instances",()=>{let sequence=0;const next=()=>"fake_instance_"+ ++sequence,a=createLegacyWhatsAppRequests(next),b=createLegacyWhatsAppRequests(next);assert.notEqual(a.begin({text:"same"}).id,b.begin({text:"same"}).id);});
test("L21 request nested key order matches encoded payload and array order remains meaningful",()=>{const store=fixture();assert.deepEqual(store.begin({header:{b:2,a:1},ids:["a","b"]}),store.begin({ids:["a","b"],header:{a:1,b:2}}));assert.notEqual(store.begin({ids:["a","b"]}).id,store.begin({ids:["b","a"]}).id);});

test("L21 request retry may restore its existing identity without allocating another",()=>{const store=fixture(),a=store.begin({text:"same"},"existing_request_001");assert.equal(a.id,"existing_request_001");assert.deepEqual(store.begin({text:"same"}),a);});
test("L21 conflicting restored identity cannot replace a pending action",()=>{const store=fixture(),a=store.begin({text:"same"});assert.throws(()=>store.begin({text:"same"},"different_request_001"));assert.deepEqual(store.begin({text:"same"}),a);});
test("L21 transport headers carry the exact operation identity",async()=>{const{legacyWhatsAppHeaders}=await import("../lib/legacy-whatsapp-request");assert.deepEqual(legacyWhatsAppHeaders({id:"fictitious_request"}),{"Content-Type":"application/json","Idempotency-Key":"fictitious_request"});});
