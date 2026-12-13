#requires -Version 5.1
<#
  Speditions-Anfragen: updates.
  Loaded by start.ps1 (check and install when the tool starts) and by server.ps1
  (check from the settings page). Defines functions only.

  A new version is installed only if
  - its description (update.json) is signed with one of the keys below
    (the private key stays with the person who looks after the tool), and
  - the downloaded package has exactly the checksum written in that description.
  The program folder "app" is swapped as a whole; the previous version stays in "app.alt".
  The user's data (Documents\Speditions-Tool and %LOCALAPPDATA%\Speditions-Tool) is never touched.

  Keep this file ASCII-only: Windows PowerShell reads files without BOM as ANSI.
#>

$UpdateUrl = 'https://github.com/lootstorys/speditions-anfragen/releases/latest/download/update.json'
if ($env:SPEDITIONS_UPDATE_URL) { $UpdateUrl = $env:SPEDITIONS_UPDATE_URL }

# Public keys (RSA, modulus and exponent in base64). More than one key allows a later change of key.
$UpdateKeys = @(
  @{
    Name = 'haupt'
    Exponent = 'AQAB'
    Modulus = '11o18+RUAzkxKxQOyU+n4wgLwU3CfX8K/rVuEl+qqALi5SAGFi0JBs9n2T/xZayeT1cvImacJdeWL8RK5kgobLmW/up/p+fSklXijfdMG5Wq5aZ5cJUZ0eiB+hGkK3lW6R0DykJgoEX6XOqpCP751HzJ0B7QHkGJyTVDmrYU5ZB4Hr5lFaLggB0A178mNaaL2CZRBKlZrIGd2/MHbXHQNVC/a9gJUtpVN8Ys+f5St00vi0i6oxRHlOy+5q4MXYKaATPJkMJHwB5SMyxPySIiWChlCfDkqZjJFbuq0cHk/w+G2npr16oFX3wCMzD8M9oHP0FZDV936jfAktCt11xekQtOjunay7qE5X/yWdatCmz7QN/l1vKQg+AFkmJNe82i0v4aouqmYncIvvU4fSCiuu74m96mPhJfcnce6J0Ly1p8I4J8N1PjgSP3NkYTBLth+QwnVjzqSIGemS1VDVrfuwc6m6AhqBhlYHQtHlJAzanFBZWu1NzQkDW0pwjZnp0F'
  }
)

function Get-UpdateUtf8 { return (New-Object System.Text.UTF8Encoding($false)) }

function Write-UpdateLog([string]$LogFile, [string]$Message) {
  if (-not $LogFile) { return }
  try { [IO.File]::AppendAllText($LogFile, (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Message + [Environment]::NewLine, (Get-UpdateUtf8)) } catch {}
}

function Get-UpdateDir([string]$LocalDir) {
  $d = [IO.Path]::Combine($LocalDir, 'update')
  if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Path $d -Force) }
  return $d
}

# Version of an app folder, from its version.json ('0.0.0' if missing).
function Get-AppVersion([string]$AppDir) {
  try {
    $p = [IO.Path]::Combine($AppDir, 'version.json')
    $j = [IO.File]::ReadAllText($p, (Get-UpdateUtf8)) | ConvertFrom-Json
    $v = [string]$j.version
    if ($v -match '^[0-9]+\.[0-9]+\.[0-9]+$') { return $v }
  } catch {}
  return '0.0.0'
}

function Test-NewerVersion([string]$Candidate, [string]$Current) {
  try { return ([version]$Candidate -gt [version]$Current) } catch { return $false }
}

