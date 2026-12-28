import { selectLiveCatalogVariant, shopifyVariantProductUrl, type LiveCatalogProduct, type LiveCatalogResult } from "./shopify-live-catalog";
import { buyerCeiling, validBrief, type ShoppingBrief } from "./catalog-discovery";

export type CommerceConversationContext = {
  connectionId: string; productId: string; productName: string;
  selection: Record<string, string>; updatedAt: string;
  pendingProducts?: { id: string; name: string }[];
  brief?: ShoppingBrief;
  recommendedProductId?: string;
  lowestPriceId?: string;
  shownOptions?: { id: string; name: string }[];
  requestedText?: string;
  discovery?: boolean;
  awaitingAlternative?: boolean;
  awaitingWebsite?: boolean;
  awaitingPurchaseLink?: boolean;
  declinedPurchaseLink?: boolean;
  awaitingTeam?: boolean;
  awaitingPhotoChoice?: boolean;
  alternativesOffered?: boolean;
  searchQuery?: string;
  candidatesComplete?: boolean;
  aliasResolution?: {
    policy: "merchant_tag_exact_v1"; connectionId: string; sourceVersion: string; checkedAt: string;
    matches: Array<{ productId: string; tag: string; revision: string }>;
  };
  selectionEvidence?: { messageId: string; occurredAt: string; source: "customer_message" };
  leadId?: string;
  commercialSelectionId?: string;
};
export type CommerceConversationTurn = {
  status: string; decision: "respond" | "ask_more" | "handoff"; reason: string;
  confidence: number; nextAction: string; ledBy: "fallback";
  responseText: string; checkedAt: string | null; verifiedPrice: boolean;
  verifiedInventory: boolean; context: CommerceConversationContext | null;
  variantId: string | null;
  verifiedUrls?: string[];
  alternateSizes?: string[];
  needsInterpretation?: boolean;
  recoveryQuery?: string;
  verifiedTitleQuery?: string;
  productDescription?: string;
  catalogMedia?: import("./server/ai/catalog-media-outbox").CatalogMediaRequest[];
};

// The pilot grants only the existing tenant/chat a temporary read-only lookup.
// A phone suffix, client-supplied product context or another tenant is not enough.
export function isLiveCatalogPilotAllowed(input: { tenantId: string; chatId?: string; pilot: unknown; now?: number }) {
  if (!input.chatId || !input.pilot || typeof input.pilot !== "object") return false;
  const pilot = input.pilot as Record<string, unknown>;
  const remaining = Date.parse(typeof pilot.expiresAt === "string" ? pilot.expiresAt : "") - (input.now ?? Date.now());
  return pilot.enabled === true && pilot.tenantId === input.tenantId
    && Array.isArray(pilot.chatIds) && pilot.chatIds.length <= 5
    && pilot.chatIds.some((id) => typeof id === "string" && id === input.chatId)
    && Number.isFinite(remaining) && remaining > 0 && remaining <= 86_400_000;
}
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const stop = new Set("oi ola bom boa dia tarde noite voce voces vcs tem temos teria existe disponivel disponibilidade estoque tamanho tamanhos quanto custa preco valor quero queria gostaria comprar saber ver consultar camisa camiseta de do da dos das a o as os um uma no na nos nas em para por e essa esse esta este aquela aquele ela ele eu me com favor consegue poderia pode tambem ainda titular reserva torcedor jogador feminino feminina masculino masculina uniforme".split(" "));
// Model, audience and garment qualifiers must survive search (not interchangeable).
for (const word of ["camisa", "camiseta", "titular", "reserva", "torcedor", "jogador", "feminino", "feminina", "masculino", "masculina", "uniforme"]) stop.delete(word);
for (const word of ["agora", "porfavor", "cor", "cores", "sim", "nao", "so", "somente", "entao", "tudo", "bem", "ai", "aqui", "por", "aqui", "obrigado", "obrigada"]) stop.add(word);
for (const word of "estou estamos buscando procurando procuro busco preciso queria querendo encontrar achar teria queria saber certo beleza la ai algum alguma alguns algumas desta desse dessa tem ter vi anunciado anuncio ser pra pro ta entendi tipo dai pois favor qual quais".split(" ")) stop.add(word);
for (const word of "time times clube clubes futebol selecao selecoes modelo modelos".split(" ")) stop.add(word);

export function catalogSocialReply(text: string) {
  const value = normalize(text).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(oi|ola|opa|bom dia|boa tarde|boa noite)( tudo bem)?$/.test(value)) return "Oi! Tudo bem por aí? Pode falar, estou aqui para te ajudar. 😊";
  if (/^(tudo bem|tudo sim|bem|sim tudo bem)( e (voce|vc))?$/.test(value)) return "Tudo bem por aqui também! 😊 Me conta qual time ou modelo você está procurando.";
  if (/^(obrigad[oa]|valeu|muito obrigad[oa])$/.test(value)) return "Imagina! Se quiser ver outro modelo ou tirar uma dúvida, estou por aqui. 😊";
  return null;
}

export function wantsStoreWebsite(text: string) {
  return /\b(site|catalogo|ver tudo|ver todos|link da loja)\b/.test(normalize(text));
}

export function productDisplayName(name: string) {
  const clean = name.replace(/(\d{2})\\(?=\d{2}\b)/g,"$1/").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  const longSleeve = /\bmanga longa\b/i.test(clean);
  const label = clean.replace(/^camis(?:a|eta)\s+/i, "").replace(/\bmanga longa\b/gi, "").replace(/\s+/g, " ").trim();
  return `${label}${longSleeve ? " · Manga longa" : ""}`.slice(0, 200);
}

function productMenu(products: { name: string }[]) {
  return products.map((item, index) => `${index + 1}) ${productDisplayName(item.name)}`).join("\n");
}

export function welcomeCatalogTurn(turn: CommerceConversationTurn, hasReplied = true) {
  if (hasReplied || turn.status === "social") return turn;
  // Keep the useful product question; the shared composer permits one question.
  return { ...turn, responseText: "Oi! " + turn.responseText };
}

export function catalogSearchPhrase(text: string) {
  // Fold accents only to compare grammar; keep the merchant's spelling in search.
  const request = text.normalize("NFC").toLowerCase().trim()
    .replace(/^(?:(?:pode |poderia )?(?:me )?(?:passa|passar|informa|informar|diz|dizer|manda|mandar) |qual (?:é )?)?(?:o )?(?:preço|preco|valor) (?:do|da) (?:curso|produto|modelo) (?=\p{L})/u, "");
  return (request.match(/[\p{L}\p{N}]+(?:[-/][\p{L}\p{N}]+)*/gu) || [])
    .map(word => /^(camisas|camisetas|uniformes)$/.test(word) ? word.slice(0, -1) : word)
    .filter((word) => !stop.has(normalize(word)) && !/^(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)$/.test(word))
    .slice(0, 8).join(" ");
}

/** Discovery is a missing buyer preference, not a failed product/alias lookup. */
export function catalogDiscoveryTurn(text: string, previous: CommerceConversationContext | null, connectionId: string): CommerceConversationTurn | null {
  if (isProtectedCommerceTurn(text) || previous?.productId || previous?.pendingProducts?.length) return null;
  const value = normalize(text);
  const category = /\b(camisas?|camisetas?|uniformes?)\b/.test(value);
  const request = catalogRequestText(text, previous);
  const anchors = catalogSearchPhrase(request).split(/\s+/).filter(word => word &&
    !/^(camisas?|camisetas?|uniformes?|manga|longa|curta|titular|reserva|torcedor|jogador|masculin[oa]|feminin[oa]|infantil|adult[oa]|\d{2,4}(?:[-/]\d{2,4})?)$/.test(normalize(word)));
  if ((!category && !previous?.awaitingTeam) || anchors.length) return null;
  return { ...catalogTurnFallback("team_required", "Claro! De qual time você está procurando a camisa?"),
    nextAction: "identificar_time", context: { connectionId, productId: "", productName: "", selection: {},
      updatedAt: new Date().toISOString(), discovery: true, awaitingTeam: true, requestedText: request.slice(-300) } };
}

/** Carry the customer's own preferences through discovery/model selection. */
export function catalogRequestText(text: string, previous: CommerceConversationContext | null) {
  if (!previous?.awaitingTeam) return text;
  const sizePattern = /(?<![\p{L}\p{M}\d])(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?![\p{L}\p{M}\d])/iu;
  const hasSize = sizePattern.test(text);
  if (/\b(camisas?|camisetas?|uniformes?)\b/.test(normalize(text))) {
    const size = !hasSize && previous.requestedText?.match(sizePattern)?.[0];
    return size ? `${text} tamanho ${size}` : text;
  }
  const old = hasSize ? (previous.requestedText || "camisa").replace(/(?<![\p{L}\p{M}\d])(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?![\p{L}\p{M}\d])/giu, "") : previous.requestedText || "camisa";
  return `${old} ${text}`.trim();
}

/** Restore a buyer's search preferences from the already scoped transcript.
 * These are search hints only: stock, variants and prices still require a read.
 * In particular, an assistant's unverified "we have it" is never evidence. */
export function restoreCatalogDiscoveryContext(previous: CommerceConversationContext | null,
  turns: readonly { sender: string; text: string }[] = []): CommerceConversationContext | null {
  if (!previous?.awaitingTeam) return previous;
  let requestedText = "";
  const noise = new Set("mandar mande enviar envie mostrar mostre mostra opcoes opcao disponiveis disponivel que vejam ver essas esses voces pra mim ja disse falei informei".split(" "));
  for (const turn of turns.slice(-80)) {
    if (turn.sender !== "client") continue;
    const value = normalize(turn.text);
    if (isProtectedCommerceTurn(turn.text) || /\b(mudar de assunto|outro assunto|nao quero mais)\b/.test(value)) { requestedText = ""; continue; }
    if (/\b(camisas?|camisetas?|uniformes?)\b/.test(value)) { requestedText = turn.text; continue; }
    if (!requestedText || catalogSocialReply(turn.text)) continue;
    const meaningful = catalogSearchPhrase(turn.text).split(/\s+/).some(word => word && !noise.has(normalize(word)));
    if (meaningful || /\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl)\b/.test(value)) {
      requestedText = catalogRequestText(turn.text, { ...previous, requestedText });
    }
  }
  return requestedText ? { ...previous, requestedText: requestedText.slice(-300) } : previous;
}

