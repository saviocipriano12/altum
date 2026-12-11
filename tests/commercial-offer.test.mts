import assert from "node:assert/strict";
import test from "node:test";
import { acceptsPublishedTeamHandoff, CLOSING_TEAM_HANDOFF_OFFER, findBuyerBudgetRecall, findDirectPublishedReply, findPublishedNamedPrice, findReferencedPublishedPrice, publishedContractContactReply, readContractContactFollowUp } from "../lib/server/ai/published-offer";
import {
  commercialOfferReadiness,
  commercialOfferSellability,
  normalizeCommercialOfferRelationIds,
  normalizeCommercialOffer,
  resolveCommercialCheckoutAction,
} from "../lib/commercial-offer.ts";
import {
  hasSpecificCommercialOfferReference,
  hasVerifiedCommercialFactSource,
  selectMediaDocForLead,
  recommendCommercialOffers,
  type KbDoc,
} from "../lib/server/ai/agent.ts";

test("the buyer can accept the last sent offer to route their proposal to the team", () => {
  const offer = {
    id: "offer", text: "Podemos agilizar o retorno. A equipe prepara a proposta do Plano Atendimento. Quer que eu encaminhe a conversa à equipe?",
    sender: "agent" as const, senderId: "altum_ai", deliveryStatus: "sent",
  };
  const buyer = { id: "reply", sender: "client" as const, text: "Sim, pode chamar." };
  assert.equal(acceptsPublishedTeamHandoff([offer, buyer], buyer.id), true);
  assert.equal(acceptsPublishedTeamHandoff([offer, { id: "internal", sender: "system", text: "Fila revisada" },
    { ...offer, id: "failed", text: "Qual dia prefere?", deliveryStatus: "failed" }, buyer], buyer.id), true);
  assert.equal(acceptsPublishedTeamHandoff([offer, { ...offer, id: "sent", text: "Qual dia prefere?" }, buyer], buyer.id), false);
  assert.equal(acceptsPublishedTeamHandoff([offer, { ...offer, id: "unknown", text: "Qual dia prefere?", deliveryStatus: "confirmation_pending" }, buyer], buyer.id), false);
  assert.equal(acceptsPublishedTeamHandoff([{ ...offer, text: "Recebi seu e-mail para a minuta do Plano Atendimento. A equipe prepara a minuta. Quer que eu chame alguém para seguir por aqui?" }, buyer], buyer.id), true);
  const closingOffer = { ...offer, text: CLOSING_TEAM_HANDOFF_OFFER };
  assert.equal(acceptsPublishedTeamHandoff([closingOffer, buyer], buyer.id), true);
  assert.equal(acceptsPublishedTeamHandoff([closingOffer, { ...buyer, text: "Claro, pode encaminhar, por favor." }], buyer.id), true);
  assert.equal(acceptsPublishedTeamHandoff([{ ...closingOffer, deliveryStatus: "pending_confirmation" }, buyer], buyer.id), false);
  assert.equal(acceptsPublishedTeamHandoff([closingOffer, { ...buyer, text: "Sim. Qual é o prazo?" }], buyer.id), false);
  assert.equal(acceptsPublishedTeamHandoff([buyer], buyer.id), false);
  for (const invalid of [
    { ...offer, deliveryStatus: "confirmation_pending" },
    { ...offer, deliveryStatus: "queued" },
    { ...offer, deliveryStatus: "failed" },
    { ...offer, senderId: "employee" },
    { ...offer, text: "Quer conhecer os detalhes do plano?" },
    { ...offer, text: `Qual seu prazo? ${offer.text}` },
  ]) assert.equal(acceptsPublishedTeamHandoff([invalid, buyer], buyer.id), false);
  for (const text of ["Sim?", "Não, pode deixar.", "Sim, mas pode esperar até amanhã?", "Sim, pode chamar mais tarde."]) {
    assert.equal(acceptsPublishedTeamHandoff([offer, { ...buyer, text }], buyer.id), false);
  }
  assert.equal(acceptsPublishedTeamHandoff([offer, { ...buyer, id: "earlier", text: "Ainda quero avaliar." }, buyer], buyer.id), false);
});

