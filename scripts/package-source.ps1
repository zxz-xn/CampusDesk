# Snapshot only the reviewed source manifest. Never walk the machine, test
# profiles or distribution. A source snapshot is not a device backup.
[CmdletBinding()]
param([switch]$VerifyOnly)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if($root -notmatch '^[DE]:\\'){throw 'Run from the D: or E: project checkout.'}
$env:TEMP = $env:TMP = Join-Path $root '.tools\tmp'
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if($version -notmatch '^\d+\.\d+\.\d+$'){ throw 'Unexpected version' }
$manifest = [ordered]@{
  './' = '.gitattributes .gitignore SECURITY.md README.md TEST-REPORT.md package-lock.json package.json tsconfig.json wrangler.jsonc 启动宿主端.bat 启用备用入口.bat 更新iPad网页版.bat 本地联调.bat 检查随连版.bat 运行测试.bat 部署连接服务.bat'
  'apps/ipad-native/' = '.gitignore Info.plist README.md verify-mac.sh'
  'apps/ipad-native/Assets.xcassets/AppIcon.appiconset/' = 'AppIcon.png Contents.json'
  'apps/ipad-native/Assets.xcassets/' = 'Contents.json'
  'apps/ipad-native/CampusDesk.xcodeproj/' = 'project.pbxproj'
  'apps/ipad-native/CampusDesk.xcodeproj/xcshareddata/xcschemes/' = 'CampusDesk.xcscheme'
  'apps/ipad-native/Sources/' = 'CampusDeskApp.swift Desktop.swift InputView.swift MediaSession.swift Wire.swift'
  'apps/ipad-native/Tests/' = 'check.ts fixture.json main.swift'
  'apps/ipad-web/' = 'client.ts device.ts icon.png index.html manifest.webmanifest reader.ts recovery.ts scanner.ts session-tools.ts style.css sw.js ui.ts'
  'apps/windows-host/' = 'attempts.ts desktop-picture.ts gpu-desktop.ts index.html main.ts policy.ts preload.ts privacy.ts renderer.ts signaling-network.ts style.css turn.ts windows-surface.ts'
  'docs/' = 'ice.md no-mac.md quality-check.html windows.png ipad.png'
  'native/win-input/' = 'build.cmd input.test.mjs main.cpp'
  'native/win-surface/' = 'build.cmd capture.cpp privacy.cpp'
  'packages/protocol/' = 'control.ts ice.ts index.ts metrics.ts session.ts'
  'scripts/' = 'build.mjs cloud-target.mjs check-release.mjs deploy-network.mjs deploy.mjs env.cmd ipad-ci.mjs ipad-home.mjs package-ipad.ps1 package-source.ps1 package-windows.ps1 pages-release.mjs pages.mjs verify-web.mjs'
  'services/signaling/' = 'local.ts room.ts worker.ts'
  'tests/' = 'always.test.ts anytime.mjs client-recovery.test.ts cloud-smoke.ts deploy-network.test.mjs e2e.mjs electron-cloud.ts ice.test.ts lifecycle.mjs loopback-bench.mjs pages-local.mjs pages-release.test.mjs preview.mjs privacy-process.test.mjs privacy.test.ts protocol.test.ts quality-bench.mjs quality.test.ts release-check.test.mjs response-bench.mjs session-tools.test.ts session-webkit.mjs signaling-network.test.ts signaling.test.ts standby.test.ts surface-fixture.mjs surface-motion.mjs surface.mjs upgrade.mjs verify-web.test.mjs wait-host.mjs webkit.mjs window-capture.mjs'
}
$release = Join-Path $root 'dist\releases'
$archive = Join-Path $release ("CampusDesk-$version-source.zip")
$entries = [ordered]@{}
$hashes = @{}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach($prefix in $manifest.Keys){
  foreach($leaf in $manifest[$prefix].Split(' ')){
    $rel = if($prefix -eq './'){$leaf}else{$prefix + $leaf}
    if($rel -match '\.\.|:|^/|\\|^\.tools|\.bak$|\.env|node_modules|^dist/|\.wrangler|\.local\.|^\.git/'){throw 'Unsafe manifest'}
    $path = Join-Path $root $rel
    $key = 'CampusDesk/' + $rel
    $entry = Get-Item -LiteralPath $path -Force
    if($entry.PSIsContainer -or $entry.Length -gt 4MB -or $entries.Contains($key)){throw ('Unexpected source entry: '+$rel)}
    for($p=$path;$p -ne $root;$p=Split-Path $p -Parent){
      if(!$p -or ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw ('Links disallowed: '+$rel)}
    }
    $entries.Add($key,$path)
    $hashes[$key]=(Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash
  }
}
function Test-Source([string]$zipPath) {
  $stream = [IO.Compression.ZipFile]::OpenRead($zipPath)
  $seen=@{}
  try{
    if($stream.Entries.Count -ne $entries.Count){throw 'Source file count changed'}
    foreach($item in $stream.Entries) {
      $key=$item.FullName
      if(!$entries.Contains($key) -or $seen.ContainsKey($key) -or $item.Length -gt 4MB){throw 'Unexpected entry'}
      $seen[$key]=$true
      $s=$item.Open()
      try{if((Get-FileHash -Algorithm SHA256 -InputStream $s).Hash -ne $hashes[$key]){throw "Source mismatch: $key"}}
      finally{$s.Dispose()}
    }
  } finally{$stream.Dispose()}
}
if(!$VerifyOnly){
  $id=[guid]::NewGuid().ToString('N')
  [void][IO.Directory]::CreateDirectory($release)
  $tmp="$archive.$id.tmp"
  $stream=[IO.Compression.ZipFile]::Open($tmp,[IO.Compression.ZipArchiveMode]::Create)
  try{
    foreach($key in $entries.Keys){
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($stream,$entries[$key],$key,[IO.Compression.CompressionLevel]::Optimal)
    }
  } finally {$stream.Dispose()}
  Test-Source $tmp
  if([IO.File]::Exists($archive)){
    $backupDir=Join-Path $root '.tools\backups'
    [void][IO.Directory]::CreateDirectory($backupDir)
    $backup=Join-Path $backupDir "CampusDesk-$version-source-$id.zip.bak"
    [IO.File]::Copy($archive,$backup,$false)
    [IO.File]::Replace($tmp,$archive,([System.Management.Automation.Language.NullString]::Value))
    Write-Host ('Previous archive: '+$backup)
  } else{[IO.File]::Move($tmp,$archive)}
}
Test-Source $archive
Write-Host ('Verified '+$entries.Count+' source files: '+$archive)
Write-Host ('SHA256 '+(Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash)