export function requestsSelectedPurchaseLink(text: string, previous: CommerceConversationContext | null) {
  if (declinesLink(text)) return false;
  if (previous?.declinedPurchaseLink && !/\blink\b/i.test(text)) return false;
  if (previous?.productId && !previous.pendingProducts) {
    const value = normalize(text).replace(/[,;.!?]+/g," ").replace(/\s+/g," ").trim();
    if ((previous.awaitingPurchaseLink || previous.declinedPurchaseLink && /\blink\b/i.test(text)) && /^(?:sim )?(?:eu )?(?:quero comprar|vou comprar|quero fechar|pode mandar o link|me manda o link|manda o link)(?: agora)?(?: por favor)?$/.test(value)) return true;
    const chosen = /^(?:(?:nao (?:manda|mande|quero)|sem) fotos? )?(?:me )?(?:manda|mande|envia|envie|passa|da|quero ver|quero) (?:so )?(?:o )?link (?:d[ao] que (?:eu )?escolhi|d[ao] (?:modelo|produto|curso|opcao) (?:de novo|novamente)|novamente|de novo)(?: por favor)?$/.test(value);
    if (chosen || /^(?:me )?(?:passa|manda|envia|mande|envie) (?:o )?link (?:do (?:curso|produto|modelo)|da (?:opcao|camisa)) (?:pra|para) (?:eu )?(?:guardar|salvar)(?: por favor)?$/.test(value)) return true;
    const explicit = value.match(/^(?:agora )?(?:quero|manda|envia) (?:so )?(?:o )?link d[ao] (.{2,65}?) no tamanho (pequeno|medio|grande|pp|p|m|g|gg)(?: sem fotos?)?(?: por favor)?$/);
    if (explicit && explicit[1]===normalize(previous.productName)) {
      const size = Object.entries(previous.selection).find(([key])=>/^(?:tamanho|size|numeracao)$/.test(normalize(key)))?.[1];
      if (size?.toLowerCase()===(explicit[2].length>2?explicit[2][0]:explicit[2])) return true;
    }
  }
  if (previous?.productId && !previous.pendingProducts && sizeAndPurchaseLink(text)) return true;
  if (previous?.productId && !previous.pendingProducts) {
    const request = normalize(text).replace(/[,.!?;:]+/g, " ").replace(/\s+/g, " ").trim();
    if (/^(?:(?:nao (?:quero|preciso de)|sem|dispenso|esquece) (?:as? )?(?:fotos?|imagens?) )?(?:so |apenas )?(?:(?:me )?(?:manda|envia|passa)r? )?(?:o )?link (?:dess[ae]|del[ae]|desse modelo|dessa opcao)(?: (?:pra|para) comprar)?(?: por favor)?$/.test(request)) return true;
  }
  if (previous?.productId && previous.brief && !previous.pendingProducts && /\b(?:manda|envia|passa)(?:r)? (?:me )?(?:o )?link(?: por favor)?[!., ]*$/.test(normalize(text))
    && !/\b(?:nao (?:manda|envia|passa)|outr[oa]|site|loja)\b/.test(normalize(text))) return true;
  const intent = selectedCatalogIntent(text);
  return intent?.kind === "purchase_link" || intent?.kind === "recheck" && !intent.priceQuestion
    || Boolean(previous?.productId && previous.awaitingPurchaseLink && /^(sim|quero|pode|pode sim|manda|pode mandar|sim por favor|e essa mesmo|e essa mesma|e esse mesmo)[!.\s]*$/.test(normalize(text)));
}

// A model can interpret a reference to the existing selection, but cannot
// supply a product ID, change a variant, or authorize a financial action.
export function acceptedCatalogContinuation(value: unknown, inboundText: string): "continue_selection" | "purchase_link" | null {
  if (!value || typeof value !== "object" || isProtectedCommerceTurn(inboundText)) return null;
  const proposal = value as Record<string, unknown>;
  if (proposal.action !== "continue_selection" && proposal.action !== "purchase_link") return null;
  if (typeof proposal.confidence !== "number" || !Number.isFinite(proposal.confidence) || proposal.confidence < 0.9 || proposal.confidence > 1
    || typeof proposal.evidence !== "string" || !proposal.evidence.trim()
    || !normalize(inboundText).includes(normalize(proposal.evidence))) return null;
  return proposal.action;
}

export function isProtectedCommerceTurn(text: string) {
  return /\b(humano|atendente|cancelar|reembolso|pedido|pagamento|comprovante|rastreio|senha|cvv|desconto|frete|prazo|troca|reclamacao|negociacao|original|tecido)\b/.test(normalize(text));
}