test("normaliza preco, moeda, estoque e midia em um contrato unico", () => {
  const offer = normalizeCommercialOffer({
    tags: ["tipo:produto"],
    productName: "Kit Premium",
    priceFrom: "R$ 899,90",
    priceTo: 799,
    currency: "brl",
    inventoryQuantity: 4.9,
    checkoutUrl: "https://loja.exemplo.com/kit",
    mediaItems: [
      { mediaUrl: "https://cdn.exemplo.com/kit.jpg", mediaType: "image", usage: "auto" },
      { mediaUrl: "https://cdn.exemplo.com/kit.jpg", mediaType: "image", usage: "auto" },
    ],
  });
  assert.equal(offer.kind, "produto");
  assert.equal(offer.priceFrom, 799);
  assert.equal(offer.priceTo, 899.9);
  assert.equal(offer.currency, "BRL");
  assert.equal(offer.inventoryQuantity, 4);
  assert.equal(offer.mediaItems.length, 1);
});

test("produto sem estoque nunca pode ser recomendado como vendavel", () => {
  const offer = normalizeCommercialOffer({ kind: "produto", availability: "active", inventoryQuantity: 0 });
  assert.deepEqual(commercialOfferSellability(offer), { sellable: false, reason: "out_of_stock" });
});

test("disponibilidade ausente nao vira fato comercial por padrao", () => {
  const withoutAvailability = normalizeCommercialOffer({ kind: "produto", inventoryQuantity: 3 });
  const configuredAvailability = normalizeCommercialOffer({ kind: "produto", inventoryQuantity: 3, availability: "active" });
  assert.equal(withoutAvailability.availabilityConfigured, false);
  assert.equal(configuredAvailability.availabilityConfigured, true);
});

test("servico nao depende de estoque fisico", () => {
  const offer = normalizeCommercialOffer({ kind: "servico", availability: "active" });
  assert.deepEqual(commercialOfferSellability(offer), { sellable: true, reason: "available" });
});

test("prontidao da IA exige fatos comerciais e midia utilizavel", () => {
  const incomplete = commercialOfferReadiness({
    kind: "produto",
    productName: "Produto",
    content: "Descricao",
    priceFrom: 100,
    availability: "active",
  });
  assert.equal(incomplete.readyForAi, false);
  assert.deepEqual(incomplete.issues.sort(), ["missing_target_profile", "missing_usable_media", "stock_unconfirmed"].sort());

  const ready = commercialOfferReadiness({
    kind: "produto",
    productName: "Produto",
    content: "Descricao",
    targetProfile: "Lojas",
    priceFrom: 100,
    inventoryQuantity: 3,
    availability: "active",
    mediaItems: [{ mediaUrl: "https://cdn.exemplo.com/p.jpg", mediaType: "image", usage: "auto" }],
  });
  assert.equal(ready.readyForAi, true);
});

test("links executaveis ou com credenciais sao descartados", () => {
  assert.equal(normalizeCommercialOffer({ checkoutUrl: "javascript:alert(1)" }).checkoutUrl, null);
  assert.equal(normalizeCommercialOffer({ checkoutUrl: "https://user:pass@exemplo.com" }).checkoutUrl, null);
});

test("relacoes comerciais aceitam somente ofertas reais e nunca a propria oferta", () => {
  assert.deepEqual(
    normalizeCommercialOfferRelationIds({
      value: ["premium", "invalida", "base", "premium"],
      validOfferIds: ["base", "premium", "complemento"],
      currentOfferId: "base",
    }),
    ["premium"]
  );
});

test("motor nao inventa upsell ou cross-sell por preco, categoria ou proximidade", () => {
  const baseDocs: KbDoc[] = [
    { id: "base", type: "catalog", content: "Plano Base para empresas", productName: "Plano Base", priceFrom: 100, availability: "active", score: 2, tags: [] },
    { id: "premium", type: "catalog", content: "Plano Premium para empresas", productName: "Plano Premium", priceFrom: 500, availability: "active", score: 1.8, tags: [] },
  ];
  const withoutLinks = recommendCommercialOffers({ kbDocs: baseDocs, inboundText: "Quero o Plano Base", commercialTemperature: "hot" });
  assert.equal(withoutLinks.primaryOffer, "Plano Base");
  assert.equal(withoutLinks.upsellOffer, null);
  assert.equal(withoutLinks.crossSellOffer, null);

  const withLinks = recommendCommercialOffers({
    kbDocs: [{ ...baseDocs[0], upsellOfferIds: ["premium"] }, baseDocs[1]],
    inboundText: "Quero o Plano Base",
    commercialTemperature: "hot",
  });
  assert.equal(withLinks.upsellOffer, "Plano Premium");
});

