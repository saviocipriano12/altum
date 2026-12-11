import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { collectHandlerBaseline } from "../scripts/ai-rebuild/handler-baseline.mts";

process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
test("Shopify diagnostic exercises real handler/provider with faithful query fixtures and records failures without approving product", async () => {
  const lookupBefore = dns.lookup, fetchBefore = globalThis.fetch;
  const report = await collectHandlerBaseline({ shopify: true });
  assert.equal(dns.lookup, lookupBefore); assert.equal(globalThis.fetch, fetchBefore);
  assert.equal(report.sourceUnchanged, true); assert.deepEqual(report.blockedNetwork, []);
  assert.equal(report.paidModelCalls, 0); assert.equal(report.externalEffectsExecuted, false);
  assert.equal(report.passiveProbe.deliveryWhilePaused, 0);
  const catalog = report.catalogProbe!;
  assert.ok(catalog); assert.equal(catalog.turns.length, 9);
  assert.equal(new Set(catalog.turns.map(turn => turn.caseId)).size, 3);
  assert.ok(catalog.requests.length >= 6);
  assert.ok(catalog.requests.every(request => /^query AltumLive(?:Product|Catalog)\(/.test(request.query)));
  for (const caseId of ["purchase-link", "size-correction", "lookup-failure"]) {
    const selected = catalog.turns.find(turn => turn.caseId === caseId && turn.index === 1)!;
    assert.equal(selected.context?.productId, catalog.productId);
    assert.equal(selected.context?.selection?.Tamanho, caseId === "lookup-failure" ? "GG" : "G");
    assert.equal(selected.result.reason, "shopify_live_in_stock");
  }
  assert.ok(catalog.turns.every(turn => turn.stage === "captado"), "Consultation must not mark sale as won");
  const link = catalog.turns.find(turn => turn.caseId === "purchase-link" && turn.index === 2)!;
  assert.equal(link.result.reason, "shopify_live_purchase_link");
  assert.equal(link.interest?.variantId, "gid://shopify/ProductVariant/9011");
  assert.equal(link.requests.length, 1);
  assert.equal(link.requests[0].variables.id, catalog.productId);
  assert.equal(link.delivered.length, 1);
  assert.ok(link.delivered[0].text.includes(`${catalog.productUrl}?variant=9011`));
  assert.match(link.delivered[0].text, /R\$\s*169,90/);
  assert.doesNotMatch(link.delivered[0].text, /149,90|pagamento confirmado/);
  const lifecycle = catalog.purchaseLifecycle;
  assert.ok(lifecycle);
  assert.equal(lifecycle.pendingQuestionAfterLink, null);
  assert.equal(lifecycle.pending.status, 200, JSON.stringify(lifecycle.pending.body));
  assert.equal(lifecycle.paid.status, 200, JSON.stringify(lifecycle.paid.body));
  assert.equal(lifecycle.duplicate.status, 200, JSON.stringify(lifecycle.duplicate.body));
  assert.equal(lifecycle.pendingState.stage, "proposta");
  assert.equal(lifecycle.pendingState.paidOrders, 0);
  assert.equal(lifecycle.pendingState.paidTotal, 0);
  assert.deepEqual(lifecycle.pendingState.confirmations, []);
  assert.equal(lifecycle.pendingState.orders.length, 1);
  assert.equal(lifecycle.pendingState.orders[0].leadId, lifecycle.leadId);
  assert.equal(lifecycle.pendingState.orders[0].paymentStatus, "pending");
  assert.equal(lifecycle.paidState.stage, "ganho");
  assert.equal(lifecycle.paidState.paidOrders, 1);
  assert.equal(lifecycle.paidState.paidTotal, 169.9);
  assert.deepEqual(lifecycle.paidState.confirmations, [{ status: "done", chatId: lifecycle.chatId,
    messageId: "wamid.synthetic-purchase-confirmation-1" }]);
  assert.deepEqual(lifecycle.sentConfirmations, [{ recipient: "5511000000089", templateName: "qa_confirmacao_compra", params: ["#QA-9401"] }]);
  assert.deepEqual(lifecycle.paidState.orders, [{ ...lifecycle.pendingState.orders[0], paymentStatus: "paid" }]);
  assert.deepEqual(lifecycle.replayed, lifecycle.paidState);
  assert.equal(lifecycle.additionalMessages, 0);
  const failure = catalog.turns.find(turn => turn.caseId === "lookup-failure" && turn.index === 2)!;
  assert.ok(failure.requests.some(request => request.failed));
  assert.equal(failure.result.decision, "handoff");
  assert.ok(failure.delivered.every(item => !item.text.includes("está disponível")));
  assert.equal(catalog.directProductUrlDelivered, true);
  assert.equal(catalog.findings.some(item => item.id === "size_correction_not_applied"), !catalog.correctionRetained);
  const correction = catalog.turns.find(turn => turn.caseId === "size-correction" && turn.index === 2)!;
  if (correction.requests.some(request => String(request.variables.query).includes("title:verdade*"))) {
    assert.equal(correction.result.decision, "handoff", "Fixture must not return Aurora for a search for verdade");
  }
  assert.equal(report.acceptance.productReady, false); assert.equal(report.acceptance.liveShopifyTested, false);
});
