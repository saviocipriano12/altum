"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import {
  Bell, Building2, CalendarDays, ChevronRight, Clock3, CreditCard, Instagram, LockKeyhole, MessageSquare,
  Plug, Rocket, Search, ShieldCheck, Shuffle, Terminal, Trash2, UserRound, UsersRound, X, type LucideIcon,
} from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { getClientRouteAccessRule } from "@/lib/client-route-access";
import { getTenantModuleForClientPath } from "@/lib/tenant-entitlements";
import {
  CLIENT_SETTINGS_SECTIONS, SETTINGS_SEARCH_LIMIT, clientSettingsHref, matchesSettingsSearch, type ClientSettingsSection,
} from "@/lib/client-settings-index";
import styles from "./settings-index.module.css";

type Destination = {
  section: ClientSettingsSection;
  href: string;
  title: string;
  detail: string;
  searchTerms: string;
  icon: LucideIcon;
  capability?: string;
  billing?: boolean;
};

const destinations: Destination[] = [
  { section: "conta-pessoal", href: "/cliente/painel/conta?secao=perfil", title: "Perfil",
    detail: "Altere seu nome e sua foto.", searchTerms: "avatar imagem sobrenome", icon: UserRound },
  { section: "conta-pessoal", href: "/cliente/painel/conta?secao=acesso", title: "E-mail e senha",
    detail: "Altere como você entra na Cyprian.", searchTerms: "login acesso credenciais email segurança trocar", icon: LockKeyhole },
  { section: "conta-pessoal", href: "/cliente/painel/conta?secao=preferencias", title: "Preferências",
    detail: "Aparência e notificações no seu dispositivo.", searchTerms: "tema escuro claro alertas avisos som", icon: Bell },
  { section: "empresa-assinatura", href: "/cliente/painel/configuracoes/empresa", title: "Dados da empresa",
    detail: "Nome comercial, contato e endereço.", searchTerms: "cnpj telefone endereço comercial segmento site", icon: Building2 },
  { section: "empresa-assinatura", href: "/cliente/painel/configuracoes/empresa?secao=expediente", title: "Expediente",
    detail: "Configure o horário semanal e o fuso da empresa.", searchTerms: "horario comercial feriado fim semana fuso", icon: Clock3 },
  { section: "empresa-assinatura", href: "/cliente/painel/configuracoes/empresa?secao=resumo", title: "Resumo diário",
    detail: "Escolha quem recebe o fechamento por WhatsApp.", searchTerms: "relatorio diario resultado fechamento envio dono modelo", icon: MessageSquare },
  { section: "empresa-assinatura", href: "/cliente/painel/configuracoes/faturamento", title: "Plano e faturamento",
    detail: "Assinatura, cobranças e forma de pagamento.", searchTerms: "cartão crédito boleto pix faturas mensalidade nota fiscal trocar renovar", icon: CreditCard, billing: true },
  { section: "empresa-assinatura", href: "/cliente/painel/onboarding", title: "Preparar empresa",
    detail: "Comece ou retome a configuração da operação.", searchTerms: "primeiro acesso roteiro implantação configurar funil", icon: Rocket, capability: "manage_settings" },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/canais", title: "Canais da empresa",
    detail: "Conecte WhatsApp, Instagram e Messenger.", searchTerms: "qr código desconectado reconectar número chat", icon: MessageSquare },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/meu-whatsapp", title: "Meu WhatsApp",
    detail: "Conecte seu número de trabalho.", searchTerms: "qr código whatsapp pessoal vendedor celular número", icon: MessageSquare },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/times", title: "Pessoas, times e acessos",
    detail: "Convide pessoas e ajuste suas permissões.", searchTerms: "usuários equipe colaboradores vendedor convidar gerente membro", icon: UsersRound },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/operacao", title: "Distribuição de atendimento",
    detail: "Ajuste a fila, os responsáveis e a meta de resposta.", searchTerms: "rodízio carteira fila operação distribuição sla atribuir regras", icon: Shuffle },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/integracoes", title: "Lojas e outras integrações",
    detail: "Conecte serviços de comércio, pagamentos e anúncios.", searchTerms: "ecommerce shopify nuvemshop woocommerce asaas meta google ads", icon: Plug },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/integracoes/agenda", title: "Google Calendar",
    detail: "Consulte a disponibilidade da agenda da empresa.", searchTerms: "agenda calendário reunião horários conflito", icon: CalendarDays },
  { section: "atendimento-integracoes", href: "/cliente/painel/configuracoes/social", title: "Respostas nas redes sociais",
    detail: "Tenha respostas para comentários e mensagens do Instagram.", searchTerms: "dm directs automáticas seguidores regras social", icon: Instagram },
  { section: "ferramentas-avancadas", href: "/cliente/painel/go-live", title: "Verificar implantação",
    detail: "Confira o que falta para liberar a operação.", searchTerms: "prontidão validação diagnóstico checklist ativar aprovação", icon: ShieldCheck },
  { section: "ferramentas-avancadas", href: "/cliente/painel/configuracoes/lixeira", title: "Lixeira",
    detail: "Consulte e restaure itens excluídos.", searchTerms: "excluir restaurar recuperar apagar removidos", icon: Trash2, capability: "manage_settings" },
  { section: "ferramentas-avancadas", href: "/cliente/painel/configuracoes/mcp", title: "Assistentes externos",
    detail: "Conecte aplicativos e gerencie suas autorizações.", searchTerms: "api mcp protocolo chatgpt claude codex cursor oauth autorização", icon: Plug },
  { section: "ferramentas-avancadas", href: "/cliente/painel/logs", title: "Histórico técnico",
    detail: "Consulte eventos e diagnósticos da operação.", searchTerms: "logs auditoria falhas integração desenvolvedor", icon: Terminal },
];

