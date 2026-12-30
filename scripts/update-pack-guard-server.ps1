param(
  [string]$Root = "C:\PlantControl\Production",
  [string]$BridgeTaskName = "PlantControl Sage Bridge",
  [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"
$baseUrl = "https://raw.githubusercontent.com/Jkaseke1/HYPER-MES-PRODUCTION/$Branch"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupDir = Join-Path $Root "backups\pack-guard-$stamp"
$cacheBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

$targetFile = Join-Path $Root "bridge\goodsIssueAuto.js"
if (-not (Test-Path $targetFile)) { throw "File not found: $targetFile" }

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$stageFile = Join-Path $env:TEMP "goodsIssueAuto-$stamp.js"

Write-Host "[1/4] Downloading & syntax-checking bridge/goodsIssueAuto.js..."
Invoke-WebRequest "$baseUrl/bridge/goodsIssueAuto.js?t=$cacheBust" -OutFile $stageFile -UseBasicParsing
& $nodeExe --check $stageFile
if ($LASTEXITCODE -ne 0) { throw "Syntax check failed for goodsIssueAuto.js" }

Write-Host "[2/4] Backing up existing file to $backupDir..."
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
Copy-Item $targetFile (Join-Path $backupDir "goodsIssueAuto.js") -Force

Write-Host "[3/4] Restarting Bridge with pre-Sage pack-size guard (SDK untouched)..."
Stop-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Copy-Item $stageFile $targetFile -Force
Start-ScheduledTask -TaskName $BridgeTaskName
Start-Sleep -Seconds 2

Write-Host "[4/4] Verifying task state..."
Get-ScheduledTask -TaskName $BridgeTaskName, "PlantControl Sage SDK API" | Select-Object TaskName, State | Format-Table -AutoSize
Write-Host "SUCCESS! Pre-Sage SKU/Packaging pack-size guard is live. Backup at: $backupDir" -ForegroundColor Green
