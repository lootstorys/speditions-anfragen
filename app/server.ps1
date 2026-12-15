#requires -Version 5.1
<#
  Speditions-Anfragen: local server.
  Runs on Windows PowerShell 5.1 (and PowerShell 7 for testing).
  - Serves the page on http://localhost:47811/ (reachable only from this computer)
  - Starts Claude Code (claude -p) for the haulier research and for mail changes
  - Sends mails through Outlook (classic) or Microsoft 365 (sign-in)
  Keep this file ASCII-only: Windows PowerShell reads files without BOM as ANSI.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
# Company networks: let the Windows proxy sign in with the user's own Windows account.
try { if ([Net.WebRequest]::DefaultWebProxy) { [Net.WebRequest]::DefaultWebProxy.Credentials = [Net.CredentialCache]::DefaultCredentials } } catch {}

$AppDir = $PSScriptRoot
$UiDir = Join-Path $AppDir 'ui'
$PromptDir = Join-Path $AppDir 'prompts'
$VorlagenDir = Join-Path $AppDir 'vorlagen'
$OnWindows = ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT)
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$Ports = 47811..47820
$Version = '0.0.0'
try { $Version = [string](([IO.File]::ReadAllText([IO.Path]::Combine($AppDir, 'version.json'), $Utf8)) | ConvertFrom-Json).version } catch {}
# Updates (update.ps1): checking from the settings page; installing happens in start.ps1.
$UpdateLoaded = $false
try { . ([IO.Path]::Combine($AppDir, 'update.ps1')); $UpdateLoaded = $true } catch {}

# ---------- folders ----------
if ($env:SPEDITIONS_DATEN) { $DataDir = $env:SPEDITIONS_DATEN }
else {
  $docs = [Environment]::GetFolderPath('MyDocuments')
  if (-not $docs) { $docs = [IO.Path]::Combine($env:USERPROFILE, 'Documents') }
  $DataDir = [IO.Path]::Combine($docs, 'Speditions-Tool')
}
if ($env:SPEDITIONS_LOKAL) { $LocalDir = $env:SPEDITIONS_LOKAL }
elseif ($OnWindows -and $env:LOCALAPPDATA) { $LocalDir = [IO.Path]::Combine($env:LOCALAPPDATA, 'Speditions-Tool') }
else { $LocalDir = [IO.Path]::Combine($DataDir, 'intern') }
$JobsDir = [IO.Path]::Combine($DataDir, 'Auftraege')
$RunsDir = [IO.Path]::Combine($LocalDir, 'laeufe')
foreach ($d in @($DataDir, $LocalDir, $JobsDir, $RunsDir)) {
  if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }
}
$SettingsFile = [IO.Path]::Combine($DataDir, 'einstellungen.json')
$LogFile = [IO.Path]::Combine($LocalDir, 'log.txt')
$MsTokenFile = [IO.Path]::Combine($LocalDir, 'microsoft.dat')
$MsAccountFile = [IO.Path]::Combine($LocalDir, 'microsoft-konto.txt')

# Microsoft 365 sign-in (public client of "Microsoft Graph Command Line Tools"; can be replaced in the settings: msClientId)
$MsDefaultClientId = '14d82eec-204b-4c2f-b7e8-296a70dab67e'
$MsAuthority = 'https://login.microsoftonline.com/organizations/oauth2/v2.0'
$MsScopes = 'offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read'

$Tasks = @{}
$script:Running = $true
$script:LastRequest = Get-Date
$script:MsPending = $null
$script:MsAccess = $null
$script:MsAccessExp = Get-Date

# ---------- helpers ----------
function Write-Log([string]$msg) {
  try {
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 2MB)) {
      Move-Item -LiteralPath $LogFile -Destination ($LogFile + '.alt') -Force
    }
    [IO.File]::AppendAllText($LogFile, (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg + [Environment]::NewLine, $Utf8)
  } catch {}
}

function Read-Text([string]$path) { return [IO.File]::ReadAllText($path, $Utf8) }
function Write-Text([string]$path, [string]$text) { [IO.File]::WriteAllText($path, $text, $Utf8) }

function New-RandomHex([int]$bytes) {
  $b = New-Object byte[] $bytes
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($b)
  return (($b | ForEach-Object { $_.ToString('x2') }) -join '')
}

# Asks a local port whether this tool answers there (never through a proxy).
function Test-ToolPort([string]$p) {
  try {
    $rq = [Net.HttpWebRequest]::Create('http://localhost:' + $p + '/api/ping')
    $rq.Proxy = $null
    $rq.Timeout = 3000
    $rs = $rq.GetResponse()
    try { $sr = New-Object System.IO.StreamReader($rs.GetResponseStream()); $txt = $sr.ReadToEnd() } finally { $rs.Close() }
    return ($txt -match 'speditions-tool')
  } catch { return $false }
}

function Get-ErrorText($err) {
  $m = [string]$err.Exception.Message
  try { if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $m = $m + ' ' + [string]$err.ErrorDetails.Message } } catch {}
  return $m
}

function Get-SettingsJson {
  if (Test-Path -LiteralPath $SettingsFile) { return (Read-Text $SettingsFile) }
  return '{}'
}
function Get-Settings {
  try { return ((Get-SettingsJson) | ConvertFrom-Json) } catch { return $null }
}

# Quote one argument for a Windows command line (rules of CommandLineToArgvW / MSVCRT).
function ConvertTo-WinArg([string]$a) {
  if ($a.Length -eq 0) { return '""' }
  if ($a -notmatch '[\s"]') { return $a }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  $bs = 0
  foreach ($ch in $a.ToCharArray()) {
    if ($ch -eq [char]92) { $bs++; continue }
    if ($ch -eq [char]34) {
      [void]$sb.Append([string]::new([char]92, $bs * 2 + 1)); [void]$sb.Append('"'); $bs = 0; continue
    }
    if ($bs -gt 0) { [void]$sb.Append([string]::new([char]92, $bs)); $bs = 0 }
    [void]$sb.Append($ch)
  }
  if ($bs -gt 0) { [void]$sb.Append([string]::new([char]92, $bs * 2)) }
  [void]$sb.Append('"')
  return $sb.ToString()
}

