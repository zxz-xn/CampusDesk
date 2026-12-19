@echo off
rem The caller owns SETLOCAL. All caches must stay on a data drive.
if /i not "%~d0"=="D:" if /i not "%~d0"=="E:" (
  echo CampusDesk must run from D: or E:. No files written.
  exit /b 1
)
cd /d "%~dp0.." || exit /b 1
if not exist "package.json" exit /b 1
set "CD_TOOLS=%CD%\.tools"
set "TEMP=%CD_TOOLS%\tmp"
set "TMP=%TEMP%"
set "TMPDIR=%TEMP%"
set "HOME=%CD_TOOLS%\home"
set "USERPROFILE=%HOME%"
set "APPDATA=%HOME%\Roaming"
set "LOCALAPPDATA=%HOME%\Local"
set "XDG_CONFIG_HOME=%HOME%\config"
set "XDG_DATA_HOME=%HOME%\data"
set "XDG_STATE_HOME=%HOME%\state"
set "XDG_CACHE_HOME=%CD_TOOLS%\cache"
set "NPM_CONFIG_CACHE=%XDG_CACHE_HOME%\npm"
set "NPM_CONFIG_PREFIX=%CD_TOOLS%\npm"
set "NPM_CONFIG_USERCONFIG=%HOME%\.npmrc"
set "NPM_CONFIG_UPDATE_NOTIFIER=false"
set "ELECTRON_CONFIG_CACHE=%XDG_CACHE_HOME%\electron"
set "ELECTRON_CACHE=%ELECTRON_CONFIG_CACHE%"
set "ELECTRON_BUILDER_CACHE=%XDG_CACHE_HOME%\electron-builder"
set "ELECTRON_RUN_AS_NODE="
set "WRANGLER_CACHE_DIR=%XDG_CACHE_HOME%\wrangler"
set "WRANGLER_LOG_PATH=%CD_TOOLS%\logs\wrangler"
set "WRANGLER_LOG_SANITIZE=true"
set "WRANGLER_SEND_METRICS=false"
set "CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false"
set "CLOUDFLARE_INCLUDE_PROCESS_ENV=false"
set "TSX_DISABLE_CACHE=1"
set "VSCMD_SKIP_SENDTELEMETRY=1"
for %%G in ("%TEMP%" "%HOME%" "%APPDATA%" "%LOCALAPPDATA%" "%XDG_CONFIG_HOME%" "%XDG_CACHE_HOME%" "%WRANGLER_CACHE_DIR%" "%WRANGLER_LOG_PATH%") do (
  if not exist "%%~G\" mkdir "%%~G" || exit /b 1
)
exit /b 0
