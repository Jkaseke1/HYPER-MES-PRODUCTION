param(
  [string]$CommitRef = "main",
  [string]$SdkUrl = "http://127.0.0.1:5090",
  [switch]$SkipDeploy,
  [switch]$RunLiveTestQuote
)

$ErrorActionPreference = "Stop"

$prodRoot   = "C:\PlantControl\Production"
$sdkRoot    = Join-Path $prodRoot "sage-sdk-api"
$sdkProjDir = Join-Path $sdkRoot "HyperMes.SageSdkApi"
$csproj     = Join-Path $sdkProjDir "HyperMes.SageSdkApi.csproj"
$bridgeRoot = Join-Path $prodRoot "bridge"
$envFile    = Join-Path $bridgeRoot ".env"
$baseUrl    = "https://raw.githubusercontent.com/Jkaseke1/HYPER-MES-PRODUCTION/$CommitRef"
$stamp      = Get-Date -Format "yyyyMMdd-HHmmss"

if (-not $SkipDeploy) {
  Write-Host "[1/6] Finding MSBuild..."
  $msbuildCandidates = @(
    "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe",
    "C:\Program Files\Microsoft Visual Studio\2022\Professional\MSBuild\Current\Bin\MSBuild.exe"
  )
  $msbuild = $msbuildCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $msbuild) {
    $cmd = Get-Command msbuild -ErrorAction SilentlyContinue
    if ($cmd) { $msbuild = $cmd.Source }
  }
  if (-not $msbuild) { throw "MSBuild.exe not found." }
  Write-Host "  -> MSBuild: $msbuild"

  Write-Host "[2/6] Downloading updated SDK, Bridge & Launcher files ($CommitRef)..."
  $tmp = Join-Path $env:TEMP "hypermes-quote-sync-$stamp"
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

  $downloads = @(
    @{ Remote = "sage-sdk-api/HyperMes.SageSdkApi/CrmCustomerController.cs"; Local = (Join-Path $tmp "CrmCustomerController.cs") },
    @{ Remote = "sage-sdk-api/Start-SageSdkApi-Production.ps1";              Local = (Join-Path $tmp "Start-SageSdkApi-Production.ps1") },
    @{ Remote = "sage-sdk-api/Run-SageSdkApi-24x7.ps1";                      Local = (Join-Path $tmp "Run-SageSdkApi-24x7.ps1") },
    @{ Remote = "bridge/quotationSyncAuto.js";                               Local = (Join-Path $tmp "quotationSyncAuto.js") },
    @{ Remote = "bridge/bridgeWorker.js";                                    Local = (Join-Path $tmp "bridgeWorker.js") }
  )

  foreach ($d in $downloads) {
    Invoke-WebRequest "$baseUrl/$($d.Remote)?t=$t" -OutFile $d.Local -UseBasicParsing
  }
  Write-Host "  -> Downloaded $($downloads.Count) files (0 .csproj changes)."

  Write-Host "[3/6] Creating timestamped backup at $prodRoot\backups\quote-sync-$stamp..."
  $backup = Join-Path $prodRoot "backups\quote-sync-$stamp"
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Copy-Item (Join-Path $sdkProjDir "CrmCustomerController.cs")      (Join-Path $backup "CrmCustomerController.cs")      -Force
  Copy-Item (Join-Path $sdkRoot "Start-SageSdkApi-Production.ps1")  (Join-Path $backup "Start-SageSdkApi-Production.ps1") -Force
  Copy-Item (Join-Path $sdkRoot "Run-SageSdkApi-24x7.ps1")          (Join-Path $backup "Run-SageSdkApi-24x7.ps1")         -Force
  Copy-Item (Join-Path $bridgeRoot "bridgeWorker.js")               (Join-Path $backup "bridgeWorker.js")                 -Force
  Copy-Item $envFile                                                (Join-Path $backup "bridge.env")                      -Force
  if (Test-Path (Join-Path $bridgeRoot "quotationSyncAuto.js")) {
    Copy-Item (Join-Path $bridgeRoot "quotationSyncAuto.js") (Join-Path $backup "quotationSyncAuto.js") -Force
  }

  Write-Host "[4/6] Stopping SDK & Bridge tasks cleanly..."
  Stop-ScheduledTask -TaskName "PlantControl Sage Bridge"  -ErrorAction SilentlyContinue
  Stop-ScheduledTask -TaskName "PlantControl Sage SDK API" -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  Get-Process -Name "HyperMes.SageSdkApi" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  try {
    Write-Host "[5/6] Applying files, syntax-checking Bridge & compiling Release + Debug SDK..."
    Copy-Item (Join-Path $tmp "CrmCustomerController.cs")       (Join-Path $sdkProjDir "CrmCustomerController.cs")       -Force
    Copy-Item (Join-Path $tmp "Start-SageSdkApi-Production.ps1") (Join-Path $sdkRoot "Start-SageSdkApi-Production.ps1")  -Force
    Copy-Item (Join-Path $tmp "Run-SageSdkApi-24x7.ps1")         (Join-Path $sdkRoot "Run-SageSdkApi-24x7.ps1")          -Force
    Copy-Item (Join-Path $tmp "quotationSyncAuto.js")           (Join-Path $bridgeRoot "quotationSyncAuto.js")           -Force
    Copy-Item (Join-Path $tmp "bridgeWorker.js")                (Join-Path $bridgeRoot "bridgeWorker.js")                -Force

    node --check (Join-Path $bridgeRoot "quotationSyncAuto.js")
    if ($LASTEXITCODE -ne 0) { throw "Syntax error in quotationSyncAuto.js" }
    node --check (Join-Path $bridgeRoot "bridgeWorker.js")
    if ($LASTEXITCODE -ne 0) { throw "Syntax error in bridgeWorker.js" }

    & $msbuild $csproj /p:Configuration=Release /t:Build /v:minimal
    if ($LASTEXITCODE -ne 0) { throw "Release build failed with exit code $LASTEXITCODE." }

    & $msbuild $csproj /p:Configuration=Debug /t:Build /v:minimal
    if ($LASTEXITCODE -ne 0) { throw "Debug build failed with exit code $LASTEXITCODE." }

    # Append quotation_sync_to_sage to BRIDGE_ALLOWED_EVENT_TYPES without removing any existing entries
    $lines = Get-Content $envFile
    $updated = @($lines | ForEach-Object {
      if ($_ -match '^BRIDGE_ALLOWED_EVENT_TYPES=(.*)$') {
        $items = @($matches[1].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if ($items -notcontains 'quotation_sync_to_sage') { $items += 'quotation_sync_to_sage' }
        "BRIDGE_ALLOWED_EVENT_TYPES=" + ($items -join ',')
      } else { $_ }
    })
    [System.IO.File]::WriteAllLines($envFile, $updated, (New-Object System.Text.UTF8Encoding $false))
  }
  catch {
    Write-Warning "Deploy failed: $_ — restoring backup from $backup..."
    Copy-Item (Join-Path $backup "CrmCustomerController.cs")        (Join-Path $sdkProjDir "CrmCustomerController.cs")       -Force
    Copy-Item (Join-Path $backup "Start-SageSdkApi-Production.ps1") (Join-Path $sdkRoot "Start-SageSdkApi-Production.ps1")  -Force
    Copy-Item (Join-Path $backup "Run-SageSdkApi-24x7.ps1")         (Join-Path $sdkRoot "Run-SageSdkApi-24x7.ps1")          -Force
    Copy-Item (Join-Path $backup "bridgeWorker.js")                 (Join-Path $bridgeRoot "bridgeWorker.js")                -Force
    Copy-Item (Join-Path $backup "bridge.env")                      $envFile                                                 -Force
    Start-ScheduledTask -TaskName "PlantControl Sage SDK API" -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 4
    Start-ScheduledTask -TaskName "PlantControl Sage Bridge"  -ErrorAction SilentlyContinue
    throw
  }

  Write-Host "[6/6] Restarting SDK API & Bridge tasks and checking health..."
  Start-ScheduledTask -TaskName "PlantControl Sage SDK API"
  Start-Sleep -Seconds 5
  Start-ScheduledTask -TaskName "PlantControl Sage Bridge"
  Start-Sleep -Seconds 4
}

