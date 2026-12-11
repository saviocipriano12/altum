export type ClientRouteAccessRule = {
  capability: string;
  title: string;
  description: string;
  offerAccountLink?: boolean;
};

const CLIENT_ROUTE_ACCESS_RULES: Array<{ prefix: string; rule: ClientRouteAccessRule }> = [
  { prefix: "/cliente/painel/configuracoes/meu-whatsapp", rule: { capability: "manage_personal_channel", title: "WhatsApp de trabalho restrito", description: "Peça a quem administra sua empresa para revisar sua permissão de conectar um número." } },
  { prefix: "/cliente/painel/configuracoes/usuarios", rule: { capability: "manage_users", title: "Gestão de acessos restrita", description: "Quem administra a empresa pode convidar pessoas e alterar permissões.", offerAccountLink: true } },
  { prefix: "/cliente/painel/configuracoes/times", rule: { capability: "manage_users", title: "Gestão de equipes restrita", description: "Quem administra a empresa pode criar times e alterar o acesso das pessoas.", offerAccountLink: true } },
  { prefix: "/cliente/painel/configuracoes/canais", rule: { capability: "manage_channels", title: "Gestão de canais restrita", description: "Seu perfil não pode conectar ou alterar os canais da empresa." } },
  { prefix: "/cliente/painel/configuracoes/integracoes", rule: { capability: "manage_channels", title: "Gestão de integrações restrita", description: "Seu perfil não pode conectar ou alterar integrações da empresa." } },
  { prefix: "/cliente/painel/configuracoes/mcp", rule: { capability: "manage_settings", title: "Acesso restrito", description: "A gestão de conexões exige acesso de administração da empresa." } },
  { prefix: "/cliente/painel/configuracoes/empresa", rule: { capability: "manage_settings", title: "Configuração da empresa restrita", description: "Somente administradores podem alterar os dados gerais da empresa." } },
  { prefix: "/cliente/painel/configuracoes/operacao", rule: { capability: "manage_settings", title: "Configuração operacional restrita", description: "Somente administradores podem alterar regras gerais da operação." } },
  { prefix: "/cliente/painel/ia", rule: { capability: "manage_ai", title: "Assistente Cyprian restrito", description: "Seu perfil pode usar a operação liberada, mas não alterar o comportamento da IA." } },
  { prefix: "/cliente/painel/handoffs", rule: { capability: "respond_inbox", title: "Fila de atendimento restrita", description: "Peça ao administrador o acesso para responder conversas." } },
  { prefix: "/cliente/painel/automacoes", rule: { capability: "manage_automations", title: "Automações restritas", description: "Seu perfil não pode criar ou alterar automações da empresa." } },
  { prefix: "/cliente/painel/logs", rule: { capability: "manage_settings", title: "Área técnica restrita", description: "Logs operacionais ficam disponíveis apenas para administradores e suporte técnico." } },
  { prefix: "/cliente/painel/go-live", rule: { capability: "manage_settings", title: "Implantação restrita", description: "Peça a quem administra a empresa para revisar seu acesso à implantação." } },
  { prefix: "/cliente/painel/onboarding", rule: { capability: "manage_settings", title: "Preparação da empresa restrita", description: "Peça a quem administra a empresa para revisar seu acesso à preparação." } },
];

export function getClientRouteAccessRule(pathname: string) {
  return CLIENT_ROUTE_ACCESS_RULES.find(({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.rule || null;
}
