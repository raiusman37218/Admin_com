#!/usr/bin/env bash
set -euo pipefail

# CommerceOS Verified PostgreSQL Restore Script
# Usage:
#   ./scripts/ops/restore-postgres.sh \
#     --backup-file=./backups/postgres/commerceos_commerce_os_20261121T120000Z.dump.enc \
#     --target-db-url="postgresql://commerce_admin:pass@staging-pg:5432/commerce_os_staging" \
#     --confirm-db-name="commerce_os_staging"

BACKUP_FILE=""
TARGET_DB_URL=""
CONFIRM_DB_NAME=""

for arg in "$@"; do
  case "$arg" in
    --backup-file=*) BACKUP_FILE="${arg#--backup-file=}" ;;
    --target-db-url=*) TARGET_DB_URL="${arg#--target-db-url=}" ;;
    --confirm-db-name=*) CONFIRM_DB_NAME="${arg#--confirm-db-name=}" ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [ -z "$BACKUP_FILE" ] || [ -z "$TARGET_DB_URL" ] || [ -z "$CONFIRM_DB_NAME" ]; then
  echo "Usage: $0 --backup-file=<path> --target-db-url=<url> --confirm-db-name=<db>" >&2
  exit 1
fi

if [ ! -f "$BACKUP_FILE" ]; then
  echo "ERROR: Backup file does not exist: $BACKUP_FILE" >&2
  exit 1
fi

for cmd in pg_restore psql node; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required CLI tool missing from PATH: $cmd" >&2
    exit 1
  fi
done

TARGET_DB_NAME="$(TARGET_DB_URL="$TARGET_DB_URL" node -e "const u = new URL(process.env.TARGET_DB_URL); console.log((u.pathname || '').replace(/^\//, '').split('/')[0])")"
if [ "$TARGET_DB_NAME" != "$CONFIRM_DB_NAME" ]; then
  echo "ERROR: Target database name '${TARGET_DB_NAME}' does not match --confirm-db-name='${CONFIRM_DB_NAME}'. Aborting." >&2
  exit 1
fi

if [ -f "${BACKUP_FILE}.sha256" ]; then
  echo "[restore] Verifying SHA-256 checksum..."
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "${BACKUP_FILE}.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "${BACKUP_FILE}.sha256"
  fi
fi

TEMP_DUMP=""
cleanup() {
  if [ -n "$TEMP_DUMP" ] && [ -f "$TEMP_DUMP" ]; then
    rm -f "$TEMP_DUMP"
  fi
}
trap cleanup EXIT

RESTORE_SOURCE="$BACKUP_FILE"
case "$BACKUP_FILE" in
  *.enc)
    if [ -z "${BACKUP_ENCRYPTION_KEY:-}" ]; then
      echo "ERROR: BACKUP_ENCRYPTION_KEY must be set to decrypt $BACKUP_FILE" >&2
      exit 1
    fi
    TEMP_DUMP="$(mktemp)"
    echo "[restore] Decrypting backup..."
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
      -in "$BACKUP_FILE" \
      -out "$TEMP_DUMP" \
      -pass env:BACKUP_ENCRYPTION_KEY
    RESTORE_SOURCE="$TEMP_DUMP"
    ;;
esac

echo "[restore] Restoring into '${TARGET_DB_NAME}' inside single transaction..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-acl \
  --single-transaction \
  --dbname="$TARGET_DB_URL" \
  "$RESTORE_SOURCE"

echo "[restore] Running post-restore ANALYZE & verification..."
psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -c "ANALYZE;"
psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -c "
SELECT
  (SELECT count(*)::int FROM _commerce_os_migrations) AS applied_migrations,
  (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relforcerowsecurity = true) AS force_rls_tables,
  (SELECT count(*)::int FROM workspaces) AS workspace_count;
"
echo "[restore] Verification complete."