# Downloads a URL into memory (follows redirects, uses the Windows proxy, stops after $MaxBytes).
function Get-UpdateBytes([string]$Url, [int]$TimeoutMs, [long]$MaxBytes) {
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
  $rq = [Net.HttpWebRequest]::Create($Url)
  $rq.Timeout = $TimeoutMs
  $rq.ReadWriteTimeout = $TimeoutMs
  $rq.AllowAutoRedirect = $true
  $rq.UserAgent = 'speditions-tool-update'
  try { if ($rq.Proxy) { $rq.Proxy.Credentials = [Net.CredentialCache]::DefaultCredentials } } catch {}
  $rs = $rq.GetResponse()
  try {
    $st = $rs.GetResponseStream()
    $ms = New-Object System.IO.MemoryStream
    $buf = New-Object byte[] 65536
    while ($true) {
      $n = $st.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      $ms.Write($buf, 0, $n)
      if ($ms.Length -gt $MaxBytes) { throw 'UPDATE_ZU_GROSS' }
    }
    return , ($ms.ToArray())
  } finally { $rs.Close() }
}

function Get-Sha256Hex([byte[]]$Bytes) {
  $h = [Security.Cryptography.SHA256]::Create()
  try { return (([BitConverter]::ToString($h.ComputeHash($Bytes))) -replace '-', '').ToLowerInvariant() }
  finally { try { $h.Dispose() } catch {} }
}

