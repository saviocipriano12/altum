import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ClientRequest, IncomingMessage } from "node:http";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_STORAGE_EMULATOR_HOST: "127.0.0.1:9199", STORAGE_EMULATOR_HOST: "http://127.0.0.1:9199",
  FIREBASE_STORAGE_BUCKET: "demo-altum-qa-lab.appspot.com", NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: "demo-altum-qa-lab.appspot.com",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", SECRET_ENCRYPTION_KEY: "27".repeat(32), SHOPIFY_LIVE_CATALOG_MODE: "live",
  OPENAI_API_KEY: "local-synthetic-only", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
const { adminDb: db, adminStorage } = await import("../app/lib/server/firebase-admin.ts");
const { lookupConversationCatalog } = await import("../lib/server/commerce/conversation-catalog.ts");
const { deliverAiCatalogMedia } = await import("../lib/server/ai/catalog-media-delivery.ts");
const { queueTenantChatCatalogMedia, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");
const { storeCommerceCredentials } = await import("../lib/server/commerce/registry.ts");
const { allTenantModules } = await import("../lib/tenant-entitlements.ts");
const { getUnambiguousConversationLead } = await import("../lib/server/crm/conversation-commercial-context.ts");
const { getChatStateDocId } = await import("../lib/server/chat-state-identity.ts");
const { getConversationTurnDocId } = await import("../lib/server/ai/turn-coordinator.ts");
const tenantId = `qa_catalog_photos_${randomUUID().replaceAll("-", "")}`, connectionId = `${tenantId}_shop`, store = `${tenantId.replaceAll("_", "-")}.myshopify.com`;
process.env.SHOPIFY_LIVE_CATALOG_STORES = store;
const productId = "gid://shopify/Product/700", variantId = "gid://shopify/ProductVariant/701", mediaId = "gid://shopify/MediaImage/702", mediaUrl = "https://catalog-photos.invalid/front.png";
const sharp = (await import("sharp")).default;
const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ff8000" } }).png().toBuffer();
const originalFetch = globalThis.fetch;
let sends = 0, downloads = 0, uncertain = false, visualOption = false, modelCalls = 0;
const nodes = [{ id: mediaId, image: { url: mediaUrl } }], gallery = { pageInfo: { hasNextPage: false }, nodes };
mock.method(dns, "lookup", (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof dns.lookup);
mock.method(https, "request", ((url: URL, options: https.RequestOptions, callback: (response: IncomingMessage) => void) => {
  assert.equal(url.href, mediaUrl); assert.equal(options.agent, false); downloads++;
  const request = new EventEmitter() as ClientRequest;
  request.end = (() => {
    queueMicrotask(() => { const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-type": "image/png" } });
      callback(response as unknown as IncomingMessage); response.end(bytes); }); return request;
  }) as typeof request.end; return request;
}) as typeof https.request);
syncBuiltinESMExports();
globalThis.fetch = async (url, init) => {
  const target = new URL(url instanceof Request ? url.url : String(url));
  if (["127.0.0.1", "localhost"].includes(target.hostname)) return originalFetch(url, init);
  if (target.hostname === "api.openai.com") {
    assert.equal(target.pathname, "/v1/chat/completions"); modelCalls++;
    const body = JSON.parse(String(init?.body)); assert.match(body.messages.at(-1).content, /Me manda uma foto/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "respond", confidence: 0.98, messageIntent: "media_request",
      responseText: "Vou conferir a imagem do modelo.", reason: "Pedido de imagem do produto discutido", nextAction: "consultar_catalogo",
      catalogDirective: { action: "continue_selection", evidence: "Me manda uma foto", confidence: 0.99, query: "", requestedSize: "", sizeEvidence: "" } }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } });
  }
  if (target.hostname === store) {
    const body = JSON.parse(String(init?.body)); assert.doesNotMatch(body.query, /\bmutation\b/);
    const product = { id: productId, status: "ACTIVE", title: "Camisa Aurora", onlineStoreUrl: "https://fictional.invalid/aurora",
      options: [{ name: visualOption ? "Cor" : "Tamanho" }], media: gallery,
      variants: { pageInfo: { hasNextPage: false }, nodes: [{ id: variantId, title: "G", price: "129.90", selectedOptions: [{ name: "Tamanho", value: "G" }],
        availableForSale: true, inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY" }] } };
    if (body.query.includes("AltumExactVariantMedia")) return Response.json({ data: { productVariant: { id: variantId, product, media: gallery } } });
    if (body.query.includes("AltumExactProductMedia")) return Response.json({ data: { product } });
    assert.match(body.query, /AltumLiveProduct/); return Response.json({ data: { shop: { currencyCode: "BRL" }, product } });
  }
  assert.equal(target.hostname, "graph.facebook.com");
  if (target.pathname.endsWith("/qa-photo-number/media")) {
    const file = (init?.body as FormData).get("file") as globalThis.File; assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    return Response.json({ id: "qa-uploaded-photo" });
  }
  assert.ok(target.pathname.endsWith("/qa-photo-number/messages"));
  const payload = JSON.parse(String(init?.body)); assert.equal(payload.type, "image"); assert.equal(payload.image.id, "qa-uploaded-photo"); sends++;
  if (uncertain) throw new Error("simulated lost provider acknowledgement");
  return Response.json({ messages: [{ id: `wamid.photo-${sends}` }] });
};
async function fixture(name: string, withSize = true) {
  const chatId = `${tenantId}_${name}`, leadId = `${chatId}_lead`, sourceMessageId = `${chatId}_source`, channelId = `${tenantId}_channel`;
  await db.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await db.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: allTenantModules(true) });
  await db.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true, responsePaused: false, testOnly: true, proactiveEnabled: false,
    provider: "openai", preferredProviders: ["openai"], conversationEngine: "model_led_v1", assistantRole: "sdr", agentName: "Lia", autonomyMode: "hybrid",
    businessSummary: "Loja fictícia de camisas Aurora com catálogo conectado.", objective: "Atender o cliente com os dados reais do catálogo.", voiceReplyEnabled: false,
    rollout: { mode: "automatic", rolloutPercent: 100, exclusiveTest: { tenantId, chatIds: [chatId] } } } });
  await db.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active", storeId: store, storeUrl: `https://${store}`,
    apiCredentials: storeCommerceCredentials({ accessToken: "fictional-only" }) });
  await db.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active", phoneNumberId: "qa-photo-number", accessToken: "fictional-only" });
  await db.collection("leads").doc(leadId).set({ tenantId, nome: "Pessoa fictícia" });
  await db.collection("chats").doc(chatId).set({ tenantId, leadId, channel: "whatsapp", channelId, contactPhone: "5511000000000", lastClientMessageAt: new Date() });
  await db.collection("chat_state").doc(getChatStateDocId(tenantId, chatId)).set({ tenantId, chatId, aiEnabled: true, humanOwnerUserId: null });
  await db.collection("ai_conversation_turns_v2").doc(getConversationTurnDocId(tenantId, chatId)).set({ tenantId, chatId, latestMessageId: sourceMessageId });
  const source = db.collection("messages").doc(sourceMessageId);
  await source.set({ tenantId, chatId, leadId, sender: "client", type: "text", text: "Me manda uma foto", createdAt: new Date() });
  const snapshot = await source.get(), target = await getUnambiguousConversationLead({ tenantId, chatId }); assert.ok(target.ok);
  const conversationFence = { tenantId, chatId, leadId, leadGeneration: target.generation, chatGeneration: target.chatGeneration,
    contactId: null, contactGeneration: null, messageId: sourceMessageId, messageVersion: snapshot.updateTime! };
  const context = { connectionId, productId, productName: "Camisa Aurora", selection: withSize ? { Tamanho: "G" } : {}, leadId, updatedAt: new Date().toISOString() };
  await db.collection("chats").doc(chatId).update({ commerceConversationContext: context });
  const turn = await lookupConversationCatalog({ tenantId, chatId, leadId, context, inboundText: "Me manda uma foto", hasReplied: true, allowedTools: ["knowledge_read"] });
  return { tenantId, chatId, sourceMessageId, agentName: "Assistente fictício", conversationFence, turn };
}
after(async () => {
  globalThis.fetch = originalFetch; mock.restoreAll(); syncBuiltinESMExports();
  for (const name of ["messages", "chats", "leads", "tenants", "tenant_entitlements", "tenant_settings", "tenant_channels", "ecommerce_connections", "chat_state", "chat_outbound_jobs", "chat_outbound_locks", "ai_conversation_turns_v2", "crm_observation_jobs",
    "jobs", "ai_logs", "ai_usage_ledger", "ai_usage_monthly", "ai_handler_continuations", "ai_conversation_state", "ai_lead_memory", "ai_learning_events", "ai_tenant_learning_daily", "ai_learning_signals"])
    for (const doc of (await db.collection(name).where("tenantId", "==", tenantId).get()).docs) await doc.ref.delete();
  const bucket = adminStorage.bucket("demo-altum-qa-lab.appspot.com"), [files] = await bucket.getFiles({ prefix: `chat-media/${tenantId}/` });
  for (const file of files) await file.delete({ ignoreNotFound: true }); await db.terminate();
});
test("real catalog path freezes actual image bytes; one accepted photo survives replay", async () => {
  const f = await fixture("valid"); assert.equal(f.turn?.status, "product_photos"); assert.equal(f.turn?.catalogMedia?.length, 1);
  const input = { ...f, ...f.turn!.catalogMedia![0] }, before = sends, downloadBefore = downloads;
  const sent = await deliverAiCatalogMedia(input); assert.equal((await deliverAiCatalogMedia(input)).messageId, sent.messageId);
  assert.equal(sends, before + 1); assert.equal(downloads, downloadBefore + 1);
  const job = (await db.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", f.chatId).get()).docs[0].data();
  assert.equal(job.status, "completed"); assert.match(job.mediaArtifact.storagePath, /-catalog-/); assert.ok(job.providerAttemptStartedAt);
  assert.equal((await db.collection("chat_state").doc(getChatStateDocId(tenantId, f.chatId)).get()).get("aiEnabled"), true);
  const more = await lookupConversationCatalog({ tenantId, chatId: f.chatId, leadId: f.conversationFence.leadId,
    context: { ...f.turn!.context!, leadId: f.conversationFence.leadId }, inboundText: "Tem mais fotos desse modelo?", hasReplied: true, allowedTools: ["knowledge_read"] });
  assert.equal(more?.status, "product_photos_exhausted"); assert.ok(!more.catalogMedia); assert.doesNotMatch(more.responseText, /R\$/);
});
test("product gallery works before size choice; visual variants require clarification", async () => {
  const f = await fixture("no-size", false); assert.equal(f.turn?.status, "product_photos"); assert.equal(f.turn?.catalogMedia?.[0].variantId, null);
  visualOption = true;
  try { const g = await fixture("visual", false); assert.equal(g.turn?.status, "product_photos_unavailable"); assert.ok(!g.turn?.catalogMedia); }
  finally { visualOption = false; }
});
test("changed connection, wrong photo, paused AI and excluded chat cannot send", async () => {
  const f = await fixture("protected"), photo = f.turn!.catalogMedia![0], before = sends;
  await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo, mediaId: "gid://shopify/MediaImage/999" }));
  await db.collection("chat_state").doc(getChatStateDocId(tenantId, f.chatId)).update({ aiEnabled: false });
  await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo }));
  await db.collection("chat_state").doc(getChatStateDocId(tenantId, f.chatId)).update({ aiEnabled: true });
  await db.collection("tenant_settings").doc(tenantId).update({ "ai.rollout.exclusiveTest.chatIds": ["different-test-chat"] });
  await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo }));
  await db.collection("ecommerce_connections").doc(connectionId).update({ status: "revoked" });
  await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo })); assert.equal(sends, before);
});
test("unknown provider outcome never resends the image", async () => {
  const f = await fixture("uncertain"), photo = f.turn!.catalogMedia![0], before = sends;
  uncertain = true;
  try { await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo })); await assert.rejects(deliverAiCatalogMedia({ ...f, ...photo })); }
  finally { uncertain = false; }
  assert.equal(sends, before + 1);
  const job = (await db.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", f.chatId).get()).docs[0];
  assert.equal(job.get("status"), "reconciliation_required"); await processChatOutboundJobs({ jobId: job.id, limit: 1 }); assert.equal(sends, before + 1);
});
test("queued photo loses authority when the Shopify connection is revoked before dispatch", async () => {
  const f = await fixture("revoked-after-queue"), photo = f.turn!.catalogMedia![0], before = sends;
  const accepted = await queueTenantChatCatalogMedia({ ...f, ...photo, aiSourceMessageId: f.sourceMessageId,
    actor: { id: "altum_ai", name: f.agentName }, clientRequestId: `qa-revoked-${f.chatId}` });
  await db.collection("ecommerce_connections").doc(connectionId).update({ status: "revoked" });
  await processChatOutboundJobs({ jobId: accepted.jobId, limit: 1 }); assert.equal(sends, before);
  assert.notEqual((await db.collection("chat_outbound_jobs").doc(accepted.jobId).get()).get("status"), "completed");
});
test("actual incoming-message handler answers the photo request with an image, without a phantom text or broad activation", async () => {
  const f = await fixture("actual-handler"), before = sends, calls = modelCalls;
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId: f.chatId, messageId: f.sourceMessageId, dedupeKey: f.sourceMessageId, debounceMs: 0 });
  const result = await processAiJobNow(jobId); assert.equal(result?.ok, true, JSON.stringify(result));
  assert.equal(modelCalls, calls + 1); assert.equal(sends, before + 1);
  const outbounds = (await db.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chatId).get()).docs.filter(row => row.get("sender") === "agent");
  assert.equal(outbounds.length, 1); assert.equal(outbounds[0].get("type"), "image");
  const ai = (await db.collection("tenant_settings").doc(tenantId).get()).get("ai"); assert.equal(ai.testOnly, true);
  assert.deepEqual(ai.rollout.exclusiveTest.chatIds, [f.chatId]); assert.equal(ai.proactiveEnabled, false);
});