// The model may propose a read-only search, never facts or a product ID. Require
// evidence in this message and a meaningful common anchor; reject invented specs.
export function acceptedCatalogInterpretation(value: unknown, inboundText: string): string | null {
  if (!value || typeof value !== "object" || isProtectedCommerceTurn(inboundText)) return null;
  const data = value as Record<string, unknown>;
  if (data.kind !== "product_search" || typeof data.confidence !== "number" || !Number.isFinite(data.confidence) || data.confidence < 0.85 || data.confidence > 1
    || typeof data.query !== "string" || typeof data.evidence !== "string" || !data.evidence.trim()
    || !normalize(inboundText).includes(normalize(data.evidence)) || data.query.length > 180
    || !/^[\p{L}\p{N}\s/-]+$/u.test(data.query)) return null;
  const source: string[] = normalize(inboundText).match(/[a-z0-9]+(?:[-/][a-z0-9]+)*/g) || [];
  // A model may identify a named item, but must not add a garment category the
  // buyer never said (e.g. camiseta vs camisa), which can hide a valid result.
  const query = catalogSearchPhrase(data.query).split(/\s+/)
    .filter(term => !["camisa", "camiseta", "produto"].includes(normalize(term)) || source.includes(normalize(term))).join(" ");
  const terms = normalize(query).split(/\s+/);
  const oneEdit = (first: string, second: string) => {
    if (first.length < 5 || second.length < 5 || Math.abs(first.length - second.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < first.length && j < second.length) {
      if (first[i] === second[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (first.length >= second.length) i++;
      if (second.length >= first.length) j++;
    }
    return edits + Number(i < first.length || j < second.length) <= 1;
  };
  const supported = (term: string) => source.includes(term) || source.some((word) => oneEdit(term, word));
  const anchor = terms.some((term) => term.length >= 3 && !["camisa", "camiseta", "produto", "manga", "longa", "curta", "titular", "reserva", "torcedor", "jogador", "masculina", "feminina", "infantil"].includes(term) && supported(term));
  if (!anchor) return null;
  if (terms.some((term) => !["camisa", "camiseta", "produto"].includes(term) && !supported(term))) return null;
  const specs = /^(?:titular|reserva|torcedor|jogador|masculin[oa]|feminin[oa]|infantil|longa|curta|\d{2,4}[-/]\d{2,4})$/;
  if (terms.some((term) => specs.test(term) && !source.includes(term))) return null;
  return query || null;
}

export function declinesCatalogPhotos(text:string) {
  const value=normalize(text);
  return /\b(?:so|apenas|somente) (?:por )?texto\b|\b(?:sem|dispenso|nada de|nao)(?: (?:me|precisa|preciso|de|da|das|envie|envia|mande|manda|mandar|enviar|receber|mostrar|mostre|ver|quero|mais|uma|as?|nenhuma|outras?))*\s+(?:fotos?|imagens?|imagem)\b|\b(?:fotos?|imagens?|imagem) nao\b/.test(value);
}

// A stale photo menu is not consent after the customer switched to text.
// Only a more recent explicit media request can reopen it.
export function catalogPhotosDeclined(text:string, history?:readonly {sender:string;text:string}[]) {
  if (declinesCatalogPhotos(text)) return true;
  if (requestsCatalogPhotos(text)) return false;
  for (const message of [...(history ?? [])].reverse()) {
    if (message.sender !== "client") continue;
    if (declinesCatalogPhotos(message.text)) return true;
    if (requestsCatalogPhotos(message.text)) return false;
  }
  return false;
}

function correctedGarment(text:string) {
  const marker = /(?:^|[,.!?\n]\s*)(?:na verdade|corrigindo|quis dizer|melhor dizendo)[,: ]+(?:[eé] |quero )?(?:a )?(?:do|da|dos|das) +([^,.!?\n]+)/giu;
  const correction = [...text.matchAll(marker)].at(-1);
  const garment = text.match(/\b(camisas?|camisetas?|uniformes?)\s+(?:do|da|dos|das)\s+/iu);
  return correction && garment && (correction.index ?? 0) > (garment.index ?? 0)
    ? garment[1]+" do "+correction[1] : text;
}

export function garmentConstraints(text:string) {
  const value=normalize(text);
  const refusal=/\b(?:nao (?:quero|gostei|preciso|me mostre)|esquece|dispenso) (?:d?[ao] )?(?:camisas?|camisetas?|uniformes?)\b/.test(value);
  const ambiguous=/\b(?:camisas?|camisetas?|uniformes?) (?:do|da|dos|das) .{1,75}?\s+(?:e|ou) (?:d[ao]s? )?[\w-]+/.test(value) &&
    !/\b(?:e|ou) (?:quanto|qual|quais|tem|quero|preciso|pode|me|manda|fotos?|tamanhos?|valor|preco|frete|link)\b/.test(value);
  const limit=value.match(/\bate\s+(?:r\$\s*)?(\d{1,6})(?:[,.](\d{2}))?(?:\s+reais)?(?:[?!. ]*$)/);
  return {refusal,ambiguous,ceiling:buyerCeiling(text) ?? (limit ? Number(limit[1])*100+Number(limit[2]||0) : null)};
}

// Only split two explicit names. Never guess where a compound club name ends.
export function pairedGarmentSearch(text:string) {
  const match = text.trim().match(/^(?:(?:tem|quero|vocês têm|voces tem) +)?(camisas?|camisetas?|uniformes?) +d[ao]s? +([\p{L}\d-]+(?: +[\p{L}\d-]+){0,4}) +(?:e|ou) +d[ao]s? +([\p{L}\d-]+(?: +[\p{L}\d-]+){0,4})[?.! ]*$/iu);
  if (!match || /\b(?:nao|exceto|menos|quero falar|tamanho|ate|sem|por|para|com|pix|fotos?|troca|defeito|suporte)\b/.test(normalize(text))) return null;
  const one = namedGarmentSearch(match[1]+" do "+match[2]);
  const two = namedGarmentSearch(match[1]+" do "+match[3]);
  return one && two && one!==two ? [one,two] : null;
}

// A nickname is a search hint only. Never turn it into inventory or an order.
export function alternativeGarmentTitle(query:string) {
  const match = normalize(query).match(/^(camisa|camiseta|uniforme) (galo|atletico-mg|atletico mg|fla|mengao|timao|verdao)( (?:titular|reserva|torcedor|jogador|masculina|feminina|infantil|\d{2,4}[-/]\d{2,4}))*$/);
  if (!match) return null;
  const titles:Record<string,string>={galo:"Atlético Mineiro","atletico-mg":"Atlético Mineiro","atletico mg":"Atlético Mineiro",
    fla:"Flamengo",mengao:"Flamengo",timao:"Corinthians",verdao:"Palmeiras"};
  return normalize(query).replace(match[2], titles[match[2]]);
}

export function asksToSeeModels(text:string) {
  return /^(?:(?:e |entao )?(?:(?:quais|que) (?:os |as |sao os |sao as )?|(?:me )?(?:mostra|mostre|manda|envia|quero ver|pode (?:me )?mostrar) (?:os |as )?)(?:modelos|opcoes|versoes|alternativas)(?: (?:que )?(?:voce|voces|vc|vcs|a loja))?(?: (?:tem|temos|possui|vende|vendem|ha|estao))?(?: (?:disponiveis|disponivel|em estoque|na loja|ai))?)(?: por favor)?[?!. ]*$/.test(normalize(text).replace(/,/g,""));
}

// Recover only a title, never a link, a send instruction or a previous quantity.
// Only an immediately preceding request from this customer may supply it.
export function modelListSubject(text:string, lastRequest:string, elapsedMs:number) {
  if (!asksToSeeModels(text) || !(elapsedMs>=0 && elapsedMs<=15*60_000) || !lastRequest ||
      isProtectedCommerceTurn(lastRequest) || /\b(?:nao|sem|exceto|menos|trocar|comprei|ou|mas|presente|link|fotos?|pix|pagar|ate|reais|tamanho|pp|p|m|g|gg|xg|xgg|xl)\b|R\$/i.test(normalize(lastRequest))) return null;
  const garment = namedGarmentSearch(lastRequest);
  if (garment) return garment.replace(/^(\S+) /,"$1 do ");
  const match=lastRequest.trim().match(/^(?:(?:boa noite|bom dia|boa tarde|oi|olá)[, !]+)?(?:(?:você(?:s)?|vcs?|a loja) )?(?:tem|têm|vende|vendem|procuro|quero ver|estou procurando) ((?:[\p{L}\d-]+ ){0,4}[\p{L}\d-]+)[?.! ]*$/iu);
  if (!match || /\b(?:camisas?|camisetas?|uniformes?|algo|coisa|opcoes|modelos|novidade|promocao|disponivel|algum|alguma|isso|aquela|esse|essa|ajuda|como|qual|quais)\b/.test(normalize(match[1])))return null;
  const phrase=catalogSearchPhrase(match[1]);
  return phrase.length>=3 && !/\d{5}/.test(phrase) ? phrase : null;
}

// Bind assent to the last delivered offer only. A seller's words cannot supply
// a new product, size, recipient, purchase instruction or permission to send media.
export function acceptedStoreLookup(text: string, history: readonly {
  sender: string; text: string; deliveryStatus?: string | null;
}[], offerAgeMs: number) {
  if (!(offerAgeMs >= 0 && offerAgeMs <= 15 * 60_000)) return null;
  const clean = (s: string) => normalize(s).replace(/[,.!?;:\s]+/g," ").trim();
  const answer = clean(text).replace(/^(?:sim |claro )(?=pode )/, "").replace(/ (?:por favor|pfv|pf|por gentileza|pra mim|para mim)$/, "");
  if (!/^(?:sim|claro|quero|quero sim|pode(?: sim)?|(?:pode |consegue |voce consegue )?(?:conferir|olhar|verificar|ver|consultar|buscar|pesquisar|procurar|checar)|confere|verifica|da uma olhada)$/.test(answer)
      && !asksToSeeModels(text)) return null;
  const offer = history.at(-1);
  if (!offer || offer.sender !== "agent" || !["sent","delivered","read"].includes(offer.deliveryStatus || "")) return null;
  const value = clean(offer.text);
  if (/\b(?:nao|equipe|alguem|atendente|pessoa|vendedor\w*|humano|encaminh\w*|transfer\w*|cham\w*|pedido|pagamento|entrega|frete|agend\w*|desconto|foto\w*|link|compr\w*|reservar|ou)\b/.test(value)
      || !/\b(?:confiro|verifico|consulto|busco|olho|pesquiso|procuro|vejo|checo|(?:posso|quer que eu|vou|consigo) (?:te |eu )?(?:conferir|confira|olhar|olhe|ver|veja|verificar|verifique|consultar|consulte|buscar|busque|procurar|procure|mostrar|mostre|checar|cheque))\b/.test(value)
      || !/\b(?:modelos?|opcoes|catalogo|disponibilidade|disponiveis|estoque|versoes|loja|camisas?|camisetas?|uniformes?)\b/.test(value)) return null;
  let skipped = false;
  for (const row of history.slice(-10,-1).reverse()) {
    if (row.sender === "agent") continue;
    if (row.sender !== "client") return null;
    if (asksToSeeModels(row.text) || /^(?:oi|ola|boa noite|boa tarde|bom dia|opa)$/.test(clean(row.text))) {
      skipped = true;
      continue;
    }
    const subject = modelListSubject("Quais modelos?", row.text, 0);
    if (!subject) return null;
    const named = namedGarmentSearch(subject);
    const key = named || subject;
    const canonical = (query: string) => normalize(alternativeGarmentTitle(query) || query);
    const offered = namedGarmentSearch(offer.text);
    if (offered && canonical(offered) !== canonical(key)) return null;
    // Across greetings, require both parties to identify the same item.
    if (skipped && !offered && !matchesNamedRequest(key, value)) return null;
    if (!offered && /\b(?:camisas?|camisetas?|uniformes?)\b/.test(value) && !matchesNamedRequest(key, value)) return null;
    return subject;
  }
  return null;
}

export function matchesNamedRequest(query:string, title:string) {
  const tokens=normalize(title).split(/[^a-z0-9]+/);
  const required=normalize(query).split(/[^a-z0-9]+/).filter(s=>s&&!/^(?:camisas?|camisetas?|uniformes?|de|do|da|dos|das)$/.test(s));
  return required.length>0 && required.every(word=>tokens.includes(word));
}

export function namedUniformChoice(text:string, menu?:CommerceConversationContext|null) {
  const pointer = normalize(text).match(/\buniforme\s+([1-9]\d?)\b/);
  if(!pointer || /\b(?:nao|menos|exceto|ou|sem|trocar|devolver)\b/.test(normalize(text)))return null;
  const matches=menu?.pendingProducts?.filter(item=>normalize(item.name).match(/\buniforme\s+(\d+)\b/)?.[1]===pointer[1]);
  return matches?.length===1?matches[0]:null;
}

// A literal garment request outranks an old menu and a generic browse plan.
// Do not turn a refusal, an ambiguous gift, or a support request into a search.
export function namedGarmentSearch(text: string) {
  if (isProtectedCommerceTurn(text) || /\b(?:rasgou|devolv\w*|devolucao|defeito|vendedor\w*|atendente|humano|pix|pagar|pagamento|menina|menino|crianca|anos)\b/.test(normalize(text))) return null;
  text=correctedGarment(text).replace(/\b(camisas?|camisetas?|uniformes?)\s+(masculin[ao]|feminin[ao]|unissex)\s+(d[ao]s?)\s+([\p{L}\d-]+(?: +[\p{L}\d-]+){0,5}?)(?=\s+(?:voc[eê]s?|tem|no|em|tamanho|para|por|com|e|dispon[ií]vel)\b|[?!,.]|$)/iu,"$1 $3 $4 $2");
  if(garmentConstraints(text).ambiguous)return null;
  const value = normalize(text);
  if (isProtectedCommerceTurn(text) || /\b(?:nao|sem|exceto|menos|esquece|desiste|trocar|cancel\w*|comprei|ou|mas|ja tenho|compar\w*)\b/.test(value)
      || (value.match(/\b(?:camisas?|camisetas?|uniformes?)\b/g) || []).length !== 1) return null;
  const match = text.match(/\b(camisas?|camisetas?|uniformes?)\s+(?:do|da|dos|das)\s+([\p{L}\d-]+(?: +[\p{L}\d-]+){0,8})/iu);
  if (!match) return null;
  const name = match[2].split(/\s+(?:voc[eê]s?|vc[s]?|tem|teria|tamanho|no|na|em|pra|para|dispon[ií]ve\w*|por favor|quanto|com|e|hoje|agora)\b/iu)[0];
  if (!name || /\b(?:time|clube|loja|selecao|meu|minha|meus|minhas|presente|promocao|lista|foto|imagem|mesm[oa]|primeir[oa]|segund[oa]|terceir[oa]|outr[oa]|anuncio|equipe|que)\b/.test(normalize(name))
      || /\d{6}/.test(name)) return null;
  const query = catalogSearchPhrase(match[1]+" "+name.replace(/\s+at[eé]\s+.*$/i,""));
  return acceptedCatalogInterpretation({kind:"product_search",confidence:1,query,evidence:match[0]},text);
}

// A pointer has to resolve to one item in the menu the person actually saw.
// Ignore words about delivery format. Do not treat dates, denials or a new
// product as a choice. Spoken ordinals and typed numbers are equivalent.
export function photoMenuChoice(text: string, menu?: CommerceConversationContext | null) {
  const items = menu?.pendingProducts;
  if (declinesCatalogPhotos(text) || !items?.length || (!menu?.awaitingPhotoChoice && !requestsCatalogPhotos(text))) return null;
  const uniform=namedUniformChoice(text,menu);
  if(uniform && !isProtectedCommerceTurn(text))return uniform.id;
  const corrected=normalize(text).match(/^a (primeira|segunda|terceira|quarta) nao,? a (primeira|segunda|terceira|quarta)[.!]?$/);
  if(corrected && corrected[1]!==corrected[2])return photoMenuChoice(corrected[2],menu);
  const value = normalize(text).replace(/[.,?!]/g," ").replace(/\s+/g," ").trim();
  if (isProtectedCommerceTurn(text) || /\b(?:nao|sem|menos|ou|exceto|outra|amanha|feira|depois|horas?)\b/.test(value)) return null;
  const pointer = value.replace(/\b(?:eu|quero|pode|poderia|manda|mandar|envia|enviar|mostra|mostrar|me|uma|um|foto[s]?|imagem|imagens|da|do|de|a|o|modelo|opcao|numero|por|favor|ver|dessa|desse)\b/g," ").replace(/\s+/g," ").trim();
  const index = menuChoice(pointer);
  if (/^(?:[1-4]|primeir[oa]|segund[oa]|terceir[oa]|quart[oa])$/.test(pointer) && typeof index==="number") return items[index]?.id || null;
  if (!/^[a-z]{3,}(?: [a-z]{2,}){0,3}$/.test(pointer)) return null;
  const candidates = items.filter(item => pointer.split(" ").every(token =>
    normalize(item.name).split(/[^a-z0-9]+/).includes(token)));
  return candidates.length === 1 ? candidates[0].id : null;
}

export function asksForModelSizes(text: string) {
  const value = normalize(text).replace(/\b(?:sem|nao|nada de) (?:as? )?(?:fotos?|imagens?|imagem)\b/g," ").replace(/[,;?!.]/g," ").replace(/\s+/g," ").trim();
  return !isProtectedCommerceTurn(text) && /(?:\b(?:qual|quais|que|os|em quais) (?:o |os )?(?:tamanhos?|numeracoes)\b|^(?:tamanhos|numeracoes)(?: (?:estao )?disponiveis)?$)/.test(value)
    && !/\b(?:nao|sem|menos|exceto|primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|opcao|preco|valor|link|camisas?|produto|modelo|marca|\d+)\b/.test(value);
}

export function confirmedModelSizes(product: LiveCatalogProduct) {
  if (product.status !== "ACTIVE" || !product.onlineStoreUrl || !product.variantsComplete) return [];
  const sizes = product.variants.flatMap(v => {
    const option = v.options[0];
    return v.availability === "in_stock" && v.options.length === 1 && option &&
      /^(?:size|tamanho|numeracao)$/.test(normalize(option.name)) && /^[\p{L}\d/-]{1,10}$/u.test(option.value)
      ? [option.value] : [];
  });
  return [...new Set(sizes)].slice(0,12);
}

export function catalogAlternativePhrase(query: string) {
  const words = query.split(/\s+/).filter((word) => !/^(titular|reserva|torcedor|jogador|\d{2,4}[-/]\d{2,4})$/.test(normalize(word)));
  const alternative = words.join(" ");
  const anchors = words.filter((word) => !/^(camisa|camiseta|manga|longa|curta|masculin[oa]|feminin[oa]|infantil)$/.test(normalize(word)));
  return anchors.length && alternative !== query ? alternative : null;
}

export function catalogSearchProposal(result: { catalogSearch?: unknown; confidence?: number; extractedFields?: Record<string, string> } | null, inboundText: string) {
  if (!result) return null;
  const fallback = { kind: "product_search", query: result.extractedFields?.serviceInterest, evidence: inboundText, confidence: result.confidence };
  for (const candidate of [result.catalogSearch, fallback]) if (acceptedCatalogInterpretation(candidate, inboundText)) return candidate;
  return null;
}

export function catalogRecoveryTurn(turn: CommerceConversationTurn, reason: string, query: string): CommerceConversationTurn {
  return { ...turn, status: reason, decision: "handoff", reason: `shopify_live_${reason}`, nextAction: "encontrar_alternativa_com_vendedor",
    recoveryQuery: query.slice(0, 180), needsInterpretation: false,
    responseText: "Quero te ajudar a encontrar uma opção que combine com o que você procura. Um vendedor pode conferir outras possibilidades sem te indicar um modelo errado." };
}

export function handoffAcknowledgement(input: { recovery?: boolean; notified: boolean; taskRecorded: boolean }) {
  if (!input.recovery) {
    if (input.notified) return "Encaminhei seu pedido à equipe. Se quiser, deixe mais detalhes por aqui.";
    if (input.taskRecorded) return "Seu pedido foi registrado para a equipe. Você pode deixar mais detalhes nesta conversa.";
    return "Ainda não consegui confirmar o encaminhamento. Você pode continuar por aqui.";
  }
  const purpose = "Quero te ajudar a encontrar o modelo mais adequado com apoio da equipe, sem indicar uma opção errada.";
  return input.notified ? `${purpose} Já enviei o contexto para o responsável continuar com você. Ainda não tenho confirmação de alternativa ou prazo.`
    : input.taskRecorded ? `${purpose} Deixei seu pedido registrado para atendimento humano no painel, mas não consegui confirmar o aviso por WhatsApp. Não tenho um prazo de retorno confirmado.`
      : `${purpose} Não consegui confirmar o encaminhamento para um vendedor agora. Se quiser, continuamos por aqui procurando outra opção, sem prometer disponibilidade.`;
}

type SelectedCatalogIntent = { kind: "size"; value: string } | { kind: "resume" } | { kind: "defer" } | { kind: "recheck"; priceQuestion: boolean } | { kind: "purchase_link" };

function sizeAndPurchaseLink(text: string) {
  const value = normalize(text).replace(/[,.!?;:]+/g, " ").replace(/\s+/g, " ").trim();
  return value.match(/^(?:entao )?(?:eu )?(?:quero|vou querer|deixa|fico com) (?:(?:ess[ae]|est[ae]|aquel[ae]) (?:mesm[ao] )?)?(?:no |na |o )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?: mesmo)? (?:e )?(?:pode )?(?:me )?(?:manda|envia|passa)r? (?:o )?link(?: de compra| pra comprar| para comprar)?(?: por favor)?$/)?.[1];
}

export function selectedCatalogIntent(text: string): SelectedCatalogIntent | null {
  const correction = normalize(text).replace(/[,.!?;:]+/g, " ").replace(/\s+/g," ").trim();
  const explicit = correction.match(/^(?:prefiro|quero|fico com) (?:[oa] )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg) mesmo qual (?:era|e) (?:o )?(?:valor|preco)$/);
  if (explicit) return {kind:"size",value:explicit[1].toUpperCase()};
  const revised = correction.match(/^(?:pera(?:i| ai) )?(?:eu )?(?:falei errado|corrigindo|na verdade) (?:e )?tamanho (pequeno|medio|grande)(?: letra ([pmg]))?(?: nao quero (?:duas|dois) (?:e )?(?:uma|um) so)?$/);
  if (revised && !text.includes("?") && (!revised[2] || revised[1][0]===revised[2])) return {kind:"size",value:revised[1][0].toUpperCase()};
  const sizeForLink = sizeAndPurchaseLink(text);
  if (sizeForLink) return { kind:"size", value:sizeForLink.toUpperCase() };
  const value = normalize(text).replace(/[,.!?;:]+/g, " ").replace(/\s+/g, " ").trim();
  // A generic "manda o link" can refer to the store or another item. Keep
  // product links tied to a request to buy or to the selected product.
  if (/^(?:sim )?(?:(?:pode|poderia) )?(?:me )?(?:(?:manda[r]?|envia[r]?|passa[r]?) )?(?:me )?(?:o )?link(?: direto)? (?:do produto|do modelo|desse produto|desse modelo|dessa camisa|dessa opcao|de compra|pra comprar|para comprar)(?: para comprar)?(?: por favor)?$/.test(value)
    || /^(?:eu )?(?:quero|vou) (?:comprar|fechar)(?: agora)? (?:pode )?(?:me )?(?:manda[r]?|envia[r]?|passa[r]?) (?:me )?(?:o )?link(?: por favor)?$/.test(value)) {
    return { kind: "purchase_link" };
  }
  // A complete, unambiguous correction still refers to the bound product.
  // The anchored grammar cannot consume a new product, multiple recipients or
  // a size question. A rejected suffix must never override the chosen size.
  const size = value.match(/^(?:(?:na verdade|corrigindo|mudei de ideia) )?(?:(?:eu )?(?:quero|prefiro|uso|visto|vou querer|pode ser|fica|e|seria) )?(?:o )?(?:tamanho (?:(?:certo|correto) (?:e )?)?)?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?: nao (?:o )?(?:tamanho )?(?:pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl))?(?: por favor)?$/);
  if (size && !text.includes("?")) return { kind: "size", value: size[1].toUpperCase() };
  const revision = value.match(/^(?:opa )?(?:e |era )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl) na verdade(?: (?:corrige|troca)(?: pra mim| por favor)?)?$/);
  if (revision && !text.includes("?")) return { kind: "size", value: revision[1].toUpperCase() };
  const corrected = value.match(/^(?:nao )?(?:eu tinha dito|eu disse|corrigindo|na verdade|troca (?:pra|para)|muda (?:pra|para)) (?:o )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?: (?:e )?(?:me )?(?:manda|envia) (?:o )?link)?$/);
  if (corrected && !text.includes("?")) return { kind: "size", value: corrected[1].toUpperCase() };
  if (/^(?:voltei|(?:(?:quero|podemos|vamos) )?(?:continuar|retomar) (?:com )?(?:aquela|essa|esta|a mesma) (?:opcao|camisa|escolha|peca|compra|conversa|negociacao))$/.test(value)) {
    return { kind: "resume" };
  }
  if (/^(?:(?:vou sair e |agora preciso sair e )?(?:volto|falo com voces) (?:mais tarde|depois)|(?:vou|vamos) (?:continuar|ver isso) (?:mais tarde|depois)|vou pensar)$/.test(value)) {
    return { kind: "defer" };
  }
  if (/^(?:(?:eu )?(?:quero|vou|podemos|pode|vamos) (?:comprar|fechar|levar)(?: agora)?|vou levar (?:essa|esse|esta|este)|fechado)$/.test(value)) return { kind: "recheck", priceQuestion: false };
  if (/^(?:quanto (?:fica|custa|sai)|qual (?:e )?o (?:valor|preco))(?: dess[ae])?$/.test(value)) return {kind:"recheck",priceQuestion:true};
  if (/^(?:ainda (?:esta|e|vale) (?:aquele|esse|o mesmo) (?:valor|preco)|(?:continua|ficou) (?:o mesmo|no mesmo) (?:valor|preco))$/.test(value)) {
    return { kind: "recheck", priceQuestion: true };
  }
  return null;
}

