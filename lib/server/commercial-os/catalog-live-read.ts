import type { Firestore } from "firebase-admin/firestore";
import { connectionConfigFromDoc, getCommerceProvider, readCommerceCredentials } from "@/lib/server/commerce/registry";
import { shopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import type { LiveCatalogResult } from "@/lib/shopify-live-catalog";

type CatalogScope = { tenantId: string; connectionId: string };
type CatalogSelector = { productId: string; query?: never } | { query: string; productId?: never };
export type ShopifyCatalogLookup<Selector extends CatalogSelector> =
  (input: CatalogScope & Selector, db: Firestore) => Promise<LiveCatalogResult>;

/** Read using the same settings that supplied the connection lease. */
export async function readCommercialShopifyCatalog<Selector extends CatalogSelector>(
  input: CatalogScope & Selector, db: Firestore, lookup?: ShopifyCatalogLookup<Selector>,
) {
  const { tenantId, connectionId } = input;
  const connectionRef = db.collection("ecommerce_connections").doc(connectionId);
  const connection = (await connectionRef.get()).data();
  if (connection?.tenantId !== tenantId) throw new Error("catalog_connection_unavailable");
  const connectionLease = shopifyConnectionLease(connectionId, connection);
  if (lookup) return { catalog: await lookup(input, db), connectionRef, connectionLease };
  const provider = getCommerceProvider("shopify");
  if (!provider.lookupCatalog) throw new Error("catalog_lookup_unsupported");
  const catalog = await provider.lookupCatalog({
    connection: connectionConfigFromDoc(connectionId, connection),
    credentials: readCommerceCredentials(connection.apiCredentials),
    ...(input.productId ? { productId: input.productId } : { query: input.query }),
  });
  return { catalog, connectionRef, connectionLease };
}
