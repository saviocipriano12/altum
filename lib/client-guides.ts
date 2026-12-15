import { getClientRouteAccessRule } from "./client-route-access";
import { getTenantModuleForClientPath, type TenantModuleId } from "./tenant-entitlements";
import { BUSINESS_ASK_CAPABILITIES } from "./client-business-chat";

export const CLIENT_GUIDES_PATH = "/cliente/painel/guias";
export type ClientGuide = {
  id: string; title: string; group: string; path: string; description: string;
  before: string; steps: readonly string[]; result: string;
  aliases?: readonly string[]; capability?: string; anyCapability?: readonly string[];
  module?: TenantModuleId; billing?: boolean;
};

export const CLIENT_GUIDES: readonly ClientGuide[] = [
  { id: "inicio", title: "Organizar o dia pelo Início", group: "Atendimento e vendas", path: "/cliente/painel",
    description: "Encontre o que precisa de atenção e abra a próxima tarefa.", before: "Selecione a empresa em que vai trabalhar.",
    steps: ["Confira as conversas que precisam de resposta e os retornos do dia.", "Abra uma pendência para consultar o cliente e o histórico antes de agir.", "Conclua o atendimento ou registre a próxima ação na ficha do cliente."], result: "Cada pendência tem um próximo passo acompanhado pela equipe." },
  { id: "conversas", title: "Atender uma conversa", group: "Atendimento e vendas", path: "/cliente/painel/inbox",
    description: "Responda pelo canal do cliente e mantenha o histórico no mesmo lugar.", before: "O canal precisa estar conectado e seu perfil precisa ter permissão para responder.",
    steps: ["Busque o contato ou escolha uma conversa na fila. Confira o ícone e o nome do canal.", "Leia o histórico e confira quem está responsável. Use Assumir quando for atender.", "Escreva a resposta, anexe um arquivo ou grave um áudio. Revise o conteúdo antes de enviar.", "Use Nota interna para falar com a equipe. Ao terminar, resolva a conversa ou registre um retorno."], result: "A resposta fica no histórico com sua situação de envio. Uma falha pode ser conferida na própria conversa." },
  { id: "clientes", title: "Acompanhar clientes e oportunidades", group: "Atendimento e vendas", path: "/cliente/painel/crm", aliases: ["/cliente/painel/pipeline"],
    description: "Veja a negociação, o responsável e o que fazer depois.", before: "Tenha acesso ao CRM e ao registro do cliente.",
    steps: ["Localize o cliente na lista ou no funil e abra sua ficha.", "Confira os dados de contato, o responsável, a etapa e as informações registradas pela IA.", "Abra a conversa, a proposta ou a agenda pela ficha para continuar o atendimento com contexto.", "Registre a próxima ação e ajuste os dados que precisarem de revisão."], result: "A equipe consegue retomar a negociação pela ficha do cliente." },
  { id: "agenda", title: "Marcar e acompanhar compromissos", group: "Atendimento e vendas", path: "/cliente/painel/agenda",
    description: "Organize reuniões e retornos por dia ou semana.", before: "Seu perfil precisa permitir a edição da agenda para criar ou alterar compromissos.",
    steps: ["Escolha o dia e confira os compromissos já registrados.", "Crie o compromisso com o cliente, o responsável e o horário combinado.", "Abra o compromisso para revisar os dados, reagendar ou cancelar quando necessário.", "Confira a situação de sincronização se estiver usando Google Calendar."], result: "O compromisso pode ser consultado pela agenda e pela ficha vinculada." },
  { id: "retornos", title: "Preparar um retorno ao cliente", group: "Atendimento e vendas", path: "/cliente/painel/follow-ups",
    description: "Retome a conversa no momento combinado.", before: "Confira o último contato e a preferência do cliente antes de preparar o retorno.",
    steps: ["Abra o retorno para identificar o cliente, a data e a conversa de origem.", "Leia o histórico e confira se a dúvida ou a negociação ainda está em aberto.", "Prepare a mensagem usando o contexto anterior e confira o canal de envio.", "Após atender, conclua a tarefa ou defina a nova data combinada."], result: "O retorno fica acompanhado sem perder a origem da conversa." },
  { id: "propostas", title: "Criar e retomar uma proposta", group: "Atendimento e vendas", path: "/cliente/painel/comercial", capability: "manage_commercial",
    description: "Registre a oferta, revise as condições e acompanhe a decisão.", before: "Tenha o cliente cadastrado e os valores e condições que podem ser oferecidos.",
    steps: ["Abra Propostas pela ficha do cliente ou pela área comercial e escolha Nova proposta.", "Confira o cliente e preencha título, valor, validade e escopo. Salve como rascunho para revisar.", "Abra a proposta salva e confira a versão antes de enviar ou registrar a decisão do cliente.", "Se o salvamento for interrompido, reabra o formulário e confira a proposta encontrada antes de criar outra."], result: "A proposta fica vinculada ao cliente. Os campos em edição são guardados nesta aba por até 24 horas e removidos ao sair da conta." },
  { id: "catalogo", title: "Preparar produtos e serviços", group: "Crescimento", path: "/cliente/painel/produtos-servicos", capability: "manage_ai",
    description: "Dê à equipe e à IA informações comerciais que podem ser usadas no atendimento.", before: "Separe nome, descrição, preço, condições e disponibilidade da oferta.",
    steps: ["Abra o Catálogo e cadastre ou escolha o produto ou serviço.", "Revise descrição, preço, condições, imagens e disponibilidade.", "Salve e confira a ficha da oferta que será usada pela equipe.", "Ao preparar uma proposta a partir da oferta, revise o valor final e o escopo com o cliente."], result: "As ofertas cadastradas servem de referência para atendimento e propostas." },
  { id: "cobrancas", title: "Cobrar e acompanhar um pagamento de cliente", group: "Atendimento e vendas", path: "/cliente/painel/comercial?tab=finance", capability: "manage_commercial",
    description: "Consulte os recebimentos e prepare a cobrança de uma venda.", before: "Confira o cliente, o valor e as condições acordadas. A cobrança por um provedor depende da conexão correspondente.",
    steps: ["Abra Cobranças na área comercial ou pela ficha do cliente.", "Escolha Nova cobrança ou abra a proposta aprovada que deve originar o recebimento.", "Revise o cliente, o valor, o vencimento e a forma de pagamento antes de confirmar.", "Acompanhe a situação informada pelo provedor e abra os detalhes para conferir falhas ou pagamentos pendentes."], result: "A cobrança comercial fica vinculada ao cliente e pode ser acompanhada separadamente da assinatura da Cyprian." },
  { id: "captacao", title: "Captar contatos por um formulário", group: "Crescimento", path: "/cliente/painel/captacao", capability: "view_team_records",
    description: "Prepare um formulário ou link e acompanhe os contatos recebidos.", before: "Defina quais dados são necessários para iniciar o atendimento.",
    steps: ["Abra Captação em Campanhas e crie ou escolha um formulário.", "Revise os campos, a mensagem e o destino do contato recebido.", "Confira a prévia e salve a configuração antes de divulgar o link.", "Faça um preenchimento de teste e acompanhe a entrada para conferir o registro e o atendimento."], result: "A entrada pode ser conferida com sua origem e o cliente relacionado." },
  { id: "equipe-atendimento", title: "Assumir um atendimento encaminhado pela IA", group: "Atendimento e vendas", path: "/cliente/painel/handoffs",
    description: "Continue a conversa com o contexto que já foi levantado.", before: "Seu perfil precisa permitir responder conversas.",
    steps: ["Abra Atendimento humano dentro de Assistente Cyprian ou consulte os pedidos de atendimento em Conversas.", "Confira o motivo do encaminhamento e o histórico do cliente.", "Assuma o atendimento quando for responsável por continuar a conversa.", "Responda ao pedido e defina a próxima ação ou a conclusão do caso."], result: "O cliente é atendido pela equipe com o contexto da conversa preservado." },
  { id: "empresa", title: "Revisar os dados da empresa", group: "Conta e configuração", path: "/cliente/painel/configuracoes/empresa",
    description: "Mantenha as informações da operação e as preferências da empresa atualizadas.", before: "Seu perfil precisa permitir administrar as configurações da empresa.",
    steps: ["Abra Empresa nas configurações.", "Confira os dados e as preferências da operação exibidos na tela.", "Revise o que será alterado e salve a seção correspondente.", "Volte à Implantação para conferir se ainda existem pendências de preparação."], result: "A empresa usa os dados e as preferências que foram confirmados nas configurações." },
  { id: "reunioes-ia", title: "Acompanhar uma reunião assistida", group: "Atendimento e vendas", path: "/cliente/painel/reunioes-assistidas",
    description: "Organize o acompanhamento da reunião e confira os registros disponíveis.", before: "O módulo de reuniões assistidas precisa estar liberado para a empresa.",
    steps: ["Abra Reuniões IA pela Agenda.", "Localize a reunião e confira os participantes e a situação do acompanhamento.", "Abra os registros disponíveis para revisar os assuntos e os próximos passos.", "Confira os encaminhamentos antes de usar o resumo no acompanhamento comercial."], result: "A equipe consegue consultar os registros disponíveis e continuar as ações combinadas." },
  { id: "campanhas", title: "Acompanhar campanhas de anúncios", group: "Crescimento", path: "/cliente/painel/campanhas", capability: "view_team_records",
    description: "Confira investimento, contatos e resultados das campanhas.", before: "Conecte as contas de anúncios para consultar os dados disponíveis.",
    steps: ["Abra Campanhas e confira as contas conectadas e o período consultado.", "Revise investimento, contatos e resultados apresentados para cada campanha.", "Abra o cliente ou a oportunidade relacionada quando precisar conferir a origem.", "Use os resultados para revisar a campanha na conta de anúncios correspondente."], result: "Os dados disponíveis ajudam a acompanhar a origem dos contatos e o desempenho comercial." },
  { id: "disparos", title: "Preparar um disparo de WhatsApp", group: "Crescimento", path: "/cliente/painel/disparos", capability: "manage_automations",
    description: "Escolha o público, revise a mensagem e acompanhe cada destinatário.", before: "Tenha um número conectado e contatos com autorização para receber a campanha.",
    steps: ["Abra Disparos e crie ou edite a campanha. Escolha o número remetente.", "Prepare a mensagem. Quando o número exigir um modelo aprovado pela Meta, selecione o modelo e confira seus campos.", "Escolha o público e o agendamento. Confira a prévia, os destinatários elegíveis e os motivos de exclusão.", "Salve o rascunho ou confirme o envio depois da revisão. Acompanhe os resultados e abra as respostas em Conversas."], result: "A campanha mostra a situação dos destinatários para conferir entregas, falhas e respostas." },
  { id: "instagram", title: "Automatizar o Instagram", group: "Crescimento", path: "/cliente/painel/automacao-instagram", aliases: ["/cliente/painel/automacoes/instagram"], anyCapability: ["manage_automations", "manage_channels"],
    description: "Configure respostas a mensagens e comentários com uma regra clara.", before: "Conecte a conta de Instagram que será usada na automação.",
    steps: ["Escolha a conta e o objetivo, como responder DMs ou iniciar uma conversa a partir de um comentário.", "Defina as palavras-chave ou a publicação que deve acionar a regra.", "Revise a mensagem, o escopo da regra e as possíveis sobreposições com outras regras.", "Teste antes de ativar e acompanhe o histórico para conferir o resultado."], result: "Você consegue conferir quais regras atuaram e revisar os casos que precisarem de atenção." },
  { id: "automacoes", title: "Configurar uma rotina comercial", group: "Crescimento", path: "/cliente/painel/automacoes",
    description: "Escolha o que deve acontecer e em qual situação.", before: "Defina o objetivo da rotina e quem deve acompanhar seus resultados.",
    steps: ["Abra Automações e escolha WhatsApp, Instagram ou Rotinas comerciais.", "Nos fluxos comerciais, escolha um modelo ou use Novo fluxo.", "Revise o gatilho, as condições, o tempo de espera e as ações. Confira a situação ativa ou pausada antes de salvar.", "Acompanhe Atividade dos fluxos para verificar execuções, falhas e casos que não atenderam às condições."], result: "A rotina fica configurada com um gatilho e ações que podem ser acompanhados." },
  { id: "relatorios", title: "Ler os resultados da operação", group: "Crescimento", path: "/cliente/painel/metricas", aliases: ["/cliente/painel/relatorios"], capability: "view_metrics",
    description: "Confira atendimento, oportunidades e vendas no período escolhido.", before: "Escolha a empresa e um período que faça sentido para a comparação.",
    steps: ["Abra Relatórios e escolha a visão executiva ou os relatórios comerciais.", "Confira o período, a atualização dos dados e os filtros em uso.", "Abra os registros relacionados para entender pendências ou resultados fora do esperado.", "Compare os resultados com as ações da equipe e com as campanhas do mesmo período."], result: "Você consegue identificar o que precisa de ação e conferir os registros que sustentam os números." },
  { id: "assistente", title: "Configurar e testar a IA", group: "Inteligência", path: "/cliente/painel/ia",
    description: "Defina o papel da IA e confira como ela atende antes de liberar seu uso.", before: "Prepare informações reais da empresa, ofertas e limites do atendimento.",
    steps: ["Abra Assistente Cyprian e escolha o papel e o objetivo do atendimento.", "Revise as orientações, a base de conhecimento e quando a equipe deve assumir.", "Salve as configurações e use a conversa de teste com dúvidas, objeções e pedidos de reunião.", "Revise respostas incorretas na base e confira os canais em que a IA deve atuar."], result: "A IA usa o contexto configurado. A conversa de teste permite revisar o comportamento antes do atendimento real." },
  { id: "conhecimento", title: "Atualizar a base de conhecimento", group: "Inteligência", path: "/cliente/painel/conhecimento", capability: "manage_ai",
    description: "Mantenha respostas, políticas e orientações comerciais atualizadas.", before: "Use informações aprovadas e atuais da empresa.",
    steps: ["Abra Conhecimento dentro de Assistente Cyprian.", "Cadastre ou revise as informações e perguntas frequentes relacionadas ao atendimento.", "Retire informações vencidas ou contraditórias e salve a versão revisada.", "Faça uma pergunta de teste para conferir se a resposta usa a informação correta."], result: "A equipe tem uma referência revisada para orientar o atendimento da IA." },
  { id: "perguntar", title: "Consultar a operação pela Cyprian", group: "Inteligência", path: "/cliente/painel/perguntar-cyprian", aliases: ["/cliente/painel/perguntar-altum"], anyCapability: BUSINESS_ASK_CAPABILITIES,
    description: "Faça perguntas sobre clientes, pendências e resultados da empresa.", before: "Seu acesso define quais dados podem entrar na resposta.",
    steps: ["Abra Perguntar à Cyprian e escolha uma sugestão ou escreva sua pergunta.", "Envie a pergunta e leia a resposta antes de decidir o que fazer.", "Abra Dados usados na resposta para conferir as fontes e o momento da consulta.", "Continue com uma pergunta relacionada ou use Nova conversa para começar outro assunto."], result: "As respostas ajudam a localizar prioridades com base nos registros que seu perfil pode consultar." },
  { id: "conta", title: "Alterar perfil, acesso e preferências", group: "Conta e configuração", path: "/cliente/painel/conta",
    description: "Encontre nome, foto, e-mail, senha e preferências da sua conta.", before: "Use a conta que deseja alterar e tenha acesso ao novo e-mail quando for trocá-lo.",
    steps: ["Abra Minha conta pelo seu nome no menu da plataforma.", "Em Perfil, revise o nome e a foto e salve a alteração.", "Em Acesso, escolha a troca de e-mail ou de senha e siga as confirmações solicitadas.", "Em Preferências, revise os avisos e as opções de uso disponíveis."], result: "As alterações pertencem à sua conta. A troca de e-mail depende da confirmação no endereço novo." },
  { id: "canais", title: "Conectar um canal da empresa", group: "Conta e configuração", path: "/cliente/painel/configuracoes/canais",
    description: "Conecte o número ou a conta que sua equipe usará para atender.", before: "Tenha acesso de administração do canal e permissão para gerenciar os canais da empresa.",
    steps: ["Abra Configurações e entre em Canais da empresa.", "Escolha o tipo de canal e siga a autorização ou a leitura de QR indicada na tela.", "Confira a situação da conexão e conclua as etapas que estiverem pendentes.", "Faça um atendimento de teste e confira a chegada da mensagem e a entrega da resposta."], result: "O canal conectado pode ser acompanhado nas configurações e usado nos atendimentos liberados." },
  { id: "meu-whatsapp", title: "Conectar meu WhatsApp de trabalho", group: "Conta e configuração", path: "/cliente/painel/configuracoes/meu-whatsapp", module: "whatsapp",
    description: "Use um número vinculado ao seu acesso de vendedor.", before: "Seu administrador precisa liberar o uso de um canal pessoal de trabalho.",
    steps: ["Abra Meu WhatsApp e confira se o número será associado ao seu usuário.", "Inicie a conexão e siga as instruções exibidas no QR.", "Confira a situação do canal antes de enviar mensagens.", "Teste uma conversa e revise a conexão se a entrega ficar pendente ou falhar."], result: "O número fica associado ao acesso e às permissões configuradas para seu trabalho." },
  { id: "equipe", title: "Convidar a equipe e revisar acessos", group: "Conta e configuração", path: "/cliente/painel/configuracoes/usuarios", aliases: ["/cliente/painel/configuracoes/times"],
    description: "Organize quem pode atender, acompanhar e administrar a operação.", before: "Tenha permissão para gerenciar os usuários da empresa.",
    steps: ["Abra Usuários ou Times nas configurações.", "Convide a pessoa ou escolha o usuário que precisa de revisão.", "Confira o papel, as permissões e o acesso aos registros da equipe.", "Peça que a pessoa entre na própria conta e confira as áreas liberadas."], result: "Cada integrante trabalha com o acesso definido para sua função." },
  { id: "integracoes", title: "Conectar outras plataformas", group: "Conta e configuração", path: "/cliente/painel/configuracoes/integracoes",
    description: "Encontre a conexão de loja, agenda ou plataforma usada pela empresa.", before: "Tenha acesso de administração da plataforma que será conectada.",
    steps: ["Abra Integrações e escolha a plataforma desejada.", "Confira os dados e as permissões solicitadas antes de autorizar a conexão.", "Conclua o procedimento e revise a situação exibida na Cyprian.", "Faça uma operação de teste e confira se o registro chegou ao lugar esperado."], result: "A situação da integração mostra o que está conectado e o que ainda precisa de atenção." },
  { id: "faturamento", title: "Consultar plano e pagamento da Cyprian", group: "Conta e configuração", path: "/cliente/painel/configuracoes/faturamento", aliases: ["/cliente/painel/assinatura"], billing: true,
    description: "Veja a assinatura da plataforma, as cobranças e a forma de pagamento.", before: "O acesso é reservado a quem administra a assinatura da empresa.",
    steps: ["Abra Plano e faturamento nas configurações.", "Confira o plano, a situação da assinatura e as cobranças disponíveis.", "Abra a cobrança ou a forma de pagamento para consultar as opções exibidas pelo provedor.", "Se precisar de ajuda com a troca de cartão, use o atendimento indicado na própria tela."], result: "Você consegue conferir a assinatura e pedir ajuda com uma cobrança específica." },
  { id: "implantacao", title: "Preparar a empresa para o uso real", group: "Conta e configuração", path: "/cliente/painel/go-live", aliases: ["/cliente/painel/onboarding"],
    description: "Acompanhe as pendências de configuração e os testes da operação.", before: "Tenha permissão para administrar as configurações da empresa.",
    steps: ["Abra Implantação pelo menu da conta.", "Confira cada critério e abra a configuração relacionada para resolver uma pendência.", "Prepare as informações da empresa, a IA, a equipe e os canais de atendimento.", "Execute os testes indicados e revise os resultados antes de liberar o atendimento automático."], result: "A tela reúne os critérios prontos e as etapas que ainda precisam de validação." },
  { id: "suporte", title: "Pedir ajuda dentro da plataforma", group: "Conta e configuração", path: "/cliente/painel/suporte",
    description: "Converse com o agente e acompanhe um pedido de atendimento.", before: "Abra a ajuda na tela em que encontrou o problema para preservar o contexto.",
    steps: ["Use o botão Ajuda no canto da tela e descreva o que aconteceu.", "Leia a orientação e confira qualquer ação ou confirmação que o suporte solicitar.", "Minimize e reabra quando precisar continuar. Use a opção de página completa para ampliar a conversa.", "Se for necessário atendimento humano, revise o pedido e acompanhe o protocolo em Meus pedidos de suporte."], result: "A conversa e o protocolo ajudam a continuar o atendimento com o problema identificado." },
];

