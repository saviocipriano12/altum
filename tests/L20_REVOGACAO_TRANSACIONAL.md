# L20 — autoridade no commit

Escopo: A2A-08 e A2A-09. Usar somente Firebase Auth/Firestore demo, identidades
fictícias e transporte externo negado. Não executar este laboratório com `.env`
ou credenciais de produção. Os testes recusam outro projeto/endereço.

## Ensaios

- `l20-transactional-revocation.emulator.mts`: nove controles iniciais de
  proposta, configurações HTTP e aplicação de rascunho MCP. Inclui revogação
  depois da autenticação, entrega do body e fronteira anterior ao efeito.
- `l20-transactional-boundaries.emulator.mts`: 33 controles de perfis,
  capabilities, atribuição canônica, módulo, faturamento, exclusão de vínculo,
  falhas entre escritas, recuperação e consumidores comerciais reais. A corrida
  depois da leitura transacional verifica ordenação pelos timestamps de commit:
  recusa sem efeitos ou commit legítimo anterior à revogação; a próxima operação
  deve ser recusada. Não exige desfazer um commit legítimo anterior.
- `l20-settings-surfaces.emulator.mts`: 30 controles de equipe, SLA, starter kit,
  perfil/comportamento da IA, permissões, falha de auditoria, retry, concorrência,
  serviço standalone e aprovação autônoma. Configurações são somente documentos
  fictícios; não há execução de modelos, mensagens, integrações ou automações.

Executar com `node --import tsx --test`, condição `react-server`, Auth emulado,
Firestore emulado e o preload de bloqueio de transporte do laboratório. O
supervisor preservado na evidência do lote registra env demo, comandos, duração,
saída, estado antes/depois e consumo. Não se trata de um servidor Next ou browser.

## Contratos e limites

A proposta revalida a autoridade vigente e a atribuição comercial dentro da
transação de revisão/evento/financeiro/job. Hooks posteriores usam o mesmo
contrato; revogação posterior não apaga efeitos legítimos já confirmados, mas
retém a continuação para reconciliação conforme o protocolo existente.

Settings HTTP e espelho do tenant compartilham um commit. No MCP, os sete tipos
de configuração abrangidos revalidam permissões, módulos quando já exigidos,
token, escopos e versão do rascunho. A mutação, recibo e auditoria são atômicos.
A aprovação autônoma desses tipos também revalida a autoridade e o modo atual.
O starter kit admite uma transação interna; o consumidor standalone conserva
seu contrato e não passa a executar uma política de autorização genérica.

Os construtores de conteúdo são internos e puros. Campos, limites e valores de
perfil/comportamento da IA foram preservados; nenhuma política de prompt ou
guardrail foi relaxada. Settings sem módulo CRM continua permitido quando a
operação original não exigia CRM. A/B, legado e F09 permanecem separados.

O teste histórico de três tarefas sem empresa ativa/módulo autorizado não foi
alterado. Falha com zero tarefas também na base anterior ao L20. Um controle
separado do consumidor original, com autoridade e receita atuais, verifica três
tarefas e duas notas em ambas as versões. Evidências da premissa histórica e
das falhas intermediárias continuam preservadas; não foram convertidas em PASS.

Não certifica todo o MCP, revogação distribuída de provedores externos, produção,
publicação de Rules/índices, disponibilidade do scheduler nem homologação geral
Next/browser. Build/browser permanecem adiados pelo proprietário. Resultados
exatos e identidade final constam do manifesto/evidências externos do lote.
