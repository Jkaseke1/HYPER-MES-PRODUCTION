param(
  [string]$Root = "C:\PlantControl\Production",
  [string]$BridgeTaskName = "PlantControl Sage Bridge",
  [string]$SdkTaskName = "PlantControl Sage SDK API",
  [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"
$baseUrl = "https://raw.githubusercontent.com/Jkaseke1/HYPER-MES-PRODUCTION/$Branch"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupDir = Join-Path $Root "backups\native-ibt-$stamp"
$cacheBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

$bridgeDir = Join-Path $Root "bridge"
$sdkDir = Join-Path $Root "sage-sdk-api\HyperMes.SageSdkApi"
$csproj = Join-Path $sdkDir "HyperMes.SageSdkApi.csproj"

$bridgeFile = Join-Path $bridgeDir "dispatchAuto.js"
$sdkReqFile = Join-Path $sdkDir "WarehouseTransferRequest.cs"
$sdkCtrlFile = Join-Path $sdkDir "WarehouseTransferController.cs"

if (-not (Test-Path $bridgeFile)) { throw "Bridge file not found: $bridgeFile" }
if (-not (Test-Path $sdkReqFile)) { throw "SDK file not found: $sdkReqFile" }
if (-not (Test-Path $sdkCtrlFile)) { throw "SDK file not found: $sdkCtrlFile" }
if (-not (Test-Path $csproj)) { throw "SDK csproj not found: $csproj" }

Write-Host "[1/6] Finding MSBuild and Node..."
$nodeExe = (Get-Command node -ErrorAction Stop).Source
$msbuild = @(
  "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
  "C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe",
  "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
  "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
  "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\MSBuild.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $msbuild) { throw "MSBuild.exe not found on this server." }
Write-Host "  -> MSBuild: $msbuild"

Write-Host "[2/6] Downloading updated files from GitHub ($Branch) to staging..."
$stageDir = Join-Path $env:TEMP "plantcontrol-native-ibt-$stamp"
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

$stageBridge = Join-Path $stageDir "dispatchAuto.js"
$stageReq = Join-Path $stageDir "WarehouseTransferRequest.cs"
$stageCtrl = Join-Path $stageDir "WarehouseTransferController.cs"

Invoke-WebRequest "$baseUrl/bridge/dispatchAuto.js?t=$cacheBust" -OutFile $stageBridge -UseBasicParsing
Invoke-WebRequest "$baseUrl/sage-sdk-api/HyperMes.SageSdkApi/WarehouseTransferRequest.cs?t=$cacheBust" -OutFile $stageReq -UseBasicParsing
Invoke-WebRequest "$baseUrl/sage-sdk-api/HyperMes.SageSdkApi/WarehouseTransferController.cs?t=$cacheBust" -OutFile $stageCtrl -UseBasicParsing

& $nodeExe --check $stageBridge
if ($LASTEXITCODE -ne 0) { throw "Syntax check failed for downloaded dispatchAuto.js" }
Write-Host "  -> Downloaded & syntax-checked dispatchAuto.js + 2 existing SDK files (0 .csproj changes)."

Write-Host "[3/6] Creating timestamped backup at $backupDir..."
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
Copy-Item $bridgeFile (Join-Path $backupDir "dispatchAuto.js") -Force
Copy-Item $sdkReqFile (Join-Path $backupDir "WarehouseTransferRequest.cs") -Force
Copy-Item $sdkCtrlFile (Join-Path $backupDir "WarehouseTransferController.cs") -Force

$rolledBack = $false
try {
  Write-Host "[4/6] Stopping Bridge & SDK tasks cleanly..."
  Stop-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
  Stop-ScheduledTask -TaskName $SdkTaskName -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3

  # Ensure HyperMes.SageSdkApi.exe releases file lock before MSBuild writes bin\
  Get-Process -Name "HyperMes.SageSdkApi" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  Write-Host "[5/6] Applying files and compiling existing server SDK project..."
  Copy-Item $stageBridge $bridgeFile -Force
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
  Copy-Item (Join-Path $backupDir "dispatchAuto.js") $bridgeFile -Force
  Copy-Item (Join-Path $backupDir "WarehouseTransferRequest.cs") $sdkReqFile -Force
  Copy-Item (Join-Path $backupDir "WarehouseTransferController.cs") $sdkCtrlFile -Force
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

  Get-ScheduledTask -TaskName $BridgeTaskName, $SdkTaskName | Select-Object TaskName, State | Format-Table -AutoSize
  try {
    $health = Invoke-RestMethod http://127.0.0.1:5090/api/v1/health -TimeoutSec 5
    $health | Format-List
  } catch {
    Write-Warning "Health check on :5090 returned: $($_.Exception.Message) (check task port if different)."
  }
  Write-Host "SUCCESS! Native Unprocessed Sage IBT (DEB -> Branch) is live. Backup saved at: $backupDir" -ForegroundColor Green
}
