@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "runtime\zcyGal.exe" (
  echo 首次运行：准备 Electron 运行时（约 110MB，只需一次）...
  powershell -NoProfile -ExecutionPolicy Bypass -File "tools\setup-runtime.ps1"
  if errorlevel 1 (
    echo.
    echo 没准备好。可以手动下载 electron-v45.2.1-win32-x64.zip，
    echo 解压到 runtime 目录，把 electron.exe 改名成 zcyGal.exe。
    echo 下载地址: https://github.com/electron/electron/releases
    pause
    exit /b 1
  )
)

start "" "runtime\zcyGal.exe"
exit /b 0