export function alternateSizeInquiry(text: string) {
  const value = normalize(text).replace(/[,!?;.]/g," ").replace(/\s+/g," ").trim();
  const hypothetical = value.match(/^(?:e )?se (?:eu )?(?:mudar|trocar) (?:pra|para|pro|para o) (?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl) (?:altera|muda) (?:o )?(?:preco|valor)$/);
  if (hypothetical) return hypothetical[1].toUpperCase();
  return value.match(/^(?:e )?(?:(?:voces? )?(?:tem|teria|temos|ha|existe|esta disponivel) )?(?:ess[ae] |dess[ae] )?(?:tambem )?(?:no |em |o )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)(?: tambem| tem| esta disponivel| ta disponivel)?$/)
    && (text.includes("?") || /\b(?:tem|teria|ha|existe|disponivel)\b/.test(value))
    ? value.match(/\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/)?.[1].toUpperCase() : undefined;
}

export function collarInquiry(text:string) {
  return /^(?:(?:ela|ele|essa|esse|essa camisa|esse modelo) )?(?:e|tem|e de) (?:a )?gola (?:polo|redonda|careca)[?!. ]*$/.test(normalize(text).trim())
    || /^qual (?:e )?(?:a |o tipo de )?gola(?: del[ae])?[?!. ]*$/.test(normalize(text).trim());
}

