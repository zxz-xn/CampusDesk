@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :failed
title CampusDesk - Deploy 02
if not exist "node_modules\wrangler\bin\wrangler.js" (
  echo 缺少 Wrangler，请按 README 的步骤准备项目依赖。
  goto :failed
)
if /i "%~1"=="--check-network" (
  node scripts\deploy.mjs --check-network
  if errorlevel 1 exit /b 1
  exit /b 0
)
node scripts\deploy.mjs
if errorlevel 1 goto :failed
if /i not "%~1"=="--no-pause" pause
exit /b 0

:failed
echo.
echo 操作未完成，请查看上方提示。
if /i not "%~1"=="--no-pause" pause
exit /b 1