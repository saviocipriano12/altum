import assert from "node:assert/strict";
import test from "node:test";
import { presentCrmOrderPayment, summarizeCrmOrderPayments } from "../lib/crm-order-payment.ts";

const shipped = { journeyState: "shipped" as const, status: "created", fulfillmentStatus: "fulfilled", totalPrice: 100, currency: "BRL" };

test("shipping cannot change the financial label or enter the paid total", () => {
  const pending = { ...shipped, paymentStatus: "pending" };
  const paid = { ...shipped, paymentStatus: "PAID" };
  assert.equal(presentCrmOrderPayment(pending).label, "Pagamento pendente");
  assert.equal(presentCrmOrderPayment(paid).label, "Pagamento confirmado");
  assert.deepEqual(summarizeCrmOrderPayments([pending, paid], {}), { count: 1, amount: 100, scopedToLoadedOrders: true });
  assert.deepEqual(summarizeCrmOrderPayments([pending], { count: 0, amount: 0 }), { count: 0, amount: 0, scopedToLoadedOrders: false });
});

test("authorization, partial payment, full refund and missing financial status stay distinct", () => {
  assert.equal(presentCrmOrderPayment({ ...shipped, paymentStatus: "authorized" }).label, "Pagamento autorizado");
  assert.equal(presentCrmOrderPayment({ ...shipped, paymentStatus: "PARTIALLY_PAID" }).label, "Pagamento parcial");
  assert.equal(presentCrmOrderPayment({ ...shipped, paymentStatus: "refunded" }).label, "Estornado");
  assert.equal(presentCrmOrderPayment({ ...shipped, paymentStatus: "partially_refunded" }).label, "Estorno parcial");
  assert.equal(presentCrmOrderPayment({ ...shipped, status: "confirmed" }).label, "Pagamento a confirmar");
  assert.equal(presentCrmOrderPayment({ ...shipped, journeyState: "payment_confirmed" }).label, "Pagamento confirmado");
  assert.equal(presentCrmOrderPayment({ ...shipped, journeyState: "cancelled", paymentStatus: "paid" }).label, "Pagamento em revisão");
});

test("the summary omits a monetary total when the amount or currency is ambiguous", () => {
  const paid = { ...shipped, paymentStatus: "paid" };
  assert.deepEqual(summarizeCrmOrderPayments([{ ...paid, totalPrice: null }], {}), { count: 1, amount: null, scopedToLoadedOrders: true });
  assert.deepEqual(summarizeCrmOrderPayments([paid, { ...paid, currency: "USD" }], { count: 2, amount: 200 }), {
    count: 2, amount: null, scopedToLoadedOrders: false,
  });
});
