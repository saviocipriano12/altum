
import test from "node:test";
import assert from "node:assert/strict";
import { applySelectedCatalogSize, catalogFollowup, catalogSearchPhrase, isCatalogTurn, selectedCatalogIntent, usableCommerceContext } from "../lib/shopify-conversation-catalog.ts";

const original = {
  connectionId: "fixture-shop",
  productId: "gid://shopify/Product/123",
  productName: "Camisa Aurora preta",
  selection: { Tamanho: "G", Cor: "Preta" },
  updatedAt: "2026-11-16T21:00:00.000Z",
};

test("an explicit correction changes only the requested option of the active product", () => {
  const input = "Na verdade GG";
  const intent = selectedCatalogIntent(input);
  assert.deepEqual(intent, { kind: "size", value: "GG" });
  assert.equal(isCatalogTurn(input, original), true);
  assert.equal(catalogFollowup(input, original).productId, original.productId);
  const next = applySelectedCatalogSize(original, "GG", "2026-11-16T21:01:00.000Z");
  assert.deepEqual(next.selection, { Tamanho: "GG", Cor: "Preta" });
  assert.equal(next.updatedAt, "2026-11-16T21:01:00.000Z");
  assert.equal(original.selection.Tamanho, "G");
  for (const unrelated of ["Na verdade quero a camisa do Flamengo GG", "P ou GG", "Não quero GG"]) {
    assert.equal(selectedCatalogIntent(unrelated), null);
    assert.equal(catalogFollowup(unrelated, original).productId, undefined);
  }
});

test("deferring and resuming a selected product preserves the context without a sales claim", () => {
  const deferred = catalogFollowup("Vou sair e volto depois", original).turn;
  assert.equal(deferred?.decision, "respond");
  assert.equal(deferred.nextAction, "aguardar_cliente");
  assert.deepEqual(deferred.context?.selection, original.selection);
  assert.equal(deferred.verifiedInventory, false);
  assert.equal(deferred.verifiedPrice, false);
  assert.equal(isCatalogTurn("Quero continuar com aquela opção", original), true);
  assert.equal(catalogFollowup("Quero continuar com aquela opção", original).productId, original.productId);
  assert.equal(catalogFollowup("Quero continuar com aquela opção", null).productId, undefined);
});

test("an older selection requires the explicit durable path and still has a time limit", () => {
  const threeDaysLater = Date.parse(original.updatedAt) + 3 * 86_400_000;
  assert.equal(usableCommerceContext(original, threeDaysLater), null);
  assert.equal(usableCommerceContext(original, threeDaysLater, 90 * 86_400_000)?.productId, original.productId);
  assert.equal(usableCommerceContext(original, Date.parse(original.updatedAt) + 91 * 86_400_000, 90 * 86_400_000), null);
});

test("price inquiry searches for the product and price or purchase follow-ups keep the current variant", () => {
  assert.equal(catalogSearchPhrase("Qual o preço da Aurora G?"), "aurora");
  for (const text of ["Quero comprar agora", "Ainda está aquele valor?"]) {
    assert.equal(isCatalogTurn(text, original), true);
    assert.equal(catalogFollowup(text, original).productId, original.productId);
    assert.equal(catalogFollowup(text, null).productId, undefined);
  }
  assert.equal(catalogFollowup("Vou pensar", original).turn?.status, "selection_deferred");
  assert.equal(catalogFollowup("Quero comprar a camisa do Flamengo", original).productId, undefined);
});

test("explicit requests for a purchase link follow only a selected product", () => {
  for (const text of ["Pode mandar o link direto do produto para comprar?", "Quero comprar, pode mandar o link?", "Manda o link dessa camisa."]) {
    assert.equal(isCatalogTurn(text, original), true);
    assert.equal(selectedCatalogIntent(text)?.kind, "purchase_link");
    assert.equal(catalogFollowup(text, original).productId, original.productId);
    const pending = { ...original, productId: "", pendingProducts: [{ id: original.productId, name: original.productName }] };
    assert.equal(catalogFollowup(text, pending).turn?.status, "purchase_selection");
  }
  for (const text of ["Manda o link", "Manda o link do site", "Manda o link da camisa do Flamengo", "Manda o link do comprovante"]) {
    assert.notEqual(selectedCatalogIntent(text)?.kind, "purchase_link");
    assert.equal(catalogFollowup(text, original).productId, undefined);
  }
});
