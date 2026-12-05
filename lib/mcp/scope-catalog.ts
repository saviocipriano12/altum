export const scopes = [
  "context:read",
  "crm:read",
  "crm:write",
  "inbox:read",
  "inbox:write",
  "reports:read",
  "integrations:read",
  "integrations:write",
  "events:read",
  "marketing:read",
  "marketing:draft",
  "automation:write",
  "knowledge:write",
  "calendar:write",
  "settings:write",
  "ai:draft",
] as const;

export type Scope = (typeof scopes)[number];

export const MCP_WRITE_SCOPES = scopes.filter(
  (scope) => scope.endsWith(":write") || scope.endsWith(":draft")
);

const scopeDescriptions: Record<Scope, string> = {
  "context:read": "Consultar o contexto da empresa",
  "crm:read": "Consultar clientes e oportunidades",
  "crm:write": "Alterar clientes e oportunidades",
  "inbox:read": "Consultar conversas",
  "inbox:write": "Ações de atendimento e envio",
  "reports:read": "Consultar relatórios",
  "integrations:read": "Consultar canais e integrações",
  "integrations:write": "Alterar canais e integrações",
  "events:read": "Consultar eventos da operação",
  "marketing:read": "Consultar anúncios",
  "marketing:draft": "Preparar mudanças em anúncios",
  "automation:write": "Alterar automações",
  "knowledge:write": "Alterar a base de conhecimento",
  "calendar:write": "Alterar compromissos e retornos",
  "settings:write": "Alterar configurações",
  "ai:draft": "Preparar ajustes do Assistente Cyprian",
};

export function describeScope(scope: string) {
  return Object.hasOwn(scopeDescriptions, scope) ? scopeDescriptions[scope as Scope] : "Permissão adicional";
}
