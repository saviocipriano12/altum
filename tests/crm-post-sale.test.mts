import assert from "node:assert/strict";
import test from "node:test";
import { hasPostSaleAutomation, isPostSaleWon, latestPostSaleOrder, openPostSaleTask,
  postSaleOrderNeedsReview, postSaleOrderState } from "../lib/crm-post-sale.ts";

test("checks the confirmed stage and excludes an open negotiation", () => {
  assert.equal(isPostSaleWon("closed_won"), true);
  assert.equal(isPostSaleWon("ganho"), true);
  assert.equal(isPostSaleWon("pago"), true);
  assert.equal(isPostSaleWon("venda_concluida"), true);
  assert.equal(isPostSaleWon("proposta"), false);
  assert.equal(isPostSaleWon(null), false);
});

test("shows fulfillment independently and holds follow-up while payment requires review", () => {
  const order = { id: "parcel", status: "open", fulfillmentStatus: "shipped" };
  assert.equal(postSaleOrderState({ ...order, paymentStatus: "pending" }), "shipped");
  for (const paymentStatus of ["pending", "authorized", "partially_paid", "partially_refunded", "failed", "expired", "refunded"]) {
    assert.equal(postSaleOrderNeedsReview({ ...order, paymentStatus }), true, paymentStatus);
  }
  assert.equal(postSaleOrderNeedsReview({ ...order, paymentStatus: "paid" }), false);
  assert.equal(postSaleOrderNeedsReview(order), false);
});

test("a newer purchase linked to another opportunity does not replace the current order", () => {
  const current = { id: "here", orderedAt: "2026-11-27T12:00Z", linkedToOpportunity: true };
  const other = { id: "there", orderedAt: "2026-11-28T12:00Z", linkedToOpportunity: false };
  assert.equal(latestPostSaleOrder([other, current]), current);
  assert.equal(latestPostSaleOrder([other]), undefined);
});

test("recognizes manual and Shopify follow-ups without suppressing a new task after completion", () => {
  const completed = { id: "old", type: "pos_venda", status: "done" };
  const unrelated = { id: "other", type: "follow_up", status: "pending" };
  const shopify = { id: "store", type: "follow_up", status: "pending", metadata: { workflow: "commercial_os_shopify_post_sale" } };
  assert.equal(openPostSaleTask([completed, unrelated, shopify]), shopify);
  assert.equal(openPostSaleTask([completed, unrelated, { ...shopify, status: "canceled" }]), undefined);
  assert.equal(openPostSaleTask([{ ...completed, status: "pending" }])?.id, "old");
});

test("review follows the latest order and a cancellation supersedes a stale delivered state", () => {
  const latest = { id: "current", orderedAt: "2026-11-29T10:00Z", journeyState: "delivered" as const, status: "cancelled" };
  const earlier = { id: "earlier", orderedAt: "2026-11-20T10:00Z", updatedAt: "2026-12-01T10:00Z", status: "delivered" };
  assert.equal(latestPostSaleOrder([earlier, latest]), latest);
  assert.equal(postSaleOrderState(latest), "cancelled");
  assert.equal(postSaleOrderNeedsReview(latest), true);
  assert.equal(postSaleOrderNeedsReview(earlier), false);
  assert.equal(postSaleOrderNeedsReview(undefined), false);
});

test("only pending post-purchase actions suppress scheduling", () => {
  assert.equal(hasPostSaleAutomation([{ type: "post_purchase_upsell", status: "pending" }]), true);
  assert.equal(hasPostSaleAutomation([{ type: "tracking_available", status: "pending" },
    { type: "post_purchase_upsell", status: "sent" }]), false);
});
