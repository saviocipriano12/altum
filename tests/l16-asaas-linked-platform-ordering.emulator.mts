import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {appendFile} from 'node:fs/promises';
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
process.env.ASAAS_WEBHOOK_TOKEN='FICTITIOUS_L16_ASAAS_ONLY';
const {adminDb}=await import('../app/lib/server/firebase-admin');
const {POST}=await import('../app/api/webhooks/asaas/route');
const run=process.env.L16_RUN_ID||Date.now().toString(36);assert(/^[a-zA-Z0-9_-]+$/.test(run));let seq=0;
async function fixture(name:string){const k='l16_'+run+'_'+name,f={tenantId:k+'_tenant',clientId:k+'_client',customerId:'cus_'+k,subscriptionId:'sub_'+k,chargeId:'pay_'+k};await adminDb.collection('tenants').doc(f.tenantId).set({legacyClientId:f.clientId,status:'blocked',billingStatus:'pending',platformPlan:'operacao',billingProvider:'asaas',asaasCustomerId:f.customerId,asaasSubscriptionId:f.subscriptionId});await adminDb.collection('client_contracts').doc(f.clientId).set({tenantId:f.tenantId,clientId:f.clientId,monthlyValue:100,accessStatus:'pending',platformAccessStatus:'pending',platformAccessMode:'asaas_subscription',asaasCustomerId:f.customerId,asaasSubscriptionId:f.subscriptionId});await adminDb.collection('tenant_entitlements').doc(f.tenantId).set({tenantId:f.tenantId,mode:'custom',entitlementSource:'admin_fixture',modules:{crm:true,automation:false,commerce:false},limits:{}});return f;}
type Fixture=Awaited<ReturnType<typeof fixture>>;
function event(f:Fixture,type='PAYMENT_RECEIVED',second=20){const status=type==='PAYMENT_RECEIVED'?'RECEIVED':type==='PAYMENT_OVERDUE'?'OVERDUE':type==='PAYMENT_REFUNDED'?'REFUNDED':'REFUND_IN_PROGRESS';return {id:'evt_l16_asaas_'+run+'_'+ ++seq,event:type,dateCreated:'2026-11-01T12:00:'+String(second).padStart(2,'0')+'Z',payment:{id:f.chargeId,status,value:100,billingType:'PIX',dueDate:'2026-11-02',subscription:f.subscriptionId,customer:f.customerId,externalReference:'altum:'+f.tenantId+':operacao'}};}
async function send(e:unknown){const r=await POST(new Request('http://127.0.0.1/api/webhooks/asaas',{method:'POST',body:JSON.stringify(e),headers:{'content-type':'application/json','asaas-access-token':process.env.ASAAS_WEBHOOK_TOKEN!}}));return {status:r.status,body:await r.json()};}
async function state(f:Fixture){const out:Record<string,unknown>={};for(const c of ['tenants','tenant_settings','tenant_entitlements','client_contracts'])out[c]=(await adminDb.collection(c).doc(c==='client_contracts'?f.clientId:f.tenantId).get()).data()||null;for(const c of ['financeiro','leads','jobs','lead_tasks','audit_logs'])out[c]=(await adminDb.collection(c).where('tenantId','==',f.tenantId).get()).docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.id.localeCompare(b.id));return JSON.parse(JSON.stringify(out));}
async function evidence(name:string,fn:(d:Record<string,unknown>)=>Promise<void>){const d:Record<string,unknown>={};let error:string|null=null;try{await fn(d);}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+'/lab/l16-asaas-ordering.jsonl',JSON.stringify({run,name,detail:d,error,pass:!error})+'\n');}}

