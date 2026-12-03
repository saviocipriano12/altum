# L16 — ordenação de eventos autenticados

Escopo: B2B-03 e suas manifestações históricas Stripe, Asaas, Commerce e
mensageria inbound. Nenhum novo ID foi criado para estas manifestações.

## Contrato

- Assinatura/token não define ordem de negócio. A identidade é validada antes
  das projeções e a ordenação usa fatos do recurso, não chegada ou ID lexical.
- Fatos diferentes sem ordem comparável preservam o último estado comprovado,
  registram inconsistência e exigem reconciliação autorizada. Essa retenção foi
  aprovada pelo proprietário; replay não a remove.
- Reversões atuais válidas continuam permitidas pelo contrato do provedor.
- Não há migração, exclusão de legado nem desbloqueio automático de retenções.

## Implementação e limites

Stripe consulta o recurso atual por transporte original, com identidade
verificada e fencing de refresh. Financeiro/acesso/recibo são transacionais.
No laboratório esse transporte é inteiramente fictício.

Asaas preserva os serviços comerciais originais e seus recibos. Os pagamentos
de plataforma compartilham um cursor por assinatura mesmo quando têm leads,
para não regredir acesso ao processar cobranças distintas. Metadados da
assinatura têm cursor próprio; inativação também compara o fato de acesso
financeiro. Notificação de ativação não comprova pagamento. As escritas dos
cursores, financeiro, contrato/acesso e ledger usam a transação do coordenador.

Commerce atualiza produto/conhecimento na mesma transação. Pedidos/carrinhos
usam turno exclusivo por recurso durante os consumidores originais. Uma
confirmação perdida ou efeitos incertos retêm o recurso para reconciliação;
isso não é rollback global de CRM. Recursos diferentes não recebem ordenação
global entre si. A recuperação de um conflito retido requer procedimento
autorizado, não simples redelivery.

Inbound conserva mensagens históricas sem substituir preview/turno mais novo
ou acionar os consumidores normais de uma mensagem antiga. A automação de
tarefa é original; workers posteriores e transportes externos ficam fora do
ensaio. F09 permanece separado.

## Evidências desta consolidação

Raiz externa: C:/Users/Eu/AltumMissao/20261101-01.

- l16-domain-final-run: 180 controles históricos dos quatro domínios, com
  repetição isolada de inbound após erro de preparação do adaptador. A falha
  inicial não é defeito da aplicação nem PASS. A rodada adicional de Asaas
  demonstrou 4 PASS / 7 FAIL antes do ajuste focal, todos preservados.
- l16-linked-platform-fixed-run: controles focais de pagamentos com leads,
  assinatura, retenção/replay, falha de commit, SDK e regressões financeiras.
  Resultados efetivos, duração, exit e source hashes estão nos artefatos desse
  diretório; não inferir resultado de um comando ainda em execução.
- order-cart-temporal-run: produto/KB, pedido/carrinho e consumidores originais;
  falhas iniciais de fixtures e os ajustes correspondentes foram preservados.

As provas são handlers/serviços originais com Firestore demo, mocks de
transporte específicos e Rules contexts quando indicado. Não equivalem a
Next/browser, login Auth real, chamada a fornecedor, implantação ou cobertura
global. Build/browser estão adiados pelo proprietário. Testes históricos e
suas versões anteriores permanecem na área de evidências.