$health = Invoke-RestMethod -Method Get -Uri "$SdkUrl/api/v1/health"
Write-Host "`n=== SDK HEALTH CHECK ==="
$health | Format-List

$apiKey = [Environment]::GetEnvironmentVariable("HYPER_SAGE_API_KEY", "User")
if (-not $apiKey) { $apiKey = [Environment]::GetEnvironmentVariable("HYPER_SAGE_API_KEY", "Machine") }
$headers = @{ "X-Hyper-Api-Key" = $apiKey; "Content-Type" = "application/json" }

Write-Host "`n=== DRY-RUN 1: USD + VAT + CUSTOM SERVICE ITEM (ROLLED BACK, ZERO WRITES) ==="
$usdBody = @{
  quoteNumber  = "TEST-USD-ROLLBACK"
  accountCode  = "GRA0001"
  customerName = "DRY RUN TEST CUSTOMER"
  customerPhone = "0770000000"
  currency     = "USD"
  warehouseCode = "DEB"
  quoteDate    = (Get-Date).ToString("yyyy-MM-dd")
  validUntil   = (Get-Date).AddDays(7).ToString("yyyy-MM-dd")
  repName      = "System DryRun"
  notes        = "Automated rollback validation"
  confirmPost  = $false
  lines        = @(
    @{ itemCode = "BSC50";  description = "Broiler Starter Crumbls 50kg"; quantity = 2; unitPrice = 36.0; discountPct = 0; vatPct = 0;    isCustom = $false },
    @{ itemCode = "DOC";    description = "Day Old Broiler Chicks";       quantity = 100; unitPrice = 0.96; discountPct = 0; vatPct = 15.5; isCustom = $false },
    @{ itemCode = "CUSTOM"; description = "Custom Delivery Fee (Test)";   quantity = 1; unitPrice = 0;    discountPct = 0; vatPct = 0;    isCustom = $true }
  )
} | ConvertTo-Json -Depth 5

