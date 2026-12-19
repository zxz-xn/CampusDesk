@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :failed
title CampusDesk - Local
if not exist "node_modules\.bin\tsx.cmd" (
  echo 缺少项目依赖，请按 README 的步骤准备依赖。
  goto :failed
)
if not exist "dist\web\ui.js" (
  echo 请先运行「运行测试.bat」生成浏览器客户端。
  goto :failed
)
echo 仅供本机浏览器联调，不能用 iPad 打开此回环地址。
echo 服务启动后请保留此窗口，按 Ctrl+C 停止。
echo.
echo 1. 双击「启动宿主端.bat」，选择「本机联调」并点击「允许远程」。
echo 2. 在宿主端点击「生成配对码」和「复制配对链接」。
echo 3. 在这台电脑的浏览器粘贴链接。核对两端数字并在宿主端确认。
echo 4. 点击绑定的电脑进入桌面。切勿分享配对链接。
echo.
call npm.cmd run local
if errorlevel 1 goto :failed
exit /b 0

:failed
echo.
echo 操作未完成，请查看上方提示。
if /i not "%~1"=="--no-pause" pause
exit /b 1
