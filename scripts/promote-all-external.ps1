param(
  [int]$Limit = 20,
  [string]$BaseUrl = "http://localhost:3000",
  [string]$CronSecret = $env:CRON_SECRET,
  # promote-live-markets signs transactions, so it takes CRON_SIGNING_SECRET (rebuild Phase 1). index-v2 is read-only.
  [string]$CronSigningSecret = $env:CRON_SIGNING_SECRET
)

$ErrorActionPreference = "Stop"

function Invoke-ArcSignalCron {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$Signing
  )

  $secret = if ($Signing) { $CronSigningSecret } else { $CronSecret }
  $name = if ($Signing) { "CRON_SIGNING_SECRET" } else { "CRON_SECRET" }
  if (-not $secret) {
    throw "$name is not set. Pass -$(if ($Signing) { 'CronSigningSecret' } else { 'CronSecret' }) or set `$env:$name."
  }

  $url = "$BaseUrl$Path"
  Write-Host "\n> POST $url" -ForegroundColor Cyan
  $response = & curl.exe -sS -X POST $url -H "Authorization: Bearer $secret"
  if ($LASTEXITCODE -ne 0) {
    throw "curl failed for $url"
  }
  Write-Host $response
  return $response
}

$categories = @("politics", "technology", "economics")

Write-Host "Promoting external markets into ArcSignal V2" -ForegroundColor Magenta
Write-Host "BaseUrl: $BaseUrl"
Write-Host "Limit per category: $Limit"

foreach ($category in $categories) {
  Invoke-ArcSignalCron -Signing -Path "/api/cron/promote-live-markets?category=$category&limit=$Limit" | Out-Null
  Invoke-ArcSignalCron -Path "/api/cron/index-v2" | Out-Null
}

Write-Host "\nFinal V2 index pass" -ForegroundColor Cyan
Invoke-ArcSignalCron -Path "/api/cron/index-v2" | Out-Null

Write-Host "\nDone. Refresh $BaseUrl/markets" -ForegroundColor Green
