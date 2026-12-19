@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :failed
title CampusDesk - iPad
node scripts\deploy.mjs --pages
if errorlevel 1 goto :failed
pause
exit /b 0
:failed
echo 备用入口操作未完成，请保留上方错误文字，不要分享授权链接和设备码。
pause
exit /b 1