export function clientGuideHref(tenantId: string, guideId?: string) {
  const params = new URLSearchParams({ tenantId });
  if (guideId && CLIENT_GUIDES.some(guide => guide.id === guideId)) params.set("guia", guideId);
  return `${CLIENT_GUIDES_PATH}?${params}`;
}

export function guideForClientPath(href: string) {
  const url = new URL(href, "https://cyprian.local");
  const pathname = url.pathname;
  if (pathname === "/cliente/painel/comercial" && url.searchParams.get("tab") === "finance") {
    return CLIENT_GUIDES.find(guide => guide.id === "cobrancas")!;
  }
  return CLIENT_GUIDES.filter(guide => [guide.path, ...(guide.aliases || [])].some(path =>
    pathname === path || (path !== "/cliente/painel" && pathname.startsWith(path + "/"))))
    .sort((a, b) => b.path.length - a.path.length)[0] || null;
}

export function availableClientGuides(access: { hasCapability: (capability: string) => boolean; hasModule: (module: TenantModuleId) => boolean; billing: boolean }) {
  return CLIENT_GUIDES.filter(guide => {
    const pathname = guide.path.split("?")[0];
    const moduleId = guide.module || getTenantModuleForClientPath(pathname);
    const capability = guide.capability || getClientRouteAccessRule(pathname)?.capability;
    return (!moduleId || access.hasModule(moduleId)) && (!capability || access.hasCapability(capability)) &&
      (!guide.anyCapability || guide.anyCapability.some(access.hasCapability)) && (!guide.billing || access.billing);
  });
}
