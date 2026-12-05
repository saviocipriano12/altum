import { commercialRecordId } from "./client-commercial-navigation";
import { catalogKindLabels } from "./client-catalog-display";
import type { CommercialOfferKind } from "./commercial-offer";

const catalogPath = "/cliente/painel/produtos-servicos";
const proposalPath = "/cliente/painel/comercial";
const availabilityKeys = new Set(["available", "seasonal", "unknown", "unavailable"]);

export type CatalogBrowseContext = { search: string; kind: CommercialOfferKind | "all"; availability: string };

export function catalogBrowseContext(params: Pick<URLSearchParams, "get">): CatalogBrowseContext {
  const kind = params.get("tipo");
  const availability = params.get("disponibilidade") || "";
  return {
    search: (params.get("q") || "").trim().slice(0, 180),
    kind: kind && Object.hasOwn(catalogKindLabels, kind) ? kind as CommercialOfferKind : "all",
    availability: availabilityKeys.has(availability) ? availability : "all",
  };
}

function queryFor(tenantId: string | undefined, context?: CatalogBrowseContext) {
  const query = new URLSearchParams();
  if (tenantId) query.set("tenantId", tenantId);
  if (context?.search.trim()) query.set("q", context.search.trim().slice(0, 180));
  if (context?.kind && Object.hasOwn(catalogKindLabels, context.kind)) query.set("tipo", context.kind);
  if (context?.availability && availabilityKeys.has(context.availability)) query.set("disponibilidade", context.availability);
  return query;
}

function withQuery(path: string, query: URLSearchParams) {
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function catalogBrowseHref(tenantId?: string, context?: CatalogBrowseContext) {
  return withQuery(catalogPath, queryFor(tenantId, context));
}

export function catalogDetailHref(tenantId: string | undefined, offerId: string, context?: CatalogBrowseContext) {
  const id = commercialRecordId(offerId);
  return id ? withQuery(`${catalogPath}/${encodeURIComponent(id)}`, queryFor(tenantId, context)) : catalogBrowseHref(tenantId, context);
}

export function catalogEditorHref(tenantId: string | undefined, context: CatalogBrowseContext, options?: { offerId: string; fromDetail?: boolean }) {
  const id = options ? commercialRecordId(options.offerId) : null;
  const query = queryFor(tenantId, context);
  if (id) query.set("docId", id);
  if (id && options?.fromDetail) query.set("origem", "ficha");
  return withQuery(`${catalogPath}/novo`, query);
}

export function catalogEditorReturn(tenantId: string | undefined, params: Pick<URLSearchParams, "get">) {
  const browse = catalogBrowseContext(params);
  const offerId = commercialRecordId(params.get("docId"));
  if (params.get("origem") === "ficha" && offerId && tenantId && params.get("tenantId") === tenantId) {
    return { href: catalogDetailHref(tenantId, offerId, browse), fromDetail: true };
  }
  return { href: catalogBrowseHref(tenantId, browse), fromDetail: false };
}

export function catalogImportHref(tenantId: string | undefined, context: CatalogBrowseContext) {
  return withQuery(`${catalogPath}/importar`, queryFor(tenantId, context));
}

export function catalogProposalHref(tenantId: string, offerId: string, context: CatalogBrowseContext) {
  const id = commercialRecordId(offerId);
  const query = queryFor(tenantId, context);
  if (!id || !tenantId) return catalogBrowseHref(tenantId, context);
  query.set("ofertaId", id);
  query.set("create", "proposal");
  return withQuery(proposalPath, query);
}

export function catalogProposalOffer(params: Pick<URLSearchParams, "get">, tenantId: string | undefined) {
  return tenantId && params.get("tenantId") === tenantId ? commercialRecordId(params.get("ofertaId")) : null;
}

export function clearCatalogProposalCreation(tenantId: string, offerId: string) {
  const url = new URL(window.location.href);
  if (url.pathname !== proposalPath || catalogProposalOffer(url.searchParams, tenantId) !== offerId
    || url.searchParams.get("create") !== "proposal") return;
  url.searchParams.delete("create");
  window.history.replaceState(null, "", url);
}