# ---------- HTTP ----------
function Send-Bytes($ctx, [int]$status, [string]$contentType, [byte[]]$bytes) {
  $res = $ctx.Response
  $res.StatusCode = $status
  $res.ContentType = $contentType
  $res.AddHeader('Cache-Control', 'no-store')
  $res.ContentLength64 = $bytes.Length
  if ($bytes.Length -gt 0) { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
  $res.OutputStream.Close()
}
function Send-Text($ctx, [int]$status, [string]$contentType, [string]$text) { Send-Bytes $ctx $status $contentType ($Utf8.GetBytes($text)) }
function Send-Json($ctx, $obj, [int]$status = 200) {
  Send-Text $ctx $status 'application/json; charset=utf-8' (ConvertTo-Json -InputObject $obj -Depth 12 -Compress)
}
function Send-RawJson($ctx, [string]$json, [int]$status = 200) { Send-Text $ctx $status 'application/json; charset=utf-8' $json }

function Read-Body($ctx) {
  $req = $ctx.Request
  if (-not $req.HasEntityBody) { return '' }
  $sr = New-Object System.IO.StreamReader($req.InputStream, $Utf8)
  try { return $sr.ReadToEnd() } finally { $sr.Close() }
}

function Send-File($ctx, [string]$root, [string]$rel) {
  $rel = [Uri]::UnescapeDataString($rel).TrimStart('/').Replace('/', [IO.Path]::DirectorySeparatorChar)
  $rootFull = [IO.Path]::GetFullPath($root).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
  $full = [IO.Path]::GetFullPath([IO.Path]::Combine($rootFull, $rel))
  if (-not $full.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Send-Text $ctx 404 'text/plain; charset=utf-8' 'nicht gefunden'; return
  }
  $ct = 'application/octet-stream'
  switch ([IO.Path]::GetExtension($full).ToLowerInvariant()) {
    '.html' { $ct = 'text/html; charset=utf-8' }
    '.js' { $ct = 'application/javascript; charset=utf-8' }
    '.css' { $ct = 'text/css; charset=utf-8' }
    '.json' { $ct = 'application/json; charset=utf-8' }
    '.md' { $ct = 'text/plain; charset=utf-8' }
    '.txt' { $ct = 'text/plain; charset=utf-8' }
    '.svg' { $ct = 'image/svg+xml' }
    '.png' { $ct = 'image/png' }
    '.ico' { $ct = 'image/x-icon' }
  }
  Send-Bytes $ctx 200 $ct ([IO.File]::ReadAllBytes($full))
}

function Send-Page($ctx, [string]$title, [string]$bodyHtml) {
  $html = '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>' + $title + '</title>' +
    '<style>body{font-family:"Segoe UI",system-ui,sans-serif;background:#f5f6f2;color:#1d2320;display:flex;justify-content:center;padding:60px 20px;font-size:18px}' +
    '.box{background:#fff;border:1px solid #dfe3dc;border-radius:14px;padding:32px 36px;max-width:560px;line-height:1.5}' +
    'h1{font-size:24px;margin:0 0 12px}a{color:#2f6b3c;font-weight:600}</style></head><body><div class="box">' + $bodyHtml + '</div></body></html>'
  Send-Text $ctx 200 'text/html; charset=utf-8' $html
}

# ---------- jobs ----------
function Test-JobId([string]$id) { return ($id -match '^[A-Za-z0-9][A-Za-z0-9_-]{2,100}$') }

function Get-JobList {
  $list = New-Object System.Collections.ArrayList
  foreach ($f in @(Get-ChildItem -LiteralPath $JobsDir -Filter '*.json' -File -ErrorAction SilentlyContinue)) {
    try {
      $j = (Read-Text $f.FullName) | ConvertFrom-Json
      $a = $j.auftrag
      $sent = 0
      if ($j.versand) { foreach ($v in @($j.versand)) { if ($v -and $v.ok -and -not $v.test) { $sent++ } } }
      $count = 0
      if ($j.speditionen) { $count = @($j.speditionen).Count }
      [void]$list.Add([ordered]@{
          id = [string]$j.id; erstellt = [string]$j.erstellt; geaendert = [string]$j.geaendert; status = [string]$j.status
          ware = [string]$a.ware; menge = [string]$a.menge; zeitraum = [string]$a.zeitraum
          vonPlz = [string]$a.von.plz; vonOrt = [string]$a.von.ort; nachPlz = [string]$a.nach.plz; nachOrt = [string]$a.nach.ort
          speditionen = $count; gesendet = $sent
        })
    } catch { Write-Log ('Auftrag nicht lesbar: ' + $f.Name + ': ' + $_.Exception.Message) }
  }
  return , $list
}

function Install-Vorlagen {
  $marker = [IO.Path]::Combine($LocalDir, 'vorlagen-installiert.txt')
  if (Test-Path -LiteralPath $marker) { return }
  $existing = @(Get-ChildItem -LiteralPath $JobsDir -Filter '*.json' -File -ErrorAction SilentlyContinue)
  if ($existing.Count -eq 0) {
    foreach ($f in @(Get-ChildItem -LiteralPath $VorlagenDir -Filter 'auftrag-*.json' -File -ErrorAction SilentlyContinue)) {
      try {
        $j = (Read-Text $f.FullName) | ConvertFrom-Json
        if (Test-JobId ([string]$j.id)) { Copy-Item -LiteralPath $f.FullName -Destination ([IO.Path]::Combine($JobsDir, ([string]$j.id) + '.json')) }
      } catch { Write-Log ('Vorlage: ' + $_.Exception.Message) }
    }
  }
  # Settings prepared for this computer (only in the package for the first installation)
  $startSettings = [IO.Path]::Combine($VorlagenDir, 'einstellungen-start.json')
  if ((Test-Path -LiteralPath $startSettings) -and -not (Test-Path -LiteralPath $SettingsFile)) {
    try {
      $null = (Read-Text $startSettings) | ConvertFrom-Json
      Copy-Item -LiteralPath $startSettings -Destination $SettingsFile
    } catch { Write-Log ('Vorlage Einstellungen: ' + $_.Exception.Message) }
  }
  Write-Text $marker ((Get-Date).ToString('s'))
}

# ---------- Claude Code ----------
function Find-Claude {
  $c = New-Object System.Collections.ArrayList
  $s = Get-Settings
  if ($s -and $s.claudePfad) { [void]$c.Add([string]$s.claudePfad) }
  if ($env:SPEDITIONS_CLAUDE) { [void]$c.Add($env:SPEDITIONS_CLAUDE) }
  if ($OnWindows) {
    foreach ($n in @('claude.exe', 'claude.cmd')) {
      $cmd = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($cmd) { [void]$c.Add([string]$cmd.Definition) }
    }
    if ($env:USERPROFILE) { [void]$c.Add([IO.Path]::Combine($env:USERPROFILE, '.local', 'bin', 'claude.exe')) }
    if ($env:LOCALAPPDATA) {
      [void]$c.Add([IO.Path]::Combine($env:LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'claude.exe'))
      [void]$c.Add([IO.Path]::Combine($env:LOCALAPPDATA, 'Programs', 'claude', 'claude.exe'))
    }
    if ($env:APPDATA) { [void]$c.Add([IO.Path]::Combine($env:APPDATA, 'npm', 'claude.cmd')) }
    foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA)) {
      if (-not $base) { continue }
      $dir = [IO.Path]::Combine($base, 'Claude', 'claude-code')
      if (Test-Path -LiteralPath $dir) {
        $found = @(Get-ChildItem -LiteralPath $dir -Filter 'claude.exe' -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object { $v = $null; if ([version]::TryParse($_.Directory.Name, [ref]$v)) { $v } else { [version]'0.0' } } -Descending)
        foreach ($f in $found) { [void]$c.Add($f.FullName) }
      }
    }
  } else {
    $cmd = Get-Command 'claude' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { [void]$c.Add([string]$cmd.Definition) }
    [void]$c.Add([IO.Path]::Combine($env:HOME, '.local', 'bin', 'claude'))
    [void]$c.Add('/opt/homebrew/bin/claude')
    [void]$c.Add('/usr/local/bin/claude')
  }
  foreach ($p in $c) { if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p } }
  return $null
}

