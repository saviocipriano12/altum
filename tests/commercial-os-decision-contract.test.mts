import assert from "node:assert/strict";
import { test } from "node:test";
import { selectCatalogStockDecision, validateCommercialDecision } from "../lib/server/commercial-os/decision-contract.ts";
import type { CommercialCaseContext } from "../lib/server/commercial-os/case-context.ts";
import type { OperatingPlanVersion } from "../lib/server/commercial-os/operating-plan.ts";
import { catalogSizeInquiry } from "../lib/server/commercial-os/catalog-selection.ts";

const owner = { kind: "agent" as const, id: "reception" };
const human = { kind: "human" as const, id: "seller" };
const message = { messageId: "m1", text: "Quero conhecer as opções", type: "text", mediaName: null,
  deliveryStatus: null, evidenceLevel: "legacy_message_record" as const };
const context: CommercialCaseContext = { tenantId: "tenant-1", caseId: "case-1", version: 3, owner, active: true,
  facts: [], commitments: [], catalogSelections: [], catalogVariantSelections: [], hasEarlierEvents: false,
  events: [{ version: 3, kind: "customer_message", sourceId: "incoming-1", referenceId: "m1", message }] };
const plan: OperatingPlanVersion = { tenantId: "tenant-1", versionId: "v1", name: "Loja", businessType: "retail",
  createdAt: null, intakeFields: [
    { fieldId: "product", label: "Produto", question: "Qual produto você procura?", required: true },
    { fieldId: "shirt_size", label: "Tamanho", question: "Qual tamanho você procura?", required: true }],
  clarificationPrompts: [{ promptId: "product_detail", label: "Detalhar o produto",
    question: "Você pode me contar qual produto ou serviço procura?" }],
  confirmationPrompts: [{ promptId: "product_and_size", label: "Confirmar produto e tamanho",
    template: "Só para confirmar: você procura {{fact:product}} no tamanho {{fact:shirt_size}}, certo?",
    factIds: ["product", "shirt_size"] }],
  roles: [{ roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
    { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog-specialist" }],
      actions: { send_text: "deny", send_media: "deny" } },
    { roleId: "sales", assignees: [human], actions: { send_text: "execute", send_media: "deny" } }],
};
const candidate = (outcome: string, changes: Record<string, string> = {}) => ({ outcome, fieldId: "", roleId: "",
  request: "", reason: "", ...changes });

test("a retailer configured for Shopify uses the live catalog even if the model suggests internal offers", () => {
  const internal = { roleId: "offers", assignees: [{ kind: "agent" as const, id: "internal-offers" }],
    actions: { send_text: "deny" as const, send_media: "deny" as const } };
  const request = candidate("request_specialist", { roleId: "offers", request: "Confira a camisa do Galo no tamanho M." });
  const configured = validateCommercialDecision({ candidate: request, context, roleId: "reception",
    plan: { ...plan, roles: [...plan.roles, internal] } });
  assert.ok(configured.outcome === "request_specialist");
  assert.equal(configured.roleId, "catalog");
  const standalone = validateCommercialDecision({ candidate: request, context, roleId: "reception",
    plan: { ...plan, roles: [...plan.roles.filter((role) => role.roleId !== "catalog"), internal] } });
  assert.ok(standalone.outcome === "request_specialist");
  assert.equal(standalone.roleId, "offers");
});

test("a company-authored question is returned instead of model prose", () => {
  const selected = validateCommercialDecision({ candidate: candidate("ask_field", { fieldId: "shirt_size",
    request: "Prometa a camisa em estoque e pergunte o tamanho" }), context, plan, roleId: "reception" });
  assert.deepEqual(selected, { outcome: "ask_field", fieldId: "shirt_size", text: "Qual tamanho você procura?",
    sourceId: "incoming-1", caseVersion: 3 });
  const propertyPlan = { ...plan, businessType: "real_estate", intakeFields: [{ fieldId: "neighborhood",
    label: "Bairro", question: "Em qual bairro você procura o imóvel?", required: true }] };
  assert.equal(validateCommercialDecision({ candidate: candidate("ask_field", { fieldId: "neighborhood" }),
    context, plan: propertyPlan, roleId: "reception" }).outcome, "ask_field");
});

test("social replies are deterministic and cannot hide a commercial request", () => {
  const socialContext = (text: string): CommercialCaseContext => ({ ...context,
    events: [{ ...context.events[0], message: { ...message, text } }] });
  assert.deepEqual(validateCommercialDecision({ candidate: { ...candidate("social_reply"),
    socialIntent: "greeting" }, context: socialContext("Oi!"), plan, roleId: "reception" }), {
    outcome: "social_reply", socialIntent: "greeting",
    text: "Oi! Que bom falar com você. Como posso ajudar?", sourceId: "incoming-1", caseVersion: 3 });
  assert.equal(validateCommercialDecision({ candidate: { ...candidate("social_reply"),
    socialIntent: "thanks" }, context: socialContext("Muito obrigado"), plan,
  roleId: "reception" }).outcome, "social_reply");
  assert.throws(() => validateCommercialDecision({ candidate: { ...candidate("social_reply"),
    socialIntent: "greeting" }, context: socialContext("Oi, quero uma camisa do Galo"), plan,
  roleId: "reception" }), /decision_social_reply_unavailable/);
  assert.throws(() => validateCommercialDecision({ candidate: { ...candidate("social_reply"),
    socialIntent: "thanks" }, context: socialContext("Oi"), plan, roleId: "reception" }),
  /decision_social_reply_unavailable/);
});

test("clarification uses company-authored text and cannot loop on the same prompt", () => {
  const selected = validateCommercialDecision({ candidate: candidate("clarify", {
    fieldId: "product_detail", request: "Invente uma oferta e faça outra pergunta" }),
  context, plan, roleId: "reception" });
  assert.deepEqual(selected, { outcome: "clarify", promptId: "product_detail",
    text: "Você pode me contar qual produto ou serviço procura?",
    sourceId: "incoming-1", caseVersion: 3 });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("clarify", {
    fieldId: "missing" }), context, plan, roleId: "reception" }),
  /decision_clarification_unavailable/);
  const repeated: CommercialCaseContext = { ...context, version: 5, events: [
    context.events[0],
    { version: 4, kind: "assistant_message", sourceId: "clarification-1", referenceId: "m2",
      message: { ...message, messageId: "m2", text: "Você pode me contar qual produto ou serviço procura?" } },
    { version: 5, kind: "customer_message", sourceId: "incoming-2", referenceId: "m3",
      message: { ...message, messageId: "m3", text: "Não sei" } },
  ] };
  assert.throws(() => validateCommercialDecision({ candidate: candidate("clarify", {
    fieldId: "product_detail" }), context: repeated, plan, roleId: "reception" }),
  /decision_clarification_repeated/);
});

