# Post-Deploy Checklist (Seguranca + LGPD)

Data: 15/04/2026

## 1) Pre-condicoes
- Deploy em producao concluido.
- Segredos configurados no ambiente:
  - `SECRET_ENCRYPTION_KEY`
  - `ASAAS_WEBHOOK_TOKEN`
  - `META_APP_SECRET`
  - `META_WA_TOKEN` ou `META_ADS_ACCESS_TOKEN`
  - `AI_JOBS_PROCESS_TOKEN`, `AUTOMATION_JOBS_PROCESS_TOKEN`, `CAMPAIGN_SYNC_TOKEN`, `CHAT_OUTBOUND_PROCESS_TOKEN` (ou `CRON_SECRET`)
  - `ECOMMERCE_AGENT_JOBS_TOKEN` e `COMMERCIAL_AGENT_JOBS_TOKEN` (ou o mesmo `CRON_SECRET`)

## 2) Rodar verificacao automatica
Comando:

```bash
git diff --check
npm run altum:audit:full
POST_DEPLOY_BASE_URL=https://SEU_DOMINIO npm run verify:postdeploy
```

O script valida:
- disponibilidade das paginas principais;
- headers de seguranca (`CSP`, `HSTS`, `X-Frame-Options`, `X-Content-Type-Options`);
- webhooks com token invalido rejeitados;
- endpoints internos e admin bloqueando requests anonimas.

Arquivo do script: `scripts/post-deploy-verify.mjs`

## 3) Teste manual de webhooks reais
- Meta/WhatsApp:
  - enviar evento de teste pelo provider;
  - confirmar retorno HTTP `200` no provider;
  - confirmar processamento em logs da aplicacao.
- Asaas:
  - enviar evento com token valido;
  - confirmar atualizacao da cobranca vinculada.

## 4) Teste funcional rapido
- Fluxo lead inbound -> chat -> automacao -> inbox.
- Fluxo de envio de mensagem WhatsApp pelo tenant.
- Enviar imagem, video, audio e documento: a mensagem deve aparecer imediatamente como enviando, concluir como enviada e permanecer acessivel apos recarregar a pagina.
- Simular indisponibilidade do provider: a mensagem deve permanecer no historico com erro; o processador `GET /api/internal/jobs/chat-outbound/process` deve recuperar itens pendentes quando o provider voltar.
- Confirmar na VPS que `altum-job-chat.timer` esta ativo (`systemctl status altum-job-chat.timer`) e que usa o mesmo `CRON_SECRET` configurado na aplicacao.
- Conferir na Vercel a primeira execução de `/api/internal/jobs/ai/recover`, agendada a cada cinco minutos. A chamada agendada usa `CRON_SECRET`. O acionamento direto de `/api/internal/jobs/ai/process` continua usando o token dedicado da IA quando configurado.
- Conferir na Vercel a primeira execução de `/api/internal/jobs/outbound/recover`, agendada a cada minuto com `CRON_SECRET`. Use uma campanha de teste com horário definido e uma mensagem fictícia na fila. Confira que o lote é respeitado antes do horário e que cada destinatário recebe uma única mensagem após o horário, mesmo com duas execuções da rotina. O processamento diário de conversões e lixeira segue em `/api/internal/jobs/outbound-campaigns/process`.
- Em uma assinatura de teste, confira o protocolo de cancelamento em **Solicitações da assinatura** e o status do comprovante por e-mail. A rotina `/api/internal/jobs/finance/receipts` tenta comprovantes pendentes a cada 15 minutos com `CRON_SECRET`. A primeira entrega real precisa de um remetente verificado e de uma caixa reservada para o teste.
- Reinstalar os timers com `sudo ./install.sh` em `infra/jobs` e confirmar `altum-job-commerce-actions.timer` e `altum-job-commercial-agent.timer`. Ambos devem executar a cada cinco minutos.
- Publicar os índices do Firestore antes de ativar a fila comercial: `npm run firestore:indexes:deploy`.
- Conferir uma ação de ecommerce com falha: ela deve voltar de `processing` para `pending` após o prazo de recuperação e respeitar `nextAttemptAt`.
- Fluxo painel cliente e operacoes basicas sem erro.

## 5) Confirmacoes LGPD
- Politica publicada e acessivel em `/politica-de-privacidade`.
- Canal de atendimento de titulares ativo.
- Responsavel interno por DSAR e incidente definido.
- DPA minimo revisado para novos contratos.

## 6) Rotacao de credenciais
- Gerar novos tokens de integracao (Meta/Asaas).
- Atualizar no painel.
- Revogar tokens antigos.

## 7) Critero de liberacao
Liberar apenas quando:
- script `verify:postdeploy` passar;
- webhooks reais testados;
- fluxo funcional ponta a ponta aprovado;
- checklist LGPD sem pendencia critica.
