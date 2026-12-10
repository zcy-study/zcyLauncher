#Requires -Version 5.1
<#
  准备 Electron 运行时到 runtime/，供「启动.bat」或 AI 助手调用。

  - 已有 runtime\zcyGal.exe：跳过下载，但仍然会补齐 npm 侧复用（修 npm start）
  - 否则下载官方 electron 包（先国内镜像、失败回退 GitHub），解压、改名
  - 想用本地已下好的包：设置环境变量 ZCYGAL_ELECTRON_ZIP 指向该 zip
#>

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $root 'runtime'
$target = Join-Path $runtimeDir 'zcyGal.exe'

$version = '45.2.1'
$arch = 'win32-x64'
$zipName = "electron-v$version-$arch.zip"

# 45.2.1 win32-x64 的 electron.exe 精确字节数，用来判断包是否完整/版本对不对
$expectExeSize = 249788928

<#
  让 npm 装的那份 electron 复用 runtime\：
  node_modules/electron 里只有 dist 才能跑；dist 缺失时（常见于下载失败）会报
  「Electron failed to install correctly」。建个 junction 指过来，`npm start` 直接可用。
  这一段必须在「已就绪就退出」之前也调用一次，否则重跑脚本永远修不好 npm 侧。
#>
function Ensure-NpmElectronLink {
  $npmElectron = Join-Path $root 'app\node_modules\electron'
  if (-not (Test-Path $npmElectron)) { return }          # 没装过 npm 依赖，无需处理

  $npmDist = Join-Path $npmElectron 'dist'
  if (Test-Path (Join-Path $npmDist 'electron.exe')) { return }  # 已经是完整的

  try {
    if (-not (Test-Path $npmDist)) {
      New-Item -ItemType Junction -Path $npmDist -Target $runtimeDir | Out-Null
    }
    Set-Content -Path (Join-Path $npmElectron 'path.txt') -Value 'zcyGal.exe' -NoNewline -Encoding ascii
    Write-Host "已让 app\node_modules\electron 复用 runtime，npm start 也可以用了"
  } catch {
    Write-Host "（跳过 npm 侧复用：$($_.Exception.Message)）"
  }
}

if (Test-Path $target) {
  Write-Host "运行时已就绪：$target"
  Ensure-NpmElectronLink
  exit 0
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$tmpZip = Join-Path $env:TEMP $zipName
$localZip = $env:ZCYGAL_ELECTRON_ZIP

if ($localZip -and (Test-Path $localZip)) {
  Write-Host "使用本地安装包：$localZip"
  Copy-Item $localZip $tmpZip -Force
} else {
  $urls = @(
    "https://npmmirror.com/mirrors/electron/$version/$zipName",
    "https://github.com/electron/electron/releases/download/v$version/$zipName"
  )

  $ok = $false
  foreach ($url in $urls) {
    try {
      Write-Host "正在下载 $zipName"
      Write-Host "  $url"
      Invoke-WebRequest -Uri $url -OutFile $tmpZip -UseBasicParsing -TimeoutSec 600
      $ok = $true
      break
    } catch {
      Write-Host "  失败：$($_.Exception.Message)"
    }
  }

  if (-not $ok) {
    Write-Host ""
    Write-Host "下载失败。可以手动下载后重试：" -ForegroundColor Yellow
    Write-Host "  https://github.com/electron/electron/releases/tag/v$version"
    Write-Host "  把 $zipName 放到任意位置，然后执行："
    Write-Host "  set ZCYGAL_ELECTRON_ZIP=D:\路径\$zipName"
    exit 1
  }
}

# 下载/拷贝完先看一眼大小，半包直接拦下
if (-not (Test-Path $tmpZip)) {
  Write-Host "没有拿到安装包：$tmpZip" -ForegroundColor Red
  exit 1
}
$zipSize = (Get-Item $tmpZip).Length
if ($zipSize -lt 100MB) {
  Write-Host ("安装包只有 {0:N0} 字节，明显不完整，已删除。" -f $zipSize) -ForegroundColor Red
  Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
  exit 1
}

Write-Host "正在解压…"
$stage = Join-Path $env:TEMP ("zcygal-runtime-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
Expand-Archive -Path $tmpZip -DestinationPath $stage -Force

$stagedExe = Join-Path $stage 'electron.exe'
if (-not (Test-Path $stagedExe)) {
  Write-Host "解压后没找到 electron.exe，包可能不完整。" -ForegroundColor Red
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}

# 校验：版本对不上或包被截断，都会在这里露馅
if ($version -eq '45.2.1') {
  $actual = (Get-Item $stagedExe).Length
  if ($actual -ne $expectExeSize) {
    Write-Host ("electron.exe 是 {0:N0} 字节，期望 {1:N0} —— 包不完整或版本不对。" -f $actual, $expectExeSize) -ForegroundColor Red
    Write-Host "已清理临时文件，换个源重试一次；反复失败就用 ZCYGAL_ELECTRON_ZIP 指定手动下载的包。"
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
    exit 1
  }
}

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
Copy-Item (Join-Path $stage '*') $runtimeDir -Recurse -Force
Rename-Item (Join-Path $runtimeDir 'electron.exe') 'zcyGal.exe' -Force

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue

Ensure-NpmElectronLink

if (Test-Path $target) {
  Write-Host "运行时已准备好：$target"
  exit 0
}

Write-Host "准备失败：没有生成 zcyGal.exe" -ForegroundColor Red
exit 1