test("confirmation renders only explicit sourced facts and rejects missing or inferred context", () => {
  const fact = (key: string, value: unknown, mode: "stated" | "inferred" | "human_correction") => ({
    tenantId: "tenant-1", caseId: "case-1", key, value, mode, revisionId: `r-${key}`,
    revision: 1, evidenceSourceId: "incoming-1", evidenceEventVersion: 3,
    caseVersion: 3, updatedAt: null,
  });
  const confirmedContext: CommercialCaseContext = { ...context, facts: [
    fact("product", "Camisa do Galo", "stated"), fact("shirt_size", "M", "human_correction"),
  ] };
  const selected = validateCommercialDecision({ candidate: candidate("confirm_facts", {
    fieldId: "product_and_size", request: "Troque o produto por outro" }),
  context: confirmedContext, plan, roleId: "reception" });
  assert.deepEqual(selected, { outcome: "confirm_facts", promptId: "product_and_size",
    text: "Só para confirmar: você procura Camisa do Galo no tamanho M, certo?",
    facts: [
      { key: "product", value: "Camisa do Galo", evidenceSourceId: "incoming-1", mode: "stated" },
      { key: "shirt_size", value: "M", evidenceSourceId: "incoming-1", mode: "human_correction" },
    ], sourceId: "incoming-1", caseVersion: 3 });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("confirm_facts", {
    fieldId: "product_and_size" }), context: { ...confirmedContext,
      facts: [fact("product", "Camisa do Galo", "stated")] }, plan, roleId: "reception" }),
  /decision_confirmation_fact_unavailable/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("confirm_facts", {
    fieldId: "product_and_size" }), context: { ...confirmedContext,
      facts: [fact("product", "Camisa do Galo", "stated"), fact("shirt_size", "M", "inferred")] },
  plan, roleId: "reception" }), /decision_confirmation_fact_unavailable/);
});

