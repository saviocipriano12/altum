# L19 — Admissão completa e recuperação de mensagens

Escopo: B2B4A-01 e B2B4A-03. Fixtures fictícias; Firestore demo. Não usar
credenciais, canais, contatos, modelos ou transportes reais.

O handler percorre entries, changes, mensagens e statuses. Cada fragmento é
derivado internamente; a assinatura continua sendo verificada sobre os bytes
originais. Todas as origens locais conhecidas são autenticadas antes da primeira
escrita comercial. Mensagens usam o contato correspondente a wa_id/from.
Uma falha parcial devolve 503 com resultados individuais; falhas unitárias ou
leases incompletos não recebem confirmação de conclusão. Origens desconhecidas
e eventos não suportados mantêm suas respostas explícitas de ignorado.

Mensagem nova, intenção privada de recuperação e vínculo do recibo compartilham
um único batch Firestore. create() impede reescrita de mensagem durante replay.
O WriteResult original do batch preserva a guarda de revisão das mídias.
O dispatcher usa as automações e o enqueue originais. A criação do job continua
idempotente e inclui a observação CRM original. A intenção e o recibo são
finalizados conjuntamente, com token de lease. Falha libera recuperação; lease
perdido não pode sobrescrever a conclusão de outro worker.

processAiQueue recupera intenções pendentes/leases vencidos antes da fila de IA.
Esse serviço é chamado também por api/internal/jobs/ai/process. Não exige outra
entrega HTTP da mensagem. Uma interrupção anterior ao dispatcher pode esperar
até 60 segundos e a próxima execução do worker. Isso não é um daemon novo nem
certificação de disponibilidade do scheduler em produção.

A recuperação compara tenant, chat, mensagem, origem, geração de criação do
canal, configuração e geração Evolution. Alterações contraditórias ficam em
reconciliation_required, sem redirecionamento automático. Credenciais e corpos
brutos não são copiados para a intenção; somente digest de configuração e IDs.
As Rules existentes negam acesso SDK à coleção privada. Canal agency_env mantém
seu resolvedor explícito. Mensagem antiga pode ser arquivada após transferência
legítima se a origem permanece igual; não executa os consumidores normais nem
reverte o responsável. Intenção de mensagem atual retém mudança de responsável.

O lote não reconstrói automaticamente órfãos históricos sem intenção, não migra
dados, não publica índice e não implementa uma interface de reconciliação.
Recuperação de mídia remota, envio, modelo real, UI e disponibilidade de cron
não são certificados pelos testes. F09 e opt-out outbound permanecem separados.

Ensaios: l19-inbound-admission.emulator.mts e l19-inbound-private-sdk.emulator.mts.
O preload inbound-admission-boundary.mjs difere apenas agendamento/transporte e
permite injetar falhas na fronteira do enqueue original; não substitui Rules,
admissão, persistência, automações ou fila por mocks de política. Em Windows,
--import absoluto exige uma URL file://; caminho relativo ao projeto também
pode ser usado. Exige FIREBASE_PROJECT_ID=demo-altum-qa-lab,
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 e L01_EVIDENCE/lab privado existente.
Executar com --conditions=react-server --import ./tests/helpers/inbound-admission-boundary.mjs
--import tsx --test, no runtime de laboratório com saída externa negada.
SDK usa authenticatedContext do emulador, não comprova login Auth ou produção.

Resultados e versões efetivas estão nos manifests externos da missão. Falhas
de baseline e preparação permanecem preservadas, sem serem contadas como PASS.