export function readCollar(catalog: LiveCatalogResult, bound: CommerceConversationContext): CommerceConversationTurn {
  const fallback={...catalogTurnFallback("collar_inquiry","Não consegui confirmar o tipo de gola desse modelo."),
    decision:"respond" as const,nextAction:"aguardar_cliente",context:null};
  const age=Date.now()-Date.parse(catalog.checkedAt);
  const p=catalog.products.find(product=>product.id===bound.productId);
  if(!p || !p.onlineStoreUrl || p.status!=="ACTIVE" || !p.tagsComplete || !p.variantsComplete ||
     catalog.connectionId!==bound.connectionId || !Number.isFinite(age) || age<0 || age>30000 ||
     p.variants.some(v=>v.options.some(o=>/\bgola\b/.test(normalize(o.name)))))return fallback;
  const tags=(p.tags||[]).map(t=>normalize(t).trim());
  const facts=normalize([p.name,p.description,...tags].join(" "));
  const round=tags.some(t=>/^gola (?:redonda|careca)$/.test(t));
  const polo=tags.includes("gola polo");
  if(round===polo || /\b(?:sem gola|nao|exceto|gola v|decote)\b/.test(facts) ||
    (round ? /\bpolo\b/.test(facts) : /\b(?:redonda|careca)\b/.test(facts)))return fallback;
  return {...fallback,checkedAt:catalog.checkedAt,responseText:productDisplayName(p.name)+" tem gola "+(round?"redonda.":"polo.")};
}

export function selectionRecap(text:string, context:CommerceConversationContext|null) {
  if (!context?.productId || context.pendingProducts || !context.productName ||
    !/^(?:(?:me )?resum[ae] (?:o )?(?:meu pedido|minha escolha|o que escolhi)|o que (?:voce )?(?:ja )?sabe sobre (?:o )?meu pedido)(?:,? sem (?:os )?links?)?[?.! ]*$/.test(normalize(text).trim()))return null;
  const title=productDisplayName(context.productName);
  const size=Object.entries(context.selection).find(([k])=>/^(?:size|tamanho|numeracao)$/.test(normalize(k)))?.[1];
  if(!title || title.length>100 || /https?:|www\.|R\$|[\n\r]/i.test(title) || size && !/^[\p{L}\d -]{1,16}$/u.test(size))return null;
  return "A última opção que vimos foi "+title+(size?", tamanho "+size:"")+". Isso ainda não confirma um pedido.";
}

export function productDimensionQuestion(text: string) {
  const value = normalize(text).replace(/[?,.!]+/g," ").replace(/\s+/g," ").trim();
  return value.match(/^(?:e )?(?:(?:qual|sabe|me diz) )?(?:e )?(?:a |o )?(largura|altura|comprimento|profundidade|diametro)(?: (?:dele|dela|desse modelo|dessa opcao))?(?: em (?:cm|centimetros|metros|mm|milimetros))?$/)?.[1];
}

// Only quote an explicit labelled measurement for the selected variant.
// A size code, packaging dimensions and an unlabelled size chart are not measurements.
export function readProductDimension(catalog: LiveCatalogResult, bound: CommerceConversationContext, dimension: string): CommerceConversationTurn {
  const fallback = { ...catalogTurnFallback("dimension_inquiry", "Não consegui confirmar essa medida. A equipe pode conferir antes da compra."),
    decision: "respond" as const, nextAction:"aguardar_cliente", context:null };
  const product = catalog.products.find(p=>p.id===bound.productId);
  const age = Date.now() - Date.parse(catalog.checkedAt);
  if (!product || product.status !== "ACTIVE" || !product.onlineStoreUrl || !product.variantsComplete ||
      catalog.connectionId !== bound.connectionId || !Number.isFinite(age) || age < 0 || age > 30000 ||
      !/^(largura|altura|comprimento|profundidade|diametro)$/.test(dimension)) return fallback;
  const label = dimension === "diametro" ? "diâmetro" : dimension;
  const size = Object.entries(bound.selection).find(([k])=>/^(tamanho|size)$/.test(normalize(k)))?.[1];
  const selected = product.variants.filter(v=>Object.entries(bound.selection).every(([k,s])=>v.options.some(o=>o.name===k && o.value===s)));
  const name = productDisplayName(product.name) + (size ? " (" + size + ")" : "");
  const unavailable = { ...fallback, responseText: "Não encontrei " + (label === "diâmetro" ? "o " : "a ") + label + " desse modelo" + (size ? " no tamanho " + size : "") + ". A equipe pode conferir antes da compra." };
  if (selected.length !== 1 || !product.description || product.description.length >= 1200) return unavailable;
  const rows = product.description.split(/[\n;]|\.(?=\s|$)/).map(line=>normalize(line).trim())
    .filter(line=>line.includes(dimension));
  const matches = rows.map(line=>line.match(/^(?:(?:tamanho )?([a-z0-9]{1,6})\s*[-: ]\s*)?(largura|altura|comprimento|profundidade|diametro)\s*[:=]\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(cm|mm|m)$/))
    .filter(match=>match && match[2] === dimension && (match[1] ? size && match[1] === normalize(size) : product.variants.length === 1));
  const match = matches.length === 1 && rows.length === 1 && matches[0];
  if (!match || Number(match[3].replace(",",".")) <= 0) return unavailable;
  return { ...fallback, checkedAt:catalog.checkedAt, responseText:name + " tem " + match[3].replace(".",",") + " " + match[4] + " de " + label + "." };
}

// An availability question is a read, never a change of interest. Keep every
// non-size option (colour, cut etc.) and do not infer stock from missing rows.
export function checkAlternateSize(catalog: LiveCatalogResult, bound: CommerceConversationContext, size: string, priceInquiry = false): CommerceConversationTurn {
  const product = catalog.products.find(p=>p.id===bound.productId);
  const age = Date.now() - Date.parse(catalog.checkedAt);
  const result = { ...catalogTurnFallback("size_inquiry", "Ainda não consegui confirmar o tamanho " + size + " nesse modelo."),
    checkedAt:catalog.checkedAt, decision:"respond" as const, nextAction:"aguardar_cliente", context:null };
  if (!product || product.status!=="ACTIVE" || !product.variantsComplete || !product.onlineStoreUrl ||
    catalog.connectionId!==bound.connectionId || !Number.isFinite(age) || age < 0 || age > 30000) return result;
  const dimension = /^(?:tamanho|size|numeracao)$/;
  const others = Object.entries(bound.selection).filter(([k])=>!dimension.test(normalize(k)));
  const candidates = product.variants.filter(v=>others.every(([k,s])=>v.options.some(o=>o.name===k && o.value===s)));
  const sizes = candidates.flatMap(v=>{
    const options=v.options.filter(o=>dimension.test(normalize(o.name)));
    return options.length===1 ? [{size:options[0].value.toUpperCase(), availability:v.availability, price:v.price}] : [];
  });
  if (!sizes.length || sizes.length!==candidates.length) return result;
  const matches=sizes.filter(v=>v.size===size);
  const name=productDisplayName(product.name);
  if (priceInquiry && matches.length === 1 && matches[0].availability==="in_stock") {
    const price=matches[0].price;
    if (!price || !/^\d+(?:\.\d{1,2})?$/.test(price) || catalog.currency!=="BRL") return result;
    const amount = Number(price).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
    const active = Object.entries(bound.selection).find(([key])=>dimension.test(normalize(key)))?.[1];
    const prior = sizes.filter(v=>v.size===active?.toUpperCase() && v.availability==="in_stock");
    const same = prior.length===1 && prior[0].price && Number(prior[0].price)===Number(price);
    return {...result,verifiedPrice:true,verifiedInventory:true,responseText:
      name+" no "+size+" custa "+amount+(same?", o mesmo preço do "+active:"")+". Mantive sua escolha anterior."};
  }
  if (matches.length === 1 && matches[0].availability==="in_stock") return { ...result, verifiedInventory:true,
    responseText:"Sim, " + name + " também está disponível no tamanho " + size + "." };
  if (matches.some(v=>v.availability!=="out_of_stock")) return result;
  const available=[...new Set(sizes.filter(v=>v.availability==="in_stock").map(v=>v.size))].slice(0,8);
  return { ...result, verifiedInventory:true, responseText: (matches.length ? name + " está sem estoque no " + size + "."
    : "Não encontrei " + name + " no tamanho " + size + ".") + (available.length ? " Encontrei em " + available.join(", ") + "." : "") };
}