test("checkout so e liberado com intencao explicita, oferta e estoque confirmados", () => {
  const offer = normalizeCommercialOffer({
    kind: "produto",
    inventoryQuantity: 2,
    checkoutUrl: "https://loja.exemplo.com/finalizar",
  });
  assert.deepEqual(resolveCommercialCheckoutAction({ offer, inboundText: "Gostei do produto" }), {
    shouldSend: false,
    reason: "checkout_not_requested",
    url: null,
  });
  assert.deepEqual(resolveCommercialCheckoutAction({ offer, inboundText: "Quero comprar, manda o link" }), {
    shouldSend: true,
    reason: "explicit_purchase_intent",
    url: "https://loja.exemplo.com/finalizar",
  });
  assert.equal(
    resolveCommercialCheckoutAction({
      offer: normalizeCommercialOffer({ kind: "produto", checkoutUrl: "https://loja.exemplo.com/finalizar" }),
      inboundText: "Quero comprar",
    }).reason,
    "stock_unconfirmed"
  );
});

test("fato transacional exige evidencia concreta, nao apenas uma palavra em uma FAQ", () => {
  assert.equal(
    hasVerifiedCommercialFactSource("price", [
      { type: "faq", content: "Para saber preco, fale com nossa equipe." },
    ]),
    false
  );
  assert.equal(
    hasVerifiedCommercialFactSource("price", [
      { type: "catalog", content: "Oferta", priceFrom: 1490 },
    ]),
    true
  );
  assert.equal(
    hasVerifiedCommercialFactSource("inventory", [
      { type: "catalog", content: "Produto", kind: "produto", inventoryQuantity: null, availabilityConfigured: true, availability: "active" },
    ]),
    false
  );
  assert.equal(
    hasVerifiedCommercialFactSource("inventory", [
      { type: "catalog", content: "Produto", kind: "produto", inventoryQuantity: 2 },
    ]),
    true
  );
  assert.equal(
    hasVerifiedCommercialFactSource("delivery", [
      { type: "catalog", content: "Produto", stockDelivery: "Envio em ate 3 dias uteis." },
    ]),
    true
  );
});

test("midia comercial nunca e enviada sem uma oferta identificada", () => {
  const catalog: KbDoc[] = [
    {
      id: "kit-solar",
      type: "catalog",
      content: "Kit Solar para residencias.",
      productName: "Kit Solar",
      tags: ["energia solar"],
      score: 1,
      availability: "active",
      inventoryQuantity: 3,
      mediaUrl: "https://cdn.exemplo.com/kit-solar.jpg",
      mediaType: "image",
      mediaTitle: "Foto do Kit Solar",
    },
  ];

  assert.equal(
    selectMediaDocForLead({
      inboundText: "Me manda uma foto?",
      kbDocs: catalog,
      conversation: [],
    }),
    null
  );
  assert.equal(
    selectMediaDocForLead({
      inboundText: "Me manda uma foto do Kit Solar?",
      kbDocs: catalog,
      conversation: [],
    })?.id,
    "kit-solar"
  );
  assert.equal(
    selectMediaDocForLead({
      inboundText: "Perfeito, pode seguir.",
      kbDocs: catalog,
      conversation: [],
      recommendedOffer: "Kit Solar",
      commercialTemperature: "hot",
    })?.id,
    "kit-solar"
  );
});

test("perguntas transacionais genericas pedem a oferta antes de consultar um fato", () => {
  const offers = [{ productName: "Plano Premium", serviceKey: "plano-premium" }];
  assert.equal(
    hasSpecificCommercialOfferReference({ inboundText: "Quanto custa?", kbDocs: offers }),
    false
  );
  assert.equal(
    hasSpecificCommercialOfferReference({ inboundText: "Quanto custa o Premium?", kbDocs: offers }),
    true
  );
  assert.equal(
    hasSpecificCommercialOfferReference({
      inboundText: "E o prazo de entrega?",
      kbDocs: offers,
      contextOffers: ["Kit Solar residencial"],
    }),
    true
  );
});