async function linked(name:string,invoice=true){const a=await fixture('linked_'+name),b={...a,chargeId:a.chargeId+'_second'};for(const f of[a,b]){
 const leadId=f.chargeId+'_lead';await adminDb.collection('leads').doc(leadId).set({tenantId:f.tenantId,nome:'Fictitious subscriber',asaasChargeId:f.chargeId,lastChargeAmount:100,paymentValue:100,paymentStatus:'pendente',pipelineStage:'captado',stage:'captado'});
 if(invoice)await adminDb.collection('financeiro').doc(f.chargeId+'_finance').set({tenantId:f.tenantId,leadId,contractId:f.clientId,contractAutoBilling:true,asaasSubscriptionId:f.subscriptionId,asaasCustomerId:f.customerId,asaasChargeId:f.chargeId,status:'pendente',valor:100});
}return{a,b};}
function business(s:Awaited<ReturnType<typeof state>>){return Object.fromEntries(Object.entries(s).filter(([key])=>key!=='jobs'));}
test('Linked platform: legitimate invoice preserves commercial receipt and active access',()=>evidence('linked-positive',async d=>{
 const{a}=await linked('positive'),before=await state(a),response=await send(event(a)),after=await state(a);Object.assign(d,{a,before,response,after});
 assert.equal(response.status,200);assert.equal(after.tenants.status,'active');assert.equal(after.financeiro.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).status,'pago');assert.equal(after.leads.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).paymentStatus,'pago');
}));
test('Linked platform: older different-charge payment cannot clear newer overdue access',()=>evidence('linked-old-paid',async d=>{
 const{a,b}=await linked('old_paid');assert.equal((await send(event(b,'PAYMENT_OVERDUE',40))).status,200);const before=await state(a),response=await send(event(a,'PAYMENT_RECEIVED',20)),after=await state(a);Object.assign(d,{a,b,before,response,after});
 assert.equal(response.status,200);assert.deepEqual(after.tenants,before.tenants);assert.deepEqual(after.client_contracts,before.client_contracts);assert.equal(after.tenants.billingStatus,'past_due');assert.equal(after.financeiro.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).status,'pago');
}));
test('Linked platform: older different-charge refund preserves newer active access',()=>evidence('linked-old-refund',async d=>{
 const{a,b}=await linked('old_refund');assert.equal((await send(event(a,'PAYMENT_RECEIVED',20))).status,200);assert.equal((await send(event(b,'PAYMENT_RECEIVED',40))).status,200);const before=await state(a),response=await send(event(a,'PAYMENT_REFUNDED',30)),after=await state(a);Object.assign(d,{a,b,before,response,after});
 assert.equal(response.status,200);assert.deepEqual(after.tenants,before.tenants);assert.deepEqual(after.client_contracts,before.client_contracts);assert.equal(after.tenants.status,'active');assert.equal(after.financeiro.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).status,'cancelado');
}));
test('Linked platform: same-charge older snapshot changes no business state',()=>evidence('linked-same-charge-stale',async d=>{
 const{a}=await linked('same_charge');assert.equal((await send(event(a,'PAYMENT_RECEIVED',40))).status,200);const before=await state(a),response=await send(event(a,'PAYMENT_OVERDUE',20)),after=await state(a);Object.assign(d,{a,before,response,after});assert.equal(response.status,200);assert.deepEqual(business(after),business(before));
}));
test('Linked platform: equal-time contradictory different charges retain proven state',()=>evidence('linked-equal-cross-charge',async d=>{
 const{a,b}=await linked('equal');assert.equal((await send(event(a,'PAYMENT_RECEIVED',20))).status,200);const before=await state(a),response=await send(event(b,'PAYMENT_REFUNDED',20)),after=await state(a);Object.assign(d,{a,b,before,response,after});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));
}));
test('Linked platform: lead-only older refund cannot revoke newer charge access',()=>evidence('linked-lead-only-stale-platform',async d=>{
 const{a,b}=await linked('lead_only',false);assert.equal((await send(event(b,'PAYMENT_RECEIVED',40))).status,200);const before=await state(a),response=await send(event(a,'PAYMENT_REFUNDED',30)),after=await state(a);Object.assign(d,{a,b,before,response,after});assert.equal(response.status,200);assert.deepEqual(after.tenants,before.tenants);assert.deepEqual(after.client_contracts,before.client_contracts);assert.equal(after.leads.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).paymentStatus,'cancelado');
}));

function notification(f:Fixture,type:string,second:number){return{id:'evt_linked_subscription_'+run+'_'+ ++seq,event:type,dateCreated:'2026-11-01T12:00:'+String(second).padStart(2,'0')+'Z',subscription:{id:f.subscriptionId,customer:f.customerId,status:type==='SUBSCRIPTION_INACTIVATED'?'INACTIVE':'ACTIVE',externalReference:'altum:'+f.tenantId+':operacao'}};}
test('Linked platform: current subscription inactivation blocks access without deleting business',()=>evidence('subscription-current-inactive',async d=>{
 const f=await fixture('subscription_inactive');assert.equal((await send(event(f))).status,200);const before=await state(f),response=await send(notification(f,'SUBSCRIPTION_INACTIVATED',40)),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(after.tenants.status,'blocked');assert.equal(after.tenants.asaasSubscriptionStatus,'INACTIVE');assert.deepEqual(after.financeiro,before.financeiro);
}));
test('Linked platform: old same-generation subscription creation cannot regress inactive metadata',()=>evidence('subscription-old-creation',async d=>{
 const f=await fixture('subscription_old');assert.equal((await send(notification(f,'SUBSCRIPTION_INACTIVATED',40))).status,200);const before=await state(f),response=await send(notification(f,'SUBSCRIPTION_CREATED',20)),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.deepEqual(business(after),business(before));
}));
test('Linked platform: equal-time contradictory subscription metadata requires reconciliation',()=>evidence('subscription-equal',async d=>{
 const f=await fixture('subscription_equal');assert.equal((await send(notification(f,'SUBSCRIPTION_INACTIVATED',40))).status,200);const before=await state(f),response=await send(notification(f,'SUBSCRIPTION_CREATED',40)),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));
}));
test('Linked platform: newer subscription notification changes metadata without granting payment access',()=>evidence('subscription-new-metadata-no-grant',async d=>{
 const f=await fixture('subscription_new');assert.equal((await send(notification(f,'SUBSCRIPTION_INACTIVATED',40))).status,200);const before=await state(f),response=await send(notification(f,'SUBSCRIPTION_CREATED',50)),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(after.tenants.asaasSubscriptionStatus,'ACTIVE');assert.equal(after.tenants.status,'blocked');assert.deepEqual(after.tenant_entitlements,before.tenant_entitlements);
}));

