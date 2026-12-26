import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

test("interpreted continuation rechecks the bound selection; corrections, privacy and financial boundaries remain enforced", async () => {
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
  let guided = false;
  const { allTenantModules } = await import("../lib/tenant-entitlements.ts");
  const { storeCommerceCredentials } = await import("../lib/server/commerce/registry.ts");
  const fetchBefore = globalThis.fetch, dnsBefore = dns.lookup;
  const requests: Array<Record<string, unknown>> = [];
  let price = "149.90";
  dns.lookup = (async (host: string) => { assert.equal(host, store); return [{ address: "203.0.113.27", family: 4 }]; }) as unknown as typeof dns.lookup;
  syncBuiltinESMExports();
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url)); assert.equal(target.hostname, store);
    const body = JSON.parse(String(init?.body)); assert.match(body.query, /^query Altum(?:Live|ExactVariantMedia)/); assert.doesNotMatch(body.query, /\bmutation\b/);
    requests.push(body.variables);
    if (body.query.includes("AltumExactVariantMedia")) return Response.json({ data: { productVariant: {
      id: "gid://shopify/ProductVariant/9011", product: { id: "gid://shopify/Product/901", status: "ACTIVE", options: [{ name: "Tamanho" }],
        media: { pageInfo: { hasNextPage: false }, nodes: [{ id: "gid://shopify/MediaImage/800", image: { url: "https://fictional.invalid/photo.jpg" } }] } },
      media: { pageInfo: { hasNextPage: false }, nodes: [] } } } });
    const scoped = /title:aurora/i.test(body.variables.query || "");
    if (scoped) assert.match(body.variables.query,/title:camisa/i);
    else if (guided) assert.ok(["gid://shopify/Product/901", "gid://shopify/Product/902"].includes(body.variables.id) || body.variables.query === "status:active");
    else if (!body.variables.query) assert.equal(body.variables.id, "gid://shopify/Product/901", "continuation reads the authorized product, never a query from conversational filler");
    else assert.equal(body.variables.query, "status:active", "browse reads one bounded active catalog sample without guessed product names");
    const product = {
      id: "gid://shopify/Product/901", title: "Camisa Aurora preta", status: "ACTIVE", onlineStoreUrl: "https://fictional.invalid/products/aurora",
      variants: { pageInfo: { hasNextPage: false }, nodes: ["M", "G", "GG"].map((size, index) => ({
        id: `gid://shopify/ProductVariant/${9010 + index}`, title: size, price, selectedOptions: [{ name: "Tamanho", value: size }],
        availableForSale: true, inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY",
      })) },
    };
    if (scoped) {
      const extra = {...product, id:"gid://shopify/Product/902",title:"Camisa Aurora branca",
        variants:{...product.variants,nodes:product.variants.nodes.filter(v=>v.title!=="G")}};
      return Response.json({data:{shop:{currencyCode:"BRL"},products:{pageInfo:{hasNextPage:false},nodes:[product,extra]}}});
    }
    if (guided) {
      const nodes = ["Aurora", "Horizonte", "Polo", "Luxo"].map((name, i) => ({ ...product,
        id: "gid://shopify/Product/" + (901+i), title: name, onlineStoreUrl: "https://fictional.invalid/products/" + name.toLowerCase(),
        description: ["Gola redonda", "Gola redonda, tecido respirável", "Gola polo", "Gola redonda"][i],
        variants: { ...product.variants, nodes: product.variants.nodes.map((v, j) => ({ ...v,
          id: "gid://shopify/ProductVariant/" + (9010 + i*10 + j), price: ["149.90","169.90","99.00","210.00"][i] })) } }));
      return Response.json({ data: { shop: { currencyCode: "BRL" }, ...(body.variables.query
        ? { products: { pageInfo: { hasNextPage: false }, nodes: nodes.reverse() } } : { product: nodes.find(p => p.id === body.variables.id) }) } });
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
    const continuation = { action: "purchase_link", evidence: "É essa mesmo", confidence: 0.97, productId: "gid://shopify/Product/999" };
    const first = await lookupConversationCatalog({ ...base, inboundText: "É essa mesmo", continuation });
    assert.equal(first?.reason, "shopify_live_purchase_link"); assert.equal(first?.context?.selection.Tamanho, "G");
    assert.ok(first?.verifiedUrls?.[0].endsWith("?variant=9011")); assert.match(first!.responseText, /149,90/);
    price = "169.90";
    const refreshed = await lookupConversationCatalog({ ...base, inboundText: "É essa mesmo", continuation });
    assert.match(refreshed!.responseText, /169,90/); assert.doesNotMatch(refreshed!.responseText, /149,90/);
    const corrected = await lookupConversationCatalog({ ...base, context: { ...context, updatedAt: new Date().toISOString() }, inboundText: "GG",
      continuation: { action: "purchase_link", evidence: "GG", confidence: 0.97 } });
    assert.equal(corrected?.context?.selection.Tamanho, "GG"); assert.equal(corrected?.variantId, "gid://shopify/ProductVariant/9012");
    const fullCorrection = await lookupConversationCatalog({ ...base, context: { ...context, updatedAt: new Date().toISOString() },
      inboundText: "Corrigindo: o tamanho certo é GG, não G.", requestedSize: "GG" });
    assert.equal(fullCorrection?.context?.selection.Tamanho, "GG");
    assert.equal(fullCorrection?.variantId, "gid://shopify/ProductVariant/9012");
    assert.equal(requests.at(-1)?.id, context.productId);
    for (const changed of [{ leadId: `${id}_other` }, { commercialSelectionId: `${id}_other` }, { allowedTools: [] }]) {
      const count = requests.length;
      assert.equal(await lookupConversationCatalog({ ...base, ...changed, inboundText: "É essa mesmo", continuation }), null);
      assert.equal(requests.length, count);
    }
    let count = requests.length;
    assert.equal(await lookupConversationCatalog({ ...base, context: undefined,
      inboundText: "Quanto custa e como lavo?", continuation: { action: "continue_selection", evidence: "Quanto custa", confidence: 0.99 } }), null);
    assert.equal(requests.length, count, "a missing selection never becomes a search for conversational words");
    const media = await lookupConversationCatalog({ ...base, inboundText: "Pode enviar uma foto desse modelo?",
      continuation: { action: "continue_selection", evidence: "uma foto desse modelo", confidence: 0.99 } });
    assert.equal(media?.status, "product_photos");
    assert.equal(media?.catalogMedia?.[0].productId, context.productId);
    assert.doesNotMatch(media!.responseText, /R\$|149,90|169,90/);
    assert.equal(requests.length, count + 2, "a media request reads only the selected product and its actual media");
    const both = await lookupConversationCatalog({...base, inboundText:"Quais tamanhos tem? Pode mandar a foto?"});
    assert.equal(both?.verifiedInventory,true);
    assert.match(both!.responseText,/M, G, GG/);
    assert.equal(both?.catalogMedia?.[0].productId,context.productId);
    count = requests.length;
    assert.equal(await lookupConversationCatalog({ ...base, inboundText: "Confirmar pagamento",
      continuation: { action: "purchase_link", evidence: "Confirmar pagamento", confidence: 0.99 } }), null);
    assert.equal(requests.length, count);
    const browse = await lookupConversationCatalog({ ...base, inboundText: "Me ajude a escolher um presente", requestedSize: "GG",
      browse: { evidence: "escolher um presente", confidence: 0.97 } });
    assert.equal(browse?.context?.selection.Tamanho, "GG"); assert.equal(browse?.variantId, "gid://shopify/ProductVariant/9012");
    assert.match(browse!.responseText, /169,90/);
    assert.equal(requests.at(-1)?.query, "status:active");
    const inboundText = "Legal, hoje eu estou procurando uma camisa do Aurora você tem ?";
    const named = await lookupConversationCatalog({...base,inboundText,requestedSize:"GG",
      browse:{confidence:1,evidence:inboundText},context:{...context,updatedAt:new Date().toISOString()}});
    assert.equal(named?.context?.pendingProducts?.length,2);
    assert.match(String(requests.at(-1)?.query),/title:aurora/i);
    assert.doesNotMatch(named!.responseText,/tamanho GG/);
    const filtered = await lookupConversationCatalog({...base,inboundText:"Tem camisa do Aurora no tamanho G?",requestedSize:"GG"});
    assert.equal(filtered?.context?.productId,"gid://shopify/Product/901");
    assert.equal(filtered?.context?.selection.Tamanho,"G");
    const absent = await lookupConversationCatalog({...base,inboundText:"Tem camisa do Aurora no tamanho P?"});
    assert.match(absent!.responseText,/Não consegui confirmar o tamanho P/);
    assert.equal(absent?.verifiedInventory,false);
    const sizes = "Então, qual o tamanho que você tem disponível? Você tem foto dela?";
    for (const menu of [named!.context!,{ ...named!.context!,searchQuery:undefined,
        pendingProducts:[{id:"gid://shopify/Product/910",name:"Camisa errada"}]}]) {
      const sizeTurn = await lookupConversationCatalog({...base,context:{...menu,leadId:base.leadId,commercialSelectionId:base.commercialSelectionId},inboundText:sizes});
      assert.equal(sizeTurn?.context?.awaitingPhotoChoice,true);
      assert.equal(sizeTurn?.verifiedInventory,true);
      assert.match(sizeTurn!.responseText,/M, G, GG/);
      assert.doesNotMatch(sizeTurn!.responseText,/errada/);
      assert.match(sizeTurn!.responseText,/foto/);
      assert.equal(sizeTurn?.catalogMedia,undefined);
      const photoOnly = await lookupConversationCatalog({...base,context:{...menu,leadId:base.leadId,commercialSelectionId:base.commercialSelectionId},inboundText:"Você tem foto dela?"});
      assert.equal(photoOnly?.context?.awaitingPhotoChoice,true);
      assert.equal(photoOnly?.catalogMedia,undefined);
    }
    guided = true;
    const chat = db.collection("chats").doc(base.chatId), lead = db.collection("leads").doc(base.leadId);
    refs.push(chat, lead);
    await chat.set({tenantId, leadId: base.leadId, commercialContext: {mode:"opportunity", id:context.commercialSelectionId, leadId:base.leadId}});
    await lead.set({tenantId, stage:"captado"});
    const transcript: {sender:string; text:string; deliveryStatus?:string}[] = [];
    const step = async (inboundText: string, options = {}) => {
      const saved = (await chat.get()).get("commerceConversationContext");
      const turn = await lookupConversationCatalog({...base, context:saved, inboundText, previousMessages:transcript, ...options});
      assert.ok(turn, inboundText);
      await saveConversationCatalogInterest({...base, messageId:"turn"+transcript.length, turn, allowCrmWrite:true});
      transcript.push({sender:"client",text:inboundText}, {sender:"agent",text:turn.responseText,deliveryStatus:"delivered"});
      assert.equal((await lead.get()).get("stage"),"captado");
      return turn;
    };
    const firstOptions = await step("É pro meu pai, até 180, sem polo. Ele usa G.", {requestedSize:"G", browse:{evidence:"pro meu pai",confidence:0.99}});
    assert.deepEqual(firstOptions.context?.pendingProducts?.map(item=>item.name),["Aurora","Horizonte"]);
    assert.match(firstOptions.responseText,/149,90.*\n.*169,90/);
    const advice = await step("Pra usar no calor, qual você pegaria?");
    assert.match(advice.responseText,/Horizonte/);
    assert.equal((await lead.get()).get("commerceInterest"),undefined);
    await chat.update({"commerceConversationContext.updatedAt":new Date(Date.now()-3*86400000).toISOString()});
    const delivery = await step("Gostei da segunda. Entrega até segunda?");
    assert.equal(delivery.context?.productName,"Horizonte");
    assert.match(delivery.responseText,/não consigo confirmar/);
    const subtotal = await step("Não quero a segunda, quero 2 da primeira. Cabe nos 180?");
    assert.equal(subtotal.context?.productName,"Aurora");
    assert.match(subtotal.responseText,/299,80.*119,80/);
    assert.ok(!subtotal.verifiedUrls?.length);
    const link = await step("Então uma só. Foto não, manda o link.");
    assert.deepEqual(link.verifiedUrls,["https://fictional.invalid/products/aurora?variant=9011"]);
    assert.match(link.responseText,/prazo/);
    assert.ok(!link.catalogMedia);
    const correctedLink = await step("Não, eu tinha dito GG.");
    assert.deepEqual(correctedLink.verifiedUrls,["https://fictional.invalid/products/aurora?variant=9012"]);
    assert.equal((await lead.get()).get("commerceInterest.variantId"),"gid://shopify/ProductVariant/9012");
    for (const event of (await lead.collection("events").get()).docs) refs.push(event.ref);
    console.log("Simulação local com catálogo fictício", JSON.stringify(transcript));
    assert.equal((await db.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).get()).size, 0);
  } finally {
    globalThis.fetch = fetchBefore; dns.lookup = dnsBefore; syncBuiltinESMExports();
    await Promise.all(refs.map(ref => ref.delete())); await db.terminate();
  }
});
