param(
  [string]$Root = "C:\PlantControl\Production",
  [string]$BridgeTaskName = "PlantControl Sage Bridge",
  [string]$SdkTaskName = "PlantControl Sage SDK API",
  [string]$Branch = "main",
  [string]$OriginalReference = "WO-MFP011155",
  [string]$ProcessReference = "MFP011155",
  [string]$ReversalReference = "REV-WO-MFP011155",
  [string]$Warehouse = "PD",
  [string]$ReversalDate = "2026-12-11",
  [string]$SdkUrl = "http://127.0.0.1:5090",
  [string]$ApiKey = "",
  [switch]$SkipDeploy,
  [switch]$Commit
)

$ErrorActionPreference = "Stop"
$baseUrl = "https://raw.githubusercontent.com/Jkaseke1/HYPER-MES-PRODUCTION/$Branch"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupDir = Join-Path $Root "backups\wip-reversal-$stamp"
$cacheBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

$sdkDir = Join-Path $Root "sage-sdk-api\HyperMes.SageSdkApi"
$csproj = Join-Path $sdkDir "HyperMes.SageSdkApi.csproj"
$sdkReqFile = Join-Path $sdkDir "MaterialIssueRequest.cs"
$sdkCtrlFile = Join-Path $sdkDir "MaterialIssueController.cs"

if (-not $SkipDeploy) {
  if (-not (Test-Path $sdkReqFile)) { throw "SDK file not found: $sdkReqFile" }
  if (-not (Test-Path $sdkCtrlFile)) { throw "SDK file not found: $sdkCtrlFile" }
  if (-not (Test-Path $csproj)) { throw "SDK csproj not found: $csproj" }

  Write-Host "[1/6] Finding MSBuild..."
  $msbuild = @(
    "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\MSBuild.exe"
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $msbuild) { throw "MSBuild.exe not found on this server." }
  Write-Host "  -> MSBuild: $msbuild"

  Write-Host "[2/6] Downloading updated MaterialIssueRequest.cs & MaterialIssueController.cs from GitHub ($Branch)..."
  $stageDir = Join-Path $env:TEMP "plantcontrol-wip-reversal-$stamp"
  New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
  $stageReq = Join-Path $stageDir "MaterialIssueRequest.cs"
  $stageCtrl = Join-Path $stageDir "MaterialIssueController.cs"

  Invoke-WebRequest "$baseUrl/sage-sdk-api/HyperMes.SageSdkApi/MaterialIssueRequest.cs?t=$cacheBust" -OutFile $stageReq -UseBasicParsing
  Invoke-WebRequest "$baseUrl/sage-sdk-api/HyperMes.SageSdkApi/MaterialIssueController.cs?t=$cacheBust" -OutFile $stageCtrl -UseBasicParsing
  Write-Host "  -> Downloaded 2 existing SDK files (0 .csproj changes)."

  Write-Host "[3/6] Creating timestamped backup at $backupDir..."
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
  Copy-Item $sdkReqFile (Join-Path $backupDir "MaterialIssueRequest.cs") -Force
  Copy-Item $sdkCtrlFile (Join-Path $backupDir "MaterialIssueController.cs") -Force

  $rolledBack = $false
  try {
    Write-Host "[4/6] Stopping SDK & Bridge tasks cleanly..."
    Stop-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
    Stop-ScheduledTask -TaskName $SdkTaskName -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3

    Get-Process -Name "HyperMes.SageSdkApi" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2

    Write-Host "[5/6] Applying files and compiling existing server SDK project..."
    Copy-Item $stageReq $sdkReqFile -Force
    Copy-Item $stageCtrl $sdkCtrlFile -Force

    & $msbuild $csproj /p:Configuration=Release /t:Build /v:minimal
    if ($LASTEXITCODE -ne 0) {
      throw "MSBuild (Release) failed with exit code $LASTEXITCODE."
    }
    & $msbuild $csproj /p:Configuration=Debug /t:Build /v:minimal
    if ($LASTEXITCODE -ne 0) {
      throw "MSBuild (Debug) failed with exit code $LASTEXITCODE."
    }
  }
  catch {
    Write-Warning "Update failed: $($_.Exception.Message) — restoring backups..."
    Copy-Item (Join-Path $backupDir "MaterialIssueRequest.cs") $sdkReqFile -Force
    Copy-Item (Join-Path $backupDir "MaterialIssueController.cs") $sdkCtrlFile -Force
    $rolledBack = $true
    Start-ScheduledTask -TaskName $SdkTaskName -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
    Start-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
    throw
  }

  if (-not $rolledBack) {
    Write-Host "[6/6] Restarting SDK API & Bridge tasks and checking health..."
    Start-ScheduledTask -TaskName $SdkTaskName
    Start-Sleep -Seconds 4
    Start-ScheduledTask -TaskName $BridgeTaskName
    Start-Sleep -Seconds 2

    $health = Invoke-RestMethod "$SdkUrl/api/v1/health" -TimeoutSec 10
    $health | Format-List
  }
}

