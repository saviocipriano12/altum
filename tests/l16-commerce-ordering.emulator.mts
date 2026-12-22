import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {appendFile} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {FieldValue} from 'firebase-admin/firestore';
import dns from 'node:dns/promises';
import {syncBuiltinESMExports} from 'node:module';
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-altum-qa-lab');assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
process.env.SHOPIFY_CLIENT_SECRET='FICTITIOUS_L15_SHOPIFY_ONLY';process.env.SECRET_ENCRYPTION_KEY='16'.repeat(32);
const {adminDb}=await import('../app/lib/server/firebase-admin');
const {POST:commercePost}=await import('../app/api/webhooks/ecommerce/[provider]/route');
const {normalizeEcommerceAutomationSettings,processEcommerceSyncEvent,processPendingShopifyOccurrences}=await import('../lib/server/ecommerce');
const {getDefaultPipelineStages}=await import('../lib/pipeline');
const {syncCommerceConnection}=await import('../lib/server/commerce/sync');
const {storeCommerceCredentials}=await import('../lib/server/commerce/registry');
const {fictitiousShopifyCallback}=await import('./helpers/shopify-callback-fixture.mts');
const run=process.env.L16_RUN_ID||Date.now().toString(36);assert(/^[a-zA-Z0-9_-]+$/.test(run));let seq=0;
async function evidence(name:string,fn:(d:Record<string,unknown>)=>Promise<void>){const d:Record<string,unknown>={};let error:string|null=null;try{await fn(d);}catch(e){error=String(e);throw e;}finally{await appendFile(process.env.L01_EVIDENCE!+'/lab/l16-commerce-ordering.jsonl',JSON.stringify({run,name,detail:d,error,pass:!error})+'\n');}}
function time(second:number){return '2026-11-01T12:00:'+String(second).padStart(2,'0')+'Z';}
async function commerceFixture(name:string){const k='l15_'+run+'_'+name,f={tenantId:k+'_tenant',connectionId:k+'_connection',orderId:k+'_order',customerId:k+'_buyer',email:k+'@example.invalid',storeId:'l15-'+ ++seq+'.myshopify.com'};await adminDb.collection('tenants').doc(f.tenantId).set({status:'active',billingStatus:'active',platformPlan:'operacao'});await adminDb.collection('tenant_entitlements').doc(f.tenantId).set({tenantId:f.tenantId,mode:'custom',entitlementSource:'admin_fixture',modules:{commerce:true,crm:true,automation:false,social_automation:false},limits:{}});const automation={autoSendEnabled:false,agent:{mode:'off',rolloutPercent:0},purchaseConfirmation:{enabled:false},trackingAvailable:{enabled:false},abandonedCartRecovery:{enabled:false},postPurchaseUpsell:{enabled:false}};assert.equal(normalizeEcommerceAutomationSettings(automation).agent.mode,'off');assert.equal(normalizeEcommerceAutomationSettings(automation).autoSendEnabled,false);await adminDb.collection('tenant_settings').doc(f.tenantId).set({tenantId:f.tenantId,ecommerceAutomation:automation});await adminDb.collection('pipeline').doc(f.tenantId).set({tenantId:f.tenantId,stages:getDefaultPipelineStages()});await adminDb.collection('ecommerce_connections').doc(f.connectionId).set({tenantId:f.tenantId,provider:'shopify',status:'active',storeId:f.storeId,storeUrl:'https://'+f.storeId,webhookSecret:'FICTITIOUS_L15_CONNECTION_ONLY'});return f;}
type CommerceFixture=Awaited<ReturnType<typeof commerceFixture>>;
function order(f:CommerceFixture,changes:Record<string,unknown>={}){return {id:f.orderId,name:'#FICTITIOUS',financial_status:'paid',total_price:'100.00',currency:'BRL',created_at:new Date().toISOString(),customer:{id:f.customerId,email:f.email,name:'Fictitious commerce buyer'},line_items:[{title:'Fictitious item',quantity:1,price:'100.00'}],...changes};}
async function sendCommerce(f:CommerceFixture,topic:string,payload:Record<string,unknown>,delivery='delivery_l15_'+run+'_'+ ++seq){const raw=JSON.stringify(payload),r=await commercePost(new Request(await fictitiousShopifyCallback(f,topic),{method:'POST',body:raw,headers:{'content-type':'application/json','x-shopify-topic':topic,'x-shopify-shop-domain':f.storeId,'x-shopify-webhook-id':delivery,'x-shopify-hmac-sha256':createHmac('sha256',process.env.SHOPIFY_CLIENT_SECRET!).update(raw).digest('base64')}}),{params:Promise.resolve({provider:'shopify'})});return {delivery,status:r.status,body:await r.json()};}
async function commerceState(f:CommerceFixture){const result:Record<string,unknown>={};for(const collection of ['ecommerce_connections','ecommerce_orders','ecommerce_customers','ecommerce_events','growth_events','leads','contacts','ecommerce_commercial_actions','lead_tasks','jobs','chat_outbound_jobs','ecommerce_products','kb_docs','ecommerce_abandoned_carts','commerce_resource_state_internal'])result[collection]=(await adminDb.collection(collection).where('tenantId','==',f.tenantId).get()).docs.map(d=>({...d.data(),id:d.id})).sort((a,b)=>a.id.localeCompare(b.id));return JSON.parse(JSON.stringify(result));}

