# Evolution API da Altum

Stack isolada para WhatsApp por QR Code em `evolution.altumia.com.br`.

- Evolution API `v2.3.7` fixada, sem uso de `latest`.
- PostgreSQL e Redis acessíveis somente pela rede interna do Docker.
- Caddy como único ponto público em HTTP/HTTPS.
- Segredos vivem apenas em `/opt/altum-evolution/.env` na VPS.
- Backup diário de PostgreSQL, Redis e volume de instâncias. O temporizador conserva os novos snapshots por 14 dias e preserva os arquivos de backup legados.

O arquivo `.env.example` nunca deve receber credenciais reais.

## Cópia e recuperação da sessão

A configuração da Altum habilita `CACHE_REDIS_SAVE_INSTANCES`. A Evolution 2.3.7 usa o Redis para a autenticação do WhatsApp quando essa opção está ativa. As cópias legadas `postgres-*.dump` e `instances-*.tar.gz` ainda podem recuperar histórico e arquivos, mas a recuperação da sessão depende também do volume original do Redis ou de uma cópia dele. [Código da Evolution 2.3.7](https://raw.githubusercontent.com/evolution-foundation/evolution-api/2.3.7/src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts)

O `backup.sh` publica cada cópia nova em `/var/backups/altum-evolution/snapshot-<UTC>`, somente após validar os três arquivos. A pasta contém `postgres.dump`, `redis.rdb`, `instances.tar.gz` e `SHA256SUMS`. A captura é sequencial. Guarde uma cópia criptografada fora da VPS, com acesso restrito, e preserve a configuração da instalação em armazenamento seguro. [Backup por RDB no Redis](https://redis.io/docs/latest/develop/tools/cli/#remote-backups-of-rdb-files) · [Backup de volumes do Docker](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes)

Ao recuperar acesso a um servidor suspenso, preserve primeiro uma cópia dos volumes existentes e dos backups. O Redis da stack usa AOF. Guarde o volume completo `/data`, inclusive o diretório do AOF, junto com os volumes do PostgreSQL e da Evolution. A cópia dos volumes deve ser consistente e protegida contra gravações concorrentes. Se a VPS estiver acessível com PostgreSQL e Redis rodando, o script consegue capturar os dois bancos sem iniciar a Evolution ou gerar QR.

Confira `sha256sum -c SHA256SUMS` dentro da pasta de backup. Restaure uma cópia em ambiente isolado com as mesmas versões, usando um banco PostgreSQL vazio. Para conferir o RDB, inicie uma instância descartável do Redis com AOF desabilitado, carregue a cópia e confirme que os registros esperados estão presentes. Ao usar a cópia do volume original do Redis, preserve o conjunto de arquivos de persistência. Mantenha a Evolution desconectada do WhatsApp no ambiente de recuperação até decidir qual instância ficará ativa. [Restauração com `pg_restore`](https://www.postgresql.org/docs/16/app-pgrestore.html)

O teste local usa dados fictícios e volumes descartáveis, sem publicar portas ou conectar uma sessão de WhatsApp.

```sh
sh tests/evolution-backup-docker.sh
```
