@echo off
setlocal EnableExtensions
pushd "%~dp0..\.." || exit /b 1
set "TMP=%CD%\.tools\tmp"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%" || exit /b 1
if not exist dist mkdir dist || exit /b 1
set "VSCMD_SKIP_SENDTELEMETRY=1"
set "VSCMD_START_DIR=%CD%"
set "VS=%CAMPUSDESK_VS%"
if not defined VS set "VS=%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools"
if not exist "%VS%\VC\Auxiliary\Build\vcvars64.bat" (
  echo Visual Studio 2022 Build Tools x64 C++ tools not found. 1>&2
  exit /b 2
)
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 2
set "OUT=%TMP%\win-input-%RANDOM%-%RANDOM%"
mkdir "%OUT%" || exit /b 1
cl.exe /nologo /std:c++17 /permissive- /O2 /utf-8 /W4 /WX /EHsc /MT /guard:cf /Fo"%OUT%\win-input.obj" /Fe"%OUT%\win-input.exe" "native\win-input\main.cpp" user32.lib advapi32.lib /link /DYNAMICBASE /NXCOMPAT /GUARD:CF /INCREMENTAL:NO || exit /b 1
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $src=Join-Path $env:OUT 'win-input.exe'; $dst=Join-Path $PWD 'dist\win-input.exe'; if ([IO.File]::Exists($dst)) { $backup=Join-Path $env:OUT 'win-input.previous.exe'; [IO.File]::Replace($src,$dst,$backup); Write-Host ('Backup: ' + $backup) } else { [IO.File]::Move($src,$dst) }" || exit /b 1
popd
exit /b 0
