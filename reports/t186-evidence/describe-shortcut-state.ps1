<#
t186 (corrected in t187) — read-only state collector for the delivered Windows Qt
shortcut. It only reads: it never writes into the install, never installs, never
launches the app.

Paths corrected in t187: the desktop user data directory is
`%APPDATA%\Deepseek Harness EAC` (lib/desktop/platform.ts:89-93, overridable with
`--user-data-dir`), NOT `%LOCALAPPDATA%` — the latter is the dpx product root
(lib/desktop/environment.ts:130) and holds no desktop log.

    powershell -NoProfile -ExecutionPolicy Bypass -File describe-shortcut-state.ps1

Optional arguments:
    -InstallDir     "D:\EAC Qt"   install root (default: %ProgramFiles%\EAC Qt)
    -UserDataDir    "D:\ud"       desktop user data dir (default: %APPDATA%\Deepseek Harness EAC)
    -LogTail        120            lines of the desktop kernel log to show
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'EAC Qt'),
  [string]$UserDataDir = '',
  [int]$LogTail = 120
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Section([string]$title) { Write-Output ''; Write-Output "== $title ==" }
function Show([string]$label, $value) { Write-Output ("{0,-34} {1}" -f $label, $value) }

function Get-Sha256([string]$path) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  try { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() } catch { return $null }
}

function Show-Pinned([string]$label, [string]$path, [string]$expected) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    Show $label 'MISSING'
    return
  }
  $item = Get-Item -LiteralPath $path
  $actual = Get-Sha256 $path
  $verdict = if ($actual -eq $expected) { 'match' } else { 'DIFFERS from the verified payload' }
  Show $label ("{0} bytes  {1}  ({2})" -f $item.Length, $actual, $verdict)
}

# Desktop user data dir: --user-data-dir wins, else createDesktopPlatform().userDataDir()
# = %APPDATA%\Deepseek Harness EAC on Windows (platform.ts:89-93). This is where
# settings.json and logs\dsh-web.log live. %LOCALAPPDATA%\Deepseek Harness EAC is the
# dpx product root (environment.ts:130) and is a different tree.
$userData = if ($UserDataDir) { $UserDataDir } else { Join-Path $env:APPDATA 'Deepseek Harness EAC' }
$dshHome  = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome 'profiles\web-desktop'
$logsDir = Join-Path $userData 'logs'
$webLog = Join-Path $logsDir 'dsh-web.log'

Section 'collector'
Show 'script' 't186 read-only state collector (writes nothing)'
Show 'when' (Get-Date).ToString('s')
Show 'host' ("{0} {1}" -f $env:COMPUTERNAME, [System.Environment]::OSVersion.VersionString)
Show 'user' ("{0}  (admin: {1})" -f $env:USERNAME, ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))

Section 'user data root (where settings.json and the kernel log live)'
Show 'user data dir' $userData
Show '  default (no --user-data-dir)' (Join-Path $env:APPDATA 'Deepseek Harness EAC')
Show '  dpx product root (different tree)' (Join-Path $env:LOCALAPPDATA 'Deepseek Harness EAC')

Section 'install root'
Show 'InstallDir' $InstallDir
Show 'exists' (Test-Path -LiteralPath $InstallDir -PathType Container)
if (Test-Path -LiteralPath $InstallDir -PathType Container) {
  Get-ChildItem -LiteralPath $InstallDir -Force |
    ForEach-Object { Show ('  ' + $_.Name) $(if ($_.PSIsContainer) { '<dir>' } else { "$($_.Length) bytes" }) }
}

