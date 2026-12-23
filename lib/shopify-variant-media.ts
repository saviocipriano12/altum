/** Media verified for the selected variant, including shared photos when the product has no visual variant option. */
export type LiveVariantMediaResult = {
  source: "shopify_variant_media";
  connectionId: string;
  productId: string;
  variantId: string;
  checkedAt: string;
  variantFound: boolean;
  productActive?: boolean;
  mediaComplete: boolean;
  includesProductGallery?: true;
  images: Array<{ mediaId: string; url: string }>;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1800) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export const SHOPIFY_PRODUCT_MEDIA_LIMIT = 250;
const MEDIA_PAGE_SIZE = 50;

export const SHOPIFY_EXACT_VARIANT_MEDIA_QUERY = `query AltumExactVariantMedia(
  $id: ID!, $variantAfter: String, $galleryAfter: String, $readVariant: Boolean!, $readGallery: Boolean!
) {
  productVariant(id: $id) {
    id
    product {
      id
      status
      hasOnlyDefaultVariant
      options { name }
      media(first: ${MEDIA_PAGE_SIZE}, after: $galleryAfter) @include(if: $readGallery) {
        pageInfo { hasNextPage endCursor }
        nodes { ... on MediaImage { id image { url } } }
      }
    }
    media(first: ${MEDIA_PAGE_SIZE}, after: $variantAfter) @include(if: $readVariant) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on MediaImage { id image { url } } }
    }
  }
}`;

function readMedia(value: unknown) {
  const media = record(value);
  const nodes = Array.isArray(media.nodes) ? media.nodes.map(record) : [];
  const images = nodes.flatMap((item) => {
    const url = safeUrl(record(item.image).url);
    const mediaId = typeof item.id === "string" ? item.id : "";
    return url && /^gid:\/\/shopify\/MediaImage\/\d+$/.test(mediaId) ? [{ mediaId, url }] : [];
  });
  const { hasNextPage, endCursor } = record(media.pageInfo);
  return { complete: Array.isArray(media.nodes) && hasNextPage === false,
    next: Array.isArray(media.nodes) && hasNextPage === true && typeof endCursor === "string" && endCursor ? endCursor : null,
    images };
}

export type LiveProductMediaResult = Omit<LiveVariantMediaResult, "source" | "variantId" | "variantFound"> & {
  source: "shopify_product_media"; productFound: boolean; gallerySafe: boolean;
};
export const SHOPIFY_EXACT_PRODUCT_MEDIA_QUERY = `query AltumExactProductMedia($id: ID!, $after: String) {
  product(id: $id) { id status hasOnlyDefaultVariant options { name }
    media(first: ${MEDIA_PAGE_SIZE}, after: $after) { pageInfo { hasNextPage endCursor }
      nodes { ... on MediaImage { id image { url } } }
    }
  }
}`;
/** Viewing a product never requires inventing a size choice. A color/style
 * gallery is ambiguous until a visual variant has actually been selected. */
export async function queryShopifyProductMedia(input: { connectionId: string; productId: string },
  request: (query: string, variables: Record<string, unknown>) => Promise<unknown>): Promise<LiveProductMediaResult> {
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(input.productId)) throw new Error("invalid_exact_product_identity");
  const images: LiveProductMediaResult["images"] = [];
  let after: string | null = null, productFound = false, gallerySafe = false, mediaComplete = false;
  for (let page = 0; page < SHOPIFY_PRODUCT_MEDIA_LIMIT / MEDIA_PAGE_SIZE; page++) {
    const data = record(await request(SHOPIFY_EXACT_PRODUCT_MEDIA_QUERY, { id: input.productId, after }));
    if (!("product" in data)) throw new Error("product_media_response_incomplete");
    if (data.product === null && page === 0) break;
    const product = record(data.product);
    if (product.id !== input.productId || product.status !== "ACTIVE") throw new Error("product_media_scope_changed");
    productFound = true;
    const options = Array.isArray(product.options) ? product.options.map(record) : [];
    gallerySafe = product.hasOnlyDefaultVariant === true || options.length === 1 && typeof options[0].name === "string" &&
      /^(?:tamanho|size|numeração|numeracao)$/iu.test(options[0].name.trim());
    if (!gallerySafe) break;
    const media = readMedia(product.media);
    for (const image of media.images) if (!images.some(item => item.mediaId === image.mediaId || item.url === image.url)) images.push(image);
    mediaComplete = media.complete;
    if (media.complete || !media.next || media.next === after) break;
    after = media.next;
  }
  return { source: "shopify_product_media", ...input, checkedAt: new Date().toISOString(), productFound, gallerySafe,
    mediaComplete: gallerySafe && mediaComplete, images: gallerySafe ? images.slice(0, SHOPIFY_PRODUCT_MEDIA_LIMIT) : [] };
}

