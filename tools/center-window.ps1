#Requires -Version 5.1
<#
  把指定进程的主窗口精确移到屏幕正中（尺寸不变）。

  为什么需要：Magpie 的「窗口模式缩放」是让缩放窗口以源窗口中心为中心，
  源窗口偏多少，放大后的画面就偏多少。把源窗口摆到正中，缩放窗口就落在 (0,0)。

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\center-window.ps1 -Process mashiro_fhd_chs
    powershell ... -File tools\center-window.ps1 -Process 18532
    powershell ... -File tools\center-window.ps1 -Process mashiro_fhd_chs -DryRun

  说明：脚本自己会先声明 per-monitor DPI 感知，拿到的坐标是物理像素
        （否则 150% 缩放下 PowerShell 会被系统虚拟化，算出来是逻辑像素）。
#>

param(
  [Parameter(Mandatory = $true)][string]$Process,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;

public class WinPos {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
}
"@

# 先声明 DPI 感知（-4 = PER_MONITOR_AWARE_V2），失败则退回系统级
try { [WinPos]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch { try { [WinPos]::SetProcessDPIAware() | Out-Null } catch { } }

# 找进程的主窗口
$proc = Get-Process -Name $Process -ErrorAction SilentlyContinue
if (-not $proc) {
  $asId = 0
  if ([int]::TryParse($Process, [ref]$asId)) {
    $proc = Get-Process -Id $asId -ErrorAction SilentlyContinue
  }
}
if (-not $proc) { Write-Host "找不到进程：$Process" -ForegroundColor Red; exit 1 }

$proc = $proc | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) {
  Write-Host "进程在，但没找到主窗口（游戏可能还没出窗口，或窗口无标题）" -ForegroundColor Yellow
  exit 1
}

$hwnd = $proc.MainWindowHandle
$rect = New-Object WinPos+RECT
if (-not [WinPos]::GetWindowRect($hwnd, [ref]$rect)) { Write-Host "读窗口位置失败" -ForegroundColor Red; exit 1 }

$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
$sw = [WinPos]::GetSystemMetrics(0)   # SM_CXSCREEN
$sh = [WinPos]::GetSystemMetrics(1)   # SM_CYSCREEN
$tx = [int](($sw - $w) / 2)
$ty = [int](($sh - $h) / 2)

Write-Host "进程     : $($proc.ProcessName) (PID $($proc.Id))"
Write-Host "屏幕     : ${sw}x${sh}"
Write-Host "窗口     : ${w}x${h} @ ($($rect.Left),$($rect.Top))"
Write-Host "目标位置 : ($tx,$ty)  → 窗口居中后，Magpie 缩放窗口应落在 (0,0)"

if ($DryRun) { Write-Host "（-DryRun，不移动）" -ForegroundColor Yellow; exit 0 }

# SWP_NOSIZE(0x1) | SWP_NOZORDER(0x4) | SWP_NOACTIVATE(0x10)
$flags = 0x1 -bor 0x4 -bor 0x10
if (-not [WinPos]::SetWindowPos($hwnd, [IntPtr]::Zero, $tx, $ty, 0, 0, $flags)) {
  Write-Host "移动失败（游戏可能锁定窗口位置，或需要管理员权限）" -ForegroundColor Red
  exit 1
}

Start-Sleep -Milliseconds 250
[WinPos]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
Write-Host "移动后   : @ ($($rect.Left),$($rect.Top))" -ForegroundColor Green
Write-Host "如果 Magpie 正在缩放，画面应立刻跟着归位到 0,0"
