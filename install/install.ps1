# BillNest: install or update to the latest version.
#
#   powershell -ExecutionPolicy Bypass -NoProfile -Command "irm https://arsalsoft.github.io/install.ps1 | iex"
#
# Works on Windows PowerShell 5.1 (Windows 10 1909 and newer). Downloads the latest setup
# from GitHub, checks its SHA-512 against latest.yml, installs it silently for this user and
# starts the app. It never touches the shop's data in %APPDATA%\ArsalSoft Billing\
# (the app's first name; the data folder keeps it).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # much faster downloads in PowerShell 5.1

$Owner = 'arsalsoft'
$Repo = 'billing-desktop'
$AppName = 'BillNest'

function Say([string]$Text) { Write-Host $Text }
function Fail([string]$Text) {
    Write-Host ''
    Write-Host "Could not install: $Text" -ForegroundColor Red
    Write-Host 'Nothing on this computer was changed. Call support if this keeps happening.'
    exit 1
}

# GitHub needs TLS 1.2 (older Windows 10 PowerShell may not use it by default).
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

Say "Installing $AppName ..."

# 1. The latest release
try {
    $Release = Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Owner/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'ArsalSoft-Installer'; 'Accept' = 'application/vnd.github+json' }
} catch {
    Fail 'no connection to the internet (or GitHub). Check the internet and try again.'
}
$YmlAsset = $Release.assets | Where-Object { $_.name -eq 'latest.yml' } | Select-Object -First 1
if (-not $YmlAsset) { Fail 'the latest release has no latest.yml.' }

# 2. latest.yml: which file, and its SHA-512
try {
    $YmlText = (Invoke-WebRequest -UseBasicParsing -Uri $YmlAsset.browser_download_url -Headers @{ 'User-Agent' = 'ArsalSoft-Installer' }).Content
    if ($YmlText -is [byte[]]) { $YmlText = [Text.Encoding]::UTF8.GetString($YmlText) }
} catch {
    Fail 'could not read latest.yml from GitHub.'
}
$Version = $null; $FileName = $null; $Sha512 = $null
foreach ($Line in ($YmlText -split "`r?`n")) {
    if ($Line -match '^version:\s*(.+?)\s*$') { $Version = $Matches[1].Trim("'", '"') }
    elseif ($Line -match '^path:\s*(.+?)\s*$') { $FileName = $Matches[1].Trim("'", '"') }
    elseif ($Line -match '^sha512:\s*(.+?)\s*$') { $Sha512 = $Matches[1].Trim("'", '"') }
}
if (-not $FileName -or -not $Sha512) { Fail 'latest.yml does not name the setup file and its checksum.' }
$ExeAsset = $Release.assets | Where-Object { $_.name -eq $FileName } | Select-Object -First 1
if (-not $ExeAsset) { Fail "the release has no file $FileName." }
Say "Latest version: $Version"

# 3. Download to %TEMP%
$Setup = Join-Path $env:TEMP $FileName
try {
    Say 'Downloading ...'
    Invoke-WebRequest -UseBasicParsing -Uri $ExeAsset.browser_download_url -OutFile $Setup -Headers @{ 'User-Agent' = 'ArsalSoft-Installer' }
} catch {
    Fail 'the download did not finish. Check the internet and try again.'
}

# 4. Check: SHA-512 of the file (as base64, like latest.yml) must match
$Hex = (Get-FileHash -Algorithm SHA512 -Path $Setup).Hash
$Bytes = New-Object byte[] ($Hex.Length / 2)
for ($i = 0; $i -lt $Bytes.Length; $i++) { $Bytes[$i] = [Convert]::ToByte($Hex.Substring($i * 2, 2), 16) }
$Actual = [Convert]::ToBase64String($Bytes)
if ($Actual -ne $Sha512) {
    Remove-Item -Force $Setup -ErrorAction SilentlyContinue
    Fail 'the downloaded file is not the right one (checksum does not match). It was deleted.'
}
Say 'Download checked.'

# 5. Install silently for this user (no admin needed) and wait
Say 'Installing ... (the app may close and open again)'
$Proc = Start-Process -FilePath $Setup -ArgumentList '/S' -PassThru -Wait
Remove-Item -Force $Setup -ErrorAction SilentlyContinue
if ($Proc.ExitCode -ne 0) { Fail "the setup ended with code $($Proc.ExitCode)." }

# 6. Start the app. The install folder comes from the shortcut or the uninstall entry, not a
#    fixed path (version 0.1.0 installs into Programs\shop-billing, and that must not change).
function Find-AppExe {
    $Exe = "$AppName.exe"
    # a) the desktop or start menu shortcut
    $Shell = New-Object -ComObject WScript.Shell
    $Links = @(
        (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk"),
        (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk")
    )
    foreach ($Link in $Links) {
        if (Test-Path -LiteralPath $Link) {
            $Target = $Shell.CreateShortcut($Link).TargetPath
            if ($Target -and (Test-Path -LiteralPath $Target)) { return $Target }
        }
    }
    # b) the uninstall entry the setup wrote for this user
    $Keys = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue
    foreach ($Key in $Keys) {
        $Entry = Get-ItemProperty -LiteralPath $Key.PSPath -ErrorAction SilentlyContinue
        if (-not $Entry -or -not $Entry.DisplayName -or -not $Entry.DisplayName.StartsWith($AppName)) { continue }
        if ($Entry.InstallLocation) {
            $Path = Join-Path $Entry.InstallLocation $Exe
            if (Test-Path -LiteralPath $Path) { return $Path }
        }
        if ($Entry.DisplayIcon) {
            $Path = ($Entry.DisplayIcon -replace ',\s*-?\d+$', '').Trim('"')
            if ($Path -and (Test-Path -LiteralPath $Path)) { return $Path }
        }
    }
    # c) the usual folders
    foreach ($Folder in @('shop-billing', $AppName)) {
        $Path = Join-Path $env:LOCALAPPDATA "Programs\$Folder\$Exe"
        if (Test-Path -LiteralPath $Path) { return $Path }
    }
    return $null
}

$AppExe = Find-AppExe
if ($AppExe) {
    Start-Process -FilePath $AppExe
    Say "$AppName $Version is installed and starting."
} else {
    Say "$AppName $Version is installed. Start it from the desktop shortcut."
}
exit 0
