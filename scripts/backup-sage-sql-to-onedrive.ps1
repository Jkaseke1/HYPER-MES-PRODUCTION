# Non-disruptive Sage 200 Evolution SQL Backup -> Microsoft OneDrive (Windows Sage Server)
# Uses COPY_ONLY so it never disrupts Sage's own differential/transaction-log backup chain.
#
# Required environment variables (or pass as parameters):
#   HYPER_SAGE_COMPANY_SERVER    SQL Server instance (e.g. "LOCALHOST\SQLEXPRESS" or "SAGE-SRV")
#   HYPER_SAGE_COMPANY_DATABASE  Live Sage DB name (e.g. "Hyperfeeds 2026")
#
# Optional environment variables:
#   HYPER_SAGE_SQL_USERNAME / HYPER_SAGE_SQL_PASSWORD  (omit to use Windows Integrated Auth)
#   ONEDRIVE_BACKUP_DIR          Synced OneDrive folder (defaults to "$env:OneDrive\PlantControl-Backups")
#   SAGE_SQL_TEMP_BACKUP_DIR     Local SQL-writable temp folder (defaults to "C:\SageBackups\Temp")
#   RETENTION_DAYS               Default: 14

param(
  [string]$Server = $(if ($env:HYPER_SAGE_COMPANY_SERVER) { $env:HYPER_SAGE_COMPANY_SERVER } else { $env:HYPER_SAGE_SERVER }),
  [string]$Database = $env:HYPER_SAGE_COMPANY_DATABASE,
  [string]$Username = $env:HYPER_SAGE_SQL_USERNAME,
  [string]$Password = $env:HYPER_SAGE_SQL_PASSWORD,
  [string]$BackupRoot = $(if ($env:ONEDRIVE_BACKUP_DIR) { $env:ONEDRIVE_BACKUP_DIR } elseif ($env:OneDrive) { Join-Path $env:OneDrive 'PlantControl-Backups' } else { '' }),
  [string]$SqlTempDir = $(if ($env:SAGE_SQL_TEMP_BACKUP_DIR) { $env:SAGE_SQL_TEMP_BACKUP_DIR } else { 'C:\SageBackups\Temp' }),
  [int]$RetentionDays = $(if ($env:RETENTION_DAYS) { [int]$env:RETENTION_DAYS } else { 14 })
)

$ErrorActionPreference = 'Stop'

if (-not $Server) { throw 'Specify -Server or set HYPER_SAGE_COMPANY_SERVER.' }
if (-not $Database) { throw 'Specify -Database or set HYPER_SAGE_COMPANY_DATABASE.' }
if (-not $BackupRoot) { throw 'Specify -BackupRoot or set ONEDRIVE_BACKUP_DIR / sign into OneDrive.' }

$destDir = Join-Path $BackupRoot 'sage-sql'
New-Item -ItemType Directory -Force -Path $SqlTempDir, $destDir | Out-Null

$utcNow = (Get-Date).ToUniversalTime()
$stamp = $utcNow.ToString('yyyyMMdd_HHmmss')
$safeDb = ($Database -replace '[^A-Za-z0-9_-]', '_')
$bakName = "sage_${safeDb}_${stamp}.bak"
$tempBak = Join-Path $SqlTempDir $bakName
$finalBak = Join-Path $destDir $bakName

$escapedDb = $Database.Replace(']', ']]')
$escapedPath = $tempBak.Replace("'", "''")
$sql = "BACKUP DATABASE [$escapedDb] TO DISK = N'$escapedPath' WITH COPY_ONLY, COMPRESSION, CHECKSUM, INIT, STATS = 10;"

$connStr = if ($Username -and $Password) {
  "Server=$Server;Database=master;User ID=$Username;Password=$Password;TrustServerCertificate=True;Connection Timeout=30;"
} else {
  "Server=$Server;Database=master;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=30;"
}

Write-Output "[$($utcNow.ToString('o'))] Starting COPY_ONLY backup of [$Database] on [$Server]..."

$conn = New-Object System.Data.SqlClient.SqlConnection($connStr)
try {
  $conn.Open()
  $cmd = $conn.CreateCommand()
  $cmd.CommandTimeout = 1800
  $cmd.CommandText = $sql
  $null = $cmd.ExecuteNonQuery()
} finally {
  $conn.Close()
  $conn.Dispose()
}

Move-Item -Force $tempBak $finalBak

$hash = (Get-FileHash -Path $finalBak -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $bakName" | Set-Content -Path "$finalBak.sha256" -Encoding Ascii

$cutoff = $utcNow.AddDays(-$RetentionDays)
Get-ChildItem $destDir -Filter "sage_${safeDb}_*" | Where-Object { $_.LastWriteTimeUtc -lt $cutoff } | Remove-Item -Force

$sizeMb = [Math]::Round((Get-Item $finalBak).Length / 1MB, 2)
Write-Output "[$( (Get-Date).ToUniversalTime().ToString('o') )] Sage SQL backup succeeded: $finalBak ($sizeMb MB)"