# Returns the name of the key that made the signature, or $null.
function Test-UpdateSignature([byte[]]$Data, [byte[]]$Signature) {
  foreach ($k in $UpdateKeys) {
    $rsa = $null
    try {
      $p = New-Object System.Security.Cryptography.RSAParameters
      $p.Modulus = [Convert]::FromBase64String([string]$k.Modulus)
      $p.Exponent = [Convert]::FromBase64String([string]$k.Exponent)
      # Windows: RSACng (CNG, handles SHA-256 everywhere). Elsewhere: the platform's RSA.
      try { $rsa = New-Object System.Security.Cryptography.RSACng -ErrorAction Stop } catch { $rsa = $null }
      if (-not $rsa) { $rsa = [System.Security.Cryptography.RSA]::Create() }
      $rsa.ImportParameters($p)
      $ok = $rsa.VerifyData($Data, $Signature, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
      if ($ok) { return [string]$k.Name }
    } catch {
    } finally { if ($rsa) { try { $rsa.Dispose() } catch {} } }
  }
  return $null
}

function Get-SkippedVersions([string]$LocalDir) {
  $f = [IO.Path]::Combine($LocalDir, 'update', 'uebersprungen.txt')
  if (-not (Test-Path -LiteralPath $f)) { return @() }
  return @([IO.File]::ReadAllLines($f) | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

function Add-SkippedVersion([string]$LocalDir, [string]$Version) {
  $d = Get-UpdateDir $LocalDir
  [IO.File]::AppendAllText([IO.Path]::Combine($d, 'uebersprungen.txt'), $Version + [Environment]::NewLine)
}

# Reads update.json, checks the signature and compares with the installed version.
function Get-UpdateInfo([string]$AppDir, [string]$LocalDir, [int]$TimeoutMs) {
  $r = [ordered]@{
    ok = $false; aktuell = (Get-AppVersion $AppDir); neueste = ''; neuer = $false; uebersprungen = $false
    notizen = @(); datum = ''; zip = ''; sha256 = ''; groesse = 0; schluessel = ''; fehler = ''; geprueft = (Get-Date).ToString('s')
  }
  try {
    $raw = Get-UpdateBytes $UpdateUrl $TimeoutMs 262144
    $outer = (Get-UpdateUtf8).GetString($raw) | ConvertFrom-Json
    $data = [Convert]::FromBase64String([string]$outer.daten)
    $sig = [Convert]::FromBase64String([string]$outer.signatur)
    $key = Test-UpdateSignature $data $sig
    if (-not $key) { throw 'UPDATE_SIGNATUR_UNGUELTIG' }
    $m = (Get-UpdateUtf8).GetString($data) | ConvertFrom-Json
    if ([string]$m.app -ne 'speditions-tool') { throw 'UPDATE_FALSCHES_PROGRAMM' }
    $v = [string]$m.version
    if ($v -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'UPDATE_VERSION_UNGUELTIG' }
    $zip = [string]$m.zip
    if ($zip -notmatch '^https://' -and $zip -notmatch '^http://(localhost|127\.0\.0\.1)(:[0-9]+)?/') { throw 'UPDATE_ADRESSE_UNGUELTIG' }
    $sha = ([string]$m.sha256).ToLowerInvariant()
    if ($sha -notmatch '^[0-9a-f]{64}$') { throw 'UPDATE_PRUEFSUMME_UNGUELTIG' }
    $r.neueste = $v
    $r.zip = $zip
    $r.sha256 = $sha
    $r.groesse = [long]$m.groesse
    $r.datum = [string]$m.datum
    $r.schluessel = $key
    $r.notizen = @($m.neu | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $r.uebersprungen = ((Get-SkippedVersions $LocalDir) -contains $v)
    $r.neuer = (Test-NewerVersion $v $r.aktuell) -and -not $r.uebersprungen
    $r.ok = $true
  } catch {
    $r.fehler = [string]$_.Exception.Message
  }
  return $r
}

function Save-UpdateJson([string]$LocalDir, [string]$Name, $Object) {
  $d = Get-UpdateDir $LocalDir
  [IO.File]::WriteAllText([IO.Path]::Combine($d, $Name), (ConvertTo-Json -InputObject $Object -Depth 6), (Get-UpdateUtf8))
}

function Read-UpdateJson([string]$LocalDir, [string]$Name) {
  $p = [IO.Path]::Combine($LocalDir, 'update', $Name)
  if (-not (Test-Path -LiteralPath $p)) { return $null }
  try { return ([IO.File]::ReadAllText($p, (Get-UpdateUtf8)) | ConvertFrom-Json) } catch { return $null }
}

function Remove-UpdateJson([string]$LocalDir, [string]$Name) {
  $p = [IO.Path]::Combine($LocalDir, 'update', $Name)
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
}

# Only one start may install at a time. Returns an open file (keep it until done) or $null.
function Lock-Update([string]$LocalDir) {
  $f = [IO.Path]::Combine((Get-UpdateDir $LocalDir), 'sperre.lock')
  try { return [IO.File]::Open($f, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) } catch { return $null }
}

function Move-FolderWithRetry([string]$From, [string]$To) {
  # A virus scanner or an open Explorer window may hold a file for a moment.
  for ($i = 1; $i -le 8; $i++) {
    try { [IO.Directory]::Move($From, $To); return }
    catch { if ($i -eq 8) { throw }; Start-Sleep -Milliseconds 750 }
  }
}

function Remove-FolderQuiet([string]$Path) {
  for ($i = 1; $i -le 4; $i++) {
    try { if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }; return } catch { Start-Sleep -Milliseconds 500 }
  }
}

function Set-FolderHidden([string]$Path) {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
  try { $i = Get-Item -LiteralPath $Path -Force; $i.Attributes = $i.Attributes -bor [IO.FileAttributes]::Hidden } catch {}
}

# Unpacks a ZIP file; refuses entries that would land outside the target folder.
function Expand-UpdateZip([string]$ZipPath, [string]$Destination) {
  try { Add-Type -AssemblyName System.IO.Compression } catch {}
  try { Add-Type -AssemblyName System.IO.Compression.FileSystem } catch {}
  $sep = [IO.Path]::DirectorySeparatorChar
  $root = [IO.Path]::GetFullPath($Destination).TrimEnd($sep) + $sep
  [void](New-Item -ItemType Directory -Path $root -Force)
  $zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
  try {
    foreach ($e in $zip.Entries) {
      $name = ([string]$e.FullName).Replace('\', '/')
      if ($name.EndsWith('/') -or -not $e.Name) { continue }
      $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name.Replace('/', [string]$sep)))
      if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw 'UPDATE_PAKET_UNGUELTIG' }
      $dir = [IO.Path]::GetDirectoryName($target)
      if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $target, $true)
    }
  } finally { $zip.Dispose() }
}