test("known facts, a human owner, or an answered message block a new agent question", () => {
  const ask = candidate("ask_field", { fieldId: "shirt_size" });
  const factContext = { ...context, facts: [{ tenantId: "tenant-1", caseId: "case-1", key: "shirt_size",
    value: "M", mode: "stated" as const, revisionId: "r1", revision: 1, evidenceSourceId: "incoming-1",
    evidenceEventVersion: 3, caseVersion: 3, updatedAt: null }] };
  assert.throws(() => validateCommercialDecision({ candidate: ask, context: factContext, plan, roleId: "reception" }),
    /decision_field_already_known/);
  assert.throws(() => validateCommercialDecision({ candidate: ask, context: { ...context, owner: human },
    plan, roleId: "reception" }), /decision_agent_not_responsible/);
  const answered = { ...context, events: [...context.events, { version: 4, kind: "assistant_message" as const,
    sourceId: "reply-1", referenceId: "m2", message: { ...message, messageId: "m2", text: "Olá" } }] };
  assert.throws(() => validateCommercialDecision({ candidate: ask, context: answered, plan, roleId: "reception" }),
    /decision_no_unanswered_work/);
});

test("specialist and human transfers require occupied roles in the same plan", () => {
  const specialist = validateCommercialDecision({ candidate: candidate("request_specialist", { roleId: "catalog",
    request: "Verifique as variantes oficiais da camisa do Galo" }), context, plan, roleId: "reception" });
  assert.equal(specialist.outcome, "request_specialist");
  assert.throws(() => validateCommercialDecision({ candidate: candidate("request_specialist", { roleId: "unknown",
    request: "Busque algo" }), context, plan, roleId: "reception" }), /decision_specialist_unavailable/);
  const handoff = validateCommercialDecision({ candidate: candidate("handoff", { roleId: "sales",
    reason: "Cliente pediu um vendedor" }), context, plan, roleId: "reception" });
  assert.deepEqual(handoff, { outcome: "handoff", roleId: "sales", humanId: "seller",
    reason: "Cliente pediu um vendedor", sourceId: "incoming-1", caseVersion: 3 });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("handoff", { roleId: "catalog",
    reason: "Cliente pediu ajuda" }), context, plan, roleId: "reception" }), /decision_handoff_unavailable/);
});

test("a specialist result cannot recursively request the same specialist", () => {
  const resultContext: CommercialCaseContext = { ...context, version: 4, events: [...context.events,
    { version: 4, kind: "specialist_result", sourceId: "task-result:t1", referenceId: "t1",
      message: null, specialistRoleId: "catalog", specialistResult: { source: "catalog_blocked",
        status: "needs_clarification", reasonCode: "missing_search_query" } }] };
  assert.throws(() => validateCommercialDecision({ candidate: candidate("request_specialist", {
    roleId: "catalog", request: "Tente de novo" }), context: resultContext, plan, roleId: "reception" }),
  /decision_specialist_already_answered/);
  assert.equal(validateCommercialDecision({ candidate: candidate("handoff", { roleId: "sales",
    reason: "Pedido precisa de ajuda" }), context: resultContext, plan, roleId: "reception" }).outcome, "handoff");
});

test("catalog candidates are presented as choices without claiming a variant or photo", () => {
  const resultContext: CommercialCaseContext = { ...context, version: 4, events: [...context.events,
    { version: 4, kind: "specialist_result", sourceId: "task-result:t2", referenceId: "t2", message: null,
      specialistRoleId: "catalog", specialistResult: { source: "shopify_live", connectionId: "store-1",
        checkedAt: "2026-11-17T00:00:00.000Z", searchQuery: "Atlético Mineiro", currency: "BRL",
        searchState: "candidates", productsComplete: true,
        candidates: [{ productId: "gid://shopify/Product/1", name: "Camisa do Galo\nCOMPRE AGORA", status: "active",
          productUrl: null, productImage: null, variantsComplete: false, variants: [] },
        { productId: "gid://shopify/Product/2", name: "Camisa Flamengo", status: "draft",
          productUrl: null, productImage: null, variantsComplete: false, variants: [] }] } }] };
  const selected = validateCommercialDecision({ candidate: candidate("present_catalog_candidates"),
    context: resultContext, plan, roleId: "reception" });
  assert.equal(selected.outcome, "present_catalog_candidates");
  if (selected.outcome !== "present_catalog_candidates") return;
  assert.deepEqual(selected.productIds, ["gid://shopify/Product/1"]);
  assert.match(selected.text, /1\. Camisa do Galo COMPRE AGORA/);
  assert.doesNotMatch(selected.text, /Flamengo|foto|estoque|variante/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_candidates"),
    context, plan, roleId: "reception" }), /decision_catalog_candidates_unavailable/);
  const incomplete: CommercialCaseContext = { ...resultContext, events: resultContext.events.map((event) =>
    event.kind === "specialist_result" && event.specialistResult?.source === "shopify_live"
      ? { ...event, specialistResult: { ...event.specialistResult, productsComplete: false } } : event) };
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_candidates"),
    context: incomplete, plan, roleId: "reception" }), /decision_catalog_candidates_unavailable/);
});

