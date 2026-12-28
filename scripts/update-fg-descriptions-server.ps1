# Safe Production Server Updater: Finished-Good Pack-Size Descriptions (Bridge + C# Sage SDK)
# - Never touches .env, Sage SQL settings, or vendor Pastel.Evolution DLLs.
# - Refuses to stop services if any sync_log event is pending or processing.
# - Backs up every replaced file into C:\PlantControl\Production\backups\fg-descriptions-<timestamp>\
# - Automatically rolls back on syntax/build failure.
#
# Usage on the Sage Windows Server (run in Administrator PowerShell AFTER pushing from macOS):
#   powershell -ExecutionPolicy Bypass -File .\update-fg-descriptions-server.ps1 -SourceCommit <COMMIT_HASH>
#   (or omit -SourceCommit to pull from 'main' branch)

param(
  [string]$SourceCommit = 'main',
  [string]$ProductionRoot = 'C:\PlantControl\Production',
  [string]$BridgeTaskName = 'PlantControl Sage Bridge',
  [string]$SdkTaskName = '',
  [string]$SdkHealthUrl = 'http://127.0.0.1:5090/api/v1/health',
  [switch]$SkipSdk
)

$ErrorActionPreference = 'Stop'

$bridgeDir = Join-Path $ProductionRoot 'bridge'
$sdkRoot = Join-Path $ProductionRoot 'sage-sdk-api'
$sdkProjDir = Join-Path $sdkRoot 'HyperMes.SageSdkApi'
$sdkCsproj = Join-Path $sdkProjDir 'HyperMes.SageSdkApi.csproj'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = Join-Path $env:TEMP "fg-desc-update-$stamp"
$backup = Join-Path $ProductionRoot "backups\fg-descriptions-$stamp"
$rawBase = "https://raw.githubusercontent.com/Jkaseke1/HYPER-MES-PRODUCTION/$SourceCommit"

if (-not (Test-Path -LiteralPath $bridgeDir)) {
  throw "Bridge folder not found: $bridgeDir. Pass -ProductionRoot with your actual PlantControl Production path."
}

# 1. Verify Supabase sync_log queue is idle before touching anything
$envFile = Join-Path $bridgeDir '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  throw "Bridge .env not found at $envFile"
}
$settings = @{}
foreach ($line in Get-Content -LiteralPath $envFile) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
    $settings[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
  }
}
$url = if ($settings['SUPABASE_URL']) { $settings['SUPABASE_URL'] } else { $settings['VITE_SUPABASE_URL'] }
$key = if ($settings['SUPABASE_SERVICE_KEY']) { $settings['SUPABASE_SERVICE_KEY'] } else { $settings['SUPABASE_SERVICE_ROLE_KEY'] }
if (-not $url -or -not $key) { throw 'Bridge Supabase configuration is missing in .env.' }

$headers = @{ apikey = $key }
if (-not $key.StartsWith('sb_secret_')) { $headers['Authorization'] = "Bearer $key" }
$userAgent = 'PlantControl-Server-Installer/1.0'

Write-Host '[1/6] Checking sync_log queue is idle...'
$active = Invoke-RestMethod -Uri "$($url.TrimEnd('/'))/rest/v1/sync_log?status=in.(pending,processing)&select=id,event_type,status&limit=5" -Headers $headers -UserAgent $userAgent
if (@($active).Count -gt 0) {
  $active | Select-Object id, event_type, status | Format-Table | Out-Host
  throw 'A Sage event is currently queued or processing. Wait a moment for an idle queue and rerun. No files were changed.'
}

# 2. Discover Scheduled Tasks
$bridgeTask = Get-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
if (-not $bridgeTask) {
  throw "Scheduled task '$BridgeTaskName' not found. Run Get-ScheduledTask | Where-Object TaskName -like '*Plant*' to check its name and pass -BridgeTaskName."
}
if ($bridgeTask.State -eq 'Disabled') {
  throw "Bridge task '$BridgeTaskName' is Disabled. Investigate before deploying."
}

$sdkTask = $null
if (-not $SkipSdk) {
  if (-not (Test-Path -LiteralPath $sdkCsproj)) {
    throw "Sage SDK project not found at $sdkCsproj. Pass -ProductionRoot or use -SkipSdk to update only the Bridge."
  }
  if ($SdkTaskName) {
    $sdkTask = Get-ScheduledTask -TaskName $SdkTaskName -ErrorAction Stop
  } else {
    $sdkTask = Get-ScheduledTask | Where-Object { $_.TaskName -match 'Sage.*SDK|SdkApi|Sage.*API' } | Select-Object -First 1
  }
  $msbuild = @(
    'C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe',
    'C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe',
    'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe',
    'C:\Program Files\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe'
  ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $msbuild) {
    throw 'Visual Studio MSBuild.exe was not found on this server. Check sage-sdk-api\Build-SageSdkApi.ps1 for your MSBuild path.'
  }
}