function destinationHref(destination: Pick<Destination, "href" | "section">, tenantId: string | undefined, query: string) {
  const [path, searchParams] = destination.href.split("?");
  const params = new URLSearchParams(searchParams);
  if (tenantId) params.set("tenantId", tenantId);
  params.set("from", "settings");
  params.set("settingsGroup", destination.section);
  if (query) params.set("settingsSearch", query);
  return `${path}?${params}`;
}

export default function ClienteConfiguracoesPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const search = useSearchParams();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => (search.get("q") || "").slice(0, SETTINGS_SEARCH_LIMIT));
  const term = query.trim();
  const tenantId = tenant?.tenantId;
  const canManageBilling = tenant?.tenantRole === "client_owner" || tenant?.tenantRole === "client_admin";

  const available = destinations.filter(destination => {
    const [path] = destination.href.split("?");
    const moduleId = getTenantModuleForClientPath(path);
    if (moduleId && !hasModule(moduleId)) return false;
    const capability = destination.capability ?? getClientRouteAccessRule(path)?.capability;
    if (capability && !hasCapability(capability)) return false;
    if (destination.billing && !canManageBilling) return false;
    return destination.href !== "/cliente/painel/configuracoes/social" ||
      hasCapability("manage_channels") || hasCapability("manage_automations");
  });

  const groups = CLIENT_SETTINGS_SECTIONS.map(section => ({
    ...section,
    items: available.filter(item => item.section === section.id &&
      matchesSettingsSearch(term, `${item.title} ${item.detail} ${item.searchTerms}`)),
  })).filter(section => section.items.length);
  const matches = groups.reduce((total, group) => total + group.items.length, 0);
  const showSupport = Boolean(term) && matchesSettingsSearch(term, "Falar com suporte ajuda atendimento problema falar com alguém");
  const resultCount = matches + Number(showSupport);

  function updateQuery(value: string) {
    setQuery(value);
    const href = clientSettingsHref(tenantId, value);
    window.history.replaceState(null, "", href.split("#")[0]);
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Configurações</h1>
      </header>
      <div className={styles.layout}>
        {groups.length > 1 ? <nav className={styles.sections} aria-label="Categorias de configurações">
          <ul>{groups.map(({ id, title }) => <li key={id}><a href={`#${id}`}>{title}</a></li>)}</ul>
        </nav> : null}
        <div className={styles.content}>
          <div className={styles.search} role="search" aria-label="Busca de configurações">
            <Search size={18} aria-hidden="true" />
            <label htmlFor="busca-ajustes" className="sr-only">Buscar um ajuste</label>
            <input id="busca-ajustes" ref={input} type="search" maxLength={SETTINGS_SEARCH_LIMIT}
              value={query} onChange={event => updateQuery(event.target.value)} autoComplete="off"
              placeholder="Buscar um ajuste" />
            {query ? <button type="button" aria-label="Limpar busca" onClick={() => { updateQuery(""); input.current?.focus(); }}>
              <X size={17} aria-hidden="true" />
            </button> : null}
          </div>
          {term ? <p role="status" className={styles.resultCount}>
            {resultCount === 0 ? "Nenhum ajuste encontrado." : `${resultCount} ${resultCount === 1 ? "resultado" : "resultados"}`}
          </p> : null}
          {term && resultCount === 0 ? <div className={styles.empty}>
            <p>Tente buscar por foto, senha, notificações ou outro nome do ajuste.</p>
            <ClienteHelp label="Falar com suporte" subject="Configurações" />
          </div> : null}
          {groups.map(({ id, title, items }) => (
            <section key={id} id={id} className={styles.group} aria-labelledby={`${id}-titulo`}>
              <h2 id={`${id}-titulo`}>{title}</h2>
              <ul className={styles.list}>
                {items.map(({ icon: Icon, ...item }) => (
                  <li key={item.href}>
                    <Link href={destinationHref(item, tenantId, term)} prefetch={false}>
                      <Icon size={19} aria-hidden="true" />
                      <span><strong>{item.title}</strong><span>{item.detail}</span></span>
                      <ChevronRight size={17} aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {!term || showSupport ? <div className={styles.help}>
            <ClienteHelp label="Falar com suporte" subject="Configurações" />
          </div> : null}
        </div>
      </div>
    </div>
  );
}
