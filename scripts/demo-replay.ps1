<#
 SIMULATED demo of the model-output path, for Windows PowerShell (5.1 or 7). Same steps as scripts/demo-replay.sh:
   prediction tables (no points) -> adapter (smoothing, abstain, merged, companion) -> web intake -> alerts.
 Every table is generated, none comes from a participant. It uses a throw-away database in your temp folder.

 Needs: Node 22 (node, npm), Python 3.13 with numpy ("python -m pip install numpy"), and web\ and frontend\ installed (npm ci).
 Run from the repository root:
   powershell -ExecutionPolicy Bypass -File scripts\demo-replay.ps1            run the six scenarios and check each result
   powershell -ExecutionPolicy Bypass -File scripts\demo-replay.ps1 -Open      then also start the new UI and open the browser
 With -Open the script keeps the web system and the UI running until you press Enter.
#>
param([switch]$Open, [int]$Port = 3100, [int]$UiPort = 5175)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Base = "http://127.0.0.1:$Port"
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("mac-demo-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$procs = @()

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Stop-Tree($p) { if ($p -and -not $p.HasExited) { & taskkill /PID $p.Id /T /F 2>&1 | Out-Null } }
function Up($url) {
  try { Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3 | Out-Null; return $true }
  catch { return [bool]$_.Exception.Response }   # any HTTP answer (even 401) means the server is up
}
function Run($file, [string[]]$arguments, $dir) {
  Push-Location $dir
  try { & $file @arguments; if ($LASTEXITCODE -ne 0) { throw "$file $($arguments -join ' ') failed (exit code $LASTEXITCODE)" } }
  finally { Pop-Location }
}

# Python: "python" or the "py" launcher, whichever exists
$py = if (Get-Command python -ErrorAction SilentlyContinue) { "python" } elseif (Get-Command py -ErrorAction SilentlyContinue) { "py" } else { throw "Python was not found. Install Python 3.13 and tick 'Add to PATH'." }
& $py -c "import numpy" 2>$null
if ($LASTEXITCODE -ne 0) { throw "numpy is missing. Run:  $py -m pip install numpy" }
if (-not (Test-Path (Join-Path $Root "web\node_modules"))) { throw "web\node_modules is missing. Run npm ci in web\." }
if ($Open -and -not (Test-Path (Join-Path $Root "frontend\node_modules"))) { throw "frontend\node_modules is missing. Run npm ci in frontend\." }
if (Up "$Base/api/system/status") { throw "Port $Port is already in use. Stop that server or pass -Port 3200." }

# Prisma wants forward slashes in a Windows file: URL
$db = ($Work -replace "\\", "/") + "/demo.db"
$env:DATABASE_URL = "file:$db"
$env:INTAKE_API_KEY = "demo-intake-key"
$env:AUTH_SECRET = "demo-secret-demo-secret-demo-secret-1"
$env:WEB_URL = $Base
$env:SPOOL_DIR = Join-Path $Work "spool"
$env:PYTHONPATH = "."

$rc = 1
try {
  Step "1. Empty database with the demo accounts"
  # npx.cmd, not npx: PowerShell's execution policy can block the npx.ps1 shim
  # the generated database client must match the schema, or the server answers 500 after a pull that added tables
  Run "npx.cmd" @("prisma", "generate") (Join-Path $Root "web") | Out-Null
  Run "npx.cmd" @("prisma", "migrate", "deploy") (Join-Path $Root "web") | Out-Null
  Run "npx.cmd" @("prisma", "db", "seed") (Join-Path $Root "web") | Out-Null

  Step "2. Start the web system on port $Port (this takes a few seconds)"
  $web = Start-Process -FilePath "node" -ArgumentList @("node_modules\next\dist\bin\next", "dev", "-p", "$Port") `
    -WorkingDirectory (Join-Path $Root "web") -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $Work "web.log") -RedirectStandardError (Join-Path $Work "web.err.log")
  $procs += $web
  $ready = $false
  for ($i = 0; $i -lt 90 -and -not $ready; $i++) { if ($web.HasExited) { break }; $ready = Up "$Base/api/system/status"; if (-not $ready) { Start-Sleep -Seconds 1 } }
  if (-not $ready) { Get-Content (Join-Path $Work "web.err.log") -Tail 20 -ErrorAction SilentlyContinue; throw "The web system did not start. Logs are in $Work" }

  Step "3. Create the simulated patients (each scenario has its own, so none disturbs another)"
  Run $py @((Join-Path $Root "scripts\replay_check.py"), "setup", $Base) $Root

  Step "4. Replay the six SIMULATED scenarios through the adapter into the web system"
  $scenarios = Get-ChildItem (Join-Path $Root "ml\pipeline\scenarios") -Filter *.json | Sort-Object Name | ForEach-Object { "scenarios/" + $_.Name }
  Run $py (@("-m", "mobility_pipeline", "replay") + $scenarios) (Join-Path $Root "ml\pipeline")

  Step "5. What the web system holds, against what each scenario expects"
  & $py (Join-Path $Root "scripts\replay_check.py") verify $Base
  $rc = $LASTEXITCODE

  if ($Open) {
    Step "6. Start the new UI against this web system"
    $env:VITE_API = "live"
    $env:API_TARGET = $Base
    $ui = Start-Process -FilePath "node" -ArgumentList @("node_modules\vite\bin\vite.js", "--port", "$UiPort", "--strictPort") `
      -WorkingDirectory (Join-Path $Root "frontend") -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $Work "ui.log") -RedirectStandardError (Join-Path $Work "ui.err.log")
    $procs += $ui
    for ($i = 0; $i -lt 30 -and -not (Up "http://127.0.0.1:$UiPort/login"); $i++) { Start-Sleep -Seconds 1 }
    Start-Process "http://127.0.0.1:$UiPort/login"
    Write-Host ""
    Write-Host "UI: http://127.0.0.1:$UiPort/login   sign in as nurse@example.test / demo-password-1 (fake demo account)" -ForegroundColor Green
    Write-Host "Look for the SIMULATED DATA notice, the Warnings of P-SIM-4 and P-SIM-8, and 2 items in the review queue."
    Read-Host "Press Enter to stop everything"
  }
}
finally {
  foreach ($p in $procs) { Stop-Tree $p }
  Start-Sleep -Seconds 1
  Remove-Item -Recurse -Force $Work -ErrorAction SilentlyContinue
}
exit $rc
