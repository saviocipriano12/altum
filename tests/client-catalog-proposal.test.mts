import test from "node:test";
import assert from "node:assert/strict";
import { catalogBrowseContext, catalogBrowseHref, catalogDetailHref, catalogProposalHref, catalogProposalOffer } from "../lib/client-catalog-navigation.ts";
import { catalogProposalDraft } from "../lib/client-catalog-proposal.ts";

test("return links restore the search while proposal links carry only a scoped offer ID", () => {
  const context = catalogBrowseContext(new URLSearchParams("q=mesa+para+dois&tipo=produto&disponibilidade=available&next=https://example.invalid"));
  const path = catalogProposalHref("tenant-a", "item:8", context);
  const params = new URL(path, "https://cyprian.invalid").searchParams;
  assert.equal(catalogProposalOffer(params, "tenant-a"), "item:8");
  assert.equal(catalogProposalOffer(params, "tenant-b"), null);
  assert.equal(params.get("create"), "proposal");
  assert.equal(params.has("next"), false);
  assert.equal(catalogBrowseHref("tenant-a", catalogBrowseContext(params)), "/cliente/painel/produtos-servicos?tenantId=tenant-a&q=mesa+para+dois&tipo=produto&disponibilidade=available");
  assert.match(catalogDetailHref("tenant-a", "../b", context), /^\/cliente\/painel\/produtos-servicos\?/);
});

test("an explicit zero price differs from no price, a range or another currency", () => {
  const offer = { id: "item:8", type: "catalog", productName: "Mesa" };
  assert.equal(catalogProposalDraft({ ...offer, priceFrom: 0 }).amount, "0");
  assert.equal(catalogProposalDraft({ ...offer, priceTo: 65.25 }).amount, "65.25");
  assert.equal(catalogProposalDraft({ ...offer, priceFrom: 65, priceTo: 80 }).amount, "");
  assert.equal(catalogProposalDraft({ ...offer, priceFrom: 65, currency: "USD" }).amount, "");
  assert.equal(catalogProposalDraft({ ...offer, priceFrom: 0.001 }).amount, "");
  assert.equal(catalogProposalDraft(offer).amount, "");
  assert.match(catalogProposalDraft(offer).scope, /Sem preço cadastrado/);
});

test("a proposal draft captures the name, price and terms at the time it is prepared", () => {
  const offer = { id: "item:8", type: "catalog", productName: "Mesa", priceFrom: 499, inventoryQuantity: 3, sku: "M02", paymentConditions: "50% de entrada", stockDelivery: "Retirada" };
  const original = catalogProposalDraft(offer);
  offer.priceFrom = 550;
  offer.stockDelivery = "Entrega";
  assert.equal(original.name, "Mesa");
  assert.equal(original.amount, "499");
  assert.match(original.scope, /M02/);
  assert.match(original.scope, /50% de entrada/);
  assert.match(original.scope, /Retirada/);
  assert.equal(catalogProposalDraft(offer).amount, "550");
});