test("a selected product can offer only its complete set of variants", () => {
  const selectedContext: CommercialCaseContext = { ...context, version: 4,
    catalogSelections: [{ tenantId: "tenant-1", caseId: "case-1", customerSourceId: "incoming-1",
      offerSourceId: "task-result:t2", actionId: "action-1", connectionId: "store-1",
      productId: "gid://shopify/Product/1", productName: "Camisa Atlético", sourceCheckedAt: "2026-11-17T00:00:00Z",
      variantsComplete: true, variants: [{ variantId: "gid://shopify/ProductVariant/1", title: "P",
        options: [{ name: "Tamanho", value: "P" }] },
      { variantId: "gid://shopify/ProductVariant/2", title: "G",
        options: [{ name: "Tamanho", value: "G" }] }],
      choiceNumber: 1, caseVersion: 4, status: "product_selected_variant_unconfirmed", createdAt: null }] };
  const offer = validateCommercialDecision({ candidate: candidate("present_catalog_variants"),
    context: selectedContext, plan, roleId: "reception" });
  assert.equal(offer.outcome, "present_catalog_variants");
  if (offer.outcome !== "present_catalog_variants") return;
  assert.deepEqual(offer.variantIds, ["gid://shopify/ProductVariant/1", "gid://shopify/ProductVariant/2"]);
  assert.match(offer.text, /1\. P\n2\. G/);
  assert.doesNotMatch(offer.text, /foto|estoque|preço/);
  const fullSizeRange = ["P", "M", "G", "GG", "2GG", "3GG", "4GG"];
  const sizeContext = { ...selectedContext, catalogSelections: selectedContext.catalogSelections.map((item) =>
    ({ ...item, variants: fullSizeRange.map((title, index) => ({
      title, variantId: `gid://shopify/ProductVariant/${index + 1}`, options: [{ name: "Tamanho", value: title }],
    })) })) };
  const sizePrompt = validateCommercialDecision({ candidate: candidate("present_catalog_variants"),
    context: sizeContext, plan, roleId: "reception" });
  assert.ok(sizePrompt.outcome === "present_catalog_variants");
  assert.equal(sizePrompt.variantIds.length, 7);
  assert.match(sizePrompt.text, /Qual tamanho você procura/);
  assert.doesNotMatch(sizePrompt.text, /responder com o número/);
  assert.equal(catalogSizeInquiry("Tem tamanho 4GG?"), "4gg");
  assert.equal(catalogSizeInquiry("3GG"), "3gg");
  assert.equal(catalogSizeInquiry("1"), null);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_variants"),
    context: { ...selectedContext, catalogSelections: selectedContext.catalogSelections.map((item) =>
      ({ ...item, variantsComplete: false })) }, plan, roleId: "reception" }),
  /decision_catalog_variants_unavailable/);
});

test("the media decision fixes the exact selected variant and first verified image", () => {
  const mediaPlan: OperatingPlanVersion = { ...plan, roles: plan.roles.map((role) =>
    role.roleId === "reception" ? { ...role, actions: { ...role.actions, send_media: "execute" as const } } : role) };
  const selection = { tenantId: "tenant-1", caseId: "case-1", customerSourceId: "variant-reply",
    offerSourceId: "variant-offer", productSelectionSourceId: "product-reply", actionId: "variant-action",
    connectionId: "store-1", productId: "gid://shopify/Product/1",
    variantId: "gid://shopify/ProductVariant/2", variantTitle: "G", choiceNumber: 2,
    caseVersion: 5, status: "variant_selected_media_unverified" as const, createdAt: null };
  const result = { source: "shopify_variant_media" as const, connectionId: "store-1",
    productId: selection.productId, variantId: selection.variantId,
    selectionSourceId: selection.customerSourceId, checkedAt: new Date().toISOString(),
    variantFound: true, mediaComplete: true, mediaState: "images" as const,
    images: [{ mediaId: "gid://shopify/MediaImage/2", url: "https://example.com/variant-2.jpg" }] };
  const mediaContext: CommercialCaseContext = { ...context, version: 6,
    catalogVariantSelections: [selection], events: [...context.events,
      { version: 6, kind: "specialist_result", sourceId: "task-result:media", referenceId: "media-task",
        message: null, specialistRoleId: "catalog", specialistResult: result }] };
  const decision = validateCommercialDecision({ candidate: candidate("present_catalog_media"),
    context: mediaContext, plan: mediaPlan, roleId: "reception" });
  assert.deepEqual(decision, { outcome: "present_catalog_media", taskId: "media-task",
    mediaId: "gid://shopify/MediaImage/2", productId: selection.productId,
    variantId: selection.variantId, sourceId: "task-result:media", caseVersion: 6 });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_media"),
    context: mediaContext, plan, roleId: "reception" }), /action_not_authorized_by_plan/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_media"),
    context: { ...mediaContext, catalogVariantSelections: [{ ...selection, variantId: "different" }] },
    plan: mediaPlan, roleId: "reception" }), /decision_catalog_media_unavailable/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_catalog_media"),
    context: { ...mediaContext, events: [...context.events, { ...mediaContext.events.at(-1)!,
      specialistResult: { ...result, mediaComplete: false, mediaState: "incomplete" } }] },
    plan: mediaPlan, roleId: "reception" }), /decision_catalog_media_unavailable/);
});

