import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { connectionConfigFromDoc, getCommerceProvider, readCommerceCredentials } from "./registry";
import type { AiConversationRollout } from "@/lib/ai-conversation-rollout";
import { isExplicitAiTestConversation } from "@/lib/ai-exclusive-test-safety";
import { merchantAliasSearch, matchingMerchantTag } from "@/lib/catalog-merchant-alias";
import { shopifyConnectionLease, assertShopifyConnectionLease } from "./shopify-connection-authority";
import { requestsCatalogPhotos } from "@/lib/shopify-conversation-catalog";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { catalogSearchPhrase, catalogTurnFallback, isCatalogTurn, resolveCatalogConversation,
  usableCommerceContext, selectedCatalogIntent, applySelectedCatalogSize, isLiveCatalogPilotAllowed, catalogFollowup, catalogSocialReply, wantsStoreWebsite,
  welcomeCatalogTurn, resolveStoreWebsite, acceptedCatalogInterpretation, isProtectedCommerceTurn,
  catalogAlternativePhrase, catalogRecoveryTurn, productDisplayName, catalogDiscoveryTurn, catalogRequestText, requestsSelectedPurchaseLink,
  restoreCatalogDiscoveryContext, acceptedCatalogContinuation, type CommerceConversationTurn, type CommerceConversationContext } from "@/lib/shopify-conversation-catalog";

