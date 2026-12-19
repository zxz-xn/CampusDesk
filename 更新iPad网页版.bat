@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 goto :fail
title CampusDesk - Update iPad Web
node scripts\deploy.mjs --pages --update-web
if errorlevel 1 goto :fail
pause
exit /b 0
:fail
echo 更新未完成，请确认原账号与项目，不要发送验证码或配对链接。
pause
exit /b 1