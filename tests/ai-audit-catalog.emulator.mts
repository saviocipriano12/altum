import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

test("Diagnóstico local de intenção e catálogo", async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
  assert.ok(!process.env.FIREBASE_SERVICE_ACCOUNT_KEY && !process.env.GOOGLE_APPLICATION_CREDENTIALS);
  process.env.SECRET_ENCRYPTION_KEY = "27".repeat(32);
  process.env.SHOPIFY_LIVE_CATALOG_MODE = "live";
  const id = `model_led_${randomUUID().replaceAll("-", "")}`;
  const tenantId = `${id}_tenant`, connectionId = `${id}_connection`, store = `${id.replaceAll("_", "-")}.myshopify.com`;
  process.env.SHOPIFY_LIVE_CATALOG_STORES = store;
  const { adminDb: db } = await import("../app/lib/server/firebase-admin.ts");
  const { lookupConversationCatalog, saveConversationCatalogInterest } = await import("../lib/server/commerce/conversation-catalog.ts");
  const { allTenantModules } = await import("../lib/tenant-entitlements.ts");
  const { storeCommerceCredentials } = await import("../lib/server/commerce/registry.ts");
  const fetchBefore = globalThis.fetch, dnsBefore = dns.lookup;
  const requests: Array<Record<string, unknown>> = [];
  const price = "149.90";
  dns.lookup = (async (host: string) => { assert.equal(host, store); return [{ address: "203.0.113.27", family: 4 }]; }) as unknown as typeof dns.lookup;
  syncBuiltinESMExports();
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url)); assert.equal(target.hostname, store);
    const body = JSON.parse(String(init?.body)); assert.match(body.query, /^query Altum(?:Live|ExactVariantMedia|ExactProductMedia)/); assert.doesNotMatch(body.query, /\bmutation\b/);
    requests.push(body.variables);
    if (body.query.includes("AltumExactProductMedia")) return Response.json({data:{product:{
      id:body.variables.id, status:"ACTIVE", options:[{name:"Tamanho"}],
      media:{pageInfo:{hasNextPage:false},nodes:[{id:"gid://shopify/MediaImage/900",image:{url:"https://fictional.invalid/second.jpg"}}]},
    }}});
    if (body.query.includes("AltumExactVariantMedia")) return Response.json({ data: { productVariant: {
      id: "gid://shopify/ProductVariant/9011", product: { id: "gid://shopify/Product/901", status: "ACTIVE", options: [{ name: "Tamanho" }],
        media: { pageInfo: { hasNextPage: false }, nodes: [{ id: "gid://shopify/MediaImage/800", image: { url: "https://fictional.invalid/photo.jpg" } }] } },
      media: { pageInfo: { hasNextPage: false }, nodes: [] } } } });
    const scoped = /title:(aurora|horizonte)/i.test(body.variables.query || "");
    if (scoped) assert.match(body.variables.query,/title:camisa/i);
    else if (!body.variables.query) assert.ok(["gid://shopify/Product/901","gid://shopify/Product/902"].includes(body.variables.id));
    else assert.equal(body.variables.query, "status:active", "browse reads one bounded active catalog sample without guessed product names");
    const product = {
      id: body.variables.id?.endsWith("/902") ? "gid://shopify/Product/902":"gid://shopify/Product/901", title: body.variables.id?.endsWith("/902")?"Camisa Aurora Uniforme 3":"Camisa Aurora preta", status: "ACTIVE", onlineStoreUrl: "https://fictional.invalid/products/aurora",
      variants: { pageInfo: { hasNextPage: false }, nodes: ["M", "G", "GG"].map((size, index) => ({
        id: `gid://shopify/ProductVariant/${9010 + index}`, title: size, price, selectedOptions: [{ name: "Tamanho", value: size }],
        availableForSale: true, inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY",
      })) },
    };
    if (/title:horizonte/i.test(body.variables.query || "")) {
      return Response.json({data:{shop:{currencyCode:"BRL"},products:{pageInfo:{hasNextPage:false},
        nodes:[{...product,id:"gid://shopify/Product/905",title:"Camisa Horizonte"},product]}}});
    }
    if (scoped) {
      const extra = {...product, id:"gid://shopify/Product/902",title:"Camisa Aurora Uniforme 3",
        variants:{...product.variants,nodes:product.variants.nodes.filter(v=>v.title!=="G")}};
      return Response.json({data:{shop:{currencyCode:"BRL"},products:{pageInfo:{hasNextPage:false},nodes:[product,extra]}}});
    }
    return Response.json({ data: { shop: { currencyCode: "BRL" }, ...(body.variables.query
      ? { products: { pageInfo: { hasNextPage: false }, nodes: [product] } } : { product }) } });
  };
  const refs = [db.collection("tenants").doc(tenantId), db.collection("tenant_entitlements").doc(tenantId), db.collection("ecommerce_connections").doc(connectionId)];
  try {
    await refs[0].set({ status: "active", billingStatus: "active" });
    await refs[1].set({ tenantId, mode: "custom", modules: allTenantModules(true), limits: {} });
    await refs[2].set({ tenantId, provider: "shopify", status: "active", storeId: store, storeUrl: `https://${store}`,
      apiCredentials: storeCommerceCredentials({ accessToken: "fictional-never-real" }) });
    const context = { connectionId, leadId: `${id}_lead`, commercialSelectionId: `${id}_selection`, productId: "gid://shopify/Product/901",
      productName: "Camisa Aurora preta", selection: { Tamanho: "G" }, updatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), awaitingPurchaseLink: true };
    const base = { tenantId, chatId: `${id}_chat`, leadId: context.leadId, commercialSelectionId: context.commercialSelectionId,
      context, allowedTools: ["knowledge_read"], hasReplied: true, finalAttempt: true };
    const fresh={...context,updatedAt:new Date().toISOString()};
    const menu={...fresh,productName:"",productId:"",selection:{},awaitingPurchaseLink:false,awaitingPhotoChoice:true,pendingProducts:["Camisa Aurora Titular","Camisa Aurora Reserva","Camisa Aurora preta","Camisa Aurora Uniforme 3"].map((name,i)=>({name,id:"gid://shopify/Product/"+[910,911,901,902][i]}))};
    const rows=[];
    for(const [kind,queries] of Object.entries({fresh:["Não me mande fotos","Não me manda foto","Só quero os tamanhos, não a foto","Prefiro só texto, nada de fotos","Quero uma foto desse modelo","Quais tamanhos? Sem foto.","Tem tamanho M, sem fotos?"],menu:["a do uniforme 3","a terceira","a 3","a quarta"],browse:["Tem camisa do Aurora?\nNa verdade é do Horizonte","Tem camisa do Aurora e do Horizonte?","Quero camisa do Aurora até 100 reais","Quero camisa do Aurora","Não quero camisa do Aurora","Tem camisa do Aurora para criança?"]})){
      for(const inboundText of queries){
        requests.length=0;
        const result=await lookupConversationCatalog({...base,inboundText,context:kind==="menu"?menu:fresh,
          ...(kind==="browse"?{browse:{confidence:1,evidence:inboundText}}:kind==="fresh"?{continuation:{action:"continue_selection",evidence:inboundText,confidence:1}}:{})});
        rows.push({kind,inboundText,requests:requests.map(q=>q.query||q.id),status:result?.status,media:result?.catalogMedia?.length||0,reply:result?.responseText,product:result?.context?.productName});
      }
    }
    assert.equal((await db.collection("chat_outbound_jobs").where("tenantId","==",tenantId).get()).size,0);
    console.log("AUDIT_ROWS",JSON.stringify(rows));
    assert.equal(rows.length,17);
    for (const row of rows.slice(0,4)) assert.equal(row.media,0,row.inboundText);
    assert.ok(rows[4].media > 0);
    for (const i of [2,5]) assert.match(rows[i].reply || "",/\bM\b.*\bG\b.*\bGG\b/);
    assert.equal(rows[6].media,0);
    assert.match(rows[6].reply || "",/\bM\b/);
    assert.match(String(rows[7].requests[0]),/\/902$/);
    assert.match(String(rows[8].requests[0]),/\/901$/);
    assert.match(String(rows[10].requests[0]),/\/902$/);
    assert.match(String(rows[11].requests[0]),/title:horizonte/i);
    assert.doesNotMatch(rows[11].reply || "",/aurora/i);
    assert.match(rows[11].reply || "",/Horizonte/);
    assert.match(rows[12].reply || "",/Aurora/);
    assert.match(rows[12].reply || "",/Horizonte/);
    assert.equal(rows[13].status,"budget_required");
    assert.match(rows[14].reply || "",/Aurora/);
    assert.deepEqual(rows[15].requests,[]);
    assert.equal(rows[16].media,0);

    // Replay the buyer's last requests, including a stale, unrelated size.
    const choices=await lookupConversationCatalog({...base,context:{...fresh,productName:"Modelo anterior"},
      requestedSize:"G",inboundText:"Tem camisa do Aurora?"});
    assert.equal(choices?.context?.pendingProducts?.length,2);
    // Re-read the exact persisted context, including its opportunity binding.
    const chat=db.collection("chats").doc(base.chatId);
    const lead=db.collection("leads").doc(base.leadId);
    refs.push(chat,lead);
    await lead.set({tenantId});
    await chat.set({tenantId,leadId:lead.id,commercialContext:{mode:"opportunity",leadId:lead.id,id:base.commercialSelectionId}});
    const persist=async (turn:NonNullable<typeof choices>,messageId:string)=>{
      await saveConversationCatalogInterest({tenantId,leadId:lead.id,chatId:chat.id,messageId,turn,allowCrmWrite:false});
      const current=(await chat.get()).get("commerceConversationContext");
      assert.equal(current.commercialSelectionId,base.commercialSelectionId);
      assert.equal(current.leadId,lead.id);
      return current;
    };
    const savedMenu=await persist(choices!,"catalog-menu");
    const overview=await lookupConversationCatalog({...base,context:savedMenu,
      inboundText:"Então, qual o tamanho que você tem disponível? Você tem foto dela?"});
    console.log("GRADE",overview?.responseText);
    assert.match(overview?.responseText || "",/preta.*M, G, GG/i);
    assert.match(overview?.responseText || "",/Uniforme 3.*M, GG/i);
    assert.ok(overview?.context?.awaitingPhotoChoice);
    const savedSizes=await persist(overview!,"size-menu");
    const chosen=await lookupConversationCatalog({...base,context:savedSizes,inboundText:"A segunda"});
    assert.equal(chosen?.catalogMedia?.[0].productId,"gid://shopify/Product/902",JSON.stringify(chosen));
    const declined=await lookupConversationCatalog({...base,context:savedSizes,inboundText:"A segunda",
      previousMessages:[{sender:"client",text:"Não me mande fotos"}]});
    assert.ok(!declined?.catalogMedia?.length);
  } finally {
    globalThis.fetch = fetchBefore; dns.lookup = dnsBefore; syncBuiltinESMExports();
    await Promise.all(refs.map(ref => ref.delete())); await db.terminate();
  }
});
