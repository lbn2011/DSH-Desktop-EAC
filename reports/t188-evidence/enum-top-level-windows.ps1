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
  { schemaVersion, generatedAt, rootPid, powershell, depthLimit, treeTruncated,
    windowCount, processes: [...], windows: [...] }

`windowCount` is how many top-level windows this window station and desktop have
at all, before any filtering: zero means the caller is looking at the wrong
station or desktop, not at an application without a window. `treeTruncated` says
the process walk stopped at `-Depth`, so processes below that bound were never
enumerated.

Each window carries hwnd, owning pid, process name, class name, title, the
IsWindowVisible bit, the screen rect, the owner window (GW_OWNER) and two
responsiveness bits (IsHungAppWindow, WM_NULL round trip). Visibility and
responsiveness are separate facts: a window can be visible and frozen, and
neither bit says whether anything was painted. Console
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
    // t190: responsiveness, recorded next to the window and never folded into
    // its visibility. Hung is IsHungAppWindow; Responsive is a WM_NULL round
    // trip with SMTO_ABORTIFHUNG. Neither one proves the window painted.
    public bool Hung;
    public bool Responsive;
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

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsHungAppWindow(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam,
        uint flags, uint timeout, out IntPtr result);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    public static List<T188Window> Enumerate() {
        List<T188Window> found = new List<T188Window>();
        bool enumerated = EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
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
            // WM_NULL (0x0000) with SMTO_ABORTIFHUNG (0x0002): a zero return
            // means "no reply within the timeout", i.e. the GUI thread is not
            // pumping messages. Read-only: WM_NULL has no side effect.
            item.Hung = IsHungAppWindow(hWnd);
            IntPtr reply;
            IntPtr sent = SendMessageTimeout(hWnd, 0x0000u, IntPtr.Zero, IntPtr.Zero, 0x0002u, 500u, out reply);
            item.Responsive = sent != IntPtr.Zero;
            found.Add(item);
            return true;
        }, IntPtr.Zero);
        if (!enumerated) {
            int error = Marshal.GetLastWin32Error();
            throw new System.ComponentModel.Win32Exception(error, "EnumWindows failed");
        }
        return found;
    }
}
'@

# Process snapshot: Win32_Process is the only in-box source for ParentProcessId.
$all = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, Name)
$byPid = @{}
foreach ($p in $all) { $byPid[[int]$p.ProcessId] = $p }

# Root + descendants (breadth first, bounded by -Depth).
# Integer PIDs must be keys, not OrderedDictionary positional indexes.
$selected = @{}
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
    hung        = [bool]$w.Hung
    responsive  = [bool]$w.Responsive
  }
}

# The deepest selected process is the boundary of the walk: anything below it was
# never looked at, so the caller must not read "no window" as "no process".
$treeTruncated = @($selected.Values | Where-Object { [int]$_ -ge [int]$Depth }).Count -gt 0

$payload = [ordered]@{
  schemaVersion = 3
  generatedAt   = (Get-Date).ToUniversalTime().ToString('o')
  rootPid       = [int]$RootPid
  powershell    = [string]$PSVersionTable.PSVersion
  depthLimit    = [int]$Depth
  treeTruncated = [bool]$treeTruncated
  windowCount   = [int]$windows.Count
  processes     = $processes
  windows       = $windows
}

$payload | ConvertTo-Json -Depth 6 -Compress