test("a published policy quotes a named offer without borrowing another product's price", () => {
  const policy = { type: "policy", content: "O Plano Atendimento custa R$ 3.800 por mês. O Plano Pro custa R$ 8.300,25 por mês." };
  assert.deepEqual(findPublishedNamedPrice("Corrigindo, são R$ 5 mil. Qual é o valor do Plano Atendimento?", [policy]),
    { kind: "quote", text: "Plano Atendimento custa R$ 3.800 por mês." });
  assert.deepEqual(findPublishedNamedPrice("Quanto custa o Plano Pro", [policy]),
    { kind: "quote", text: "Plano Pro custa R$ 8.300,25 por mês." });
  assert.equal(findPublishedNamedPrice("Quanto custa?", [policy]), null);
  assert.equal(findPublishedNamedPrice("Quanto custa o Plano Atendimento Plus?", [policy]), null);
  assert.equal(findPublishedNamedPrice("Quanto custa o Plano Atendimento?", [{ ...policy, type: "faq" }]), null);
  assert.equal(findPublishedNamedPrice("Qual é o preço do Plano Pro?", [{ ...policy, content: "O Plano Pro custa R$ 8.300,25?" }]), null);
  assert.deepEqual(findPublishedNamedPrice("Quanto custa o Plano Pro?", [policy, { ...policy, content: "O Plano Pro custa R$ 9.000 por ano." }]),
    { kind: "conflict" });
});

test("a direct published reply leaves mixed or unresolved customer requests for the normal conversation", () => {
  const price = "O Plano Atendimento custa R$ 3.800 por mês.";
  const email = "Para contratar o Plano Atendimento, informe o e-mail profissional para a equipe preparar a minuta.";
  const sources = [{ type: "policy", content: price + " " + email }];
  const question = "Qual é o valor do Plano Atendimento?";
  assert.deepEqual(findDirectPublishedReply("Corrigindo, meu orçamento era 8 mil, agora é 5 mil. " + question, sources),
    { kind: "price", text: "Plano Atendimento custa R$ 3.800 por mês." });
  assert.deepEqual(findDirectPublishedReply("Gostei, quero contratar o Plano Atendimento. Qual é o próximo passo?", sources),
    { kind: "contract", text: email });
  assert.deepEqual(findDirectPublishedReply("Como eu faço para contratar o Plano Atendimento?", sources), {
    kind: "contract_process",
    text: "Quando você decidir contratar o Plano Atendimento, a equipe usa o e-mail profissional para preparar a minuta.",
  });
  for (const message of [
    "Preciso falar com uma pessoa. " + question,
    question + " E posso pagar no Pix?",
    "Meu orçamento é de 5 mil e quero cancelar. " + question,
    "Não quero contratar o Plano Atendimento. Qual é o próximo passo?",
    "Quanto custa o Plano Atendimento Plus?",
    "Vocês têm o Plano Atendimento?",
    "Quero contratar o Plano Atendimento. Já enviei meu e-mail.",
    "Como contrato o Plano Atendimento Plus?",
    "Como contratar o Plano Atendimento? Vocês aceitam cartão?",
  ]) assert.equal(findDirectPublishedReply(message, sources), null, message);
  assert.equal(findDirectPublishedReply(question, [...sources,
    { type: "policy", content: "O Plano Atendimento custa R$ 9.000 por mês." },
  ]), null);
});

