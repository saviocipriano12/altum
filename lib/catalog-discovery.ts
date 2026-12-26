import { extractObservedBuyerBudget } from "./server/crm/conversation-facts";
import type { LiveCatalogResult } from "./shopify-live-catalog";
import type { CommerceConversationContext, CommerceConversationTurn } from "./shopify-conversation-catalog";

// Only buyer constraints and the order shown survive. Always refresh store facts.
export type ShoppingBrief = { size: string; ceilingCents: number | null; avoidPolo: boolean; units: number; deliveryPending: boolean };
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function validBrief(b: ShoppingBrief | undefined): b is ShoppingBrief {
  return !!b && typeof b.size === "string" && /^(?:[2-4]gg|[2-4]xl|xgg|xxl|gg|xg|xl|pp|p|m|g|s|l)$/i.test(b.size)
    && (b.ceilingCents === null || Number.isSafeInteger(b.ceilingCents) && b.ceilingCents > 0)
    && typeof b.avoidPolo === "boolean" && typeof b.deliveryPending === "boolean"
    && Number.isInteger(b.units) && b.units > 0 && b.units <= 99;
}
export function buyerCeiling(text: string) {
  if (/\b(?:limite|orcamento|teto)\b/.test(fold(text))) {
    const stated = extractObservedBuyerBudget(text);
    if (stated === "") return null;
    if (stated && /^\d{1,6} reais$/.test(stated)) return parseInt(stated,10)*100;
  }
  const cash = fold(text).match(/\btenho (?:so |apenas )?(?:r\$\s*)?([1-9]\d{1,5})(?:,(\d{2}))?\s*reais\b/);
  if (cash) return Number(cash[1]) * 100 + Number(cash[2] || 0);
  const m = fold(text).match(/\b(?:ate|no maximo|limite (?:de|e)|orcamento (?:de|e))\s*(?:r\$\s*)?([1-9]\d{1,5})(?:,(\d{2}))?(?![.,]\d|\d)(?!\s*(?:dias?|horas?|h\b|mil\b|unidades?|vezes|anos?|meses|%|\/))/);
  return m ? Number(m[1]) * 100 + Number(m[2] || 0) : null;
}
export function requestedUnits(text: string) {
  const count = fold(text).match(/\b(\d{1,2}|uma?|dois|duas)\s+(?:unidades?|pecas?|camisas?|d[ao] (?:primeir|segund|terceir|quart)[oa]|so\b)/)?.[1];
  return !count ? null : /^um/.test(count) ? 1 : /^(dois|duas)$/.test(count) ? 2 : Number(count) || null;
}
const avoidsPolo = (text: string) => /\b(?:sem|exceto|nao quero|menos|nao (?:curte|curto|gosta|gosto)(?: de)?) (?:gola )?polo\b/.test(fold(text));
export function hasShoppingConstraints(text: string) {
  return buyerCeiling(text) !== null && (avoidsPolo(text) || /\b(?:presente|opcoes|o que tem|me ajuda a escolher)\b/.test(fold(text)))
    && !/\b(?:nao (?:quero|precisa|procure|busque|mostre)|cancel\w*|ja comprei|nao me)\b/.test(fold(text).replace(/nao quero (?:gola )?polo/g, ""));
}
// Only positive product terms can be title anchors. A price or an excluded
// feature may be echoed verbatim by a model and still be a bad search.
export function shoppingTitle(query: string | null, text: string) {
  const ceiling = buyerCeiling(text);
  return query?.split(/\s+/).filter(word => {
    const term = fold(word);
    if (/^(?:medi[oa]|pequen[oa]|grande)$/.test(term) && fold(text).includes("tamanho "+term)) return false;
    if (avoidsPolo(text) && /^(?:gola|polo)$/.test(term)) return false;
    if (/^\d+$/.test(term) && ceiling && Number(term) === Math.floor(ceiling / 100)) return false;
    return !/^(?:ate|sem|reais|tamanho|usa|veste|ele|ela|pra|pro|para|meu|minha|pai|mae|presente|nao|curte|gosta|de|so|tenho|[2-4]gg|[2-4]xl|xgg|xxl|gg|xg|xl|pp|p|m|g|s|l)$/.test(term);
  }).join(" ") || null;
}
export function acceptsRecommendation(text: string) {
  const value = fold(text);
  return /^(?:ok[, ]+|entao[, ]+)?(?:vou (?:ness[ae]|com [ao])|quero [ao]|fico com [ao]) que (?:voce |vc )?(?:recomendou|indicou|sugeriu)\b/.test(value.trim())
    && !/\b(?:mas|exceto|ou|talvez|nao|outr[ao]|primeir[ao]|segund[ao])\b|\?/.test(value);
}
export function hasDiscoveryRequest(text: string) {
  const value = fold(text);
  return /\b(?:me (?:ajud\w* a escolher|mostr\w*|indic\w*|recomend\w*)|(?:quero|posso|gostaria de) ver (?:as |outras |algumas )?opcoes|o que (?:voce |vc )?(?:sugere|recomenda))\b/.test(value)
    || (buyerCeiling(text) !== null && /\b(?:presente|pra|pro|para|ele usa|ela usa|modelo|opcoes|camisas?)\b/.test(value));
}
// When the customer asks for help, lack of a SKU is not a failed lookup.
export function giftDiscoveryQuestion(text:string,knownBudget?: unknown) {
  const request = fold(text);
  if (!/\bpresente\b/.test(request) || !/\b(?:ajuda|escolher|sugestao|indicacao|quero|queria|preciso|procuro|busco|gostaria)\b/.test(request)
    || /\b(?:nao quero|sem interesse|cancelar|trocar|devolver|comprei|pedido|vale[- ]presente|cartao[- ]presente)\b/.test(request)) return null;
  const textOnly = /\b(?:so texto|somente (?:por )?texto|sem audio|nao (?:manda|mande) audio)\b/.test(request);
  const greeting = textOnly ? "Claro, seguimos por texto. " : "Claro! ";
  const hasBudget = knownBudget || buyerCeiling(text) || /(?:r\$\s*\d|\d[\d,.]*\s*reais\b)/.test(request);
  return greeting + (hasBudget ? "Que tipo de presente você tem em mente?" : "Quanto você quer gastar no presente?");
}
export function namedMenuPrice(text:string) {
  return fold(text).trim().match(/^(?:gostei d[ao]|prefiro [ao]|quero [ao]) (.{2,65}?)[,. ]+(?:quanto (?:el[ae] )?custa|qual (?:e )?o (?:preco|valor))(?: mesmo)?[?.! ]*$/)?.[1];
}
export function isCoolingComparison(inboundText: string) {
  const question=fold(inboundText);
  if (/\b(?:calor|tecido respiravel)\b/.test(question) && /\bqual (?:delas |dessas )?(?:voce |vc )?(?:indica|indicaria|recomenda|sugere)[?.! ]*$/.test(question)
    && !/\b(?:nao|exceto|sem|menos|evitar|outra)\b/.test(question)) return true;
  return /^(?:e )?(?:(?:pra|para) (?:usar )?no calor,? )?qual (?:dessas |delas )?(?:(?:voce|vc) (?:pegaria|indicaria|recomenda)|e melhor)(?: (?:pro|para o|no) calor)?[?.! ]*$/.test(
      fold(inboundText).trim()) && /\bcalor\b/i.test(inboundText);
}
// A price comparison is not authorization to choose. Only a direct,
// unqualified choice can bind the current minimum to a product.
export function priceReference(text: string): "compare" | "choose" | null {
  const value = fold(text).replace(/[,;.!?]+/g, " ").replace(/\s+/g, " ").trim();
  if (!/\b(?:mais barat[ao]|mais em conta|menor (?:preco|valor)|custa menos)\b/.test(value)) return null;
  if (/^(?:e )?(?:qual|quanto|compara|quero saber)\b/.test(value)) return "compare";
  if (/^(?:(?:eu )?(?:quero|prefiro|vou (?:de|com)|fico com|fecho com|pode ser|escolho) |(?:me )?(?:passa|manda|envia) (?:o )?link d)[ao] (?:mais (?:barat[ao]|em conta)|de menor (?:preco|valor))(?: (?:pode )?(?:me )?(?:manda|envia|passa)r? (?:o )?link(?: del[ae]| de compra)?)?(?: por favor)?$/.test(value)) return "choose";
  return null;
}
export function isMenuReference(text: string) {
  if (priceReference(text) || /^(?:e )?qual (?:e )?a diferenca (?:entre|d[ao]) /.test(fold(text))) return true;
  return isCoolingComparison(text) || acceptsRecommendation(text) || /\b(?:primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|dess[ae]s|del[ae]s|qual (?:voce |vc )?(?:pegaria|indicaria|recomenda))\b/.test(fold(text))
    || /^(?:a |o |opcao |numero )?[1-4][!. ]*$/.test(fold(text).trim());
}
export function newRecipient(text: string) {
  return /\b(?:agora (?:e |quero )?(?:pra|pro|para)|outra pessoa|outro presente|outra compra|outro cliente)\b/.test(fold(text));
}
export function itemCents(price: string | null) {
  if (!price || !/^\d{1,8}(?:\.\d{1,2})?$/.test(price)) return null;
  const [whole, fraction = ""] = price.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0")) || null;
}

