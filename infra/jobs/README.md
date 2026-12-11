# Agendamentos operacionais da Altum

A VPS dispara os endpoints protegidos da Altum, preservando o processamento frequente sem depender dos limites de Cron Jobs do plano Hobby da Vercel.

Nos projetos Vercel com suporte a execuções por minuto, `/api/internal/jobs/outbound/recover` usa `CRON_SECRET` para processar as campanhas com horário já alcançado e recuperar mensagens pendentes. A fila mantém o controle de cada lote e destinatário quando a rotina da Vercel coincide com o timer da VPS.

Quando a execução de um lote é interrompida, outro processo pode retomá-lo após expirar a reserva de 15 minutos. A retomada usa o mesmo manifesto e os registros de entrega de cada contato. O fechamento do lote e a atualização do total da campanha são gravados juntos.

- `ai`: a cada minuto, para recuperar decisoes de IA que ficaram pendentes apos o webhook ou uma tentativa inline
- `chat`: a cada minuto, para retomar mensagens e midias que ficaram pendentes
- `outbound`: a cada minuto
- `commerce`: a cada hora, para sincronizar lojas
- `commerce-actions`: a cada cinco minutos, para executar ou recuperar a fila comercial do ecommerce
- `commercial-agent`: a cada cinco minutos, para atualizar prazos e escaladas das decisoes comerciais
- demais jobs: diariamente nos mesmos horarios UTC antes definidos em `vercel.json`
- `flock` impede duas execucoes simultaneas do mesmo job
- as credenciais devem coincidir com as configuradas no aplicativo e ficar somente no ambiente do aplicativo e em `/opt/altum-jobs/.env` na VPS

O runner usa a primeira variavel configurada na lista de cada job. IA usa
`AI_JOBS_PROCESS_TOKEN` e depois `CRON_SECRET`. Automacoes usam
`AUTOMATION_JOBS_PROCESS_TOKEN` e depois `AI_JOBS_PROCESS_TOKEN`. Nos demais
jobs, confira a variavel especifica em `run-job.sh`; o fallback ja aceito pelo
endpoint e `CRON_SECRET`. Um token especifico preenchido precisa coincidir nos
dois ambientes. Para rotacao, atualize o endpoint e o runner coordenadamente.
O runner nao repete uma chamada recusada com outra credencial.

Configure `BASE_URL` com a origem HTTPS exata, sem caminho ou redirecionamento.
Em um ambiente que ja recebeu as mesmas variaveis da unit, execute
`./run-job.sh ai --check` e repita para os demais jobs autorizados. A checagem
local mostra o nome da variavel selecionada sem revelar seu valor ou chamar o
endpoint. A confirmacao de que os dois lados concordam exige uma chamada
autorizada ao ambiente correspondente.

`sudo ./install.sh` instala as units e recarrega o systemd. A primeira
ativacao de cada timer e separada e requer configuracao conferida. Por
exemplo, para um timer autorizado, use `systemctl enable --now altum-job-ai.timer`
e confira `systemctl list-timers altum-job-ai.timer`.