function product(id:string,title:string,price=100,second=20){return {id,title,body_html:'Fictitious ordering control',status:'active',updated_at:time(second),variants:[{sku:'FICTITIOUS',price:String(price),inventory_quantity:price===250?10:1}]};}
function cart(f:CommerceFixture,second:number,recovered=false){return {id:f.orderId+'_cart',total_price:'100.00',currency:'BRL',updated_at:time(second),...(recovered?{completed_at:time(second)}:{}),customer:{id:f.customerId,email:f.email,first_name:'Fictitious'},line_items:[{title:'Fictitious item',quantity:1}],abandoned_checkout_url:'https://fictitious-checkout.invalid/'+f.orderId};}
test('Commerce P10 old product cannot replace newer catalog and knowledge state',()=>evidence('P10-product-order',async d=>{const f=await commerceFixture('product_order'),newer=product(f.orderId,'New current product',250,40),older=product(f.orderId,'Old product',40,10),first=await sendCommerce(f,'products/update',newer),before=await commerceState(f),response=await sendCommerce(f,'products/update',older),after=await commerceState(f);Object.assign(d,{f,newer,older,first,before,response,after});assert.equal(first.status,200);assert.equal(response.status,200);assert.equal(after.ecommerce_products.length,1);assert.equal(after.ecommerce_products[0].name,'New current product');assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.ecommerce_products[0].inventoryQuantity,10);assert.equal(after.kb_docs.length,1);assert.equal(after.kb_docs[0].priceFrom,250);}));
test('Commerce current newer product update changes both catalog and knowledge',()=>evidence('positive-current-product',async d=>{const f=await commerceFixture('current_product'),first=await sendCommerce(f,'products/create',product(f.orderId,'Initial',40,10)),before=await commerceState(f),response=await sendCommerce(f,'products/update',product(f.orderId,'Current',250,40)),after=await commerceState(f);Object.assign(d,{f,first,before,response,after});assert.equal(response.status,200);assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.kb_docs[0].priceFrom,250);}));
test('Commerce O06 old paid order cannot undo newer full refund',()=>evidence('O06-refund-paid',async d=>{const f=await commerceFixture('refund_paid'),paid=await sendCommerce(f,'orders/paid',order(f,{updated_at:time(20)})),refunded=await sendCommerce(f,'orders/updated',order(f,{financial_status:'refunded',status:'refunded',updated_at:time(40)})),before=await commerceState(f),response=await sendCommerce(f,'orders/paid',order(f,{updated_at:time(30)})),after=await commerceState(f);Object.assign(d,{f,paid,refunded,before,response,after});assert.equal(response.status,200);assert.equal(before.ecommerce_customers[0].totalOrders,0);assert.equal(after.ecommerce_orders[0].journeyState,'refunded');assert.equal(after.ecommerce_customers[0].totalOrders,0);assert.equal(after.ecommerce_customers[0].lifetimeValue,0);assert.equal(after.leads[0].commercialState.ecommerceCustomerOrders,0);}));
test('Commerce current full refund preserves financial projection zero',()=>evidence('positive-current-refund',async d=>{const f=await commerceFixture('current_refund'),paid=await sendCommerce(f,'orders/paid',order(f,{updated_at:time(20)})),before=await commerceState(f),response=await sendCommerce(f,'orders/updated',order(f,{financial_status:'refunded',status:'refunded',updated_at:time(40)})),after=await commerceState(f);Object.assign(d,{f,paid,before,response,after});assert.equal(response.status,200);assert.equal(after.ecommerce_customers[0].totalOrders,0);assert.equal(after.ecommerce_customers[0].lifetimeValue,0);assert.equal(after.leads[0].commercialState.ecommerceCustomerOrders,0);}));

