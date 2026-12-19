@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
call "%~dp0scripts\env.cmd"
if errorlevel 1 exit /b 1
title CampusDesk 1.1
echo CampusDesk 1.1 · 版本检查。不登录、不发布、不采集桌面、不遮挡屏幕。
echo.
echo [1/3] 运行中的宿主
call "%~dp0启动宿主端.bat" --check-only
set "RUN_STATUS=%errorlevel%"
if "%RUN_STATUS%"=="0" echo   未发现需要退出的旧版进程。是否已开启远程，请看宿主窗口。
echo.
echo [2/3] Windows 程序与隐私屏
if /i "%~1"=="--local" (
  node scripts\check-release.mjs --local
) else (
  node scripts\check-release.mjs
)
set "CHECK_STATUS=%errorlevel%"
if "%CHECK_STATUS%"=="0" if not "%RUN_STATUS%"=="0" set "CHECK_STATUS=%RUN_STATUS%"
echo.
echo 本次仅检查版本，不更换地址或绑定。电脑不在身边时，请不要远程退出宿主。
if "%~1"=="" pause
exit /b %CHECK_STATUS%
