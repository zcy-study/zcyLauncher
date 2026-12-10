#Requires -Version 5.1
<#
  准备 Electron 运行时到 runtime/，供「启动.bat」调用。
  - 已有 runtime\zcyGal.exe 就直接退出
  - 否则下载官方 electron 包（先国内镜像、失败回退 GitHub），解压并改名
  - 想用本地已下好的包：设置环境变量 ZCYGAL_ELECTRON_ZIP 指向该 zip
#>

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $root 'runtime'
$target = Join-Path $runtimeDir 'zcyGal.exe'

$version = '45.2.1'
$arch = 'win32-x64'
$zipName = "electron-v$version-$arch.zip"

if (Test-Path $target) {
  Write-Host "运行时已就绪：$target"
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

Write-Host "正在解压…"
$stage = Join-Path $env:TEMP ("zcygal-runtime-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
Expand-Archive -Path $tmpZip -DestinationPath $stage -Force

if (-not (Test-Path (Join-Path $stage 'electron.exe'))) {
  Write-Host "解压后没找到 electron.exe，包可能不完整。" -ForegroundColor Red
  exit 1
}

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
Copy-Item (Join-Path $stage '*') $runtimeDir -Recurse -Force
Rename-Item (Join-Path $runtimeDir 'electron.exe') 'zcyGal.exe' -Force

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue

# 可选：如果 npm 装过 electron 但二进制没下下来，把它指到刚准备好的 runtime，
# 这样 `npm start` 也能直接用，不必再下一份 158MB。
$npmElectron = Join-Path $root 'app\node_modules\electron'
$npmDist = Join-Path $npmElectron 'dist'
if ((Test-Path $npmElectron) -and -not (Test-Path (Join-Path $npmDist 'electron.exe'))) {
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
  Write-Host "运行时已准备好：$target"
  exit 0
}

Write-Host "准备失败：没有生成 zcyGal.exe" -ForegroundColor Red
exit 1
