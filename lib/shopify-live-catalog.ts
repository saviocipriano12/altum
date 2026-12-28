import { matchesCatalogAudience, shopifyAudienceSearchClause, withoutAudienceTerms } from "./catalog-product-audience";
// Pure, read-only contract shared by provider, diagnostics and future AI tools.
export type LiveCatalogVariant = {
  id: string;
  title: string;
  sku: string;
  price: string | null;
  options: Array<{ name: string; value: string }>;
  availableForSale: boolean | null;
  inventoryQuantity: number | null;
  sellableOnlineQuantity: number | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  availability: "in_stock" | "out_of_stock" | "backorder_possible" | "unknown";
};

export type LiveCatalogProduct = {
  id: string;
  name: string;
  status: string;
  description: string;
  imageUrl: string | null;
  onlineStoreUrl: string | null;
  variants: LiveCatalogVariant[];
  variantsComplete: boolean;
  tags?: string[];
  tagsComplete?: boolean;
  updatedAt?: string | null;
};

export type LiveCatalogResult = {
  source: "shopify_live";
  connectionId: string;
  checkedAt: string;
  currency: string;
  storeUrl?: string | null;
  products: LiveCatalogProduct[];
  productsComplete: boolean;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function quantity(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) ? value : null;
}

function https(value: unknown) {
  try {
    const url = new URL(text(value, 1800));
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function shopifyVariantProductUrl(productUrl: string | null, variantId: string): string | null {
  const match = /^gid:\/\/shopify\/ProductVariant\/(\d+)$/.exec(variantId);
  if (!match || !productUrl) return null;
  try {
    const url = new URL(productUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.searchParams.set("variant", match[1]);
    url.hash = "";
    return url.href;
  } catch { return null; }
}

function nodes(value: unknown) {
  const data = record(value);
  return Array.isArray(data.nodes) ? data.nodes.map(record) : [];
}

export function buildShopifyCatalogSearch(value: string) {
  const terms = value.normalize("NFKC").match(/[\p{L}\p{N}]+(?:[-/][\p{L}\p{N}]+)*/gu)?.slice(0, 8) || [];
  if (!terms.length) throw new Error("commerce_catalog_query_required");
  // Do not allow user text to inject Shopify search operators or broaden scope.
  // Shopify title equality matches the entire value; prefix search matches title
  // words. Terms contain letters/numbers/-/ only, never search operators.
  const spellings: Record<string, string> = { atletico: "Atlético", gremio: "Grêmio", sao: "São", america: "América", olimpico: "Olímpico" };
  return `status:active AND (${terms.map((term) => {
    const plain = term.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const audience = shopifyAudienceSearchClause(plain);
    if (audience) return audience;
    const accented = spellings[plain];
    return accented
      ? `(title:${plain}* OR title:${accented}*)` : `title:${term.slice(0, 60)}*`;
  }).join(" AND ")})`;
}

export function normalizeShopifyLiveCatalog(data: unknown, connectionId: string, checkedAt: string): LiveCatalogResult {
  const root = record(data);
  const normalizeProduct = (product: Record<string, unknown>): LiveCatalogProduct => {
    const status = text(product.status, 20);
    return {
      id: text(product.id), name: text(product.title, 300), status,
      description: text(product.description, 1200),
      imageUrl: https(record(record(record(product.featuredMedia).preview).image).url),
      onlineStoreUrl: https(product.onlineStoreUrl),
      variantsComplete: record(record(product.variants).pageInfo).hasNextPage === false,
      ...(Array.isArray(product.tags) ? {
        tags: product.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0 && tag.length <= 180).slice(0, 250),
        tagsComplete: product.tags.length <= 250 && product.tags.every(tag => typeof tag === "string" && tag.trim().length > 0 && tag.length <= 180),
        updatedAt: text(product.updatedAt, 80) || null,
      } : {}),
      variants: nodes(product.variants).map((variant): LiveCatalogVariant => {
        const availableForSale = typeof variant.availableForSale === "boolean" ? variant.availableForSale : null;
        const inventoryQuantity = quantity(variant.inventoryQuantity);
        const sellableOnlineQuantity = quantity(variant.sellableOnlineQuantity);
        const inventoryPolicy = variant.inventoryPolicy === "DENY" || variant.inventoryPolicy === "CONTINUE" ? variant.inventoryPolicy : null;
        // "Can buy" is not proof of ready-to-ship stock (CONTINUE, untracked stock,
        // or stock at a location unavailable online). Never sum unrelated variants.
        const availability = status !== "ACTIVE" || availableForSale === false ? "out_of_stock"
          : availableForSale === true && sellableOnlineQuantity !== null && sellableOnlineQuantity > 0 ? "in_stock"
          : availableForSale === true && sellableOnlineQuantity !== null && sellableOnlineQuantity <= 0 && inventoryPolicy === "CONTINUE" ? "backorder_possible"
          : sellableOnlineQuantity !== null && sellableOnlineQuantity <= 0 && inventoryPolicy === "DENY" ? "out_of_stock"
          : "unknown";
        const rawPrice = text(variant.price, 60);
        return {
          id: text(variant.id), title: text(variant.title), sku: text(variant.sku),
          price: /^\d+(?:\.\d+)?$/.test(rawPrice) ? rawPrice : null,
          options: Array.isArray(variant.selectedOptions) ? variant.selectedOptions.map(record).map((option) => ({ name: text(option.name, 80), value: text(option.value, 100) })) : [],
          availableForSale, inventoryQuantity, sellableOnlineQuantity, inventoryPolicy, availability,
        };
      }),
    };
  };
  const products = root.product ? [record(root.product)] : nodes(root.products);
  return {
    source: "shopify_live", connectionId, checkedAt,
    currency: text(record(root.shop).currencyCode, 10),
    storeUrl: https(record(record(root.shop).primaryDomain).url),
    products: products.map(normalizeProduct),
    productsComplete: root.product !== undefined || record(record(root.products).pageInfo).hasNextPage === false,
  };
}

// Match exact option values, not substrings (G must not match GG).
export function selectLiveCatalogVariant(product: LiveCatalogProduct, selection: Record<string, string>) {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("pt-BR");
  const choices = Object.entries(selection);
  if (!choices.length) return { status: "selection_required" as const, variant: null };
  const matches = product.variants.filter((variant) => choices.every(([name, value]) =>
    variant.options.some((option) => normalize(option.name) === normalize(name) && normalize(option.value) === normalize(value))));
  if (!product.variantsComplete) return { status: "incomplete" as const, variant: null };
  if (matches.length === 1) return { status: "matched" as const, variant: matches[0] };
  if (matches.length > 1) return { status: "ambiguous" as const, variant: null };
  return { status: "not_found" as const, variant: null };
}

const PRODUCT_FIELDS = `id title status description onlineStoreUrl tags updatedAt featuredMedia { preview { image { url } } }`;
const VARIANT_FIELDS = `id title sku price selectedOptions { name value }
  availableForSale inventoryQuantity sellableOnlineQuantity inventoryPolicy`;
const EXACT_VARIANT_PAGE_SIZE = 250;
const MAX_PRODUCT_VARIANTS = 2048;

export const SHOPIFY_LIVE_PRODUCT_FIELDS = `
  ${PRODUCT_FIELDS}
  variants(first: 50) {
    pageInfo { hasNextPage }
    nodes { ${VARIANT_FIELDS} }
  }`;

export const SHOPIFY_EXACT_LIVE_PRODUCT_QUERY = `query AltumLiveProduct($id: ID!, $cursor: String) {
  shop { currencyCode primaryDomain { url } }
  product(id: $id) {
    ${PRODUCT_FIELDS}
    variants(first: ${EXACT_VARIANT_PAGE_SIZE}, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ${VARIANT_FIELDS} }
    }
  }
}`;

export async function queryShopifyLiveCatalog(
  input: { connectionId: string; query?: string; productId?: string; browse?: boolean },
  request: (query: string, variables: Record<string, unknown>) => Promise<unknown>,
): Promise<LiveCatalogResult> {
  const productId = input.productId?.trim();
  if (productId && !/^gid:\/\/shopify\/Product\/\d+$/.test(productId)) throw new Error("commerce_catalog_product_id_invalid");
  if (!productId) {
    const document = `query AltumLiveCatalog($query: String!) {
      shop { currencyCode primaryDomain { url } }
      products(first: 6, query: $query) { pageInfo { hasNextPage } nodes { ${SHOPIFY_LIVE_PRODUCT_FIELDS} } }
    }`;
    const phrase = (input.query || "").slice(0, 300).trim();
    const lookup = async (query: string) => {
      const data = await request(document, {query});
      const catalog = normalizeShopifyLiveCatalog(data, input.connectionId, new Date().toISOString());
      if (!input.browse && phrase) catalog.products = catalog.products.filter(p => matchesCatalogAudience(p, phrase));
      return catalog;
    };
    if (input.browse) return lookup("status:active");
    const exact = await lookup(buildShopifyCatalogSearch(phrase));
    // One bounded retry for merchant labels that are not searchable as tags.
    // Broaden retrieval only. Reapply the original customer criteria to every result.
    const title = withoutAudienceTerms(phrase);
    if (exact.products.length || title === phrase || !title || !exact.productsComplete) return exact;
    const retry = await lookup(buildShopifyCatalogSearch(title));
    return retry.products.length ? retry : exact;
  }

  const data = record(await request(SHOPIFY_EXACT_LIVE_PRODUCT_QUERY, { id: productId, cursor: null }));
  if (data.product === null) return normalizeShopifyLiveCatalog(data, input.connectionId, new Date().toISOString());
  const product = record(data.product);
  if (product.id !== productId) throw new Error("commerce_catalog_exact_product_mismatch");
  let page = record(product.variants);
  const variants: unknown[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  const maxPages = Math.ceil(MAX_PRODUCT_VARIANTS / EXACT_VARIANT_PAGE_SIZE);
  let complete = false;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const pageNodes = page.nodes;
    if (!Array.isArray(pageNodes) || variants.length + pageNodes.length > MAX_PRODUCT_VARIANTS) break;
    for (const node of pageNodes) {
      const id = record(node).id;
      if (typeof id !== "string" || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(id) || ids.has(id)) {
        throw new Error("commerce_catalog_variant_page_mismatch");
      }
      ids.add(id);
      variants.push(node);
    }
    const { hasNextPage, endCursor } = record(page.pageInfo);
    if (hasNextPage === false) {
      complete = true;
      break;
    }
    if (hasNextPage !== true || !pageNodes.length || typeof endCursor !== "string" ||
        !endCursor || cursors.has(endCursor) || pageIndex + 1 === maxPages) break;
    cursors.add(endCursor);
    const next = record(await request(SHOPIFY_EXACT_LIVE_PRODUCT_QUERY, { id: productId, cursor: endCursor }));
    const nextProduct = record(next.product);
    if (nextProduct.id !== productId || nextProduct.status !== product.status || nextProduct.updatedAt !== product.updatedAt) {
      throw new Error("commerce_catalog_exact_product_changed");
    }
    page = record(nextProduct.variants);
  }
  return normalizeShopifyLiveCatalog({ shop: data.shop,
    product: { ...product, variants: { nodes: variants, pageInfo: { hasNextPage: !complete } } },
  }, input.connectionId, new Date().toISOString());
}

export async function queryShopifyCatalogAliases(
  input: { connectionId: string; aliases: string[]; titleTerms: string[] },
  request: (query: string, variables: Record<string, unknown>) => Promise<unknown>,
): Promise<LiveCatalogResult> {
  if (!input.aliases.length || input.aliases.length > 36 || input.titleTerms.length > 8 ||
      input.aliases.some(value => !value || value.length > 180 || !/^[\p{L}\p{N}\s/-]+$/u.test(value)) ||
      input.titleTerms.some(value => !/^[\p{L}\p{N}/-]+$/u.test(value))) throw new Error("commerce_catalog_alias_query_invalid");
  const title = input.titleTerms.length ? buildShopifyCatalogSearch(input.titleTerms.join(" ")) : "status:active";
  const filter = `${title} AND (${input.aliases.map(alias => `tag:"${alias}"`).join(" OR ")})`;
  if (filter.length > 4_000) throw new Error("commerce_catalog_alias_query_too_large");
  const data = await request(`query AltumLiveCatalogAliases($query: String!) {
    shop { currencyCode primaryDomain { url } }
    products(first: 6, query: $query) { pageInfo { hasNextPage } nodes { ${SHOPIFY_LIVE_PRODUCT_FIELDS} } }
  }`, { query: filter });
  return normalizeShopifyLiveCatalog(data, input.connectionId, new Date().toISOString());
}
