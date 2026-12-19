@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0..\.." || exit /b 1
call scripts\env.cmd || exit /b 1
set "VSCMD_SKIP_SENDTELEMETRY=1"
set "VSCMD_START_DIR=%CD%"
set "VS=%CAMPUSDESK_VS%"
if not defined VS set "VS=%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools"
if not exist "%VS%\VC\Auxiliary\Build\vcvars64.bat" exit /b 2
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 2
set "OUT=%TMP%\win-surface-%RANDOM%-%RANDOM%"
mkdir "%OUT%" || exit /b 1
set "FLAGS=/nologo /std:c++20 /permissive- /O2 /utf-8 /W4 /WX /EHsc /MT /guard:cf /Zc:__cplusplus /external:anglebrackets /external:W0"
set "LFLAGS=/DYNAMICBASE /NXCOMPAT /GUARD:CF /INCREMENTAL:NO"
if /I "%~1"=="privacy" (
  cl.exe %FLAGS% /Fo"%OUT%\privacy.obj" /Fe"%OUT%\privacy-screen.exe" native\win-surface\privacy.cpp user32.lib gdi32.lib dwmapi.lib /link %LFLAGS% /SUBSYSTEM:WINDOWS || exit /b 1
  set "PRODUCT=privacy-screen.exe"
) else if /I "%~1"=="capture" (
  lib.exe /nologo /machine:x64 /def:node_modules\node-api-headers\def\js_native_api.def /out:"%OUT%\js.lib" || exit /b 1
  lib.exe /nologo /machine:x64 /def:node_modules\node-api-headers\def\node_api.def /out:"%OUT%\napi.lib" || exit /b 1
  cl.exe %FLAGS% /LD /I"node_modules\node-api-headers\include" /Fo"%OUT%\capture.obj" native\win-surface\capture.cpp "%OUT%\js.lib" "%OUT%\napi.lib" delayimp.lib windowsapp.lib d3d11.lib dxgi.lib user32.lib /link /OUT:"%OUT%\desktop.node" /IMPLIB:"%OUT%\desktop.lib" /DELAYLOAD:NODE.EXE %LFLAGS% || exit /b 1
  set "PRODUCT=desktop.node"
) else exit /b 3
if not exist dist mkdir dist || exit /b 1
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $src=Join-Path $env:OUT $env:PRODUCT; $dst=Join-Path (Join-Path $PWD 'dist') $env:PRODUCT; if ([IO.File]::Exists($dst)) { $backup=Join-Path $env:OUT ($env:PRODUCT+'.previous'); [IO.File]::Replace($src,$dst,$backup); Write-Host ('Backup: ' + $backup) } else { [IO.File]::Move($src,$dst) }" || exit /b 1
popd
exit /b 0