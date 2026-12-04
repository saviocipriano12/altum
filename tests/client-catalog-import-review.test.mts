import test from "node:test";
import assert from "node:assert/strict";
import { catalogImportTags, normalizeCatalogImportItem } from "../lib/catalog-import.ts";
import { importCatalogKeys, importReviewWarnings, normalizeImportPreview, prepareImportPublication, restoreImportPublication } from "../lib/client-catalog-import-review.ts";

test("import receipts remain identifiable through the publication contract", () => {
  const [item] = normalizeImportPreview([{ name: "Cadeira", tags: Array.from({ length: 15 }, (_, index) => `tag-${index}`) }]);
  const id = "17fa3919-abf3-4c0f-8f61-20cadc86f19c";
  const prepared = prepareImportPublication("catalogo.csv", [item], () => id);
  const processed = normalizeCatalogImportItem(prepared.items[0]);
  assert.ok(processed);
  assert.ok(catalogImportTags(processed, "importacao-teste").includes(prepared.receipt.items[0].marker));
  assert.deepEqual(restoreImportPublication(JSON.stringify(prepared.receipt)), prepared.receipt);
  assert.equal(restoreImportPublication(JSON.stringify({ ...prepared.receipt, items: [] })), null);
});

test("duplicate review uses the server's identity and preview row identities are unique", () => {
  const preview = normalizeImportPreview([{ tempId: "repeated", name: "Luminária" }, { tempId: "repeated", name: "Luminaria" }, { name: "Mesa" }]);
  assert.equal(new Set(preview.map(item => item.tempId)).size, 3);
  const warnings = importReviewWarnings(preview, importCatalogKeys([{ type: "catalog", serviceKey: "mesa" }, { type: "faq", serviceKey: "luminaria" }]));
  assert.match(warnings.get(preview[0].tempId) || "", /repete/);
  assert.match(warnings.get(preview[2].tempId) || "", /já existe/i);
});
