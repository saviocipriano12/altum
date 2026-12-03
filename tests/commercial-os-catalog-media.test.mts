import assert from "node:assert/strict";
import { test } from "node:test";
import { variantMediaEvidenceFromLive } from "../lib/server/commercial-os/catalog-media-specialist.ts";

const selection = { connectionId: "shop-1", productId: "gid://shopify/Product/2",
  variantId: "gid://shopify/ProductVariant/20", customerSourceId: "reply-1" };
const media = { source: "shopify_variant_media" as const, ...selection,
  checkedAt: "2026-11-17T12:00:00.000Z", variantFound: true, mediaComplete: true,
  images: [{ mediaId: "gid://shopify/MediaImage/99", url: "https://cdn.example/variant.jpg" }] };

test("exact media evidence retains the selected variant and source", () => {
  const evidence = variantMediaEvidenceFromLive({ media, selection });
  assert.equal(evidence.mediaState, "images");
  assert.equal(evidence.selectionSourceId, "reply-1");
  assert.equal(evidence.variantId, selection.variantId);
});

test("a different product, unsafe URL or impossible missing variant cannot become photo proof", () => {
  assert.throws(() => variantMediaEvidenceFromLive({ media: { ...media,
    productId: "gid://shopify/Product/3" }, selection }), /variant_media_source_mismatch/);
  assert.throws(() => variantMediaEvidenceFromLive({ media: { ...media,
    images: [{ mediaId: "gid://shopify/MediaImage/99", url: "https://user:pass@cdn.example/photo.jpg" }] },
  selection }), /variant_media_source_mismatch/);
  assert.throws(() => variantMediaEvidenceFromLive({ media: { ...media, variantFound: false }, selection }),
    /variant_media_source_mismatch/);
});