export function applySelectedCatalogSize(context: CommerceConversationContext, value: string, now: string): CommerceConversationContext {
  const sizeDimensions = Object.keys(context.selection).filter(name => /^(tamanho|size)$/.test(normalize(name)));
  if (sizeDimensions.length !== 1 || normalize(context.selection[sizeDimensions[0]]) === normalize(value)) return context;
  return { ...context, updatedAt: now, selection: { ...context.selection, [sizeDimensions[0]]: value }, awaitingAlternative: false, awaitingWebsite: false };
}

export function isCatalogTurn(text: string, context: CommerceConversationContext | null) {
  const value = normalize(text);
  if (isProtectedCommerceTurn(text)) return false;
  // A reply to a pending question is part of that flow regardless of its length.
  if (context?.awaitingTeam) return true;
  if (context?.pendingProducts && menuChoice(value) !== null) return true;
  if (context?.productId && (selectedCatalogIntent(text) || collarInquiry(text) || productDimensionQuestion(text))) return true;
  return Boolean(catalogSocialReply(text)) || wantsStoreWebsite(text)
    || /\b(camisas?|camisetas?|uniformes?|produto|estoque|disponivel|disponibilidade|tamanho|preco|custa|foto|fotos|imagem|imagens|carrinho|link)\b/.test(value)
    || Boolean(context && /\b(foto|fotos|imagem|imagens|carrinho|link|modelos)\b/.test(value))
    || Boolean(context && (/\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl)\b/.test(value) || value.split(/\s+/).length <= 5));
}

export function usableCommerceContext(value: unknown, now = Date.now(), maxAgeMs = 86_400_000): CommerceConversationContext | null {
  if (!value || typeof value !== "object") return null;
  const data = value as CommerceConversationContext;
  const pendingProducts = Array.isArray(data.pendingProducts) && data.pendingProducts.length > 0 && data.pendingProducts.length <= 4
    && data.pendingProducts.every((item) => item && /^gid:\/\/shopify\/Product\/\d+$/.test(item.id) && typeof item.name === "string" && item.name.length <= 300)
    ? data.pendingProducts.map((item) => ({ id: item.id, name: item.name })) : undefined;
  if (typeof data.connectionId !== "string" || (!/^gid:\/\/shopify\/Product\/\d+$/.test(data.productId || "") && !(data.productId === "" && (pendingProducts || data.discovery === true)))
    || typeof data.productName !== "string" || typeof data.updatedAt !== "string"
    || !data.selection || typeof data.selection !== "object" || Array.isArray(data.selection)) return null;
  const age = now - Date.parse(data.updatedAt);
  const shownOptions = Array.isArray(data.shownOptions) && data.shownOptions.length > 0 && data.shownOptions.length <= 4
    && data.shownOptions.every(item => item && /^gid:\/\/shopify\/Product\/\d+$/.test(item.id) && typeof item.name === "string" && item.name.length <= 300)
    ? data.shownOptions.map(({ id, name }) => ({ id, name })) : null;
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  const selection = Object.fromEntries(Object.entries(data.selection).filter(([key, item]) => key.length <= 80 && typeof item === "string" && item.length <= 100));
  return { connectionId: data.connectionId, productId: data.productId, productName: data.productName.slice(0, 300), selection, updatedAt: data.updatedAt,
    ...(pendingProducts ? { pendingProducts } : {}),
    ...(validBrief(data.brief) && pendingProducts?.some(item => item.id === data.recommendedProductId)
      ? { recommendedProductId: data.recommendedProductId } : {}),
    ...(validBrief(data.brief) && pendingProducts?.some(item => item.id === data.lowestPriceId)
      ? { lowestPriceId: data.lowestPriceId } : {}),
    ...(validBrief(data.brief) ? { brief: data.brief } : {}),
    ...(shownOptions && (validBrief(data.brief) || shownOptions.some(p=>p.id===data.productId)) ? { shownOptions } : {}),
    ...(data.discovery === true ? { discovery: true } : {}),
    ...(data.awaitingAlternative === true ? { awaitingAlternative: true } : {}),
    ...(data.awaitingWebsite === true ? { awaitingWebsite: true } : {}),
    ...(data.declinedPurchaseLink === true ? {declinedPurchaseLink:true} : data.awaitingPurchaseLink === true ? { awaitingPurchaseLink: true } : {}),
    ...(pendingProducts && data.awaitingPhotoChoice === true ? { awaitingPhotoChoice:true } : {}),
    ...(data.awaitingTeam === true ? { awaitingTeam: true } : {}),
    ...(data.alternativesOffered === true ? { alternativesOffered: true } : {}),
    ...(typeof data.searchQuery === "string" ? { searchQuery: data.searchQuery.slice(0, 180) } : {}),
    ...(typeof data.candidatesComplete === "boolean" ? { candidatesComplete: data.candidatesComplete } : {}),
    ...(typeof data.requestedText === "string" ? { requestedText: data.requestedText.slice(0, 300) } : {}),
    ...(typeof data.leadId === "string" ? { leadId: data.leadId.slice(0, 180) } : {}),
    ...(typeof data.commercialSelectionId === "string" ? { commercialSelectionId: data.commercialSelectionId.slice(0, 180) } : {}),
    ...(data.selectionEvidence && typeof data.selectionEvidence.messageId === "string"
      && typeof data.selectionEvidence.occurredAt === "string" && data.selectionEvidence.source === "customer_message"
      ? { selectionEvidence: { messageId: data.selectionEvidence.messageId.slice(0, 180), occurredAt: data.selectionEvidence.occurredAt,
          source: "customer_message" as const } } : {}) };
}

// Keep unresolved model references, never stock/price snapshots. Unsupported media
// must not escape to the legacy offer picker and send a different club's product.
export function catalogFollowup(text: string, context: CommerceConversationContext | null): { productId?: string; query?: string; turn?: CommerceConversationTurn } {
  if (!context) return {};
  const value = normalize(text);
  const pending = context.pendingProducts;
  if (pending && /^(?:tamanho\s+)?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl)[!.\s]*$/.test(value)) {
    const requestedText = catalogRequestText(text, { ...context, awaitingTeam: true });
    return { turn: { ...catalogTurnFallback("product_selection", `Certo, vou considerar o tamanho ${value.replace(/^tamanho\s+/, "").toUpperCase()}. Estas são as opções de modelo:\n\n${productMenu(pending)}\n\nQual delas você prefere?`),
      context: { ...context, requestedText, awaitingWebsite: false } } };
  }
  const choice = pending ? menuChoice(value) : null;
  if (choice === "none" && !context.alternativesOffered) return { turn: {
    ...catalogTurnFallback("alternatives_declined", "Certo, descartei essas opções."),
    decision: "respond", nextAction: "aguardar_cliente", context: { connectionId: context.connectionId, updatedAt: context.updatedAt, productId: "", productName: "", selection: {}, discovery: true },
  } };
  if (context.alternativesOffered && (choice === "none" || choice === null && /\b(nenhum|nenhuma)\b|nao (gostei|quero|sao esses)/.test(value))) return {
    turn: catalogRecoveryTurn({ ...catalogTurnFallback("alternatives_declined", ""), context }, "alternatives_declined", context.requestedText || ""),
  };
  if (wantsStoreWebsite(text)) return {};
  if (declinesOnlyLink(text)) return {turn:{...catalogTurnFallback("website_declined","Tudo bem, não vou enviar o link."),
    decision:"respond",nextAction:"aguardar_cliente",context:{...context,awaitingWebsite:false,awaitingPurchaseLink:false,declinedPurchaseLink:true}}};
  if ((context.awaitingWebsite || context.awaitingPurchaseLink) && /^(nao|nao obrigado|nao obrigada)[!.\s]*$/.test(value)) return {
    turn: { ...catalogTurnFallback("website_declined", "Sem problema! Se precisar, continuamos por aqui."), decision: "respond", nextAction: "aguardar_cliente", context: { ...context, awaitingWebsite: false, awaitingPurchaseLink: false } },
  };
  if (requestsSelectedPurchaseLink(text, context)) {
    if (context.productId && !pending) return { productId: context.productId };
    const choices = pending ? `\n\n${productMenu(pending)}` : "";
    return { turn: { ...catalogTurnFallback("purchase_selection", `Qual modelo você quer comprar?${choices}`), context } };
  }
  if (requestsCatalogPhotos(value) || /\b(carrinho|link)\b/.test(value) && !declinesLink(value)) {
    const limitation = /\b(carrinho)\b/.test(value) ? "Ainda não consigo montar o carrinho por aqui." : /\b(link)\b/.test(value) ? "Posso te passar o site da loja para você conferir os modelos." : "Ainda não consigo enviar as fotos dos produtos nesta conversa.";
    return { turn: { ...catalogTurnFallback("unsupported_media", `${limitation} Mas posso continuar te ajudando a escolher. 😊${pending ? `\n\n${productMenu(pending)}` : ""}\n\nQuer que eu te passe o site da loja para ver as fotos e os modelos?`), context: { ...context, awaitingWebsite: true } } };
  }
  if (/\b(outro|outros|outra|outras|alternativa|alternativas)\b/.test(value)
    && !/\b(camisa|camiseta)\b/.test(value)) return { turn: { ...catalogTurnFallback("alternative_required", "Claro! Vamos procurar outra opção. 😊\n\nQual outro time ou modelo você gostaria de ver?"), context: { ...context, awaitingWebsite: false } } };
  if (context.awaitingAlternative && /^(sim|quero|pode)[!.\s]*$/.test(value)) return { turn: {
    ...catalogTurnFallback("alternative_required", "Claro! Qual outro time ou modelo você gostaria de ver? Se preferir navegar pela loja, é só pedir o site."), context,
  } };
  if (context.productId && !pending) {
    const intent = selectedCatalogIntent(text);
    if (intent?.kind === "size" || intent?.kind === "resume" || intent?.kind === "recheck") return { productId: context.productId };
    if (intent?.kind === "defer") return { turn: {
      ...catalogTurnFallback("selection_deferred", "Claro, quando voltar a gente continua de onde parou."),
      decision: "respond", nextAction: "aguardar_cliente", context: { ...context, awaitingWebsite: false },
    } };
  }
  if (!pending) return {};
  if (choice === "compare") return { turn: {
    ...catalogTurnFallback("product_selection", "Estas são as opções que encontrei:\n\n" + productMenu(pending)),
    decision: "respond", context, needsInterpretation: true,
  } };
  if (choice === "ambiguous") return { turn: {
    ...catalogTurnFallback("product_selection", "Ainda não selecionei um modelo."), context, needsInterpretation: true,
  } };
  const ordinalIndex = typeof choice === "number" ? choice : -1;
  const exact = pending.find((item) => normalize(item.name) === value);
  const hints = normalize(catalogSearchPhrase(text)).split(/\s+/).filter((word) => word && !["camisa", "camiseta", "modelo"].includes(word));
  const hinted = hints.length ? pending.filter((item) => hints.every((word) => normalize(item.name).includes(word))) : [];
  const selected = exact || (ordinalIndex >= 0 ? pending[ordinalIndex] : undefined) || (context.candidatesComplete !== false && hinted.length === 1 ? hinted[0] : undefined);
  if (selected) return { productId: selected.id };
  // An explicit new product must never inherit the previous club or season.
  if (/\b(camisa|camiseta)\b/.test(value)) return {};
  if (context.searchQuery && /\b(manga|longa|curta|masculin[oa]|feminin[oa]|infantil|titular|reserva|torcedor|jogador)\b|\d{2}[/\\]\d{2}/.test(value)) {
    let base = context.searchQuery.split(/\s+/);
    const groups = [/^(manga|longa|curta)$/, /^(masculin[oa]|feminin[oa]|infantil)$/, /^(titular|reserva)$/, /^(torcedor|jogador)$/, /^\d{2,4}[-/]\d{2,4}$/];
    const refinement = catalogSearchPhrase(text).split(/\s+/);
    for (const group of groups) if (refinement.some((word) => group.test(normalize(word)))) base = base.filter((word) => !group.test(normalize(word)));
    return { query: [...new Set([...base, ...refinement])].join(" ") };
  }
  // A new explicit product query can be searched; generic follow-ups cannot.
  const unfamiliarTopic = hints.some((hint) => hint.length >= 3 && !["sei", "ok", "isso", "qualquer"].includes(hint) && !pending.some((item) => normalize(item.name).includes(hint)));
  return { turn: { ...catalogTurnFallback("product_selection", `Sem problema! Estas são as opções que encontrei — ainda preciso conferir o tamanho no modelo que você escolher:\n\n${productMenu(pending)}\n\nQual deles você prefere? Pode me dizer o número.`), needsInterpretation: unfamiliarTopic, context: { ...context, awaitingWebsite: false } } };
}

