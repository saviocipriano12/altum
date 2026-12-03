#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
runner="$root/infra/jobs/run-job.sh"
tmp=$(mktemp -d)
trap 'rm -f -- "$tmp/bin/curl" "$tmp/bin/flock" "$tmp/calls" "$tmp/locks/"altum-job-*.lock; rmdir "$tmp/bin" "$tmp/locks" "$tmp"' EXIT
mkdir "$tmp/bin" "$tmp/locks"
cat >"$tmp/bin/flock" <<'EOF'
#!/usr/bin/env bash
[[ $* == '-n 9' ]]
EOF
cat >"$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == -q ]]
while (($#)); do
  case "$1" in
    --location|-L) exit 98 ;;
    --header) [[ $2 == @- ]]; shift ;;
    --output) output=$2; shift ;;
    http://127.0.0.1:48233/*) url=$1 ;;
  esac
  shift
done
IFS= read -r authorization
[[ "$authorization" == "Authorization: Bearer $EXPECTED_TOKEN" ]]
[[ "$url" == "http://127.0.0.1:48233$EXPECTED_PATH" ]]
printf '%s\n' "$HTTP_STATUS" >>"$CALLS"
printf '{}\n' >"$output"
printf '%s' "$HTTP_STATUS"
EOF
chmod +x "$tmp/bin/"*

run() {
  local job=$1 expected=$2 path=$3
  shift 3
  env -i PATH="$tmp/bin:$PATH" BASE_URL=http://127.0.0.1:48233/ \
    ALTUM_JOB_LOCK_DIR="$tmp/locks" EXPECTED_TOKEN="$expected" EXPECTED_PATH="$path" \
    HTTP_STATUS=200 CALLS="$tmp/calls" "$@" bash "$runner" "$job"
}

while IFS='|' read -r job variable path; do
  run "$job" scoped "$path" "$variable=scoped" CRON_SECRET=shared
done <<'EOF'
ai|AI_JOBS_PROCESS_TOKEN|/api/internal/jobs/ai/process?drain=1&limit=40
automations|AUTOMATION_JOBS_PROCESS_TOKEN|/api/internal/jobs/automations/process?limit=60
chat|CHAT_OUTBOUND_PROCESS_TOKEN|/api/internal/jobs/chat-outbound/process?limit=80
outbound|OUTBOUND_JOBS_PROCESS_TOKEN|/api/internal/jobs/outbound-campaigns/process?limit=100
campaigns|CAMPAIGN_SYNC_TOKEN|/api/internal/jobs/campaigns/sync?days=1&limit=20
push|CLIENT_PORTAL_PUSH_JOBS_TOKEN|/api/internal/jobs/client-portal/push-critical?maxTenants=80
integrations|INTEGRATIONS_HEALTH_TOKEN|/api/internal/jobs/integrations/health?maxTenants=80
commerce|COMMERCE_SYNC_TOKEN|/api/internal/jobs/commerce/sync?connectionLimit=6&itemLimit=15&minimumIntervalMinutes=45
commerce-actions|ECOMMERCE_AGENT_JOBS_TOKEN|/api/internal/jobs/commerce/actions?tenantLimit=20&scanLimit=80
commercial-agent|COMMERCIAL_AGENT_JOBS_TOKEN|/api/internal/jobs/commercial-agent/actions?limit=500
ai-proactive|AI_PROACTIVE_JOBS_TOKEN|/api/internal/jobs/ai-proactive?tenantLimit=40&leadLimit=60
reports|DAILY_REPORTS_JOBS_TOKEN|/api/internal/jobs/daily-reports/send?maxTenants=120
billing|CONTRACT_BILLING_JOBS_TOKEN|/api/internal/jobs/finance/contract-billing?maxContracts=160
EOF

automation_path='/api/internal/jobs/automations/process?limit=60'
ai_path='/api/internal/jobs/ai/process?drain=1&limit=40'
run automations ai_fallback "$automation_path" AI_JOBS_PROCESS_TOKEN=ai_fallback CRON_SECRET=shared
run ai shared "$ai_path" CRON_SECRET=shared
run automations rotated "$automation_path" AUTOMATION_JOBS_PROCESS_TOKEN=rotated AI_JOBS_PROCESS_TOKEN=old
if run automations wrong "$automation_path" AUTOMATION_JOBS_PROCESS_TOKEN=wrong AI_JOBS_PROCESS_TOKEN=shared HTTP_STATUS=401; then
  echo 'unexpected authorized response' >&2; exit 1
fi
[[ $(wc -l <"$tmp/calls") -eq 17 ]]
[[ $(grep -c '^401$' "$tmp/calls") -eq 1 ]]
if run automations unused "$automation_path" CRON_SECRET=shared; then
  echo 'unexpected generic fallback' >&2; exit 1
fi
if run ai unused "$ai_path" AI_JOBS_PROCESS_TOKEN=$'invalid\nheader' CRON_SECRET=shared; then
  echo 'unexpected unsafe token' >&2; exit 1
fi
env -i PATH="$tmp/bin:$PATH" BASE_URL=https://altum.invalid AI_JOBS_PROCESS_TOKEN=scoped bash "$runner" ai --check
[[ $(wc -l <"$tmp/calls") -eq 17 ]]
echo 'L29 PASS: 13 configured routes, scoped and legacy fallback, rotation, missing and invalid values, 401 and dry check'
