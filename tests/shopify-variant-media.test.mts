import assert from "node:assert/strict";
import { test } from "node:test";
import { queryShopifyVariantMedia, queryShopifyProductMedia } from "../lib/shopify-variant-media.ts";

const input = { connectionId: "store-1", productId: "gid://shopify/Product/100",
  variantId: "gid://shopify/ProductVariant/200" };

test("product photos do not invent a size and reject ambiguous visual galleries", async () => {
  let name = "Tamanho";
  const lookup = async (query: string, variables: Record<string, unknown>) => {
    assert.match(query, /query AltumExactProductMedia/); assert.equal(variables.id, input.productId); assert.ok(!query.includes("productVariant"));
    return { product: { id: input.productId, status: "ACTIVE", options: [{ name }], media: { pageInfo: { hasNextPage: false },
      nodes: [{ id: "gid://shopify/MediaImage/300", image: { url: "https://cdn.example/shared.jpg" } }] } } };
  };
  const shared = await queryShopifyProductMedia(input, lookup); assert.equal(shared.gallerySafe, true); assert.equal(shared.images.length, 1);
  name = "Cor"; const visual = await queryShopifyProductMedia(input, lookup); assert.equal(visual.gallerySafe, false); assert.equal(visual.images.length, 0);
  await assert.rejects(queryShopifyProductMedia(input, async () => ({ product: { id: "gid://shopify/Product/999", status: "ACTIVE" } })), /scope_changed/);
});