// Explicit store allowlist for the pilot. No new behavior for other companies.
export async function lookupConversationCatalog(input: {
  tenantId: string; chatId?: string; leadId?: string | null; commercialSelectionId?: string | null;
  inboundText: string; context?: unknown; campaignOffer?: string | null;
  allowedTools: readonly string[]; resetTopic?: boolean; preview?: boolean;
  hasReplied?: boolean;
  // Must be the tenant/lead/source-bounded history, excluding the current turn.
  previousMessages?: readonly { sender: string; text: string }[];
  interpretation?: unknown; allowSemanticRetry?: boolean; finalAttempt?: boolean;
  continuation?: unknown;
  requestedSize?: string | null;
  browse?: unknown;
  // Trusted tenant settings, never a value supplied by a contact or model.
  rollout?: AiConversationRollout;
}): Promise<CommerceConversationTurn | null> {
  // Publication does not silently activate new replies to real customers.
  if (!input.preview && process.env.SHOPIFY_LIVE_CATALOG_MODE !== "live" && !input.chatId) return null;
  const recent = input.resetTopic ? null : usableCommerceContext(input.context);
  const continuation = acceptedCatalogContinuation(input.continuation, input.inboundText);
  const referentialIntent = selectedCatalogIntent(input.inboundText) || continuation;
  let purchaseLinkRequested = requestsSelectedPurchaseLink(input.inboundText, null);
  // A greeting after a pause must not erase the buyer's stored preferences.
  // Only same-lead/selection references survive; every commercial claim still
  // requires a fresh provider lookup before a product or link can be offered.
  const durable = !recent && !input.resetTopic && (referentialIntent || catalogSocialReply(input.inboundText) || requestsCatalogPhotos(input.inboundText)) && input.leadId
    ? usableCommerceContext(input.context, Date.now(), 90 * 86_400_000) : null;
  const candidate = recent || (durable && (durable.productId || durable.pendingProducts || durable.discovery) && durable.leadId === input.leadId ? durable : null);
  const previous = candidate && (
    candidate.leadId && candidate.leadId !== input.leadId
    || candidate.commercialSelectionId && candidate.commercialSelectionId !== input.commercialSelectionId
    || input.commercialSelectionId && candidate.commercialSelectionId !== input.commercialSelectionId
  ) ? null : candidate;
  const interpretedQuery = acceptedCatalogInterpretation(input.interpretation, input.inboundText);
  // A continuation with no existing product cannot turn conversational filler
  // into a title search. Let the planner repair its tool choice instead.
  if (continuation && !interpretedQuery && (!previous || !previous.productId && !previous.pendingProducts)) return null;
  const browseData = input.browse && typeof input.browse === "object" ? input.browse as Record<string, unknown> : null;
  const browse = !!browseData && typeof browseData.evidence === "string" && !!browseData.evidence.trim()
    && input.inboundText.toLowerCase().includes(browseData.evidence.trim().toLowerCase())
    && typeof browseData.confidence === "number" && Number.isFinite(browseData.confidence) && browseData.confidence >= 0.9 && browseData.confidence <= 1;
  const continueSelection = continuation && !interpretedQuery && Boolean(input.leadId) && selectedCatalogIntent(input.inboundText)?.kind !== "size" && previous?.productId && !previous.pendingProducts
    && previous.leadId === input.leadId && (previous.commercialSelectionId || "") === (input.commercialSelectionId || "");
  if (!input.allowedTools.includes("knowledge_read") || isProtectedCommerceTurn(input.inboundText)
    || (!isCatalogTurn(input.inboundText, previous) && !interpretedQuery && !continueSelection && !browse)) return null;
  const exclusiveTest = isExplicitAiTestConversation(input);
  const unavailable = () => catalogRecoveryTurn(catalogTurnFallback("unavailable", ""), "lookup_unavailable", catalogSearchPhrase(input.inboundText));
  const stores = (process.env.SHOPIFY_LIVE_CATALOG_STORES || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (!stores.length) return exclusiveTest ? unavailable() : null;
  const snap = await adminDb.collection("ecommerce_connections").where("tenantId", "==", input.tenantId).limit(20).get();
  const connections = snap.docs.filter((doc) => {
    const data = doc.data();
    return data.provider === "shopify" && data.status === "active" && stores.includes(String(data.storeId || "").toLowerCase());
  });
  if (!connections.length) return exclusiveTest ? unavailable() : null;
  if (!input.preview && process.env.SHOPIFY_LIVE_CATALOG_MODE !== "live"
    && !exclusiveTest
    && !connections.every((doc) => isLiveCatalogPilotAllowed({ tenantId: input.tenantId, chatId: input.chatId, pilot: doc.data().liveCatalogPilot }))) return null;
  try { await assertTenantModule(input.tenantId, "commerce"); } catch { return exclusiveTest ? unavailable() : null; }
  if (connections.length !== 1 || snap.size === 20) return catalogTurnFallback("store_selection", "Há mais de uma loja possível. De qual loja e modelo você quer saber?");
  const connection = connections[0];
  const compatiblePrevious = restoreCatalogDiscoveryContext(previous?.connectionId === connection.id ? previous : null, input.previousMessages);
  const present = (turn: CommerceConversationTurn) => welcomeCatalogTurn(turn, input.hasReplied !== false);
  const social = catalogSocialReply(input.inboundText);
  if (social) return { ...catalogTurnFallback("social", social), decision: "respond", context: compatiblePrevious || {
    connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(), discovery: true,
  } };
  const requestText = catalogRequestText(input.inboundText, compatiblePrevious);
  const discovery = catalogDiscoveryTurn(input.inboundText, compatiblePrevious, connection.id);
  if (discovery && !browse && !wantsStoreWebsite(input.inboundText)) return present(discovery);
  purchaseLinkRequested = requestsSelectedPurchaseLink(input.inboundText, compatiblePrevious)
    || Boolean(continueSelection && continuation === "purchase_link");
  const websiteRequested = wantsStoreWebsite(input.inboundText)
    || Boolean(!purchaseLinkRequested && compatiblePrevious?.awaitingWebsite && /^(sim|quero|pode|pode sim|manda|pode mandar)[!.\s]*$/i.test(input.inboundText.trim()));
  const photoRequested = requestsCatalogPhotos(input.inboundText);
  const followupText = photoRequested ? input.inboundText.replace(/\b(fotos?|imagens?)\b/giu, "") : input.inboundText;
  const contextualFollowup = catalogFollowup(followupText, compatiblePrevious || {
    connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(), discovery: true,
  });
  if (contextualFollowup.turn?.status === "unsupported_media") return present(contextualFollowup.turn);
  const followup: ReturnType<typeof catalogFollowup> = contextualFollowup.turn?.status === "unsupported_media"
    ? contextualFollowup : continueSelection && compatiblePrevious?.productId
    ? { productId: compatiblePrevious.productId } : photoRequested && compatiblePrevious?.productId && !interpretedQuery
    ? { productId: compatiblePrevious.productId } : catalogFollowup(followupText, compatiblePrevious || {
    connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(), discovery: true,
  });
  if (followup.turn && !browse && !websiteRequested && !interpretedQuery) return present({ ...followup.turn,
    needsInterpretation: Boolean(followup.turn.needsInterpretation && input.allowSemanticRetry && !input.finalAttempt) });
  const selectionIntent = compatiblePrevious?.productId && followup.productId === compatiblePrevious.productId
    ? selectedCatalogIntent(input.inboundText) : null;
  const revisedSelection = compatiblePrevious && selectionIntent?.kind === "size"
    ? applySelectedCatalogSize(compatiblePrevious, selectionIntent.value, new Date().toISOString()) : compatiblePrevious;
  const phrase = followup.productId ? "" : interpretedQuery || followup.query || catalogSearchPhrase(requestText);
  // A campaign supplies a search hint only, never evidence of a product match.
  const query = phrase || (!compatiblePrevious ? catalogSearchPhrase(input.campaignOffer || "") : "");
  if (!browse && !query && !compatiblePrevious?.productId && !followup.productId && !websiteRequested) return present(catalogTurnFallback("product_required", "Qual é o modelo da camisa e a temporada que você procura?"));
  try {
    const data = connection.data();
    const provider = getCommerceProvider(data.provider);
    if (!provider.lookupCatalog) return catalogTurnFallback("unavailable", "Não consegui consultar a loja agora. Posso pedir à equipe para verificar?");
    const lookup = (params: { query?: string; productId?: string; browse?: boolean }) => provider.lookupCatalog!({ connection: connectionConfigFromDoc(connection.id, data), credentials: readCommerceCredentials(data.apiCredentials), ...params });
    let catalog = await lookup({
      ...(websiteRequested ? { query: "camisa" } : browse ? { browse: true } : followup.productId ? { productId: followup.productId } : query ? { query } : { productId: compatiblePrevious!.productId }) });
    if (websiteRequested) return present(resolveStoreWebsite(catalog, compatiblePrevious));
    let aliasResolution: CommerceConversationContext["aliasResolution"] | undefined;
    if (!followup.productId && query && catalog.productsComplete && !catalog.products.length && provider.lookupCatalogAliases) {
      const search = merchantAliasSearch(input.inboundText);
      if (search.aliases.length) {
        const lease = shopifyConnectionLease(connection.id, data);
        const verify = async () => {
          await assertTenantModule(input.tenantId, "commerce");
          await adminDb.runTransaction(async tx => {
            await assertShopifyConnectionLease(tx, connection.id, input.tenantId, lease);
            const current = await tx.get(connection.ref);
            if (!current.createTime || !connection.createTime || !current.createTime.isEqual(connection.createTime)) throw new Error("COMMERCE_ALIAS_CONNECTION_RECREATED");
          });
        };
        await verify();
        const result = await provider.lookupCatalogAliases({ connection: connectionConfigFromDoc(connection.id, data),
          credentials: readCommerceCredentials(data.apiCredentials), aliases: search.aliases, titleTerms: search.titleTerms });
        await verify();
        const age = Date.now() - Date.parse(result.checkedAt);
        if (result.connectionId !== connection.id || result.source !== "shopify_live" || !Number.isFinite(age) || age < 0 || age > 30_000) throw new Error("COMMERCE_ALIAS_SOURCE_CHANGED");
        const matched = result.products.map(product => ({ product, tag: matchingMerchantTag(product, input.inboundText) })).filter(item => item.tag !== null);
        const matches = matched.map(({ product, tag }) => ({ productId: product.id, tag: tag!, revision: createHash("sha256").update(JSON.stringify(product)).digest("hex") }));
        aliasResolution = { policy: "merchant_tag_exact_v1", connectionId: connection.id, checkedAt: result.checkedAt, matches,
          sourceVersion: createHash("sha256").update(JSON.stringify([input.tenantId, connection.id, connection.createTime, matches])).digest("hex") };
        catalog = { ...result, products: matched.map(item => item.product),
          productsComplete: result.productsComplete && search.complete && result.products.every(product => product.tagsComplete === true) };
      }
    }
    const oldRequest = /\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/i.test(input.inboundText)
      ? (compatiblePrevious?.requestedText || "").replace(/\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/gi, "") : compatiblePrevious?.requestedText || "";
    const effectiveText = followup.productId || followup.query ? `${oldRequest} ${input.inboundText}` : requestText;
    const turn = resolveCatalogConversation({ catalog, inboundText: effectiveText, previous: revisedSelection, purchaseLinkRequested, requestedSize: input.requestedSize });
    if (photoRequested && turn.context?.productId && !turn.context.pendingProducts) {
      const productId = turn.context.productId;
      const photoInput = { connection: connectionConfigFromDoc(connection.id, data), credentials: readCommerceCredentials(data.apiCredentials), productId };
      const media = turn.variantId && provider.lookupVariantMedia
        ? await provider.lookupVariantMedia({ ...photoInput, variantId: turn.variantId }) : await provider.lookupProductMedia?.(photoInput);
      const age = media ? Date.now() - Date.parse(media.checkedAt) : NaN;
      const valid = media && media.connectionId === connection.id && media.productId === productId && media.mediaComplete &&
        Number.isFinite(age) && age >= 0 && age <= 30_000 && ("variantId" in media ? media.variantFound && media.productActive && media.variantId === turn.variantId : media.productFound && media.gallerySafe);
      if (valid && media.images.length) {
        const lease = shopifyConnectionLease(connection.id, data);
        await adminDb.runTransaction(tx => assertShopifyConnectionLease(tx, connection.id, input.tenantId, lease));
        const name = productDisplayName(turn.context.productName);
        let remaining = media.images;
        if (input.chatId && /\b(?:mais|outras|outros)\b/i.test(input.inboundText)) {
          const sent = await adminDb.collection("messages").where("tenantId", "==", input.tenantId).where("chatId", "==", input.chatId)
            .orderBy("createdAt", "desc").limit(100).get();
          const seen = new Set(sent.docs.filter(doc => doc.get("sender") === "agent" && ["sent", "delivered", "read"].includes(doc.get("deliveryStatus")) &&
            doc.get("catalogProductId") === productId && doc.get("catalogConnectionId") === connection.id &&
            (doc.get("catalogVariantId") || null) === ("variantId" in media ? media.variantId : null)).map(doc => doc.get("catalogMediaId")));
          remaining = remaining.filter(image => !seen.has(image.mediaId));
          if (!remaining.length) return present({ ...turn, decision: "respond", status: "product_photos_exhausted", reason: "shopify_live_product_photos_exhausted",
            verifiedPrice: false, verifiedInventory: false, responseText: "Não encontrei outras fotos desse modelo no catálogo consultado agora.", nextAction: "aguardar_cliente" });
        }
        const photos = remaining.slice(0, 3);
        return present({ ...turn, decision: "respond", status: "product_photos", reason: "shopify_live_product_photos",
          context: { ...turn.context, awaitingWebsite: false, awaitingPurchaseLink: false },
          verifiedPrice: false, verifiedInventory: false, verifiedUrls: [], nextAction: "aguardar_cliente",
          responseText: `Fotos de ${name}.`, catalogMedia: photos.map((image, index) => ({
            connectionId: connection.id, connectionLease: lease,
            connectionGeneration: `${connection.createTime!.seconds}:${connection.createTime!.nanoseconds}`,
            productId, variantId: "variantId" in media ? media.variantId : null, mediaId: image.mediaId, mediaUrl: image.url,
            checkedAt: media.checkedAt, mediaType: "image", filename: `produto-${index + 1}.jpg`,
            caption: `${name}${photos.length > 1 ? ` · ${index + 1}/${photos.length}` : ""}` })) });
      }
      return present({ ...turn, decision: "respond", status: "product_photos_unavailable", reason: "shopify_live_product_photos_unavailable",
        verifiedPrice: false, verifiedInventory: false, responseText: media && "gallerySafe" in media && !media.gallerySafe
          ? "Esse modelo tem variações visuais. Qual cor ou versão você quer ver? Preciso confirmar a foto correspondente."
          : "Não encontrei uma foto confirmada desse modelo na loja agora. Posso pedir à equipe para conferir.", nextAction: "aguardar_cliente" });
    }
    if (turn.reason === "shopify_live_purchase_link") {
      const lease = shopifyConnectionLease(connection.id, data);
      await adminDb.runTransaction(async (tx) => {
        await assertShopifyConnectionLease(tx, connection.id, input.tenantId, lease);
        const current = await tx.get(connection.ref);
        if (!current.createTime || !connection.createTime || !current.createTime.isEqual(connection.createTime)) {
          throw new Error("COMMERCE_PURCHASE_CONNECTION_RECREATED");
        }
      });
    }
    if (turn.context && aliasResolution) turn.context.aliasResolution = aliasResolution;
    if (turn.context && query) turn.context.searchQuery = query;
    if (aliasResolution && !catalog.products.length) return present({ ...turn, decision: "ask_more",
      status: "alias_unresolved", reason: "shopify_live_alias_unresolved", verifiedPrice: false, verifiedInventory: false,
      needsInterpretation: Boolean(input.allowSemanticRetry && !input.finalAttempt),
      responseText: "Ainda não localizei essa referência na loja. Pode descrever o modelo que você procura?" });
    if (!catalog.productsComplete && !catalog.products.length) return present(catalogRecoveryTurn(turn, "search_incomplete", query));
    if (catalog.productsComplete && !catalog.products.length && input.allowSemanticRetry && !input.finalAttempt) return { ...turn, needsInterpretation: true };
    if (turn.alternateSizes?.length) return present(turn);
    const needsRecovery = (catalog.productsComplete && !catalog.products.length)
      || ["out_of_stock", "backorder_possible", "unknown", "unpublished", "not_found", "incomplete", "stale"].includes(turn.status);
    if (!needsRecovery) return present(turn);
    // Relax only model/season, never club, audience, sleeve or a requested size.
    const alternativeQuery = catalogAlternativePhrase(query || compatiblePrevious?.productName || "");
    if (alternativeQuery) {
      const alternatives = await lookup({ query: alternativeQuery });
      const originalProduct = turn.context?.productId;
      const alternativeText = [effectiveText, ...Object.values(turn.context?.selection || {})].join(" ");
      alternatives.products = alternatives.products.filter((product) => {
        if (product.id === originalProduct || product.status !== "ACTIVE" || !product.onlineStoreUrl || !product.variantsComplete) return false;
        const candidate = resolveCatalogConversation({ catalog: { ...alternatives, products: [product], productsComplete: true }, inboundText: alternativeText });
        // A stated size needs a verified available variant; no size means models
        // may be presented as choices, never as confirmed stock or replacements.
        const sizeMentioned = /\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/i.test(alternativeText);
        return sizeMentioned ? candidate.status === "in_stock" : product.variants.some((variant) => variant.availability === "in_stock");
      });
      if (alternatives.products.length) {
        const offered = resolveCatalogConversation({ catalog: alternatives, inboundText: effectiveText });
        // A single alternative must be chosen too; never silently replace it.
        offered.context = { connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: alternatives.checkedAt,
          pendingProducts: alternatives.products.slice(0, 4).map((product) => ({ id: product.id, name: product.name })), requestedText: effectiveText.slice(0, 300), alternativesOffered: true,
          searchQuery: alternativeQuery, candidatesComplete: alternatives.productsComplete && alternatives.products.length <= 4 };
        offered.status = "alternatives_offered"; offered.decision = "ask_more"; offered.reason = "shopify_live_alternatives_offered";
        offered.verifiedInventory = false; offered.verifiedPrice = false; offered.variantId = null;
        offered.responseText = `Não consegui confirmar a opção exata que você pediu. Para continuar te ajudando, encontrei modelos relacionados à sua busca, de outra temporada ou versão:\n\n${alternatives.products.slice(0, 4).map((product, index) => `${index + 1}) ${productDisplayName(product.name)}`).join("\n")}\n\nAlgum deles te interessa? Se não, um vendedor pode conferir outras possibilidades.`;
        return present(offered);
      }
      if (!alternatives.productsComplete) return present(catalogRecoveryTurn(turn, "search_incomplete", query));
    }
    return present(catalogRecoveryTurn(turn, catalog.products.length ? turn.status : "product_not_located", query));
  } catch {
    // Fail closed: old imported catalog is never a fallback for live stock.
    if (revisedSelection && revisedSelection !== compatiblePrevious) {
      return present({ ...catalogTurnFallback("selection_saved_stock_unverified",
        "Anotei a mudança de tamanho. A consulta da loja está indisponível agora, então ainda preciso conferir o estoque."),
        decision: "respond", context: revisedSelection });
    }
    return catalogRecoveryTurn(catalogTurnFallback("unavailable", ""), "lookup_unavailable", query);
  }
}

