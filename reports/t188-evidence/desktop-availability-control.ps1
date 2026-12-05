[CmdletBinding()]
param()

# Desktop availability only: this is not another windowsHide A/B experiment.
# Publish only fixed states and booleans, never HWNDs, names, titles or exceptions.
$ErrorActionPreference = 'Stop'
$summary = [ordered]@{
  schemaVersion = 1
  kind = 'desktop-availability-control'
  state = 'unavailable'
  userInteractive = [Environment]::UserInteractive
  interactiveWindowStation = $null
  defaultDesktop = $null
  windowCreated = $false
  exactWindowEnumerated = $false
  windowVisible = $null
}
$form = $null
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class T196Desktop {
  [DllImport("user32.dll")] public static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint threadId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder value, uint length, out uint needed);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
  public static string Name(IntPtr handle) {
    if (handle == IntPtr.Zero) return null;
    var value = new StringBuilder(512);
    uint needed;
    return GetUserObjectInformation(handle, 2, value, (uint)(value.Capacity * 2), out needed) ? value.ToString() : null;
  }
}
'@ -WarningAction SilentlyContinue
  $station = [T196Desktop]::Name([T196Desktop]::GetProcessWindowStation())
  $desktop = [T196Desktop]::Name([T196Desktop]::GetThreadDesktop([T196Desktop]::GetCurrentThreadId()))
  if ($null -eq $station -or $null -eq $desktop) { throw 'desktop-facts-unavailable' }
  $summary.interactiveWindowStation = ($station -ceq 'WinSta0')
  $summary.defaultDesktop = ($desktop -ceq 'Default')
  if (-not $summary.interactiveWindowStation) {
    $summary.state = 'environment-indeterminate'
  } else {
    Add-Type -AssemblyName System.Windows.Forms -WarningAction SilentlyContinue
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 't196 desktop availability control'
    $form.Width = 240
    $form.Height = 160
    $form.Show()
    # A second explicit show avoids inheriting the shell's first-show policy.
    # This establishes desktop availability; it says nothing about Qt's first show.
    [void][T196Desktop]::ShowWindow($form.Handle, 5)
    [System.Windows.Forms.Application]::DoEvents()
    $handle = $form.Handle.ToInt64()
    $summary.windowCreated = ($handle -ne 0)
    $enumerator = Join-Path $PSScriptRoot 'enum-top-level-windows.ps1'
    $raw = & $enumerator -RootPid $PID -Depth 6 | Out-String
    $snapshot = $raw | ConvertFrom-Json
    if ($snapshot.schemaVersion -ne 3 -or $snapshot.treeTruncated -ne $false) { throw 'control-enumeration-incomplete' }
    $matched = @($snapshot.windows | Where-Object {
      [string]$_.hwnd -eq [string]$handle -and [int]$_.pid -eq $PID -and [string]$_.ownerHandle -eq '0'
    })
    $summary.exactWindowEnumerated = ($matched.Count -eq 1)
    if ($summary.exactWindowEnumerated) {
      if ($matched[0].visible -isnot [bool]) { throw 'control-visibility-unavailable' }
      $summary.windowVisible = $matched[0].visible
      if ($summary.windowVisible) { $summary.state = 'visible' } else { $summary.state = 'hidden' }
    } else {
      $summary.state = 'absent'
    }
  }
} catch {
  $summary.state = 'unavailable'
} finally {
  if ($null -ne $form) {
    try { $form.Close(); $form.Dispose() } catch { }
  }
}
[Console]::Out.WriteLine(($summary | ConvertTo-Json -Compress))
