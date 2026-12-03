export function directWhatsAppAddress(value: unknown) {
  if (typeof value !== "string") return null;
  const match = /^([0-9]+)(?::[0-9]+)?@(s\.whatsapp\.net|c\.us|lid)$/i.exec(value);
  return match ? { id: match[1], kind: match[2].toLowerCase() === "lid" ? "lid" as const : "phone" as const } : null;
}

export function evolutionLidForPhone(key: { remoteJid?: string; remoteJidAlt?: string } | null, phone: string) {
  const addresses = [directWhatsAppAddress(key?.remoteJid), directWhatsAppAddress(key?.remoteJidAlt)];
  if (!addresses.some((address) => address?.kind === "phone" && address.id === phone)) return null;
  return addresses.find((address) => address?.kind === "lid")?.id ?? null;
}