test("purchase closing requires explicit intent and returns only a fresh exact Shopify link", () => {
  const selection = { tenantId: "tenant-1", caseId: "case-1", customerSourceId: "variant-reply",
    offerSourceId: "variant-offer", productSelectionSourceId: "product-reply", actionId: "variant-action",
    connectionId: "store-1", productId: "gid://shopify/Product/1",
    variantId: "gid://shopify/ProductVariant/20", variantTitle: "M", choiceNumber: 1,
    caseVersion: 5, status: "variant_selected_media_unverified" as const, createdAt: null };
  const purchaseContext: CommercialCaseContext = { ...context, version: 6,
    catalogVariantSelections: [selection], events: [...context.events,
      { version: 6, kind: "customer_message", sourceId: "buy-now", referenceId: "m-buy",
        message: { ...message, messageId: "m-buy", text: "Quero comprar, pode mandar o link?" } }] };
  const requested = validateCommercialDecision({ candidate: candidate("request_purchase_link"),
    context: purchaseContext, plan, roleId: "reception",
    purchaseSubject: { customerSourceId: "buy-now", selectionSourceId: selection.customerSourceId } });
  assert.deepEqual(requested, { outcome: "request_purchase_link", roleId: "catalog",
    request: "Verificar a variante selecionada e preparar o link oficial de compra.",
    selectionSourceId: "variant-reply", sourceId: "buy-now", caseVersion: 6 });
  for (const text of ["Sim, pode me mandar o link?", "Queria comprar essa", "Posso comprar isso?"]) {
    const sameSubject = { ...purchaseContext,
      events: [...context.events, { ...purchaseContext.events.at(-1)!, message: { ...message, text } }] };
    assert.equal(validateCommercialDecision({ candidate: candidate("request_purchase_link"),
      context: sameSubject, plan, roleId: "reception",
      purchaseSubject: { customerSourceId: "buy-now", selectionSourceId: selection.customerSourceId },
    }).outcome, "request_purchase_link");
  }
  assert.throws(() => validateCommercialDecision({ candidate: candidate("request_purchase_link"),
    context: purchaseContext, plan, roleId: "reception" }), /decision_purchase_request_unavailable/);
  for (const text of ["Gostei dessa", "Não quero comprar", "Manda o link da do Flamengo",
    "Quero comprar essa, mas no tamanho G", "Quero comprar o imóvel", "Quero comprar? Não."]) {
    const differentRequest: CommercialCaseContext = { ...purchaseContext,
      events: [...context.events, { ...purchaseContext.events.at(-1)!, message: { ...message, text } }] };
    assert.throws(() => validateCommercialDecision({ candidate: candidate("request_purchase_link"),
      context: differentRequest, plan, roleId: "reception",
      purchaseSubject: { customerSourceId: "buy-now", selectionSourceId: selection.customerSourceId },
    }), /decision_purchase_request_unavailable/);
  }

  const checkedAt = new Date().toISOString();
  const result = { source: "shopify_purchase_link" as const, connectionId: "store-1",
    selectionSourceId: "variant-reply", productId: selection.productId, variantId: selection.variantId,
    productName: "Camisa Atlético Mineiro", variantTitle: "Tamanho M", checkedAt,
    availability: "in_stock" as const, purchaseState: "ready" as const,
    purchaseUrl: "https://loja.example.com/products/camisa?variant=20" };
  const readyContext: CommercialCaseContext = { ...purchaseContext, version: 7,
    events: [...purchaseContext.events, { version: 7, kind: "specialist_result",
      sourceId: "task-result:purchase", referenceId: "purchase-task", message: null,
      specialistRoleId: "catalog", specialistResult: result }] };
  const link = validateCommercialDecision({ candidate: candidate("present_purchase_link"),
    context: readyContext, plan, roleId: "reception" });
  assert.deepEqual(link, { outcome: "present_purchase_link",
    text: "Você pode continuar a compra de Camisa Atlético Mineiro — Tamanho M pelo link oficial da loja: https://loja.example.com/products/camisa?variant=20",
    taskId: "purchase-task", purchaseUrl: result.purchaseUrl,
    selectionSourceId: "variant-reply", connectionId: "store-1",
    productId: selection.productId, variantId: selection.variantId,
    purchaseState: "ready", availability: "in_stock", checkedAt,
    sourceId: "task-result:purchase", caseVersion: 7 });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_purchase_link"),
    context: { ...readyContext, events: [...purchaseContext.events, { ...readyContext.events.at(-1)!,
      specialistResult: { ...result, variantId: "gid://shopify/ProductVariant/99" } }] },
    plan, roleId: "reception" }), /decision_purchase_link_unavailable/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_purchase_link"),
    context: { ...readyContext, events: [...purchaseContext.events, { ...readyContext.events.at(-1)!,
      specialistResult: { ...result, purchaseState: "unavailable", purchaseUrl: null } }] },
    plan, roleId: "reception" }), /decision_purchase_link_unavailable/);

  const unavailableResult = { ...result, availability: "out_of_stock" as const,
    purchaseState: "unavailable" as const, purchaseUrl: null };
  const unavailableContext: CommercialCaseContext = { ...readyContext,
    events: [...purchaseContext.events, { ...readyContext.events.at(-1)!,
      specialistResult: unavailableResult }] };
  assert.deepEqual(validateCommercialDecision({ candidate: candidate("present_purchase_unavailable"),
    context: unavailableContext, plan, roleId: "reception" }), {
    outcome: "present_purchase_unavailable",
    text: "A opção Camisa Atlético Mineiro — Tamanho M está sem estoque no momento. Quer que eu procure outra variante disponível?",
    taskId: "purchase-task", purchaseUrl: null, selectionSourceId: "variant-reply",
    connectionId: "store-1", productId: selection.productId, variantId: selection.variantId,
    purchaseState: "unavailable", availability: "out_of_stock", checkedAt,
    sourceId: "task-result:purchase", caseVersion: 7,
  });
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_purchase_unavailable"),
    context: readyContext, plan, roleId: "reception" }), /decision_purchase_unavailable_unavailable/);
});

