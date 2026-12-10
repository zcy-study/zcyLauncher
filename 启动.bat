@echo off
chcp 65001 >nul
setlocal

rem Some IDE / agent terminals export ELECTRON_RUN_AS_NODE=1,
rem which turns Electron into plain Node and fails silently.
set ELECTRON_RUN_AS_NODE=

cd /d "%~dp0"

if not exist "runtime\zcyGal.exe" (
  echo 首次运行：准备 Electron 运行时（约 158MB，只需一次）...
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

rem Pass the app folder explicitly: Electron only looks inside resources\
rem and falls back to its welcome page instead of loading the sibling app folder.
start "" "runtime\zcyGal.exe" "%~dp0app" %*
exit /b 0
