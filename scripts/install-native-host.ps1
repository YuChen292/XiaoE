param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern("^[a-z]{32}$")]
  [string]$ExtensionId
)

$ErrorActionPreference = "Stop"

$HostName = "xiaoe_media_probe_launcher"
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$HostRoot = Join-Path $ProjectRoot "native-host"
$HostLauncher = Join-Path $HostRoot "xiaoe_media_probe_host.bat"
$ManifestPath = Join-Path $HostRoot "$HostName.json"
$RegistryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"

if (-not (Test-Path -LiteralPath $HostLauncher)) {
  throw "Native Host launcher not found: $HostLauncher"
}

$manifest = [ordered]@{
  name = $HostName
  description = "xiaoe-media-probe local service launcher"
  path = (Resolve-Path -LiteralPath $HostLauncher).Path
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
}

$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ManifestPath -Encoding UTF8
New-Item -Path $RegistryPath -Force | Out-Null
Set-ItemProperty -Path $RegistryPath -Name "(default)" -Value (Resolve-Path -LiteralPath $ManifestPath).Path

Write-Host "Installed Chrome Native Messaging host: $HostName"
Write-Host "Manifest: $ManifestPath"
Write-Host "Allowed origin: chrome-extension://$ExtensionId/"