// Bind only the option the customer actually picked. Dates, quantities and
// comparisons also contain numbers, but must never change the selected item.
// Resolve only an explicit choice from the actual menu. A date, a quantity,
// two choices, a refusal or a new subject must not silently select a variant.
export function displayedChoice(text:string, context?:CommerceConversationContext|null) {
  const options=context?.pendingProducts || context?.shownOptions;
  if (!options?.length || !context || (!context.pendingProducts && !options.some(p=>p.id===context.productId))) return null;
  const value=normalize(text).replace(/[,.!]+$/g,"").replace(/,\s*/g," ").replace(/\s+/g," ").trim();
  const pick=value.match(/^(?:agora )?(?:(?:eu )?(?:quero|prefiro|gostei d[ao]|fico com|vou querer) )?(?:[ao] )?(?:(?:modelo|opcao|numero) )?(primeir[ao]|segund[ao]|terceir[ao]|quart[ao]|[1-4])(?: (?:opcao|modelo))?(?: (?:no |na )?(?:tamanho )?(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl|[2-4]gg))?(?: por favor)?$/);
  if (!pick || (!context.pendingProducts && !pick[2] && /^\d$/.test(pick[1]))) return null;
  const index=menuChoice(pick[1]);
  if (typeof index!=="number" || !options[index])return null;
  return {id:options[index].id,size:pick[2]?.toUpperCase()};
}

export function menuChoice(text: string): number | "none" | "compare" | "ambiguous" | null {
  text = normalize(text);
  if (/\bqual dess[ae]s\b|\bqual (?:voce |vc )?(?:indica|sugere)\b/.test(text)) return "compare";
  if (/\bnenhum[ao] (?:dess|d)[ae]s\b/.test(text)) return "none";
  if (/\b(?:compar\w*|diferenca\w*|qual (?:del[ae]s|e melhor|(?:voce |vc )?(?:pegaria|indicaria|recomenda))|amb[ao]s|de cada)\b/.test(text)) return "compare";
  if(/\buniforme\s+\d+\b/.test(text))return null;
  const positions = ["primeir", "segund", "terceir", "quart"];
  const chosen = new Set<number>();
  let mentioned = false;
  for (const match of text.matchAll(/\b(?:primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|[1-4])\b/g)) {
    mentioned = true;
    const before = text.slice(0, match.index), after = text.slice(match.index! + match[0].length);
    if (/\b(?:ate|entrega|na|para|pra|dia|em|as|por|r\$)\s*$/.test(before) && /^(?:segunda|quarta|\d)$/.test(match[0])
      || /^-feira\b/.test(after) || /^\s+nao\b/.test(after) || /^(?:segunda|quarta)$/.test(match[0]) && /^\s+(?:as |de manha|a tarde|\d)/.test(after)
      || /\b(?:nao(?: quero| gostei| era| e)?|menos|exceto)(?: d?[ao])?\s*$/.test(before)) continue;
    if (/^\d$/.test(match[0]) && (/^\s*(?:[\/:.]\d|unid\w*|pecas?|camisas?|d[aeo]s?|vezes|dias?|x\b|reais)\b/.test(after)
      || /[\d/:.-]$/.test(before) || /^\s*(?:,|\.)\d/.test(after))) continue;
    chosen.add(/^\d$/.test(match[0]) ? Number(match[0]) - 1 : positions.indexOf(match[0].slice(0,-1)));
  }
  if (chosen.size === 1) return [...chosen][0];
  return chosen.size > 1 ? "compare" : mentioned ? "ambiguous" : null;
}

export function declinesOnlyLink(text:string) {
  return /^(?:nao (?:quero|preciso d[eo]|manda|mande|me envie|precisa mandar) (?:o )?link|sem (?:o )?link|dispenso o link|link nao)(?: por (?:favor|enquanto)| obrigad[oa])?$/.test(
    normalize(text).replace(/[,.!]+/g," ").replace(/\s+/g," ").trim());
}

export function availableDisplayedModels(shown:readonly {id:string;name:string}[], products:readonly LiveCatalogProduct[], currentId:string, size:string) {
  if (!shown.some(p=>p.id===currentId)) return [];
  return shown.flatMap((item,i)=>{
    const current=products.find(p=>p.id===item.id && p.id!==currentId && p.name===item.name);
    if (!current || !confirmedModelSizes(current).some(s=>normalize(s)===normalize(size)))return [];
    return [{position:i+1,name:current.name}];
  });
}

export function declinesLink(text: string) {
  return /\b(?:nao(?: quero| precisa| mande| manda| me envie)?|sem|dispenso)\s+(?:o\s+)?link\b|\blink nao\b/.test(normalize(text));
}

export function requestsCatalogPhotos(text: string) {
  if (declinesCatalogPhotos(text)) return false;
  const value = normalize(text);
  return value.split(/[,;.!?]|\bmas\b/).some(part => {
    const media = part.match(/\b(?:fotos?|imagens?|imagem)\b/);
    if (!media) return false;
    const before = part.slice(0, media.index), after = part.slice(media.index! + media[0].length);
    if (/\b(?:esquece|esqueca|deixa pra la)(?: as?)?\s*$/.test(before)) return false;
    if (/^\s*(?:nao\b|(?:que .{0,32})?(?:esta |ta |veio )?errad[ao]|que (?:voce|vc) (?:mandou|enviou))/.test(after)) return false;
    if (/\b(?:nao (?:quero|preciso|precisa|mande|manda|me envie|envie|envia)|sem|dispenso)(?: (?:de|das?|mais|as?|uma|outras?|me|mandar|enviar|receber|ver))*\s*$/.test(before)) return false;
    if (/\b(?:da|dessa|na|nessa|pela|aquela da)\s*$/.test(before) && !/\b(?:manda|envia|mostra)\b/.test(before)) return false;
    return true;
  });
}

function optionsFromText(product: LiveCatalogProduct, text: string, previous: Record<string, string>) {
  const incoming = ` ${normalize(text).replace(/[^a-z0-9/-]+/g, " ")} `;
  const result = { ...previous };
  const names = new Set(product.variants.flatMap((variant) => variant.options.map((option) => option.name)));
  for (const name of names) {
    const values = [...new Set(product.variants.flatMap((variant) => variant.options.filter((option) => option.name === name).map((option) => option.value)))];
    const matches = values.filter((value) => incoming.includes(` ${normalize(value)} `));
    if (matches.length === 1) result[name] = matches[0];
    else if (matches.length > 1) delete result[name];
  }
  return result;
}

export function catalogTurnFallback(status: string, responseText: string): CommerceConversationTurn {
  return { status, decision: "ask_more", reason: `shopify_live_${status}`, confidence: 0.99,
    nextAction: "consultar_produto", ledBy: "fallback", responseText, checkedAt: null,
    verifiedPrice: false, verifiedInventory: false, context: null, variantId: null };
}

export function resolveStoreWebsite(catalog: LiveCatalogResult, previous: CommerceConversationContext | null, now = Date.now()): CommerceConversationTurn {
  const age = now - Date.parse(catalog.checkedAt);
  let storeUrl: string | null = null;
  try {
    const url = new URL(catalog.storeUrl || "");
    if (url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".") && !/^[\d.]+$/.test(url.hostname)) storeUrl = `${url.origin}/`;
  } catch { /* No made-up website if the authenticated shop did not return it. */ }
  if (!storeUrl || !Number.isFinite(age) || age < 0 || age > 30_000) return catalogTurnFallback("website_unavailable", "Não consegui confirmar o endereço da loja agora. Posso continuar te ajudando a procurar um modelo por aqui?");
  return { ...catalogTurnFallback("store_website", `Claro! 😊 Você pode ver as fotos e os modelos no site da loja:\n\n${storeUrl}\n\nSe gostar de algum, me diga o nome e o tamanho que eu confiro o estoque para você.`),
    decision: "respond", verifiedUrls: [storeUrl], checkedAt: catalog.checkedAt,
    context: previous ? { ...previous, awaitingWebsite: false } : null };
}

