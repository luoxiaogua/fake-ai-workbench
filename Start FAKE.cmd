@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0desktop\electron\electron.exe" --no-sandbox "--user-data-dir=%~dp0data\fake-desktop" "%~dp0desktop\main.cjs"