$usdResult = Invoke-RestMethod -Method Post -Uri "$SdkUrl/api/v1/crm/quotations/validate" -Headers $headers -Body $usdBody
$usdResult | ConvertTo-Json -Depth 5

Write-Host "`n=== DRY-RUN 2: ZWG FOREIGN CURRENCY QUOTE (ROLLED BACK, ZERO WRITES) ==="
$zwgBody = @{
  quoteNumber  = "TEST-ZWG-ROLLBACK"
  accountCode  = "GRA0001"
  customerName = "DRY RUN ZWG CUSTOMER"
  currency     = "ZWG"
  exchangeRate = 1
  warehouseCode = "DEB"
  quoteDate    = (Get-Date).ToString("yyyy-MM-dd")
  validUntil   = (Get-Date).AddDays(7).ToString("yyyy-MM-dd")
  confirmPost  = $false
  lines        = @(
    @{ itemCode = "BFP50"; description = "Broiler Finisher Pellets 50kg"; quantity = 1; unitPrice = 1000; discountPct = 0; vatPct = 0; isCustom = $false }
  )
} | ConvertTo-Json -Depth 5

try {
  $zwgResult = Invoke-RestMethod -Method Post -Uri "$SdkUrl/api/v1/crm/quotations/validate" -Headers $headers -Body $zwgBody
  $zwgResult | ConvertTo-Json -Depth 5
} catch {
  Write-Warning "ZWG dry-run check returned: $($_.Exception.Message)"
  if ($_.ErrorDetails.Message) { Write-Warning $_.ErrorDetails.Message }
}

Write-Host "`n=== BRIDGE EVENT SCOPE ==="
Select-String -Path (Join-Path $bridgeRoot "bridge-worker.log") -Pattern "Event scope:" | Select-Object -Last 1
