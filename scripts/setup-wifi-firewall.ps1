# One-time Windows Firewall rule for MERGE AI SCADA Wi-Fi Multi-Peer Sync (Private Wi-Fi network ONLY)
# Run in PowerShell (as Administrator):
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-wifi-firewall.ps1

param(
  [int]$SyncPort = 4780,
  [int]$DiscoveryPort = 4781
)

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "ERROR: Administrator permission is required to add Windows Firewall rules." -ForegroundColor Red
  Write-Host "Open PowerShell as Administrator, OR run this one-liner from normal PowerShell:" -ForegroundColor Yellow
  Write-Host "  Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -NoExit -File `"$PSCommandPath`"'" -ForegroundColor Cyan
  exit 1
}

$tcpRuleName = "MERGE-SCADA-LAN-Sync-TCP-$SyncPort"
$udpRuleName = "MERGE-SCADA-LAN-Sync-UDP-$DiscoveryPort"

Write-Host "Configuring Windows Firewall (Private profile only) for MERGE AI SCADA Wi-Fi Sync..." -ForegroundColor Cyan

if (Get-NetFirewallRule -DisplayName $tcpRuleName -ErrorAction SilentlyContinue) {
  Remove-NetFirewallRule -DisplayName $tcpRuleName
}
New-NetFirewallRule `
  -DisplayName $tcpRuleName `
  -Direction Inbound `
  -Action Allow `
  -Protocol TCP `
  -LocalPort $SyncPort `
  -Profile Private | Out-Null

if (Get-NetFirewallRule -DisplayName $udpRuleName -ErrorAction SilentlyContinue) {
  Remove-NetFirewallRule -DisplayName $udpRuleName
}
New-NetFirewallRule `
  -DisplayName $udpRuleName `
  -Direction Inbound `
  -Action Allow `
  -Protocol UDP `
  -LocalPort $DiscoveryPort `
  -Profile Private | Out-Null

Write-Host "OK: Allowed inbound TCP $SyncPort and UDP $DiscoveryPort on Private Wi-Fi profile." -ForegroundColor Green
Write-Host "Tip: Make sure your Wi-Fi network profile in Windows Settings is set to 'Private'." -ForegroundColor Yellow