# Downloads and checks the package, then swaps the app folder. The old one is kept in app.alt.
# Throws on any problem; the installed version stays as it was then.
function Install-UpdatePackage([string]$ToolDir, $Info, [string]$LogFile) {
  $app = [IO.Path]::Combine($ToolDir, 'app')
  $alt = [IO.Path]::Combine($ToolDir, 'app.alt')
  $tmp = [IO.Path]::Combine($ToolDir, 'update-tmp')
  try {
    $bytes = Get-UpdateBytes ([string]$Info.zip) 90000 (50MB)
    if ((Get-Sha256Hex $bytes) -ne [string]$Info.sha256) { throw 'UPDATE_PRUEFSUMME_FALSCH' }
    Remove-FolderQuiet $tmp
    [void](New-Item -ItemType Directory -Path $tmp -Force)
    Set-FolderHidden $tmp
    $zipPath = [IO.Path]::Combine($tmp, 'paket.zip')
    [IO.File]::WriteAllBytes($zipPath, $bytes)
    $out = [IO.Path]::Combine($tmp, 'inhalt')
    Expand-UpdateZip $zipPath $out
    $newApp = [IO.Path]::Combine($out, 'app')
    foreach ($rel in @('server.ps1', 'start.ps1', 'update.ps1', 'version.json', 'ui/index.html', 'ui/app.js', 'ui/style.css')) {
      $f = [IO.Path]::Combine($newApp, $rel.Replace('/', [string][IO.Path]::DirectorySeparatorChar))
      if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw ('UPDATE_PAKET_UNVOLLSTAENDIG ' + $rel) }
    }
    if ((Get-AppVersion $newApp) -ne [string]$Info.neueste) { throw 'UPDATE_VERSION_PASST_NICHT' }
    # Templates for the first start (only in the package from the first installation) stay.
    $oldVorlagen = [IO.Path]::Combine($app, 'vorlagen')
    $newVorlagen = [IO.Path]::Combine($newApp, 'vorlagen')
    if ((Test-Path -LiteralPath $oldVorlagen) -and -not (Test-Path -LiteralPath $newVorlagen)) {
      Copy-Item -LiteralPath $oldVorlagen -Destination $newVorlagen -Recurse
    }
    Remove-FolderQuiet $alt
    if (Test-Path -LiteralPath $alt) { throw 'UPDATE_ALTER_ORDNER_BELEGT' }
    Move-FolderWithRetry $app $alt
    try { Move-FolderWithRetry $newApp $app }
    catch {
      $err = $_
      Move-FolderWithRetry $alt $app
      throw $err
    }
    Set-FolderHidden $alt
    $guide = [IO.Path]::Combine($out, 'Anleitung.html')
    if (Test-Path -LiteralPath $guide) { try { Copy-Item -LiteralPath $guide -Destination ([IO.Path]::Combine($ToolDir, 'Anleitung.html')) -Force } catch {} }
    Write-UpdateLog $LogFile ('Version ' + $Info.neueste + ' installiert, vorherige Version in app.alt')
  } finally {
    Remove-FolderQuiet $tmp
  }
}

# Swaps app and app.alt (back to the previous version). Throws if there is none.
function Switch-ToPreviousVersion([string]$ToolDir) {
  $app = [IO.Path]::Combine($ToolDir, 'app')
  $alt = [IO.Path]::Combine($ToolDir, 'app.alt')
  $swap = [IO.Path]::Combine($ToolDir, 'app.tausch')
  if (-not (Test-Path -LiteralPath ([IO.Path]::Combine($alt, 'server.ps1')))) { throw 'KEINE_VORHERIGE_VERSION' }
  Remove-FolderQuiet $swap
  Move-FolderWithRetry $app $swap
  try { Move-FolderWithRetry $alt $app }
  catch {
    $err = $_
    Move-FolderWithRetry $swap $app
    throw $err
  }
  Move-FolderWithRetry $swap $alt
  Set-FolderHidden $alt
}
