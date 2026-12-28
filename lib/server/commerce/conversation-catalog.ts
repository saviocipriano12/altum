import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { connectionConfigFromDoc, getCommerceProvider, readCommerceCredentials } from "./registry";
import type { AiConversationRollout } from "@/lib/ai-conversation-rollout";
import { isExplicitAiTestConversation } from "@/lib/ai-exclusive-test-safety";
import { merchantAliasSearch, matchingMerchantTag } from "@/lib/catalog-merchant-alias";
import { allowedSearchTerms, matchesCatalogAudience, withoutAudienceTerms } from "@/lib/catalog-product-audience";
import { acceptsRecommendation, buyerCeiling, guidedOptions, hasShoppingConstraints, isMenuReference, itemCents, newRecipient, quoteSubtotal, requestedUnits, shoppingTitle } from "@/lib/catalog-discovery";
import { budgetScenario, isCoolingComparison, namedMenuPrice, priceReference } from "@/lib/catalog-discovery";
import { alternateSizeInquiry, checkAlternateSize, menuChoice } from "@/lib/shopify-conversation-catalog";
import { shopifyConnectionLease, assertShopifyConnectionLease } from "./shopify-connection-authority";
import { availableDisplayedModels, declinesOnlyLink, displayedChoice, asksToSeeModels, alternativeGarmentTitle, pairedGarmentSearch, garmentConstraints, matchesNamedRequest, namedUniformChoice, catalogPhotosDeclined, photoMenuChoice, asksForModelSizes, confirmedModelSizes, namedGarmentSearch, declinesLink, requestsCatalogPhotos } from "@/lib/shopify-conversation-catalog";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { shopifyVariantProductUrl } from "@/lib/shopify-live-catalog";
import { catalogSearchPhrase, catalogTurnFallback, isCatalogTurn, resolveCatalogConversation,
  collarInquiry, readCollar, productDimensionQuestion, readProductDimension,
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
  previousMessages?: readonly { sender: string; text: string; deliveryStatus?: string | null }[];
  interpretation?: unknown; allowSemanticRetry?: boolean; finalAttempt?: boolean;
  continuation?: unknown;
  requestedSize?: string | null;
  browse?: unknown;
  // Trusted tenant settings, never a value supplied by a contact or model.
  rollout?: AiConversationRollout;
}): Promise<CommerceConversationTurn | null> {
  // Publication does not silently activate new replies to real customers.
  if (!input.preview && process.env.SHOPIFY_LIVE_CATALOG_MODE !== "live" && !input.chatId) return null;
  const paired = pairedGarmentSearch(input.inboundText);
  const literalSearch = paired?.[0] || namedGarmentSearch(input.inboundText);
  const constraints=garmentConstraints(input.inboundText);
  if (constraints.refusal || (!literalSearch && constraints.ambiguous) ||
    (!literalSearch && /\b(?:camisas?|camisetas?|uniformes?)\s+(?:do|da|dos|das)\s+/i.test(input.inboundText) &&
     /\b(?:rasgou|devolv\w*|defeito|vendedor\w*|atendente|humano|pix|pagar|pagamento|menina|menino|crian[çc]a|anos)\b/i.test(input.inboundText)))return null;
  const reset = input.resetTopic || Boolean(literalSearch) || newRecipient(input.inboundText);
  const recent = reset ? null : usableCommerceContext(input.context);
  const continuation = acceptedCatalogContinuation(input.continuation, input.inboundText);
  const inquiry = alternateSizeInquiry(input.inboundText);
  const collar = collarInquiry(input.inboundText);
  const dimension = productDimensionQuestion(input.inboundText);
  const scenario = budgetScenario(input.inboundText);
  const referentialIntent = selectedCatalogIntent(input.inboundText) || continuation || inquiry || collar || dimension || scenario ||
    (/\blink\b/i.test(input.inboundText) && requestsSelectedPurchaseLink(input.inboundText, usableCommerceContext(input.context, Date.now(), 90 * 86_400_000)));
  let purchaseLinkRequested = requestsSelectedPurchaseLink(input.inboundText, null);
  // A greeting after a pause must not erase the buyer's stored preferences.
  // Only same-lead/selection references survive; every commercial claim still
  // requires a fresh provider lookup before a product or link can be offered.
  const menuReference = isMenuReference(input.inboundText);
  const durable = !recent && !reset && (referentialIntent || menuReference || catalogSocialReply(input.inboundText) || requestsCatalogPhotos(input.inboundText)) && input.leadId
    ? usableCommerceContext(input.context, Date.now(), 90 * 86_400_000) : null;
  const candidate = recent || (durable && (durable.productId || durable.pendingProducts || durable.discovery) && durable.leadId === input.leadId ? durable : null);
  const bound = candidate && (
    candidate.leadId && candidate.leadId !== input.leadId
    || candidate.commercialSelectionId && candidate.commercialSelectionId !== input.commercialSelectionId
    || input.commercialSelectionId && candidate.commercialSelectionId !== input.commercialSelectionId
  ) ? null : candidate;
  const explicitPick = displayedChoice(input.inboundText,bound);
  const priceIntent = bound?.brief && priceReference(input.inboundText);
  const choice = priceIntent ? "compare" : menuReference ? menuChoice(input.inboundText) : null;
  const redisplay = !bound?.pendingProducts && bound?.shownOptions && (explicitPick || (bound.brief && (typeof choice === "number" || choice === "compare")));
  const previous = redisplay && bound ? { ...bound, productId: "", productName: "", selection: {},
    pendingProducts: bound.shownOptions, awaitingPurchaseLink: false } : bound;
  const comparing = Boolean(previous?.brief && previous.pendingProducts && choice === "compare");
  const checkListSize = previous?.pendingProducts && !previous.brief && input.requestedSize &&
    /^(?:(?:eu )?(?:uso|visto|tamanho) )?(?:pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?:[, .]+(?:quero|queria|gostaria de|posso) ver (?:as )?opcoes)?[.! ]*$/.test(
      input.inboundText.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim());
  const named = namedMenuPrice(input.inboundText);
  const names = named && previous?.brief ? previous.pendingProducts?.filter(item=>
    item.name.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase()===named) : null;
  const namedOption = names?.length===1 ? names[0] : namedUniformChoice(input.inboundText, previous);
  const mediaDeclined = catalogPhotosDeclined(input.inboundText,input.previousMessages);
  const photoChoice = mediaDeclined ? null : photoMenuChoice(input.inboundText, previous);
  const selecting = Boolean(previous?.pendingProducts && (explicitPick || typeof choice === "number" || namedOption || photoChoice));
  let recommended = acceptsRecommendation(input.inboundText) && previous?.brief &&
    previous.pendingProducts?.find(p => p.id === previous.recommendedProductId);
  const guided = !literalSearch && !!input.requestedSize && hasShoppingConstraints(input.inboundText) && !selecting && !recommended;
  const proposedQuery = literalSearch || acceptedCatalogInterpretation(input.interpretation, input.inboundText);
  const interpretedQuery = guided ? shoppingTitle(proposedQuery, input.inboundText) : proposedQuery;
  // A continuation with no existing product cannot turn conversational filler
  // into a title search. Let the planner repair its tool choice instead.
  if (!selecting && !guided && continuation && !interpretedQuery && (!previous || !previous.productId && !previous.pendingProducts)) return null;
  const browseData = input.browse && typeof input.browse === "object" ? input.browse as Record<string, unknown> : null;
  const browse = comparing || guided && !interpretedQuery || !interpretedQuery && !selecting && !recommended && (!previous?.productId || !referentialIntent && hasShoppingConstraints(input.inboundText)) && !!browseData && typeof browseData.evidence === "string" && !!browseData.evidence.trim()
    && input.inboundText.toLowerCase().includes(browseData.evidence.trim().toLowerCase())
    && typeof browseData.confidence === "number" && Number.isFinite(browseData.confidence) && browseData.confidence >= 0.9 && browseData.confidence <= 1;
  const repeatList = !selecting && Boolean(previous?.pendingProducts?.length && previous.searchQuery) && asksToSeeModels(input.inboundText);
  const sizeOverview = !selecting && (repeatList || asksForModelSizes(input.inboundText));
  const continueSelection = continuation && !interpretedQuery && Boolean(input.leadId) && selectedCatalogIntent(input.inboundText)?.kind !== "size" && previous?.productId && !previous.pendingProducts
    && previous.leadId === input.leadId && (previous.commercialSelectionId || "") === (input.commercialSelectionId || "");
  // A verified fabric comparison may read only the options already shown.
  const fabricComparison = comparing && isCoolingComparison(input.inboundText) &&
    !isProtectedCommerceTurn(input.inboundText.replace(/\btecido respir[aá]vel\b/gi,""));
  // Only a fully parsed subtotal explicitly excluding shipping. Keep the
  // protection for all actual shipping questions and mixed requests.
  const excludeShipping = /\bsem (?:incluir |o )?frete[?.! ]*$/i;
  const subtotalOnly = scenario && excludeShipping.test(input.inboundText)
    && !isProtectedCommerceTurn(input.inboundText.replace(excludeShipping,""));
  if (!input.allowedTools.includes("knowledge_read") || (isProtectedCommerceTurn(input.inboundText) && !fabricComparison && !subtotalOnly)
    || (!isCatalogTurn(input.inboundText, previous) && !fabricComparison && !scenario && !interpretedQuery && !continueSelection && !browse && !selecting && !recommended && !checkListSize && !(sizeOverview && previous?.pendingProducts))) return null;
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
  const compatiblePrevious = restoreCatalogDiscoveryContext(previous?.connectionId === connection.id ? previous : null, reset ? [] : input.previousMessages);
  if (scenario && (!compatiblePrevious?.productId || compatiblePrevious.pendingProducts)) return null;
  if ((collar || dimension) && (!compatiblePrevious?.productId || compatiblePrevious.pendingProducts)) return null;
  if ((selecting || comparing || recommended || checkListSize) && !compatiblePrevious?.pendingProducts) return null;
  const present = (turn: CommerceConversationTurn) => welcomeCatalogTurn(turn, input.hasReplied !== false);
  const social = catalogSocialReply(input.inboundText);
  if (social) return { ...catalogTurnFallback("social", social), decision: "respond", context: compatiblePrevious || {
    connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(), discovery: true,
  } };
  if (compatiblePrevious && declinesOnlyLink(input.inboundText)) return catalogFollowup(input.inboundText,compatiblePrevious).turn || null;
  const requestText = catalogRequestText(input.inboundText, compatiblePrevious);
  const discovery = catalogDiscoveryTurn(input.inboundText, compatiblePrevious, connection.id);
  if (discovery && !browse && !guided && !recommended && !wantsStoreWebsite(input.inboundText)) return present(discovery);
  purchaseLinkRequested = requestsSelectedPurchaseLink(input.inboundText, compatiblePrevious)
    || Boolean(continueSelection && continuation === "purchase_link");
  const noLink = declinesLink(input.inboundText) || Boolean(compatiblePrevious?.declinedPurchaseLink && !requestsSelectedPurchaseLink(input.inboundText,compatiblePrevious));
  if (noLink || selecting || comparing) purchaseLinkRequested = false;
  if (recommended) purchaseLinkRequested = !noLink &&
    /\b(?:manda|envia|passa)(?:r)? (?:me )?(?:o )?link\b/i.test(input.inboundText);
  const websiteRequested = !declinesLink(input.inboundText) && wantsStoreWebsite(input.inboundText)
    || Boolean(!purchaseLinkRequested && compatiblePrevious?.awaitingWebsite && /^(sim|quero|pode|pode sim|manda|pode mandar)[!.\s]*$/i.test(input.inboundText.trim()));
  const literalMenu = namedGarmentSearch(compatiblePrevious?.requestedText || "");
  const confirmedAlternate = literalMenu && alternativeGarmentTitle(literalMenu);
  const menuSearch = sizeOverview && compatiblePrevious?.pendingProducts &&
    (confirmedAlternate && compatiblePrevious.searchQuery===confirmedAlternate ? confirmedAlternate : literalMenu || compatiblePrevious.searchQuery);
  const photoRequested = !mediaDeclined && (requestsCatalogPhotos(input.inboundText) || Boolean(photoChoice));
  if (photoRequested && !sizeOverview && !selecting && !interpretedQuery && compatiblePrevious?.pendingProducts?.length) {
    return present({ ...catalogTurnFallback("photo_selection","De qual modelo da lista você quer a foto? Pode me dizer o número ou o nome."),
      context: {...compatiblePrevious, awaitingPhotoChoice:true} });
  }
  const followupText = photoRequested ? input.inboundText.replace(/\b(fotos?|imagem|imagens)\b/giu, "") : input.inboundText;
  const contextualFollowup = catalogFollowup(followupText, compatiblePrevious || {
    connectionId: connection.id, productId: "", productName: "", selection: {}, updatedAt: new Date().toISOString(), discovery: true,
  });
  const selectedLink = purchaseLinkRequested && compatiblePrevious?.productId && !compatiblePrevious.pendingProducts &&
    !interpretedQuery && !photoRequested && requestsSelectedPurchaseLink(input.inboundText, compatiblePrevious);
  if (!namedOption && !photoChoice && !menuSearch && !selectedLink && !inquiry && !recommended && !(comparing && priceIntent) && contextualFollowup.turn?.status === "unsupported_media") return present(contextualFollowup.turn);
  let followup: ReturnType<typeof catalogFollowup> = explicitPick && compatiblePrevious?.pendingProducts?.some(p=>p.id===explicitPick.id)
    ? {productId:explicitPick.id} : photoChoice ? { productId: photoChoice } : namedOption ? {productId:namedOption.id} : recommended ? { productId: recommended.id }
    : compatiblePrevious?.productId && (scenario || collar || selectedLink || continueSelection || (photoRequested || sizeOverview) && !interpretedQuery)
    ? { productId: compatiblePrevious.productId } : contextualFollowup;
  // A fresh, verified search must not silently become the previous product's ID.
  if (interpretedQuery && !selecting && !recommended && !continueSelection) followup = {};
  if (selecting && !followup.productId) return present(followup.turn || catalogTurnFallback("product_selection", "Qual das opções da lista você quer conferir?"));
  if (!menuSearch && !checkListSize && !inquiry && followup.turn && !browse && !websiteRequested && !interpretedQuery) return present({ ...followup.turn,
    needsInterpretation: Boolean(followup.turn.needsInterpretation && input.allowSemanticRetry && !input.finalAttempt) });
  const selectionIntent = compatiblePrevious?.productId && followup.productId === compatiblePrevious.productId
    ? selectedCatalogIntent(input.inboundText) : null;
  const lastReply = input.previousMessages?.at(-1);
  const correctingLink = selectionIntent?.kind === "size" && !declinesLink(input.inboundText) && !photoRequested &&
    lastReply?.sender === "agent" && ["sent", "delivered", "read"].includes(lastReply.deliveryStatus || "") &&
    /\b(?:tinha dito|corrigindo|eu disse|na verdade)\b/i.test(input.inboundText);
  const revisedSelection = compatiblePrevious && selectionIntent?.kind === "size"
    ? applySelectedCatalogSize(compatiblePrevious, selectionIntent.value, new Date().toISOString()) : compatiblePrevious;
  const phrase = followup.productId ? "" : interpretedQuery || followup.query || catalogSearchPhrase(requestText);
  // A campaign supplies a search hint only, never evidence of a product match.
  let query = menuSearch || allowedSearchTerms(phrase || (!compatiblePrevious ? catalogSearchPhrase(input.campaignOffer || "") : ""), input.inboundText);
  if (!checkListSize && !browse && !query && !compatiblePrevious?.productId && !followup.productId && !websiteRequested) return present(catalogTurnFallback("product_required", "Qual produto você quer consultar?"));
  try {
    const data = connection.data();
    const provider = getCommerceProvider(data.provider);
    if (!provider.lookupCatalog) return catalogTurnFallback("unavailable", "Não consegui consultar a loja agora. Posso pedir à equipe para verificar?");
    const lookup = (params: { query?: string; productId?: string; browse?: boolean }) => provider.lookupCatalog!({ connection: connectionConfigFromDoc(connection.id, data), credentials: readCommerceCredentials(data.apiCredentials), ...params });
    if (paired) {
      const fresh = await Promise.all(paired.map(query => lookup({query})));
      if (fresh.some(row => row.connectionId !== connection.id || row.source !== "shopify_live" ||
          !Number.isFinite(Date.parse(row.checkedAt)) || Date.now() - Date.parse(row.checkedAt) > 30_000 ||
          Date.parse(row.checkedAt) > Date.now())) return unavailable();
      const options = fresh.map((row, i) => row.products.filter(p => matchesNamedRequest(withoutAudienceTerms(paired[i]),p.name) &&
        matchesCatalogAudience(p,input.inboundText) && confirmedModelSizes(p).length > 0).slice(0,2));
      const models = [...new Map(options.flat().map(item => [item.id,item])).values()];
      const checkedAt = new Date(Math.min(...fresh.map(row => Date.parse(row.checkedAt)))).toISOString();
      const missing = paired.filter((_,i) => !options[i].length);
      const summary = missing.length ? "Não consegui confirmar na loja — "+missing.join(" e ")+".\n" : "";
      if (!models.length) return present(catalogTurnFallback("product_required",summary+"Você tem o nome do modelo ou uma referência?"));
      const rows = models.map((item,i) => (i+1)+") "+productDisplayName(item.name)+" · "+confirmedModelSizes(item).join(", "));
      return present({...catalogTurnFallback("size_inquiry",summary+"Modelos e tamanhos que confirmei\n"+rows.join("\n")+"\n\nQual você quer ver?"),
        checkedAt,verifiedInventory:true,context:{connectionId:connection.id,productId:"",productName:"",selection:{},
          updatedAt:checkedAt,candidatesComplete:false,pendingProducts:models.map(p=>({id:p.id,name:p.name.slice(0,300)}))}});
    }
    if (scenario && compatiblePrevious?.productId) {
      const fresh = await lookup({productId:compatiblePrevious.productId});
      const verified = resolveCatalogConversation({catalog:fresh,inboundText:"",previous:compatiblePrevious,purchaseLinkRequested:false});
      const variant = fresh.products.find(p=>p.id===compatiblePrevious.productId)?.variants.find(v=>v.id===verified.variantId);
      const cents = fresh.connectionId===compatiblePrevious.connectionId && fresh.currency==="BRL" && variant && itemCents(variant.price);
      const brief = compatiblePrevious.brief;
      if (!brief?.ceilingCents || scenario.ceiling && scenario.ceiling!==brief.ceilingCents)
        return present(catalogTurnFallback("budget_required","Qual limite em reais devo considerar para essa conta?"));
      if (!cents || verified.status!=="in_stock" || !variant || !verified.verifiedPrice)
        return present(catalogTurnFallback("price_required","Ainda não consegui confirmar o preço para fazer essa conta."));
      return present({...verified,context:null,verifiedUrls:[],reason:"shopify_live_subtotal",nextAction:"aguardar_cliente",
        responseText:quoteSubtotal({...brief,units:scenario.units},cents)+
          ((variant.sellableOnlineQuantity??0)<scenario.units?" Ainda preciso confirmar essa quantidade em estoque.":"")});
    }
    if (collar && compatiblePrevious?.productId) {
      return present(readCollar(await lookup({ productId:compatiblePrevious.productId }), compatiblePrevious));
    }
    if (dimension && compatiblePrevious?.productId) {
      const fresh = await lookup({ productId:compatiblePrevious.productId });
      return present(readProductDimension(fresh, compatiblePrevious, dimension));
    }
    if (inquiry && compatiblePrevious?.productId && !compatiblePrevious.pendingProducts) {
      const fresh = await lookup({ productId:compatiblePrevious.productId });
      return present(checkAlternateSize(fresh, compatiblePrevious, inquiry, /pre[çc]o|valor/i.test(input.inboundText)));
    }
    if (sizeOverview && compatiblePrevious?.pendingProducts && menuSearch) {
      const fresh = await lookup({query:menuSearch});
      const age = Date.now() - Date.parse(fresh.checkedAt);
      if (fresh.connectionId !== connection.id || !Number.isFinite(age) || age < 0 || age > 30_000) return unavailable();
      const products = fresh.products.filter(p=>matchesCatalogAudience(p,compatiblePrevious.requestedText || ""));
      // Keep the displayed order on refresh. A legacy generic menu can contain
      // entirely different names, so rebuild that one from the customer request.
      const current = compatiblePrevious.pendingProducts.flatMap(item=>products.filter(p=>p.id===item.id));
      const models = (repeatList ? current.filter(p=>p.status==="ACTIVE" && p.onlineStoreUrl && p.variantsComplete && p.variants.some(v=>v.availability==="in_stock"))
        : current.length ? current : products.filter(p=>!literalMenu || matchesNamedRequest(withoutAudienceTerms(menuSearch),p.name))).slice(0,4);
      if (!models.length) return unavailable();
      if (repeatList) {
        const rows=models.map((p,i)=>{
          const sizes=confirmedModelSizes(p);
          return (i+1)+") "+productDisplayName(p.name)+(sizes.length ? " · "+sizes.join(", ") : "");
        });
        return present({...catalogTurnFallback("product_selection","Confira as opções com estoque agora.\n\n"+rows.join("\n")+"\n\nQual delas você quer ver mais de perto?"),
          verifiedInventory:true,checkedAt:fresh.checkedAt,context:{...compatiblePrevious,updatedAt:fresh.checkedAt,
          pendingProducts:models.map(p=>({id:p.id,name:p.name.slice(0,300)})),candidatesComplete:false}});
      }
      const sizes = models.map(confirmedModelSizes);
      const rows = models.map((item,i)=>(i+1)+") "+productDisplayName(item.name)+" · "+
        (sizes[i].join(", ") || "tamanhos a confirmar"));
      const question = photoRequested ? "De qual modelo você quer ver a foto?" : "Qual modelo você prefere?";
      return present({ ...catalogTurnFallback("size_inquiry", "Tamanhos por modelo\n"+rows.join("\n")+"\n\n"+question),
        checkedAt:fresh.checkedAt, verifiedInventory:sizes.some(row=>row.length>0),
        context:{connectionId:connection.id, productId:"",productName:"",selection:{},updatedAt:fresh.checkedAt,
          ...(compatiblePrevious.requestedText ? {requestedText:compatiblePrevious.requestedText} : {}),
          searchQuery:menuSearch, pendingProducts:models.map(p=>({id:p.id,name:p.name.slice(0,300)})),
          candidatesComplete:fresh.productsComplete && products.length===models.length,
          ...(photoRequested ? { awaitingPhotoChoice:true } : {})} });
    }
    if (checkListSize && compatiblePrevious?.pendingProducts && input.requestedSize) {
      const fresh = await lookup(compatiblePrevious.searchQuery ? {query:compatiblePrevious.searchQuery} : {browse:true});
      const list = guidedOptions(fresh, input.inboundText, input.requestedSize, {
        ...compatiblePrevious, brief:{ size:input.requestedSize, ceilingCents:null, units:1, avoidPolo:false, deliveryPending:false },
      });
      if (list?.verifiedInventory) return present(list);
      return present({ ...catalogTurnFallback("size_inquiry","Não consegui confirmar o tamanho " + input.requestedSize +
        " em todos esses modelos. Qual você quer que eu confira primeiro?"),context:compatiblePrevious });
    }
    let catalog = await lookup({
      ...(websiteRequested || browse ? { browse: true } : followup.productId ? { productId: followup.productId } : query ? { query } : { productId: compatiblePrevious!.productId }) });
    if (websiteRequested) return present(resolveStoreWebsite(catalog, compatiblePrevious));
    // A planner may omit an audience word from its search. The customer's
    // current explicit requirement still filters every returned candidate.
    const priorRequest = followup.productId && compatiblePrevious?.connectionId === connection.id
      ? compatiblePrevious.requestedText : undefined;
    catalog = { ...catalog, products: catalog.products.filter(product => matchesCatalogAudience(product, input.inboundText) &&
      (!priorRequest || matchesCatalogAudience(product, priorRequest))) };
    if (guided && /\bcamisas?\b/i.test(input.inboundText)) {
      catalog = {...catalog,products:catalog.products.filter(p=>
        /\bcamisas?\b/i.test(p.name) || p.tagsComplete && p.tags?.some(tag=>/^camisas?$/i.test(tag)))};
    }
    if ((browse || guided) && !photoRequested && !purchaseLinkRequested) {
      const options = guidedOptions(catalog, input.inboundText, input.requestedSize, comparing ? compatiblePrevious : null);
      const minimum = options?.context?.lowestPriceId;
      if (options && comparing && priceIntent === "choose" && minimum &&
        (!compatiblePrevious?.lowestPriceId || compatiblePrevious.lowestPriceId === minimum)) {
        recommended = compatiblePrevious?.pendingProducts?.find(item => item.id === minimum);
        if (!recommended) return present(options);
        catalog = { ...catalog, products: catalog.products.filter(p => p.id === minimum), productsComplete: true };
        if (catalog.products.length !== 1) return unavailable();
        followup = { productId: minimum };
        purchaseLinkRequested = /\blink\b/i.test(input.inboundText) && !noLink;
      } else if (options) return present(options);
      else if (comparing) return unavailable();
    }
    let aliasResolution: CommerceConversationContext["aliasResolution"] | undefined;
    if (!browse && !followup.productId && query && catalog.productsComplete && !catalog.products.length && provider.lookupCatalogAliases) {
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
    // Literal title and exact merchant tags take precedence over a nickname.
    // An alternate title can only offer a choice, never select or purchase it.
    const alternate = literalSearch && !followup.productId && !browse && !purchaseLinkRequested &&
      !catalog.products.length && catalog.productsComplete && alternativeGarmentTitle(literalSearch);
    if (alternate) {
      const other = await lookup({query:alternate});
      const age = Date.now()-Date.parse(other.checkedAt);
      if (other.connectionId !== connection.id || other.source !== "shopify_live" ||
          !Number.isFinite(age) || age < 0 || age > 30_000) return unavailable();
      const matches = other.products.filter(p=>matchesNamedRequest(withoutAudienceTerms(alternate),p.name) &&
        matchesCatalogAudience(p,input.inboundText) && p.status==="ACTIVE" && p.onlineStoreUrl &&
        p.variantsComplete && p.variants.some(v=>v.availability==="in_stock") &&
        p.name.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().split(/[^a-z0-9]+/).includes(alternate.split(" ")[0]));
      if (matches.length) {
        // Force explicit selection even for one alternative. Do not claim that
        // this suggestion is the only possible meaning of the nickname.
        catalog={...other,products:matches,productsComplete:false};
        query=alternate;
        aliasResolution=undefined;
      }
    }
    if(literalSearch && !aliasResolution){
      const required=withoutAudienceTerms(alternate && query===alternate ? alternate : literalSearch);
      catalog={...catalog,products:catalog.products.filter(p=>matchesNamedRequest(required,p.name))};
    }
    if (literalSearch && catalog.products.length > 1) {
      const available = catalog.products.filter(p => p.status === "ACTIVE" && p.onlineStoreUrl &&
        p.variantsComplete && p.variants.some(v => v.availability === "in_stock"));
      if (available.length !== catalog.products.length) catalog = { ...catalog, products: available, productsComplete: false };
    }
    if(literalSearch && constraints.ceiling!==null){
      const limit=constraints.ceiling;
      const within=catalog.products.filter(p=>p.variantsComplete && p.variants.some(v=>v.availability==="in_stock") &&
        p.variants.filter(v=>v.availability==="in_stock").every(v=>{
          const cents=itemCents(v.price);
          return catalog.currency==="BRL" && cents!==null && cents>0 && cents<=limit;
        }));
      if(!within.length)return present(catalogTurnFallback("budget_required","Não consegui confirmar esse modelo dentro do seu orçamento. Quer ver alternativas nessa faixa?"));
      catalog={...catalog,products:within};
    }
    // A size in this question is a search constraint, not a new default.
    const sizes = input.inboundText.match(/(?<![\p{L}\p{M}\d])(?:pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl|[2-4]gg)(?![\p{L}\p{M}\d])/giu);
    const namedSize = literalSearch && sizes?.length===1 && !/\b(?:talvez|ou|se eu|n[aã]o|nem|sem)\b/i.test(input.inboundText)
      ? sizes[0].toUpperCase() : null;
    if (namedSize && catalog.products.length>1) {
      const matching = catalog.products.filter(item=>confirmedModelSizes(item).some(size=>size.toUpperCase()===namedSize));
      if (!matching.length) {
        const menu = resolveCatalogConversation({catalog,inboundText:input.inboundText});
        if (menu.context) menu.context.searchQuery=query;
        return present({...menu,responseText:"Não consegui confirmar o tamanho "+namedSize+
          " nos modelos encontrados. De qual deles você quer conferir os outros tamanhos?\n"+
          catalog.products.slice(0,4).map((item,i)=>(i+1)+") "+productDisplayName(item.name)).join("\n")});
      }
      catalog = {...catalog,products:matching};
    }
    const oldRequest = /(?<![\p{L}\p{M}\d])(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?![\p{L}\p{M}\d])/iu.test(input.inboundText)
      ? (compatiblePrevious?.requestedText || "").replace(/(?<![\p{L}\p{M}\d])(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?![\p{L}\p{M}\d])/giu, "") : compatiblePrevious?.requestedText || "";
    const effectiveText = followup.productId || followup.query ? `${oldRequest} ${input.inboundText}` : requestText;
    const brief = followup.productId ? compatiblePrevious?.brief : null;
    // A change between items of this same menu carries only a confirmed apparel size.
    const menuSize = redisplay && explicitPick && bound && bound.connectionId === connection.id &&
      bound.shownOptions?.every(item => /\bcamisas?\b/i.test(item.name))
      ? Object.entries(bound.selection).find(([key])=>/^(tamanho|size)$/i.test(key))?.[1] : undefined;
    const size = explicitPick?.size || menuSize || (selectionIntent?.kind === "size" ? selectionIntent.value : literalSearch ? undefined : input.requestedSize || brief?.size);
    if (!noLink && correctingLink && compatiblePrevious && catalog.products.length === 1) {
      const prior = resolveCatalogConversation({ catalog, inboundText: "", previous: compatiblePrevious, purchaseLinkRequested: true });
      const url = prior.verifiedUrls?.[0];
      if (url && lastReply.text.split(/\s+/).includes(url)) purchaseLinkRequested = true;
    }
    // An explicit acceptance plus link request can share a turn. Resolve the
    // new selection first, then run the existing same-variant link checks.
    const combined = Boolean(recommended && purchaseLinkRequested);
    let turn = resolveCatalogConversation({ catalog, inboundText: effectiveText, previous: revisedSelection,
      purchaseLinkRequested: purchaseLinkRequested && !combined, requestedSize: size });
    if (namedSize && turn.context?.pendingProducts && turn.status==="product_selection" && catalog.products.length>1) {
      turn.verifiedInventory = true;
      turn.responseText=turn.responseText.replace("Encontrei estas opções na loja.","Encontrei estes modelos no tamanho "+namedSize+".");
    }
    if (combined && recommended && turn.context?.productId === recommended.id && turn.variantId && turn.status === "in_stock") {
      const linked = resolveCatalogConversation({ catalog, inboundText: "", previous: turn.context, purchaseLinkRequested: true });
      if (linked.variantId === turn.variantId && linked.verifiedUrls?.length) turn = linked;
    }
    if (brief && turn.context?.productId && turn.context.productId === followup.productId) {
      const delivery = /\b(?:entrega|chega|recebo)\b/i.test(input.inboundText);
      const next = { ...brief, size: size || brief.size, units: requestedUnits(input.inboundText) || brief.units,
        ceilingCents: buyerCeiling(input.inboundText) ?? brief.ceilingCents, deliveryPending: delivery || brief.deliveryPending };
      const shownOptions = compatiblePrevious?.pendingProducts || compatiblePrevious?.shownOptions;
      turn.context = { ...turn.context, brief: next, ...(shownOptions ? { shownOptions } : {}) };
      const variant = catalog.products.find(p => p.id === followup.productId)?.variants.find(v => v.id === turn.variantId);
      const cents = catalog.currency === "BRL" && variant && itemCents(variant.price);
      if (turn.status === "in_stock" && cents && variant && !photoRequested) {
        if (next.units > 1 || next.ceilingCents && cents > next.ceilingCents) {
          turn.verifiedUrls = [];
          turn.context.awaitingPurchaseLink = false;
          turn.reason = "shopify_live_subtotal";
          turn.responseText = turn.context.productName + " (" + next.size + "). " + quoteSubtotal(next, cents) +
            ((variant.sellableOnlineQuantity ?? 0) < next.units ? " Ainda preciso confirmar essa quantidade em estoque." : "");
        } else if (delivery) {
          turn.context.awaitingPurchaseLink = false;
          turn.responseText = "Você está vendo " + turn.context.productName + " no tamanho " + next.size + ". Ainda não consigo confirmar a data de entrega por aqui.";
        } else if (turn.verifiedUrls?.length) {
          const price = (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
          turn.responseText = (correctingLink ? "Corrigi para " + next.size + ". Use este link no lugar do anterior.\n" : "") +
            turn.context.productName + " · " + next.size + " · " + price + "\n" + turn.verifiedUrls[0] +
            (next.deliveryPending ? "\nO prazo de entrega ainda precisa ser conferido." : "");
        }
      }
    }
    if (noLink && turn.context) {
      turn.context.declinedPurchaseLink=true;
      turn.context.awaitingPurchaseLink=false;
      if(turn.reason==="shopify_live_in_stock") turn.responseText=turn.responseText.replace(/\s*Quer o link para comprar\?$/,"");
    }
    const displayed = compatiblePrevious?.pendingProducts || compatiblePrevious?.shownOptions;
    if (turn.context?.productId && followup.productId===turn.context.productId && !turn.context.pendingProducts &&
        displayed?.some(p=>p.id===turn.context?.productId)) {
      turn.context.shownOptions=displayed;
      if (compatiblePrevious?.requestedText) turn.context.requestedText=compatiblePrevious.requestedText;
      if (compatiblePrevious?.searchQuery) turn.context.searchQuery=compatiblePrevious.searchQuery;
    }
    // Keep the buyer's size fixed. Only compare items already shown to this
    // customer, using the same connection and a fresh inventory read.
    const wantedSize=explicitPick?.size || (selectionIntent?.kind==="size" ? selectionIntent.value : null);
    if (turn.status==="out_of_stock" && turn.context?.productId && !brief && !purchaseLinkRequested &&
        !photoRequested && wantedSize && displayed?.length && compatiblePrevious?.searchQuery) {
      const currentId=turn.context.productId;
      try {
        const refreshed=await lookup({query:compatiblePrevious.searchQuery});
        const age=Date.now()-Date.parse(refreshed.checkedAt);
        if (refreshed.source==="shopify_live" && refreshed.connectionId===connection.id && age>=0 && age<=30_000) {
          const alternatives=availableDisplayedModels(displayed,refreshed.products,currentId,wantedSize);
          if (alternatives.length) {
            const rows=alternatives.map(item=>item.position+") "+productDisplayName(item.name));
            turn.responseText=productDisplayName(turn.context.productName)+" está sem estoque no "+wantedSize+
              ". Encontrei esse tamanho em outras opções da lista.\n\n"+rows.join("\n")+"\n\nQuer ver a foto de alguma delas?";
            turn.context.awaitingPhotoChoice=!mediaDeclined;
            if(mediaDeclined)turn.responseText=turn.responseText.replace("Quer ver a foto de alguma delas?","Alguma dessas opções te interessa?");
            turn.context.pendingProducts=displayed;
            turn.context.requestedText="tamanho "+wantedSize;
            turn.context.awaitingPurchaseLink=false;
            turn.context.awaitingAlternative=false;
            turn.context.selection={};
            turn.context.productId="";
            turn.context.productName="";
            turn.context.candidatesComplete=false;
            turn.context.updatedAt=refreshed.checkedAt;
            turn.context.searchQuery=compatiblePrevious.searchQuery;
            turn.checkedAt=refreshed.checkedAt;
            turn.status="product_selection";
            turn.reason="shopify_live_product_selection";
            turn.variantId=null;
            turn.verifiedPrice=false;
            turn.verifiedUrls=[];
            return present(turn);
          }
        }
      } catch { /* Preserve the verified result when alternatives cannot be checked. */ }
    }
    const sizedProduct = sizeOverview && turn.context?.productId && !turn.context.pendingProducts &&
      catalog.products.find(item=>item.id===turn.context?.productId);
    const stockSizes = sizedProduct ? confirmedModelSizes(sizedProduct) : [];
    const sizeReply = sizedProduct ? (stockSizes.length ?
      productDisplayName(sizedProduct.name)+" tem estoque nos tamanhos "+stockSizes.join(", ")+"." :
      "Ainda não consegui confirmar os tamanhos desse modelo.") : "";
    if (sizeReply && !photoRequested) return present({...turn, decision:"respond",status:"size_inquiry",reason:"shopify_live_size_inquiry",
      responseText:sizeReply,verifiedInventory:stockSizes.length>0,verifiedPrice:false,verifiedUrls:[],nextAction:"aguardar_cliente"});
    if (photoRequested && turn.context?.pendingProducts) {
      turn.context.awaitingPhotoChoice = true;
      turn.responseText = turn.responseText.replace("Qual você prefere? Pode responder com o número.", "De qual modelo você quer ver a foto?");
    }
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
          verifiedPrice: false, verifiedInventory: stockSizes.length>0, verifiedUrls: [], nextAction: "aguardar_cliente",
          responseText: sizeReply || `Fotos de ${name}.`, catalogMedia: photos.map((image, index) => ({
            connectionId: connection.id, connectionLease: lease,
            connectionGeneration: `${connection.createTime!.seconds}:${connection.createTime!.nanoseconds}`,
            productId, variantId: "variantId" in media ? media.variantId : null, mediaId: image.mediaId, mediaUrl: image.url,
            checkedAt: media.checkedAt, mediaType: "image", filename: `produto-${index + 1}.jpg`,
            caption: `${name}${photos.length > 1 ? ` · ${index + 1}/${photos.length}` : ""}` })) });
      }
      return present({ ...turn, decision: "respond", status: "product_photos_unavailable", reason: "shopify_live_product_photos_unavailable",
        verifiedPrice: false, verifiedInventory: stockSizes.length>0, responseText: (sizeReply ? sizeReply+" " : "") + (media && "gallerySafe" in media && !media.gallerySafe
          ? "Esse modelo tem variações visuais. Qual cor ou versão você quer ver? Preciso confirmar a foto correspondente."
          : "Não encontrei uma foto confirmada desse modelo na loja agora. Posso pedir à equipe para conferir."), nextAction: "aguardar_cliente" });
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
    // A repeat price check should not pitch the same checkout again.
    if (exclusiveTest && compatiblePrevious?.productId && turn.context?.productId===compatiblePrevious.productId &&
        !brief &&
        !photoRequested && !purchaseLinkRequested && turn.reason==="shopify_live_in_stock" && turn.verifiedPrice &&
        turn.variantId && catalog.currency==="BRL" && !/\b(?:entrega|chega|recebo)\b/i.test(input.inboundText)) {
      const variant=catalog.products.find(p=>p.id===compatiblePrevious.productId)?.variants.find(v=>v.id===turn.variantId);
      const cents=variant && itemCents(variant.price);
      if (cents && variant) {
        const details=variant.options.filter(o=>o.value!=="Default Title").map(o=>o.value).join(", ");
        turn.responseText=productDisplayName(turn.context.productName)+(details?" ("+details+")":"")+" está disponível por "+
          (cents/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"})+".";
        const newChoice=Object.entries(turn.context.selection).some(([key,value])=>compatiblePrevious.selection[key]!==value);
        if (newChoice && turn.context.awaitingPurchaseLink && !declinesLink(input.inboundText) && !/\b(?:valor|pre[çc]o|quanto)\b/i.test(input.inboundText))
          turn.responseText+="\n\nQuer que eu te mande o link para comprar?";
        else if (selectionIntent?.kind === "recheck" && selectionIntent.priceQuestion && !noLink &&
            shopifyVariantProductUrl(catalog.products.find(p=>p.id===compatiblePrevious.productId)?.onlineStoreUrl || "",turn.variantId)) {
          turn.context.awaitingPurchaseLink = true;
          if (!compatiblePrevious.awaitingPurchaseLink) turn.responseText+="\n\nQuer o link desse modelo?";
        } else turn.context.awaitingPurchaseLink=false;
      }
    }
    if (alternate && query===alternate && turn.context?.pendingProducts?.length) {
      turn.responseText="Encontrei estas opções do "+alternate.split(" ").slice(1).join(" ")+".\n\n"+
        turn.context.pendingProducts.map((p,i)=>(i+1)+") "+productDisplayName(p.name)).join("\n")+
        "\n\nQuer ver uma foto ou conferir os tamanhos de algum deles?";
    }
    if (turn.context && aliasResolution) turn.context.aliasResolution = aliasResolution;
    // Only grant title evidence for this read, never for an old menu or a model guess.
    if (literalSearch && !aliasResolution && turn.context && turn.checkedAt === catalog.checkedAt &&
        catalog.connectionId === connection.id && catalog.source === "shopify_live") {
      const required = withoutAudienceTerms(alternate && query === alternate ? alternate : literalSearch);
      const displayed = turn.context.pendingProducts || [{id:turn.context.productId, name:turn.context.productName}];
      if (displayed.length && displayed.every(item => catalog.products.some(p => p.id === item.id &&
          p.name.slice(0,300) === item.name && matchesCatalogAudience(p,input.inboundText) && matchesNamedRequest(required,p.name)))) {
        turn.verifiedTitleQuery = required;
      }
    }
    if (exclusiveTest && turn.verifiedTitleQuery && turn.status === "product_selection" &&
        turn.context?.pendingProducts?.length && catalog.currency === "BRL" && !alternate) {
      const lines = turn.context.pendingProducts.map(({id,name},index) => {
        const model = catalog.products.find(p => p.id === id);
        if (!model?.onlineStoreUrl || !model.variantsComplete || model.status !== "ACTIVE") return null;
        const prices = model.variants.filter(v => v.availability === "in_stock").map(v => itemCents(v.price));
        const cents = prices[0];
        if (!cents || cents <= 0 || prices.some(value => value !== cents)) return null;
        return (index+1)+") "+productDisplayName(name)+" · "+(cents/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
      });
      if (lines.every(Boolean)) {
        turn.responseText = (namedSize ? "Encontrei estas opções no tamanho "+namedSize+"." : "Encontrei estas opções na loja.")+
          "\n\n"+lines.join("\n")+"\n\nQual você quer ver? Pode me dizer o número.";
        turn.verifiedPrice = true;
        turn.verifiedInventory = true;
      }
    }
    if (turn.context && query) turn.context.searchQuery = query;
    if (aliasResolution && !catalog.products.length) return present({ ...turn, decision: "ask_more",
      status: "alias_unresolved", reason: "shopify_live_alias_unresolved", verifiedPrice: false, verifiedInventory: false,
      needsInterpretation: Boolean(input.allowSemanticRetry && !input.finalAttempt),
      responseText: "A consulta não encontrou uma opção compatível com o seu pedido no catálogo agora. Quer que a equipe confira outras possibilidades?" });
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
        if (!matchesCatalogAudience(product, input.inboundText)) return false;
        if (product.id === originalProduct || product.status !== "ACTIVE" || !product.onlineStoreUrl || !product.variantsComplete) return false;
        const candidate = resolveCatalogConversation({ catalog: { ...alternatives, products: [product], productsComplete: true }, inboundText: alternativeText });
        // A stated size needs a verified available variant; no size means models
        // may be presented as choices, never as confirmed stock or replacements.
        const sizeMentioned = /(?<![\p{L}\p{M}\d])(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?![\p{L}\p{M}\d])/iu.test(alternativeText);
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
  inquiry?: { topic:string; nextAction:string };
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
    if (sameLead && input.conversationFence && input.inquiry && leadRef) {
      transaction.update(leadRef,{ commerceInquiry: { ...input.inquiry, source:"buyer", chatId:input.chatId,
        messageId:input.messageId, status:input.turn.status, updatedAt:FieldValue.serverTimestamp() } });
    }
    if (!input.turn.context!.productId || input.turn.context!.pendingProducts || input.turn.status === "selection_deferred") return;
    if (!sameLead || !input.allowCrmWrite || !leadRef) return;
    const interest = { ...boundContext, variantId: input.turn.variantId, source: "shopify_live",
      chatId: input.chatId, messageId: input.messageId, status: input.turn.status };
    // Buyer preferences and references only, no inventory snapshot or revenue mutation.
    transaction.set(leadRef, { commerceInterest: interest }, { merge: true });
    transaction.set(leadRef.collection("events").doc(eventId), {
      type: "commerce_product_interest", title: "Interesse em produto da loja",
      detail: [input.turn.context!.productName, ...Object.entries(input.turn.context!.selection).map(([key, value]) => `${key} ${value}`)].join(" · "),
      metadata: interest, actorId: "ai_sales_agent", actorName: "Assistente Cyprian", createdAt: FieldValue.serverTimestamp(),
    });
  });
}