test("Shopify purchase is counted once only after a shipped order is paid", () => evidence("shipped-before-payment", async (detail) => {
  const fixture = await commerceFixture("shipped_before_payment");
  const orderedAt = time(5);
  const shippedOrder = order(fixture, {
    created_at: orderedAt,
    updated_at: time(20),
    financial_status: "pending",
    fulfillment_status: "fulfilled",
    fulfillments: [{ tracking_number: "QA-TRACK-001" }],
  });
  const shipped = await sendCommerce(fixture, "orders/updated", shippedOrder);
  const awaitingPayment = await commerceState(fixture);
  Object.assign(detail, { fixture, shipped, awaitingPayment });
  assert.equal(shipped.status, 200);
  assert.equal(awaitingPayment.ecommerce_orders[0].journeyState, "shipped");
  assert.equal(awaitingPayment.leads[0].pipelineStage, "proposta");
  assert.equal(awaitingPayment.ecommerce_customers[0].totalOrders, 0);
  assert.equal(awaitingPayment.ecommerce_customers[0].lifetimeValue, 0);
  assert.equal(awaitingPayment.ecommerce_commercial_actions.some((action: { type: string }) => action.type === "purchase_confirmation"), false);
  assert.ok(awaitingPayment.lead_tasks.some((task: { source: string; status: string }) =>
    task.source === "ecommerce_payment_pending" && task.status === "pending"));

  const paidOrder = { ...shippedOrder, updated_at: time(40), financial_status: "paid" };
  const paid = await sendCommerce(fixture, "orders/paid", paidOrder);
  const replay = await sendCommerce(fixture, "orders/paid", paidOrder, paid.delivery);
  const stale = await sendCommerce(fixture, "orders/updated", { ...shippedOrder, updated_at: time(30) });
  const confirmed = await commerceState(fixture);
  Object.assign(detail, { paid, replay, stale, confirmed });
  for (const result of [paid, replay, stale]) assert.equal(result.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(confirmed.ecommerce_orders.length, 1);
  assert.equal(confirmed.ecommerce_orders[0].paymentStatus, "paid");
  assert.equal(confirmed.ecommerce_orders[0].leadId, awaitingPayment.leads[0].id);
  assert.equal(confirmed.leads[0].pipelineStage, "ganho");
  assert.equal(confirmed.ecommerce_customers[0].totalOrders, 1);
  assert.equal(confirmed.ecommerce_customers[0].lifetimeValue, 100);
  const purchases = confirmed.growth_events.filter((event: { name: string }) => event.name === "purchase_completed");
  const confirmations = confirmed.ecommerce_commercial_actions.filter((action: { type: string }) => action.type === "purchase_confirmation");
  assert.equal(purchases.length, 1);
  assert.equal(confirmations.length, 1);
  assert.ok(confirmed.lead_tasks.some((task: { source: string; status: string }) =>
    task.source === "ecommerce_payment_pending" && task.status === "done"));
  const history = await adminDb.collection("leads").doc(awaitingPayment.leads[0].id).collection("events").get();
  const paymentEvents = history.docs.map((entry) => entry.data()).filter((entry) => entry.type === "ecommerce_order" && entry.title === "Pagamento confirmado");
  assert.equal(paymentEvents.length, 1);
  assert.equal(paymentEvents[0].metadata.paymentStatus, "paid");
  assert.equal(confirmed.chat_outbound_jobs.length, 0);
}));
test('Commerce O11 old abandoned snapshot cannot reopen recovered cart',()=>evidence('O11-cart-order',async d=>{const f=await commerceFixture('cart_order'),first=await sendCommerce(f,'checkouts/create',cart(f,20)),recovered=await sendCommerce(f,'checkouts/update',cart(f,40,true)),before=await commerceState(f),response=await sendCommerce(f,'checkouts/create',cart(f,30)),after=await commerceState(f);Object.assign(d,{f,first,recovered,before,response,after});assert.equal(recovered.status,200);assert.equal(response.status,200);assert.equal(before.ecommerce_abandoned_carts[0].status,'recovered');assert.equal(after.ecommerce_abandoned_carts[0].status,'recovered');assert.equal(after.chat_outbound_jobs.length,0);assert(!after.ecommerce_commercial_actions.some((row:{type:string;status:string})=>row.type==='abandoned_cart_recovery'&&row.status==='pending'));}));
async function sendWoo(f:CommerceFixture,payload:Record<string,unknown>,id:string){const raw=JSON.stringify(payload),r=await commercePost(new Request('http://127.0.0.1/api/webhooks/ecommerce/woocommerce?tenantId='+f.tenantId+'&connectionId='+f.connectionId,{method:'POST',body:raw,headers:{'content-type':'application/json','x-wc-webhook-topic':'product.updated','x-wc-webhook-id':id,'x-wc-webhook-signature':createHmac('sha256','FICTITIOUS_L15_CONNECTION_ONLY').update(raw).digest('base64')}}),{params:Promise.resolve({provider:'woocommerce'})});return {status:r.status,body:await r.json()};}
test('WooCommerce W05 old delivery replay cannot replace newer product',()=>evidence('W05-woo-replay',async d=>{const f=await commerceFixture('woo_replay');await adminDb.collection('ecommerce_connections').doc(f.connectionId).update({provider:'woocommerce',storeUrl:'https://fictitious-woo.invalid'});const older={id:f.orderId,name:'Old Woo product',price:'40.00',status:'publish',date_modified_gmt:'2026-11-01T12:00:10'},newer={...older,name:'Current Woo product',price:'250.00',date_modified_gmt:'2026-11-01T12:00:40'},oldId='woo_old_'+run,first=await sendWoo(f,older,oldId),second=await sendWoo(f,newer,'woo_new_'+run),before=await commerceState(f),response=await sendWoo(f,older,oldId),after=await commerceState(f);Object.assign(d,{f,older,newer,first,second,before,response,after});assert.equal(response.status,200);assert.equal(after.ecommerce_products.length,1);assert.equal(after.ecommerce_products[0].name,'Current Woo product');assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.kb_docs[0].priceFrom,250);}));
test('Commerce S06 delayed original Shopify API sync cannot overwrite newer webhook',()=>evidence('S06-sync-webhook',async d=>{const f=await commerceFixture('sync_webhook');await adminDb.collection('ecommerce_connections').doc(f.connectionId).update({apiCredentials:storeCommerceCredentials({accessToken:'FICTITIOUS_L16_ACCESS_ONLY'})});const originalFetch=globalThis.fetch,originalLookup=dns.lookup;let release!:()=>void,arrived!:()=>void,deadlineExpired=false;const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{arrived=r;}),timer=setTimeout(()=>{deadlineExpired=true;release();},10000),transport:unknown[]=[];dns.lookup=(async(host:string,options:{all?:boolean})=>{if(host===f.storeId)return options?.all?[{address:'203.0.113.42',family:4}]:{address:'203.0.113.42',family:4};return Reflect.apply(originalLookup,dns,[host,options]);})as typeof dns.lookup;syncBuiltinESMExports();globalThis.fetch=async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{const url=new URL(input instanceof Request?input.url:String(input));if(url.hostname!==f.storeId)return originalFetch(input,init);assert.equal(url.protocol,'https:');assert.equal(url.pathname,'/admin/api/2026-07/graphql.json');const body=JSON.parse(String(init?.body||'{}'));transport.push({host:url.hostname,path:url.pathname,query:body.query,simulated:true});if(String(body.query).includes('AltumCommerceSync')){arrived();await gate;return Response.json({data:{products:{nodes:[{id:f.orderId,title:'Old API product',updatedAt:time(10),descriptionHtml:'Fictitious',status:'ACTIVE',tags:[],variants:{nodes:[{price:'40.00',inventoryQuantity:1}]}}]},orders:{nodes:[]}}});}assert(String(body.query).includes('AltumAbandonedCheckouts'));return Response.json({data:{abandonedCheckouts:{nodes:[]}}});};try{const before=await commerceState(f),pending=syncCommerceConnection({tenantId:f.tenantId,connectionId:f.connectionId,actor:{id:'fictitious-operator',source:'user'},limit:10});await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('LAB sync request not reached')),5000))]);const webhook=await sendCommerce(f,'products/update',product(f.orderId,'New live webhook',250,40)),afterWebhook=await commerceState(f);assert(!deadlineExpired);release();const syncResult=await pending,after=await commerceState(f);Object.assign(d,{f,before,webhook,afterWebhook,syncResult,after,transport,deadlineExpired,limit:'Same local resource representation intentionally selected to isolate ordering. Numeric REST/GID canonicalization remains outside this control.'});assert.equal(webhook.status,200);assert.equal(after.ecommerce_products.length,1);assert.equal(after.ecommerce_products[0].name,'New live webhook');assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.kb_docs[0].priceFrom,250);}finally{release();clearTimeout(timer);globalThis.fetch=originalFetch;dns.lookup=originalLookup;syncBuiltinESMExports();}}));
function catalogOnly(value:Awaited<ReturnType<typeof commerceState>>){return {products:value.ecommerce_products.map((row:Record<string,unknown>)=>Object.fromEntries(Object.entries(row).filter(([key])=>key!=='providerOrder'))),knowledge:value.kb_docs};}
test('Commerce product equal-clock contradiction holds the last catalog and knowledge fact',()=>evidence('product-equal-clock-hold',async d=>{
 const f=await commerceFixture('product_equal_clock');assert.equal((await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20))).status,200);const before=await commerceState(f),response=await sendCommerce(f,'products/update',product(f.orderId,'Conflicting',250,20)),after=await commerceState(f);
 Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,true);assert.equal(response.body.completed,false);assert.equal(response.body.processingState,'reconciliation_required');assert.deepEqual(catalogOnly(after),catalogOnly(before));assert.equal(after.ecommerce_products[0].providerOrder.fact.fingerprint,before.ecommerce_products[0].providerOrder.fact.fingerprint);assert.equal(after.ecommerce_connections[0].productCount,before.ecommerce_connections[0].productCount);
}));
test('Commerce product missing resource clock does not borrow creation or arrival time',()=>evidence('product-missing-clock',async d=>{
 const f=await commerceFixture('product_missing_clock');await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20));const before=await commerceState(f),payload={...product(f.orderId,'Unordered',250,40),updated_at:undefined,created_at:'2099-01-01T00:00:00Z'},response=await sendCommerce(f,'products/update',payload),after=await commerceState(f);
 Object.assign(d,{f,payload,before,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(catalogOnly(after),catalogOnly(before));
}));
test('Commerce product held replay and later delivery cannot clear reconciliation',()=>evidence('product-held-replay',async d=>{
 const f=await commerceFixture('product_held_replay');await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20));const payload=product(f.orderId,'Conflict',250,20),delivery='held_'+run+'_'+ ++seq;await sendCommerce(f,'products/update',payload,delivery);const before=await commerceState(f),replay=await sendCommerce(f,'products/update',payload,delivery),afterReplay=await commerceState(f),later=await sendCommerce(f,'products/update',product(f.orderId,'Later',250,50)),after=await commerceState(f);
 Object.assign(d,{f,before,replay,afterReplay,later,after});assert.equal(replay.body.requiresReconciliation,true);assert.equal(later.body.requiresReconciliation,true);assert.deepEqual(catalogOnly(afterReplay),catalogOnly(before));assert.deepEqual(catalogOnly(after),catalogOnly(before));assert.equal(after.ecommerce_products[0].providerOrder.fact.fingerprint,before.ecommerce_products[0].providerOrder.fact.fingerprint);
}));
test('Commerce product same fact without a clock does not rewrite catalog or knowledge timestamps',()=>evidence('product-same-fact',async d=>{
 const f=await commerceFixture('product_same_fact');await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20));const before=await commerceState(f),response=await sendCommerce(f,'products/update',{...product(f.orderId,'Proven',100,40),updated_at:undefined}),after=await commerceState(f);
 Object.assign(d,{f,before,response,after});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,false);assert.deepEqual(after.ecommerce_products,before.ecommerce_products);assert.deepEqual(after.kb_docs,before.kb_docs);assert.equal(after.ecommerce_connections[0].productCount,before.ecommerce_connections[0].productCount);
}));
test('Commerce product atomic failure leaves no catalog-only write and a new valid delivery recovers both',()=>evidence('product-atomic-failure',async d=>{
 const f=await commerceFixture('product_atomic');await fictitiousShopifyCallback(f,'products/update');const payload=product(f.orderId,'Atomic',250,40),delivery='atomic_'+run+'_'+ ++seq,before=await commerceState(f),original=adminDb.runTransaction.bind(adminDb);let injected=false;
 adminDb.runTransaction=(async(callback,options)=>original(async tx=>{const result=await callback(tx);if(!injected&&result&&typeof result==='object'&&'decision'in result&&result.decision==='apply'){injected=true;throw new Error('FICTITIOUS_BEFORE_CATALOG_KNOWLEDGE_COMMIT');}return result;},options))as typeof adminDb.runTransaction;
 let first:Awaited<ReturnType<typeof sendCommerce>>;try{first=await sendCommerce(f,'products/update',payload,delivery);}finally{adminDb.runTransaction=original;}
 const failed=await commerceState(f),replay=await sendCommerce(f,'products/update',payload,delivery),afterReplay=await commerceState(f),fresh=await sendCommerce(f,'products/update',payload),after=await commerceState(f);Object.assign(d,{f,before,first,failed,replay,afterReplay,fresh,after,injected});assert(injected);assert.equal(first.status,500);assert.deepEqual(catalogOnly(failed),catalogOnly(before));assert.equal(replay.body.requiresReconciliation,true);assert.deepEqual(catalogOnly(afterReplay),catalogOnly(before));assert.equal(fresh.status,200);assert.equal(after.ecommerce_products.length,1);assert.equal(after.kb_docs.length,1);assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.kb_docs[0].priceFrom,250);
}));
test('Commerce product concurrent versions retain the newest catalog and one knowledge projection',()=>evidence('product-concurrent-versions',async d=>{
 const f=await commerceFixture('product_concurrent');await fictitiousShopifyCallback(f,'products/update');const before=await commerceState(f),responses=await Promise.all([30,10,40,20].map(second=>sendCommerce(f,'products/update',product(f.orderId,'Version '+second,second===40?250:second,second)))),after=await commerceState(f);Object.assign(d,{f,before,responses,after});assert(responses.every(r=>r.status===200));assert.equal(after.ecommerce_products.length,1);assert.equal(after.kb_docs.length,1);assert.equal(after.ecommerce_products[0].name,'Version 40');assert.equal(after.ecommerce_products[0].priceFrom,250);assert.equal(after.kb_docs[0].priceFrom,250);assert.equal(after.ecommerce_products[0].providerOrder.fact.occurredAtMs,Date.parse(time(40)));
}));
test('Commerce product delayed older transaction cannot overwrite a newer committed event',()=>evidence('product-delayed-transaction',async d=>{
 const f=await commerceFixture('product_delayed');await fictitiousShopifyCallback(f,'products/update');const context=new AsyncLocalStorage<string>(),original=adminDb.runTransaction.bind(adminDb);let calls=0,paused=false,expired=false,release!:()=>void,arrived!:()=>void;const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{arrived=r;}),timer=setTimeout(()=>{expired=true;release();},10000);
 adminDb.runTransaction=(async(callback,options)=>{if(context.getStore()==='older'&&++calls===4){paused=true;arrived();await gate;}return original(callback,options);})as typeof adminDb.runTransaction;
 try{const before=await commerceState(f),pending=context.run('older',()=>sendCommerce(f,'products/update',product(f.orderId,'Old delayed',40,10)));await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('LAB product barrier not reached')),5000))]);const current=await sendCommerce(f,'products/update',product(f.orderId,'Current committed',250,40)),afterCurrent=await commerceState(f);assert(!expired,'LAB pause must hold no Firestore transaction/read locks');release();const old=await pending,after=await commerceState(f);Object.assign(d,{f,before,current,afterCurrent,old,after,paused,expired,interleaving:'Pause before product transaction invocation; newer handler completes, then older transaction begins'});assert(paused);assert.equal(current.status,200);assert.equal(old.status,200);assert.equal(after.ecommerce_products[0].name,'Current committed');assert.deepEqual(catalogOnly(after),catalogOnly(afterCurrent));}finally{release();clearTimeout(timer);adminDb.runTransaction=original;context.disable();}
}));
test('Commerce product legacy without an ordering anchor is preserved for controlled reconciliation',()=>evidence('product-unversioned-legacy',async d=>{
 const f=await commerceFixture('product_legacy');await sendCommerce(f,'products/update',product(f.orderId,'Legacy proven',100,20));const initial=await commerceState(f);await adminDb.collection('ecommerce_products').doc(initial.ecommerce_products[0].id).update({providerOrder:FieldValue.delete()});const before=await commerceState(f),response=await sendCommerce(f,'products/update',product(f.orderId,'Unproven replacement',250,40)),after=await commerceState(f);Object.assign(d,{f,before,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(catalogOnly(after),catalogOnly(before));assert.equal(after.ecommerce_products[0].providerOrder.fact,null);
}));
test('Commerce product duplicate legacy knowledge rows require review without rewriting either',()=>evidence('product-duplicate-knowledge',async d=>{
 const f=await commerceFixture('product_duplicate_kb');await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20));const initial=await commerceState(f),kb=await adminDb.collection('kb_docs').doc(initial.kb_docs[0].id).get();await adminDb.collection('kb_docs').doc().set(kb.data()!);const before=await commerceState(f),response=await sendCommerce(f,'products/update',product(f.orderId,'Conflicting',250,40)),after=await commerceState(f);Object.assign(d,{f,before,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(catalogOnly(after),catalogOnly(before));assert.equal(after.kb_docs.length,2);
}));
test('Commerce product malformed cursor cannot authorize a change or be silently overwritten',()=>evidence('product-malformed-cursor',async d=>{
 const f=await commerceFixture('product_bad_cursor');await sendCommerce(f,'products/update',product(f.orderId,'Proven',100,20));const initial=await commerceState(f),ref=adminDb.collection('ecommerce_products').doc(initial.ecommerce_products[0].id);await ref.update({'providerOrder.fact.fingerprint':'not-a-proof'});const before=await commerceState(f),response=await sendCommerce(f,'products/update',product(f.orderId,'Unproven',250,40)),after=await commerceState(f);Object.assign(d,{f,before,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(after.ecommerce_products,before.ecommerce_products);assert.deepEqual(after.kb_docs,before.kb_docs);
}));

function business(value:Awaited<ReturnType<typeof commerceState>>){return Object.fromEntries(['ecommerce_orders','ecommerce_customers','growth_events','leads','contacts','ecommerce_commercial_actions','lead_tasks','jobs','chat_outbound_jobs','ecommerce_abandoned_carts'].map(key=>[key,value[key]]));}
async function leadEvents(f:CommerceFixture){const leads=await adminDb.collection('leads').where('tenantId','==',f.tenantId).get();const rows=await Promise.all(leads.docs.map(async lead=>(await lead.ref.collection('events').get()).docs.map(event=>({id:event.id,leadId:lead.id,...event.data()}))));return JSON.parse(JSON.stringify(rows.flat().sort((a,b)=>(a.leadId+a.id).localeCompare(b.leadId+b.id))));}
function cursor(value:Awaited<ReturnType<typeof commerceState>>,kind='order'){return value.commerce_resource_state_internal.find((row:{kind:string})=>row.kind===kind);}
test('L16 turn equal order clocks retain finance, CRM, tasks and actions for reconciliation',()=>evidence('turn-equal-order-clock',async d=>{
 const f=await commerceFixture('turn_equal'),paid=order(f,{created_at:time(1),updated_at:time(20)});assert.equal((await sendCommerce(f,'orders/paid',paid)).status,200);
 const before=await commerceState(f),eventsBefore=await leadEvents(f),response=await sendCommerce(f,'orders/updated',{...paid,status:'refunded',financial_status:'refunded'}),after=await commerceState(f),eventsAfter=await leadEvents(f);
 Object.assign(d,{f,before,eventsBefore,response,after,eventsAfter});assert.equal(response.status,200);assert.equal(response.body.requiresReconciliation,true);assert.equal(response.body.completed,false);assert.deepEqual(business(after),business(before));assert.deepEqual(eventsAfter,eventsBefore);assert.equal(cursor(after).status,'reconciliation_required');assert.deepEqual(cursor(after).fact,cursor(before).fact);
}));
test('L16 turn missing resource clock cannot substitute creation or receipt time for order changes',()=>evidence('turn-missing-order-clock',async d=>{
 const f=await commerceFixture('turn_missing'),paid=order(f,{created_at:time(1),updated_at:time(20)});await sendCommerce(f,'orders/paid',paid);const before=await commerceState(f),incoming={...paid,financial_status:'refunded',status:'refunded',created_at:'2099-01-01T00:00:00Z',updated_at:undefined},response=await sendCommerce(f,'orders/updated',incoming),after=await commerceState(f);
 Object.assign(d,{f,before,incoming,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));
}));
test('L16 turn identical paid fact does not re-run intake, CRM or commercial consumers',()=>evidence('turn-same-order-fact',async d=>{
 const f=await commerceFixture('turn_same'),paid=order(f,{created_at:time(1),updated_at:time(20)});await sendCommerce(f,'orders/paid',paid);const before=await commerceState(f),eventsBefore=await leadEvents(f),response=await sendCommerce(f,'orders/updated',{...paid,updated_at:undefined}),after=await commerceState(f),eventsAfter=await leadEvents(f);
 Object.assign(d,{f,before,eventsBefore,response,after,eventsAfter});assert.equal(response.body.completed,true);assert.equal(response.body.requiresReconciliation,false);assert.deepEqual(business(after),business(before));assert.deepEqual(eventsAfter,eventsBefore);assert.deepEqual(cursor(after).fact,cursor(before).fact);
}));
test('L16 turn held order replay and later snapshot do not remove reconciliation',()=>evidence('turn-held-order-replay',async d=>{
 const f=await commerceFixture('turn_held'),paid=order(f,{created_at:time(1),updated_at:time(20)});await sendCommerce(f,'orders/paid',paid);const changed={...paid,financial_status:'refunded',status:'refunded'},delivery='held_order_'+run+'_'+ ++seq;await sendCommerce(f,'orders/updated',changed,delivery);
 const before=await commerceState(f),replay=await sendCommerce(f,'orders/updated',changed,delivery),later=await sendCommerce(f,'orders/updated',{...changed,updated_at:time(50)}),after=await commerceState(f);
 Object.assign(d,{f,before,replay,later,after});assert.equal(replay.body.requiresReconciliation,true);assert.equal(later.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));assert.deepEqual(cursor(after).fact,cursor(before).fact);
}));
test('L16 turn serializes downstream completion and recovers a busy refund through the original ready consumer',()=>evidence('turn-downstream-busy-recovery',async d=>{
 const f=await commerceFixture('turn_downstream');await fictitiousShopifyCallback(f,'orders/paid');const ctx=new AsyncLocalStorage<string>(),original=adminDb.runTransaction.bind(adminDb);let paused=false,expired=false,release!:()=>void,arrived!:()=>void;
 const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{arrived=r;}),timer=setTimeout(()=>{expired=true;release();},15000);
 adminDb.runTransaction=(async(callback,options)=>{const result=await original(callback,options);if(ctx.getStore()==='older'&&!paused&&result&&typeof result==='object'&&'previouslyPaid'in result){paused=true;arrived();await gate;}return result;})as typeof adminDb.runTransaction;
 try{const pending=ctx.run('older',()=>sendCommerce(f,'orders/paid',order(f,{created_at:time(1),updated_at:time(20)})));await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('LAB committed order barrier not reached')),5000))]);
  const beforeBusy=await commerceState(f),refund=order(f,{created_at:time(1),updated_at:time(40),financial_status:'refunded',status:'refunded'}),delivery='busy_refund_'+run+'_'+ ++seq,newer=await sendCommerce(f,'orders/updated',refund,delivery),afterBusy=await commerceState(f);
  assert(!expired);assert.equal(newer.status,503);assert.equal(newer.body.retryable,true);assert.equal(newer.body.processingState,'ready');assert.equal(newer.body.completed,false);assert.deepEqual(business(afterBusy),business(beforeBusy));
  release();const older=await pending,worker=await processPendingShopifyOccurrences({tenantId:f.tenantId,limit:5}),after=await commerceState(f),replay=await sendCommerce(f,'orders/updated',refund,delivery),afterReplay=await commerceState(f);
  Object.assign(d,{f,beforeBusy,newer,afterBusy,older,worker,after,replay,afterReplay,paused,expired,interleaving:'Older financial transaction already committed, no DB locks; commercial callback paused; newer event deferred before any business; original ready consumer resumed it after older completed'});
  assert.equal(older.status,200);assert.equal(worker.completed,1);assert.equal(after.ecommerce_orders[0].journeyState,'refunded');assert.equal(after.ecommerce_customers[0].totalOrders,0);assert.equal(after.leads[0].commercialState.ecommerceCustomerOrders,0);assert.equal(cursor(after).status,'observed');assert.equal(replay.body.replayed,true);assert.deepEqual(business(afterReplay),business(after));
 }finally{release();clearTimeout(timer);adminDb.runTransaction=original;ctx.disable();}
}));
test('L16 turn delayed older claim cannot execute CRM after a newer completed refund',()=>evidence('turn-delayed-old-claim',async d=>{
 const f=await commerceFixture('turn_old_claim');await fictitiousShopifyCallback(f,'orders/paid');const ctx=new AsyncLocalStorage<string>(),original=adminDb.runTransaction.bind(adminDb);let calls=0,paused=false,expired=false,release!:()=>void,arrived!:()=>void;
 const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{arrived=r;}),timer=setTimeout(()=>{expired=true;release();},12000);
 adminDb.runTransaction=(async(callback,options)=>{if(ctx.getStore()==='older'&&++calls===3){paused=true;arrived();await gate;}return original(callback,options);})as typeof adminDb.runTransaction;
 try{const pending=ctx.run('older',()=>sendCommerce(f,'orders/paid',order(f,{created_at:time(1),updated_at:time(20)})));await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('LAB pre-resource claim barrier not reached')),5000))]);
  const current=await sendCommerce(f,'orders/updated',order(f,{created_at:time(1),updated_at:time(40),financial_status:'refunded',status:'refunded'})),beforeOld=await commerceState(f),eventsBefore=await leadEvents(f);assert(!expired);release();const old=await pending,after=await commerceState(f),eventsAfter=await leadEvents(f);
  Object.assign(d,{f,current,beforeOld,old,after,eventsBefore,eventsAfter,paused,expired});assert(paused);assert.equal(current.status,200);assert.equal(old.status,200);assert.deepEqual(business(after),business(beforeOld));assert.deepEqual(eventsAfter,eventsBefore);assert.equal(after.ecommerce_orders[0].journeyState,'refunded');
 }finally{release();clearTimeout(timer);adminDb.runTransaction=original;ctx.disable();}
}));
test('L16 turn failed first atomic accounting write releases exclusion without replaying an uncertain source',()=>evidence('turn-pristine-financial-failure',async d=>{
 const f=await commerceFixture('turn_pristine');await fictitiousShopifyCallback(f,'orders/paid');const payload=order(f,{created_at:time(1),updated_at:time(20)}),original=adminDb.runTransaction.bind(adminDb);let injected=false;
 adminDb.runTransaction=(async(callback,options)=>original(async tx=>{const result=await callback(tx);if(!injected&&result&&typeof result==='object'&&'previouslyPaid'in result){injected=true;throw new Error('FICTITIOUS_BEFORE_ORDER_CUSTOMER_COMMIT');}return result;},options))as typeof adminDb.runTransaction;
 let first:Awaited<ReturnType<typeof sendCommerce>>;try{first=await sendCommerce(f,'orders/paid',payload);}finally{adminDb.runTransaction=original;}
 const failed=await commerceState(f),second=await sendCommerce(f,'orders/updated',payload),after=await commerceState(f);Object.assign(d,{f,first,failed,second,after,injected});assert(injected);assert.equal(first.status,500);assert.equal(failed.ecommerce_orders.length,0);assert.equal(failed.ecommerce_customers.length,0);assert.equal(failed.commerce_resource_state_internal.length,0);assert.equal(second.body.completed,true);assert.equal(after.ecommerce_customers[0].totalOrders,1);assert.equal(after.leads[0].commercialState.ecommerceCustomerOrders,1);
}));
test('L16 turn lost accounting acknowledgement holds partial effects instead of running a newer event',()=>evidence('turn-lost-financial-ack',async d=>{
 const f=await commerceFixture('turn_lost_ack');await fictitiousShopifyCallback(f,'orders/paid');const original=adminDb.runTransaction.bind(adminDb);let injected=false;
 adminDb.runTransaction=(async(callback,options)=>{const result=await original(callback,options);if(!injected&&result&&typeof result==='object'&&'previouslyPaid'in result){injected=true;throw new Error('FICTITIOUS_ORDER_CUSTOMER_ACK_LOST');}return result;})as typeof adminDb.runTransaction;
 let first:Awaited<ReturnType<typeof sendCommerce>>;try{first=await sendCommerce(f,'orders/paid',order(f,{created_at:time(1),updated_at:time(20)}));}finally{adminDb.runTransaction=original;}
 const partial=await commerceState(f),newer=await sendCommerce(f,'orders/updated',order(f,{created_at:time(1),updated_at:time(40),financial_status:'refunded',status:'refunded'})),after=await commerceState(f);
 Object.assign(d,{f,first,partial,newer,after,injected,limit:'Finance/customer commit proved by durable nonce receipt; CRM did not start. Explicit reconciliation required; no automatic recovery claimed.'});assert(injected);assert.equal(first.status,500);assert.equal(partial.ecommerce_orders.length,1);assert.equal(partial.leads.length,0);assert.equal(cursor(partial).status,'reconciliation_required');assert.equal(newer.body.requiresReconciliation,true);assert.deepEqual(business(after),business(partial));
}));
test('L16 turn an expired claim is not stolen and cannot begin its atomic order write',()=>evidence('turn-expired-before-write',async d=>{
 const f=await commerceFixture('turn_expired');await fictitiousShopifyCallback(f,'orders/paid');const ctx=new AsyncLocalStorage<string>(),original=adminDb.runTransaction.bind(adminDb);let calls=0,paused=false,expired=false,release!:()=>void,arrived!:()=>void;
 const gate=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{arrived=r;}),timer=setTimeout(()=>{expired=true;release();},12000);
 adminDb.runTransaction=(async(callback,options)=>{if(ctx.getStore()==='older'&&++calls===5){paused=true;arrived();await gate;}return original(callback,options);})as typeof adminDb.runTransaction;
 try{const pending=ctx.run('older',()=>sendCommerce(f,'orders/paid',order(f,{created_at:time(1),updated_at:time(20)})));await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('LAB pre-finance barrier not reached')),5000))]);
  const before=await commerceState(f),row=cursor(before);assert.equal(row.status,'processing');await adminDb.collection('commerce_resource_state_internal').doc(row.id).update({leaseUntil:new Date(Date.now()-1)});
  const newer=await sendCommerce(f,'orders/updated',order(f,{created_at:time(1),updated_at:time(40)})),held=await commerceState(f);assert(!expired);release();const old=await pending,after=await commerceState(f);
  Object.assign(d,{f,before,newer,held,old,after,paused,expired,fixtureAction:'Expire only fictitious resource lease, not Windows process or provider time'});assert.equal(newer.body.requiresReconciliation,true);assert.equal(old.status,500);assert.equal(after.ecommerce_orders.length,0);assert.equal(after.leads.length,0);assert.equal(cursor(after).status,'reconciliation_required');
 }finally{release();clearTimeout(timer);adminDb.runTransaction=original;ctx.disable();}
}));
test('L16 turn original abandoned-checkout sync cannot reopen a cart after native recovery or recreate CRM actions',()=>evidence('turn-internal-abandoned-recovery',async d=>{
 const f=await commerceFixture('turn_abandoned');await fictitiousShopifyCallback(f,'checkouts/update');
 const first=await processEcommerceSyncEvent({tenantId:f.tenantId,connectionId:f.connectionId,provider:'shopify',event:{topic:'checkouts/abandoned',externalEventId:'sync_cart_'+f.orderId,payload:cart(f,20)}}),abandoned=await commerceState(f);
 assert.equal(abandoned.ecommerce_abandoned_carts[0].status,'abandoned');assert.equal(abandoned.leads.length,1);assert(abandoned.ecommerce_commercial_actions.some((r:{type:string;status:string})=>r.type==='abandoned_cart_recovery'&&r.status==='pending'));
 const recovered=await sendCommerce(f,'checkouts/update',cart(f,40,true)),beforeOld=await commerceState(f),eventsBefore=await leadEvents(f),old=await processEcommerceSyncEvent({tenantId:f.tenantId,connectionId:f.connectionId,provider:'shopify',event:{topic:'checkouts/abandoned',externalEventId:'sync_cart_'+f.orderId,payload:cart(f,30)}}),after=await commerceState(f),eventsAfter=await leadEvents(f);
 Object.assign(d,{f,first,abandoned,recovered,beforeOld,old,after,eventsBefore,eventsAfter});assert.equal(recovered.status,200);assert.equal(after.ecommerce_abandoned_carts[0].status,'recovered');assert.deepEqual(business(after),business(beforeOld));assert.deepEqual(eventsAfter,eventsBefore);assert.equal(after.chat_outbound_jobs.length,0);assert(!after.ecommerce_commercial_actions.some((r:{type:string;status:string})=>r.type==='abandoned_cart_recovery'&&r.status==='pending'));
}));
test('L16 turn WooCommerce orders use their own resource clock and signature contract',()=>evidence('turn-woo-order-clock',async d=>{
 const f=await commerceFixture('turn_woo_order');await adminDb.collection('ecommerce_connections').doc(f.connectionId).update({provider:'woocommerce',storeUrl:'https://fictitious-woo.invalid'});
 const send=async(payload:Record<string,unknown>,delivery:string)=>{const raw=JSON.stringify(payload),r=await commercePost(new Request('http://127.0.0.1/api/webhooks/ecommerce/woocommerce?tenantId='+f.tenantId+'&connectionId='+f.connectionId,{method:'POST',body:raw,headers:{'content-type':'application/json','x-wc-webhook-topic':'order.updated','x-wc-webhook-id':delivery,'x-wc-webhook-signature':createHmac('sha256','FICTITIOUS_L15_CONNECTION_ONLY').update(raw).digest('base64')}}),{params:Promise.resolve({provider:'woocommerce'})});return {status:r.status,body:await r.json()};};
 const paid=order(f,{created_at:time(1),date_modified_gmt:'2026-11-01T12:00:20'}),first=await send(paid,'woo_turn_paid_'+run),refund=await send({...paid,financial_status:'refunded',status:'refunded',date_modified_gmt:'2026-11-01T12:00:40'},'woo_turn_refund_'+run),before=await commerceState(f),old=await send({...paid,date_modified_gmt:'2026-11-01T12:00:30'},'woo_turn_old_'+run),after=await commerceState(f);
 Object.assign(d,{f,first,refund,before,old,after});assert.equal(first.status,200);assert.equal(refund.status,200);assert.equal(old.status,200);assert.equal(after.ecommerce_orders[0].journeyState,'refunded');assert.deepEqual(business(after),business(before));assert.equal(cursor(after).fact.clockDomain,'commerce:woocommerce:absolute');
}));
test('L16 turn malformed resource cursor is evidence to review, never authority to overwrite business',()=>evidence('turn-malformed-resource-cursor',async d=>{
 const f=await commerceFixture('turn_bad_cursor'),paid=order(f,{created_at:time(1),updated_at:time(20)});await sendCommerce(f,'orders/paid',paid);const initial=await commerceState(f),id=cursor(initial).id;await adminDb.collection('commerce_resource_state_internal').doc(id).update({protocolVersion:99});const before=await commerceState(f),response=await sendCommerce(f,'orders/updated',{...paid,updated_at:time(40),status:'refunded',financial_status:'refunded'}),after=await commerceState(f);
 Object.assign(d,{f,before,response,after});assert.equal(response.body.requiresReconciliation,true);assert.deepEqual(business(after),business(before));assert.deepEqual(after.commerce_resource_state_internal,before.commerce_resource_state_internal);
}));

