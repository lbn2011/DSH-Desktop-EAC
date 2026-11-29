<#
t188 — enumerate every top-level window (visible *and* hidden) plus the process
tree around one PID, as JSON on stdout.

Read-only: it starts nothing, kills nothing and touches no user data. It exists
because the Windows symptom under test is "the Qt child process is alive but has
no visible window", and `MainWindowHandle` from Get-Process cannot separate
"window created but hidden" from "window never created" — EnumWindows can.

  powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass ^
      -File enum-top-level-windows.ps1 -RootPid 12345

Output (single JSON object, UTF-8):
  { schemaVersion, generatedAt, rootPid, powershell, processes: [...], windows: [...] }

Each window carries hwnd, owning pid, process name, class name, title, the
IsWindowVisible bit, the screen rect and the owner window (GW_OWNER). Console
windows are owned by conhost.exe / Windows Terminal, not by the child, so the
process list includes every descendant of -RootPid and the caller classifies.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [int]$Depth = 4
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public sealed class T188Window {
    public long Handle;
    public uint Pid;
    public string ClassName;
    public string Title;
    public bool Visible;
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
    public long OwnerHandle;
    public uint OwnerPid;
}

public static class T188Native {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint command);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    public static List<T188Window> Enumerate() {
        List<T188Window> found = new List<T188Window>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            T188Window item = new T188Window();
            item.Handle = hWnd.ToInt64();
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            item.Pid = pid;
            StringBuilder cls = new StringBuilder(512);
            GetClassName(hWnd, cls, cls.Capacity);
            item.ClassName = cls.ToString();
            StringBuilder text = new StringBuilder(512);
            GetWindowText(hWnd, text, text.Capacity);
            item.Title = text.ToString();
            item.Visible = IsWindowVisible(hWnd);
            RECT rect;
            if (GetWindowRect(hWnd, out rect)) {
                item.Left = rect.Left;
                item.Top = rect.Top;
                item.Right = rect.Right;
                item.Bottom = rect.Bottom;
            }
            IntPtr owner = GetWindow(hWnd, 4u);
            item.OwnerHandle = owner.ToInt64();
            item.OwnerPid = 0;
            if (owner != IntPtr.Zero) {
                uint ownerPid;
                GetWindowThreadProcessId(owner, out ownerPid);
                item.OwnerPid = ownerPid;
            }
            found.Add(item);
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
'@

# Process snapshot: Win32_Process is the only in-box source for ParentProcessId.
$all = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, Name)
$byPid = @{}
foreach ($p in $all) { $byPid[[int]$p.ProcessId] = $p }

# Root + descendants (breadth first, bounded by -Depth).
$selected = [ordered]@{}
$frontier = @([int]$RootPid)
$selected[[int]$RootPid] = 0
for ($level = 1; $level -le $Depth; $level++) {
  $next = @()
  foreach ($parent in $frontier) {
    foreach ($p in $all) {
      if ([int]$p.ParentProcessId -eq $parent -and -not $selected.Contains([int]$p.ProcessId)) {
        $selected[[int]$p.ProcessId] = $level
        $next += [int]$p.ProcessId
      }
    }
  }
  if ($next.Count -eq 0) { break }
  $frontier = $next
}

$processes = @()
foreach ($procId in @($selected.Keys)) {
  $row = $byPid[[int]$procId]
  # PowerShell 5.1 cannot hold an if-expression inside a hashtable literal, so
  # resolve the two conditional fields first.
  $parentPid = -1
  $procName = '<exited>'
  if ($null -ne $row) {
    $parentPid = [int]$row.ParentProcessId
    $procName = [string]$row.Name
  }
  $processes += [ordered]@{
    pid       = [int]$procId
    parentPid = $parentPid
    name      = $procName
    depth     = [int]$selected[[int]$procId]
  }
}

$windows = @()
foreach ($w in [T188Native]::Enumerate()) {
  $row = $byPid[[int]$w.Pid]
  $procName = '<exited>'
  if ($null -ne $row) { $procName = [string]$row.Name }
  $windows += [ordered]@{
    hwnd        = [string]$w.Handle
    pid         = [int]$w.Pid
    processName = $procName
    className   = [string]$w.ClassName
    title       = [string]$w.Title
    visible     = [bool]$w.Visible
    rect        = [ordered]@{ left = $w.Left; top = $w.Top; right = $w.Right; bottom = $w.Bottom }
    ownerHandle = [string]$w.OwnerHandle
    ownerPid    = [int]$w.OwnerPid
  }
}

$payload = [ordered]@{
  schemaVersion = 1
  generatedAt   = (Get-Date).ToUniversalTime().ToString('o')
  rootPid       = [int]$RootPid
  powershell    = [string]$PSVersionTable.PSVersion
  processes     = $processes
  windows       = $windows
}

$payload | ConvertTo-Json -Depth 6 -Compress
