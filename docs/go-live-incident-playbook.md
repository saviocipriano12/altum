# Incident Playbook de Go-Live

## 1. Quota ou budget de IA
- Sinal: custo mensal acima do budget ou execucoes acima do cap.
- Acao imediata:
  - Revisar `/cliente/painel/go-live` e `/cliente/painel/ia`
  - Confirmar se o tenant entrou em contingencia
  - Reduzir autonomia ou pausar IA se o custo estiver sem controle
- Encerramento:
  - Atualizar budget ou cap apenas com aprovacao operacional
  - Revalidar o go-live apos estabilizacao

## 2. Falha de webhook
- Sinal: canal ativo sem novas mensagens, erros de autenticacao ou falha de verify token.
- Acao imediata:
  - Revisar configuracao do canal e status de roteamento
  - Confirmar tokens, app secret e mapping externo
  - Reenviar evento teste e validar chegada no inbox
- Encerramento:
  - Registrar causa raiz
  - Rodar novo teste ponta a ponta antes de liberar o tenant

## 3. Fila ou backlog fora de controle
- Sinal: muitas conversas abertas, jobs travados ou takeover sem owner.
- Acao imediata:
  - Priorizar chats sem owner e filas acima do SLA
  - Revisar time padrao, distribuicao e usuarios online
  - Conferir se automacoes e jobs estao processando normalmente
- Encerramento:
  - Rebalancear filas
  - Revalidar criterios de owner, handoff e cobertura humana

## 4. Recuperação após perda de dados

1. Registre o horário do incidente, a revisão publicada e as empresas afetadas. Preserve a base existente para comparar o que aconteceu após a última cópia. Mantenha automações, filas e integrações de envio pausadas durante a recuperação.
2. Localize a cópia anterior ao incidente e restaure em uma base isolada. O Firestore gerenciado restaura para uma nova base. Confirme o projeto, a região, a data da cópia e as regras e índices exigidos pela revisão da Cyprian. [Backup e restauração do Firestore](https://firebase.google.com/docs/firestore/backups)
3. Confira as cópias do Firebase Authentication e do Cloud Storage. Os identificadores das contas precisam corresponder aos vínculos de equipe, e os arquivos precisam corresponder às mensagens que os referenciam. Valide um login novo e compare o conteúdo de um anexo recuperado. Se a importação alterar a versão interna da mensagem, confira o vínculo do anexo em um manifesto gerado antes da cópia. Repare o vínculo durante a pausa de escrita, depois de confirmar a empresa, a mensagem e o hash do arquivo. [Exportação e importação de contas do Firebase](https://firebase.google.com/docs/auth/import-export-users-cli)
4. Abra o CRM, a Agenda, Conversas e o Suporte com contas de teste. Verifique se a conta de uma empresa recebe acesso negado ao tentar consultar o CRM, os arquivos ou os protocolos de outra. Confira se registros criados após a cópia estão ausentes e identifique quais precisam de reconciliação.
5. Revise mensagens agendadas e tentativas em andamento antes de religar filas, calendários, cobranças e WhatsApp. Compare os comprovantes dos provedores com o estado restaurado. Mantenha envios sem confirmação em revisão até que a equipe determine se chegaram ao destinatário.
6. Registre o horário da cópia, o momento em que as funções críticas voltaram e as pendências encontradas. Use esses tempos para medir a janela de dados a reconciliar e a duração da recuperação.

### Conferência na homologação

Use uma sessão autenticada do Firebase CLI com permissão de consulta no projeto `cyprian-hml-cipriano`. A rotina confirma a situação do faturamento, do banco de origem, do bucket de anexos e dos agendamentos. Uma cópia só passa se estiver pronta, vigente e ligada ao identificador da instância atual.

```sh
node scripts/recovery/check-managed.mjs "/caminho/firebase-tools/package.json"
```

`PENDENTE` indica que a API consultada confirmou a ausência do recurso esperado. `INCONCLUSIVO` indica que a rotina não conseguiu confirmar o estado. O comando faz apenas consultas de metadados. Para liberar o piloto, confira também a restauração em uma base isolada, o login, a leitura do anexo e o isolamento entre empresas.

### Ensaio local

Use uma compilação apontada para `demo-cyprian-release-c3e8ddb` e o Firebase CLI 15.29.0. A rotina cria contas fictícias, exporta o estado, altera os dados na origem e importa a cópia em emuladores recém-iniciados. Ela confere o hash do anexo antes de reparar o vínculo e valida que o retorno antigo permanece disponível para revisão com a rotina de envio pausada. [Exportação e importação no Firebase Emulator Suite](https://firebase.google.com/docs/emulator-suite/install_and_configure#export_and_import_emulator_data)

```sh
node scripts/recovery/run-local.mjs "/caminho/firebase-tools/lib/bin/firebase.js" "/caminho/resultados"
```

O diretório de resultados recebe um manifesto, a exportação e os dados de referência daquela execução. Para liberar o piloto, execute o roteiro com a cópia gerenciada e as integrações da homologação.

## Criterio para voltar a operar
- Gate critico sem bloqueio
- Ultima validacao do go-live aprovada
- Evidencia de canal, IA, conhecimento e limites dentro da zona segura
