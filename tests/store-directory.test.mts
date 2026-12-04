import assert from "node:assert/strict";
import { test } from "node:test";
import { activityForStore, activityState, storeDate, storeState, syncNotes,
  type StoreConnection } from "../app/cliente/painel/configuracoes/integracoes/store-directory.ts";

const store: StoreConnection = {
  id: "studio", provider: "shopify", providerLabel: "Shopify", displayName: "Estúdio",
  storeUrl: "https://studio.myshopify.com", storeId: "studio.myshopify.com",
  status: "active", connectionStatus: "connected", syncMode: "api",
  hasApiCredentials: true, webhookSecretMasked: "", lastEventAt: null,
  productCount: 0, orderCount: 0, cartCount: 0,
};

test("store activity keeps the connection ID even when two stores use the same provider", () => {
  const cancelled = { id: "cancelled-order", connectionId: store.id, status: "cancelled" };
  const other = { id: "other-order", connectionId: "studio-two", status: "paid" };
  assert.deepEqual(activityForStore([cancelled, other, { id: "legacy" }], store.id), [cancelled]);
  assert.deepEqual(activityState(cancelled.status, true), { label: "Cancelado", tone: "neutral" });
  assert.deepEqual(activityForStore(undefined, store.id), []);
});

test("credentials alone do not establish a completed initial sync or successful realtime events", () => {
  assert.equal(storeState(store).label, "Aguardando primeira sincronização");
  assert.equal(storeState({ ...store, lastSyncAt: "2026-12-04T18:00:00Z" }).label, "Conectada");
  assert.equal(storeState({ ...store, realtime: { active: 2, failed: 1, requested: 3, provisionedAt: null } }).label,
    "Eventos com pendências");
  assert.equal(storeState({ ...store, status: "paused" }).label, "Pausada");
  assert.equal(storeDate("invalid"), "");
});

test("partial result describes reported failures without guessing the count of unconfirmed orders", () => {
  assert.deepEqual(syncNotes({
    processed: 5, summary: { orders: 4, warnings: ["shopify_abandoned_checkouts_unavailable", "unknown_warning"] },
    webhookProvisioning: { failed: ["events/one", "events/two"] },
  }), [
    "A Shopify ainda não liberou o acesso aos checkouts abandonados.",
    "2 evento(s) em tempo real precisam de revisão.",
    "A plataforma retornou pendências. Confira os pedidos recebidos antes de tentar novamente.",
  ]);
  assert.deepEqual(syncNotes({ summary: { orders: 0 } }), []);
});
