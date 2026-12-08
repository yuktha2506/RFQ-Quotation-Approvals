# One-step setup of SECURE mode (sign-in screen, users, approvals, shared data) on the IIS server.
# Run on the IIS server, in PowerShell "Run as Administrator", from the site folder:
#     double-click SETUP-SECURE.bat   (or: powershell -ExecutionPolicy Bypass -File .\setup-secure.ps1)
# Options:  -SiteName "RFQ"  -DataDir "C:\Quotation-Data"  -Port 8090
# Data goes to <site drive>\Quotation-Data unless -DataDir is given (for example C:\Quotation-Data).
# Safe to run again: it checks every step and only changes what is missing.
param([string]$SiteName = "", [string]$DataDir = "", [int]$Port = 8090)
$ErrorActionPreference = "Stop"
$site = Split-Path -Parent $MyInvocation.MyCommand.Path
try { Start-Transcript -Path (Join-Path $site "setup-secure.log") -Force | Out-Null } catch { }
function Ok($m)   { Write-Host "  [OK]   $m" -ForegroundColor Green }
function Info($m) { Write-Host "  ....   $m" }
function Stop-With($m) { Write-Host ""; Write-Host "  [STOP] $m" -ForegroundColor Red; Write-Host ""; try { Stop-Transcript | Out-Null } catch { }; exit 1 }

