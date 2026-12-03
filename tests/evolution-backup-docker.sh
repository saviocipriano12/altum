#!/usr/bin/env sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
temp_parent=$(CDPATH= cd -- "${TMPDIR:-/tmp}" && pwd -P)
lab=$(mktemp -d "$temp_parent/altum-evolution-backup.XXXXXX")
export COMPOSE_PROJECT_NAME="qa_evolution_backup_$(date -u +%s)_$$"
export ALTUM_EVOLUTION_STACK_DIR="$lab"
export ALTUM_EVOLUTION_BACKUP_DIR="$lab/backups"
export MSYS_NO_PATHCONV=1

cleanup() {
  docker compose down --volumes --remove-orphans >/dev/null 2>&1 || :
  cd "$repo"
  resolved=$(CDPATH= cd -- "$lab" && pwd -P)
  case "$resolved" in "$temp_parent"/altum-evolution-backup.*) rm -rf -- "$resolved" ;; *) exit 1 ;; esac
}
cd "$lab"
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

cat > compose.yaml <<'EOF'
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: fixture_owner
      POSTGRES_DB: fixture_source
      POSTGRES_PASSWORD: fixture_pg_only
    tmpfs:
      - /var/lib/postgresql/data
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "fixture_owner", "-d", "fixture_source"]
      interval: 2s
      timeout: 2s
      retries: 70
  redis:
    image: redis:7.4-alpine
    command: ["redis-server", "--requirepass", "fixture_redis_only", "--appendonly", "yes"]
  redis_restore:
    image: redis:7.4-alpine
    command: ["sleep", "600"]
    network_mode: none
  evolution:
    image: alpine:3.21
    command: ["sleep", "600"]
    volumes:
      - instances:/evolution/instances
networks:
  default:
    internal: true
volumes:
  instances:
EOF
printf 'REDIS_PASSWORD=fixture_redis_only\n' > .env
docker compose up -d --wait --wait-timeout 150
docker compose exec -T postgres psql -U fixture_owner -d fixture_source -v ON_ERROR_STOP=1 \
  -c "CREATE TABLE proof (value text); INSERT INTO proof VALUES ('historico-sintetico');"
test "$(docker compose exec -T -e REDISCLI_AUTH=fixture_redis_only redis redis-cli SET fixture:auth chave-sintetica)" = OK
docker compose exec -T evolution sh -ec 'echo arquivo-sintetico > /evolution/instances/fixture.txt'

mkdir -p "$ALTUM_EVOLUTION_BACKUP_DIR"
legacy="$ALTUM_EVOLUTION_BACKUP_DIR/postgres-20200101T010000Z.dump"
printf 'legacy\n' > "$legacy"
touch -t 202001010100 "$legacy"
sh "$repo/infra/evolution/backup.sh"
set -- "$ALTUM_EVOLUTION_BACKUP_DIR"/snapshot-*
test "$#" -eq 1 && test -d "$1"
snapshot=$1
test -f "$legacy"
(cd "$snapshot" && sha256sum -c SHA256SUMS)

docker compose exec -T postgres createdb -U fixture_owner restored_fixture
docker compose exec -T postgres pg_restore --exit-on-error -U fixture_owner -d restored_fixture < "$snapshot/postgres.dump"
test "$(docker compose exec -T postgres psql -U fixture_owner -d restored_fixture -Atqc 'SELECT value FROM proof')" = historico-sintetico

redis_value=$(docker compose exec -T redis_restore sh -ec '
  mkdir /tmp/restore-proof
  cat > /tmp/restore-proof/dump.rdb
  redis-server --dir /tmp/restore-proof --port 0 --unixsocket /tmp/restore-proof/socket --daemonize yes
  redis-cli -s /tmp/restore-proof/socket GET fixture:auth
' < "$snapshot/redis.rdb")
test "$redis_value" = chave-sintetica
test "$(tar -xzOf "$snapshot/instances.tar.gz" instances/fixture.txt)" = arquivo-sintetico

export ALTUM_EVOLUTION_BACKUP_DIR="$lab/rejected"
printf 'REDIS_PASSWORD=fixture_wrong_password\n' > .env
if sh "$repo/infra/evolution/backup.sh" > rejected.log 2>&1; then
  echo 'Uma falha no Redis publicou uma copia incompleta.' >&2
  exit 1
fi
test -z "$(find "$ALTUM_EVOLUTION_BACKUP_DIR" -mindepth 1 -print)"
if grep -q 'fixture_wrong_password' rejected.log; then
  echo 'A senha do Redis apareceu no log.' >&2
  exit 1
fi
echo BACKUP_RESTORE_TEST_OK
