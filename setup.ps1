# Sets up Krill with Docker on Windows and starts it. Double-click "Setup Krill.cmd", or run this
# in PowerShell. Run it again to start or update Krill: an existing .env is never changed.
param(
    [string]$Music,   # the music folder; asked for when left out
    [string]$Backups, # the backup folder; asked for when left out
    [int]$Port = 4747,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$utf8 = New-Object Text.UTF8Encoding $false
$envFile = Join-Path $PSScriptRoot '.env'

function Write-Step([string]$text) { Write-Host "`n$text" -ForegroundColor Cyan }
function Stop-Setup([string]$text) { Write-Host "`n$text" -ForegroundColor Yellow; exit 1 }

# Docker writes its progress to stderr, which Windows PowerShell would take for errors.
function Invoke-Docker([string[]]$arguments, [switch]$Quiet) {
    $ErrorActionPreference = 'Continue'
    if ($Quiet) { & docker @arguments 2>$null } else { & docker @arguments | Out-Host }
}

function Select-Folder([string]$title) {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object Windows.Forms.FolderBrowserDialog
    $dialog.Description = $title
    $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true } # else it opens behind
    if ($dialog.ShowDialog($owner) -ne 'OK') { Stop-Setup 'Nothing was chosen, so nothing was set up.' }
    $dialog.SelectedPath
}

# Docker can only open folders on this PC's own drives.
function Resolve-Folder([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { Stop-Setup "There is no folder $path." }
    $full = (Get-Item -LiteralPath $path).FullName
    if ($full.StartsWith('\\') -or ([IO.DriveInfo]$full.Substring(0, 1)).DriveType -eq 'Network') {
        Stop-Setup "$full is on the network, which Docker on Windows cannot open. Choose a folder on one of this PC's own drives."
    }
    $full.Replace('\', '/')
}

function New-Secret {
    $bytes = New-Object byte[] 36
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_') # also goes into an address
}

Write-Host 'Krill setup' -ForegroundColor Green

# --- Docker
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    if (-not $NoBrowser) { Start-Process 'https://www.docker.com/products/docker-desktop/' }
    Stop-Setup 'Krill needs Docker Desktop. Install it from docker.com/products/docker-desktop, start it once, then run this again.'
}
Invoke-Docker @('info') -Quiet | Out-Null
if ($LASTEXITCODE -ne 0) {
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $desktop) {
        Write-Step 'Starting Docker Desktop. This can take a few minutes.'
        Start-Process $desktop
        $until = (Get-Date).AddMinutes(4)
        do { Start-Sleep 3; Invoke-Docker @('info') -Quiet | Out-Null } while ($LASTEXITCODE -ne 0 -and (Get-Date) -lt $until)
    }
    if ($LASTEXITCODE -ne 0) { Stop-Setup 'Docker is not running. Open Docker Desktop, wait until it says it is running, then run this again.' }
}

# --- .env
if (Test-Path -LiteralPath $envFile) {
    if (Select-String -LiteralPath $envFile -Pattern '^(APP_SECRET_KEY|POSTGRES_PASSWORD)=(change-me)?\s*$' -Quiet) {
        Stop-Setup 'The .env file here is only the example, not filled in. Delete it, then run this again.'
    }
    Write-Step 'Krill is already set up here. Keeping the settings in .env.'
} else {
    # A new password would not open a database made with another one.
    $project = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } else { 'krill' }
    Invoke-Docker @('volume', 'inspect', "${project}_pgdata") -Quiet | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Stop-Setup "Docker already has a Krill database on this PC, but its .env file is not in this folder. Run this from the folder Krill was first set up in, or copy that folder's .env here."
    }
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
        Stop-Setup "Another program already uses port $Port. Run this again with another one, for example: .\setup.ps1 -Port 4748"
    }
    if (-not $Music) {
        Write-Step 'Choose the folder your music is in.'
        $Music = Select-Folder 'Choose the folder your music is in'
    }
    $Music = Resolve-Folder $Music
    Write-Host "Music: $Music"
    if (-not $Backups) {
        Write-Step 'Choose a folder for the nightly backups of ratings, playlists and settings, best on another disk.'
        $Backups = Select-Folder 'Choose a folder for the nightly backups, best on another disk'
    }
    $Backups = Resolve-Folder $Backups
    Write-Host "Backups: $Backups"

    $zone = 'UTC'
    try { $zone = [Windows.Globalization.Calendar, Windows.Globalization, ContentType = WindowsRuntime]::new().GetTimeZone() } catch { }
    $values = @{
        KRILL_PORT        = "$Port"
        APP_SECRET_KEY    = New-Secret
        POSTGRES_PASSWORD = New-Secret
        MUSIC_PATH        = "'" + $Music.Replace("'", "\'") + "'" # quoted: a $ or # is part of the name
        BACKUP_PATH       = "'" + $Backups.Replace("'", "\'") + "'"
        TZ                = $zone
    }
    $lines = [IO.File]::ReadAllLines((Join-Path $PSScriptRoot '.env.example')) | ForEach-Object {
        $key = $_.Split('=')[0]
        if ($values.ContainsKey($key)) { "$key=$($values[$key])" } else { $_ }
    }
    [IO.File]::WriteAllText($envFile, ($lines -join "`n") + "`n", $utf8)
    Write-Host 'Settings saved in .env. Keep a copy of that file somewhere safe: the passwords and keys Krill saves need its secret key.'
}

# --- Start
if (Test-Path 'Dockerfile') {
    Write-Step 'Building Krill. The first time takes several minutes.'
    Invoke-Docker @('compose', 'build')
    if ($LASTEXITCODE -ne 0) { Stop-Setup 'Krill could not be built. The reason is above.' }
} else {
    Write-Step 'Downloading Krill.'
    Invoke-Docker @('compose', 'pull')
    if ($LASTEXITCODE -ne 0) {
        Stop-Setup 'Krill could not be downloaded. If it says "denied" or "unauthorized", sign in first with: docker login ghcr.io (docs/install.md, step 3).'
    }
}
Write-Step 'Starting Krill.'
Invoke-Docker @('compose', 'up', '-d', '--wait', '--wait-timeout', '180')
if ($LASTEXITCODE -ne 0) { Stop-Setup 'Krill did not start properly. To see why, run: docker compose logs api --tail 50' }

$published = "$(Invoke-Docker @('compose', 'port', 'api', '4747') -Quiet)".Split(':')[-1]
$address = "http://localhost:$published"
Write-Host "`nKrill is running at $address" -ForegroundColor Green
if ((Invoke-RestMethod "$address/api/auth/status").setup_required) {
    $code = Invoke-Docker @('compose', 'exec', '-T', 'api', 'krill', 'setup-code') -Quiet
    Write-Host "Setup code: $code" -ForegroundColor Green
    Write-Host 'Krill asks for it when you create your account. Then add your music under Settings, Library folders.'
}
if (-not $NoBrowser) { Start-Process $address }
