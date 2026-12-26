# Automated PlantControl Supabase Backup -> Microsoft OneDrive (Windows / Sage Server)
#
# Required environment variables:
#   SUPABASE_DB_URL      PostgreSQL URI (Session Pooler or Direct, sslmode=require)
#   ONEDRIVE_BACKUP_DIR  Synced OneDrive directory (defaults to "$env:OneDrive\PlantControl-Backups")
#
# Optional environment variables:
#   PG_DUMP_PATH           Full path to pg_dump.exe if not in PATH
#   DAILY_RETENTION_DAYS   Default: 14
#   WEEKLY_RETENTION_DAYS  Default: 56

$ErrorActionPreference = 'Stop'

if (-not $env:SUPABASE_DB_URL) {
  throw 'SUPABASE_DB_URL environment variable is required.'
}

$backupRoot = if ($env:ONEDRIVE_BACKUP_DIR) {
  $env:ONEDRIVE_BACKUP_DIR
} elseif ($env:OneDrive) {
  Join-Path $env:OneDrive 'PlantControl-Backups'
} else {
  throw 'Set ONEDRIVE_BACKUP_DIR or sign into Microsoft OneDrive so $env:OneDrive is defined.'
}

$pgDump = if ($env:PG_DUMP_PATH) { $env:PG_DUMP_PATH } else { 'pg_dump.exe' }
if (-not (Get-Command $pgDump -ErrorAction SilentlyContinue)) {
  throw "pg_dump.exe not found. Install PostgreSQL 17 Command Line Tools or set PG_DUMP_PATH."
}

$dailyRetentionDays = if ($env:DAILY_RETENTION_DAYS) { [int]$env:DAILY_RETENTION_DAYS } else { 14 }
$weeklyRetentionDays = if ($env:WEEKLY_RETENTION_DAYS) { [int]$env:WEEKLY_RETENTION_DAYS } else { 56 }

$dailyDir = Join-Path $backupRoot 'daily'
$weeklyDir = Join-Path $backupRoot 'weekly'
New-Item -ItemType Directory -Force -Path $dailyDir, $weeklyDir | Out-Null

$utcNow = (Get-Date).ToUniversalTime()
$stamp = $utcNow.ToString('yyyyMMdd_HHmmss')
$fileName = "plantcontrol_prod_$stamp.dump"
$finalPath = Join-Path $dailyDir $fileName
$tempPath = Join-Path $env:TEMP $fileName

Write-Output "[$($utcNow.ToString('o'))] Starting PlantControl pg_dump..."

& $pgDump `
  "--dbname=$($env:SUPABASE_DB_URL)" `
  '--format=custom' `
  '--compress=9' `
  '--no-owner' `
  '--no-privileges' `
  '--schema=public' `
  "--file=$tempPath"

if ($LASTEXITCODE -ne 0) {
  if (Test-Path $tempPath) { Remove-Item -Force $tempPath }
  throw "pg_dump exited with code $LASTEXITCODE"
}

Move-Item -Force $tempPath $finalPath

# Generate SHA-256 checksum
$hash = (Get-FileHash -Path $finalPath -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $fileName" | Set-Content -Path "$finalPath.sha256" -Encoding Ascii

# Weekly Sunday retention copy
if ($utcNow.DayOfWeek -eq [DayOfWeek]::Sunday) {
  Copy-Item -Force $finalPath (Join-Path $weeklyDir $fileName)
  Copy-Item -Force "$finalPath.sha256" (Join-Path $weeklyDir "$fileName.sha256")
}

# Prune expired backups
$dailyCutoff = $utcNow.AddDays(-$dailyRetentionDays)
$weeklyCutoff = $utcNow.AddDays(-$weeklyRetentionDays)
Get-ChildItem $dailyDir -Filter 'plantcontrol_prod_*' | Where-Object { $_.LastWriteTimeUtc -lt $dailyCutoff } | Remove-Item -Force
Get-ChildItem $weeklyDir -Filter 'plantcontrol_prod_*' | Where-Object { $_.LastWriteTimeUtc -lt $weeklyCutoff } | Remove-Item -Force

$sizeBytes = (Get-Item $finalPath).Length
Write-Output "[$( (Get-Date).ToUniversalTime().ToString('o') )] Backup succeeded: $finalPath ($sizeBytes bytes)"
