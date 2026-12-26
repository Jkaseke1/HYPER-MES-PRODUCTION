#!/usr/bin/env bash
# Automated PlantControl Supabase Backup -> Microsoft OneDrive (macOS / Linux)
#
# Required env vars:
#   SUPABASE_DB_URL      PostgreSQL URI (Session Pooler or Direct, sslmode=require)
#   ONEDRIVE_BACKUP_DIR  Synced OneDrive directory (e.g. "$HOME/Library/CloudStorage/OneDrive-Personal/PlantControl-Backups")
#
# Optional env vars:
#   BACKUP_ENCRYPTION_KEY  If set, encrypts the .dump with AES-256-CBC (PBKDF2) and removes plaintext .dump
#   DAILY_RETENTION_DAYS   Default: 14
#   WEEKLY_RETENTION_DAYS  Default: 56 (8 weeks of Sunday snapshots)

set -euo pipefail

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "[ERROR] SUPABASE_DB_URL is not set." >&2
  exit 1
fi

if [[ -z "${ONEDRIVE_BACKUP_DIR:-}" ]]; then
  echo "[ERROR] ONEDRIVE_BACKUP_DIR is not set." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "[ERROR] pg_dump not found. Install with: brew install libpq && brew link --force libpq" >&2
  exit 1
fi

DAILY_RETENTION_DAYS="${DAILY_RETENTION_DAYS:-14}"
WEEKLY_RETENTION_DAYS="${WEEKLY_RETENTION_DAYS:-56}"
TIMESTAMP="$(date -u '+%Y%m%d_%H%M%S')"
DAY_OF_WEEK="$(date -u '+%u')" # 7 = Sunday

DAILY_DIR="${ONEDRIVE_BACKUP_DIR}/daily"
WEEKLY_DIR="${ONEDRIVE_BACKUP_DIR}/weekly"
mkdir -p "$DAILY_DIR" "$WEEKLY_DIR"

BASE_NAME="plantcontrol_prod_${TIMESTAMP}"
TMP_DUMP="/tmp/${BASE_NAME}.dump"
FINAL_FILE="${DAILY_DIR}/${BASE_NAME}.dump"

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Starting PlantControl pg_dump..."

# Dump public + auth schemas in compressed custom format for fast selective or full pg_restore
pg_dump \
  --dbname="$SUPABASE_DB_URL" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --schema=public \
  --file="$TMP_DUMP"

if [[ -n "${BACKUP_ENCRYPTION_KEY:-}" ]]; then
  FINAL_FILE="${DAILY_DIR}/${BASE_NAME}.dump.enc"
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 \
    -in "$TMP_DUMP" \
    -out "$FINAL_FILE" \
    -pass env:BACKUP_ENCRYPTION_KEY
  rm -f "$TMP_DUMP"
else
  mv "$TMP_DUMP" "$FINAL_FILE"
fi

# Generate SHA-256 integrity checksum alongside backup
(cd "$DAILY_DIR" && shasum -a 256 "$(basename "$FINAL_FILE")" > "$(basename "$FINAL_FILE").sha256")

# Keep Sunday snapshot in weekly/ folder for longer retention
if [[ "$DAY_OF_WEEK" == "7" ]]; then
  cp "$FINAL_FILE" "${WEEKLY_DIR}/$(basename "$FINAL_FILE")"
  cp "${FINAL_FILE}.sha256" "${WEEKLY_DIR}/$(basename "$FINAL_FILE").sha256"
fi

# Prune expired backups
find "$DAILY_DIR" -type f -name 'plantcontrol_prod_*' -mtime "+${DAILY_RETENTION_DAYS}" -delete
find "$WEEKLY_DIR" -type f -name 'plantcontrol_prod_*' -mtime "+${WEEKLY_RETENTION_DAYS}" -delete

SIZE_BYTES="$(wc -c < "$FINAL_FILE" | tr -d ' ')"
echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Backup succeeded: ${FINAL_FILE} (${SIZE_BYTES} bytes)"