Section 'pinned payload files (sha256 vs the verified candidate)'
Show-Pinned 'EAC-Qt.exe (shortcut target)' (Join-Path $InstallDir 'EAC-Qt.exe') '103420dc7b0b347e1f6abb76f0dab4ad7d32804e04e03cee2492b4cc1618519c'
Show-Pinned 'node\node.exe' (Join-Path $InstallDir 'node\node.exe') '995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362'
Show-Pinned 'dsh-desktop\scripts\desktop-launch.js' (Join-Path $InstallDir 'dsh-desktop\scripts\desktop-launch.js') 'b874a93e12d496ae2841b9488a9f55ef09990de53068f103d70eef36967ff18d'
Show-Pinned 'qt app\dsh-qt-app.exe' (Join-Path $InstallDir 'dsh-desktop\vendor\qt\windows-x64\app\dsh-qt-app.exe') 'd4ceaf834ef5e37d31fe32f6180bdc9d324ddff09894f358e1d1a252062e4637'
Show-Pinned 'qt addon\qt-bridge.node' (Join-Path $InstallDir 'dsh-desktop\vendor\qt\windows-x64\addon\qt-bridge.node') '0907ffe850302e22b63f5c391d68dccb698f190e002104014412a0f27a698eca'
Show-Pinned 'qt plugin\*.tgz' (Join-Path $InstallDir 'dsh-desktop\vendor\qt\windows-x64\plugin\deepseek-ai-dsh-qt-app-0.1.0.tgz') '0b9e78e547e9d50b18df7471ca2bd23014c66a3a0454d79131c612f697bc510a'

Section 'Qt platform plugin + runtime that the app needs'
Show 'app\qt.conf' (Test-Path -LiteralPath (Join-Path $InstallDir 'dsh-desktop\vendor\qt\windows-x64\app\qt.conf'))
Show 'app\plugins\platforms\qwindows.dll' (Test-Path -LiteralPath (Join-Path $InstallDir 'dsh-desktop\vendor\qt\windows-x64\app\plugins\platforms\qwindows.dll'))
foreach ($dll in 'VCRUNTIME140.dll','VCRUNTIME140_1.dll','MSVCP140.dll') {
  $path = Join-Path $env:SystemRoot "System32\$dll"
  $version = if (Test-Path -LiteralPath $path) { (Get-Item -LiteralPath $path).VersionInfo.FileVersion } else { 'MISSING (vc_redist.x64.exe not installed?)' }
  Show $dll $version
}

