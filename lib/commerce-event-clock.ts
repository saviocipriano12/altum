import type { ProviderClock } from "./provider-event-order";

const unknownClock = (): ProviderClock => ({ occurredAtMs: null, clockDomain: "unknown" });
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
/** Explicit resource-update clocks only. Creation, delivery and local receipt
 * times do not order a mutable product/order/cart snapshot. */
export function commerceResourceClock(provider: string, payload: unknown, resource: "product" | "order" | "cart"): ProviderClock {
  const envelope = record(payload), inner = record(envelope.data || envelope.payload || envelope.resource);
  const body = Object.keys(inner).length ? inner : envelope, nested = record(resource === "cart" ? body.cart || body.checkout || body.abandoned_checkout : body[resource]);
  const row = Object.keys(nested).length ? nested : body;
  const values = provider === "woocommerce" ? [row.date_modified_gmt] : [row.updated_at, row.updatedAt];
  const candidates = values.filter(value => value !== undefined && value !== null && value !== "");
  if (!candidates.length) return unknownClock();
  const parsed = candidates.map(value => {
    if (typeof value !== "string") return null;
    const text = provider === "woocommerce" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value) ? value + "Z" : value;
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(text);
    if (!match) return null;
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (year < 1970 || calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day
      || hour > 23 || minute > 59 || second > 59) return null;
    if (match[7] !== "Z") {
      const zoneHour = Number(match[7].slice(1, 3)), zoneMinute = Number(match[7].slice(4, 6));
      if (zoneHour > 14 || zoneMinute > 59 || zoneHour === 14 && zoneMinute !== 0) return null;
    }
    const millis = Date.parse(text);
    return Number.isFinite(millis) && millis > 0 ? millis : null;
  });
  if (parsed.some(value => value === null) || new Set(parsed).size !== 1) return unknownClock();
  return { occurredAtMs: parsed[0]!, clockDomain: `commerce:${provider}:absolute` };
}
