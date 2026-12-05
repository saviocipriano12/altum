import type { Scope } from "@/lib/mcp/scope-catalog";

export const APPS = [
  { id: "chatgpt", name: "ChatGPT", surface: "Pelo navegador no computador",
    steps: ["Abra Plugins no ChatGPT e escolha adicionar um servidor MCP personalizado. Em espaços com a interface anterior, abra Apps e escolha Criar.",
      "Cole o endereço da Cyprian e escolha OAuth. A opção depende do plano e da permissão do seu espaço de trabalho."],
    guide: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt" },
  { id: "claude", name: "Claude", surface: "Pelo site ou aplicativo de computador",
    steps: ["Abra Personalizar, depois Conectores, e adicione um conector personalizado.",
      "Cole o endereço e selecione OAuth. Se a organização gerencia conectores, peça a quem a administra para adicioná-lo."],
    guide: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
  { id: "codex", name: "Codex", surface: "Pelo terminal no computador",
    steps: ["Adicione a Cyprian como um servidor HTTP remoto do Codex usando o endereço abaixo.",
      "Inicie o login do servidor pelo Codex. A configuração local, se necessária, fica em Detalhes técnicos."],
    guide: "https://developers.openai.com/codex/mcp" },
  { id: "cursor", name: "Cursor", surface: "Pelo editor no computador",
    steps: ["No Cursor, adicione um servidor MCP remoto nas configurações do editor.",
      "Use o endereço da Cyprian como URL do servidor e inicie a conexão pelo Cursor."],
    guide: "https://cursor.com/guides/coding-agent-mcp" },
  { id: "other", name: "Outro aplicativo", surface: "Aplicativo com suporte a MCP remoto e OAuth",
    steps: ["Procure a opção para adicionar um servidor MCP remoto no aplicativo.",
      "Use o endereço da Cyprian e escolha OAuth. Consulte a documentação do aplicativo se ele pedir um tipo de autenticação diferente."],
    guide: null },
] as const;

export type AssistantApp = (typeof APPS)[number];
export type AssistantId = AssistantApp["id"];
export type WriteMode = "disabled" | "approval_required" | "autonomous";

export type Connection = {
  id: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  status: "active" | "expired" | "revoked";
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};

export type AccessPolicy = {
  enabled: boolean;
  writeMode: WriteMode;
  allowedClients: string[];
  notes: string;
};

export function hasAppRestriction(policy: AccessPolicy) {
  return policy.allowedClients.length > 0 && !policy.allowedClients.includes("other");
}

export type ConnectionStatus = {
  ok: boolean;
  tenantId: string;
  mcp: AccessPolicy;
  runtime?: {
    localReadEnabled?: boolean;
    routeEnabled?: boolean;
    contextSecretConfigured?: boolean;
    grantsConfigured?: boolean;
    currentUserGranted?: boolean;
  };
  capabilities?: { remoteMcp?: string };
  commands?: {
    remoteServerUrl?: string;
    codexLocal?: string;
    claudeDesktop?: string;
    demo?: string;
    oauthAuthorizeUrl?: string;
    oauthTokenUrl?: string;
    discoveryAuthorizationServer?: string;
    discoveryProtectedResource?: string;
  };
  connections: Connection[];
};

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

export function authorizedApp(connection: Connection): AssistantId {
  const value = (connection.clientId + " " + connection.clientName).toLowerCase();
  if (value.includes("chatgpt") || value.includes("openai")) return "chatgpt";
  if (value.includes("claude") || value.includes("anthropic")) return "claude";
  if (value.includes("cursor")) return "cursor";
  if (value.includes("codex")) return "codex";
  return "other";
}

export function safeConnectionAddress(value?: string, local = false) {
  try {
    if (!value) return "";
    const address = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
    if ((!local && loopback) || (address.protocol !== "https:" && !(local && loopback && address.protocol === "http:")) ||
        address.username || address.password || address.search || address.hash ||
        address.pathname !== "/api/mcp/remote") return "";
    return address.href;
  } catch {
    return "";
  }
}

export function appAllowed(policy: AccessPolicy, app: AssistantId) {
  return !policy.allowedClients.length || policy.allowedClients.includes("other") || policy.allowedClients.includes(app);
}