export async function saveConversationCatalogInterest(input: {
  tenantId: string; chatId: string; leadId?: string | null; messageId: string;
  turn: CommerceConversationTurn; allowCrmWrite: boolean;
  conversationFence?: ConversationCommercialFence;
}) {
  if (!input.turn.context) return;
  const chatRef = adminDb.collection("chats").doc(input.chatId);
  const leadRef = input.leadId ? adminDb.collection("leads").doc(input.leadId) : null;
  const eventId = `shopify_interest_${createHash("sha256").update(`${input.tenantId}:${input.chatId}:${input.messageId}`).digest("hex").slice(0, 32)}`;
  await adminDb.runTransaction(async (transaction) => {
    if (input.conversationFence && !await matchesConversationCommercialFence(transaction, input.conversationFence)) throw new Error("COMMERCE_INTEREST_CONTEXT_CHANGED");
    const chat = await transaction.get(chatRef);
    const lead = leadRef ? await transaction.get(leadRef) : null;
    if (!chat.exists || chat.data()?.tenantId !== input.tenantId) return;
    const current = usableCommerceContext(chat.data()?.commerceConversationContext);
    if (current && Date.parse(current.updatedAt) > Date.parse(input.turn.context!.updatedAt)) return;
    const sameLead = !!leadRef && lead?.exists && lead.data()?.tenantId === input.tenantId && chat.data()?.leadId === input.leadId;
    const selection = chat.data()?.commercialContext;
    const boundContext = sameLead ? { ...input.turn.context!, leadId: input.leadId!,
      ...(selection?.mode === "opportunity" && selection?.leadId === input.leadId && typeof selection?.id === "string"
        ? { commercialSelectionId: selection.id } : {}) } : input.turn.context!;
    transaction.update(chatRef, { commerceConversationContext: boundContext });
    if (!input.turn.context!.productId || input.turn.context!.pendingProducts || input.turn.status === "selection_deferred") return;
    if (!sameLead || !input.allowCrmWrite || !leadRef) return;
    const interest = { ...boundContext, variantId: input.turn.variantId, source: "shopify_live",
      chatId: input.chatId, messageId: input.messageId, status: input.turn.status };
    // References only: no catalog, prices or quantities stored, no stage/revenue mutation.
    transaction.set(leadRef, { commerceInterest: interest }, { merge: true });
    transaction.set(leadRef.collection("events").doc(eventId), {
      type: "commerce_product_interest", title: "Interesse em produto da loja",
      detail: [input.turn.context!.productName, ...Object.entries(input.turn.context!.selection).map(([key, value]) => `${key} ${value}`)].join(" · "),
      metadata: interest, actorId: "ai_sales_agent", actorName: "Assistente Cyprian", createdAt: FieldValue.serverTimestamp(),
    });
  });
}
