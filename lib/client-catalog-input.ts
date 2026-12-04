export const catalogBulkLimit = 30;

const groupedInteger = /^\d{1,3}(?:\.\d{3})+$/;

export function catalogFormPriceValue(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("pt-BR", { useGrouping: false, maximumFractionDigits: 20 }) : "";
}

export function parseCatalogFormPrice(value: string): number | null {
  const text = value.trim().replace(/^R\$\s*/iu, "");
  if (!text) return null;
  const [whole, decimals, extra] = text.split(",");
  const localized = (groupedInteger.test(whole) || /^\d+$/.test(whole))
    && (decimals === undefined || /^\d+$/.test(decimals)) && extra === undefined;
  const normalized = localized ? text.replace(/\./g, "").replace(",", ".") : text;
  if (!(localized ? /^\d+(?:\.\d+)?$/ : /^\d+(?:\.\d{1,2})?$/).test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : null;
}

export function parseCatalogFormStock(value: string): number | null {
  const text = value.trim();
  const normalized = groupedInteger.test(text) ? text.replace(/\./g, "") : text;
  if (!/^\d+$/.test(normalized)) return null;
  const quantity = Number(normalized);
  return Number.isSafeInteger(quantity) ? quantity : null;
}
