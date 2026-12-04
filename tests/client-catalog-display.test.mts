import assert from "node:assert/strict";
import test from "node:test";
import { catalogItemAvailability, catalogItemKind, catalogItemPrice, catalogItemSource, catalogTextMatch } from "../lib/client-catalog-display.ts";

test("name and product or service code can be found regardless of accents and case", () => {
  assert.equal(catalogTextMatch({ productName: "Luminária de mão", sku: "LX-12" }, "luminaria lx-12"), true);
  assert.equal(catalogTextMatch({ serviceKey: "INST-SP" }, "inst-sp"), true);
  assert.equal(catalogTextMatch({ productName: "Luminária" }, "outra"), false);
  assert.equal(catalogItemKind({ tags: ["tipo:imóvel"] }), "imovel");
  assert.equal(catalogItemKind({ kind: "servico" }), "servico");
});

test("availability distinguishes inventory, booking, backorders and disabled offers", () => {
  assert.equal(catalogItemAvailability({ inventoryQuantity: null }).label, "Estoque a confirmar");
  assert.equal(catalogItemAvailability({ inventoryQuantity: 0 }).label, "Sem estoque");
  assert.equal(catalogItemAvailability({ availability: "paused", inventoryQuantity: 5 }).label, "Indisponível");
  assert.equal(catalogItemAvailability({ kind: "servico" }).label, "Disponível");
  assert.equal(catalogItemAvailability({ inventoryQuantity: 0, commercialReadiness: { sellabilityReason: "backorder_confirmed" } }).label, "Sob encomenda");
});

test("missing prices, a zero price and ranges remain distinct", () => {
  assert.equal(catalogItemPrice({ priceFrom: null }), "Sem preço cadastrado");
  assert.match(catalogItemPrice({ priceFrom: 0, currency: "BRL" }), /0,00/);
  assert.match(catalogItemPrice({ priceFrom: 350, priceTo: 250, currency: "??" }), /250,00 a R\$\s350,00/);
});

test("store origin uses the integration marker rather than arbitrary matching product tags", () => {
  assert.deepEqual(catalogItemSource({ tags: ["ecommerce", "Loja Integrada"] }), { label: "Loja Integrada", fromStore: true });
  assert.deepEqual(catalogItemSource({ tags: ["Shopify", "origem:manual"] }), { label: "Cadastro manual", fromStore: false });
  assert.deepEqual(catalogItemSource({ tags: ["origem:csv"] }), { label: "Importado por planilha", fromStore: false });
});
