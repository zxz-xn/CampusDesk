@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :failed
title CampusDesk - Test
if not exist "node_modules\.bin\tsc.cmd" (
  echo 缺少项目依赖，请按 README 的步骤准备依赖。
  goto :failed
)
echo [1/3] TypeScript 类型检查
call npm.cmd run check
if errorlevel 1 goto :failed
echo [2/3] 快速构建，保留已打包的便携端
call npm.cmd run build -- --quick
if errorlevel 1 goto :failed
echo [3/3] 运行本机自动化测试
call npm.cmd test
if errorlevel 1 goto :failed
echo.
echo 本机自动化测试通过。这不代表 iPad 真机或校园网已验证。
if /i not "%~1"=="--no-pause" pause
exit /b 0

:failed
echo.
echo 操作未完成，请查看上方提示。
if /i not "%~1"=="--no-pause" pause
exit /b 1
