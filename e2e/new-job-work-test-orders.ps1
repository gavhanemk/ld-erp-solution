# Makes a fresh set of Job Work test orders (A to G, plus poplin rolls H) on the local test database and prints their numbers.
# Run it whenever you want to start the tests again from the beginning. It refuses to run on any database but the
# local test one (lderp_demo), so it can never touch the live ERP. The test database must be running
# (start-job-work-test.ps1).
#
#   Right-click this file → Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File e2e\new-job-work-test-orders.ps1
#
# See docs/job-work-test-guide.md.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:DATABASE_URL = 'postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp'
$env:DIRECT_URL = $env:DATABASE_URL
Push-Location (Join-Path $root 'apps\api')
try {
  npx tsx ..\..\tools\seed-job-work-demo.ts
} finally {
  Pop-Location
}
Read-Host 'Write down the order numbers above, then press Enter to close'