export async function queryShopifyVariantMedia(input: { connectionId: string; productId: string; variantId: string },
  request: (query: string, variables: Record<string, unknown>) => Promise<unknown>): Promise<LiveVariantMediaResult> {
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(input.productId) ||
      !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(input.variantId)) throw new Error("invalid_exact_variant_identity");
  type MediaPage = ReturnType<typeof readMedia>;
  const variantPages: MediaPage[] = [], galleryPages: MediaPage[] = [];
  let sharesGallery = false;
  let variantFound = false;
  let productActive = false;
  for (let page = 0; page < SHOPIFY_PRODUCT_MEDIA_LIMIT / MEDIA_PAGE_SIZE; page++) {
    const variantAfter = variantPages.at(-1)?.next ?? null;
    const galleryAfter = galleryPages.at(-1)?.next ?? null;
    const readVariant = page === 0 || Boolean(variantAfter);
    const readGallery = page === 0 || Boolean(galleryAfter);
    if (!readVariant && !readGallery) break;
    const data = record(await request(SHOPIFY_EXACT_VARIANT_MEDIA_QUERY, {
      id: input.variantId, variantAfter, galleryAfter, readVariant, readGallery,
    }));
    if (!("productVariant" in data)) throw new Error("variant_lookup_response_incomplete");
    if (data.productVariant === null && page === 0) break;
    const variant = record(data.productVariant);
    const product = record(variant.product);
    if (variant.id !== input.variantId || product.id !== input.productId) throw new Error("variant_product_mismatch");
    variantFound = true;
    productActive = product.status === "ACTIVE";
    const options = Array.isArray(product.options) ? product.options.map(record) : [];
    const option = options[0]?.name;
    const canUseGallery = product.hasOnlyDefaultVariant === true || (options.length === 1 && typeof option === "string" &&
      /^(?:tamanho|size|numeração|numeracao)$/iu.test(option.trim()));
    if (page > 0 && sharesGallery !== canUseGallery) throw new Error("variant_media_scope_changed");
    sharesGallery = canUseGallery;
    if (readVariant) variantPages.push(readMedia(variant.media));
    if (readGallery && sharesGallery) galleryPages.push(readMedia(product.media));
  }
  const images: LiveVariantMediaResult["images"] = [];
  const mediaIds = new Set<string>(), urls = new Set<string>();
  for (const image of [...variantPages, ...galleryPages].flatMap((page) => page.images)) {
    if (mediaIds.has(image.mediaId) || urls.has(image.url)) continue;
    mediaIds.add(image.mediaId);
    urls.add(image.url);
    images.push(image);
  }
  return { source: "shopify_variant_media", connectionId: input.connectionId,
    productId: input.productId, variantId: input.variantId, checkedAt: new Date().toISOString(),
    variantFound, productActive, mediaComplete: variantPages.at(-1)?.complete === true &&
      (!sharesGallery || galleryPages.at(-1)?.complete === true) && images.length <= SHOPIFY_PRODUCT_MEDIA_LIMIT,
    ...(sharesGallery ? { includesProductGallery: true } : {}), images: images.slice(0, SHOPIFY_PRODUCT_MEDIA_LIMIT) };
}
