import test from "node:test";
import assert from "node:assert/strict";
import { acceptsRecommendation, buyerCeiling, guidedOptions, hasShoppingConstraints, isCoolingComparison, requestedUnits, shoppingTitle, validBrief } from "../lib/catalog-discovery";
import { selectedCatalogIntent, usableCommerceContext, requestsSelectedPurchaseLink } from "../lib/shopify-conversation-catalog";
import { giftDiscoveryQuestion, priceReference } from "../lib/catalog-discovery";
test("discovery respects the communication preference and existing budget",()=>{
  assert.match(giftDiscoveryQuestion("Queria um presente. Só texto por favor.")!,/seguimos por texto.*Quanto/);
  assert.doesNotMatch(giftDiscoveryQuestion("Busco um presente, até 200")!,/Quanto/);
  assert.doesNotMatch(giftDiscoveryQuestion("Preciso de um presente","180")!,/Quanto/);
  for(const text of ["Não quero um presente", "Queria devolver o presente", "Preciso de um vale-presente"]) assert.equal(giftDiscoveryQuestion(text),null);
});
import { catalogFollowup, menuChoice, requestsCatalogPhotos } from "../lib/shopify-conversation-catalog";
import { normalizeShopifyLiveCatalog } from "../lib/shopify-live-catalog";
import { matchesCatalogAudience } from "../lib/catalog-product-audience";

