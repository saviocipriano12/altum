#!/usr/bin/env bash
set -euo pipefail

install -d -m 750 -o root -g altumops /opt/altum-jobs
install -m 750 -o root -g altumops run-job.sh /opt/altum-jobs/run-job.sh

if [ -f /opt/altum-jobs/.env ]; then
  chown root:altumops /opt/altum-jobs/.env
  chmod 640 /opt/altum-jobs/.env
else
  printf '%s\n' 'Configure /opt/altum-jobs/.env com as credenciais ja autorizadas no aplicativo antes de iniciar os timers.' >&2
fi

install -m 644 altum-job@.service /etc/systemd/system/altum-job@.service
for timer in \
  altum-job-chat.timer altum-job-outbound.timer altum-job-commerce.timer \
  altum-job-commerce-actions.timer altum-job-commercial-agent.timer altum-job-ai-proactive.timer \
  altum-job-ai.timer altum-job-automations.timer altum-job-campaigns.timer altum-job-push.timer \
  altum-job-integrations.timer altum-job-reports.timer altum-job-billing.timer; do
  install -m 644 "$timer" "/etc/systemd/system/$timer"
done

systemctl daemon-reload
printf '%s\n' 'Units instaladas. Habilite e inicie apenas os timers autorizados apos validar a configuracao.'
