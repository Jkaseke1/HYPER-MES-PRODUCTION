# PlantControl Backup & Disaster Recovery Plan (DRP)

## 1. Recovery Objectives (RPO & RTO)
| Failure Scenario | Target RPO (Max Data Loss) | Target RTO (Max Downtime) | Primary Recovery Source |
|---|---|---|---|
| Accidental bad update / deleted rows | < 5 min (with Supabase PITR) or <= 12 hrs | 15–30 min | Supabase PITR / OneDrive dump (single-table restore) |
| Full Supabase database corruption / account loss | <= 12 hrs (twice-daily dumps) | 30–60 min | Latest encrypted `.dump` in Microsoft OneDrive |
| Sage Bridge / Windows server failure | 0 transactions (idempotent `sync_log`) | 30–60 min | Re-deploy `bridge/` from Git + `.env` from password vault |
| Frontend hosting (GitHub Pages) outage | 0 (source in Git) | 5–10 min | `npm run build` + `npx wrangler pages deploy dist` (Cloudflare Pages) |

---

## 2. 3-2-1 Backup Architecture (Including Microsoft OneDrive)

1. **Copy 1 — Supabase Managed Backups (Primary Cloud):**
   - Supabase Pro runs automatic daily backups (7-day retention).
   - **Strongly Recommended Upgrade:** Enable **Point-in-Time Recovery (PITR)** on `PlantControl Production` (`nxlhgpqtmgixhazihapz`) in *Supabase Dashboard -> Database -> Backups* to achieve second-level recovery.
2. **Copy 2 — Automated Off-Site Backups to Microsoft OneDrive (Independent Cloud):**
   - Scheduled `pg_dump` runs twice daily (`06:00` and `18:00` CAT) via:
     - **macOS:** `scripts/backup-supabase-to-onedrive.sh` (scheduled via `cron` or `launchd`)
     - **Windows / Sage Server:** `scripts/backup-supabase-to-onedrive.ps1` (scheduled via Windows Task Scheduler)
   - Writes directly into your synced **Microsoft OneDrive** folder (`PlantControl-Backups/daily/` and `PlantControl-Backups/weekly/`), giving you:
     - Independent Microsoft 365 cloud storage (completely separate from Supabase & GitHub)
     - OneDrive Version History + 30-day Ransomware Restore
     - Optional **AES-256 encryption** (`BACKUP_ENCRYPTION_KEY`) so backups remain protected even if a OneDrive account is compromised
     - SHA-256 checksum file (`.sha256`) for every dump to guarantee integrity
   - **Retention Policy:** 14 days of daily backups + 8 weeks of Sunday weekly snapshots (automatically pruned by the script).
