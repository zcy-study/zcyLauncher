#Requires -Version 5.1
<#
  窗口探测 / 居中 / 隐藏，输出单行 JSON。给 app/main/upscale.js 调用。

  -TargetPid <pid>                 探测该进程的主窗口
  -ExeName Magpie                  按进程名探测（可加 -Hide 把主窗口藏起来）
  -Center                          移到屏幕正中（保持尺寸）
  -Hide                            ShowWindow(SW_HIDE)

  返回：
    {"ok":true,"pid":123,"hwnd":456,"title":"...","className":"TVPMainWindow",
     "win":{"x":0,"y":0,"w":1920,"h":1080},"client":{"w":1920,"h":1080},
     "screen":{"w":3840,"h":2160},"moved":{"x":960,"y":540}}
#>

param(
  [int]$TargetPid = 0,
  [string]$ExeName = '',
  [switch]$Center,
  [switch]$Hide,
  # 光标速度：Magpie 缩放时会把系统光标速度按下倍数调低（SPI_SETMOUSESPEED），
  # 正常退出会还原；被强杀就不会，于是每启动一次就再降一档。
  # 这里把「注册表里的用户设置」写回去，抵消这种残留。
  [switch]$GetCursorSpeed,
  [switch]$RestoreCursorSpeed
)

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public class WinProbe {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
    static extern bool SPI_Int(uint action, uint param, ref int vparam, uint winIni);

    // 注意：SPI_SETMOUSESPEED 的 vparam 是「数值本身」强转指针，不是指针的地址
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
    static extern bool SPI_Ptr(uint action, uint param, IntPtr vparam, uint winIni);

    const uint SPI_GETMOUSESPEED = 0x0070;
    const uint SPI_SETMOUSESPEED = 0x0071;

    public static int GetMouseSpeed() {
        int v = 0;
        SPI_Int(SPI_GETMOUSESPEED, 0, ref v, 0);
        return v;
    }

    public static bool SetMouseSpeed(int value) {
        return SPI_Ptr(SPI_SETMOUSESPEED, 0, (IntPtr)value, 0);
    }
}
"@

# 光标速度：Magpie 缩放时按缩放倍数调低系统光标速度（正常退出会还原），
# 被强杀就残留下来，于是每启动一次又降一档。这里按注册表里的用户设置写回。
if ($GetCursorSpeed -or $RestoreCursorSpeed) {
  $cur = [WinProbe]::GetMouseSpeed()
  $reg = (Get-ItemProperty 'HKCU:\Control Panel\Mouse' -Name MouseSensitivity -ErrorAction SilentlyContinue).MouseSensitivity
  $out = [ordered]@{ ok = $true; current = $cur; registry = [int]$reg }
  if ($RestoreCursorSpeed -and $reg) {
    [void][WinProbe]::SetMouseSpeed([int]$reg)
    $after = [WinProbe]::GetMouseSpeed()
    $out.restored = $after
    $out.changed = ($after -ne $cur)
  }
  $out | ConvertTo-Json -Compress
  exit 0
}

function Out-Json($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

# 先声明 per-monitor DPI 感知，否则 150% 下拿到的是逻辑像素
try { [WinProbe]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch { }

# 目标进程
$targetPids = @()
if ($TargetPid -gt 0) {
  $targetPids = @($TargetPid)
} elseif ($ExeName) {
  $name = [IO.Path]::GetFileNameWithoutExtension($ExeName)
  $targetPids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
}
if (-not $targetPids -or $targetPids.Count -eq 0) {
  Out-Json @{ ok = $false; error = 'no-process'; target = $ExeName + $TargetPid }
  exit 0
}

# 枚举：收集所有"可见 + 有标题"的顶层窗口
$script:found = New-Object System.Collections.ArrayList
$callback = [WinProbe+EnumProc] {
  param([IntPtr]$h, [IntPtr]$l)
  if (-not [WinProbe]::IsWindowVisible($h)) { return $true }

  $p = [uint32]0
  [WinProbe]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
  if ($targetPids -notcontains [int]$p) { return $true }

  $len = [WinProbe]::GetWindowTextLength($h)
  if ($len -le 0) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [WinProbe]::GetWindowText($h, $sb, 512) | Out-Null
  $title = $sb.ToString()
  if ([string]::IsNullOrWhiteSpace($title)) { return $true }

  $r = New-Object WinProbe+RECT
  [WinProbe]::GetWindowRect($h, [ref]$r) | Out-Null
  $w = $r.R - $r.L
  $hh = $r.B - $r.T
  if ($w -le 0 -or $hh -le 0) { return $true }

  $cn = New-Object System.Text.StringBuilder 256
  [WinProbe]::GetClassName($h, $cn, 256) | Out-Null

  $null = $script:found.Add([pscustomobject]@{
    hwnd  = [int64]$h
    pid   = [int]$p
    title = $title
    class = $cn.ToString()
    x = $r.L; y = $r.T; w = $w; h = $hh
    area = $w * $hh
  })
  return $true
}

[WinProbe]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null

if ($script:found.Count -eq 0) {
  Out-Json @{ ok = $false; error = 'no-window'; pids = $targetPids }
  exit 0
}

# 面积最大且有标题的当主窗口
$main = $script:found | Sort-Object -Property area -Descending | Select-Object -First 1
$hwnd = [IntPtr]$main.hwnd

$cr = New-Object WinProbe+RECT
[WinProbe]::GetClientRect($hwnd, [ref]$cr) | Out-Null

$sw = [WinProbe]::GetSystemMetrics(0)
$sh = [WinProbe]::GetSystemMetrics(1)

$result = [ordered]@{
  ok = $true
  pid = $main.pid
  hwnd = $main.hwnd
  title = $main.title
  className = $main.class
  win = [ordered]@{ x = $main.x; y = $main.y; w = $main.w; h = $main.h }
  client = [ordered]@{ w = ($cr.R - $cr.L); h = ($cr.B - $cr.T) }
  screen = [ordered]@{ w = $sw; h = $sh }
  candidates = $script:found.Count
}

if ($Center) {
  $tx = [int](($sw - $main.w) / 2)
  $ty = [int](($sh - $main.h) / 2)
  # SWP_NOSIZE(0x1) | SWP_NOZORDER(0x4) | SWP_NOACTIVATE(0x10)
  $okMove = [WinProbe]::SetWindowPos($hwnd, [IntPtr]::Zero, $tx, $ty, 0, 0, 0x15)
  $result.centered = $okMove
  $result.moved = [ordered]@{ x = $tx; y = $ty }
  Start-Sleep -Milliseconds 120
  $r2 = New-Object WinProbe+RECT
  [WinProbe]::GetWindowRect($hwnd, [ref]$r2) | Out-Null
  $result.now = [ordered]@{ x = $r2.L; y = $r2.T; w = ($r2.R - $r2.L); h = ($r2.B - $r2.T) }
}

if ($Hide) {
  $result.hidden = [WinProbe]::ShowWindow($hwnd, 0)
}

Out-Json $result
