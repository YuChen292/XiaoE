$ErrorActionPreference = "Stop"

$HostName = "xiaoe_media_probe_launcher"
$RegistryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ManifestPath = Join-Path $ProjectRoot "native-host\$HostName.json"

if (Test-Path -LiteralPath $RegistryPath) {
  Remove-Item -LiteralPath $RegistryPath -Recurse -Force
}

if (Test-Path -LiteralPath $ManifestPath) {
  Remove-Item -LiteralPath $ManifestPath -Force
}

Write-Host "Uninstalled Chrome Native Messaging host: $HostName"
