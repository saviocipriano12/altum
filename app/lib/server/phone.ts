export function normalizePhone(value?: string | null) {
  if (!value) return "";
  return value.replace(/\D/g, "");
}

export function normalizePhoneBR(value?: string | null) {
  const digits = normalizePhone(value);
  if (!digits) return "";
  if (value?.trimStart().startsWith("+") || digits.startsWith("55")) return digits;
  if (digits.length >= 10 && digits.length <= 11) return `55${digits}`;
  return digits;
}