# data folder: same drive as the site unless given; the drive must exist
if (-not $DataDir) { $DataDir = Join-Path ((Split-Path $site -Qualifier) + "\") "Quotation-Data" }
Write-Host ""; Write-Host "RFQ & Quotation Approvals - secure mode setup" -ForegroundColor Cyan; Write-Host "Site folder: $site"; Write-Host "Data folder: $DataDir"; Write-Host ""
$drive = Split-Path $DataDir -Qualifier
if (-not (Test-Path ($drive + "\"))) { Stop-With "Drive $drive does not exist on this server. Run again with a folder on an existing drive, for example:  SETUP-SECURE.bat -DataDir C:\Quotation-Data" }

# 1. Administrator
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Stop-With "Open PowerShell with 'Run as Administrator' and run this script again." }
Ok "Running as Administrator"

# 2. New program files present
foreach ($f in @("server.js", "login.html", "web.config.shared", "install-service.ps1", "start-shared.cmd", "js\auth.js")) {
  if (-not (Test-Path (Join-Path $site $f))) { Stop-With "$f is missing in $site. Copy ALL files from Quotation-approval-RFQ.zip into this folder first." }
}
Ok "New program files found"

# 3. Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Stop-With "Node.js is not installed. Install the LTS version from https://nodejs.org (Windows Installer .msi), close and reopen PowerShell, then run this script again." }
$nv = (& node -v); if ([int]($nv.TrimStart('v').Split('.')[0]) -lt 16) { Stop-With "Node.js $nv is too old. Install the LTS version from https://nodejs.org." }
Ok "Node.js $nv"

# 4. IIS modules: URL Rewrite + Application Request Routing
Import-Module WebAdministration
$mods = (Get-WebGlobalModule).Name
if ($mods -notcontains "RewriteModule") { Stop-With "IIS 'URL Rewrite' is not installed. Download and install it from https://www.iis.net/downloads/microsoft/url-rewrite , then run this script again." }
Ok "IIS URL Rewrite installed"
if (-not ($mods -match "ApplicationRequestRouting")) { Stop-With "IIS 'Application Request Routing' is not installed. Download and install it from https://www.iis.net/downloads/microsoft/application-request-routing , then run this script again." }
Ok "IIS Application Request Routing installed"

# 5. Turn on ARR proxy (server level)
$proxy = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name enabled
if (-not $proxy.Value) { Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name enabled -Value True; Ok "ARR proxy turned on" } else { Ok "ARR proxy already on" }

# 6. Find the IIS site that serves this folder
$AppPath = "/"
function Same($p) { try { return ((Resolve-Path ([Environment]::ExpandEnvironmentVariables($p)) -ErrorAction Stop).Path.TrimEnd('\') -eq $site.TrimEnd('\')) } catch { return $false } }
if (-not $SiteName) {
  $hit = Get-Website | Where-Object { Same $_.physicalPath } | Select-Object -First 1
  if ($hit) { $SiteName = $hit.Name }
  else {
    $app = Get-WebApplication | Where-Object { Same $_.PhysicalPath } | Select-Object -First 1
    if ($app) { $SiteName = $app.GetParentElement().Attributes['name'].Value; $AppPath = $app.path.TrimEnd('/') + "/" }
  }
}
if ($SiteName) { Ok "IIS site: $SiteName$(if ($AppPath -ne "/") { " (application $AppPath)" })" } else { Info "Could not find which IIS site uses $site (continuing; web.config is per folder)" }

# 7. Install / restart the service (starts with Windows, restarts if it stops)
& (Join-Path $site "install-service.ps1") -DataDir $DataDir -Port $Port
Start-Sleep -Seconds 2
try { $r = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/login.html" -TimeoutSec 10; Ok "Service answers on port $Port (HTTP $($r.StatusCode))" }
catch { Stop-With "The service did not start. Look in $DataDir\server.log for the reason." }

# 8. Switch the site to secure web.config (keeps a copy of the old one)
$wc = Join-Path $site "web.config"; $ws = Join-Path $site "web.config.shared"
$isSecure = (Test-Path $wc) -and ((Get-Content $wc -Raw) -match "RFQ secure app")
if (-not $isSecure) {
  if (Test-Path $wc) { Copy-Item $wc (Join-Path $site ("web.config.static-" + (Get-Date -Format yyyyMMdd-HHmm))) -Force }
  $txt = Get-Content $ws -Raw
  if ($Port -ne 8090) { $txt = $txt -replace "127\.0\.0\.1:8090", "127.0.0.1:$Port" }
  Set-Content -Path $wc -Value $txt -Encoding UTF8
  Ok "web.config switched to secure mode (old one kept as web.config.static-<date>)"
} else { Ok "web.config already in secure mode" }

# 9. Restart IIS and test through the site
iisreset /restart | Out-Null
Ok "IIS restarted"
$tested = $false
if ($SiteName) {
  foreach ($b in (Get-WebBinding -Name $SiteName -ErrorAction SilentlyContinue)) {
    if ($b.protocol -ne "http" -and $b.protocol -ne "https") { continue }
    $parts = $b.bindingInformation.Split(":"); $hostName = if ($parts[2]) { $parts[2] } else { "localhost" }
    $url = "$($b.protocol)://$($hostName):$($parts[1])$AppPath"
    try {
      $r = Invoke-WebRequest -UseBasicParsing $url -MaximumRedirection 0 -ErrorAction SilentlyContinue -TimeoutSec 10
      if ($r.StatusCode -eq 302 -and $r.Headers.Location -match "login") { Ok "$url now redirects to the sign-in screen"; $tested = $true }
      elseif ($r.StatusCode -eq 200) { Info "$url answered 200 without sign-in - check that this site's folder is $site" }
    } catch { if ($_.Exception.Response.StatusCode.value__ -eq 302) { Ok "$url redirects to the sign-in screen"; $tested = $true } else { Info "Could not test ${url}: $($_.Exception.Message)" } }
    break
  }
}
Write-Host ""
Write-Host "Done. Open the site in a browser and press Ctrl+F5." -ForegroundColor Cyan
Write-Host "First sign-in:  User ID  Admin   Password in data\FIRST-ADMIN-PASSWORD.txt  -> change it at once (menu at top right), then delete that file."
Write-Host "Data: $DataDir   (backups, audit.log, server.log)"
Write-Host ""
try { Stop-Transcript | Out-Null } catch { }
exit 0
