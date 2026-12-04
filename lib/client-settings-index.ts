export const CLIENT_SETTINGS_INDEX = "/cliente/painel/configuracoes";
export const SETTINGS_SEARCH_LIMIT = 100;

export const CLIENT_SETTINGS_SECTIONS = [
  { id: "conta-pessoal", title: "Minha conta" },
  { id: "empresa-assinatura", title: "Empresa e assinatura" },
  { id: "atendimento-integracoes", title: "Atendimento e integrações" },
  { id: "ferramentas-avancadas", title: "Ferramentas avançadas" },
] as const;

export type ClientSettingsSection = (typeof CLIENT_SETTINGS_SECTIONS)[number]["id"];

const settingsSearchConnectors = new Set([
  "como", "onde", "meu", "minha", "meus", "minhas", "de", "do", "da", "para", "com",
  "alterar", "mudar", "mudo", "trocar", "troco", "ver", "vejo",
]);

export function canOpenClientSettings(hasCapability: (capability: string) => boolean) {
  return ["manage_settings", "manage_users", "manage_channels", "manage_automations"].some(hasCapability);
}

export function matchesSettingsSearch(query: string, text: string) {
  const normalize = (value: string) => value.normalize("NFD")
    .replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").replace(/[^a-z0-9 ]/g, " ").trim();
  const indexed = normalize(text);
  const words = normalize(query).split(/\s+/).filter(word => word.length > 1 && !settingsSearchConnectors.has(word));
  return words.length === 0 ? !query.trim() : words.every(word => indexed.includes(word));
}

export function clientSettingsHref(tenantId?: string, search?: string | null, section?: string | null) {
  const params = new URLSearchParams();
  if (tenantId) params.set("tenantId", tenantId);
  const query = search?.trim().slice(0, SETTINGS_SEARCH_LIMIT);
  if (query) params.set("q", query);
  const hash = query ? "#busca-ajustes" : CLIENT_SETTINGS_SECTIONS.some(item => item.id === section) ? `#${section}` : "";
  return `${CLIENT_SETTINGS_INDEX}${params.size ? `?${params}` : ""}${hash}`;
}
