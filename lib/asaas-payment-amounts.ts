/** Provider amounts are evidence about one invoice, not a replacement price.
 * Keep the agreed principal separate from gross settlement and bank fees. */
export type AsaasMoneyFact = {
  version: 1; grossCents: number; originalCents: number | null; netCents: number | null; chargesCents: number | null;
  dueDate: string | null; originalDueDate: string | null; paidDate: string | null;
  discountUnits: number | null; discountType: "FIXED" | "PERCENTAGE" | null;
  discountDays: number | null; discountLimit: string | null; issues: string[];
};
export type PaymentAmounts = {
  principal: number; received: number; additions: number; discounts: number; net: number | null; fees: number | null;
  availability: "pending" | "available" | "external"; paidDate: string | null;
};
export function financeReceivedValue(row: { valor?: unknown; status?: unknown; paymentAmounts?: unknown }) {
  const principal = asaasMoneyCents(row.valor), amounts = object(row.paymentAmounts);
  const received = asaasMoneyCents(amounts?.received);
  const legacy = Number(row.valor);
  return ["pago", "paid", "recebido"].includes(String(row.status).toLowerCase()) && principal != null && asaasMoneyCents(amounts?.principal) === principal && received != null && received >= 0
    ? received / 100 : Number.isFinite(legacy) ? legacy : 0;
}
export function financePaymentDate(row: Record<string, unknown>): Date | string | null {
  const bankDay = day(object(row.paymentAmounts)?.paidDate); if (bankDay) return bankDay;
  for (const key of ["dataPagamento", "paymentConfirmedAt", "paidAt", "updatedAt", "createdAt"]) {
    const value = row[key], calendarDay = day(value); if (calendarDay) return calendarDay;
    if (typeof value === "string" && datePattern.test(value)) continue;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value;
    if (typeof value === "string" || typeof value === "number") {
      const parsed = new Date(value); if (Number.isFinite(parsed.getTime())) return parsed;
    }
    const stamp = object(value);
    if (typeof stamp?.toDate === "function") {
      try { const parsed = stamp.toDate(); if (parsed instanceof Date && Number.isFinite(parsed.getTime())) return parsed; } catch { /* Try the next recorded time. */ }
    }
    const seconds = stamp?.seconds ?? stamp?._seconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      const parsed = new Date(seconds * 1000); if (Number.isFinite(parsed.getTime())) return parsed;
    }
  }
  return null;
}
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
export function asaasMoneyCents(value: unknown): number | null {
  if (!(typeof value === "number" || typeof value === "string" && value === value.trim() && value !== "")) return null;
  const n = Number(value), cents = Math.round(n * 100);
  return Number.isFinite(n) && Number.isSafeInteger(cents) && Math.abs(n * 100 - cents) < 0.00001 ? cents : null;
}
function day(value: unknown) {
  if (typeof value !== "string" || !datePattern.test(value)) return null;
  const ms = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
const issueKeys = ["value", "originalValue", "netValue", "interestValue", "dueDate", "originalDueDate", "clientPaymentDate", "paymentDate", "discount"];
export function normalizeAsaasMoneyFact(payment: Record<string, unknown>): AsaasMoneyFact | null {
  const keys = ["originalValue", "netValue", "interestValue", "dueDate", "originalDueDate", "clientPaymentDate", "paymentDate", "discount"];
  if (!keys.some(k => payment[k] != null)) return null; // Preserve the legacy signed fact byte for byte.
  const issues: string[] = [];
  const amount = (key: string, signed = false) => {
    if (payment[key] == null) return null;
    const n = asaasMoneyCents(payment[key]);
    if (n == null || !signed && n < 0) { issues.push(key); return null; }
    return n;
  };
  const date = (key: string) => {
    if (payment[key] == null) return null;
    const d = day(payment[key]); if (!d) issues.push(key); return d;
  };
  const gross = amount("value"), net = amount("netValue", true), original = amount("originalValue"), charges = amount("interestValue");
  if (gross == null) issues.push("value");
  if (net != null && gross != null && net > gross) issues.push("netValue");
  const discount = object(payment.discount);
  let discountUnits: number | null = null, discountType: AsaasMoneyFact["discountType"] = null, discountDays: number | null = null, discountLimit: string | null = null;
  if (payment.discount != null) {
    if (!discount) issues.push("discount");
    else {
      discountUnits = asaasMoneyCents(discount.value);
      discountType = discount.type === "FIXED" || discount.type === "PERCENTAGE" ? discount.type : null;
      discountDays = Number.isSafeInteger(discount.dueDateLimitDays) && Number(discount.dueDateLimitDays) >= 0 && Number(discount.dueDateLimitDays) <= 36500 ? Number(discount.dueDateLimitDays) : null;
      discountLimit = discount.limitedDate == null ? null : day(discount.limitedDate);
      if (discountUnits == null || discountUnits < 0 || !discountType || discountType === "PERCENTAGE" && discountUnits > 10000 ||
        discount.dueDateLimitDays != null && discountDays == null || discount.limitedDate != null && discountLimit == null) issues.push("discount");
    }
  }
  const dueDate = date("dueDate"), originalDueDate = date("originalDueDate"), clientPaid = date("clientPaymentDate"), bankPaid = date("paymentDate");
  return { version: 1, grossCents: gross ?? 0, originalCents: original, netCents: net, chargesCents: charges, dueDate, originalDueDate,
    paidDate: clientPaid || bankPaid, discountUnits, discountType, discountDays, discountLimit, issues: [...new Set(issues)].sort() };
}
/** Canonical field order is stable after Firestore reorders object keys. Never
 * use an unsigned/unknown extra property to establish monetary authority. */
export function readAsaasMoneyFact(value: unknown): AsaasMoneyFact | null {
  const r = object(value); if (!r || r.version !== 1) return null;
  if (!Number.isSafeInteger(r.grossCents) || Number(r.grossCents) < 0) return null;
  for (const key of ["originalCents", "netCents", "chargesCents", "discountUnits", "discountDays"]) {
    if (r[key] !== null && (!Number.isSafeInteger(r[key]) || key !== "netCents" && Number(r[key]) < 0)) return null;
  }
  for (const key of ["dueDate", "originalDueDate", "paidDate", "discountLimit"]) if (r[key] !== null && !day(r[key])) return null;
  if (r.discountType !== null && r.discountType !== "FIXED" && r.discountType !== "PERCENTAGE" ||
    r.discountType === "PERCENTAGE" && Number(r.discountUnits) > 10000 || Number(r.discountDays) > 36500 ||
    !Array.isArray(r.issues) || r.issues.some(v => typeof v !== "string" || !issueKeys.includes(v))) return null;
  return { version: 1, grossCents: Number(r.grossCents), originalCents: r.originalCents as number | null, netCents: r.netCents as number | null,
    chargesCents: r.chargesCents as number | null, dueDate: r.dueDate as string | null, originalDueDate: r.originalDueDate as string | null,
    paidDate: r.paidDate as string | null, discountUnits: r.discountUnits as number | null, discountType: r.discountType as AsaasMoneyFact["discountType"],
    discountDays: r.discountDays as number | null, discountLimit: r.discountLimit as string | null, issues: [...new Set(r.issues as string[])].sort() };
}
type MoneyProof = { amountCents?: unknown; money?: unknown; event?: unknown; providerStatus?: unknown };
export function reconcileAsaasAmounts(proof: MoneyProof, principal: unknown, expectedDueDate?: unknown, paid = true): {
  matches: boolean; reason: string; amounts: PaymentAmounts | null; requiresReview?: boolean;
} {
  const expected = asaasMoneyCents(principal), gross = proof.amountCents;
  const reject = (reason: string) => ({ matches: false, reason, amounts: null });
  if (expected == null || expected < 0 || !Number.isSafeInteger(gross) || Number(gross) < 0) return reject("invalid_principal");
  const money = proof.money == null ? null : readAsaasMoneyFact(proof.money);
  if (proof.money != null && (!money || money.grossCents !== gross || money.issues.some(issue => issue !== "netValue"))) return reject("invalid_provider_amounts");
  if (money?.originalCents != null && money.originalCents !== expected) return reject("different_original_amount");
  const due = day(expectedDueDate);
  if (due && money?.originalDueDate && due !== money.originalDueDate) return reject("different_original_due_date");
  let additions = 0, discounts = 0;
  if (gross !== expected) {
    if (!paid || !money) return reject("different_amount");
    if (Number(gross) > expected) {
      additions = Number(gross) - expected;
      if (money.originalCents !== expected || money.chargesCents != null && money.chargesCents !== additions) return reject("unproven_additions");
    } else {
      if (!due || !money.paidDate || !money.discountUnits || !money.discountType || money.chargesCents) return reject("unproven_discount");
      const providerDue = money.originalDueDate || money.dueDate;
      if (providerDue !== due) return reject("different_discount_due_date");
      const calculated = money.discountType === "PERCENTAGE" ? Number((BigInt(expected) * BigInt(money.discountUnits) + BigInt(5000)) / BigInt(10000)) : money.discountUnits;
      const computedLimit = money.discountDays == null ? null : new Date(Date.parse(due + "T00:00:00Z") - money.discountDays * 86400000).toISOString().slice(0, 10);
      const limit = computedLimit && money.discountLimit ? (computedLimit < money.discountLimit ? computedLimit : money.discountLimit) : computedLimit || money.discountLimit;
      if (!limit || money.paidDate > limit || expected - Number(gross) !== calculated) return reject("discount_not_applicable");
      discounts = calculated;
    }
  } else if (paid && money?.chargesCents) return reject("unexplained_additions");
  const requiresReview = money?.issues.includes("netValue") === true;
  const net = requiresReview ? null : money?.netCents ?? null;
  if (net != null && net > Number(gross)) return reject("invalid_net_amount");
  return { matches: true, requiresReview, reason: additions ? "provider_additions" : discounts ? "provider_discount" : "exact_principal", amounts: {
    principal: expected / 100, received: Number(gross) / 100, additions: additions / 100, discounts: discounts / 100,
    net: net == null ? null : net / 100, fees: net == null ? null : (Number(gross) - net) / 100,
    availability: proof.providerStatus === "RECEIVED_IN_CASH" ? "external" : proof.event === "PAYMENT_RECEIVED" ? "available" : "pending", paidDate: money?.paidDate ?? null } };
}
export function asaasReceiptMatchesTerms(receipt: Record<string, unknown>, terms: { amount: number; dueDate: string; billingType: string }) {
  const paid = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(String(receipt.status));
  const money = normalizeAsaasMoneyFact(receipt), due = money?.originalDueDate || money?.dueDate;
  const method = receipt.billingType;
  const compatible = method === terms.billingType || paid && (terms.billingType === "BOLETO" && method === "PIX" || terms.billingType === "CREDIT_CARD" && method === "DEBIT_CARD");
  return compatible && due === terms.dueDate && reconcileAsaasAmounts({ amountCents: asaasMoneyCents(receipt.value), ...(money ? { money } : {}), providerStatus: receipt.status }, terms.amount, terms.dueDate, paid).matches;
}