Section 'shortcuts that point at EAC-Qt.exe (read-only shell links)'
$shell = New-Object -ComObject WScript.Shell
$roots = @(
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
  (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
  ([Environment]::GetFolderPath('Desktop'))
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

foreach ($root in $roots) {
  Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $lnk = $shell.CreateShortcut($_.FullName)
    if ($lnk.TargetPath -match 'EAC-Qt\.exe$' -or $lnk.TargetPath -match 'desktop-launch') {
      Show 'shortcut' $_.FullName
      Show '  target' $lnk.TargetPath
      Show '  arguments' $lnk.Arguments
      Show '  workingdir' $lnk.WorkingDirectory
    }
  }
}

Section 'running processes (the decisive snapshot)'
$procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe' or Name = 'dsh-qt-app.exe' or Name = 'EAC-Qt.exe'" -ErrorAction SilentlyContinue
if (-not $procs) {
  Show 'processes' 'none of EAC-Qt.exe / node.exe / dsh-qt-app.exe is running'
} else {
  foreach ($p in $procs) {
    Show 'process' ("{0} pid={1} ppid={2}" -f $p.Name, $p.ProcessId, $p.ParentProcessId)
    Show '  executable' $p.ExecutablePath
    Show '  commandline' $p.CommandLine
  }
}
$qtProcs = @(Get-Process -Name 'dsh-qt-app' -ErrorAction SilentlyContinue)
Show 'dsh-qt-app process count' $qtProcs.Count
foreach ($p in $qtProcs) {
  Show 'dsh-qt-app window' ("pid={0} MainWindowHandle={1} title='{2}' responding={3}" -f $p.Id, $p.MainWindowHandle, $p.MainWindowTitle, $p.Responding)
  # MainWindowHandle counts only a *visible* top-level window that has a title. 0 means
  # "nothing visible", which covers both "window created but hidden" and "never created";
  # on its own it cannot tell those two apart.
  if ($p.MainWindowHandle -eq 0) {
    Show '  interpretation' 'alive, no visible top-level window (hidden, or never created)'
  }
}

Section 'desktop profile patch row (what the kernel will assemble)'
$patchFile = Join-Path $profileDir 'cordis.patch.yml'
Show 'patch file' $patchFile
if (Test-Path -LiteralPath $patchFile -PathType Leaf) {
  $lines = Get-Content -LiteralPath $patchFile
  $inside = $false
  foreach ($line in $lines) {
    if ($line -match 'eac-qt-desktop \(managed') { $inside = $true }
    if ($inside) { Write-Output ("  " + $line) }
    if ($line -match 'eac-qt-desktop <<<') { $inside = $false }
  }
  $appLine = ($lines | Select-String -Pattern 'appBinary:' -SimpleMatch | Select-Object -First 1).Line
  if ($appLine) {
    $appPath = ($appLine -replace "^\s*appBinary:\s*", '').Trim("'", '"')
    Show 'appBinary resolves' ((Test-Path -LiteralPath $appPath) -as [string])
    Show '  sha256' (Get-Sha256 $appPath)
  } else {
    Show 'appBinary' 'no appBinary line: the desktop patch row was never seeded'
  }
} else {
  Show 'patch file' 'MISSING: the profile has no cordis.patch.yml (Qt plugin was never seeded)'
}

Section 'desktop settings (only the Qt keys)'
$settingsFile = Join-Path $userData 'settings.json'
Show 'settings file' $settingsFile
if (Test-Path -LiteralPath $settingsFile -PathType Leaf) {
  try {
    $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
    $settings.PSObject.Properties | Where-Object { $_.Name -match 'qt' } |
      ForEach-Object { Show ('  ' + $_.Name) ($_.Value | ConvertTo-Json -Compress) }
  } catch { Show 'settings file' "unreadable: $($_.Exception.Message)" }
} else {
  Show 'settings file' 'absent (no explicit Qt mode recorded)'
}

Section 'desktop kernel log (kernel streams only — the stub''s own output is not logged)'
# boot-server.ts:183 opens <userDataDir>\logs\dsh-web.log in append mode and :321-322 copy
# the kernel''s stdout/stderr into it. launcher.nsi:74 uses nsExec::Exec, which keeps nothing
# of desktop-launch''s stdout — so plan/started/error lines never reach disk by design.
Show 'log dir' $logsDir
if (Test-Path -LiteralPath $logsDir -PathType Container) {
  Get-ChildItem -LiteralPath $logsDir -Force |
    ForEach-Object { Show ('  ' + $_.Name) ("{0} bytes  mtime {1}" -f $_.Length, $_.LastWriteTime.ToString('s')) }
} else {
  Show 'log dir' 'MISSING: the desktop launcher never got far enough to create it'
}
Show 'tail of dsh-web.log' "last $LogTail lines"
if (Test-Path -LiteralPath $webLog -PathType Leaf) {
  Get-Content -LiteralPath $webLog -Tail $LogTail | ForEach-Object { Write-Output ("  " + $_) }
} else {
  Show 'dsh-web.log' 'MISSING'
}

Section 'how to read this'
Write-Output '  dsh-qt-app.exe present, MainWindowHandle 0'
Write-Output '    -> Qt was spawned and is alive, but nothing is visible. Two candidates remain and'
Write-Output '       this output cannot separate them: (A) the window was created and never shown'
Write-Output '       (hidden start: nsExec hides the launcher and launcher.js:104-109 spawns Qt with'
Write-Output '       windowsHide: true, so Windows may apply SW_HIDE to the first ShowWindow);'
Write-Output '       (B) the window was never created (QML/graphics init stalled or failed).'
Write-Output '  dsh-qt-app.exe absent'
Write-Output '    -> the bridge never spawned Qt (dsh-web.log would carry "failed to launch the Qt'
Write-Output '       host". This was ruled out by the field evidence in t187: four live Qt processes.)'
Write-Output '  no node.exe at all -> the kernel never started (payload/exit-code path)'
Write-Output '  a 0-byte or stale dsh-web.log proves only that this file received no bytes; it does'
Write-Output '    NOT prove the kernel never ran (the log is append-only, and --user-data-dir can'
Write-Output '    move it elsewhere).'
Write-Output '  lines starting with "qt: " in the tail come from the plugin''s forwardStderr'
Write-Output '    (launcher.js:144) and appear only if the kernel injected a logger. No "qt: " lines'
Write-Output '    is therefore not evidence that Qt printed nothing.'
