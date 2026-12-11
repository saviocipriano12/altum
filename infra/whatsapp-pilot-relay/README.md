# Entrada do WhatsApp na homologação

O projeto Vercel `cyprian-whatsapp-pilot` publica esta pasta isolada. Cadastre `https://cyprian-whatsapp-pilot.vercel.app/api/whatsapp` como URL de retorno no aplicativo Meta de teste. O endpoint responde ao desafio de verificação e encaminha as notificações oficiais do WhatsApp para a prévia protegida da Cyprian. O portal aplica sua própria validação antes de registrar os eventos.

## Configuração do número dedicado

1. Na Vercel, configure `CYPRIAN_PILOT_META_APP_SECRET` com o segredo do aplicativo Meta de teste que assina as notificações. Configure `CYPRIAN_PILOT_META_VERIFY_TOKEN` com o token de verificação desse aplicativo.
2. Configure `CYPRIAN_PILOT_PORTAL_ACCESS` com uma credencial de automação dedicada do projeto `cyprian-homologacao`. Guarde-a como variável sensível do projeto isolado e use o valor somente no servidor. Ao revogar uma credencial, atualize a variável e publique novamente.
3. Publique esta pasta no domínio do projeto isolado. Configure a URL de retorno no aplicativo Meta e verifique-a com o token cadastrado. Isso pode ser feito antes de salvar o número na Cyprian. O portal de homologação deve continuar pedindo acesso em uma sessão anônima.
4. Cadastre o número oficial compartilhado na Cyprian de homologação com os mesmos valores do segredo e do token. Inscreva o aplicativo de teste no recebimento de mensagens do número dedicado. Em **Implantação → Testar número conectado**, envie o código de outro celular, responda em Conversas e aguarde a confirmação de entrega. Confira também a recepção de mídia e a retomada de uma conversa pelo mesmo número.

Use credenciais do aplicativo e do número de homologação. O endpoint rejeita redirecionamentos do portal, recusa eventos sem assinatura válida e devolve apenas o resultado HTTP ao provedor. Para interromper a integração, revogue a credencial dedicada na homologação e desative a inscrição no aplicativo Meta de teste.

[Webhooks da Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started) · [Credenciais de automação da Vercel](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)
