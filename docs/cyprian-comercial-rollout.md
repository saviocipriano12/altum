# Cyprian — expansão comercial isolada

## Escopo
Novas rotas: /comercial, /comercial/servicos/[slug], /comercial/diagnostico. Sem alterações intencionais a páginas, API, Firebase, autenticação, webhooks, banco de dados, DNS ou projeto de produção existentes. O catálogo tem sete ofertas; as recomendações do quiz são regras simples baseadas no objetivo. O envio é voluntário pelo WhatsApp, não há integração com CRM nem armazenamento nesta fase.

## Antes de publicar
- Confirmar que a branch main do GitHub representa o código atualmente em produção (projeto Vercel altum, deployment dpl_8hiFMKRkzB3k95H1G2gU4T4r4NjE). O vínculo Git não foi identificado na Vercel e a versão Git ainda apresenta a marca ALTUM no layout global; não promover a branch sem reconciliar a fonte real.
- Inventariar rotas completas no código atual. A árvore Vercel retornada é parcial (425 de 2019 arquivos).
- Confirmar o número comercial público reaproveitado da homepage, a política de privacidade, o preço e escopo de cada serviço.
- Rodar npm ci, npm run typecheck, npm run lint, npm run build e npm run test:smoke num ambiente autorizado, com as variáveis existentes sem expor segredos.
- Validar no preview todas as sete páginas, quiz, navegação, WhatsApp, mobile, metadata e acessibilidade.
- Validar regressão nas rotas públicas, login, painel, CRM e integrações em ambiente de teste, sem enviar campanhas, criar cobranças ou tocar em clientes reais.
- Validar identidade e metadados herdados (layout raiz, JSON-LD, tracking existente). Não alterar globalmente sem revisão separada.
- Só então integrar a captação ao CRM por endpoint autorizado, validação de entrada, consentimento, controle de spam e registro de origem/UTM; não coletar dados pessoais em eventos de analytics.
- Publicar somente após teste de regressão e verificação de rollback; adicionar navegação e sitemap em revisão separada.
