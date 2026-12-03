#!/usr/bin/env sh
set -eu

STACK_DIR=${ALTUM_EVOLUTION_STACK_DIR:-/opt/altum-evolution}
BACKUP_DIR=${ALTUM_EVOLUTION_BACKUP_DIR:-/var/backups/altum-evolution}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

umask 077
case "$BACKUP_DIR" in /*) ;; *) echo 'O diretorio de backup precisa ser absoluto.' >&2; exit 1 ;; esac
mkdir -p "$BACKUP_DIR"
cd "$STACK_DIR"
. ./.env
: "${REDIS_PASSWORD:?Senha do Redis ausente na configuracao da Evolution.}"

STAGING=$(mktemp -d "$BACKUP_DIR/.snapshot-$STAMP.XXXXXX")
DESTINATION="$BACKUP_DIR/snapshot-$STAMP"
cleanup() {
  rm -f -- "$STAGING/postgres.dump" "$STAGING/redis.rdb" "$STAGING/instances.tar.gz" "$STAGING/SHA256SUMS"
  rmdir -- "$STAGING" 2>/dev/null || :
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

docker compose exec -T postgres sh -ec '
  pg_dump --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --format custom
' > "$STAGING/postgres.dump"
docker compose exec -T postgres pg_restore --exit-on-error --file=/dev/null < "$STAGING/postgres.dump"

# The deployed configuration can keep the WhatsApp credentials in Redis.
# Pass its password via stdin so neither Docker arguments nor the journal contain it.
printf '%s\n' "$REDIS_PASSWORD" | docker compose exec -T redis sh -ec '
  IFS= read -r REDISCLI_AUTH
  export REDISCLI_AUTH
  redis_snapshot=$(mktemp)
  cleanup_redis() { rm -f -- "$redis_snapshot"; }
  trap cleanup_redis EXIT
  trap "exit 1" HUP INT TERM
  redis-cli --rdb "$redis_snapshot" >&2
  redis-check-rdb "$redis_snapshot" >/dev/null 2>&1 || { echo "Snapshot do Redis invalido." >&2; exit 1; }
  cat "$redis_snapshot"
' > "$STAGING/redis.rdb"

CONTAINER_ID=$(docker compose ps --all --quiet evolution)
case "$CONTAINER_ID" in ''|*[!a-f0-9]*) echo 'Container da Evolution ausente ou ambiguo.' >&2; exit 1 ;; esac
docker run --rm --network none --volumes-from "$CONTAINER_ID:ro" alpine:3.21 \
  tar -czf - -C /evolution instances > "$STAGING/instances.tar.gz"
gzip -t "$STAGING/instances.tar.gz"
tar -tzf "$STAGING/instances.tar.gz" >/dev/null

(
  cd "$STAGING"
  test -s postgres.dump
  test -s redis.rdb
  test -s instances.tar.gz
  sha256sum postgres.dump redis.rdb instances.tar.gz > SHA256SUMS
)
# The backup becomes visible as one complete snapshot on the same filesystem.
test ! -e "$DESTINATION"
mv -T -- "$STAGING" "$DESTINATION"
trap - EXIT
printf 'Snapshot concluido em %s\n' "$DESTINATION"

# Keep legacy backups and files rescued independently of the timer.
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'snapshot-20??????T??????Z' -mtime +14 -exec sh -ec '
  for old do
    [ -f "$old/SHA256SUMS" ] || continue
    rm -f -- "$old/postgres.dump" "$old/redis.rdb" "$old/instances.tar.gz" "$old/SHA256SUMS"
    rmdir -- "$old"
  done
' sh {} +