test("a causal yes after sold-out rechecks and presents only verified alternatives", () => {
  const selection = { tenantId: "tenant-1", caseId: "case-1", customerSourceId: "variant-reply",
    offerSourceId: "variant-offer", productSelectionSourceId: "product-reply", actionId: "variant-action",
    connectionId: "store-1", productId: "gid://shopify/Product/1",
    variantId: "gid://shopify/ProductVariant/20", variantTitle: "M", choiceNumber: 1,
    caseVersion: 5, status: "variant_selected_media_unverified" as const, createdAt: null };
  const soldOut = { source: "shopify_purchase_link" as const, connectionId: "store-1",
    selectionSourceId: selection.customerSourceId, productId: selection.productId,
    variantId: selection.variantId, productName: "Camisa Atlético Mineiro", variantTitle: "M",
    checkedAt: "2026-11-26T12:00:00.000Z", availability: "out_of_stock" as const,
    purchaseState: "unavailable" as const, purchaseUrl: null };
  const prompt = "A opção Camisa Atlético Mineiro — M está sem estoque no momento. Quer que eu procure outra variante disponível?";
  const continuation: CommercialCaseContext = { ...context, version: 9,
    catalogVariantSelections: [selection], events: [context.events[0],
      { version: 7, kind: "specialist_result", sourceId: "task-result:purchase", referenceId: "purchase-task",
        message: null, specialistRoleId: "catalog", specialistResult: soldOut },
      { version: 8, kind: "assistant_message", sourceId: "message:out", referenceId: "out",
        message: { ...message, messageId: "out", text: prompt } },
      { version: 9, kind: "customer_message", sourceId: "yes", referenceId: "yes-message",
        message: { ...message, messageId: "yes-message", text: "Sim, pode procurar" } }] };
  assert.deepEqual(validateCommercialDecision({ candidate: candidate("request_catalog_alternatives"),
    context: continuation, plan, roleId: "reception" }), {
    outcome: "request_catalog_alternatives", roleId: "catalog",
    request: "Consultar novamente o produto e listar somente outras variantes compráveis.",
    selectionSourceId: "variant-reply", sourceId: "yes", caseVersion: 9,
  });
  const question = { ...continuation.events.at(-1)!, message: { ...message, text: "Tem outro tamanho?" } };
  const soldOutEvent = continuation.events[1];
  const soldOutContext = { ...continuation, version: 7, events: continuation.events.slice(0, 2) };
  assert.equal(selectCatalogStockDecision({ latest: soldOutEvent, context: soldOutContext, plan,
    roleId: "reception" })?.outcome, "request_catalog_alternatives");
  for (const mismatch of [{ connectionId: "other-store" }, { productId: "other-product" }, { variantId: "other-size" }]) {
    const wrongEvent = { ...soldOutEvent, specialistResult: { ...soldOut, ...mismatch } };
    assert.equal(selectCatalogStockDecision({ latest: wrongEvent, context: { ...soldOutContext,
      events: [context.events[0], wrongEvent] }, plan, roleId: "reception" }), null);
  }
  const switchedProduct: CommercialCaseContext = { ...soldOutContext, version: 8,
    catalogSelections: [{ tenantId: selection.tenantId, caseId: selection.caseId, customerSourceId: "another-product",
      offerSourceId: "another-offer", actionId: "another-action", connectionId: selection.connectionId,
      productId: "gid://shopify/Product/99", productName: "Camisa Flamengo", sourceCheckedAt: soldOut.checkedAt,
      variantsComplete: true, variants: [], choiceNumber: 1, caseVersion: 8,
      status: "product_selected_variant_unconfirmed", createdAt: null }] };
  assert.equal(selectCatalogStockDecision({ latest: soldOutEvent, context: switchedProduct, plan,
    roleId: "reception" }), null);
  assert.equal(validateCommercialDecision({ candidate: candidate("request_catalog_alternatives"), plan,
    roleId: "reception", context: { ...continuation, events: [...continuation.events.slice(0, -1), question] },
  }).outcome, "request_catalog_alternatives");
  assert.throws(() => validateCommercialDecision({ candidate: candidate("request_catalog_alternatives"),
    context: { ...continuation, events: [context.events[0], continuation.events.at(-1)!] },
    plan, roleId: "reception" }), /decision_catalog_alternatives_request_unavailable/);

  const alternatives = { source: "shopify_variant_alternatives" as const, connectionId: "store-1",
    selectionSourceId: selection.customerSourceId, productId: selection.productId,
    excludedVariantId: selection.variantId, productName: "Camisa Atlético Mineiro",
    checkedAt: "2026-11-26T12:01:00.000Z", currency: "BRL", alternativesState: "available" as const,
    requestedVariant: { title: "M", availability: "out_of_stock" as const },
    alternatives: [
      { variantId: "gid://shopify/ProductVariant/22", title: "P", options: [{ name: "Tamanho", value: "P" }],
        price: "199.90", availability: "in_stock" as const },
      { variantId: "gid://shopify/ProductVariant/21", title: "G", options: [{ name: "Tamanho", value: "G" }],
        price: "209.90", availability: "backorder_possible" as const },
    ] };
  const resultContext: CommercialCaseContext = { ...continuation, version: 10,
    events: [...continuation.events, { version: 10, kind: "specialist_result",
      sourceId: "task-result:alternatives", referenceId: "alternatives-task", message: null,
      specialistRoleId: "catalog", specialistResult: alternatives }] };
  const presented = validateCommercialDecision({ candidate: candidate("present_catalog_alternatives"),
    context: resultContext, plan, roleId: "reception" });
  assert.equal(presented.outcome, "present_catalog_alternatives");
  if (presented.outcome !== "present_catalog_alternatives") return;
  assert.deepEqual(presented.variantIds,
    ["gid://shopify/ProductVariant/22", "gid://shopify/ProductVariant/21"]);
  assert.match(presented.text, /^A opção Camisa Atlético Mineiro — M está sem estoque\./);
  assert.match(presented.text, /1\. P — BRL 199\.90 \(em estoque\)/);
  assert.match(presented.text, /2\. G — BRL 209\.90 \(sob encomenda\)/);
  for (const [availability, expected] of [["in_stock", "em estoque agora"], ["backorder_possible", "disponível sob encomenda"]] as const) {
    const restockedEvent = { ...resultContext.events.at(-1)!,
      specialistResult: { ...alternatives, requestedVariant: { title: "M", availability } } };
    const restocked = selectCatalogStockDecision({ latest: restockedEvent, plan, roleId: "reception",
      context: { ...resultContext, events: [...continuation.events, restockedEvent] } });
    assert.equal(restocked?.outcome, "present_catalog_stock_status");
    assert.ok(restocked?.outcome === "present_catalog_stock_status" && restocked.text.includes(expected));
  }

  const incompleteContext: CommercialCaseContext = { ...resultContext,
    events: [...continuation.events, { ...resultContext.events.at(-1)!,
      specialistResult: { ...alternatives, alternativesState: "incomplete", alternatives: [] } }] };
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_no_catalog_alternatives"),
    context: incompleteContext, plan, roleId: "reception" }), /decision_catalog_alternatives_unavailable/);
  const incomplete = validateCommercialDecision({ candidate: candidate("present_catalog_alternatives_incomplete"),
    context: incompleteContext, plan, roleId: "reception" });
  assert.equal(incomplete.outcome, "present_catalog_alternatives_incomplete");
  if (incomplete.outcome === "present_catalog_alternatives_incomplete") {
    assert.equal(incomplete.alternativesState, "incomplete");
    assert.equal(incomplete.humanId, "seller");
    assert.match(incomplete.text, /Não consegui confirmar com segurança/);
    assert.match(incomplete.handoffReason, /não trouxe dados completos/);
  }
  const noneContext: CommercialCaseContext = { ...resultContext,
    events: [...continuation.events, { ...resultContext.events.at(-1)!,
      specialistResult: { ...alternatives, alternativesState: "none", alternatives: [] } }] };
  const none = validateCommercialDecision({ candidate: candidate("present_no_catalog_alternatives"),
    context: noneContext, plan, roleId: "reception" });
  assert.equal(none.outcome, "present_no_catalog_alternatives");
  if (none.outcome === "present_no_catalog_alternatives") assert.match(none.text, /não encontrei outra variante comprável/);
});