# How to start claude without cmd.exe where possible: @{ File = ...; Args = @(...) }
function Resolve-ClaudeLaunch([string]$exe) {
  if ($exe -notmatch '\.(cmd|bat)$') { return @{ File = $exe; Args = @() } }
  $dir = Split-Path -Parent $exe
  $pkg = [IO.Path]::Combine($dir, 'node_modules', '@anthropic-ai', 'claude-code')
  $bin = [IO.Path]::Combine($pkg, 'bin', 'claude.exe')
  if (Test-Path -LiteralPath $bin) { return @{ File = $bin; Args = @() } }
  $cli = [IO.Path]::Combine($pkg, 'cli.js')
  if (Test-Path -LiteralPath $cli) {
    $node = [IO.Path]::Combine($dir, 'node.exe')
    if (-not (Test-Path -LiteralPath $node)) {
      $n = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($n) { $node = [string]$n.Definition } else { $node = $null }
    }
    if ($node) { return @{ File = $node; Args = @($cli) } }
  }
  return @{ File = $env:ComSpec; Args = @('/d', '/s', '/c', $exe) }
}

# Started from inside another Claude Code session (only when testing): drop that session's variables,
# so claude uses the normal login of this computer. Started normally, the environment stays as it is.
function Reset-ClaudeEnv($psi) {
  if ($env:CLAUDECODE -or $env:CLAUDE_CODE_ENTRYPOINT -or $env:SPEDITIONS_ENV_CLEAN) {
    foreach ($k in @($psi.EnvironmentVariables.Keys)) {
      if ($k -match '^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_PREVIEW|USE_STAGING_OAUTH|USE_LOCAL_OAUTH)') {
        $psi.EnvironmentVariables.Remove($k)
      }
    }
  }
}

# Is Claude Code signed in on this computer? "claude auth status" answers within seconds and uses no quota.
# angemeldet stays $null when the answer is unclear, for example with an older Claude Code.
function Get-ClaudeAnmeldung {
  $r = [ordered]@{ gefunden = $false; angemeldet = $null; konto = ''; abo = '' }
  $exe = Find-Claude
  if (-not $exe) { return $r }
  $r.gefunden = $true
  $p = $null
  try {
    $launch = Resolve-ClaudeLaunch $exe
    $all = @($launch.Args) + @('auth', 'status', '--json')
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = [string]$launch.File
    $psi.Arguments = (($all | ForEach-Object { ConvertTo-WinArg ([string]$_) }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $Utf8
    $psi.WorkingDirectory = $LocalDir
    Reset-ClaudeEnv $psi
    $p = [Diagnostics.Process]::Start($psi)
    try { $p.StandardInput.Close() } catch {}
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $null = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit(20000)) {
      Write-Log 'Claude-Anmeldung pruefen: keine Antwort nach 20 Sekunden'
      try { $p.Kill() } catch {}
      return $r
    }
    $out = ''
    if ($outTask.Wait(3000)) { $out = [string]$outTask.Result }
    $a = $out.IndexOf('{')
    $b = $out.LastIndexOf('}')
    if ($a -ge 0 -and $b -gt $a) {
      $j = $out.Substring($a, $b - $a + 1) | ConvertFrom-Json
      if ($null -ne $j.loggedIn) { $r.angemeldet = [bool]$j.loggedIn }
      if ($j.email) { $r.konto = [string]$j.email }
      if ($j.subscriptionType) { $r.abo = [string]$j.subscriptionType }
    }
  } catch { Write-Log ('Claude-Anmeldung pruefen: ' + (Get-ErrorText $_)) }
  finally { if ($p) { try { $p.Dispose() } catch {} } }
  return $r
}

# Opens a window with "claude auth login": Claude shows its sign-in page in the browser.
# The window closes by itself after a successful sign-in and stays open when something went wrong.
function Start-ClaudeLogin {
  $exe = Find-Claude
  if (-not $exe) { throw 'CLAUDE_NICHT_GEFUNDEN' }
  if (-not $OnWindows) { throw 'NUR_WINDOWS' }
  $line = 'title Claude-Anmeldung& echo Bitte im Browser bei Claude anmelden. Dieses Fenster schliesst sich danach von selbst.& call "' + $exe + '" auth login || pause'
  Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /s /c "' + $line + '"') -WorkingDirectory $LocalDir
  Write-Log 'Claude-Anmeldung geoeffnet'
}

function Start-ClaudeTask([string]$kind, [string]$prompt, [string]$schema, [string]$model, [string]$effort, [bool]$minimal) {
  $exe = Find-Claude
  if (-not $exe) { throw 'CLAUDE_NICHT_GEFUNDEN' }
  $running = 0
  foreach ($t in @($Tasks.Values)) { if (-not $t.Done) { $running++ } }
  if ($running -ge 3) { throw 'ZU_VIELE_LAEUFE' }

  switch ($kind) {
    'recherche' { $tools = 'WebSearch,WebFetch'; $maxSec = 55 * 60 }
    'mail' { $tools = ''; $maxSec = 8 * 60 }
    'test' { $tools = ''; $maxSec = 3 * 60 }
    default { throw 'UNBEKANNTER_LAUF' }
  }

  $id = (Get-Date).ToString('yyyyMMdd-HHmmss') + '-' + (New-RandomHex 3)
  $dir = [IO.Path]::Combine($RunsDir, $id)
  [void](New-Item -ItemType Directory -Path $dir -Force)
  Write-Text ([IO.Path]::Combine($dir, 'prompt.txt')) $prompt

  $argList = New-Object System.Collections.ArrayList
  [void]$argList.AddRange(@('-p', '--output-format', 'stream-json', '--verbose'))
  if ($model) { [void]$argList.AddRange(@('--model', $model)) }
  if (-not $minimal) {
    [void]$argList.AddRange(@('--tools', $tools))
    if ($effort) { [void]$argList.AddRange(@('--effort', $effort)) }
    [void]$argList.Add('--no-session-persistence')
    [void]$argList.Add('--strict-mcp-config')
    if ($schema) { [void]$argList.AddRange(@('--json-schema', $schema)) }
  }
  if ($tools) { [void]$argList.AddRange(@('--allowedTools', $tools)) }

  $launch = Resolve-ClaudeLaunch $exe
  $all = @($launch.Args) + @($argList)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = [string]$launch.File
  $psi.Arguments = (($all | ForEach-Object { ConvertTo-WinArg ([string]$_) }) -join ' ')
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.WorkingDirectory = $dir
  Reset-ClaudeEnv $psi

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  [void]$proc.Start()

  $outPath = [IO.Path]::Combine($dir, 'out.jsonl')
  $errPath = [IO.Path]::Combine($dir, 'err.txt')
  $outFs = New-Object System.IO.FileStream($outPath, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite, 1)
  $errFs = New-Object System.IO.FileStream($errPath, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite, 1)
  $copyOut = $proc.StandardOutput.BaseStream.CopyToAsync($outFs)
  $copyErr = $proc.StandardError.BaseStream.CopyToAsync($errFs)
  $bytes = $Utf8.GetBytes($prompt)
  $stdinTask = $proc.StandardInput.BaseStream.WriteAsync($bytes, 0, $bytes.Length)

  $Tasks[$id] = @{
    Id = $id; Kind = $kind; Proc = $proc; Started = (Get-Date); MaxSec = $maxSec; Dir = $dir
    OutPath = $outPath; ErrPath = $errPath; OutFs = $outFs; ErrFs = $errFs; CopyOut = $copyOut; CopyErr = $copyErr
    StdinTask = $stdinTask; StdinClosed = $false; Done = $false; ExitCode = $null; ExitSeen = $null; Reason = $null
    Prompt = $prompt; Schema = $schema; Model = $model; Effort = $effort; Minimal = $minimal; RetryId = $null
  }
  Write-Log ("Lauf $id ($kind, $model) gestartet: " + $psi.FileName)
  return $id
}

function Stop-TaskProcess($t) {
  try {
    if ($t.Proc.HasExited) { return }
    if ($OnWindows) {
      # taskkill /T also ends the child processes of claude
      $k = New-Object System.Diagnostics.ProcessStartInfo('taskkill.exe', ('/PID ' + $t.Proc.Id + ' /T /F'))
      $k.UseShellExecute = $false
      $k.CreateNoWindow = $true
      $kp = [System.Diagnostics.Process]::Start($k)
      [void]$kp.WaitForExit(10000)
      if (-not $t.Proc.HasExited) { $t.Proc.Kill() }
    }
    else { try { $t.Proc.Kill($true) } catch { $t.Proc.Kill() } }
  } catch { Write-Log ('Beenden fehlgeschlagen: ' + $_.Exception.Message) }
}

function Update-Tasks {
  foreach ($t in @($Tasks.Values)) {
    if ($t.Done) { continue }
    try {
      if (-not $t.StdinClosed -and $t.StdinTask.IsCompleted) {
        try { $t.Proc.StandardInput.Close() } catch {}
        $t.StdinClosed = $true
      }
      if (-not $t.Proc.HasExited) {
        if (((Get-Date) - $t.Started).TotalSeconds -gt $t.MaxSec) {
          Write-Log ('Lauf ' + $t.Id + ': Zeitlimit, wird beendet')
          $t.Reason = 'zeitlimit'
          Stop-TaskProcess $t
        }
        continue
      }
      if (-not ($t.CopyOut.IsCompleted -and $t.CopyErr.IsCompleted)) {
        if (-not $t.ExitSeen) { $t.ExitSeen = Get-Date }
        if (((Get-Date) - $t.ExitSeen).TotalSeconds -lt 10) { continue }
      }
      try { $t.OutFs.Flush(); $t.OutFs.Close() } catch {}
      try { $t.ErrFs.Flush(); $t.ErrFs.Close() } catch {}
      $t.ExitCode = $t.Proc.ExitCode
      $t.Done = $true
      Write-Log ('Lauf ' + $t.Id + ' beendet, Code ' + $t.ExitCode)

      # An older Claude Code may not know one of the newer options: start once more with the basic options only.
      if ($t.ExitCode -ne 0 -and -not $t.Minimal -and -not $t.Reason -and ((Get-Date) - $t.Started).TotalSeconds -lt 60) {
        $err = ''
        try { $err = Read-Text $t.ErrPath } catch {}
        if ($err -match 'unknown option|unrecognized option|Unknown argument|not valid JSON|invalid option') {
          Write-Log ('Lauf ' + $t.Id + ': Optionen nicht erkannt, neuer Versuch mit Grundoptionen')
          $t.RetryId = Start-ClaudeTask $t.Kind $t.Prompt $t.Schema $t.Model $t.Effort $true
        }
      }
    } catch { Write-Log ('Update-Tasks: ' + $_.Exception.Message) }
  }
}

function Select-UsefulLines([string]$text) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($line in $text.Split([char]10)) {
    if ($line.Length -eq 0) { continue }
    $head = $line
    if ($head.Length -gt 60) { $head = $head.Substring(0, 60) }
    if ($head -match '"type"\s*:\s*"user"') { continue }
    [void]$sb.Append($line.TrimEnd([char]13)).Append([char]10)
  }
  return $sb.ToString()
}

