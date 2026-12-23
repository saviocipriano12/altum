import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { connectionConfigFromDoc, getCommerceProvider, readCommerceCredentials } from "@/lib/server/commerce/registry";
import { matchesShopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import { downloadPublicChatAsset, parsePublicChatAssetUrl } from "@/lib/server/chat-public-asset";
import { prepareConversationMediaArtifact, type KnowledgeMediaArtifact } from "./knowledge-media-outbox";
import { normalizeCatalogPhoto } from "./catalog-photo-format";

export type CatalogMediaRequest = {
  connectionId: string; connectionLease: string; connectionGeneration: string;
  productId: string; variantId: string | null; mediaId: string; mediaUrl: string;
  checkedAt: string; caption: string; filename: string; mediaType: "image";
};
const generation = (time: FirebaseFirestore.Timestamp | undefined) => time ? `${time.seconds}:${time.nanoseconds}` : "";
const invalid = () => new Error("Foto sem origem atual e verificavel na loja desta empresa.");
export function normalizeCatalogMedia(value: Record<string, unknown>): CatalogMediaRequest {
  if (value.mediaType !== "image") throw invalid();
  const text = (key: string, max: number) => {
    const item = value[key]; if (typeof item !== "string" || !item.trim() || item.length > max) throw invalid(); return item.trim();
  };
  const connectionId = text("connectionId", 180), connectionLease = text("connectionLease", 64), connectionGeneration = text("connectionGeneration", 50);
  const productId = text("productId", 100), variantId = value.variantId === null ? null : text("variantId", 110), mediaId = text("mediaId", 110);
  const checkedAt = text("checkedAt", 40), mediaUrl = parsePublicChatAssetUrl(text("mediaUrl", 1800)).href;
  if (connectionId.includes("/") || !/^[a-f0-9]{64}$/.test(connectionLease) || !/^\d+:\d+$/.test(connectionGeneration) ||
      !/^gid:\/\/shopify\/Product\/\d+$/.test(productId) || variantId !== null && !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variantId) ||
      !/^gid:\/\/shopify\/MediaImage\/\d+$/.test(mediaId) || !Number.isFinite(Date.parse(checkedAt)) || new URL(mediaUrl).protocol !== "https:") throw invalid();
  return { connectionId, connectionLease, connectionGeneration, productId, variantId, mediaId, mediaUrl, checkedAt,
    caption: text("caption", 1024), filename: text("filename", 180), mediaType: "image" };
}
export async function assertCatalogMediaConnection(tenantId: string, request: CatalogMediaRequest, transaction?: Transaction) {
  const ref = adminDb.collection("ecommerce_connections").doc(request.connectionId);
  const source = transaction ? await transaction.get(ref) : await ref.get();
  if (!matchesShopifyConnectionLease(request.connectionId, tenantId, source.data(), request.connectionLease) ||
      generation(source.createTime) !== request.connectionGeneration) throw invalid();
  return source;
}
/** Re-read actual membership. Neither a model URL nor the first product image
 * may substitute for an exact variant or a provably shared product gallery. */
export async function assertCatalogMediaSource(tenantId: string, request: CatalogMediaRequest) {
  await assertTenantModule(tenantId, "commerce");
  const age = Date.now() - Date.parse(request.checkedAt);
  if (age < 0 || age > 120_000) throw invalid();
  const source = await assertCatalogMediaConnection(tenantId, request), data = source.data()!;
  const provider = getCommerceProvider(data.provider), input = { connection: connectionConfigFromDoc(source.id, data),
    credentials: readCommerceCredentials(data.apiCredentials), productId: request.productId };
  const media = request.variantId ? await provider.lookupVariantMedia?.({ ...input, variantId: request.variantId })
    : await provider.lookupProductMedia?.(input);
  if (!media || media.connectionId !== request.connectionId || media.productId !== request.productId || !media.mediaComplete ||
      ("variantId" in media ? media.variantId !== request.variantId || !media.variantFound || !media.productActive : !media.productFound || !media.gallerySafe) ||
      !media.images.some(item => item.mediaId === request.mediaId && item.url === request.mediaUrl)) throw invalid();
  await assertCatalogMediaConnection(tenantId, request);
}
export async function prepareCatalogMedia(context: { tenantId: string; chatId: string; messageId: string; request: CatalogMediaRequest;
  requestFingerprint: string; existing?: unknown; commit: (artifact: KnowledgeMediaArtifact) => Promise<KnowledgeMediaArtifact> }) {
  await assertCatalogMediaSource(context.tenantId, context.request);
  return prepareConversationMediaArtifact({ ...context, namespace: "catalog",
    download: async () => normalizeCatalogPhoto(await downloadPublicChatAsset(context.request.mediaUrl, 12 * 1024 * 1024)) });
}
