import assert from "node:assert/strict";
import test from "node:test";
import { catalogFormPriceValue, parseCatalogFormPrice, parseCatalogFormStock } from "../lib/client-catalog-input.ts";

test("editing an existing offer preserves decimal values", () => {
  for (const amount of [0, 49.9, 0.1234, 1.234, 1234.56]) {
    assert.equal(parseCatalogFormPrice(catalogFormPriceValue(amount)), amount);
  }
  assert.equal(parseCatalogFormPrice("49.90"), 49.90);
});

test("Brazilian currency, grouped thousands and prices on request stay distinct", () => {
  assert.equal(parseCatalogFormPrice("R$ 1.234,56"), 1234.56);
  assert.equal(parseCatalogFormPrice("1.234"), 1234);
  assert.equal(parseCatalogFormPrice(""), null);
  assert.equal(parseCatalogFormPrice("R$ 0,00"), 0);
  assert.equal(parseCatalogFormPrice("-49,90"), null);
  assert.equal(parseCatalogFormPrice("3,5,6"), null);
  assert.equal(parseCatalogFormPrice("49,90 reais"), null);
});

test("inventory accepts whole quantities including zero and leaves blank unknown", () => {
  assert.equal(parseCatalogFormStock("1.234"), 1234);
  assert.equal(parseCatalogFormStock("0"), 0);
  assert.equal(parseCatalogFormStock(""), null);
  assert.equal(parseCatalogFormStock("14.50"), null);
  assert.equal(parseCatalogFormStock("5,5"), null);
});
