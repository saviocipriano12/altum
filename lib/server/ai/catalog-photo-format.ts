import sharp from "sharp";
const MAX_PHOTO_BYTES = 5_000_000;
/** Shopify CDN formats need not be accepted as WhatsApp image messages. Keep
 * compatible originals; convert other photos before freezing delivery bytes. */
export async function normalizeCatalogPhoto(input: { buffer: Buffer; contentType: string }) {
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(input.contentType)) throw new Error("Formato da foto não suportado.");
  const image = sharp(input.buffer, { limitInputPixels: 32_000_000, failOn: "error", animated: false });
  const meta = await image.metadata();
  if (!["jpeg", "png", "webp", "gif"].includes(meta.format || "") || !meta.width || !meta.height) throw new Error("Foto inválida.");
  if ((meta.format === "jpeg" || meta.format === "png") && input.contentType === `image/${meta.format}` &&
      input.buffer.length <= MAX_PHOTO_BYTES && Math.max(meta.width, meta.height) <= 4096 && meta.depth === "uchar" && meta.space === "srgb") return input;
  const buffer = await image.rotate().resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).toColourspace("srgb").jpeg({ quality: 85 }).toBuffer();
  if (!buffer.length || buffer.length > MAX_PHOTO_BYTES) throw new Error("A foto excede o limite de envio.");
  return { buffer, contentType: "image/jpeg" };
}
