import test from "node:test";
import assert from "node:assert/strict";
import { catalogBatchError, catalogBatchMarker, catalogBatchPayload, catalogSkuKey, pasteCatalogRows, restoreCatalogRows } from "../lib/client-catalog-batch.ts";

test("retains invalid physical lines and parses the Brazilian price only when confirmed", () => {
  let sequence = 0;
  const [missingName, complete] = pasteCatalogRows("\n | Escritório | 99,90\nCadeira | Escritório | R$ 1.234,56 | Empresa | Assento | Encosto", () => `fixture-id-${++sequence}`);
  assert.equal(missingName.line, 2);
  assert.match(catalogBatchError(missingName, new Map()) || "", /nome/);
  assert.equal(complete.line, 3);
  assert.equal(complete.description, "Assento | Encosto");
  const payload = catalogBatchPayload(complete);
  assert.equal(payload.priceFrom, 1234.56);
  assert.ok(payload.tags.includes(catalogBatchMarker(complete.id)));
  assert.equal(catalogBatchPayload({ ...complete, price: "" }).priceFrom, null);
});

test("warns about duplicated SKU without changing its stored spelling", () => {
  const [row] = pasteCatalogRows("Cadeira", () => "fixture-id-one");
  const coded = { ...row, sku: " QA-77 " };
  assert.match(catalogBatchError(coded, new Map([[catalogSkuKey("qa-77"), 2]])) || "", /SKU/);
  assert.equal(catalogBatchPayload(coded).sku, "QA-77");
});

test("keeps unresolved publication receipts after restoring the tab", () => {
  const [row] = pasteCatalogRows("Cadeira", () => "fixture-id-one");
  const unconfirmed = { ...row, status: "unconfirmed" };
  assert.deepEqual(restoreCatalogRows(JSON.stringify([unconfirmed, { id: "not-a-row" }])), [unconfirmed]);
  assert.deepEqual(restoreCatalogRows("bad json"), []);
});
