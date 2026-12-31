# Starts the local Job Work test copy of the ERP, each part in its own window:
#   the test database (port 5433), the test API (port 5101) and the test website (http://localhost:3301).
# Everything points at the local test database lderp_demo. Nothing here can reach the live ERP or its database.
#
#   Right-click this file → Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File e2e\start-job-work-test.ps1
#
# Close the three windows to stop it. See docs/job-work-test-guide.md.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$db = 'postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp'

# Sign-in keys for this run only, made fresh each time (sign in again after a restart).
function New-Key { -join ((1..64) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) }) }
$jwt = New-Key
$refresh = New-Key

Start-Process powershell -WorkingDirectory (Join-Path $root 'e2e') -ArgumentList '-NoExit', '-Command', "`$Host.UI.RawUI.WindowTitle = 'LD ERP test database (5433)'; npm run db:start"
Start-Sleep -Seconds 10

$api = @(
  "`$Host.UI.RawUI.WindowTitle = 'LD ERP test API (5101)'"
  "`$env:NODE_ENV = 'development'"
  "`$env:PORT = '5101'"
  "`$env:FRONTEND_URL = 'http://localhost:3301'"
  "`$env:DATABASE_URL = '$db'"
  "`$env:DIRECT_URL = '$db'"
  "`$env:JWT_SECRET = '$jwt'"
  "`$env:JWT_REFRESH_SECRET = '$refresh'"
  "`$env:JWT_EXPIRES_IN = '8h'"
  "`$env:JWT_REFRESH_EXPIRES_IN = '7d'"
  'pnpm --filter api dev'
) -join '; '
Start-Process powershell -WorkingDirectory $root -ArgumentList '-NoExit', '-Command', $api

$web = "`$Host.UI.RawUI.WindowTitle = 'LD ERP test website (3301)'; `$env:NEXT_PUBLIC_API_URL = 'http://localhost:5101/api'; pnpm --filter web exec next dev --port 3301"
Start-Process powershell -WorkingDirectory $root -ArgumentList '-NoExit', '-Command', $web

Write-Host 'Starting the test ERP. In about a minute, open http://localhost:3301 (the first page can take a minute more to load).'
