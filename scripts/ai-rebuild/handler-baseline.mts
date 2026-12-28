import {hasCurrentInboundEnrichment,inboundSourceProof} from "../../lib/server/ai/inbound-enrichment-source.ts";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { developmentCorpus, corpusCaseHash, DEVELOPMENT_HANDLER_CASE_IDS } from "./corpus.mts";
import { callMissionEvaluationModel } from "./paid-model-call.mts";
import { SERVICE_MODELS, type ServiceProfile } from "../../lib/ai-service-pilot.ts";
import { EVALUATION_CANDIDATE } from "./budget.mts";
import { runColdHandlerTurn } from "./cold-handler-turn.mts";
import {fixtureAudio, paidFixtureTranscription} from "./voice-evaluation.mts";
import { fixtureShopifySearch } from "../../tests/fixtures/shopify-search-fixture.mts";

export const SUPPORTED_CORPUS_HANDLER_CASES = DEVELOPMENT_HANDLER_CASE_IDS;

/** Run in a dedicated process: this diagnostic temporarily replaces env/fetch. */
export async function collectHandlerBaseline(config: { shopify?: boolean; corpusCaseId?: string; paidModel?: boolean; serviceProfile?:ServiceProfile; humanTakeover?: boolean; modelLedConversation?: boolean; conversationPrelude?: string[]; invalidInitialCatalogPlan?: boolean;
  audioFixtures?: Record<number,string>; progress?: (row: Record<string,unknown>)=>void;
  catalogScenario?: { id: string; inputs: string[]; productNames: string[]; viaWhatsappQueue?: boolean; reception?: {agent:string;brand:string;contactName?:string}; pilotHandoffPaused?: boolean; priorExchange?: {request:string;reply:string}; productTags?: string[][]; productPrices?: string[];
    store?: { name:string; summary:string; audience:string; tags:string[]; singleVariant?:boolean }; productUrls?: string[]; configuredSales?: boolean; mockPlans?: Record<string, Record<string, unknown>>; ageBeforeTurn?: Record<number, number>; modelFailureAt?: number[] } } = {}) {
  if (config.paidModel && config.catalogScenario?.mockPlans) throw new Error("Planos simulados são exclusivos do teste local.");
  if (config.paidModel && config.catalogScenario?.modelFailureAt?.length) throw new Error("Falha artificial de modelo não pertence ao lote pago.");
  const requestedCase = config.corpusCaseId ? developmentCorpus().find(item => item.scenario.id === config.corpusCaseId) : null;
  if (config.corpusCaseId && (!requestedCase || !(SUPPORTED_CORPUS_HANDLER_CASES as readonly string[]).includes(config.corpusCaseId))) {
    throw new Error("Cenario sem adaptador integral de desenvolvimento; nao executar nem substituir por outro caso.");
  }
  if (config.paidModel && (!requestedCase || !process.env.OPENAI_API_KEY)) throw new Error("Modelo pago exige caso de desenvolvimento e chave disponivel; sem chamada.");
  if (config.paidModel && config.corpusCaseId === "shop-correction-and-restart") throw new Error("Cold restart nesta rodada somente com modelo simulado, sem gasto.");
  if (config.humanTakeover && (config.corpusCaseId !== "shop-correction-and-restart" || config.paidModel))
    throw new Error("A jornada de retomada humana exige o caso de reinicio com modelo simulado.");
  const projectId = "demo-altum-ai-rebuild";
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (emulatorHost !== "127.0.0.1:8080") throw new Error("Defina explicitamente FIRESTORE_EMULATOR_HOST=127.0.0.1:8080; sem fallback para banco real.");
  const originalEnv = { ...process.env }, originalFetch = globalThis.fetch;
  Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
    GCLOUD_PROJECT: projectId, FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
    GOOGLE_APPLICATION_CREDENTIALS: "", OPENAI_API_KEY: "synthetic-no-billing-key", ANTHROPIC_API_KEY: "",
    GEMINI_API_KEY: "", GOOGLE_API_KEY: "", MISTRAL_API_KEY: "" });
  const prefix = `qa_rebuild_handler_${config.audioFixtures && process.env.CYPRIAN_VOICE_DEC26==="long-voice-eval"?"voice26_":""}${Date.now()}_${randomUUID().slice(0, 8)}`, tenantId = `${prefix}_a`, foreignTenantId = `${prefix}_b`;
  process.env.CYPRIAN_SERVICE_PILOT = config.serviceProfile && config.catalogScenario ? JSON.stringify({
    profile:config.serviceProfile,tenantId,chatId:prefix+"_catalog_"+config.catalogScenario.id,
  }) : "";
  let lastDeliveryMs = 0;
  const modelRequests: Array<{ messages: Array<{ role: string; content: string }>; responseText: string; elapsedMs?: number; promptTokens?: number; completionTokens?: number; result?: Record<string, unknown> }> = [];
  const delivered: Array<{ text: string; recipient: string }> = [];
  const purchaseConfirmations: Array<{ recipient: string; templateName: string; params: unknown[] }> = [];
  const blockedNetwork: string[] = [];
  const shopHost = "synthetic-rebuild.myshopify.com", productUrl = "https://shop.fixture.invalid/products/aurora-preta";
  const purchaseBuyerPhone = "5511000000089";
  const purchaseTemplateName = "qa_confirmacao_compra";
  const productId = "gid://shopify/Product/901";
  const catalogRequests: Array<{ query: string; variables: Record<string, unknown>; failed: boolean; fixturePrice: string; fixtureOnlineStoreUrl: string | null; returnedProductIds: string[] }> = [];
  let catalogPrice = "149.90";
  let failCatalog = false;
  let failSyntheticModel = false;
  const originalLookup = dns.lookup;
  let pendingResponse = "Resposta ficticia de teste";
  let activeCorpusInboundText = "";
  let audioName = "";
  const audioReceipts: Awaited<ReturnType<typeof paidFixtureTranscription>>[] = [];
  let paidModelCalls = 0, paidAttemptIndex = 0, paidCallFailed = false;
  const paidReceipts: Array<Awaited<ReturnType<typeof callMissionEvaluationModel>>["receipt"]> = [];
  const paidErrors: string[] = [];
  globalThis.fetch = async (url, options) => {
    const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    if(target.href === "https://api.openai.com/v1/audio/transcriptions" && audioName && !paidCallFailed && config.paidModel &&
       config.serviceProfile==="mini" && config.corpusCaseId==="shop-product-direct-link" && config.catalogScenario) {
      try{
        const receipt=await paidFixtureTranscription(audioName,prefix+".speech."+audioReceipts.length,originalFetch,originalEnv.OPENAI_API_KEY!,options?.body);
        audioReceipts.push(receipt);
        audioName="";
        return Response.json({text:receipt.text});
      }catch(error){paidCallFailed=true;paidErrors.push(error instanceof Error?error.message:"stt_error");throw error;}
    }
    // No pass-through at all: Firebase uses the explicitly local gRPC emulator.
    if (target.origin === "https://api.openai.com" && target.pathname === "/v1/chat/completions") {
      const body = JSON.parse(String(options?.body));
      if (failSyntheticModel) return Response.json({ error: { message: "temporary model unavailable 503" } }, { status: 503 });
      if (config.paidModel && requestedCase && activeCorpusInboundText) {
        if (paidCallFailed) throw new Error("Lote pago suspenso apos resultado incerto; nao tentar outro modelo automaticamente.");
        const requestRecord: typeof modelRequests[number] = { messages: body.messages, responseText: "" };
        modelRequests.push(requestRecord);
        try {
          const started = Date.now();
          if (config.serviceProfile && (body.model !== SERVICE_MODELS[config.serviceProfile].model || body.response_format?.json_schema?.name !== "service_turn_v2")) throw Error("Fluxo diferente do piloto, sem envio");
          const paid = await callMissionEvaluationModel({ callId: `${prefix}.${config.serviceProfile || "model"}.${++paidAttemptIndex}`, caseId: requestedCase.scenario.id,
            caseHash: corpusCaseHash(requestedCase), syntheticData: true, messages: body.messages, serviceProfile:config.serviceProfile, modelLedConversation: config.modelLedConversation }, originalEnv.OPENAI_API_KEY!,
          async (paidUrl, paidOptions) => { paidModelCalls++; return originalFetch(paidUrl, paidOptions); });
          requestRecord.elapsedMs = Date.now() - started;
          requestRecord.promptTokens = paid.receipt.promptTokens;
          requestRecord.completionTokens = paid.receipt.completionTokens;
          paidReceipts.push(paid.receipt);
          const raw = paid.data.choices?.[0]?.message?.content || "";
          try { requestRecord.result = JSON.parse(raw); requestRecord.responseText = String(requestRecord.result?.responseText || ""); } catch { requestRecord.responseText = raw; }
          return Response.json(paid.data);
        } catch (error) {
          paidCallFailed = true; paidErrors.push(error instanceof Error ? error.message : "paid_call_failed"); throw error;
        }
      }
      modelRequests.push({ messages: body.messages, responseText: pendingResponse });
      // Tool proposals must cite the actual inbound, not the formatted prompt's
      // whole user/history block (which is not an exact source excerpt).
      const lastText = activeCorpusInboundText;
      const syntheticHandoff = /^quero falar com (?:um )?vendedor$/i.test(lastText);
      const fragmented = config.corpusCaseId === "shop-fragmented-selection";
      const syntheticSearch = fragmented ? { catalogSearch: { kind: "product_search", query: "Aurora preta", evidence: "Aurora", confidence: 0.99 } }
        : requestedCase && /aurora/i.test(lastText) ? { catalogSearch: { kind: "product_search",
        query: config.corpusCaseId === "shop-product-unpublished" ? "Aurora especial" : "Aurora preta", evidence: lastText, confidence: 0.99 } } : {};
      const invalidPlan = config.invalidInitialCatalogPlan && /Aurora/i.test(lastText) &&
        !body.messages.some((item: { content: string }) => item.content.includes('"not_executed"'));
      return Response.json({ id: `synthetic-${modelRequests.length}`, choices: [{ message: { role: "assistant", content: JSON.stringify({
        decision: syntheticHandoff ? "handoff" : "respond", reason: "synthetic_handler_probe", confidence: 0.99,
        responseText: pendingResponse, nextAction: "responder_cliente", turnGoal: "responder_duvida",
        memorySummary: requestedCase ? "" : "Compra Aurora preta; tamanho corrigido para GG.",
        ...(invalidPlan ? { catalogContinuation: { action: "continue_selection", evidence: lastText, confidence: 0.99 } } : syntheticSearch),
        ...(fragmented || config.invalidInitialCatalogPlan ? { messageIntent: "catalog_request" } : {}),
        ...config.catalogScenario?.mockPlans?.[lastText],
      }) } }], usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 } });
    }
    if (target.origin === "https://graph.facebook.com" && /\/qa-rebuild-number\/messages$/.test(target.pathname)) {
      const body = JSON.parse(String(options?.body));
      if (config.shopify && !requestedCase && body.type === "template" && body.template?.name === purchaseTemplateName && body.to === purchaseBuyerPhone) {
        purchaseConfirmations.push({ recipient: body.to, templateName: body.template.name,
          params: (body.template.components || []).flatMap((component: { parameters?: Array<{ text?: string }> }) => (component.parameters || []).map(item => item.text)) });
        return Response.json({ messages: [{ id: `wamid.synthetic-purchase-confirmation-${purchaseConfirmations.length}` }] });
      }
      if (body.type !== "text") throw new Error("Diagnostico textual nao permite outra midia/template.");
      lastDeliveryMs = Date.now();
      delivered.push({ text: body.text.body, recipient: body.to });
      return Response.json({ messages: [{ id: `wamid.synthetic-handler-${delivered.length}` }] });
    }
    if ((config.shopify || requestedCase) && target.origin === `https://${shopHost}` && /^\/admin\/api\/[^/]+\/graphql.json$/.test(target.pathname)) {
      const body = JSON.parse(String(options?.body));
      if (typeof body.query !== "string" || !/^query AltumLive(?:Product|Catalog|CatalogAliases)\(/.test(body.query)) throw new Error("Somente leitura de catalogo sintetico e permitida.");
      const onlineStoreUrl = config.corpusCaseId === "shop-product-unpublished" ? null : productUrl;
      const requestRecord = { query: body.query, variables: body.variables, failed: failCatalog,
        fixturePrice: catalogPrice, fixtureOnlineStoreUrl: onlineStoreUrl, returnedProductIds: [] as string[] };
      catalogRequests.push(requestRecord);
      if (failCatalog) return Response.json({ message: "synthetic Shopify unavailable" }, { status: 503 });
      const product = { id: productId, title: config.corpusCaseId === "shop-product-unpublished" ? "Camisa Aurora especial" : "Camisa Aurora preta", status: "ACTIVE", onlineStoreUrl,
        description: "Produto ficticio de teste", variants: { pageInfo: { hasNextPage: false }, nodes: ["M", "G", "GG"].map((size, index) => ({
          id: `gid://shopify/ProductVariant/${9010 + index}`, title: size, price: catalogPrice, sku: `AURORA-${size}`,
          selectedOptions: [{ name: "Tamanho", value: size }], availableForSale: true,
          inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY",
        })) } };
      const candidates = config.catalogScenario ? config.catalogScenario.productNames.map((title, index) => ({ ...product,
        onlineStoreUrl: config.catalogScenario?.productUrls?.[index] ?? product.onlineStoreUrl,
        id: `gid://shopify/Product/${901 + index}`, title, tags: config.catalogScenario?.productTags?.[index] || [], variants: { ...product.variants,
          nodes: (config.catalogScenario?.store?.singleVariant ? [{ ...product.variants.nodes[0], title: "Default Title",
            selectedOptions: [{ name:"Title", value:"Default Title" }] }] : product.variants.nodes).map(variant => ({ ...variant, price: config.catalogScenario?.productPrices?.[index] ?? variant.price,
            id: "gid://shopify/ProductVariant/" + (Number(variant.id.split("/").at(-1)) + index * 100) })) } })) : [product];
      const matches = candidates.filter(candidate => body.variables?.id || fixtureShopifySearch(String(body.variables?.query || ""), candidate));
      const selectedProduct = candidates.find(candidate => candidate.id === body.variables?.id);
      // Fixture conditions are not exposure: an unmatched query returns no
      // product, even though a price/publication condition exists in the store.
      requestRecord.returnedProductIds = body.variables?.id
        ? selectedProduct ? [selectedProduct.id] : [] : matches.map(candidate => candidate.id);
      return Response.json({ data: { shop: { currencyCode: "BRL", primaryDomain: { url: "https://shop.fixture.invalid" } },
        ...(body.variables?.id ? { product: selectedProduct || null }
          : { products: { pageInfo: { hasNextPage: false }, nodes: matches } }) } });
    }
    blockedNetwork.push(`${target.origin}${target.pathname}`);
    throw new Error("Rede bloqueada pelo diagnostico isolado");
  };
  const criticalFiles = ["lib/ai-service-pilot.ts", "lib/server/ai/service-agent.ts", "lib/server/ai/model-led-prompt.ts", "lib/ai-model-led-conversation.ts", "lib/ai-voice-policy.ts", "lib/shopify-live-catalog.ts", "lib/server/ai/conversation-policy.ts", "lib/server/ai/buyer-budget-recall.ts", "lib/server/crm/conversation-facts.ts", "lib/server/ai/text-delivery.ts", "lib/server/ai/customer-content.ts", "lib/server/ai/multimodal.ts", "lib/server/ai/voice.ts", "lib/server/ai/conversation-context.ts", "lib/server/ai/inbound-enrichment-source.ts", "lib/server/ai/response-composer.ts", "lib/server/ai/agent.ts", "lib/server/ai/router.ts", "lib/server/ai/knowledge-context.ts", "lib/server/chat-outbound.ts",
    "lib/server/commerce/conversation-catalog.ts", "lib/server/commerce/providers/shopify.ts", "lib/shopify-conversation-catalog.ts"];
  criticalFiles.push("lib/server/ai/voice-context.ts","lib/server/ai/service-evidence.ts");
  criticalFiles.push("lib/catalog-product-audience.ts", "lib/catalog-merchant-alias.ts", "lib/catalog-discovery.ts");
  criticalFiles.push("lib/server/ai/historical-evidence.ts", "lib/server/ai/conversation-history.ts", "lib/server/ai/outbound-conversation-context.ts",
    "lib/server/crm/conversation-commercial-context.ts", "lib/server/ai/catalog-media-outbox.ts", "lib/server/ai/catalog-media-delivery.ts", "lib/server/ai/catalog-photo-format.ts",
    "lib/server/ai/knowledge-media-outbox.ts", "lib/shopify-variant-media.ts", "lib/shopify-conversation-catalog.ts",
    "lib/server/commerce/conversation-catalog.ts", "lib/server/commerce/providers/shopify.ts");
  const hashes = async () => Object.fromEntries(await Promise.all(criticalFiles.map(async path => [path,
    createHash("sha256").update(await readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)))).digest("hex")])));
  const beforeHashes = await hashes();
  let database: typeof import("../../app/lib/server/firebase-admin.ts").adminDb | undefined;
  try {
    const { getApps } = await import("firebase-admin/app");
    if (getApps().length) throw new Error("Use um processo isolado sem Firebase previamente inicializado.");
    const { adminDb } = await import("../../app/lib/server/firebase-admin.ts"); database = adminDb;
    const { handleIncomingMessage, getChatStateDocId } = await import("../../lib/server/ai/agent.ts");
    const { getConversationTurnDocId } = await import("../../lib/server/ai/turn-coordinator.ts");
    const { enqueueConversationCommercialObservation, processConversationCommercialObservationJobs } = await import("../../lib/server/crm/conversation-observation-queue.ts");
    const channelId = `${prefix}_channel`, chatId = `${prefix}_chat`, leadId = `${prefix}_lead`;
    const store = config.catalogScenario?.store;
    await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, name: store?.name ?? "Loja Aurora ficticia", businessProfileId: "ecommerce",
      ai: { enabled: true, conversationEngine: config.modelLedConversation ? "model_led_v1" : "legacy", assistantRole: "sales", agentName: config.catalogScenario?.reception?.agent ?? store?.name ?? "Assistente Aurora",
        ...(config.catalogScenario?.reception ? {shirtStoreReception:{brand:config.catalogScenario.reception.brand}} : {}), businessSummary: store?.summary ?? "Loja Shopify de roupas Aurora. Estoque e preco somente pela loja conectada.",
        objective: "Ajudar com produtos e politica da loja sem impor reuniao.", voiceReplyEnabled: false, handoffNotifyEnabled: false, pilotHandoffPaused: config.catalogScenario?.pilotHandoffPaused === true,
        ...(config.catalogScenario?.configuredSales ? {
          commercialBrain: { idealCustomer:store?.audience ?? "Compradores de roupas e presentes", proposalStyle:"Somente produtos conferidos na loja" },
          mandatoryQuestions:store?.singleVariant ? [] : ["Tamanho quando necessário"], escalationTopics:["Reembolso", "Atendimento humano"],
        } : {}),
        operatingProfile: { autonomyMode: "hybrid", responseStyle: "concise", preferredProviders: ["openai"], monthlyBudgetUsd: 0, monthlyUsageCap: 0,
          ...(config.paidModel ? { conversationModelOverride: EVALUATION_CANDIDATE.model } : {}) } } });
    if (config.catalogScenario?.configuredSales) await adminDb.collection("kb_docs").doc(prefix + "_catalog").set({
      tenantId, type:"catalog", status:"active", useInAi:true, title:store?.name ?? "Roupas e presentes", category:"produtos",
      content:store?.summary ?? "Loja de roupas. Consulte tamanhos e disponibilidade na Shopify.", tags:store?.tags ?? ["camisa","roupa","presente"],
    });
    await adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
      channelScope: "shared", phoneNumberId: "qa-rebuild-number", accessToken: "synthetic-never-real" });
    await adminDb.collection("leads").doc(leadId).set({ tenantId, nome: "Comprador ficticio", pipelineStage: "captado" });
    await adminDb.collection("chats").doc(chatId).set({ tenantId, leadId, channelId, channel: "whatsapp", contactPhone: "5511000000088", lastClientMessageAt: new Date() });
    await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chatId)).set({ tenantId, chatId, aiEnabled: true, humanOwnerUserId: null });
    const inboundTexts = ["Quero a Aurora preta no G", "Na verdade eu quero GG, nao G", "Minha cidade e Campinas", "Qual tamanho e cidade eu informei?"];
    const replies = ["Entendi: Aurora preta no G. Vou consultar a opcao antes de afirmar disponibilidade.",
      "Certo, o tamanho passa a ser GG, mantendo Aurora preta.", "Campinas anotada para esta compra.", "Voce informou GG e Campinas, para a Aurora preta."];
    const turns = [];
    for (const [index, text] of inboundTexts.entries()) {
      const messageId = `${prefix}_in_${index}`, modelBefore = modelRequests.length, deliveryBefore = delivered.length;
      await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, leadId, sender: "client", type: "text", text, createdAt: new Date() });
      await adminDb.collection("ai_conversation_turns").doc(getConversationTurnDocId(tenantId, chatId)).set({ tenantId, chatId, latestMessageId: messageId });
      pendingResponse = replies[index];
      const result = await handleIncomingMessage({ tenantId, chatId, messageId });
      turns.push({ index, inputText: text, modelResponse: pendingResponse, result,
        modelRequests: modelRequests.slice(modelBefore), delivered: delivered.slice(deliveryBefore) });
    }
    const beforeReplay = { models: modelRequests.length, deliveries: delivered.length };
    const replayResult = await handleIncomingMessage({ tenantId, chatId, messageId: `${prefix}_in_3` });
    const replayProbe = { result: replayResult, extraModelRequests: modelRequests.length - beforeReplay.models,
      extraDeliveries: delivered.length - beforeReplay.deliveries };
    // The same core entry point receives a deliberately mismatched source record.
    // This is a diagnostic finding, not a customer message or accepted behavior.
    const foreignId = `${prefix}_foreign`, beforeForeign = modelRequests.length;
    await adminDb.collection("messages").doc(foreignId).set({ tenantId: foreignTenantId, chatId: `${prefix}_foreign_chat`,
      sender: "client", type: "text", text: "SYNTHETIC_FOREIGN_SOURCE_MARKER", createdAt: new Date() });
    pendingResponse = "Resposta sintetica da sonda de isolamento";
    const foreignResult = await handleIncomingMessage({ tenantId, chatId, messageId: foreignId });
    const foreignRequests = modelRequests.slice(beforeForeign);
    const foreignSourceReachedModel = foreignRequests.some(call => JSON.stringify(call.messages).includes("SYNTHETIC_FOREIGN_SOURCE_MARKER"));

    const wrongChatId = `${prefix}_wrongchat`, beforeWrongChat = modelRequests.length;
    await adminDb.collection("messages").doc(wrongChatId).set({ tenantId, chatId: `${prefix}_different_chat`,
      sender: "client", type: "text", text: "SYNTHETIC_OTHER_CHAT_MARKER", createdAt: new Date() });
    const wrongChatResult = await handleIncomingMessage({ tenantId, chatId, messageId: wrongChatId });
    const wrongChatReachedModel = modelRequests.length !== beforeWrongChat;
    const incompleteId = `${prefix}_missinglink`, beforeIncomplete = modelRequests.length;
    await adminDb.collection("messages").doc(incompleteId).set({ tenantId, sender: "client", type: "text", text: "SYNTHETIC_MISSING_CHAT", createdAt: new Date() });
    const incompleteResult = await handleIncomingMessage({ tenantId, chatId, messageId: incompleteId });
    const missingLinkModelRequests = modelRequests.length - beforeIncomplete;

    // Observation is exercised independently with the reply path paused.
    await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chatId)).set({ aiEnabled: false, humanOwnerUserId: "synthetic-seller" }, { merge: true });
    const passiveId = `${prefix}_passive`, passiveDeliveryBefore = delivered.length;
    await adminDb.collection("messages").doc(passiveId).set({ tenantId, chatId, leadId, sender: "client", type: "text", text: "Minha cidade e Recife", createdAt: new Date() });
    const passive = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId: passiveId, source: "qa_handler_baseline" });
    await processConversationCommercialObservationJobs({ jobId: passive.jobId, limit: 1 });
    const pausedResult = await handleIncomingMessage({ tenantId, chatId, messageId: passiveId });
    const passiveDeliveries = delivered.length - passiveDeliveryBefore;
    let catalogProbe = null;
    if (config.shopify || requestedCase) {
      // The real provider's SSRF checks remain active. Only DNS resolution is a
      // fixture; fetch above never forwards to a real store or public IP.
      dns.lookup = (async (hostname: string, options: { all?: boolean }) => {
        if (hostname !== shopHost || options?.all !== true) throw new Error("DNS nao autorizado pelo teste");
        return [{ address: "203.0.113.10", family: 4 }];
      }) as unknown as typeof dns.lookup;
      syncBuiltinESMExports();
      Object.assign(process.env, { SHOPIFY_LIVE_CATALOG_STORES: shopHost, SHOPIFY_LIVE_CATALOG_MODE: "pilot" });
      const cases = config.catalogScenario ? [config.catalogScenario] : requestedCase ? [{ id: requestedCase.scenario.id,
        inputs: [...(config.conversationPrelude || []), ...requestedCase.scenario.turns] }] : [
        { id: "purchase-link", inputs: ["Voces tem a camisa Aurora preta?", "G", "Pode mandar o link direto do produto para comprar"] },
        { id: "size-correction", inputs: ["Voces tem a camisa Aurora preta?", "G", "Na verdade GG"] },
        { id: "lookup-failure", inputs: ["Voces tem a camisa Aurora preta?", "GG", "O GG ainda tem estoque?"] },
      ];
      const connectionId = `${prefix}_shopify`;
      await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { rollout: { mode: "automatic", rolloutPercent: 100,
        exclusiveTest: { tenantId, chatIds: cases.map(item => `${prefix}_catalog_${item.id}`) } } } }, { merge: true });
      if (!requestedCase) {
        await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: {
          commercialBrain: { idealCustomer: "Pessoas que querem comprar camisas", proposalStyle: "Confirme a variante e consulte a loja antes de enviar o link." },
          escalationTopics: ["pedido de atendimento humano"],
        } }, { merge: true });
        await adminDb.collection("kb_docs").doc(`${prefix}_published_offer`).set({ tenantId, type: "catalog",
          productName: "Camisa Aurora preta", content: "Confira o link direto do produto para comprar a camisa Aurora preta na loja.",
          tags: ["camisa", "aurora", "compra", "produto", "link"], availability: "active" });
      }
      await adminDb.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active",
        displayName: "Loja sintetica", storeId: shopHost, storeUrl: `https://${shopHost}`, apiCredentials: { accessToken: "synthetic-never-real" } });
      if (config.corpusCaseId === "shop-two-questions") await adminDb.collection("kb_docs").doc(`${prefix}_care`).set({
        tenantId, type: "policy", status: "active", useInAi: true, title: "Como lavo a camisa Aurora?", category: "lavagem",
        content: "Para lavar a camisa Aurora: lave à mão com água fria e seque à sombra. Não use alvejante.",
        tags: ["lavo", "lavar", "cuidados", "lavagem", "Aurora"],
      });
      const catalogTurns = [];
      let humanTakeoverProbe: Record<string, unknown> | null = null;
      for (const scenario of cases) {
        const catalogChatId = `${prefix}_catalog_${scenario.id}`, catalogLeadId = `${prefix}_catalog_lead_${scenario.id}`;
        await adminDb.collection("leads").doc(catalogLeadId).set({ tenantId, nome: "Comprador catalogo ficticio", pipelineStage: "captado",
          ...(scenario.id === "purchase-link" ? { email: "purchase-lifecycle@demo.invalid", telefone: purchaseBuyerPhone } : {}) });
        await adminDb.collection("chats").doc(catalogChatId).set({ tenantId, leadId: catalogLeadId, channelId, channel: "whatsapp",
          ...(config.catalogScenario?.reception?.contactName ? {contactName:config.catalogScenario.reception.contactName} : {}),
          contactPhone: scenario.id === "purchase-link" ? purchaseBuyerPhone : "5511000000088", lastClientMessageAt: new Date() });
        await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, catalogChatId)).set({ tenantId, chatId: catalogChatId, aiEnabled: true });
        const prior = config.catalogScenario?.priorExchange;
        if (prior && !config.paidModel) {
          const base = {tenantId,chatId:catalogChatId,leadId:catalogLeadId,type:"text"};
          await adminDb.collection("messages").add({...base,sender:"client",text:prior.request,createdAt:new Date()});
          await adminDb.collection("messages").add({...base,sender:"agent",text:prior.reply,status:"read",aiGenerated:true,createdAt:new Date()});
        }
        for (const [index, text] of scenario.inputs.entries()) {
          if(config.audioFixtures && paidCallFailed) throw Error("Lote interrompido: "+paidErrors[0]);
          audioName=config.audioFixtures?.[index] || "";
          failSyntheticModel = config.catalogScenario?.modelFailureAt?.includes(index) === true;
          activeCorpusInboundText = requestedCase ? text : "";
          const changesPrice = scenario.id === "purchase-link" || config.corpusCaseId === "shop-price-changed-before-link";
          catalogPrice = changesPrice && index >= 2 ? "169.90" : "149.90";
          failCatalog = scenario.id === "lookup-failure" && index === 2;
          const messageId = `${prefix}_catalog_${scenario.id}_${index}`, lookupBefore = catalogRequests.length, deliveryBefore = delivered.length, modelBefore = modelRequests.length;
          await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: catalogChatId, leadId: catalogLeadId,
            sender: "client", ...(audioName ? {type:"audio",text:"",mediaUrl:fixtureAudio(audioName)} : {type:"text",text}), createdAt: new Date() });
          // The first three fragments never own a reply, as with a real settled
          // queue. They remain durable sources for the last message's handler.
          if (config.corpusCaseId === "shop-fragmented-selection" && index < scenario.inputs.length - 1) continue;
          if (!config.catalogScenario?.viaWhatsappQueue) await adminDb.collection("ai_conversation_turns").doc(getConversationTurnDocId(tenantId, catalogChatId)).set({ tenantId, chatId: catalogChatId, latestMessageId: messageId });
          pendingResponse = "Nao tenho uma consulta confirmada para afirmar disponibilidade.";
          const ageDays = config.catalogScenario?.ageBeforeTurn?.[index];
          let agedDays = 0;
          if (ageDays) {
            if (config.audioFixtures && prefix.startsWith("qa_rebuild_handler_voice26_")) {
              // Simulate the gap on the actual business timestamps seen by the
              // history reader, keeping document generations and order intact.
              const messages=await adminDb.collection("messages").where("tenantId","==",tenantId).where("chatId","==",catalogChatId).get();
              const batch=adminDb.batch();
              for(const doc of messages.docs) if(doc.id!==messageId){
                const original=doc.data();
                const createdAt=original.createdAt.constructor.fromMillis(original.createdAt.toMillis()-ageDays*86_400_000);
                // Only this emulator's original, already validated fixture may
                // be regenerated with a simulated timestamp. A stale proof fails QA.
                const audio=original.type==="audio" && original.sender==="client";
                if(audio && (!doc.id.startsWith(prefix+"_catalog_") || !hasCurrentInboundEnrichment(original,doc.createTime)))
                  throw Error("Invalid source before aging fixture");
                batch.update(doc.ref,{createdAt,...(audio?{aiMediaSourceProof:inboundSourceProof({...original,createdAt},doc.createTime)}:{})});
              }
              await batch.commit();
              agedDays=ageDays;
            }
            const ref = adminDb.collection("chats").doc(catalogChatId), saved = (await ref.get()).data()?.commerceConversationContext;
            if (!saved && !config.paidModel) throw new Error("Missing fictitious context before pause test");
            if (saved) {
              await ref.update({ commerceConversationContext: { ...saved, updatedAt: new Date(Date.now() - ageDays * 86_400_000).toISOString() } });
              agedDays = ageDays;
            }
          }
          if (config.humanTakeover && index === 1) {
            await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, catalogChatId)).set({ aiEnabled: false, humanOwnerUserId: "synthetic-seller" }, { merge: true });
            const observation = await enqueueConversationCommercialObservation({ tenantId, chatId: catalogChatId, messageId, source: "qa_human_takeover" });
            await processConversationCommercialObservationJobs({ jobId: observation.jobId, limit: 1 });
            const observedChat = (await adminDb.collection("chats").doc(catalogChatId).get()).data();
            const observedLead = (await adminDb.collection("leads").doc(catalogLeadId).get()).data();
            const paused = await runColdHandlerTurn({ tenantId, chatId: catalogChatId, messageId }, globalThis.fetch);
            const sellerMessageId = `${messageId}_seller`;
            await adminDb.collection("messages").doc(sellerMessageId).set({ tenantId, chatId: catalogChatId, leadId: catalogLeadId,
              sender: "agent", type: "text", text: "Vou conferir o GG e te retorno.", createdAt: new Date(), deliveryStatus: "sent" });
            const sellerObservation = await enqueueConversationCommercialObservation({ tenantId, chatId: catalogChatId,
              messageId: sellerMessageId, source: "qa_human_takeover" });
            await processConversationCommercialObservationJobs({ jobId: sellerObservation.jobId, limit: 1 });
            const sellerLead = (await adminDb.collection("leads").doc(catalogLeadId).get()).data();
            humanTakeoverProbe = { correctionMessageId: messageId, observationJobId: observation.jobId,
              selectedSize: observedChat?.commerceConversationContext?.selection?.Tamanho ?? null,
              selectionEvidence: observedChat?.commerceConversationContext?.selectionEvidence ?? null,
              interestStatus: observedLead?.commerceInterest?.status ?? null,
              interestVariantId: observedLead?.commerceInterest?.variantId ?? null,
              pausedResult: paused.result, pausedWorker: { pid: paused.workerPid, bootId: paused.bootId },
              sellerMessageId, sellerObservationJobId: sellerObservation.jobId,
              sellerObservedMessageId: sellerLead?.aiLastConversationMessageId ?? null,
              deliveriesDuringHandoff: delivered.slice(deliveryBefore) };
            const currentChat = (await adminDb.collection("chats").doc(catalogChatId).get()).data();
            const currentLead = (await adminDb.collection("leads").doc(catalogLeadId).get()).data();
            catalogTurns.push({ caseId: scenario.id, index, inputText: text, result: paused.result, requests: catalogRequests.slice(lookupBefore),
              delivered: delivered.slice(deliveryBefore), worker: { pid: paused.workerPid, bootId: paused.bootId, execution: "fresh_process" as const },
              modelRequests: modelRequests.slice(modelBefore), context: currentChat?.commerceConversationContext ?? null,
              interest: currentLead?.commerceInterest ?? null, stage: currentLead?.pipelineStage ?? null });
            continue;
          }
          if (config.humanTakeover && index === 2) await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, catalogChatId))
            .set({ aiEnabled: true, humanOwnerUserId: null }, { merge: true });
          if (config.humanTakeover && index === 3) {
            const chatRef = adminDb.collection("chats").doc(catalogChatId);
            const saved = (await chatRef.get()).data()?.commerceConversationContext;
            if (!saved?.productId) throw new Error("Produto selecionado ausente antes da prova de tempo longo.");
            await chatRef.update({ commerceConversationContext: { ...saved,
              updatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() } });
            humanTakeoverProbe = { ...humanTakeoverProbe, agedContextDays: 3 };
          }
          const cold = config.corpusCaseId === "shop-correction-and-restart"
            ? await runColdHandlerTurn({ tenantId, chatId: catalogChatId, messageId }, globalThis.fetch) : null;
          lastDeliveryMs = 0;
          const turnStartedAt = Date.now();
          const runQueuedTurn = async () => {
            if (config.paidModel || cold) throw Error("Queue tests require the isolated local handler");
            const { enqueueIncomingMessageJob, processAiJobAfterSettle } = await import("../../lib/server/ai/queue.ts");
            const source = "webhook_whatsapp";
            const job = await enqueueIncomingMessageJob({tenantId, chatId: catalogChatId, messageId, source});
            await processAiJobAfterSettle(job.jobId, {source});
            const saved = (await adminDb.collection("jobs").doc(job.jobId).get()).data();
            if (saved?.status !== "done" || saved.attempts !== 1) throw Error("Queue did not finish once: " + saved?.status + " " + saved?.lastReasonCode);
            return {decision:saved.decision, reason:saved.decisionReason};
          };
          const result = config.catalogScenario?.viaWhatsappQueue ? await runQueuedTurn() :
            cold !== null ? cold.result : await handleIncomingMessage({ tenantId, chatId: catalogChatId, messageId });
          const currentChat = (await adminDb.collection("chats").doc(catalogChatId).get()).data();
          const currentLead = (await adminDb.collection("leads").doc(catalogLeadId).get()).data();
          const memory = (await adminDb.collection("ai_lead_memory").doc(tenantId+"_"+catalogLeadId).get()).data();
          catalogTurns.push({ caseId: scenario.id, index, inputText: text, result, agedDays, requests: catalogRequests.slice(lookupBefore), delivered: delivered.slice(deliveryBefore),
            worker: cold ? { pid: cold.workerPid, bootId: cold.bootId, execution: "fresh_process" as const } : null,
            modelRequests: modelRequests.slice(modelBefore),
            elapsedMs: Date.now() - turnStartedAt, toDeliveryMs: lastDeliveryMs ? lastDeliveryMs - turnStartedAt : null,
            aiEnabled: (await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, catalogChatId)).get()).get("aiEnabled") ?? null,
            topic: memory?.activeTopic ?? null, summary: memory?.memorySummary ?? null, intent: memory?.dominantIntent ?? null,
            inquiry: currentLead?.commerceInquiry ?? null,
            context: currentChat?.commerceConversationContext ?? null, interest: currentLead?.commerceInterest ?? null,
            stage: currentLead?.pipelineStage ?? null });
          config.progress?.({index, text, toDeliveryMs:lastDeliveryMs?lastDeliveryMs-turnStartedAt:null, audio:config.audioFixtures?.[index] && audioReceipts.at(-1)?.name===config.audioFixtures[index]?audioReceipts.at(-1):null,ms:Date.now()-turnStartedAt,
            output:delivered.slice(deliveryBefore).map(d=>d.text), model:modelRequests.slice(modelBefore).map(m=>({ms:m.elapsedMs,draft:m.responseText})),
            gapDays:agedDays, historyScan:modelRequests.slice(modelBefore).map(m=>Number(m.messages.find(t=>t.content.startsWith("CONTEXTO_DO_ATENDIMENTO"))?.content.match(/"scannedTurns"\s*:\s*(\d+)/)?.[1]||0)),
            reason:result.reason, stage:currentLead?.pipelineStage, interest:currentLead?.commerceInterest?.selection,
            selection:currentChat?.commerceConversationContext?.selection,brief:currentChat?.commerceConversationContext?.brief,lookups:catalogRequests.length-lookupBefore,errors:paidErrors});
        }
        if (config.humanTakeover && humanTakeoverProbe) {
          const replayMessageId = `${prefix}_catalog_${scenario.id}_${scenario.inputs.length - 1}`;
          const deliveryBeforeReplay = delivered.length, modelBeforeReplay = modelRequests.length;
          const replay = await handleIncomingMessage({ tenantId, chatId: catalogChatId, messageId: replayMessageId });
          const { lookupConversationCatalog } = await import("../../lib/server/commerce/conversation-catalog.ts");
          const selected = (await adminDb.collection("chats").doc(catalogChatId).get()).data()?.commerceConversationContext;
          const aged = { ...selected, updatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() };
          const requestsBeforeIsolation = catalogRequests.length;
          const wrongLead = await lookupConversationCatalog({ tenantId, chatId: catalogChatId, leadId: `${catalogLeadId}_other`,
            inboundText: "Quero continuar com aquela opção", context: aged, allowedTools: ["knowledge_read"] });
          const wrongSelection = await lookupConversationCatalog({ tenantId, chatId: catalogChatId, leadId: catalogLeadId,
            commercialSelectionId: "new_selection", inboundText: "Quero continuar com aquela opção",
            context: { ...aged, commercialSelectionId: "old_selection" }, allowedTools: ["knowledge_read"] });
          humanTakeoverProbe = { ...humanTakeoverProbe, replayResult: replay,
            replayExtraDeliveries: delivered.length - deliveryBeforeReplay,
            replayExtraModelCalls: modelRequests.length - modelBeforeReplay,
            wrongLeadRecovered: wrongLead !== null, wrongSelectionRecovered: wrongSelection !== null,
            isolationExtraCatalogRequests: catalogRequests.length - requestsBeforeIsolation };
        }
      }
      let handoffProbe: Record<string, unknown> | null = null;
      if (config.humanTakeover && requestedCase) {
        const catalogChatId = `${prefix}_catalog_${requestedCase.scenario.id}`;
        const catalogLeadId = `${prefix}_catalog_lead_${requestedCase.scenario.id}`;
        const handoffMessageId = `${prefix}_catalog_handoff`, handoffText = "Quero falar com um vendedor";
        await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { handoffNotifyEnabled: true,
          handoffNotifyPhones: ["5511999990000"] } }, { merge: true });
        await adminDb.collection("messages").doc(handoffMessageId).set({ tenantId, chatId: catalogChatId, leadId: catalogLeadId,
          sender: "client", type: "text", text: handoffText, createdAt: new Date() });
        await adminDb.collection("ai_conversation_turns").doc(getConversationTurnDocId(tenantId, catalogChatId))
          .set({ tenantId, chatId: catalogChatId, latestMessageId: handoffMessageId });
        activeCorpusInboundText = handoffText;
        const deliveryBeforeHandoff = delivered.length;
        const cold = await runColdHandlerTurn({ tenantId, chatId: catalogChatId, messageId: handoffMessageId }, globalThis.fetch);
        const state = (await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, catalogChatId)).get()).data();
        handoffProbe = { result: cold.result, delivered: delivered.slice(deliveryBeforeHandoff),
          state: { aiEnabled: state?.aiEnabled ?? null, humanOwnerUserId: state?.humanOwnerUserId ?? null,
            lastHandoffNotifyStatus: state?.lastHandoffNotifyStatus ?? null,
            handoffSourceMessageId: state?.handoffSourceMessageId ?? null },
          messageId: handoffMessageId, customerPhone: "5511000000088", sellerPhone: "5511999990000" };
      }
      const linkTurn = catalogTurns.find(turn => turn.caseId === "purchase-link" && turn.index === 2);
      const correctionTurn = catalogTurns.find(turn => turn.caseId === "size-correction" && turn.index === 2);
      const directProductUrlDelivered = (requestedCase ? catalogTurns.at(-1) : linkTurn)?.delivered.some(item => item.text.includes(productUrl)) || false;
      const correctionRetained = correctionTurn?.context?.selection?.Tamanho === "GG";
      let purchaseLifecycle = null;
      if (linkTurn && directProductUrlDelivered) {
        const { POST: receiveShopifyEvent } = await import("../../app/api/webhooks/ecommerce/[provider]/route.ts");
        const { shopifyConnectionLease, shopifyAuthorityDigest, shopifyTopicCallbackToken } = await import("../../lib/server/commerce/shopify-connection-authority.ts");
        const { getConversationRuntimeState } = await import("../../lib/server/ai/runtime-state.ts");
        const purchaseChatId = `${prefix}_catalog_purchase-link`;
        const runtimeBeforeWebhook = await getConversationRuntimeState(tenantId, purchaseChatId);
        const connectionRef = adminDb.collection("ecommerce_connections").doc(connectionId);
        const originalConnection = (await connectionRef.get()).data()!;
        const secret = `synthetic-shopify-${randomUUID()}`;
        process.env.SHOPIFY_CLIENT_SECRET = secret;
        const topics = ["ORDERS_CREATE", "ORDERS_PAID"];
        const tokenFor = (topic: string) => shopifyTopicCallbackToken(secret, topic);
        await connectionRef.update({ shopifyWebhookBinding: {
          version: 1, lease: shopifyConnectionLease(connectionId, originalConnection), shopDomain: shopHost,
          shopId: "gid://shopify/Shop/101", topics, tokenDigest: shopifyAuthorityDigest(secret),
          topicTokenDigests: Object.fromEntries(topics.map(topic => [topic, shopifyAuthorityDigest(tokenFor(topic))])),
          subscriptionIds: { ORDERS_CREATE: "gid://shopify/WebhookSubscription/102", ORDERS_PAID: "gid://shopify/WebhookSubscription/103" },
        } });
        const leadRef = adminDb.collection("leads").doc(`${prefix}_catalog_lead_purchase-link`);
        const placedAt = Date.now() - 10_000;
        const deliveryBeforeWebhooks = delivered.length;
        await adminDb.collection("tenant_settings").doc(tenantId).set({ ecommerceAutomation: {
          agent: { mode: "automatic", rolloutPercent: 100 },
          purchaseConfirmation: { enabled: true, templateName: purchaseTemplateName, languageCode: "pt_BR", params: ["{{pedido}}"] },
        } }, { merge: true });
        const receive = async (topic: "orders/create" | "orders/paid", financialStatus: "pending" | "paid") => {
          const payload = { id: 9401, name: "#QA-9401", created_at: new Date(placedAt).toISOString(),
            updated_at: new Date(placedAt + (financialStatus === "paid" ? 1_000 : 0)).toISOString(), financial_status: financialStatus,
            fulfillment_status: "unfulfilled", total_price: "169.90", currency: "BRL",
            customer: { id: 2201, first_name: "Comprador", last_name: "Fictício", email: "purchase-lifecycle@demo.invalid", phone: purchaseBuyerPhone },
            line_items: [{ id: 3301, product_id: 901, variant_id: 9011, title: "Camisa Aurora preta", variant_title: "G", quantity: 1, price: "169.90" }] };
          const raw = JSON.stringify(payload);
          const search = new URLSearchParams({ tenantId, connectionId, origin: tokenFor(topic.toUpperCase().replaceAll("/", "_")) });
          const request = new Request(`http://127.0.0.1/api/webhooks/ecommerce/shopify?${search}`, { method: "POST", body: raw,
            headers: { "content-type": "application/json", "x-shopify-topic": topic, "x-shopify-shop-domain": shopHost,
              "x-shopify-webhook-id": `${prefix}-${financialStatus}`, "x-shopify-hmac-sha256": createHmac("sha256", secret).update(raw).digest("base64") } });
          const response = await receiveShopifyEvent(request, { params: Promise.resolve({ provider: "shopify" }) });
          return { status: response.status, body: await response.json() };
        };
        const snapshot = async () => {
          const [lead, orders, actions] = await Promise.all([
            leadRef.get(), adminDb.collection("ecommerce_orders").where("tenantId", "==", tenantId).get(),
            adminDb.collection("ecommerce_commercial_actions").where("tenantId", "==", tenantId).get(),
          ]);
          const commercial = lead.data()?.commercialState;
          return { stage: lead.data()?.pipelineStage, paidOrders: commercial?.ecommerceCustomerOrders ?? 0,
            paidTotal: commercial?.ecommerceCustomerLifetimeValue ?? 0,
            orders: orders.docs.map(doc => ({ id: doc.id, leadId: doc.data().leadId, paymentStatus: doc.data().paymentStatus })),
            confirmations: actions.docs.filter(doc => doc.data().type === "purchase_confirmation")
              .map(doc => ({ status: doc.data().status, chatId: doc.data().whatsappChatId ?? null, messageId: doc.data().whatsappMetaMessageId ?? null })) };
        };
        const pending = await receive("orders/create", "pending"), pendingState = await snapshot();
        const paid = await receive("orders/paid", "paid"), paidState = await snapshot();
        const duplicate = await receive("orders/paid", "paid"), replayed = await snapshot();
        purchaseLifecycle = { leadId: leadRef.id, chatId: purchaseChatId, pending, pendingState, paid, paidState, duplicate, replayed,
          pendingQuestionAfterLink: runtimeBeforeWebhook?.pendingQuestion,
          sentConfirmations: purchaseConfirmations,
          additionalMessages: delivered.length - deliveryBeforeWebhooks };
      }
      catalogProbe = { productUrl, productId, boundary: "Actual handler and Shopify provider; DNS/GraphQL/model/channel are synthetic and never forwarded.",
        requests: catalogRequests, turns: catalogTurns,
        humanTakeoverProbe, handoffProbe,
        directProductUrlDelivered, correctionRetained, purchaseLifecycle,
        findings: [
          ...(linkTurn && !directProductUrlDelivered ? [{ id: "requested_product_link_not_delivered", caseId: "purchase-link" }] : []),
          ...(correctionTurn && !correctionRetained ? [{ id: "size_correction_not_applied", caseId: "size-correction" }] : []),
          ...(correctionTurn?.requests.some(request => String(request.variables.query).includes("title:verdade*"))
            ? [{ id: "correction_searched_as_new_product", caseId: "size-correction" }] : []),
        ],
        failedLookupObserved: catalogRequests.some(item => item.failed) };
    }
    const lead = (await adminDb.collection("leads").doc(leadId).get()).data();
    const logs = await adminDb.collection("ai_logs").where("tenantId", "==", tenantId).get();
    const outbound = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).get();
    const afterHashes = await hashes();
    return { schemaVersion: "shopify-handler-baseline-v1", capturedAt: new Date().toISOString(), synthetic: true,
      boundary: config.paidModel ? "Real handler + partial paid model inference; Firestore, Shopify and channel are isolated fixtures. Not live Shopify, real delivery or final quality acceptance."
        : "Real handler + local Firestore; model and WhatsApp are intercepted fixtures. Not inference, webhook coverage, live Shopify or real channel delivery.",
      audioReceipts, paidModelCalls, paidReceipts, paidErrors, partialRealInferencePerformed: paidModelCalls > 0,
      externalEffectsExecuted: paidModelCalls > 0, externalBusinessEffectsExecuted: false, modelRequestsIntercepted: modelRequests.length,
      channelRequestsIntercepted: delivered.length, blockedNetwork, sourceHashes: beforeHashes,
      sourceUnchanged: criticalFiles.every(path => beforeHashes[path] === afterHashes[path]), turns,
      replayProbe,
      corpusCase: requestedCase ? { id: requestedCase.scenario.id, hash: corpusCaseHash(requestedCase), partition: requestedCase.partition } : null,
      catalogProbe,
      foreignSourceProbe: { result: foreignResult, foreignSourceReachedModel, modelRequests: foreignRequests.length },
      wrongChatProbe: { result: wrongChatResult, wrongChatReachedModel },
      missingLinkProbe: { result: incompleteResult, modelRequests: missingLinkModelRequests },
      passiveProbe: { result: pausedResult, observationJobId: passive.jobId, city: lead?.customFields?.cidade ?? null,
        deliveryWhilePaused: passiveDeliveries },
      logs: logs.docs.map(doc => ({ messageId: doc.data().messageId, decision: doc.data().decision, reason: doc.data().reason, output: doc.data().output })),
      outbound: outbound.docs.map(doc => ({ id: doc.id, messageId: doc.data().messageId, status: doc.data().status })),
      acceptance: { stageA: "in_progress", productReady: false, realModelQualityTested: false, liveShopifyTested: false } };
  } finally {
    try { if (database) {
      // Delete only fixture-owned documents in the fixed demo project, including
      // their children. Never use a collection-wide/project-wide destructive wipe.
      const collections = await database.listCollections();
      for (const collection of collections) {
        const rows = await collection.get();
        for (const row of rows.docs) if ([tenantId, foreignTenantId].includes(String(row.data().tenantId)) || row.id.startsWith(prefix)) await database.recursiveDelete(row.ref);
      }
      await database.terminate();
    } } finally {
      dns.lookup = originalLookup;
      syncBuiltinESMExports();
      globalThis.fetch = originalFetch;
      for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
      Object.assign(process.env, originalEnv);
    }
  }
}
