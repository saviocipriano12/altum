import { createHash } from "node:crypto";

/** @typedef {{ tenantId: string, channelId: string, phone: string }} WhatsAppChatScope */

/** @param {WhatsAppChatScope} scope */
function digest({ tenantId, channelId, phone }) {
  return createHash("sha256").update(JSON.stringify([tenantId, channelId, phone])).digest("hex");
}

/** @param {WhatsAppChatScope} scope */
export function legacyWhatsAppChatIdentityId(scope) {
  const { tenantId, channelId, phone } = scope;
  if (/@g\.us$/i.test(phone)) return `whatsapp_group_${digest({ ...scope, phone: phone.toLowerCase() })}`;
  return `whatsapp_${tenantId.trim().slice(0, 220)}_${channelId.trim().slice(0, 220)}_${phone.trim().slice(0, 40)}`
    .replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 220);
}

/** @param {WhatsAppChatScope} scope */
export function whatsappChatIdentityId(scope) {
  const { tenantId, channelId, phone } = scope;
  const legacy = legacyWhatsAppChatIdentityId(scope);
  if (/@g\.us$/i.test(phone)) return legacy;
  const complete = legacy === `whatsapp_${tenantId}_${channelId}_${phone}`;
  if (complete && [tenantId, channelId, phone].every(value => /^[a-zA-Z0-9-]+$/.test(value))) return legacy;
  return `whatsapp_direct_${digest(scope)}`;
}
