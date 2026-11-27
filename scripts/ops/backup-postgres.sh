#!/usr/bin/env bash
set -euo pipefail

# CommerceOS Automated Encrypted PostgreSQL Backup Script
# Usage:
#   DATABASE_ADMIN_URL="postgresql://..." BACKUP_ENCRYPTION_KEY="..." ./scripts/ops/backup-postgres.sh

if [ -z "${DATABASE_ADMIN_URL:-}" ]; then
  echo "ERROR: DATABASE_ADMIN_URL must be set." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "ERROR: pg_dump is not installed in PATH." >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-./backups/postgres}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB_NAME="$(node -e "const u = new URL(process.env.DATABASE_ADMIN_URL); console.log((u.pathname || '/commerce_os').replace(/^\//, '').split('/')[0] || 'commerce_os')")"
RAW_FILE="${BACKUP_DIR}/commerceos_${DB_NAME}_${TIMESTAMP}.dump"

echo "[backup] Dumping database '${DB_NAME}'..."
pg_dump \
  --dbname="$DATABASE_ADMIN_URL" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-acl \
  --file="$RAW_FILE"

FINAL_FILE="$RAW_FILE"
if [ -n "${BACKUP_ENCRYPTION_KEY:-}" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "ERROR: BACKUP_ENCRYPTION_KEY set but openssl is not installed." >&2
    rm -f "$RAW_FILE"
    exit 1
  fi
  ENC_FILE="${RAW_FILE}.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
    -in "$RAW_FILE" \
    -out "$ENC_FILE" \
    -pass env:BACKUP_ENCRYPTION_KEY
  rm -f "$RAW_FILE"
  FINAL_FILE="$ENC_FILE"
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$FINAL_FILE" > "${FINAL_FILE}.sha256"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$FINAL_FILE" > "${FINAL_FILE}.sha256"
fi

echo "[backup] Created ${FINAL_FILE}"

if [ -n "${BACKUP_S3_URI:-}" ]; then
  if ! command -v aws >/dev/null 2>&1; then
    echo "ERROR: BACKUP_S3_URI is set but AWS CLI is not installed." >&2
    exit 1
  fi
  S3_ARGS=()
  if [ -n "${BACKUP_S3_ENDPOINT:-}" ]; then
    S3_ARGS+=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  fi
  aws s3 cp "${S3_ARGS[@]}" "$FINAL_FILE" "${BACKUP_S3_URI%/}/$(basename "$FINAL_FILE")"
  if [ -f "${FINAL_FILE}.sha256" ]; then
    aws s3 cp "${S3_ARGS[@]}" "${FINAL_FILE}.sha256" "${BACKUP_S3_URI%/}/$(basename "${FINAL_FILE}.sha256")"
  fi
  echo "[backup] Uploaded to ${BACKUP_S3_URI%/}/$(basename "$FINAL_FILE")"
fi

if [ "$RETENTION_DAYS" -gt 0 ] 2>/dev/null; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name "commerceos_*.dump*" \) -mtime +"$RETENTION_DAYS" -delete
fi

echo "[backup] Done."
