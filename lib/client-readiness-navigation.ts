export const CLIENT_READINESS_PATH = "/cliente/painel/go-live";

export function whatsappDeliveryTestHref(tenantId: string, channelId: string) {
  const query = new URLSearchParams({ tenantId, channelId, deliveryCheck: "1", from: "implantacao", readinessItem: "channel_connected" });
  return "/cliente/painel/configuracoes/canais?" + query + "#teste-de-mensagens";
}

function criterionId(value?: string | null) {
  return value && /^[a-z][a-z0-9_-]{0,69}$/.test(value) ? value : null;
}

export function clientReadinessHref(tenantId: string, item?: string | null) {
  const query = new URLSearchParams({ tenantId });
  const id = criterionId(item);
  if (id) query.set("item", id);
  return `${CLIENT_READINESS_PATH}?${query}${id ? `#implantacao-${id}` : ""}`;
}

export function clientReadinessTaskHref(href: string, tenantId: string, item?: string) {
  if (!href.startsWith("/cliente/painel/")) return null;
  const url = new URL(href, "https://cyprian.invalid");
  if (url.origin !== "https://cyprian.invalid" || !url.pathname.startsWith("/cliente/painel/")) return null;
  url.searchParams.set("tenantId", tenantId);
  url.searchParams.set("from", "implantacao");
  const id = criterionId(item);
  if (id) url.searchParams.set("readinessItem", id);
  return `${url.pathname}${url.search}${url.hash}`;
}
