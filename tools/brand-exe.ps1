#Requires -Version 5.1
<#
  给 zcyGal.exe 注入图标与版本信息（品牌化）。
  原理：本质还是官方 electron.exe，只是改 PE 资源里的图标和 VersionInfo，不改变能否运行。

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\brand-exe.ps1
    powershell ... -File tools\brand-exe.ps1 -Restore        # 从备份还原
    powershell ... -File tools\brand-exe.ps1 -Shortcut       # 额外在仓库根建快捷方式

  注意：目标 exe 必须留在 runtime\ 里。单独拷到外层会因为缺 icudtl.dat / dll 启动失败
  （实测报 Invalid file descriptor to ICU data）。
#>

param(
  [string]$Target = '',
  [string]$Icon = '',
  [string]$Rcedit = '',
  [switch]$Restore,
  [switch]$Shortcut,
  [switch]$Desktop
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
if (-not $Target) { $Target = Join-Path $root 'runtime\zcyGal.exe' }
if (-not $Icon) { $Icon = Join-Path $root 'assets\app-icon.ico' }

$backup = $Target + '.brand-backup'

function Get-FileSha256($path) {
  (Get-FileHash $path -Algorithm SHA256).Hash.ToLower()
}

if ($Restore) {
  if (-not (Test-Path $backup)) {
    Write-Host "没有备份可还原：$backup" -ForegroundColor Yellow
    exit 1
  }
  Copy-Item $backup $Target -Force
  Write-Host "已还原为原始 electron.exe"
  Write-Host "  sha256 = $(Get-FileSha256 $Target)"
  exit 0
}

if (-not (Test-Path $Target)) {
  Write-Host "找不到 $Target —— 先跑 tools\setup-runtime.ps1 准备运行时" -ForegroundColor Red
  exit 1
}
if (-not (Test-Path $Icon)) {
  Write-Host "找不到图标：$Icon" -ForegroundColor Red
  exit 1
}

# 目标必须在 runtime 目录里，否则提醒（缺 dll/pak 跑不起来）
if (-not (Test-Path (Join-Path (Split-Path -Parent $Target) 'icudtl.dat'))) {
  Write-Host "警告：目标 exe 不在完整的 runtime 目录里，注入后很可能无法启动。" -ForegroundColor Yellow
}

function Resolve-Rcedit {
  if ($Rcedit) {
    if (Test-Path $Rcedit) { return (Resolve-Path $Rcedit).Path }
    throw "指定的 rcedit 不存在：$Rcedit"
  }
  $local = Join-Path $root 'tools\rcedit-x64.exe'
  if (Test-Path $local) { return $local }

  $npm = Get-Command npm -ErrorAction SilentlyContinue
  if ($npm) {
    Write-Host "本地没有 rcedit，正在从 npm 取一份…"
    $tmp = Join-Path $env:TEMP ("zcygal-rcedit-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    Push-Location $tmp
    try {
      & npm pack rcedit --silent | Out-Null
      $tgz = Get-ChildItem $tmp -Filter 'rcedit-*.tgz' | Select-Object -First 1
      if (-not $tgz) { throw 'npm pack 没产出 tgz' }
      & tar -xzf $tgz.FullName 'package/bin/rcedit-x64.exe'
      $exe = Join-Path $tmp 'package\bin\rcedit-x64.exe'
      if (-not (Test-Path $exe)) { throw 'tgz 里没有 rcedit-x64.exe' }
      $keep = Join-Path $root 'tools\rcedit-x64.exe'
      Copy-Item $exe $keep -Force
      Write-Host "已缓存到 tools\rcedit-x64.exe，下次直接用"
      return $keep
    } finally {
      Pop-Location
    }
  }

  throw "找不到 rcedit。可以手动下载 rcedit-x64.exe 放到 tools\ 目录，或用 -Rcedit <路径> 指定。"
}

$rceditPath = Resolve-Rcedit

# 备份（只备份一次，避免二次注入把“已注入”的版本当成原始版）
if (-not (Test-Path $backup)) {
  Copy-Item $Target $backup -Force
  Write-Host "原始备份：$backup"
}

# 版本信息取自 app/package.json
# 注意：package.json 是 UTF-8 无 BOM，Windows PowerShell 5.1 的 Get-Content 会按 GBK 解码，必须显式指定
$pkgRaw = [System.IO.File]::ReadAllText((Join-Path $root 'app\package.json'), [System.Text.Encoding]::UTF8)
$pkg = $pkgRaw | ConvertFrom-Json
$version = $pkg.version
$product = if ($pkg.productName) { $pkg.productName } else { 'zcyGal 启动器' }

Write-Host "注入图标与版本信息：$Target"
Write-Host "  版本 $version · 产品名 $product"

$before = (Get-Item $Target).Length

& $rceditPath $Target `
  --set-icon $Icon `
  --set-file-version $version `
  --set-product-version $version `
  --set-version-string 'ProductName' $product `
  --set-version-string 'FileDescription' $product `
  --set-version-string 'CompanyName' 'zcyGal' `
  --set-version-string 'LegalCopyright' 'zcyGal' `
  --set-version-string 'InternalName' 'zcyGal' `
  --set-version-string 'OriginalFilename' 'zcyGal.exe'

if ($LASTEXITCODE -ne 0) {
  Write-Host "rcedit 返回 $LASTEXITCODE，注入失败" -ForegroundColor Red
  exit 1
}

$vi = (Get-Item $Target).VersionInfo
$after = (Get-Item $Target).Length

Write-Host ""
Write-Host "完成："
Write-Host ("  ProductName    = " + $vi.ProductName)
Write-Host ("  FileDescription= " + $vi.FileDescription)
Write-Host ("  FileVersion    = " + $vi.FileVersion)
Write-Host ("  体积           = {0:N0} bytes（原 {1:N0}）" -f $after, $before)
Write-Host ("  sha256         = " + (Get-FileSha256 $Target))
Write-Host ""
Write-Host "启动方式不变：双击仓库根目录的 启动.bat（或上线后用快捷方式）。" -ForegroundColor Green

if ($Shortcut -or $Desktop) {
  function New-LauncherLink([string]$dir) {
    if (-not (Test-Path $dir)) { throw "目录不存在：$dir" }
    $lnkPath = Join-Path $dir 'zcyGal 启动器.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnkPath)
    $sc.TargetPath = $Target
    $sc.Arguments = '"' + (Join-Path $root 'app') + '"'
    $sc.WorkingDirectory = $root
    $sc.IconLocation = $Target + ',0'
    $sc.Description = 'zcyGal 启动器'
    $sc.Save()
    return $lnkPath
  }

  try {
    if ($Shortcut) { Write-Host ("仓库根快捷方式：" + (New-LauncherLink $root)) }
    if ($Desktop) {
      $desktop = [Environment]::GetFolderPath('Desktop')
      Write-Host ("桌面快捷方式：" + (New-LauncherLink $desktop))
    }
  } catch {
    Write-Host "快捷方式创建失败：$($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host "可以手动：右键 runtime\zcyGal.exe → 发送到 → 桌面快捷方式，"
    Write-Host "再在快捷方式属性的「目标」末尾补上 app 路径：$root\app"
  }
}
