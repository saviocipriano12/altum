# L18 — origem Evolution

B2B4A-04: G04/G10/R04 e a mesma causa sob servidores com nomes de instância
iguais. Chave da API identifica o acesso ao provedor, não uma inscrição.

Callbacks usam credencial aleatória por canal/geração, cifrada com a chave de
segredos já exigida pela aplicação. O registro privado vincula empresa, canal,
criação imutável do documento, servidor normalizado, instância e configuração.
O SDK não acessa esse registro. Instância/channelId/tenantId contraditórios não
produzem mensagens, recibos ou conexão. O token geral da API não é fallback.

O provisionamento original configura o header dedicado e lê a configuração
nativa antes de ativar o vínculo. Nonce/lease impedem substituição concorrente
ou ack antigo; configuração alterada durante uma operação incerta exige revisão.
Retry da mesma configuração usa a mesma credencial e só reativa após leitura
verificada. Nenhum desbloqueio genérico ou migração foi acrescentado.

Legados sem índice canônico são conferidos por paginação transacional completa;
a consulta projeta somente identidade, sem ler/decifrar credenciais alheias;
uma inscrição estável já verificada usa seu índice privado. Grandes conjuntos
legados podem exigir classificação/indexação operacional, sem sucesso parcial.

Limites de publicação: callbacks antigos devem ser reprovisionados em uma
transição supervisionada; sem compatibilidade permissiva com chave global.
Versão nativa, headers/find e nomes byEvents/base64 devem ser homologados no
provedor antes de publicar. Nenhuma inscrição real foi acessada ou modificada.
Falha de configuração remota devolve erro genérico, sem ecoar headers secretos.

Provas: handlers/serviços originais e Firestore demo; transportes nativos
simulados. SDK usa Rules authenticatedContext, não login Auth real. Workers
posteriores estão diferidos, sem modelo/WhatsApp real. Não certifica toda
revogação durante cada escrita de consumidores posteriores, nem produção/UI.

Evidências externas: C:/Users/Eu/AltumMissao/20261101-01/l18-*-run.
Falhas de origem, colisão de fixture, SDK incompleto e timeout de lint foram
preservados; resultados finais devem ser identificados por commit e manifest.