test("a contratação conserva o plano escolhido e só cita condições publicadas para ele", () => {
  const step = "Para contratar o Plano Atendimento, informe o e-mail profissional para a equipe preparar a minuta.";
  const context = [
    { id: "chosen", sender: "client" as const, text: "Gostei, quero contratar o Plano Atendimento. Qual é o próximo passo?" },
    { id: "step", sender: "agent" as const, text: step, deliveryStatus: "sent" },
  ];
  const read = (text: string) => readContractContactFollowUp([...context, { id: "answer", sender: "client", text }], 2);
  const contact = read("Meu e-mail profissional é Ana.Compras@horizonte.example. Podem mandar a minuta hoje? Consigo pagar com cartão?");
  assert.ok(contact);
  assert.equal(contact.email, "ana.compras@horizonte.example");
  assert.deepEqual(contact.contextMessageIds, ["chosen", "step"]);
  assert.equal(read("contato@horizonte.example")?.email, "contato@horizonte.example");
  assert.equal(readContractContactFollowUp([...context, { id: "queued", sender: "agent", text: "Qual é sua cidade?", deliveryStatus: "queued" },
    { id: "answer", sender: "client", text: "ana@horizonte.example" }], 3)?.email, "ana@horizonte.example");
  assert.equal(readContractContactFollowUp([...context, { id: "uncertain", sender: "agent", text: "Qual é sua cidade?", deliveryStatus: "confirmation_pending" },
    { id: "answer", sender: "client", text: "ana@horizonte.example" }], 3), null);
  const policy = { type: "policy", content: step };
  const other = { type: "catalog", productName: "Plano Avançado", paymentConditions: "cartão em até 12 vezes", content: "" };
  const catalog = { type: "catalog", productName: "Plano Atendimento", paymentConditions: "Pix ou cartão à vista", content: "" };
  assert.equal(publishedContractContactReply(contact, [catalog]), null);
  assert.match(publishedContractContactReply(contact, [policy, other])!.text, /minuta do Plano Atendimento.*confirmar quando.*quais formas de pagamento/);
  assert.match(publishedContractContactReply(contact, [policy, other, catalog])!.text, /Pix ou cartão à vista/);
  const oldSelection = { ...context[0], text: "Como contratar o Plano Atendimento?" };
  const oldContact = readContractContactFollowUp([oldSelection, context[1], { id: "answer", sender: "client", text: "ana@horizonte.example" }], 2);
  assert.ok(oldContact);
  assert.match(publishedContractContactReply(oldContact, [policy])!.text, /Recebi seu e-mail para a minuta do Plano Atendimento/);
  assert.doesNotMatch(publishedContractContactReply(contact, [policy, catalog, { ...catalog, paymentConditions: "boleto" }])!.text, /boleto|à vista/);
  for (const message of [
    "O e-mail da contadora é contadora@horizonte.example.",
    "Meu e-mail é ana@horizonte.example?",
    "ana@horizonte.example. Quero mudar para o Plano Avançado.",
    "ana@horizonte.example. Posso pagar com cartão no Plano Avançado?",
    "ana@horizonte.example. Quero falar com uma pessoa.",
  ]) assert.equal(read(message), null, message);
  for (const deliveryStatus of ["failed", "confirmation_pending", "pending_confirmation"]) {
    assert.equal(readContractContactFollowUp([context[0], { ...context[1], deliveryStatus },
      { id: "answer", sender: "client", text: "ana@horizonte.example" }], 2), null);
  }
});

test("an explicit referring phrase quotes the previously discussed published plan only when unambiguous", () => {
  const prices = [{ type: "policy", content: "O Plano Atendimento custa R$ 3.800 por mês. O Plano Pro custa R$ 6.000 por mês." }];
  const inbound = "Voltei. Quanto fica por mês aquele plano que concentra o WhatsApp?";
  const history = [{ id: "1", sender: "agent" as const, text: "O Plano Atendimento reúne o WhatsApp.", deliveryStatus: "sent" }];
  assert.equal(findReferencedPublishedPrice(inbound, prices, history, "current")?.text, "Plano Atendimento custa R$ 3.800 por mês.");
  assert.equal(findReferencedPublishedPrice("Quanto custa aquele Plano Pro?", prices, history, "current"), null);
  assert.equal(findReferencedPublishedPrice(inbound, prices, [...history, { ...history[0], id: "2", text: "Também temos o Plano Pro." }], "current"), null);
  assert.equal(findReferencedPublishedPrice(inbound, prices, [...history,
    { ...history[0], id: "2", text: "Também temos o Plano Pro.", deliveryStatus: "confirmation_pending" }], "current"), null);
  assert.equal(findReferencedPublishedPrice(inbound, prices, [{ ...history[0], deliveryStatus: "failed" }], "current"), null);
});

test("asking for the buyer's own budget recalls the latest declaration in this conversation only", () => {
  const inbound = "E o nosso teto, qual foi o valor atualizado que deixei com você?";
  const history = [
    { id: "1", sender: "client" as const, text: "Meu orçamento era de R$ 8 mil." },
    { id: "2", sender: "client" as const, text: "Corrigindo uma coisa. Meu orçamento era de 8 mil, agora meu teto é R$ 5 mil." },
    { id: "3", sender: "agent" as const, text: "O plano custa R$ 3.800 por mês." },
  ];
  assert.equal(findBuyerBudgetRecall(inbound, history, "current")?.text, "O último orçamento que você informou foi de R$ 5 mil.");
  assert.equal(findBuyerBudgetRecall("Qual foi o último orçamento que deixei com você?", history, "current")?.text,
    "O último orçamento que você informou foi de R$ 5 mil.");
  assert.equal(findBuyerBudgetRecall("Qual foi o último orçamento que você me passou?", history, "current"), null);
  assert.equal(findBuyerBudgetRecall(inbound, [history[2]], "current"), null);
  assert.equal(findBuyerBudgetRecall(inbound + " Quanto custa o plano?", history, "current"), null);
  const newTurn = { id: "current", sender: "client" as const, text: inbound };
  const later = { id: "later", sender: "client" as const, text: "Meu orçamento agora é de R$ 7 mil." };
  assert.equal(findBuyerBudgetRecall(inbound, [...history, newTurn, later], "current")?.text,
    "O último orçamento que você informou foi de R$ 5 mil.");
});

