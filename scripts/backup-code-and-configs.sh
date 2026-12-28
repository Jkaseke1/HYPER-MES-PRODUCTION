#!/usr/bin/env bash
# Snapshot PlantControl full source code (Frontend + Sage Bridge + C# SDK + SQL Migrations)
# into Microsoft OneDrive (or local fallback folder) with SHA-256 checksum.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEFAULT_ONEDRIVE_DIR=""
for candidate in "$HOME/Library/CloudStorage"/OneDrive*; do
  if [[ -d "$candidate" ]]; then
    DEFAULT_ONEDRIVE_DIR="${candidate}/PlantControl-Backups"
    break
  fi
done

BACKUP_ROOT="${ONEDRIVE_BACKUP_DIR:-${DEFAULT_ONEDRIVE_DIR:-$HOME/Documents/PlantControl-Backups}}"
CODE_DIR="${BACKUP_ROOT}/code"
mkdir -p "$CODE_DIR"

STAMP="$(date -u '+%Y%m%d_%H%M%S')"
ARCHIVE_NAME="plantcontrol_code_${STAMP}.tar.gz"
ARCHIVE_PATH="${CODE_DIR}/${ARCHIVE_NAME}"

echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Archiving PlantControl repo -> ${ARCHIVE_PATH}"

tar -czf "$ARCHIVE_PATH" \
  --exclude='node_modules' \
  --exclude='bridge/node_modules' \
  --exclude='dist' \
  --exclude='.git' \
  --exclude='sage-sdk-api/packages' \
  --exclude='sage-sdk-api/HyperMes.SageSdkApi/bin' \
  --exclude='sage-sdk-api/HyperMes.SageSdkApi/obj' \
  -C "$(dirname "$REPO_DIR")" \
  "$(basename "$REPO_DIR")"

(cd "$CODE_DIR" && shasum -a 256 "$ARCHIVE_NAME" > "${ARCHIVE_NAME}.sha256")

# Keep last 14 days of code archives
find "$CODE_DIR" -type f -name 'plantcontrol_code_*' -mtime +14 -delete

SIZE_BYTES="$(wc -c < "$ARCHIVE_PATH" | tr -d ' ')"
echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Code snapshot complete: ${ARCHIVE_PATH} (${SIZE_BYTES} bytes)"