export function guidedOptions(catalog: LiveCatalogResult, text: string, size?: string | null, previous?: CommerceConversationContext | null): CommerceConversationTurn | null {
  const compare = Boolean(previous?.brief && previous.pendingProducts);
  const age = Date.now() - Date.parse(catalog.checkedAt);
  if (!Number.isFinite(age) || age < 0 || age > 30000 || catalog.currency !== "BRL") return null;
  const brief = compare ? previous!.brief! : {
    size: size?.toUpperCase() || "", ceilingCents: buyerCeiling(text), units: 1,
    avoidPolo: avoidsPolo(text), deliveryPending: false,
  };
  if (!validBrief(brief) || !compare && !brief.ceilingCents && !brief.avoidPolo && catalog.products.length < 2) return null;
  const items = catalog.products.flatMap(product => {
    if (!product.variantsComplete || product.status !== "ACTIVE" || !product.onlineStoreUrl) return [];
    const variants = product.variants.filter(v => v.options.some(o =>
      /^(tamanho|size|numeracao)$/.test(fold(o.name)) && o.value.toUpperCase() === brief.size));
    if (variants.length !== 1 || variants[0].availability !== "in_stock") return [];
    const cents = itemCents(variants[0].price);
    if (!cents || brief.ceilingCents && cents * brief.units > brief.ceilingCents) return [];
    const facts = fold([product.name, product.description, ...(product.tagsComplete ? product.tags || [] : [])].join(" "));
    const round = /\bgola (?:redonda|careca)\b/.test(facts) && !/\b(?:polo|nao|sem gola)\b/.test(facts);
    if (brief.avoidPolo && !round) return [];
    const cool = !/\b(?:nao|sem|pouco|menos)\b/.test(facts) &&
      (/\brespiravel\b/.test(facts) ? "tecido respirável" : /\btecido ventilado\b/.test(facts) ? "tecido ventilado" :
        /\bindicad[oa] para (?:o )?calor\b/.test(facts) ? "uso indicado para o calor" : null);
    return [{ id: product.id, name: product.name.slice(0, 200), cents, round, cool }];
  });
  const shown = compare ? previous!.pendingProducts!.flatMap(option => items.filter(item => item.id === option.id))
    : items.sort((a, b) => a.cents - b.cents).slice(0, 4);
  const verified = !!shown.length && (!compare || shown.length === previous!.pendingProducts!.length);
  const context: CommerceConversationContext = { connectionId: catalog.connectionId, updatedAt: catalog.checkedAt,
    discovery: true, productId: "", productName: "", selection: {}, brief,
    requestedText: (compare ? previous?.requestedText || text : text).slice(0, 300),
    ...(verified ? { pendingProducts: shown.map(({ id, name }) => ({ id, name })), candidatesComplete: catalog.productsComplete && items.length === shown.length } : {}) };
  const result = { decision: "respond", nextAction: "aguardar_cliente", ledBy: "fallback", confidence: 0.99,
    status: "guided_options", reason: "shopify_live_guided_options", checkedAt: catalog.checkedAt, context,
    verifiedPrice: verified, verifiedInventory: verified, variantId: null } as const;
  if (!verified) return { ...result, responseText: "Não consegui confirmar todas as condições nas opções que consultei." +
    (brief.avoidPolo ? " Preciso de uma identificação clara da gola no cadastro." : "") + " Quer que um vendedor confira?" };
  if (compare && /\bdiferenca\b/.test(fold(text))) {
    const pair = shown.filter(item=>fold(text).includes(fold(item.name)));
    if (pair.length===2) {
      const [first,second]=pair.sort((a,b)=>a.cents-b.cents);
      return {...result,responseText:pair.map(i=>i.name+" custa "+money(i.cents)+(i.cool?" e tem "+i.cool:"")).join(". ")+
        (first.cents===second.cents?". O preço é igual.":". A diferença é de "+money(second.cents-first.cents)+" antes do frete.")};
    }
  }
  if (compare && priceReference(text)) {
    const sorted = [...shown].sort((a, b) => a.cents - b.cents);
    const [first, second] = sorted;
    if (!second) return { ...result, responseText: "Só consegui comparar uma opção. " + first.name + " custa " + money(first.cents) + " antes do frete." };
    if (first.cents === second.cents) return { ...result, responseText:
      sorted.filter(i => i.cents === first.cents).map(i => i.name).join(" e ") + " têm o mesmo preço de " + money(first.cents) + " antes do frete. Qual você prefere?" };
    context.lowestPriceId = first.id;
    const changed = previous?.lowestPriceId && previous.lowestPriceId !== first.id;
    return { ...result, responseText: (changed ? "Os preços mudaram. " : "") + first.name + " é a mais barata no " + brief.size +
      ". Custa " + money(first.cents) + " antes do frete, " + money(second.cents - first.cents) + " a menos que " + second.name + "." +
      (changed ? " Quer seguir com " + first.name + "?" : "") };
  }
  if (compare && /\b(?:calor|fresc[oa]|quente|respiravel)\b/.test(fold(text))) {
    const supported = shown.filter(i => i.cool).sort((a, b) => a.cents - b.cents);
    if (supported.length) context.recommendedProductId = supported[0].id;
    return { ...result, responseText: supported.length
      ? "Para o calor, eu escolheria " + supported[0].name + ". " +
        (supported[0].cool === "tecido respirável" ? "O tecido é respirável" : "A loja informa " + supported[0].cool) + "." +
        (supported.length > 1 ? " É a de menor preço entre as indicadas." : shown.length === 2 ? " A outra opção não traz essa informação." : shown.length > 2 ? " Nas outras, essa informação não aparece." : "")
      : "A loja não informa o suficiente sobre ventilação para eu dizer qual é mais fresca." };
  }
  return { ...result, responseText:
    "No tamanho " + brief.size + (brief.ceilingCents ? ", até " + money(brief.ceilingCents) + " antes do frete" : "") + ":\n" +
    shown.map((item, i) => (i + 1) + ") " + item.name + " — " + money(item.cents) + (item.round ? " · gola redonda" : "") + (item.cool ? " · "+item.cool : "")).join("\n") };
}
// A hypothetical subtotal is a read, never a cart update.
export function budgetScenario(text:string) {
  const value = fold(text).replace(/[,!?.]/g," ").replace(/\s+/g," ").trim();
  const match = value.match(/^(?:ainda )?quero (uma?|dois|duas|[1-9]\d?) unidades? (?:pode )?fazer a conta sem (?:incluir |o )?frete$/)
    || value.match(/^se (?:eu )?(?:levar|pegar|comprar) (uma?|dois|duas|[1-9]\d?) (?:unidades? |pecas? )?cabe(?:m)? (?:no meu (?:limite|orcamento)|no limite)$/)
    || value.match(/^quanto sobra(?: (?:dos meus|do meu (?:limite|orcamento)(?: de)?) (?:[a-z ]+|\d+))? se (?:eu )?(?:levar|pegar|comprar) (?:so )?(uma?|dois|duas|[1-9]\d?)$/);
  if (!match) return null;
  const referenced = value.match(/^quanto sobra (?:dos meus|do meu (?:limite|orcamento)(?: de)?) (.+?) se /)?.[1];
  const amount = referenced && buyerCeiling("meu limite é "+referenced.replace(/ reais$/,"")+" reais");
  if (referenced && !amount) return null;
  return {units:/^um/.test(match[1]) ? 1 : /^d/.test(match[1]) ? 2 : Number(match[1]), ceiling:amount || null};
}
export function quoteSubtotal(brief: ShoppingBrief, cents: number) {
  const total = cents * brief.units;
  const over = brief.ceilingCents ? total - brief.ceilingCents : 0;
  return brief.units + (brief.units === 1 ? " unidade fica em " : " unidades ficam em ") + money(total) + " antes do frete." +
    (over > 0 ? " Passa " + money(over) + " do limite." + (cents <= brief.ceilingCents! ? " Uma unidade fica dentro do valor." : "") : over < 0 ? " Sobram " + money(-over) + " do limite." : brief.ceilingCents ? " É o valor exato do seu limite." : "");
}