test("ordinal choices are distinct from appointments, exclusions and number of items", () => {
  assert.equal(menuChoice("segunda às três"), "ambiguous");
  assert.equal(menuChoice("A segunda opção"), 1);
  assert.equal(menuChoice("Entrega até segunda?"),"ambiguous");
  assert.equal(menuChoice("A segunda não, a primeira"),0);
  assert.equal(menuChoice("Quero 2 da primeira"),0);
  assert.equal(requestedUnits("Quero 2 da primeira"),2);
  assert.equal(menuChoice("Uma de cada"),"compare");
  assert.equal(menuChoice("Não quero nenhuma das 2"),"none");
  assert.equal(menuChoice("Na segunda-feira"),"ambiguous");
  assert.equal(catalogFollowup("segunda às três",null).productId,undefined);
});
test("media mentions are not necessarily requests", () => {
  assert.equal(requestsCatalogPhotos("esquece a foto e me passa o link"),false);
  for (const text of ["Foto não, só o preço", "Não precisa mandar fotos", "O da foto tem no G?", "Sem imagens", "A foto está errada"]) {
    assert.equal(requestsCatalogPhotos(text),false,text);
  }
  assert.equal(requestsCatalogPhotos("Não quero link, quero uma foto"), true);
});
test("a recommendation is not a selection and must belong to the current list", () => {
  assert.ok(acceptsRecommendation("vou nessa que vc recomendou, esquece a foto e me passa o link"));
  for (const text of ["não quero a que vc recomendou", "qual você indicou?", "quero a que você indicou ou a segunda"]) {
    assert.equal(acceptsRecommendation(text),false);
  }
  const id = "gid://shopify/Product/1";
  const context = {connectionId:"shop",productId:"",productName:"",selection:{},updatedAt:new Date().toISOString(),
    pendingProducts:[{id,name:"Aurora"}],brief:{size:"G",ceilingCents:18000,units:1,avoidPolo:true,deliveryPending:false}};
  assert.equal(usableCommerceContext({...context,recommendedProductId:id})?.recommendedProductId,id);
  assert.equal(usableCommerceContext({...context,recommendedProductId:id+"2"})?.recommendedProductId,undefined);
  assert.equal(menuChoice("e qual dessas é melhor pro calor?"),"compare");
  assert.deepEqual(selectedCatalogIntent("opa é GG na verdade, corrige pra mim"),{kind:"size",value:"GG"});
});
test("a constrained request is different from a budget disclosure",()=>{
  assert.equal(shoppingTitle("180 sem polo G","até 180 sem polo"),null);
  assert.equal(shoppingTitle("Aurora até 180 sem polo G","Aurora até 180 sem polo"),"Aurora");
  assert.ok(hasShoppingConstraints("ele veste G, tenho só 180 reais e não curte gola polo. o que tem aí?"));
  assert.equal(buyerCeiling("tenho só 180 reais"),18000);
  assert.equal(hasShoppingConstraints("tenho só 180 reais"),false);
  assert.equal(hasShoppingConstraints("não quero opções até 200"),false);
});
test("a provider failure cannot turn a new sale, refusal or handoff into a comparison",()=>{
  for (const q of ["E qual dessas é melhor pro calor?", "Pra usar no calor, qual você pegaria?"]) {
    assert.equal(isCoolingComparison(q),true);
    assert.equal(menuChoice(q),"compare");
  }
  for (const q of ["Não, qual dessas é melhor pro calor?", "Me passa pro atendente. Qual é melhor pro calor?",
    "Qual dessas é melhor pro calor? Manda o link", "Qual é melhor pro frio?", "qual dessas é melhor pro calor ou inverno?"]) {
    assert.equal(isCoolingComparison(q),false);
  }
});
test("audience comparison, negative and strict preferences", () => {
  const p = (tag:string, request:string) => matchesCatalogAudience({name:"Aurora",tagsComplete:true,tags:[tag]},request);
  assert.equal(p("feminina","Quero masculina, não feminina"),false);
  assert.equal(p("masculina","Quero masculina, não feminina"),true);
  assert.equal(p("unissex","Quero masculina sem unissex"),false);
  assert.equal(p("masculina","Tem feminina e masculina?"),true);
  assert.equal(p("feminina","Tem feminina e masculina?"),true);
  assert.equal(p("unissex","Somente masculina"),false);
});
test("budget and duration are different, malformed stored brief fails closed", () => {
  assert.equal(buyerCeiling("Até R$ 179,90"),17990);
  for (const text of ["até 12 dias","até 18h","até segunda","até 15/03","até 10 mil"]) assert.equal(buyerCeiling(text),null);
  assert.equal(validBrief({size:"G",ceilingCents:100,units:-1,avoidPolo:false,deliveryPending:false}),false);
});
test("relative price requires an unambiguous choice and a fresh list", () => {
  assert.equal(priceReference("Qual das duas sai mais em conta?"),"compare");
  assert.equal(priceReference("Fecho com a mais barata, me manda o link dela"),"choose");
  for (const text of ["Não quero a mais barata", "Se for a mais barata, manda o link", "Quero a mais barata ou a mais fresca"])
    assert.equal(priceReference(text),null);
  const products = (prices:string[]) => normalizeShopifyLiveCatalog({shop:{currencyCode:"BRL"},products:{
    pageInfo:{hasNextPage:false},nodes:prices.map((price,i)=>({id:"gid://shopify/Product/"+(i+1),title:"Modelo "+i,
      status:"ACTIVE",onlineStoreUrl:"https://fixture.invalid/"+i,variants:{pageInfo:{hasNextPage:false},nodes:[{
        id:"gid://shopify/ProductVariant/"+(10+i),title:"M",price,inventoryPolicy:"DENY",sellableOnlineQuantity:2,
        inventoryQuantity:2,availableForSale:true,selectedOptions:[{name:"Tamanho",value:"M"}],
      }]}}))}},"demo",new Date().toISOString());
  const catalog=products(["150.00","170.00"]);
  const list=guidedOptions(catalog,"Até 190","M")!.context;
  const compared=guidedOptions(catalog,"Qual a mais barata?",null,list)!;
  assert.equal(compared.context?.productId,"");
  assert.equal(compared.context?.lowestPriceId,"gid://shopify/Product/1");
  assert.match(compared.responseText,/20,00/);
  const choose = (prices:string[])=>guidedOptions(products(prices),"Quero a mais barata",null,compared.context)!;
  assert.match(choose(["180.00","170.00"]).responseText,/preços mudaram/);
  assert.equal(choose(["170.00","170.00"]).context?.lowestPriceId,undefined);
  assert.equal(choose(["170.00"]).context?.lowestPriceId,undefined);
});
test("a size change plus a purchase link requires a clear statement about the selected product",()=>{
  const context = {connectionId:"shop", productId:"gid://shopify/Product/1", productName:"Aurora",selection:{Tamanho:"M"},updatedAt:new Date().toISOString()};
  const text="Quero essa mesma no GG, pode me passar o link de compra?";
  assert.deepEqual(selectedCatalogIntent(text),{kind:"size",value:"GG"});
  assert.equal(requestsSelectedPurchaseLink(text,context),true);
  for (const negative of ["não quero essa no GG, manda o link", "quero essa no G ou GG, manda o link", "tem no GG também?"])
    assert.equal(requestsSelectedPurchaseLink(negative,context),false);
});
test("missing collar, ambiguous variant, no stock and lack of fabric evidence cannot generate a recommendation", () => {
  const nodes = [1,2,3,4].map(i=>({
    id:"gid://shopify/Product/"+i,title:"Camisa "+i,status:"ACTIVE",onlineStoreUrl:"https://fixture.invalid/"+i,
    description:i===2?"Detalhes não informados":"Gola redonda",
    variants:{pageInfo:{hasNextPage:false}, nodes:Array.from({length:i===3?2:1},(_,j)=>({
      id:"gid://shopify/ProductVariant/"+(10*i+j),title:"G",price:"100.00",inventoryPolicy:"DENY",sellableOnlineQuantity:i===4?0:2,
      inventoryQuantity:2,availableForSale:i!==4,selectedOptions:[{name:"Tamanho",value:"G"}],
    }))},
  }));
  const catalog = normalizeShopifyLiveCatalog({shop:{currencyCode:"BRL"},products:{pageInfo:{hasNextPage:false},nodes}},"demo",new Date().toISOString());
  const first = guidedOptions(catalog,"Até 120, sem polo","G");
  assert.deepEqual(first?.context?.pendingProducts?.map(p=>p.name),["Camisa 1"]);
  assert.equal(first?.context?.productId,"");
  assert.match(guidedOptions(catalog,"Qual para o calor?",null,first?.context)!.responseText,/não informa/);
  assert.equal(guidedOptions({...catalog,checkedAt:"2000-01-01"},"Até 120","G"),null);
});