function Get-TaskPoll([string]$id, [long]$offset) {
  $t = $Tasks[$id]
  $r = [ordered]@{ known = [bool]$t; running = $false; done = $false; exitCode = $null; text = ''; offset = $offset; stderr = ''; retry = $null; reason = $null; seconds = 0 }
  $outPath = $null
  if ($t) {
    $outPath = $t.OutPath
    $r.running = -not $t.Done
    $r.done = $t.Done
    $r.exitCode = $t.ExitCode
    $r.retry = $t.RetryId
    $r.reason = $t.Reason
    $r.seconds = [int]((Get-Date) - $t.Started).TotalSeconds
  } elseif ($id -match '^[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$') {
    $p = [IO.Path]::Combine($RunsDir, $id, 'out.jsonl')
    if (Test-Path -LiteralPath $p) { $outPath = $p }
    $r.done = $true
  } else { $r.done = $true }

  if ($outPath -and (Test-Path -LiteralPath $outPath)) {
    $fs = [IO.File]::Open($outPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {
      $len = $fs.Length
      if ($offset -lt $len) {
        $max = [int][Math]::Min($len - $offset, 4MB)
        $buf = New-Object byte[] $max
        [void]$fs.Seek($offset, [IO.SeekOrigin]::Begin)
        $n = 0
        while ($n -lt $max) { $got = $fs.Read($buf, $n, $max - $n); if ($got -le 0) { break }; $n += $got }
        $cut = -1
        if ($n -gt 0) { $cut = [Array]::LastIndexOf($buf, [byte]10, $n - 1) }
        if ($r.done -and $n -eq ($len - $offset)) { $cut = $n - 1 }
        if ($cut -lt 0 -and $n -eq 4MB) { $cut = $n - 1 }
        if ($cut -ge 0) {
          $r.text = Select-UsefulLines ($Utf8.GetString($buf, 0, $cut + 1))
          $r.offset = $offset + $cut + 1
        }
      }
    } finally { $fs.Close() }
  }
  if ($t -and $t.Done) {
    try {
      $e = Read-Text $t.ErrPath
      if ($e.Length -gt 4000) { $e = $e.Substring($e.Length - 4000) }
      $r.stderr = $e
    } catch {}
  }
  return $r
}

# ---------- mail ----------
function Get-OutlookInfo {
  $info = [ordered]@{ klassisch = $false; profil = $false; neuesOutlook = $false; laeuft = $false }
  if (-not $OnWindows) { return $info }
  try { $info.klassisch = [bool]([Type]::GetTypeFromProgID('Outlook.Application')) } catch {}
  foreach ($v in @('16.0', '15.0')) {
    $k = 'HKCU:\Software\Microsoft\Office\' + $v + '\Outlook\Profiles'
    try { if ((Test-Path $k) -and (@(Get-ChildItem $k -ErrorAction SilentlyContinue).Count -gt 0)) { $info.profil = $true } } catch {}
    try {
      $u = (Get-ItemProperty -Path ('HKCU:\Software\Microsoft\Office\' + $v + '\Outlook\Preferences') -Name 'UseNewOutlook' -ErrorAction Stop).UseNewOutlook
      if ($u -eq 1) { $info.neuesOutlook = $true }
    } catch {}
  }
  try { $info.laeuft = [bool](Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue) } catch {}
  return $info
}

function Get-MailWeg {
  $s = Get-Settings
  if ($env:SPEDITIONS_MAIL_PROBE) { return 'probe' }
  if ($s -and $s.mailWeg) { return [string]$s.mailWeg }
  $o = Get-OutlookInfo
  if ($o.klassisch -and $o.profil -and -not $o.neuesOutlook) { return 'outlook' }
  return 'microsoft'
}

function Send-MailOutlook([string]$to, [string]$subject, [string]$body, [string]$from) {
  if (-not $OnWindows) { throw 'OUTLOOK_NUR_WINDOWS' }
  if (-not [Type]::GetTypeFromProgID('Outlook.Application')) { throw 'OUTLOOK_FEHLT' }
  if (-not (Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue)) {
    try { Start-Process -FilePath 'outlook.exe' } catch {}
    for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 500; if (Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue) { break } }
    Start-Sleep -Seconds 5
  }
  $ol = New-Object -ComObject Outlook.Application
  $mail = $ol.CreateItem(0)
  $mail.To = $to
  $mail.Subject = $subject
  $mail.Body = $body
  $konto = ''
  if ($from) {
    foreach ($acc in $ol.Session.Accounts) {
      if ([string]$acc.SmtpAddress -ieq $from) {
        [void]$mail.GetType().InvokeMember('SendUsingAccount', [Reflection.BindingFlags]::SetProperty, $null, $mail, @($acc))
        $konto = [string]$acc.SmtpAddress
        break
      }
    }
  }
  $mail.Send()
  try { $ol.Session.SendAndReceive($false) } catch {}
  try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($mail) } catch {}
  return $konto
}

function ConvertTo-Base64Url([byte[]]$b) { return [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function Get-MsClientId { $s = Get-Settings; if ($s -and $s.msClientId) { return [string]$s.msClientId }; return $MsDefaultClientId }

function Protect-Text([string]$plain) {
  if ($OnWindows) { return (ConvertFrom-SecureString (ConvertTo-SecureString $plain -AsPlainText -Force)) }
  return [Convert]::ToBase64String($Utf8.GetBytes($plain))
}
function Unprotect-Text([string]$enc) {
  if ($OnWindows) {
    $ss = ConvertTo-SecureString $enc.Trim()
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
  }
  return $Utf8.GetString([Convert]::FromBase64String($enc.Trim()))
}

function Save-MsTokens($r) {
  $script:MsAccess = [string]$r.access_token
  $script:MsAccessExp = (Get-Date).AddSeconds([int]$r.expires_in - 120)
  if ($r.refresh_token) { Write-Text $MsTokenFile (Protect-Text ([string]$r.refresh_token)) }
}

function Get-MsAccessToken {
  if ($script:MsAccess -and $script:MsAccessExp -gt (Get-Date)) { return $script:MsAccess }
  if (-not (Test-Path -LiteralPath $MsTokenFile)) { throw 'MICROSOFT_NICHT_VERBUNDEN' }
  $rt = Unprotect-Text (Read-Text $MsTokenFile)
  $body = 'client_id=' + (Get-MsClientId) + '&grant_type=refresh_token&refresh_token=' + [Uri]::EscapeDataString($rt) + '&scope=' + [Uri]::EscapeDataString($MsScopes)
  try {
    $r = Invoke-RestMethod -Method Post -Uri ($MsAuthority + '/token') -ContentType 'application/x-www-form-urlencoded' -Body $body -UseBasicParsing
  } catch { throw ('MICROSOFT_ANMELDUNG_ABGELAUFEN ' + (Get-ErrorText $_)) }
  Save-MsTokens $r
  return $script:MsAccess
}

function Get-MsInfo {
  $konto = ''
  if (Test-Path -LiteralPath $MsAccountFile) { try { $konto = (Read-Text $MsAccountFile).Trim() } catch {} }
  return [ordered]@{ verbunden = (Test-Path -LiteralPath $MsTokenFile); konto = $konto }
}

function Start-MsLogin {
  $vb = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($vb)
  $verifier = ConvertTo-Base64Url $vb
  $challenge = ConvertTo-Base64Url ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier)))
  $state = New-RandomHex 16
  $redirect = 'http://localhost:' + $Port
  $script:MsPending = @{ State = $state; Verifier = $verifier; Redirect = $redirect; Created = (Get-Date) }
  $q = 'client_id=' + (Get-MsClientId) + '&response_type=code&response_mode=query' +
  '&redirect_uri=' + [Uri]::EscapeDataString($redirect) +
  '&scope=' + [Uri]::EscapeDataString($MsScopes) +
  '&state=' + $state + '&code_challenge=' + $challenge + '&code_challenge_method=S256&prompt=select_account'
  return ($MsAuthority + '/authorize?' + $q)
}