test("budget recall uses a short correction only when the buyer received a single budget question", () => {
  const question = { id: "budget-question", sender: "agent" as const, text: "Qual é o seu orçamento para este projeto?", deliveryStatus: "delivered" };
  const original = { id: "original", sender: "client" as const, text: "Meu orçamento é de oito mil reais." };
  const reply = { id: "late-reply", sender: "client" as const, text: "Oi, voltei. Na verdade, até R$ 5 mil." };
  const recall = (prompt = question, answer = reply) => findBuyerBudgetRecall("Quanto eu falei que era meu orçamento?", [original, prompt, answer], "current")?.text;
  assert.equal(recall(), "O último orçamento que você informou foi de R$ 5 mil.");
  assert.equal(findBuyerBudgetRecall("Quanto eu falei que era meu orçamento?", [original, question,
    { ...question, id: "pending", text: "Em que cidade vocês estão?", deliveryStatus: "pending" }, reply], "current")?.text,
    "O último orçamento que você informou foi de R$ 5 mil.");
  assert.equal(findBuyerBudgetRecall("Quanto eu falei que era meu orçamento?", [original, question,
    { ...question, id: "uncertain", text: "Em que cidade vocês estão?", deliveryStatus: "pending_confirmation" }, reply], "current")?.text,
    "O último orçamento que você informou foi de R$ 8000.");
  assert.equal(recall(question, { ...reply, text: "Ainda não defini." }), "Seu último retorno deixou o orçamento em aberto.");
  for (const prompt of [
    { ...question, deliveryStatus: "failed" },
    { ...question, deliveryStatus: "" },
    { ...question, text: "O plano está por R$ 7 mil." },
    { ...question, text: "Qual é o seu orçamento? E quantas pessoas vão usar?" },
    { ...question, text: "Qual é o seu orçamento e quantas pessoas vão usar?" },
    { ...question, text: "Qual é o seu telefone?" },
  ]) assert.equal(recall(prompt), "O último orçamento que você informou foi de R$ 8000.", prompt.text);
  for (const text of ["2026", "5 parcelas", "Até R$ 5 mil?", "Até R$ 5 mil, se o preço baixar", "Até R$ 5 mil em dívidas", "R$ 5 mil ou R$ 8 mil"]) {
    assert.equal(recall(question, { ...reply, text }), "O último orçamento que você informou foi de R$ 8000.", text);
  }
});

test("a customer returning after a follow-up can recall the corrected budget and the goal together", () => {
  const question = "Sim, podemos continuar. Qual foi o orçamento que eu passei e o que quero organizar?";
  const history = [
    { id: "initial", sender: "client", text: "Quero organizar os retornos do WhatsApp. Meu orçamento é R$ 8 mil." },
    { id: "correction", sender: "client", text: "Corrigindo. Meu orçamento era 8 mil, agora é 5 mil." },
    { id: "follow-up", sender: "agent", text: "Podemos continuar falando da implantação?", deliveryStatus: "sent" },
    { id: "current", sender: "client", text: question },
  ] as const;
  const result = findBuyerBudgetRecall(question, history, "current");
  assert.deepEqual(result, { kind: "buyer_budget",
    text: "O último orçamento que você informou foi de R$ 5 mil. Você mencionou como objetivo organizar os retornos do WhatsApp." });
  assert.equal(findBuyerBudgetRecall("Qual foi o orçamento que eu passei e qual é o preço do plano?", history, "current"), null);
  assert.equal(findBuyerBudgetRecall(question, history.slice(1), "current")?.text,
    "O último orçamento que você informou foi de R$ 5 mil. Pode me confirmar seu objetivo?");
});