test("cancelled paid Shopify order closes pending actions and cannot be revived by an older paid snapshot", () => evidence("cancelled-paid-replay", async detail => {
  const fixture = await commerceFixture("cancelled_paid_replay");
  const paidOrder = order(fixture, { created_at: time(1), updated_at: time(20) });
  assert.equal((await sendCommerce(fixture, "orders/paid", paidOrder)).status, 200);
  const cancelledOrder = { ...paidOrder, updated_at: time(40), cancelled_at: time(40) };
  const cancelled = await sendCommerce(fixture, "orders/cancelled", cancelledOrder);
  const replay = await sendCommerce(fixture, "orders/cancelled", cancelledOrder, cancelled.delivery);
  const stale = await sendCommerce(fixture, "orders/paid", { ...paidOrder, updated_at: time(30) });
  const current = await commerceState(fixture);
  Object.assign(detail, { fixture, cancelled, replay, stale, current });
  assert.equal(cancelled.status, 200); assert.equal(replay.status, 200); assert.equal(stale.status, 200);
  assert.equal(current.ecommerce_orders[0].journeyState, "cancelled");
  assert.equal(current.ecommerce_customers[0].totalOrders, 0);
  assert.equal(current.ecommerce_customers[0].lifetimeValue, 0);
  assert.equal(current.leads[0].pipelineStage, "perdido");
  assert.equal(current.ecommerce_commercial_actions.some((action: {status: string}) => action.status === "pending"), false);
}));

test("partial Shopify refund preserves a single purchase without creating another purchase confirmation", () => evidence("partial-refund-replay", async detail => {
  const fixture = await commerceFixture("partial_refund_replay");
  const paidOrder = order(fixture, { created_at: time(1), updated_at: time(20) });
  assert.equal((await sendCommerce(fixture, "orders/paid", paidOrder)).status, 200);
  const partial = { ...paidOrder, updated_at: time(40), financial_status: "partially_refunded" };
  const response = await sendCommerce(fixture, "orders/updated", partial);
  const before = await commerceState(fixture);
  const replay = await sendCommerce(fixture, "orders/updated", partial, response.delivery);
  const after = await commerceState(fixture);
  Object.assign(detail, { fixture, response, replay, before, after });
  assert.equal(response.status, 200); assert.equal(replay.status, 200);
  assert.equal(after.ecommerce_orders[0].journeyState, "partially_refunded");
  assert.equal(after.ecommerce_customers[0].totalOrders, 1);
  assert.equal(after.ecommerce_commercial_actions.filter((action: {type: string}) => action.type === "purchase_confirmation").length, 1);
  assert.deepEqual(business(after), business(before));
}));

after(async()=>{await adminDb.terminate();});
