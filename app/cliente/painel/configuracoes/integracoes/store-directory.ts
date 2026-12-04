import { commerceConnectionState } from "@/lib/shopify-connection";

export type StoreConnection = {
  id: string;
  provider: string | null;
  providerLabel: string;
  displayName: string;
  storeUrl: string;
  storeId: string;
  status: "draft" | "active" | "paused" | "error";
  connectionStatus: string;
  syncMode: string;
  hasApiCredentials?: boolean;
  oauthManaged?: boolean;
  realtime?: { requested: number; active: number; failed: number; provisionedAt: string | null };
  webhookSecretMasked: string;
  lastEventAt: string | null;
  lastSyncAt?: string | null;
  productCount: number;
  orderCount: number;
  cartCount: number;
};

export type StoreActivity = {
  id: string;
  connectionId?: string;
  name?: string;
  detail?: string;
  status?: string;
  totalPrice?: number | null;
  currency?: string;
  leadId?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type StoreDirectory = {
  connections: StoreConnection[];
  managedConnection?: { shopify?: boolean; nuvemshop?: boolean };
  recent?: {
    orders?: StoreActivity[];
    carts?: StoreActivity[];
    products?: StoreActivity[];
    actions?: StoreActivity[];
  };
};

export type StoreSyncResponse = {
  connectionId?: string;
  processed?: number;
  summary?: { products?: number; orders?: number; carts?: number; warnings?: string[] };
  webhookProvisioning?: { failed?: unknown[] } | null;
};

export function storeState(store: StoreConnection) {
  const state = commerceConnectionState(store);
  if (state.tone !== "success") return state;
  if (store.realtime?.failed) return { label: "Eventos com pendências", tone: "warning" as const };
  if (store.hasApiCredentials && !store.lastSyncAt) {
    return { label: "Aguardando primeira sincronização", tone: "info" as const };
  }
  return state;
}

export function activityForStore(items: StoreActivity[] | undefined, connectionId: string) {
  return (items || []).filter(item => item.connectionId === connectionId);
}

const activityLabels: Record<string, string> = {
  cancelled: "Cancelado", canceled: "Cancelado", paid: "Pago", refunded: "Reembolsado",
  partially_refunded: "Reembolso parcial", pending: "Pendente", failed: "Falhou", active: "Ativo",
  abandoned: "Abandonado", recovered: "Recuperado", fulfilled: "Enviado", unfulfilled: "A preparar",
  completed: "Concluído", done: "Concluído", dismissed: "Dispensado", authorized: "Autorizado",
  open: "Em aberto", closed: "Fechado", processing: "Em processamento",
};

export function activityState(status: string, forOrder = false) {
  const value = status.toLowerCase();
  const tone = ["paid", "done", "completed", "active", "fulfilled", "recovered"].includes(value) ? "success"
    : value === "failed" ? "danger" : value === "pending" || value === "abandoned" ? "warning" : "neutral";
  return { label: activityLabels[value] || (forOrder ? "Situação a confirmar" : status), tone } as const;
}

export function storeDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function storeMoney(value: number, currency?: string) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: /^[a-z]{3}$/i.test(currency || "") ? currency! : "BRL" });
}

export function syncNotes(result: StoreSyncResponse) {
  const warnings = new Set(result.summary?.warnings || []);
  const notes: string[] = [];
  if (warnings.delete("shopify_abandoned_checkouts_unavailable")) {
    notes.push("A Shopify ainda não liberou o acesso aos checkouts abandonados.");
  }
  if (result.webhookProvisioning?.failed?.length) {
    notes.push(`${result.webhookProvisioning.failed.length} evento(s) em tempo real precisam de revisão.`);
  }
  if (warnings.size) notes.push("A plataforma retornou pendências. Confira os pedidos recebidos antes de tentar novamente.");
  return notes;
}