test("exact variant lookup verifies parent product and returns only associated HTTPS images", async () => {
  const result = await queryShopifyVariantMedia(input, async (query, variables) => {
    assert.match(query, /productVariant\(id: \$id\)/);
    assert.doesNotMatch(query, /products\(first:/);
    assert.equal(variables.id, input.variantId);
    return { productVariant: { id: input.variantId, product: { id: input.productId },
      media: { pageInfo: { hasNextPage: false }, nodes: [
        { id: "gid://shopify/MediaImage/300", image: { url: "https://cdn.example/exact.jpg" } },
        { id: "gid://shopify/MediaImage/301", image: { url: "javascript:alert(1)" } },
        { id: "gid://shopify/Video/302" },
      ] } } };
  });
  assert.equal(result.variantFound, true);
  assert.equal(result.mediaComplete, true);
  assert.deepEqual(result.images, [{ mediaId: "gid://shopify/MediaImage/300",
    url: "https://cdn.example/exact.jpg" }]);
});

test("a variant from another product cannot provide a customer photo", async () => {
  await assert.rejects(() => queryShopifyVariantMedia(input, async () => ({ productVariant: {
    id: input.variantId, product: { id: "gid://shopify/Product/999" },
    media: { pageInfo: { hasNextPage: false }, nodes: [{ id: "gid://shopify/MediaImage/300",
      image: { url: "https://cdn.example/wrong.jpg" } }] },
  } })), /variant_product_mismatch/);
});

test("a product with size-only variants can use its own gallery without duplicate photos", async () => {
  const media = (id: number, name: string) => ({ id: `gid://shopify/MediaImage/${id}`,
    image: { url: `https://cdn.example/${name}.jpg` } });
  const front = media(300, "front"), back = media(301, "back");
  const result = await queryShopifyVariantMedia(input, async () => ({ productVariant: {
    id: input.variantId, product: { id: input.productId, options: [{ name: "Tamanho" }],
      media: { pageInfo: { hasNextPage: false }, nodes: [front, back] } },
    media: { pageInfo: { hasNextPage: false }, nodes: [front] },
  } }));
  assert.equal(result.includesProductGallery, true);
  assert.equal(result.mediaComplete, true);
  assert.deepEqual(result.images.map((image) => image.mediaId), [front.id, back.id]);
});

test("product gallery is excluded for variants with color and incomplete for a partial size-only gallery", async () => {
  const result = (options: Array<{ name: string }>) => queryShopifyVariantMedia(input, async () => ({
    productVariant: { id: input.variantId, product: { id: input.productId, options,
      media: { pageInfo: { hasNextPage: true }, nodes: [{ id: "gid://shopify/MediaImage/300",
        image: { url: "https://cdn.example/unknown-color.jpg" } }] } },
    media: { pageInfo: { hasNextPage: false }, nodes: [] } },
  }));
  const color = await result([{ name: "Tamanho" }, { name: "Cor" }]);
  assert.equal(color.includesProductGallery, undefined);
  assert.equal(color.mediaComplete, true);
  assert.deepEqual(color.images, []);
  const partial = await result([{ name: "Tamanho" }]);
  assert.equal(partial.includesProductGallery, true);
  assert.equal(partial.mediaComplete, false);
});

test("deleted variant is explicit; incomplete media never means there are no images", async () => {
  const deleted = await queryShopifyVariantMedia(input, async () => ({ productVariant: null }));
  assert.equal(deleted.variantFound, false);
  assert.equal(deleted.mediaComplete, false);
  const incomplete = await queryShopifyVariantMedia(input, async () => ({ productVariant: {
    id: input.variantId, product: { id: input.productId },
    media: { pageInfo: { hasNextPage: true }, nodes: [] },
  } }));
  assert.equal(incomplete.variantFound, true);
  assert.equal(incomplete.mediaComplete, false);
  assert.deepEqual(incomplete.images, []);
});

test("a malformed provider response is not treated as a deleted variant", async () => {
  await assert.rejects(() => queryShopifyVariantMedia(input, async () => ({})),
    /variant_lookup_response_incomplete/);
});

test("loads every page of the same default variant's product gallery", async () => {
  const photo = (id: number) => ({ id: `gid://shopify/MediaImage/${id}`,
    image: { url: `https://cdn.example/${id}.jpg` } });
  let queries = 0;
  const result = await queryShopifyVariantMedia(input, async (_query, variables) => {
    queries++;
    const first = queries === 1;
    assert.equal(variables.id, input.variantId);
    assert.equal(variables.readVariant, first);
    assert.equal(variables.galleryAfter, first ? null : "gallery-50");
    return { productVariant: { id: input.variantId,
      ...(first ? { media: { pageInfo: { hasNextPage: false }, nodes: [photo(1)] } } : {}),
      product: { id: input.productId, hasOnlyDefaultVariant: true,
        media: first ? { pageInfo: { hasNextPage: true, endCursor: "gallery-50" },
          nodes: Array.from({ length: 50 }, (_, index) => photo(index + 1)) }
          : { pageInfo: { hasNextPage: false }, nodes: [photo(51), photo(52)] } },
    } };
  });
  assert.equal(queries, 2);
  assert.equal(result.mediaComplete, true);
  assert.equal(result.includesProductGallery, true);
  assert.deepEqual(result.images.map(({ mediaId }) => mediaId),
    Array.from({ length: 52 }, (_, index) => photo(index + 1).id));
});

test("a later media page cannot change product or switch to a gallery shared across colors", async () => {
  for (const mismatch of ["product", "options"]) {
    let queries = 0;
    await assert.rejects(() => queryShopifyVariantMedia(input, async () => {
      const first = ++queries === 1;
      return { productVariant: { id: input.variantId,
        media: { pageInfo: { hasNextPage: false }, nodes: [] },
        product: {
          id: !first && mismatch === "product" ? "gid://shopify/Product/999" : input.productId,
          options: !first && mismatch === "options" ? [{ name: "Cor" }] : [{ name: "Tamanho" }],
          media: { pageInfo: { hasNextPage: first, endCursor: "next" }, nodes: [] },
        },
      } };
    }), mismatch === "product" ? /variant_product_mismatch/ : /variant_media_scope_changed/);
    assert.equal(queries, 2);
  }
});