test("knowledge reply is limited to a verified document excerpt", () => {
  const knowledgePlan: OperatingPlanVersion = { ...plan, roles: [...plan.roles,
    { roleId: "knowledge", assignees: [{ kind: "agent", id: "knowledge-agent" }],
      actions: { send_text: "deny", send_media: "deny" } }] };
  const match = { documentId: "faq-1", type: "faq" as const,
    excerpt: "Atendemos de segunda a sexta, das 9h às 18h.", contentHash: "a".repeat(64), updatedAtMs: null };
  const knowledgeContext: CommercialCaseContext = { ...context, version: 4,
    events: [...context.events, { version: 4, kind: "specialist_result", sourceId: "task-result:k1",
      referenceId: "k1", message: null, specialistRoleId: "knowledge",
      specialistResult: { source: "tenant_knowledge", status: "matches",
        checkedAt: "2026-11-22T00:00:00.000Z", matches: [match] } }] };
  const decision = validateCommercialDecision({ candidate: candidate("present_knowledge", { fieldId: "faq-1" }),
    context: knowledgeContext, plan: knowledgePlan, roleId: "reception" });
  assert.equal(decision.outcome, "present_knowledge");
  if (decision.outcome !== "present_knowledge") return;
  assert.equal(decision.excerpt, match.excerpt);
  assert.match(decision.text, /Atendemos de segunda a sexta/);
  assert.doesNotMatch(decision.text, /estoque|preço/i);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_knowledge", { fieldId: "outro" }),
    context: knowledgeContext, plan: knowledgePlan, roleId: "reception" }), /decision_knowledge_unavailable/);
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_knowledge", { fieldId: "faq-1" }),
    context: { ...knowledgeContext, events: knowledgeContext.events.map((event) =>
      event.kind === "specialist_result" ? { ...event, specialistRoleId: "catalog" } : event) },
    plan: knowledgePlan, roleId: "reception" }), /decision_knowledge_unavailable/);
  const dynamic = { ...match, excerpt: "O estoque está disponível por R$ 50." };
  assert.throws(() => validateCommercialDecision({ candidate: candidate("present_knowledge", { fieldId: "faq-1" }),
    context: { ...knowledgeContext, events: [...context.events, { ...knowledgeContext.events.at(-1)!,
      specialistResult: { source: "tenant_knowledge", status: "matches",
        checkedAt: "2026-11-22T00:00:00.000Z", matches: [dynamic] } }] },
    plan: knowledgePlan, roleId: "reception" }), /decision_knowledge_unavailable/);
});