3. **Copy 3 — Source Code, Migrations & Configs:**
   - All frontend code, database migrations (`supabase/migrations/`), and Sage bridge code live in Git (`HYPER-MES-PRODUCTION`).
   - Store `.env` secrets (`DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, Sage SDK credentials, `BACKUP_ENCRYPTION_KEY`) in a company password manager (e.g., 1Password / Bitwarden) — **never** commit them to Git.

---

## 3. Quick Setup for Microsoft OneDrive Backups

### Prerequisites
- PostgreSQL client tools (`pg_dump` / `pg_restore` v17 matching Supabase Postgres 17):
  - **macOS:** `brew install libpq && brew link --force libpq`
  - **Windows:** Install PostgreSQL 17 Command Line Tools (`pg_dump.exe`)
- Supabase **Session Pooler** or **Direct** connection string from *Supabase Dashboard -> Project Settings -> Database -> Connection string (URI)* (`sslmode=require`).
- Microsoft OneDrive desktop client signed in and syncing.

### Option A — macOS Setup (cron twice daily at 06:00 & 18:00)
1. Create a protected secrets file outside Git (`~/.plantcontrol-backup.env`, `chmod 600 ~/.plantcontrol-backup.env`):
   ```bash
   export SUPABASE_DB_URL="postgresql://postgres.<project-ref>:<DB_PASSWORD>@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require"
   export ONEDRIVE_BACKUP_DIR="$HOME/Library/CloudStorage/OneDrive-Personal/PlantControl-Backups"
   # Optional (recommended): AES-256 encrypt every backup before syncing to OneDrive
   export BACKUP_ENCRYPTION_KEY="replace-with-strong-passphrase-stored-in-vault"
   ```
2. Test a manual backup first:
   ```bash
   chmod +x scripts/backup-supabase-to-onedrive.sh
   source ~/.plantcontrol-backup.env && ./scripts/backup-supabase-to-onedrive.sh
   ```
3. Schedule twice daily in `crontab -e`:
   ```cron
   0 6,18 * * * /bin/bash -lc 'source "$HOME/.plantcontrol-backup.env" && "/Users/user/Documents/HYPER-MES-NATIVE-MFG-RC/scripts/backup-supabase-to-onedrive.sh" >> "$HOME/.plantcontrol-backup.log" 2>&1'
   ```

### Option B — Windows / Sage Server Setup (Task Scheduler)
1. Set machine/user environment variables (`SUPABASE_DB_URL`, `ONEDRIVE_BACKUP_DIR` e.g. `C:\Users\<user>\OneDrive\PlantControl-Backups`, and optional `BACKUP_ENCRYPTION_KEY`).
2. Test manually in PowerShell:
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File "C:\path\to\scripts\backup-supabase-to-onedrive.ps1"
   ```
3. Create a Windows Task Scheduler task running daily at `06:00` and `18:00` with the command above.

### Option C — Headless Server (No OneDrive Desktop App)
If running on a headless Linux/Windows server without the OneDrive desktop app, install **`rclone`**, run `rclone config` once to authorize Microsoft OneDrive as remote `onedrive`, and append:
```bash
rclone copy "$BACKUP_FILE" onedrive:PlantControl-Backups/daily/
```

---

## 4. Disaster Recovery Procedures (Step-by-Step)

### Scenario A — Full Database Restore from Microsoft OneDrive
1. **Pause the Sage Bridge** immediately so no in-flight Sage jobs write to a half-restored DB.
2. Locate the latest verified dump in `OneDrive/PlantControl-Backups/daily/`.
3. Verify integrity checksum:
   ```bash
   shasum -a 256 -c plantcontrol_prod_YYYYMMDD_HHMMSS.dump.sha256
   ```
4. If AES-256 encrypted (`.enc`), decrypt first:
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
     -in plantcontrol_prod_YYYYMMDD_HHMMSS.dump.enc \
     -out plantcontrol_prod_YYYYMMDD_HHMMSS.dump \
     -pass env:BACKUP_ENCRYPTION_KEY
   ```
5. Restore into a fresh Supabase project (or recovery target — **never** blindly overwrite live without verifying on a staging DB first):
   ```bash
   pg_restore \
     --dbname="$TARGET_DB_URL" \
     --clean --if-exists --no-owner --no-privileges \
     --schema=public \
     plantcontrol_prod_YYYYMMDD_HHMMSS.dump
   ```
6. Re-verify row counts on critical tables (`raw_materials`, `production_orders`, `material_transfers`, `goods_received_notes`, `stock_movements`, `sync_log`).
7. Resume the Sage Bridge and confirm `sync_log` shows no duplicate posting attempts (`sage_manufacturing_attempts` + IST duplicate guards protect against replays).

### Scenario B — Single-Table / Accidental Delete Recovery
1. Restore the `.dump` file into a temporary local or staging Postgres database.
2. Export only the affected rows (`COPY (SELECT ... WHERE ...) TO STDOUT`) and inspect before merging back into Production.

### Scenario C — Frontend Outage Recovery (< 5 Minutes)
```bash
cd "/Users/user/Documents/HYPER-MES-NATIVE-MFG-RC"
npm ci
npm run build
npx wrangler pages deploy dist --project-name=plantcontrol
```

---

## 5. Monthly Restore Verification Drill (Mandatory)
An untested backup is not a backup. On the **1st Monday of every month**:
- [ ] Confirm OneDrive shows fresh `.dump` (or `.dump.enc`) + `.sha256` files from the last 24 hours.
- [ ] Verify SHA-256 checksum on the latest backup.
- [ ] Run a test `pg_restore --list` (or full restore into the `hyper` UAT Supabase project) and confirm `raw_materials`, `production_orders`, and `stock_movements` restore cleanly.
- [ ] Confirm Sage Evolution 200 SQL Server `.bak` backup is also syncing to off-site storage.
- [ ] Record the drill date, operator, and result in the IT Maintenance log.