export function resolveCatalogConversation(input: {
  catalog: LiveCatalogResult; inboundText: string; previous?: CommerceConversationContext | null; now?: number;
  purchaseLinkRequested?: boolean;
  requestedSize?: string | null;
}): CommerceConversationTurn {
  const { catalog, inboundText } = input;
  const age = (input.now ?? Date.now()) - Date.parse(catalog.checkedAt);
  if (!Number.isFinite(age) || age < 0 || age > 30_000) return catalogTurnFallback("stale", "Não consegui confirmar o estoque atualizado agora. Posso pedir à equipe para verificar?");
  if (!catalog.productsComplete || catalog.products.length !== 1) {
    const names = productMenu(catalog.products.slice(0, 4));
    const turn = catalogTurnFallback("product_selection", names
      ? "Encontrei estas opções na loja.\n\n" + names + "\n\nQual você prefere? Pode responder com o número."
      : "Não encontrei esse modelo na consulta de agora — ele pode estar com outro nome no site.\n\nQuer procurar outro modelo ou prefere ver as opções no site?");
    turn.checkedAt = catalog.checkedAt;
    if (catalog.products.length > 0) turn.context = { connectionId: catalog.connectionId, productId: "", productName: "", selection: {}, updatedAt: catalog.checkedAt,
      pendingProducts: catalog.products.slice(0, 4).map((product) => ({ id: product.id, name: product.name.slice(0, 300) })), requestedText: inboundText.slice(0, 300), candidatesComplete: catalog.productsComplete && catalog.products.length <= 4 };
    else if (!catalog.products.length) turn.context = { connectionId: catalog.connectionId, productId: "", productName: "", selection: {}, updatedAt: catalog.checkedAt,
      discovery: true, awaitingAlternative: true, requestedText: inboundText.slice(0, 300) };
    return turn;
  }
  const product = catalog.products[0];
  const sameProduct = input.previous?.productId === product.id && input.previous.connectionId === catalog.connectionId;
  if (input.purchaseLinkRequested && !sameProduct) {
    return catalogTurnFallback("purchase_selection", "Preciso confirmar o modelo e o tamanho antes de indicar o link. Qual opção você quer comprar?");
  }
  const previousSelection = sameProduct ? input.previous!.selection : {};
  const selection = input.purchaseLinkRequested ? { ...previousSelection } : optionsFromText(product, inboundText, previousSelection);
  if (input.requestedSize) {
    const sizeNames = [...new Set(product.variants.flatMap(item => item.options.filter(option => /^(tamanho|size|numeracao)$/.test(normalize(option.name))).map(option => option.name)))];
    if (sizeNames.length === 1) selection[sizeNames[0]] = input.requestedSize;
  }
  const sameSelection = sameProduct && Object.entries(selection).every(([name, value]) => input.previous?.selection[name] === value)
    && Object.keys(selection).length === Object.keys(input.previous?.selection || {}).length;
  const context: CommerceConversationContext = { connectionId: catalog.connectionId, productId: product.id, productName: product.name, selection, updatedAt: catalog.checkedAt,
    ...(sameSelection && input.previous?.selectionEvidence ? { selectionEvidence: input.previous.selectionEvidence } : {}) };
  const base = { ...catalogTurnFallback("selection", ""), checkedAt: catalog.checkedAt, context, productDescription: product.description };
  if (product.status !== "ACTIVE" || !product.onlineStoreUrl) return { ...base, status: "unpublished", responseText: "Esse produto não está confirmado como publicado na loja online. Posso pedir à equipe para verificar?" };
  if (!product.variantsComplete) return { ...base, status: "incomplete", responseText: "Não consegui verificar todas as opções desse modelo. Posso pedir à equipe para conferir o tamanho que você procura?" };
  const match = selectLiveCatalogVariant(product, selection);
  const requestedSizeToken = normalize(inboundText).match(/\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/)?.[1];
  if (requestedSizeToken && !product.variants.some((item) => item.options.some((option) => /tamanho|size/i.test(option.name)))) return {
    ...base, status: "unknown", responseText: "Esse modelo não informa os tamanhos de forma suficiente para eu confirmar a opção que você pediu. Um vendedor pode verificar as medidas e ajudar na escolha.",
  };
  const variant = product.variants.length === 1 && product.variants[0].options.every((option) => normalize(option.value) === "default title")
    ? product.variants[0] : match.variant;
  if (!variant) {
    const optionNames = [...new Set(product.variants.flatMap((item) => item.options.filter((option) => !selection[option.name]).map((option) => option.name)))];
    const nextOption = optionNames[0];
    const options = nextOption ? `${nextOption}: ${[...new Set(product.variants.flatMap((item) => item.options.filter((option) => option.name === nextOption).map((option) => option.value)))].slice(0, 12).join(", ")}` : "";
    const requestedSize = normalize(inboundText).match(/\b(pp|p|m|g|gg|xg|xgg|s|l|xl|xxl|[2-4]xl)\b/)?.[1];
    const sizeMismatch = requestedSize && !product.variants.some((item) => item.options.some((option) => /tamanho|size/i.test(option.name) && normalize(option.value) === requestedSize));
    return { ...base, status: match.status, responseText: match.status === "not_found"
      ? `Não encontrei essa combinação de opções em ${productDisplayName(product.name)}.\n\nVocê prefere conferir outra opção desse modelo ou procurar outro?`
      : `Encontrei este modelo: ${productDisplayName(product.name)}.\n\n${sizeMismatch ? `Você pediu ${requestedSize!.toUpperCase()}. A loja mostra esse modelo em outra numeração; confira as opções abaixo.\n` : ""}${options}${options ? "\n\n" : ""}${nextOption ? `Qual ${normalize(nextOption)} você prefere?` : "Qual opção você quer conferir?"}` };
  }
  const label = `${productDisplayName(product.name)}${variant.title && variant.title !== "Default Title" ? ` — ${variant.title}` : ""}`;
  if (variant.availability === "unknown" || variant.availability === "backorder_possible") return { ...base, variantId: variant.id, status: variant.availability,
    responseText: variant.availability === "backorder_possible"
      ? `${label}: a loja permite venda sem estoque, mas não consigo confirmar pronta entrega. Posso pedir à equipe para conferir?`
      : `${label}: não consegui confirmar estoque disponível. Posso pedir à equipe para verificar?` };
  let price = "";
  if (variant.price && /^[A-Z]{3}$/.test(catalog.currency)) {
    price = new Intl.NumberFormat("pt-BR", { style: "currency", currency: catalog.currency }).format(Number(variant.price));
  }
  const sizeOption = variant.options.find((option) => /^(?:tamanho|size|numeracao)$/.test(normalize(option.name)));
  const alternateSizes = variant.availability === "out_of_stock" && sizeOption
    ? [...new Set(product.variants.flatMap((candidate) => {
      if (candidate.id === variant.id || candidate.availability !== "in_stock" || candidate.options.length !== variant.options.length) return [];
      const candidateOptions = Object.fromEntries(candidate.options.map(({ name, value }) => [normalize(name), value]));
      const size = candidateOptions[normalize(sizeOption.name)];
      const matchesOtherOptions = variant.options.every(({ name, value }) => name === sizeOption.name
        || normalize(candidateOptions[normalize(name)] || "") === normalize(value));
      return size && normalize(size) !== normalize(sizeOption.value) && matchesOtherOptions ? [size] : [];
    }))].slice(0, 8)
    : [];
  const intent = selectedCatalogIntent(inboundText);
  const confirmsPrice = price && intent?.kind === "recheck" && intent.priceQuestion;
  if (input.purchaseLinkRequested && variant.availability === "in_stock") {
    const url = price && shopifyVariantProductUrl(product.onlineStoreUrl, variant.id);
    return { ...base, status: "in_stock", decision: "respond", reason: url ? "shopify_live_purchase_link" : "shopify_live_purchase_link_unavailable",
      nextAction: url ? "aguardar_cliente" : base.nextAction,
      variantId: variant.id, verifiedInventory: true, verifiedPrice: Boolean(price),
      ...(url ? { verifiedUrls: [url] } : {}),
      responseText: url
        ? `${label} · ${price}\n${url}\nConfira o total e a disponibilidade antes de concluir.`
        : "Encontrei a opção escolhida. Ainda preciso confirmar o preço ou o endereço da página. Posso pedir à equipe para conferir?" };
  }
  const canOfferPurchaseLink = Boolean(price && shopifyVariantProductUrl(product.onlineStoreUrl, variant.id));
  const availableResponse = confirmsPrice
    ? `Conferi agora na loja. O preço atual de ${label} é ${price}.`
    : `${label} está disponível${price ? ` por ${price}` : ""}. A disponibilidade pode mudar até a finalização.\n\n${canOfferPurchaseLink ? "Quer o link para comprar?" : "Posso pedir à equipe para confirmar o preço e ajudar a concluir?"}`;
  return { ...base, status: variant.availability, decision: "respond", reason: `shopify_live_${variant.availability}`,
    ...(alternateSizes.length ? { alternateSizes } : {}),
    variantId: variant.id, verifiedInventory: true, verifiedPrice: Boolean(price),
    responseText: variant.availability === "in_stock" ? availableResponse
      : `Conferi agora: ${label} está sem estoque para venda online neste momento.\n\n${alternateSizes.length
        ? `No mesmo modelo, encontrei estes tamanhos disponíveis: ${alternateSizes.join(", ")}. Algum serve para você? Se preferir, posso procurar outro modelo.`
        : "Você gostaria de procurar outro modelo ou prefere ver as opções no site?"}`,
    context: variant.availability === "out_of_stock" ? { ...context, awaitingAlternative: true } : { ...context, awaitingPurchaseLink: canOfferPurchaseLink && !confirmsPrice } };
}
