import { catalogItemAvailability, catalogItemPrice } from "./client-catalog-display";
import type { CommercialOfferKind } from "./commercial-offer";

export type CatalogProposalOffer = {
  id: string; type: string; productName?: string | null; priceFrom?: number | null; priceTo?: number | null;
  currency?: string | null; paymentConditions?: string | null; stockDelivery?: string | null; schedulingRules?: string | null;
  duration?: string | null; warranty?: string | null; sku?: string | null; serviceKey?: string | null; description?: string | null;
  kind?: CommercialOfferKind; tags?: string[]; availability?: string; inventoryQuantity?: number | null;
  commercialReadiness?: { sellabilityReason?: string; sellable?: boolean };
};

export function catalogOfferConditions(offer: CatalogProposalOffer) {
  return [
    ["Pagamento", offer.paymentConditions],
    ["Entrega", offer.stockDelivery],
    ["Prazo", offer.duration],
    [offer.kind === "imovel" ? "Visitas" : "Agendamento", offer.schedulingRules],
    ["Garantia", offer.warranty],
  ].flatMap(([label, value]) => value?.trim() ? [{ label: label || "", value: value.trim() }] : []);
}

export function catalogProposalDraft(offer: CatalogProposalOffer) {
  const name = offer.productName?.trim() || "Oferta do catálogo";
  const amounts = [offer.priceFrom, offer.priceTo].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  const firstAmount = amounts[0];
  const preciseInCents = firstAmount !== undefined && Number(firstAmount.toFixed(2)) === firstAmount;
  const inReais = (offer.currency?.trim().toUpperCase() || "BRL") === "BRL";
  const amount = inReais && preciseInCents && amounts.every(value => value === firstAmount) ? String(firstAmount) : "";
  const code = offer.sku || offer.serviceKey;
  const scope = [
    `Oferta · ${name}${code ? ` (${code})` : ""}`,
    `Preço no catálogo · ${catalogItemPrice(offer)}`,
    `Disponibilidade · ${catalogItemAvailability(offer).label}`,
    ...catalogOfferConditions(offer).map(({ label, value }) => `${label} · ${value}`),
  ].join("\n").slice(0, 4000);

  return { name, amount, scope };
}
