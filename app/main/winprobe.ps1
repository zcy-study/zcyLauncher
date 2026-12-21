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
  [switch]$RestoreCursorSpeed,
  # 对齐 Magpie 的缩放窗口：把无标题、接近屏幕尺寸的那个窗口挪到
  # (-(w-屏宽)/2, -(h-屏高)/2)，使渲染区正好落在 (0,0)。
  [switch]$AlignScaling,
  [switch]$DryRun,
  # 最小化找出的主窗口（SW_MINIMIZE = 6），用于关联启动自启后收到任务栏
  [switch]$Minimize,
  # 把主窗口的客户区改成指定尺寸（用于把游戏窗口吸到整数倍数，如 1886→1920）
  [int]$ResizeW = 0,
  [int]$ResizeH = 0
)

$ErrorActionPreference = 'Stop'
# 输出统一 UTF-8：窗口类名/标题可能是日文（如 Siglus 的 siglus_engine_main_window_ウィンドウ），
# 默认管道编码会按 ANSI/GBK 输出，Node 按 UTF-8 读就成了 � 乱码，写进 Magpie 规则就匹配不上
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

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
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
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

# 先声明 per-monitor DPI 感知，否则 150% 下拿到的是逻辑像素
try { [WinProbe]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch { }

# ---- 对齐 Magpie 缩放窗口（让渲染区正好落在 0,0）----
if ($AlignScaling) {
  $sw = [WinProbe]::GetSystemMetrics(0)
  $sh = [WinProbe]::GetSystemMetrics(1)
  $mpids = @(Get-Process -Name Magpie -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
  if (-not $mpids) { '{"ok":false,"error":"no-magpie"}'; exit 0 }

  $script:scBest = $null
  $cb2 = [WinProbe+EnumProc] {
    param([IntPtr]$h, [IntPtr]$l)
    if (-not [WinProbe]::IsWindowVisible($h)) { return $true }
    $p = [uint32]0
    [WinProbe]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
    if ($mpids -notcontains [int]$p) { return $true }
    if ([WinProbe]::GetWindowTextLength($h) -gt 0) { return $true }
    $r = New-Object WinProbe+RECT
    [WinProbe]::GetWindowRect($h, [ref]$r) | Out-Null
    $w = $r.R - $r.L; $hh = $r.B - $r.T
    if ($w -lt ($sw * 0.9) -or $hh -lt ($sh * 0.9)) { return $true }
    $area = $w * $hh
    if (-not $script:scBest -or $area -gt $script:scBest.area) {
      $script:scBest = [pscustomobject]@{ hwnd = [int64]$h; x = $r.L; y = $r.T; w = $w; h = $hh; area = $area }
    }
    return $true
  }
  [WinProbe]::EnumWindows($cb2, [IntPtr]::Zero) | Out-Null
  if (-not $script:scBest) { '{"ok":false,"error":"no-scaling-window"}'; exit 0 }

  $b = $script:scBest
  $tx = -[int](($b.w - $sw) / 2)
  $ty = -[int](($b.h - $sh) / 2)
  $res = [ordered]@{ ok = $true; hwnd = $b.hwnd; before = @{ x = $b.x; y = $b.y; w = $b.w; h = $b.h }; target = @{ x = $tx; y = $ty }; screen = @{ w = $sw; h = $sh } }
  if (-not $DryRun) {
    $res.moved = [WinProbe]::SetWindowPos([IntPtr]$b.hwnd, [IntPtr]::Zero, $tx, $ty, 0, 0, 0x15)
    $r2 = New-Object WinProbe+RECT
    [WinProbe]::GetWindowRect([IntPtr]$b.hwnd, [ref]$r2) | Out-Null
    $res.after = @{ x = $r2.L; y = $r2.T; w = ($r2.R - $r2.L); h = ($r2.B - $r2.T) }
  }
  $res | ConvertTo-Json -Compress -Depth 5
  exit 0
}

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
  if ([WinProbe]::IsIconic($h)) { return $true }   # 最小化/收到托盘的小窗口不算主窗口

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
  if ($r.L -le -10000 -or $r.T -le -10000) { return $true }   # 藏在屏幕外的托盘窗口
  if ($w -lt 200 -or $hh -lt 150) { return $true }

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

# 客户区原点（屏幕坐标）与窗口原点之差 = 边框/标题栏偏移
$pt = New-Object WinProbe+POINT
[WinProbe]::ClientToScreen($hwnd, [ref]$pt) | Out-Null
$offX = $pt.X - $main.x
$offY = $pt.Y - $main.y
$clientW = $cr.R - $cr.L
$clientH = $cr.B - $cr.T

$sw = [WinProbe]::GetSystemMetrics(0)
$sh = [WinProbe]::GetSystemMetrics(1)

$result = [ordered]@{
  ok = $true
  pid = $main.pid
  hwnd = $main.hwnd
  title = $main.title
  className = $main.class
  win = [ordered]@{ x = $main.x; y = $main.y; w = $main.w; h = $main.h }
  client = [ordered]@{ w = $clientW; h = $clientH; x = $pt.X; y = $pt.Y; offX = $offX; offY = $offY }
  screen = [ordered]@{ w = $sw; h = $sh }
  candidates = $script:found.Count
}

if ($ResizeW -gt 0 -and $ResizeH -gt 0) {
  # 客户区目标尺寸 → 窗口尺寸 = 客户区 + 边框（offX/offY 与右侧/底部边框）
  $frameW = $main.w - $clientW
  $frameH = $main.h - $clientH
  $okR = [WinProbe]::SetWindowPos($hwnd, [IntPtr]::Zero, $main.x, $main.y,
    ($ResizeW + $frameW), ($ResizeH + $frameH), 0x14)   # NOSIZE 不加：要改尺寸；NOZORDER|NOACTIVATE
  $result.resized = $okR
  $result.resizeTarget = @{ w = $ResizeW; h = $ResizeH }
  Start-Sleep -Milliseconds 150
  $cr2 = New-Object WinProbe+RECT
  [WinProbe]::GetClientRect($hwnd, [ref]$cr2) | Out-Null
  $result.clientAfter = @{ w = ($cr2.R - $cr2.L); h = ($cr2.B - $cr2.T) }
}

if ($Center) {
  # 按【客户区】居中，而不是窗口矩形（有标题栏/边框时后者会让画面偏几像素）
  $tx = [int](($sw - $clientW) / 2) - $offX
  $ty = [int](($sh - $clientH) / 2) - $offY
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

if ($Minimize) {
  $result.minimized = [WinProbe]::ShowWindow($hwnd, 6)
}

Out-Json $result
