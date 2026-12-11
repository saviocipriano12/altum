# Gates externos para o go-live da Cyprian

Este documento separa o que ja existe no codigo do que ainda depende de console, credencial, decisao comercial ou teste real. Nenhum gate externo deve ser considerado concluido sem evidencia (captura, log, ID da transacao ou registro do teste).

## Homologação da Cyprian para o primeiro piloto

1. Na Vercel, associe a revisão candidata a um ambiente de teste da branch `codex/cyprian-rebrand`. Com as variáveis de sistema da Vercel habilitadas, o ambiente personalizado `homologacao` e a Preview dessa branch ativam as verificações automaticamente. `CYPRIAN_PILOT_ORIGIN` também as ativa. Use um domínio HTTPS separado e verifique a política de acesso nesse domínio. Confira o hash do deploy antes de convidar a equipe. [Ambientes da Vercel](https://vercel.com/docs/deployments/environments) · [Variáveis de sistema](https://vercel.com/docs/environment-variables/system-environment-variables)
2. Defina `CYPRIAN_PILOT_ORIGIN` e `NEXT_PUBLIC_SITE_URL` com a origem da homologação. Se `NEXT_PUBLIC_APP_URL`, `APP_URL`, `ALTUM_PUBLIC_URL` ou `ALTUM_MCP_BASE_URL` estiverem configuradas, use a mesma origem. Preencha `CYPRIAN_PRODUCTION_FIREBASE_PROJECT_ID` com o ID conferido no console de produção. Configure o Firebase Web e a conta de serviço com o outro projeto e use o bucket padrão da homologação. Publique nele as regras e os índices da revisão candidata. [Projetos Firebase por ambiente](https://firebase.google.com/docs/projects/dev-workflows/overview-environments)
3. Defina `ASAAS_API_URL=https://api-sandbox.asaas.com/v3`. Para testar cobrança, configure a chave e o webhook do sandbox, execute o roteiro de Asaas abaixo e guarde os IDs dos eventos. Se for testar Stripe, use um sandbox e seu segredo de webhook. Para testar e-mail e WhatsApp, configure um remetente verificado, credenciais de teste e um número dedicado. Confira a proteção do domínio com um navegador sem sessão e a recepção dos callbacks autorizados. [Checkout do Asaas](https://docs.asaas.com/reference/criar-novo-checkout) · [Sandboxes da Stripe](https://docs.stripe.com/sandboxes)
4. Com a configuração de homologação carregada, execute `npm run check:saas-readiness -- --pilot`. A verificação local valida a coerência das configurações sem imprimir seus valores. O Next aplica a mesma verificação antes do build e marca as respostas da homologação com `X-Robots-Tag: noindex`. Antes do piloto, confirme cadastro, verificação e redefinição de senha, isolamento entre duas empresas, restauração de backup, recebimento e envio pelo número de teste, continuidade da IA, CRM e passagem para humano. Na Preview, teste a execução dos jobs pelo endpoint autenticado com credencial separada de teste. [Jobs na Vercel](https://vercel.com/docs/cron-jobs/manage-cron-jobs#troubleshooting-cron-jobs)

O projeto `cyprian-hml-cipriano` usa e-mail e senha, com mínimo de oito caracteres e proteção contra enumeração de contas. Para repetir a configuração do provedor em um projeto novo de teste, use `firebase deploy --only auth --config infra/firebase/pilot-auth.json --project ID_DO_PROJETO_DE_TESTE`. Confira a política de senha e a proteção de e-mail nas configurações do Firebase Authentication desse projeto. [Autenticação por senha no Firebase](https://firebase.google.com/docs/auth/web/password-auth)

No aplicativo de teste da Meta, use o endereço do [projeto isolado de entrada do WhatsApp](../infra/whatsapp-pilot-relay/README.md). Depois de cadastrar as credenciais de homologação, confira o desafio de verificação e conclua a troca com dois telefones em **Implantação → Testar número conectado**.

Em homologação, três contas fictícias passaram pelo cadastro e login, e o Firestore confirmou a edição autorizada, a separação entre empresas e a perda de acesso do atendente bloqueado com a sessão aberta. O Firebase confirmou e-mail e trocou senha com códigos de uso único gerados para o ensaio. A entrega por e-mail, o fluxo pelo portal publicado e os demais provedores seguem como verificações da jornada do primeiro cliente.

## Estado atual

### Ja implementado no codigo

- Cadastro publico por email/senha e Google, sem aprovacao previa do admin.
- Senhas tratadas pelo Firebase Authentication; a aplicacao nao grava senha no Firestore.
- Verificacao de email, recuperacao de senha e bootstrap seguro do tenant no servidor.
- Firebase Admin gera links de verificacao/redefinicao; a Resend entrega e-mails personalizados e a pagina da Altum processa os codigos, sem depender da URL acionavel do console.
- Login Google liberado na CSP para carregar os scripts oficiais exigidos pelo Firebase.
- Trial de 7 dias com todos os modulos, limites controlados, bloqueio apos o vencimento e aviso de dias restantes.
- Catalogo comercial versionado com Essencial, Operacao, Escala e Estrutura Assistida; checkout recorrente Asaas e valor resolvido no servidor.
- Webhook Asaas com token, comparacao em tempo constante e deduplicacao por evento.
- Aplicacao de modulos e limites do plano apos confirmacao do pagamento.
- Central de faturamento com plano, consumo, limites, alertas visuais, cobrancas, upgrade e cancelamento.
- Checkout Asaas impede uma segunda assinatura gerenciada, so reutiliza links do mesmo plano/preco/versao e preserva o identificador da assinatura quando o webhook nao o reenviar.
- Limites executaveis derivados do catalogo comercial e cobertos por teste de contrato; promessas numericas sem bloqueio tecnico foram retiradas das paginas publicas.
- Rules do Firestore com isolamento por tenant e protecao contra alteracao do proprio papel.
- Cabecalhos de seguranca, `robots.txt`, `sitemap.xml`, `llms.txt`, metadados e paginas legais basicas.
- Padrao visual compartilhado entre paginas publicas, autenticacao e area privada, documentado em [`docs/DESIGN_SYSTEM_ALTUM.md`](./DESIGN_SYSTEM_ALTUM.md).
- Workflow de qualidade sem credenciais de producao com testes, typecheck, lint, auditoria de dependencias e build.
- Testes estruturais de autenticacao, checkout, webhook, trial, rules e limites dos planos.

### Ainda nao autoriza producao

Ter o codigo pronto nao comprova configuracao correta dos provedores. Os itens P0 abaixo continuam bloqueando a abertura comercial.

## P0 — bloqueadores de lancamento

### 1. Firebase Authentication

Passo a passo operacional: [`docs/FIREBASE_CONFIGURACAO_PASSO_A_PASSO.md`](./FIREBASE_CONFIGURACAO_PASSO_A_PASSO.md).

- [x] Ativar os provedores **Email/senha** e **Google** no Firebase Authentication. Evidencia visual recebida em 2026-08-31.
- [x] Configurar `altumia.com.br` e `www.altumia.com.br` em dominios autorizados. Evidencia visual recebida em 2026-08-31.
- [x] Alterar a politica de senha de **Notificar** para **Exigir a aplicacao** e ajustar o minimo para 8 caracteres. Configuracao confirmada pelo responsavel em 02/09/2026.
- [x] Ativar protecao contra enumeracao de email. Configuracao confirmada pelo responsavel em 02/09/2026.
- [x] Implementar solicitacao, validacao do link e conclusao da redefinicao de senha dentro da Altum.
- [x] Implementar manipulador proprio para links de acao do Firebase no dominio da Altum.
- [x] Publicar essas rotas em producao na Vercel e validar HTTP 200 em `www.altumia.com.br` em 01/09/2026. Deployment `dpl_751xFyFYqGJE7YfiRAGgv3x4prSS`.
- [x] Retirar a dependencia da URL acionavel do console: o servidor converte o link assinado do Firebase para `https://www.altumia.com.br/cliente/acao-email` antes do envio.
- [x] Cadastrar `RESEND_API_KEY`, `AUTH_EMAIL_FROM` e `AUTH_EMAIL_REPLY_TO` na Vercel Production. Confirmado pelo responsavel em 01/09/2026.
- [ ] Confirmar na Resend que o domínio do remetente está verificado e que a chave da aplicação é exclusiva, possui permissão somente de envio e está restrita a esse domínio.
- [ ] Confirmar na Vercel Production que `AUTH_EMAIL_FROM` usa esse remetente e que `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` e `APP_URL` apontam para `https://cyprian.company`.
- [x] Fazer novo deploy para publicar as rotas de e-mail e a correcao CSP do Google. Deployment de producao `dpl_E6PuvhYU1otevSedCC1SiZkK5e8g`, estado `READY`, publicado e associado a `https://www.altumia.com.br` em 01/09/2026.
- [ ] Testar na Resend os status de entrega dos e-mails de verificacao e redefinicao enviados pela aplicacao.
- [ ] Testar cadastro, verificacao, login, logout, recuperacao e Google login em janela anonima e celular.
- Evidencia: IDs dos usuarios de homologacao e capturas dos provedores/dominios configurados.

A configuração padrão `resend` exige `RESEND_API_KEY` e um `AUTH_EMAIL_FROM` explícito. Abra o link recebido em uma caixa de teste, conclua a ação e confira o retorno ao portal. A Resend também atende as notificações de suporte e cobrança.

Para usar `AUTH_EMAIL_PROVIDER=firebase`, valide o remetente próprio do Firebase Authentication e a configuração SMTP aplicável. Confirme os modelos de confirmação e redefinição, o domínio autorizado, o endereço de ação e a entrega em homologação antes de habilitar esse provedor em produção. [Configuração dos modelos e do endereço de ação](https://firebase.google.com/docs/auth/custom-email-handler)

### 2. Firebase Rules e isolamento

Confira os índices com o projeto esperado e a autenticação padrão do Google Cloud. Também é possível reutilizar a sessão do Firebase CLI passando `--firebase-cli` com o caminho absoluto do `package.json` da ferramenta. [Credenciais do Google Cloud](https://docs.cloud.google.com/docs/authentication/provide-credentials-adc)

```bash
npm run firestore:indexes:deploy -- --project ID_DO_PROJETO --dry-run
npm run firestore:indexes:deploy -- --project ID_DO_PROJETO --check
```

`--dry-run` lista as diferenças. `--check` consulta os mesmos dados e retorna erro enquanto houver índices pendentes. Depois da aprovação e da verificação da recuperação do banco, execute o comando com `--project` e sem essas opções para instalar os índices que faltam. Se a sessão ou o tempo de espera terminar, use `--check` para conferir quais índices o Firestore aceitou e repita a instalação para os que ainda estiverem ausentes. [Estados dos índices](https://docs.cloud.google.com/firestore/docs/reference/rest/Shared.Types/State)

- [x] O ruleset anterior do Firestore foi validado e publicado conforme o registro operacional atual.
- [ ] Publicar as novas regras endurecidas de Firestore e Storage. Em 06/09/2026, ambas compilaram no Firebase Rules API e passaram pela matriz local no Emulator; os rulesets publicados ainda diferem das versoes locais aprovadas.
- [x] Executar testes no Firebase Emulator Suite para regras de Firestore e Storage.
- [x] Testar a matriz com dono, gestor, vendedor A, vendedor B, viewer, agencia e usuario de outro tenant.
- [x] Confirmar `permission-denied` quando o vendedor A tenta ler/escrever dados exclusivos do vendedor B e quando qualquer usuario tenta trocar o proprio `role`, `tenantId` ou status.
- Evidencia: `npm run firebase:rules:validate` e os 8 testes de `npm run test:firebase-rules` aprovados em 06/09/2026. A primeira execucao encontrou e permitiu corrigir um erro de runtime que o compilador nao detectava; a suite tambem validou que arquivos nao podem ser sobrescritos. `npm run firebase:rules:inspect` confirma que os rulesets publicados ainda diferem das versoes locais aprovadas; a publicacao continua pendente.

### 3. Asaas em sandbox e producao

- [x] `ASAAS_API_KEY` e configuracao do webhook informadas como cadastradas na Vercel/Asaas em 2026-08-31. Ainda validar se Preview usa sandbox e Production usa a API de producao.
- [ ] Corrigir a URL cadastrada no Asaas para `https://www.altumia.com.br/api/webhooks/asaas`, ativar o webhook e remover a penalizacao. A URL sem `www` respondeu `307` e nao deve ser usada pelo provedor.
- [ ] Confirmar no webhook os eventos `CHECKOUT_CREATED`, `CHECKOUT_PAID`, `CHECKOUT_CANCELED`, `CHECKOUT_EXPIRED`, `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUND_IN_PROGRESS`, `PAYMENT_REFUNDED`, `SUBSCRIPTION_UPDATED`, `SUBSCRIPTION_INACTIVATED` e `SUBSCRIPTION_DELETED`.
- [ ] Confirmar no sandbox que a Cyprian recupera o link da tentativa original via `CHECKOUT_CREATED` quando a abertura sofre timeout, mantém a assinatura pendente e só libera o plano após confirmação de pagamento. [Eventos de checkout do Asaas](https://docs.asaas.com/docs/eventos-para-checkout)
- Se a abertura ficar em conferência, localize o ID da tentativa nos logs internos e confira os eventos da conta Asaas do mesmo ambiente. Reenvie o evento original quando houver registro de criação, cancelamento ou expiração. Se a evidência for inconclusiva, mantenha a tentativa em conferência e encaminhe o caso para conciliação financeira.
- [ ] Validar no sandbox: pagamento aprovado, recusado, pendente, atrasado, estornado e webhook repetido.
- [ ] Confirmar que valor e plano adulterados no navegador nao alteram a cobranca oficial.
- [ ] Confirmar que pagamento aprovado muda contrato, status do tenant e entitlements uma unica vez.
- [ ] Repetir em producao com uma compra real de baixo valor e depois estornar conforme a politica da empresa.
- [x] Checkout hospedado abriu corretamente em producao, conforme teste do responsavel em 2026-09-02.
- [x] Central `Configuracoes > Faturamento` publicada com plano, vencimento, situacao, historico de cobrancas, links de pagamento, upgrade e cancelamento.
- [ ] Confirmar o email/recibo enviado ao cliente e concluir uma cobranca real ponta a ponta com webhook `PAYMENT_CONFIRMED`.
- Evidencia: IDs de checkout, assinatura, cliente, pagamento e evento de webhook.

### 4. Decisoes comerciais e juridicas de cobranca

- [x] Definir os valores, limites, modulos e regras de implantacao do catalogo de lancamento. Fonte: [`docs/MATRIZ_COMERCIAL_ALTUM.md`](./MATRIZ_COMERCIAL_ALTUM.md).
- [x] Trial sem cartao por 7 dias.
- [x] Trial libera todos os modulos com limites de consumo proprios, sem criar cobranca automatica.
- [x] Cancelamento solicitado ate 7 dias do primeiro pagamento inicia estorno integral e encerra a recorrencia; o acesso e encerrado quando o Asaas confirma o estorno.
- [x] Cancelamento depois da janela de reembolso inativa novas cobrancas e mantem acesso ate o fim do ciclo contratado.
- [x] Tolerancia de inadimplencia de 3 dias corridos, com aviso claro e data de bloqueio no painel.
- [x] Upgrade para plano superior permitido; os recursos sao liberados apos a operacao e o novo valor vale para as proximas cobrancas.
- [ ] Implementar e homologar a cobranca unica da implantacao, separada da assinatura recorrente. Ate la, a interface informa que a implantacao obrigatoria sera formalizada separadamente.
- [ ] Implementar aceite e cobranca dos adicionais de usuarios, canais, contatos, IA e automacoes.
- [ ] Definir downgrade, impostos e nota fiscal.
- [ ] Revisar Termos de Uso, Politica de Privacidade, politica de cancelamento e identificacao empresarial com assessor juridico/contabil.
- Evidencia: politica aprovada e publicada, com versao/data registradas.

### 5. Segredos, borda e abuso

- [ ] Confirmar que nenhum segredo esta em variavel `NEXT_PUBLIC_*`, Git, logs, screenshots ou historico de deploy.
- [ ] Rotacionar qualquer credencial que possa ter sido exposta durante desenvolvimento.
- [ ] Configurar WAF/rate limit no provedor de borda para `/api/public/*`, `/api/auth/*`, `/api/billing/*` e `/api/webhooks/*`.
- [ ] Ativar Firebase App Check para os clientes web antes de abrir formularios publicos em escala.
- [ ] Validar CSP, HSTS, protecao de frame e MIME no dominio de producao.
- [x] Executar `npm audit` e teste de dependencias no CI. Auditoria local em 08/09/2026: 0 vulnerabilidades.
- [ ] Executar varredura de segredos no CI.
- Evidencia: export das regras WAF, relatorio de scanner e execucao de `verify:postdeploy`.

### 6. Backup, recuperacao e observabilidade

- [ ] Configurar export/backup automatico do Firestore e politica de retencao.
- [ ] Executar uma restauracao real em projeto de homologacao; backup nao testado nao e recuperacao.
- [ ] Criar alertas para erro 5xx, latencia, falha de webhook, fila parada, aumento de 401/403/429 e indisponibilidade dos provedores.
- [ ] Definir responsavel e canal de incidente, RTO e RPO iniciais.
- [ ] Evitar dados pessoais completos nos logs e definir retencao/mascaramento.
- Evidencia: restore testado, alerta recebido e runbook de incidente acessivel.
- Roteiro da recuperacao e da revisao de filas em [Incident Playbook de Go-Live](go-live-incident-playbook.md#4-recuperação-após-perda-de-dados).

## P1 — concluir logo apos os bloqueadores

### Cobranca resiliente

- [ ] Persistir rapidamente o webhook e processar o trabalho pesado de forma assincrona, com retries e fila de falhas.
- [ ] Criar reconciliacao diaria entre contratos locais e assinaturas/pagamentos do Asaas.
- [ ] Implementar dunning: avisos de falha/atraso, nova tentativa e bloqueio conforme a politica aprovada.
- [x] Implementar cancelamento e upgrade conforme as decisoes comerciais aprovadas.
- [ ] Implementar downgrade depois da definicao da politica comercial.
- [x] Criar trilha de auditoria para upgrade e cancelamento feitos pelo cliente e para alteracoes de catalogo feitas pelo admin.

### Autenticacao avancada

- [ ] Exigir reautenticacao recente para email, senha, exclusao de conta e operacoes financeiras sensiveis.
- [ ] Planejar MFA inicialmente para admins internos e donos de tenant.
- [ ] Criar gestao de sessoes/dispositivos e acao de encerrar todas as sessoes.
- [ ] Alertar o usuario sobre login suspeito ou alteracao de dados sensiveis.
- [ ] Definir ciclo de exclusao/exportacao de conta e atendimento aos direitos da LGPD.

### SEO e Google

- [ ] Verificar o dominio no Google Search Console usando `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` ou DNS.
- [ ] Enviar `https://DOMINIO/sitemap.xml` e conferir cobertura/indexacao.
- [ ] Validar canonical, Open Graph, dados estruturados e Core Web Vitals no dominio final.
- [ ] Definir uma pagina principal por intencao de busca para evitar canibalizacao.
- [ ] Publicar conteudo original com autoria, data, experiencia real, links internos e CTA util.
- [ ] Medir Search Console e analytics com consentimento adequado; nao prometer que `llms.txt` garante citacao por IAs.

## P2 — maturidade continua

- [ ] Pentest externo antes de clientes maiores e novamente apos mudancas relevantes.
- [ ] Revisao trimestral de acessos, service accounts, chaves e dependencias.
- [ ] Programa de divulgacao responsavel de vulnerabilidades e email `security@`.
- [ ] Teste periodico de continuidade, restauracao e resposta a incidentes.
- [ ] SLOs de disponibilidade/latencia e pagina publica de status quando a operacao justificar.
- [ ] Politicas de retencao e descarte por categoria de dado.

## WhatsApp, Meta, Instagram e ecommerce

- [ ] Manter `META_APP_SECRET`, `META_VERIFY_TOKEN` e tokens de canal somente no servidor.
- [ ] Validar entrega Meta real com `X-Hub-Signature-256`.
- [ ] Concluir revisao do app Meta e permissoes necessarias para Instagram/Messenger.
- [x] Automacao do Instagram permite regras por todos os posts/reels ou por publicacoes especificas, filtro por palavras-chave e resposta privada ao comentario.
- [x] A interface nao oferece DM automatica por novo seguidor: a API oficial exige que a conversa seja iniciada por mensagem, story ou comentario elegivel.
- [ ] Validar com uma conta Meta aprovada se a listagem de publicacoes retorna miniaturas e se uma resposta privada real chega ao Direct dentro da janela permitida.
- [x] Tour guiado preserva a etapa durante mudancas de rota; shell do cliente remove atraso artificial e pre-carrega a navegacao principal.
- [x] Central de ativacao separa configuracao real do tour de apresentacao e deriva progresso da prontidao do tenant.
- [x] Tour de apresentacao nao navega ao clicar em `Proximo`; a troca de pagina ocorre apenas quando o cliente escolhe `Abrir`.
- [ ] Repetir o tour completo em desktop e celular autenticados, confirmando os passos sem piscar, reiniciar ou travar.
- [ ] Para WhatsApp comercial, priorizar Embedded Signup oficial; cadastro manual e contingencia.
- [ ] Testar envio e recebimento de texto, imagem, PDF, video e audio em desktop e mobile.
- [ ] Monitorar Evolution, fila outbound, disco e renovacao TLS de `evolution.altumia.com.br`.
- [ ] Exigir assinatura nativa ou segredo dedicado em todo webhook de ecommerce.

## SEO: pauta inicial orientada a negocio

Antes de produzir em volume, validar no Search Console e com clientes reais. Pauta inicial sugerida:

1. Como organizar atendimento comercial no WhatsApp sem perder oportunidades.
2. CRM com WhatsApp: fluxo pratico para pequenas equipes comerciais.
3. Como usar IA no atendimento sem perder o controle humano.
4. Follow-up comercial: cadencia, exemplos e indicadores.
5. Funil de vendas para negocios que vendem pelo WhatsApp.
6. Automacao de atendimento: o que automatizar e quando chamar uma pessoa.

Cada artigo deve responder uma intencao concreta, demonstrar experiencia da Altum, incluir exemplos proprios e levar a uma pagina comercial coerente.

## Comandos de verificacao

```bash
npm run check:saas-readiness
npm run check:saas-readiness -- --dns
npm run test:firebase-rules
npm audit --audit-level=high
npm run typecheck
npm run lint
npm run test:smoke
npm run build
POST_DEPLOY_BASE_URL=https://seu-dominio.com npm run verify:postdeploy
```

O primeiro comando confere se os valores obrigatórios estão configurados. Com `--dns`, a checagem consulta os endereços públicos, o endereço da Evolution quando configurado e o domínio do remetente. A saída mostra os nomes das configurações e o resultado. Antes da publicação, confira também as sessões da Evolution de cada empresa e confirme a entrega e o link de recuperação de um e-mail de teste. Execute as verificações de código no CI e guarde os resultados.

## Criterio final de liberacao

Liberar clientes pagantes somente quando todos os P0 estiverem concluidos e documentados: autenticacao real testada, regras publicadas e testadas, checkout Asaas validado ponta a ponta, politicas comerciais aprovadas, WAF ativo, restauracao comprovada, alertas funcionando e pelo menos um canal de atendimento homologado.

Enquanto qualquer P0 permanecer aberto, o estado correto e **homologacao**, nao producao comercial.