function Complete-MsLogin($ctx) {
  $q = $ctx.Request.QueryString
  $msg = ''
  $ok = $false
  try {
    if ($q['error']) { throw ([string]$q['error'] + ': ' + [string]$q['error_description']) }
    if (-not $script:MsPending -or [string]$q['state'] -ne $script:MsPending.State) { throw 'ABGELAUFEN' }
    $body = 'client_id=' + (Get-MsClientId) + '&grant_type=authorization_code' +
    '&code=' + [Uri]::EscapeDataString([string]$q['code']) +
    '&redirect_uri=' + [Uri]::EscapeDataString($script:MsPending.Redirect) +
    '&code_verifier=' + $script:MsPending.Verifier +
    '&scope=' + [Uri]::EscapeDataString($MsScopes)
    $r = Invoke-RestMethod -Method Post -Uri ($MsAuthority + '/token') -ContentType 'application/x-www-form-urlencoded' -Body $body -UseBasicParsing
    Save-MsTokens $r
    $konto = ''
    try {
      $me = Invoke-RestMethod -Method Get -Uri 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName' -Headers @{ Authorization = 'Bearer ' + $script:MsAccess } -UseBasicParsing
      if ($me.mail) { $konto = [string]$me.mail } else { $konto = [string]$me.userPrincipalName }
    } catch {}
    Write-Text $MsAccountFile $konto
    $ok = $true
  } catch { $msg = Get-ErrorText $_; Write-Log ('Microsoft-Anmeldung: ' + $msg) }
  $script:MsPending = $null
  $back = '<p><a href="/#/einstellungen">Zur&uuml;ck zum Tool</a></p>'
  if ($ok) {
    Send-Page $ctx 'Verbunden' ('<h1>Verbunden &#10003;</h1><p>Die Anfragen k&ouml;nnen jetzt &uuml;ber Ihr Microsoft-365-Postfach gesendet werden. Sie k&ouml;nnen dieses Fenster schlie&szlig;en.</p>' + $back)
  } else {
    $hint = 'Bitte im Tool erneut auf &quot;Mit Microsoft anmelden&quot; klicken.'
    if ($msg -match 'AADSTS65001|AADSTS90094|AADSTS90008|admin|consent') { $hint = 'Ihre Firmen-IT muss diese Anmeldung zuerst freigeben. Bis dahin: im Tool unter Einstellungen den Versand &uuml;ber das Outlook-Programm w&auml;hlen.' }
    elseif ($msg -match 'AADSTS53003|AADSTS50158|Conditional') { $hint = 'Eine Sicherheitsregel Ihrer Firma blockiert diese Anmeldung. Bitte den Versand &uuml;ber das Outlook-Programm w&auml;hlen oder die IT fragen.' }
    Send-Page $ctx 'Anmeldung fehlgeschlagen' ('<h1>Anmeldung hat nicht geklappt</h1><p>' + $hint + '</p><p style="color:#5f6b64;font-size:14px">' + [Net.WebUtility]::HtmlEncode($msg) + '</p>' + $back)
  }
}

