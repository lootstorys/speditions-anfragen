#requires -Version 5.1
<#
  Starts the Speditions-Anfragen server in the background (hidden window).
  Before that it looks for a new version and installs it (see update.ps1). If the new
  version does not start, it goes back to the previous one by itself.
  Then it waits until the server answers, opens the browser and puts a shortcut on the desktop.
  Keep this file ASCII-only.
#>
param(
  [switch]$Update,       # started from the settings page: look for a new version and install it now
  [switch]$Zurueck,      # started from the settings page: go back to the previous version
  [int]$WartePid = 0,    # first wait until this process (the running server) has ended
  [switch]$OhneBrowser   # the page is already open: do not open a new browser tab
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$AppDir = $PSScriptRoot
$ToolDir = Split-Path -Parent $AppDir
$OnWindows = ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT)

# Same folders as server.ps1
if ($env:SPEDITIONS_LOKAL) { $LocalDir = $env:SPEDITIONS_LOKAL }
elseif ($OnWindows -and $env:LOCALAPPDATA) { $LocalDir = [IO.Path]::Combine($env:LOCALAPPDATA, 'Speditions-Tool') }
else {
  if ($env:SPEDITIONS_DATEN) { $dataDir = $env:SPEDITIONS_DATEN }
  else {
    $docs = [Environment]::GetFolderPath('MyDocuments')
    if (-not $docs) { $docs = [IO.Path]::Combine($env:USERPROFILE, 'Documents') }
    $dataDir = [IO.Path]::Combine($docs, 'Speditions-Tool')
  }
  $LocalDir = [IO.Path]::Combine($dataDir, 'intern')
}
if (-not (Test-Path -LiteralPath $LocalDir)) { [void](New-Item -ItemType Directory -Path $LocalDir -Force) }
$PortFile = [IO.Path]::Combine($LocalDir, 'port.txt')
$LogFile = [IO.Path]::Combine($LocalDir, 'log.txt')

$UpdateLoaded = $false
try { . ([IO.Path]::Combine($AppDir, 'update.ps1')); $UpdateLoaded = $true } catch {}

function Write-StartLog([string]$msg) {
  try { [IO.File]::AppendAllText($LogFile, (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false))) } catch {}
}

# Port and version of the running server, or $null.
function Get-RunningServer {
  if (-not (Test-Path -LiteralPath $PortFile)) { return $null }
  try {
    $p = ([IO.File]::ReadAllText($PortFile)).Trim()
    if ($p -notmatch '^[0-9]+$') { return $null }
    $rq = [Net.HttpWebRequest]::Create('http://localhost:' + $p + '/api/ping')
    $rq.Proxy = $null
    $rq.Timeout = 3000
    $rs = $rq.GetResponse()
    try { $sr = New-Object System.IO.StreamReader($rs.GetResponseStream()); $txt = $sr.ReadToEnd() } finally { $rs.Close() }
    if ($txt -match 'speditions-tool') {
      $v = ''
      $u = $false
      try { $j = $txt | ConvertFrom-Json; $v = [string]$j.version; $u = ($j.update -eq $true) } catch {}
      return @{ Port = $p; Version = $v; Update = $u }
    }
  } catch {}
  return $null
}

function Start-ServerProcess {
  $exe = (Get-Process -Id $PID).Path
  $server = [IO.Path]::Combine($AppDir, 'server.ps1')
  if ($OnWindows) {
    $argLine = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $server + '"'
    return (Start-Process -FilePath $exe -ArgumentList $argLine -WindowStyle Hidden -PassThru)
  }
  # Only for testing on a Mac: detached from this script, output into a file
  $out = [IO.Path]::Combine($LocalDir, 'server-ausgabe.txt')
  $cmd = 'exec "' + $exe + '" -NoProfile -File "' + $server + '" >>"' + $out + '" 2>&1 </dev/null & echo $!'
  $childPid = [string](& /bin/sh -c $cmd | Select-Object -First 1)
  return (Get-Process -Id ([int]$childPid.Trim()))
}

# Waits until the server answers (and, if given, with this version).
# A new version only counts as started if its own update part works too: otherwise it could
# never be replaced by a fixed version, so it is treated like a version that does not start.
# If the server process ends early, it waits only a moment longer.
function Wait-Server([string]$Version, [int]$Seconds, $Proc) {
  $limit = $Seconds * 2
  for ($i = 0; $i -lt $limit; $i++) {
    Start-Sleep -Milliseconds 500
    $r = Get-RunningServer
    if ($r -and -not $Version) { return $r }
    if ($r -and $r.Version -eq $Version) {
      if ($r.Update) { return $r }
      return $null
    }
    if ($Proc) {
      try { if ($Proc.HasExited) { $Proc = $null; $limit = [Math]::Min($limit, $i + 4) } } catch {}
    }
  }
  return $null
}

function Open-Browser([string]$Port) {
  if ($OhneBrowser -or $script:NoBrowser) { return }
  try { Start-Process ('http://localhost:' + $Port + '/') } catch {}
}

# Files from a downloaded ZIP are marked as "from the internet"; remove the mark so PowerShell runs them.
if ($OnWindows) { try { Get-ChildItem -LiteralPath $ToolDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue } catch {} }

if ($WartePid -gt 0) {
  try { Wait-Process -Id $WartePid -Timeout 30 -ErrorAction SilentlyContinue } catch {}
}

# The server never opens the browser itself; this script does it once the server answers.
$script:NoBrowser = [bool]$env:SPEDITIONS_NO_BROWSER
$env:SPEDITIONS_NO_BROWSER = '1'