test('Linked platform: old subscription inactivation cannot revoke a newer paid access fact',()=>evidence('subscription-old-inactive-new-payment',async d=>{
 const f=await fixture('subscription_old_inactive');assert.equal((await send(event(f,'PAYMENT_RECEIVED',40))).status,200);const before=await state(f),response=await send(notification(f,'SUBSCRIPTION_INACTIVATED',20)),after=await state(f);Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.deepEqual(business(after),business(before));
}));

test('Linked platform: replay and later facts cannot clear the ambiguous platform hold',()=>evidence('linked-hold-replay',async d=>{
 const{a,b}=await linked('hold_replay');await send(event(a,'PAYMENT_RECEIVED',20));const held=event(b,'PAYMENT_REFUNDED',20);assert.equal((await send(held)).body.requiresReconciliation,true);const before=await state(a),replay=await send(held),later=await send(event(b,'PAYMENT_RECEIVED',50)),after=await state(a);Object.assign(d,{a,b,before,replay,later,after});assert.equal(replay.body.duplicate,true);assert.equal(replay.body.requiresReconciliation,true);assert.equal(later.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));
}));
test('Linked platform: failed coordinator commit leaves no cursor or business effects and identical retry recovers',()=>evidence('linked-atomic-failure-retry',async d=>{
 const{a}=await linked('atomic_retry'),incoming=event(a),before=await state(a),original=adminDb.runTransaction.bind(adminDb);let injected=false;
 adminDb.runTransaction=(async(callback,options)=>original(async tx=>{const result=await callback(tx);if(!injected&&result&&typeof result==='object'&&'commercialRoots'in result){injected=true;throw new Error('FICTITIOUS_LINKED_BEFORE_COMMIT');}return result;},options))as typeof adminDb.runTransaction;
 let first:Awaited<ReturnType<typeof send>>;try{first=await send(incoming);}finally{adminDb.runTransaction=original;}const failed=await state(a);assert(injected);assert.equal(first.status,500);assert.deepEqual(failed,before);const retry=await send(incoming),after=await state(a);Object.assign(d,{a,before,first,failed,retry,after,injected});assert.equal(retry.status,200);assert.equal(after.tenants.status,'active');assert.equal(after.financeiro.find((v:{asaasChargeId:string})=>v.asaasChargeId===a.chargeId).status,'pago');
}));
test('Linked platform: contradictory subscription customer is rejected without any business mutation',()=>evidence('subscription-customer-negative',async d=>{
 const f=await fixture('subscription_foreign_customer'),before=await state(f),incoming=notification(f,'SUBSCRIPTION_INACTIVATED',40);incoming.subscription.customer='cus_FICTITIOUS_DIFFERENT';const response=await send(incoming),after=await state(f);Object.assign(d,{f,before,incoming,response,after});assert(response.status>=400);assert.deepEqual(after,before);
}));

test('Linked platform: legacy active payment without an ordering anchor cannot be reversed after metadata replaced its last-event field',()=>evidence('legacy-payment-metadata-anchor',async d=>{
 const f=await fixture('legacy_metadata_anchor');await adminDb.collection('tenants').doc(f.tenantId).update({status:'active',billingStatus:'active',asaasLastPaymentId:f.chargeId,asaasLastEvent:'SUBSCRIPTION_CREATED',asaasSubscriptionStatus:'ACTIVE'});await adminDb.collection('client_contracts').doc(f.clientId).update({accessStatus:'active',platformAccessStatus:'active'});
 const before=await state(f),response=await send(event(f,'PAYMENT_REFUNDED',20)),after=await state(f);Object.assign(d,{f,before,response,after,legacy:'Existing access/payment reference without a comparable financial clock; later metadata replaced last-event label, not proof of payment order'});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));
}));
after(async()=>{await adminDb.terminate();});