function Send-MailGraph([string]$to, [string]$subject, [string]$body) {
  $at = Get-MsAccessToken
  $msg = @{
    message = @{
      subject = $subject
      body = @{ contentType = 'Text'; content = $body }
      toRecipients = @(@{ emailAddress = @{ address = $to } })
    }
    saveToSentItems = $true
  }
  $json = ConvertTo-Json -InputObject $msg -Depth 10 -Compress
  try {
    [void](Invoke-RestMethod -Method Post -Uri 'https://graph.microsoft.com/v1.0/me/sendMail' -Headers @{ Authorization = 'Bearer ' + $at } -ContentType 'application/json; charset=utf-8' -Body ($Utf8.GetBytes($json)) -UseBasicParsing)
  } catch { throw ('MICROSOFT_SENDEN ' + (Get-ErrorText $_)) }
  return (Get-MsInfo).konto
}

function Send-MailProbe([string]$to, [string]$subject, [string]$body) {
  $dir = [IO.Path]::Combine($LocalDir, 'probe-mails')
  if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
  $name = (Get-Date).ToString('yyyyMMdd-HHmmss-fff') + '.eml'
  Write-Text ([IO.Path]::Combine($dir, $name)) ("To: $to`r`nSubject: $subject`r`nContent-Type: text/plain; charset=utf-8`r`n`r`n$body")
  return ('Probe ' + $name)
}

function Send-Mail([string]$to, [string]$subject, [string]$body) {
  if ($to -notmatch '^[^@\s;,<>"]+@[^@\s;,<>"]+\.[^@\s;,<>"]+$') { throw 'ADRESSE_UNGUELTIG' }
  if (-not $subject -or -not $body) { throw 'MAIL_LEER' }
  $subject = ($subject -replace '[\r\n]+', ' ').Trim()
  $body = ($body -replace "`r`n", "`n") -replace "`n", "`r`n"
  $weg = Get-MailWeg
  $s = Get-Settings
  $konto = ''
  switch ($weg) {
    'outlook' { $konto = Send-MailOutlook $to $subject $body ([string]$s.email) }
    'microsoft' { $konto = Send-MailGraph $to $subject $body }
    'probe' { $konto = Send-MailProbe $to $subject $body }
    default { throw 'MAILWEG_UNBEKANNT' }
  }
  Write-Log ("Mail an $to ueber $weg gesendet")
  return [ordered]@{ ok = $true; weg = $weg; konto = $konto; zeit = (Get-Date).ToString('o') }
}

# ---------- updates and wishes ----------
function ConvertTo-IsoText($v) {
  if ($v -is [datetime]) { return $v.ToString('s') }
  return [string]$v
}

function Get-UpdateStatus {
  $r = [ordered]@{ version = $Version; aktiv = $UpdateLoaded; verfuegbar = ''; notizen = @(); geprueft = ''; pruefFehler = ''; hinweis = $null; vorherige = '' }
  if (-not $UpdateLoaded) { return $r }
  try {
    $st = Read-UpdateJson $LocalDir 'stand.json'
    if ($st) {
      $r.geprueft = ConvertTo-IsoText $st.geprueft
      if (-not $st.ok) { $r.pruefFehler = [string]$st.fehler }
      elseif ((Test-NewerVersion ([string]$st.neueste) $Version) -and -not ((Get-SkippedVersions $LocalDir) -contains [string]$st.neueste)) {
        $r.verfuegbar = [string]$st.neueste
        $r.notizen = @($st.notizen | Where-Object { $_ } | ForEach-Object { [string]$_ })
      }
    }
  } catch {}
  try { $r.hinweis = Read-UpdateJson $LocalDir 'hinweis.json' } catch {}
  try {
    $alt = [IO.Path]::Combine((Split-Path -Parent $AppDir), 'app.alt')
    if (Test-Path -LiteralPath ([IO.Path]::Combine($alt, 'server.ps1'))) {
      $v = Get-AppVersion $alt
      if ($v -ne '0.0.0' -and (Test-NewerVersion $Version $v)) { $r.vorherige = $v }
    }
  } catch {}
  return $r
}

# Starts start.ps1 (install the new version, or go back to the previous one) and lets this server end.
function Start-UpdateRestart([bool]$zurueck) {
  $exe = (Get-Process -Id $PID).Path
  $start = [IO.Path]::Combine($AppDir, 'start.ps1')
  $a = '-File "' + $start + '" -WartePid ' + $PID + ' -OhneBrowser'
  if ($zurueck) { $a = $a + ' -Zurueck' } else { $a = $a + ' -Update' }
  if ($OnWindows) {
    Start-Process -FilePath $exe -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden ' + $a) -WindowStyle Hidden | Out-Null
  } else {
    # Only for testing on a Mac: detached from this server, output into a file
    $out = [IO.Path]::Combine($LocalDir, 'neustart-ausgabe.txt')
    $null = & /bin/sh -c ('exec "' + $exe + '" -NoProfile ' + $a + ' >>"' + $out + '" 2>&1 </dev/null &')
  }
}

