import { catalogServiceKey, normalizeCatalogImportItem, type CatalogImportItem } from "./catalog-import";

export type ImportPublication = {
  fileName: string;
  items: Array<{ name: string; marker: string }>;
};

export function prepareImportPublication(fileName: string, items: CatalogImportItem[], makeId: () => string) {
  const submissions = items.map(item => {
    const marker = `publicacao:${makeId()}`;
    return { item: { ...item, tags: [marker, ...item.tags] }, receipt: { name: item.name.trim(), marker } };
  });
  return { items: submissions.map(submission => submission.item), receipt: { fileName, items: submissions.map(submission => submission.receipt) } };
}

export function restoreImportPublication(source: string | null): ImportPublication | null {
  try {
    const value = JSON.parse(source || "null");
    if (typeof value?.fileName !== "string" || !Array.isArray(value.items) || !value.items.length || value.items.length > 60) return null;
    if (!value.items.every((item: unknown) => item !== null && typeof item === "object"
      && "name" in item && typeof item.name === "string" && "marker" in item && typeof item.marker === "string"
      && /^publicacao:[\da-f-]{36}$/i.test(item.marker))) return null;
    return { fileName: value.fileName, items: value.items };
  } catch { return null; }
}

export function importCatalogKeys(items: readonly { type?: string; serviceKey?: string | null; productName?: string | null }[]) {
  return new Set(items.flatMap(item => item.type === "catalog" ? [catalogServiceKey(item.serviceKey || item.productName || "")] : []).filter(Boolean));
}

export function importReviewWarnings(items: CatalogImportItem[], keys: ReadonlySet<string>) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = catalogServiceKey(item.name);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const warnings = new Map<string, string>();
  for (const item of items) {
    const key = catalogServiceKey(item.name);
    if (keys.has(key)) warnings.set(item.tempId, "Já existe uma oferta com este nome no catálogo.");
    else if ((counts.get(key) || 0) > 1) warnings.set(item.tempId, "Este nome se repete no arquivo.");
  }
  return warnings;
}

export function normalizeImportPreview(items: unknown[]) {
  return items.flatMap((value, index) => {
    const item = normalizeCatalogImportItem(value, index);
    return item ? [{ ...item, tempId: `${index + 1}-${item.tempId}` }] : [];
  });
}
