import { normalizeCommercialOfferCurrency, normalizeCommercialOfferKind, type CommercialOfferKind } from "./commercial-offer";

type CatalogDisplayItem = {
  kind?: CommercialOfferKind; tags?: string[]; availability?: string; inventoryQuantity?: number | null;
  productName?: string | null; sku?: string | null; serviceKey?: string | null; productCategory?: string | null;
  targetProfile?: string | null; content?: string; priceFrom?: number | null; priceTo?: number | null; currency?: string | null;
  commercialReadiness?: { sellabilityReason?: string; sellable?: boolean };
};

export const catalogKindLabels: Record<CommercialOfferKind, string> = {
  produto: "Produto", servico: "Serviço", plano: "Plano", pacote: "Pacote", imovel: "Imóvel",
};

function tagValue(tags: readonly string[], prefix: string) {
  return tags.find(tag => tag.toLowerCase().startsWith(prefix))?.slice(prefix.length).trim() || "";
}

export function catalogItemKind(item: CatalogDisplayItem) {
  return normalizeCommercialOfferKind(item.kind || tagValue(item.tags || [], "tipo:"));
}

const providerLabels: Record<string, string> = {
  shopify: "Shopify", nuvemshop: "Nuvemshop", woocommerce: "WooCommerce", vtex: "VTEX", tray: "Tray", loja_integrada: "Loja Integrada",
};

function searchKey(value: unknown) {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

export function catalogItemSource(item: CatalogDisplayItem) {
  const tags = item.tags || [];
  const source = tagValue(tags, "origem:");
  const markers = tags.map(searchKey);
  const explicitSource = searchKey(source);
  const rawProvider = [explicitSource, ...markers].map(tag => tag.replace(/\s+/g, "_")).find(tag => Object.hasOwn(providerLabels, tag));
  const store = markers.includes("ecommerce") || explicitSource === "ecommerce";
  const provider = store ? rawProvider : explicitSource.replace(/\s+/g, "_");
  if (provider && Object.hasOwn(providerLabels, provider)) {
    return { label: providerLabels[provider], fromStore: true };
  }
  if (store) return { label: "Loja integrada", fromStore: true };
  if (["csv", "planilha", "importacao"].includes(explicitSource) || markers.includes("importado")) {
    return { label: "Importado por planilha", fromStore: false };
  }
  if (source && explicitSource !== "manual") return { label: source, fromStore: false };
  return { label: "Cadastro manual", fromStore: false };
}

export function catalogTextMatch(item: CatalogDisplayItem, query: string) {
  const terms = searchKey(query).split(/\s+/).filter(Boolean);
  const searchable = searchKey([item.productName, item.sku, item.serviceKey, item.productCategory, item.targetProfile, item.content, ...(item.tags || [])].join(" "));
  return terms.every(term => searchable.includes(term));
}

export function catalogItemPrice(item: CatalogDisplayItem) {
  const from = typeof item.priceFrom === "number" && Number.isFinite(item.priceFrom) ? item.priceFrom : null;
  const to = typeof item.priceTo === "number" && Number.isFinite(item.priceTo) ? item.priceTo : null;
  if (from === null && to === null) return "Sem preço cadastrado";
  const format = new Intl.NumberFormat("pt-BR", { style: "currency", currency: normalizeCommercialOfferCurrency(item.currency) });
  if (from !== null && to !== null && from !== to) return `${format.format(Math.min(from, to))} a ${format.format(Math.max(from, to))}`;
  return format.format(from ?? to ?? 0);
}

export function catalogItemAvailability(item: CatalogDisplayItem) {
  const reason = item.commercialReadiness?.sellabilityReason;
  const isProduct = catalogItemKind(item) === "produto";
  const quantity = item.inventoryQuantity;
  if (reason === "out_of_stock" || (isProduct && quantity === 0 && reason !== "backorder_confirmed")) return { key: "unavailable", label: "Sem estoque", tone: "warning" } as const;
  if (item.availability === "paused" || reason === "paused" || item.commercialReadiness?.sellable === false) return { key: "unavailable", label: "Indisponível", tone: "warning" } as const;
  if (reason === "backorder_confirmed") return { key: "available", label: "Sob encomenda", tone: "info" } as const;
  if (item.availability === "seasonal") return { key: "seasonal", label: "Sazonal", tone: "info" } as const;
  if (isProduct && (reason === "stock_unconfirmed" || typeof quantity !== "number" || !Number.isFinite(quantity))) return { key: "unknown", label: "Estoque a confirmar", tone: "neutral" } as const;
  return { key: "available", label: "Disponível", tone: "success" } as const;
}