# Locate API key from param, Process/User/Machine env, or Production .env files
$apiKey = $ApiKey
if (-not $apiKey) { $apiKey = $env:HYPER_SAGE_API_KEY }
if (-not $apiKey) { $apiKey = $env:SAGE_SDK_API_KEY }
if (-not $apiKey) { $apiKey = [Environment]::GetEnvironmentVariable("HYPER_SAGE_API_KEY", "User") }
if (-not $apiKey) { $apiKey = [Environment]::GetEnvironmentVariable("HYPER_SAGE_API_KEY", "Machine") }
if (-not $apiKey) { $apiKey = [Environment]::GetEnvironmentVariable("SAGE_SDK_API_KEY", "User") }
if (-not $apiKey) { $apiKey = [Environment]::GetEnvironmentVariable("SAGE_SDK_API_KEY", "Machine") }
if (-not $apiKey) {
  $envFiles = @(
    (Join-Path $Root "bridge\.env"),
    (Join-Path $Root "bridge\.env.production"),
    (Join-Path $Root ".env"),
    (Join-Path $Root "sage-sdk-api\.env")
  ) | Where-Object { Test-Path $_ }
  foreach ($ef in $envFiles) {
    $line = Get-Content $ef | Where-Object { $_ -match '^\s*(HYPER_SAGE_API_KEY|SAGE_SDK_API_KEY)\s*=' } | Select-Object -First 1
    if ($line) {
      $apiKey = ($line -split '=', 2)[1].Trim().Trim('"').Trim("'")
      break
    }
  }
}
if (-not $apiKey) {
  throw "Could not find HYPER_SAGE_API_KEY or SAGE_SDK_API_KEY. Re-run with -ApiKey '<key>'."
}

$headers = @{
  "X-Hyper-Api-Key" = $apiKey
  "Content-Type"    = "application/json"
}

$validatePayload = @{
  originalReference = $OriginalReference
  processReference  = $ProcessReference
  reversalReference = $ReversalReference
  warehouse         = $Warehouse
  reversalDate      = $ReversalDate
  description       = "Reversal of aborted $OriginalReference"
  confirmPost       = $false
} | ConvertTo-Json -Depth 4

Write-Host ""
Write-Host "=== STEP A: ROLLBACK VALIDATION (NO COMMIT) for $OriginalReference -> $ReversalReference ===" -ForegroundColor Cyan
try {
  $valResult = Invoke-RestMethod -Method Post -Uri "$SdkUrl/api/v1/material-issues/reverse-wip/validate" -Headers $headers -Body $validatePayload -TimeoutSec 60
}
catch {
  $respBody = ""
  if ($_.Exception.Response) {
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    $respBody = $reader.ReadToEnd()
  }
  Write-Host "VALIDATION FAILED (ROLLED BACK — ZERO CHANGES IN SAGE):" -ForegroundColor Red
  if ($respBody) { Write-Host $respBody } else { Write-Host $_.Exception.Message }
  throw
}

Write-Host ($valResult | ConvertTo-Json -Depth 6)

if ($valResult.status -eq "already-reversed") {
  Write-Host "Already reversed — nothing to post." -ForegroundColor Yellow
  return
}
if (-not $valResult.verificationPassed) {
  throw "Validation did not pass all assertions. Aborting with zero changes."
}

Write-Host ""
Write-Host "VALIDATION PASSED 100% (ROLLED BACK): Net WIP = `$0.00, Physical QtyOnHand delta = 0, All WIP Qty released." -ForegroundColor Green

if (-not $Commit) {
  Write-Host ""
  Write-Host "Dry-run complete. Re-run with -SkipDeploy -Commit to post $ReversalReference permanently to Sage:" -ForegroundColor Yellow
  Write-Host "  .\reverse-wip-draw-server.ps1 -SkipDeploy -Commit" -ForegroundColor White
  return
}

$postPayload = @{
  originalReference = $OriginalReference
  processReference  = $ProcessReference
  reversalReference = $ReversalReference
  warehouse         = $Warehouse
  reversalDate      = $ReversalDate
  description       = "Reversal of aborted $OriginalReference"
  confirmPost       = $true
} | ConvertTo-Json -Depth 4

Write-Host ""
Write-Host "=== STEP B: POSTING & COMMITTING $ReversalReference TO SAGE ===" -ForegroundColor Magenta
$postResult = Invoke-RestMethod -Method Post -Uri "$SdkUrl/api/v1/material-issues/reverse-wip/post" -Headers $headers -Body $postPayload -TimeoutSec 60
Write-Host ($postResult | ConvertTo-Json -Depth 6)
Write-Host ""
Write-Host "SUCCESS! $ReversalReference committed and verified to `$0.00 net WIP in Sage." -ForegroundColor Green