# 3. Stage & validate files from GitHub
$bridgeFiles = @(
  'lib\finishedGoodDescription.js',
  'lib\nativeManufacturing.js',
  'batchCompleteAuto.js'
)
$sdkCandidateFiles = @(
  'NativeManufacturingService.cs',
  'FinishedGoodsReceiptController.cs',
  'ManufacturingProcessController.cs'
)

New-Item -ItemType Directory -Force -Path "$stage\bridge\lib", "$stage\sdk", "$backup\bridge\lib", "$backup\sdk" | Out-Null

Write-Host "[2/6] Downloading and syntax-checking Bridge files from $SourceCommit..."
foreach ($rel in $bridgeFiles) {
  $urlPath = $rel.Replace('\', '/')
  $staged = Join-Path "$stage\bridge" $rel
  Invoke-WebRequest -Uri "$rawBase/bridge/$urlPath" -OutFile $staged -UseBasicParsing
  & node --check $staged
  if ($LASTEXITCODE -ne 0) { throw "Node syntax check failed for bridge/$urlPath" }

  $existing = Join-Path $bridgeDir $rel
  if (Test-Path -LiteralPath $existing) {
    Copy-Item -LiteralPath $existing -Destination (Join-Path "$backup\bridge" $rel) -Force
  }
}

$sdkFilesToUpdate = @()
if (-not $SkipSdk) {
  Write-Host "[3/6] Downloading matching C# Sage SDK files from $SourceCommit..."
  $existingCsprojText = Get-Content -LiteralPath $sdkCsproj -Raw
  Copy-Item -LiteralPath $sdkCsproj -Destination (Join-Path "$backup\sdk" 'HyperMes.SageSdkApi.csproj') -Force

  # Always stage the shared helper
  Invoke-WebRequest -Uri "$rawBase/sage-sdk-api/HyperMes.SageSdkApi/FinishedGoodDescriptionHelper.cs" -OutFile (Join-Path "$stage\sdk" 'FinishedGoodDescriptionHelper.cs') -UseBasicParsing
  $sdkFilesToUpdate += 'FinishedGoodDescriptionHelper.cs'

  # Only update controller/service files that already exist in this server's csproj
  foreach ($rel in $sdkCandidateFiles) {
    $existing = Join-Path $sdkProjDir $rel
    if ($existingCsprojText -match [regex]::Escape($rel) -and (Test-Path -LiteralPath $existing)) {
      Invoke-WebRequest -Uri "$rawBase/sage-sdk-api/HyperMes.SageSdkApi/$rel" -OutFile (Join-Path "$stage\sdk" $rel) -UseBasicParsing
      Copy-Item -LiteralPath $existing -Destination (Join-Path "$backup\sdk" $rel) -Force
      $sdkFilesToUpdate += $rel
    } else {
      Write-Host "  -> Skipping $rel (not part of this server's current csproj)"
    }
  }
}

# 4. Stop Bridge (+ SDK if enabled), apply updates, rebuild SDK, restart
$bridgeDisabled = $false
$sdkDisabled = $false
$bridgeReplaced = $false
$sdkReplaced = $false

try {
  Write-Host '[4/6] Pausing Bridge task and re-checking sync_log...'
  Disable-ScheduledTask -TaskName $BridgeTaskName | Out-Null
  $bridgeDisabled = $true

  $activeAgain = Invoke-RestMethod -Uri "$($url.TrimEnd('/'))/rest/v1/sync_log?status=in.(pending,processing)&select=id,event_type,status&limit=5" -Headers $headers -UserAgent $userAgent
  if (@($activeAgain).Count -gt 0) {
    throw 'A Sage event started while staging. Aborting without changes.'
  }

  Stop-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  $remainingNode = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'bridgeWorker\.js' })
  if ($remainingNode.Count -gt 0) {
    throw 'bridgeWorker.js is still running. Aborting so an in-flight posting is never interrupted.'
  }

  foreach ($rel in $bridgeFiles) {
    Copy-Item -LiteralPath (Join-Path "$stage\bridge" $rel) -Destination (Join-Path $bridgeDir $rel) -Force
  }
  $bridgeReplaced = $true
  Write-Host '  -> Bridge files updated.'

  if (-not $SkipSdk) {
    Write-Host '[5/6] Stopping Sage SDK API, applying C# updates, and compiling...'
    if ($sdkTask) {
      Disable-ScheduledTask -TaskName $sdkTask.TaskName | Out-Null
      $sdkDisabled = $true
      Stop-ScheduledTask -TaskName $sdkTask.TaskName -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
    $sdkProcs = @(Get-CimInstance Win32_Process -Filter "Name='HyperMes.SageSdkApi.exe'")
    foreach ($p in $sdkProcs) {
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 2

    foreach ($rel in $sdkFilesToUpdate) {
      Copy-Item -LiteralPath (Join-Path "$stage\sdk" $rel) -Destination (Join-Path $sdkProjDir $rel) -Force
    }
    # Preserve the server's existing csproj and only register FinishedGoodDescriptionHelper.cs if missing
    $csprojNow = Get-Content -LiteralPath $sdkCsproj -Raw
    if ($csprojNow -notmatch 'FinishedGoodDescriptionHelper\.cs') {
      $patchedCsproj = $csprojNow -replace '(<Compile Include="FinishedGoodsReceiptController\.cs"\s*/>)', "<Compile Include=`"FinishedGoodDescriptionHelper.cs`" />`r`n    `$1"
      if ($patchedCsproj -eq $csprojNow) {
        $patchedCsproj = $csprojNow -replace '(<Compile Include="Program\.cs"\s*/>)', "<Compile Include=`"FinishedGoodDescriptionHelper.cs`" />`r`n    `$1"
      }
      Set-Content -LiteralPath $sdkCsproj -Value $patchedCsproj -Encoding UTF8 -NoNewline
    }
    $sdkReplaced = $true

    & $msbuild $sdkCsproj /p:Configuration=Debug /p:Platform=AnyCPU /m /v:minimal
    if ($LASTEXITCODE -ne 0) {
      throw "MSBuild failed with exit code $LASTEXITCODE. Rolling back C# SDK files."
    }
    Write-Host '  -> C# Sage SDK compiled cleanly.'
  }

  Write-Host '[6/6] Restarting services and verifying health...'
  if ($sdkTask -and $sdkDisabled) {
    Enable-ScheduledTask -TaskName $sdkTask.TaskName | Out-Null
    $sdkDisabled = $false
    Start-ScheduledTask -TaskName $sdkTask.TaskName
    Start-Sleep -Seconds 5
  } elseif (-not $SkipSdk) {
    Write-Warning 'No SDK Scheduled Task was auto-detected. Start your Production SDK launcher manually (e.g. Start-SageSdkApi-Production.ps1 with your normal switches).'
  }

  Enable-ScheduledTask -TaskName $BridgeTaskName | Out-Null
  $bridgeDisabled = $false
  Start-ScheduledTask -TaskName $BridgeTaskName
  Start-Sleep -Seconds 4

  Get-ScheduledTask -TaskName $BridgeTaskName | Select-Object TaskName, State | Format-Table | Out-Host
  if ($sdkTask) {
    Get-ScheduledTask -TaskName $sdkTask.TaskName | Select-Object TaskName, State | Format-Table | Out-Host
  }
  if (-not $SkipSdk) {
    try {
      $health = Invoke-RestMethod -Uri $SdkHealthUrl -TimeoutSec 10
      Write-Host "SDK Health OK: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green
    } catch {
      Write-Warning "Could not reach $SdkHealthUrl yet (it may take a few seconds to warm up): $($_.Exception.Message)"
    }
  }
  Write-Host "SUCCESS! Backup saved at: $backup" -ForegroundColor Green
} catch {
  Write-Warning "Update failed: $($_.Exception.Message) — restoring backups..."
  if ($bridgeReplaced) {
    foreach ($rel in $bridgeFiles) {
      $bak = Join-Path "$backup\bridge" $rel
      if (Test-Path -LiteralPath $bak) { Copy-Item -LiteralPath $bak -Destination (Join-Path $bridgeDir $rel) -Force }
    }
  }
  if ($sdkReplaced) {
    $bakCsproj = Join-Path "$backup\sdk" 'HyperMes.SageSdkApi.csproj'
    if (Test-Path -LiteralPath $bakCsproj) { Copy-Item -LiteralPath $bakCsproj -Destination $sdkCsproj -Force }
    foreach ($rel in $sdkFilesToUpdate) {
      $bak = Join-Path "$backup\sdk" $rel
      if (Test-Path -LiteralPath $bak) {
        Copy-Item -LiteralPath $bak -Destination (Join-Path $sdkProjDir $rel) -Force
      } elseif ($rel -eq 'FinishedGoodDescriptionHelper.cs') {
        Remove-Item -LiteralPath (Join-Path $sdkProjDir $rel) -Force -ErrorAction SilentlyContinue
      }
    }
    if ($msbuild) {
      & $msbuild $sdkCsproj /p:Configuration=Debug /p:Platform=AnyCPU /m /v:minimal | Out-Null
    }
  }
  if ($sdkTask -and $sdkDisabled) {
    Enable-ScheduledTask -TaskName $sdkTask.TaskName | Out-Null
    Start-ScheduledTask -TaskName $sdkTask.TaskName -ErrorAction SilentlyContinue
  }
  if ($bridgeDisabled) {
    Enable-ScheduledTask -TaskName $BridgeTaskName | Out-Null
    Start-ScheduledTask -TaskName $BridgeTaskName -ErrorAction SilentlyContinue
  }
  throw
}
