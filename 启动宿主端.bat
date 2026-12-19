@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :failed
title CampusDesk 1.1
if not exist "dist\CampusDesk\CampusDesk.exe" (
  echo 未找到便携程序。请从项目根目录先执行完整构建 npm run build。
  goto :failed
)
rem An Electron second instance only reopens the old tray process. Compare
rem the process start with the actual bundle, without accessing device data.
set "CD_APP=%CD%\dist\CampusDesk"
powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $here=(Get-Process -Id $PID).SessionId; $bin=Join-Path $env:CD_APP 'CampusDesk.exe'; $app=Join-Path $env:CD_APP 'resources\app'; $updated=$null; foreach($part in 'main.cjs','preload.cjs','renderer.js','index.html','style.css','package.json','desktop.node','privacy-screen.exe','win-input.exe'){ $time=(Get-Item -LiteralPath (Join-Path $app $part)).LastWriteTime; if($time -gt $updated){$updated=$time} }; foreach($p in @(Get-Process -Name CampusDesk -ErrorAction SilentlyContinue)){ if($p.Path -eq $bin -and $p.SessionId -eq $here -and $p.StartTime -lt $updated){ exit 42 } }; exit 0"
set "CD_CHECK=%errorlevel%"
if "%CD_CHECK%"=="42" goto :outdated
if not "%CD_CHECK%"=="0" echo 未能检查托盘进程，请核对宿主窗口左上角的版本。
if /i "%~1"=="--check-only" exit /b %CD_CHECK%
start "" "%CD%\dist\CampusDesk\CampusDesk.exe"
if errorlevel 1 goto :failed
exit /b 0

:outdated
echo.
echo 磁盘上的 CampusDesk 已更新，但托盘里运行的仍是旧版。
echo 仅断开 iPad 或重复启动，不能让新版生效。
echo.
echo 请在电脑旁操作：右键任务栏托盘的 CampusDesk，选择“退出”。
echo 再双击本文件，确认左上角显示“Windows 宿主端 · 1.1”，画质选择“原画”。
echo 不需要重新扫码。若正在异地远程使用，请暂时不要退出。
echo.
if /i not "%~1"=="--check-only" if /i not "%~1"=="--no-pause" pause
exit /b 42

:failed
echo.
echo 操作未完成，请查看上方提示。
if /i not "%~1"=="--check-only" if /i not "%~1"=="--no-pause" pause
exit /b 1