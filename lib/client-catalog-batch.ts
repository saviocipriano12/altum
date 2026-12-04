import { catalogServiceKey } from "./catalog-import";
import { parseCatalogFormPrice } from "./client-catalog-input";

const limits = { name: 160, category: 120, price: 80, targetProfile: 180, description: 1000, sku: 120 } as const;
export const catalogBatchFields = Object.keys(limits) as Array<keyof typeof limits>;
export type CatalogBatchFields = Record<(typeof catalogBatchFields)[number], string>;
type BatchStatus = "pending" | "saved" | "rejected" | "unconfirmed";
export type CatalogBatchRow = CatalogBatchFields & { id: string; line: number; status: BatchStatus; savedId?: string; message?: string };

export function pasteCatalogRows(text: string, makeId: () => string) {
  return text.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    const [name = "", category = "", price = "", targetProfile = "", ...description] = line.split("|").map(field => field.trim());
    return [{ id: makeId(), line: index + 1, status: "pending" as const, name, category, price, targetProfile, description: description.join(" | "), sku: "" }];
  });
}

export function catalogSkuKey(sku: unknown) {
  return typeof sku === "string" ? sku.trim().toLocaleLowerCase("pt-BR") : "";
}

export function catalogBatchError(row: CatalogBatchRow, skuCounts: ReadonlyMap<string, number>) {
  if (!row.name.trim()) return "Informe o nome do produto.";
  const longField = catalogBatchFields.find(field => row[field].trim().length > limits[field]);
  if (longField) return `Reduza o campo ao limite de ${limits[longField]} caracteres.`;
  if (row.price.trim() && parseCatalogFormPrice(row.price) === null) return "Confira o preço ou deixe em branco para informar sob consulta.";
  if ((skuCounts.get(catalogSkuKey(row.sku)) || 0) > 1) return "Este SKU aparece em mais de um item do lote.";
  return null;
}

export function catalogBatchMarker(id: string) {
  return `lote:${id}`;
}

export function catalogBatchPayload(row: CatalogBatchRow) {
  const name = row.name.trim();
  const category = row.category.trim();
  const targetProfile = row.targetProfile.trim();
  const description = row.description.trim();
  const content = [`Nome: ${name}`, "Tipo: produto", category && `Categoria: ${category}`,
    targetProfile && `Público ideal: ${targetProfile}`, `Descrição para cliente: ${description || `Produto ${name}.`}`].filter(Boolean).join("\n\n");
  return {
    type: "catalog", kind: "produto", content, description: description || null,
    tags: ["catalogo", "tipo:produto", "origem:manual", catalogBatchMarker(row.id), ...(category ? [`categoria:${category}`] : [])],
    serviceKey: catalogServiceKey(name), productName: name, productCategory: category || null, targetProfile: targetProfile || null,
    priceFrom: parseCatalogFormPrice(row.price), priceTo: null, sku: row.sku.trim() || null, availability: "active",
  };
}

export function restoreCatalogRows(value: string | null): CatalogBatchRow[] {
  try {
    const decoded: unknown = JSON.parse(value || "null");
    if (!Array.isArray(decoded)) return [];
    return decoded.filter((row): row is CatalogBatchRow => Boolean(row && typeof row === "object"
      && typeof row.id === "string" && /^[a-z0-9-]{10,45}$/iu.test(row.id) && Number.isSafeInteger(row.line)
      && ["pending", "saved", "rejected", "unconfirmed"].includes(row.status)
      && catalogBatchFields.every(field => typeof row[field] === "string")
      && (row.savedId === undefined || typeof row.savedId === "string")
      && (row.message === undefined || typeof row.message === "string")));
  } catch {
    return [];
  }
}