# A wish or a problem report from the user to the person who looks after the tool.
function Send-Wunsch([string]$an, [string]$text, [bool]$protokoll) {
  $text = ([string]$text).Trim()
  if (-not $text) { throw 'WUNSCH_LEER' }
  if ($text.Length -gt 20000) { $text = $text.Substring(0, 20000) }
  $nl = "`n"
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append($text).Append($nl).Append($nl)
  [void]$sb.Append('--').Append($nl)
  [void]$sb.Append('Gesendet aus dem Speditions-Tool, Version ' + $Version).Append($nl)
  if ($protokoll) {
    try { [void]$sb.Append('Mailversand: ' + (Get-MailWeg)).Append($nl) } catch {}
    [void]$sb.Append('PowerShell ' + $PSVersionTable.PSVersion.ToString() + ', ' + [Environment]::OSVersion.VersionString).Append($nl)
    try {
      if (Test-Path -LiteralPath $LogFile) {
        $lines = [IO.File]::ReadAllLines($LogFile, $Utf8)
        $from = [Math]::Max(0, $lines.Length - 40)
        [void]$sb.Append($nl).Append('Letzte Eintraege im Protokoll:').Append($nl)
        for ($i = $from; $i -lt $lines.Length; $i++) { [void]$sb.Append($lines[$i]).Append($nl) }
      }
    } catch {}
  }
  return (Send-Mail $an 'Speditions-Tool: Wunsch oder Problem' $sb.ToString())
}

# ---------- status ----------
function Get-Status {
  $claude = Find-Claude
  return [ordered]@{
    app = 'speditions-tool'; version = $Version; port = $Port; windows = $OnWindows
    datenOrdner = $DataDir
    claude = [ordered]@{ gefunden = [bool]$claude; pfad = [string]$claude }
    outlook = (Get-OutlookInfo)
    microsoft = (Get-MsInfo)
    mailWeg = (Get-MailWeg)
    probe = [bool]$env:SPEDITIONS_MAIL_PROBE
    update = (Get-UpdateStatus)
  }
}

# ---------- API ----------
function Invoke-Api($ctx, [string]$path, [string]$method) {
  $req = $ctx.Request
  switch ($path) {
    '/api/status' { Send-Json $ctx (Get-Status); return }
    '/api/settings' {
      if ($method -eq 'POST') {
        $b = Read-Body $ctx
        $null = $b | ConvertFrom-Json
        Write-Text $SettingsFile $b
        Send-Json $ctx @{ ok = $true }
        return
      }
      Send-RawJson $ctx (Get-SettingsJson); return
    }
    '/api/jobs' { Send-Json $ctx @{ jobs = (Get-JobList) }; return }
    '/api/job' {
      if ($method -eq 'POST') {
        $b = Read-Body $ctx
        $j = $b | ConvertFrom-Json
        $id = [string]$j.id
        if (-not (Test-JobId $id)) { throw 'UNGUELTIGE_ID' }
        Write-Text ([IO.Path]::Combine($JobsDir, $id + '.json')) $b
        Send-Json $ctx @{ ok = $true; id = $id }
        return
      }
      $id = [string]$req.QueryString['id']
      if (-not (Test-JobId $id)) { Send-Json $ctx @{ fehler = 'UNGUELTIGE_ID' } 400; return }
      $p = [IO.Path]::Combine($JobsDir, $id + '.json')
      if (-not (Test-Path -LiteralPath $p)) { Send-Json $ctx @{ fehler = 'NICHT_GEFUNDEN' } 404; return }
      Send-RawJson $ctx (Read-Text $p); return
    }
    '/api/claude/start' {
      $b = (Read-Body $ctx) | ConvertFrom-Json
      $kind = [string]$b.kind
      $model = [string]$b.model
      if ($model -and $model -notmatch '^(opus|sonnet|haiku|claude-[a-z0-9.-]+)$') { throw 'MODELL_UNGUELTIG' }
      $effort = [string]$b.effort
      if ($effort -and $effort -notmatch '^(low|medium|high|xhigh|max)$') { $effort = '' }
      $schema = [string]$b.schema
      if ($schema) {
        $null = $schema | ConvertFrom-Json
        if ($schema -match '[&|<>^%]') { $schema = '' }
      }
      $id = Start-ClaudeTask $kind ([string]$b.prompt) $schema $model $effort $false
      Send-Json $ctx @{ ok = $true; task = $id }
      return
    }
    '/api/claude/anmeldung' { Send-Json $ctx (Get-ClaudeAnmeldung); return }
    '/api/claude/anmelden' { Start-ClaudeLogin; Send-Json $ctx @{ ok = $true }; return }
    '/api/claude/poll' {
      $off = 0L
      [void][long]::TryParse([string]$req.QueryString['offset'], [ref]$off)
      Send-Json $ctx (Get-TaskPoll ([string]$req.QueryString['task']) $off)
      return
    }
    '/api/claude/stop' {
      $b = (Read-Body $ctx) | ConvertFrom-Json
      $t = $Tasks[[string]$b.task]
      if ($t -and -not $t.Done) { $t.Reason = 'abgebrochen'; Stop-TaskProcess $t }
      Send-Json $ctx @{ ok = $true }
      return
    }
    '/api/mail/send' {
      $b = (Read-Body $ctx) | ConvertFrom-Json
      try { Send-Json $ctx (Send-Mail ([string]$b.to) ([string]$b.subject) ([string]$b.body)) }
      catch { $m = Get-ErrorText $_; Write-Log ('Mail an ' + [string]$b.to + ' fehlgeschlagen: ' + $m); Send-Json $ctx ([ordered]@{ ok = $false; fehler = $m }) }
      return
    }
    '/api/microsoft/login' { Send-Json $ctx @{ ok = $true; url = (Start-MsLogin) }; return }
    '/api/microsoft/logout' {
      foreach ($f in @($MsTokenFile, $MsAccountFile)) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force } }
      $script:MsAccess = $null
      Send-Json $ctx @{ ok = $true }
      return
    }
    '/api/open-folder' {
      if ($OnWindows) { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $DataDir + '"') }
      else { Start-Process -FilePath 'open' -ArgumentList $DataDir }
      Send-Json $ctx @{ ok = $true }
      return
    }
    '/api/update/pruefen' {
      if (-not $UpdateLoaded) { throw 'UPDATE_NICHT_VERFUEGBAR' }
      Save-UpdateJson $LocalDir 'stand.json' (Get-UpdateInfo $AppDir $LocalDir 20000)
      $script:NextUpdateCheck = (Get-Date).AddHours(12)
      Send-Json $ctx (Get-UpdateStatus)
      return
    }
    '/api/update/installieren' {
      if (-not $UpdateLoaded) { throw 'UPDATE_NICHT_VERFUEGBAR' }
      $b = (Read-Body $ctx) | ConvertFrom-Json
      foreach ($t in @($Tasks.Values)) { if (-not $t.Done) { throw 'ERST_SUCHE_ABWARTEN' } }
      $zurueck = [bool]$b.zurueck
      Start-UpdateRestart $zurueck
      if ($zurueck) { Write-Log 'Neustart: zurueck zur vorherigen Version' } else { Write-Log 'Neustart: neue Version installieren' }
      Send-Json $ctx @{ ok = $true }
      $script:Running = $false
      return
    }
    '/api/update/hinweis-weg' {
      if ($UpdateLoaded) { Remove-UpdateJson $LocalDir 'hinweis.json' }
      Send-Json $ctx @{ ok = $true }
      return
    }
    '/api/wunsch' {
      $b = (Read-Body $ctx) | ConvertFrom-Json
      try { Send-Json $ctx (Send-Wunsch ([string]$b.an) ([string]$b.text) ([bool]$b.protokoll)) }
      catch { $m = Get-ErrorText $_; Write-Log ('Wunsch an ' + [string]$b.an + ' nicht gesendet: ' + $m); Send-Json $ctx ([ordered]@{ ok = $false; fehler = $m }) }
      return
    }
    '/api/quit' {
      Send-Json $ctx @{ ok = $true }
      $script:Running = $false
      return
    }
    default { Send-Json $ctx @{ fehler = 'NICHT_GEFUNDEN' } 404 }
  }
}

