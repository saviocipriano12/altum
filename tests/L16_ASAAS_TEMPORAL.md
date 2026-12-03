# L16 — Asaas: ordem temporal e retenção de fatos ambíguos

Delta parcial de B2B-03, baseado na fonte L16 preservada `e2f1e9ad9bae3055266567aa4dbe37f2d3d715fa`. Não é uma integração no projeto original nem conclusão de todo o L16.

## Contrato autorizado

Decisão do proprietário preservada em `AUTORIZACAO_L16_ORDEM_AMBIGUA.json`: quando fatos válidos do mesmo recurso divergem sem ordem comparável e sem confirmação autoritativa disponível, manter o último estado comprovado, registrar a inconsistência e exigir reconciliação. Receber HTTP 200 nessa condição confirma a retenção do evento, não o pagamento, a aplicação de negócio ou a reconciliação.

O relógio usado é `dateCreated` da raiz do evento Asaas, após a validação original. `payment.dateCreated`, instante de recebimento, IDs lexicais e prioridade arbitrária de status não comprovam a ordem. Relógios sem zona e absolutos permanecem domínios distintos. Uma cobrança usa um cursor próprio; o efeito no acesso usa adicionalmente um cursor da assinatura/contrato, para não aplicar ao acesso um fato antigo de outra cobrança.

## Implementação parcial

- Comparador puro em `lib/provider-event-order.ts`.
- Cursores transacionais do caminho sem lead/projeção em `lib/server/asaas-payment-order.ts`.
- Vínculos, valores e identidade continuam validados pelo coordenador e serviços originais. Recusa de vínculo ou valor ocorre antes da retenção temporal.
- Cursor, financeiro, acesso e conclusão do ledger usam o mesmo commit. Não há alteração financeira parcial caso esse commit falhe.
- Fato antigo não altera o negócio; fato idêntico não renova datas de pagamento nem concede novamente acesso; conflito preserva a âncora anterior e não é removido por replay ou evento posterior comum.
- O caminho comercial com lead conserva os serviços e guardas L05 existentes; não foi substituído pelo comparador novo.

## Ensaios locais

Somente projeto `demo-altum-qa-lab`, Firestore em `127.0.0.1:8080`, identidades fictícias, transporte externo bloqueado. Asaas real não é consultado. Os testes importam handlers originais, não iniciam servidor Next ou navegador.

```powershell
node --experimental-strip-types --test-isolation=none --test tests/l16-provider-event-order.test.mts
node --conditions=react-server --import tsx --test tests/l16-asaas-ordering.emulator.mts
node --conditions=react-server --import tsx --test tests/l11-asaas-bindings.emulator.mts
node --conditions=react-server --import tsx --test tests/l12-asaas-paid-proof.emulator.mts
```

O supervisor de laboratório fornece os ambientes demo, perfil privado, transporte fictício dos testes antigos, identificação de execução e monitoramento de memória. Os comandos acima não devem ser executados contra configuração real. Estados antes/depois, recibos e falhas injetadas ficam nos JSONL da execução.

## Limites ainda abertos

Este delta não implementa uma operação autorizada de reconciliação que remova o hold. A consulta autoritativa Asaas e sua proteção contra concorrência ainda precisam ser concluídas/validadas; nenhum lookup foi presumido como realizado. Eventos de assinatura além dos controles já preservados, propagação de efeitos comerciais com lead, todos os caminhos Commerce e regressões Stripe restantes impedem declarar B2B-03 completo. Cancelamento administrativo e política de reativação continuam com as guardas existentes. Não há migração, exclusão ou liberação automática de estado legado.

Build/browser permanecem adiados pelo proprietário. Gates globais não são substituídos por typecheck/lint dirigidos. F09 e os demais achados permanecem separados e abertos conforme registro central.
