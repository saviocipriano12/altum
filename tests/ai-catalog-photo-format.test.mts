import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { normalizeCatalogPhoto } from "../lib/server/ai/catalog-photo-format.ts";
test("keeps compatible originals; converts actual WebP to bounded JPEG and rejects invalid bytes", async () => {
  const image = sharp({ create: { width: 24, height: 16, channels: 4, background: "#ff800080" } });
  const png = await image.png().toBuffer();
  assert.deepEqual((await normalizeCatalogPhoto({ buffer: png, contentType: "image/png" })).buffer, png);
  const result = await normalizeCatalogPhoto({ buffer: await image.webp().toBuffer(), contentType: "image/webp" });
  assert.equal(result.contentType, "image/jpeg"); assert.ok(result.buffer.length < 5_000_000);
  const meta = await sharp(result.buffer).metadata(); assert.equal(meta.format, "jpeg"); assert.equal(meta.width, 24); assert.equal(meta.height, 16);
  await assert.rejects(normalizeCatalogPhoto({ buffer: Buffer.from("not a photo"), contentType: "image/png" }));
  await assert.rejects(normalizeCatalogPhoto({ buffer: Buffer.from("<svg/>"), contentType: "image/svg+xml" }));
});
