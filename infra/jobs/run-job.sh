#!/usr/bin/env bash
set -euo pipefail

job=${1:-}
case "$job" in
  ai) path='/api/internal/jobs/ai/process?drain=1&limit=40'; tokens=(AI_JOBS_PROCESS_TOKEN CRON_SECRET) ;;
  automations) path='/api/internal/jobs/automations/process?limit=60'; tokens=(AUTOMATION_JOBS_PROCESS_TOKEN AI_JOBS_PROCESS_TOKEN) ;;
  chat) path='/api/internal/jobs/chat-outbound/process?limit=80'; tokens=(CHAT_OUTBOUND_PROCESS_TOKEN CRON_SECRET) ;;
  outbound) path='/api/internal/jobs/outbound-campaigns/process?limit=100'; tokens=(OUTBOUND_JOBS_PROCESS_TOKEN CRON_SECRET) ;;
  campaigns) path='/api/internal/jobs/campaigns/sync?days=1&limit=20'; tokens=(CAMPAIGN_SYNC_TOKEN CRON_SECRET) ;;
  push) path='/api/internal/jobs/client-portal/push-critical?maxTenants=80'; tokens=(CLIENT_PORTAL_PUSH_JOBS_TOKEN CRON_SECRET) ;;
  integrations) path='/api/internal/jobs/integrations/health?maxTenants=80'; tokens=(INTEGRATIONS_HEALTH_TOKEN CRON_SECRET) ;;
  commerce) path='/api/internal/jobs/commerce/sync?connectionLimit=6&itemLimit=15&minimumIntervalMinutes=45'; tokens=(COMMERCE_SYNC_TOKEN CRON_SECRET) ;;
  commerce-actions) path='/api/internal/jobs/commerce/actions?tenantLimit=20&scanLimit=80'; tokens=(ECOMMERCE_AGENT_JOBS_TOKEN CRON_SECRET) ;;
  commercial-agent) path='/api/internal/jobs/commercial-agent/actions?limit=500'; tokens=(COMMERCIAL_AGENT_JOBS_TOKEN CRON_SECRET) ;;
  ai-proactive) path='/api/internal/jobs/ai-proactive?tenantLimit=40&leadLimit=60'; tokens=(AI_PROACTIVE_JOBS_TOKEN CRON_SECRET) ;;
  reports) path='/api/internal/jobs/daily-reports/send?maxTenants=120'; tokens=(DAILY_REPORTS_JOBS_TOKEN CRON_SECRET) ;;
  billing) path='/api/internal/jobs/finance/contract-billing?maxContracts=160'; tokens=(CONTRACT_BILLING_JOBS_TOKEN CRON_SECRET) ;;
  *) echo "unknown_job=$job" >&2; exit 64 ;;
esac

token=
for name in "${tokens[@]}"; do
  candidate=${!name:-}
  if [[ -n $candidate ]]; then
    if [[ $candidate == *[[:space:]]* || $candidate == *[[:cntrl:]]* ]]; then
      printf 'job=%s invalid_token_variable=%s\n' "$job" "$name" >&2
      exit 78
    fi
    token=$candidate
    break
  fi
done
if [[ -z $token ]]; then
  printf 'job=%s missing_token_variables=%s\n' "$job" "${tokens[*]}" >&2
  exit 78
fi

base=${BASE_URL:-}
if ! [[ $base =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ || $base =~ ^http://127\.0\.0\.1:[0-9]+/?$ ]]; then
  printf 'job=%s invalid_base_url\n' "$job" >&2
  exit 78
fi
if [[ ${2:-} == --check ]]; then
  printf 'job=%s configuration=ready token_variable=%s\n' "$job" "$name"
  exit 0
fi

exec 9>"${ALTUM_JOB_LOCK_DIR:-/run/lock}/altum-job-$job.lock"
if ! flock -n 9; then
  echo "job=$job status=skipped reason=already_running"
  exit 0
fi

response_file=$(mktemp)
trap 'rm -f "$response_file"' EXIT

status=$(printf 'Authorization: Bearer %s\n' "$token" | curl -q --silent --show-error \
  --retry 2 --retry-all-errors --max-time 115 \
  --output "$response_file" --write-out '%{http_code}' \
  --header @- \
  "${base%/}$path")

printf 'job=%s http_status=%s response=' "$job" "$status"
head -c 2000 "$response_file" | tr '\n' ' '
printf '\n'

case "$status" in
  2*) exit 0 ;;
  *) exit 1 ;;
esac