function Invoke-Request($ctx) {
  $req = $ctx.Request
  $path = $req.Url.AbsolutePath
  $hostName = $req.Url.Host
  if ($hostName -ne 'localhost' -and $hostName -ne '127.0.0.1') { Send-Text $ctx 403 'text/plain' 'forbidden'; return }
  if ($path -eq '/api/ping') { Send-Json $ctx ([ordered]@{ app = 'speditions-tool'; version = $Version; update = $UpdateLoaded }); return }
  $script:LastRequest = Get-Date
  if ($path -eq '/' -or $path -eq '/index.html') {
    if ($req.QueryString['code'] -or $req.QueryString['error']) { Complete-MsLogin $ctx; return }
    $html = Read-Text ([IO.Path]::Combine($UiDir, 'index.html'))
    Send-Text $ctx 200 'text/html; charset=utf-8' ($html.Replace('__TOKEN__', $Token))
    return
  }
  if ($path.StartsWith('/ui/')) { Send-File $ctx $UiDir $path.Substring(4); return }
  if ($path.StartsWith('/prompts/')) { Send-File $ctx $PromptDir $path.Substring(9); return }
  if ($path -eq '/anleitung') { Send-File $ctx (Split-Path -Parent $AppDir) 'Anleitung.html'; return }
  if ($path.StartsWith('/api/')) {
    if ([string]$req.Headers['X-Tool-Token'] -ne $Token) { Send-Json $ctx @{ fehler = 'TOKEN' } 403; return }
    $origin = [string]$req.Headers['Origin']
    if ($origin -and $origin -ne ('http://localhost:' + $Port) -and $origin -ne ('http://127.0.0.1:' + $Port)) { Send-Json $ctx @{ fehler = 'ORIGIN' } 403; return }
    try { Invoke-Api $ctx $path $req.HttpMethod }
    catch {
      $m = Get-ErrorText $_
      Write-Log ("API $path : $m")
      try { Send-Json $ctx ([ordered]@{ ok = $false; fehler = $m }) 500 } catch {}
    }
    return
  }
  if ($path -eq '/favicon.ico') { Send-Bytes $ctx 204 'image/x-icon' (New-Object byte[] 0); return }
  Send-Text $ctx 404 'text/plain; charset=utf-8' 'nicht gefunden'
}

# ---------- start ----------
$PortFile = [IO.Path]::Combine($LocalDir, 'port.txt')
if (Test-Path -LiteralPath $PortFile) {
  $old = ''
  try { $old = (Read-Text $PortFile).Trim() } catch {}
  if ($old -match '^[0-9]+$' -and (Test-ToolPort $old)) {
    Write-Log "Laeuft bereits auf Port $old"
    if (-not $env:SPEDITIONS_NO_BROWSER) { Start-Process ('http://localhost:' + $old + '/') }
    exit 0
  }
}
$Listener = $null
$Port = 0
foreach ($p in $Ports) {
  $l = New-Object System.Net.HttpListener
  $l.Prefixes.Add('http://localhost:' + $p + '/')
  try { $l.Start(); $Listener = $l; $Port = $p; break }
  catch { Write-Log ("Port $p belegt: " + $_.Exception.Message); try { $l.Close() } catch {} }
}
if (-not $Listener) { Write-Log 'Kein freier Port gefunden'; exit 1 }

$Token = New-RandomHex 24
Write-Text $PortFile ([string]$Port)
Install-Vorlagen

# While the tool stays open for days, look for a new version every 12 hours (start.ps1 looks at every start).
$script:NextUpdateCheck = (Get-Date).AddMinutes(2)
if ($UpdateLoaded) {
  try {
    $st0 = Read-UpdateJson $LocalDir 'stand.json'
    if ($st0 -and $st0.geprueft) {
      $g = $st0.geprueft
      if ($g -is [datetime]) { $t0 = $g } else { $t0 = [datetime]::ParseExact([string]$g, 's', [Globalization.CultureInfo]::InvariantCulture) }
      if (((Get-Date) - $t0).TotalHours -lt 12) { $script:NextUpdateCheck = $t0.AddHours(12) }
    }
  } catch {}
}
Write-Log ("Server $Version gestartet auf Port $Port, Daten: $DataDir")
if (-not $env:SPEDITIONS_NO_BROWSER) { try { Start-Process ('http://localhost:' + $Port + '/') } catch {} }

try {
  while ($script:Running) {
    $next = $Listener.GetContextAsync()
    while (-not $next.Wait(1000)) {
      Update-Tasks
      $busy = $false
      foreach ($t in @($Tasks.Values)) { if (-not $t.Done) { $busy = $true } }
      if (-not $busy -and ((Get-Date) - $script:LastRequest).TotalHours -gt 8) { Write-Log 'Lange keine Nutzung, Server beendet sich'; $script:Running = $false }
      if ($UpdateLoaded -and -not $env:SPEDITIONS_KEIN_UPDATE -and -not $busy -and $script:Running -and (Get-Date) -gt $script:NextUpdateCheck) {
        $script:NextUpdateCheck = (Get-Date).AddHours(12)
        try { Save-UpdateJson $LocalDir 'stand.json' (Get-UpdateInfo $AppDir $LocalDir 8000) } catch {}
      }
      if (-not $script:Running) { break }
    }
    if (-not $script:Running) { break }
    $ctx = $next.Result
    try { Invoke-Request $ctx }
    catch {
      Write-Log ('Anfrage-Fehler: ' + $_.Exception.Message)
      try { $ctx.Response.StatusCode = 500; $ctx.Response.Close() } catch {}
    }
    Update-Tasks
  }
} finally {
  foreach ($t in @($Tasks.Values)) { if (-not $t.Done) { Stop-TaskProcess $t } }
  try { $Listener.Stop(); $Listener.Close() } catch {}
  try { if ((Test-Path -LiteralPath $PortFile) -and (Read-Text $PortFile).Trim() -eq [string]$Port) { Remove-Item -LiteralPath $PortFile -Force } } catch {}
  Write-Log 'Server beendet'
}