$running = Get-RunningServer
if ($running) {
  Open-Browser $running.Port
  exit 0
}

$lock = $null
if ($UpdateLoaded) { $lock = Lock-Update $LocalDir }
if ($UpdateLoaded -and -not $lock) {
  # Another start is installing a new version right now: wait for it.
  $ok = Wait-Server '' 60 $null
  if ($ok) { Open-Browser $ok.Port; exit 0 }
  # Nobody started the server: go on without looking for a new version.
}

$installed = $null
$hinweis = $null
if ($lock) {
  try {
    if ($Zurueck) {
      $from = Get-AppVersion $AppDir
      Switch-ToPreviousVersion $ToolDir
      $to = Get-AppVersion $AppDir
      Add-SkippedVersion $LocalDir $from
      Write-StartLog ("Zurueck von Version $from zu Version $to")
      $hinweis = [ordered]@{ art = 'zurueck'; von = $from; nach = $to; zeit = (Get-Date).ToString('s') }
    } elseif (-not $env:SPEDITIONS_KEIN_UPDATE) {
      $timeout = 6000
      if ($Update) { $timeout = 20000 }
      $info = Get-UpdateInfo $AppDir $LocalDir $timeout
      Save-UpdateJson $LocalDir 'stand.json' $info
      if (-not $info.ok) {
        Write-StartLog ('Update-Pruefung: ' + $info.fehler)
        if ($Update) { $hinweis = [ordered]@{ art = 'nichtGeladen'; version = ''; nach = [string]$info.aktuell; zeit = (Get-Date).ToString('s') } }
      }
      elseif ($info.neuer) {
        Write-Host '   Eine neue Version wird installiert ...'
        Write-StartLog ('Neue Version ' + $info.neueste + ' gefunden (bisher ' + $info.aktuell + '), wird installiert')
        try {
          Install-UpdatePackage $ToolDir $info $LogFile
          $installed = $info
        } catch {
          Write-StartLog ('Update auf ' + $info.neueste + ' nicht installiert: ' + $_.Exception.Message)
          if ($Update) { $hinweis = [ordered]@{ art = 'nichtGeladen'; version = [string]$info.neueste; nach = [string]$info.aktuell; zeit = (Get-Date).ToString('s') } }
        }
      }
    }
  } catch {
    Write-StartLog ('Update: ' + $_.Exception.Message)
  }
}

$want = ''
if ($installed) { $want = [string]$installed.neueste }
$proc = Start-ServerProcess
# A new version gets more time: going back marks it as broken for good.
$waitSeconds = 30
if ($installed) { $waitSeconds = 60 }
$ok = Wait-Server $want $waitSeconds $proc

if ($installed -and -not $ok) {
  # The new version does not start: back to the previous one, and never try this version again.
  Write-StartLog ('Version ' + $installed.neueste + ' startet nicht, zurueck zur vorherigen Version')
  try { if ($proc -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force } } catch {}
  try { if ($proc) { Wait-Process -Id $proc.Id -Timeout 15 -ErrorAction SilentlyContinue } } catch {}
  try {
    Switch-ToPreviousVersion $ToolDir
    Add-SkippedVersion $LocalDir ([string]$installed.neueste)
    $hinweis = [ordered]@{ art = 'fehler'; version = [string]$installed.neueste; nach = (Get-AppVersion $AppDir); zeit = (Get-Date).ToString('s') }
  } catch { Write-StartLog ('Zurueck zur vorherigen Version fehlgeschlagen: ' + $_.Exception.Message) }
  $proc = Start-ServerProcess
  $ok = Wait-Server '' 30 $proc
} elseif ($installed -and $ok) {
  Write-StartLog ('Update auf Version ' + $installed.neueste + ' erfolgreich')
  $hinweis = [ordered]@{ art = 'neu'; von = [string]$installed.aktuell; nach = [string]$installed.neueste; notizen = @($installed.notizen); zeit = (Get-Date).ToString('s') }
}
if ($hinweis -and $UpdateLoaded) { try { Save-UpdateJson $LocalDir 'hinweis.json' $hinweis } catch {} }
if ($lock) { try { $lock.Close() } catch {} }

# Desktop shortcut: create it, or point it to this folder if the tool was unpacked somewhere else.
if ($OnWindows) {
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnk = Join-Path $desktop 'Speditions-Anfragen.lnk'
    $target = Join-Path $ToolDir 'Speditions-Anfragen starten.cmd'
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnk)
    if (-not (Test-Path -LiteralPath $lnk) -or $sc.TargetPath -ne $target) {
      $sc.TargetPath = $target
      $sc.WorkingDirectory = $ToolDir
      $sc.WindowStyle = 7
      $ico = Join-Path $AppDir 'ui\symbol.ico'
      if (Test-Path -LiteralPath $ico) { $sc.IconLocation = $ico + ',0' }
      $sc.Description = 'Speditionen suchen und anfragen'
      $sc.Save()
    }
  } catch {}
}

if ($ok) {
  Open-Browser $ok.Port
  exit 0
}

Write-Host ''
Write-Host ' Das Tool hat sich nicht gemeldet.'
if (Test-Path -LiteralPath $LogFile) {
  Write-Host ' Letzte Eintraege im Protokoll:'
  Write-Host ''
  Get-Content -LiteralPath $LogFile -Tail 15 | ForEach-Object { Write-Host ('   ' + $_) }
}
exit 1
