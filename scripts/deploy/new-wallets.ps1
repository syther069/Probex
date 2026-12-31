# Makes the new wallets of the mainnet exchange on this computer. Each key goes straight into an encrypted file in Foundry's
# keystore folder and is never shown. You choose one password and type it here; nobody else sees it.
#   powershell -ExecutionPolicy Bypass -File scripts/deploy/new-wallets.ps1
# Without the files and the password the wallets are lost for good, so keep a copy of both, in two different places.
param([string[]]$Names = @('probex-deployer', 'probex-proposer', 'probex-pauser', 'probex-operator'), [string]$Folder = "$HOME\.foundry\keystores")
$ErrorActionPreference = 'Stop'
if (-not (Get-Command cast -ErrorAction SilentlyContinue)) { Write-Host 'STOP: Foundry (cast) is not installed'; exit 1 }
foreach ($name in $Names) { if (Test-Path "$Folder\$name") { Write-Host "STOP: there is a wallet named $name already. Nothing was changed"; exit 1 } }
New-Item -ItemType Directory -Force $Folder | Out-Null
function Read-Secret([string]$text) {
  $hidden = Read-Host $text -AsSecureString
  $memory = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($hidden)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($memory) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($memory) }
}
Write-Host 'Choose a password of at least 12 characters for the new wallets. Write it down on paper first.'
$password = Read-Secret 'Password'
if ($password.Length -lt 12) { Write-Host 'STOP: that is shorter than 12 characters. Nothing was made'; exit 1 }
if ($password -cne (Read-Secret 'The same again')) { Write-Host 'STOP: the two are different. Nothing was made'; exit 1 }
$note = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
try {
  $env:CAST_PASSWORD = $password
  [IO.File]::WriteAllText($note, $password) # only for the check below, and gone at the end
  foreach ($name in $Names) {
    $out = & cast wallet new $Folder $name 2>&1 | Out-String
    $address = [regex]::Match($out, '0x[0-9a-fA-F]{40}').Value
    if ($LASTEXITCODE -ne 0 -or -not $address) { Write-Host "STOP: $name was not made"; exit 1 }
    # Opens the file again, so it is certain that this password fits.
    $again = (& cast wallet address --keystore "$Folder\$name" --password-file $note 2>&1 | Out-String).Trim()
    if ($again -ne $address) { Write-Host "STOP: $name cannot be opened again with this password"; exit 1 }
    Write-Host ("{0,-16} {1}" -f $name, $address)
  }
} finally { Remove-Item Env:CAST_PASSWORD -ErrorAction SilentlyContinue; Remove-Item $note -Force -ErrorAction SilentlyContinue; $password = $null }
Write-Host "Done. The encrypted files are in $Folder"
