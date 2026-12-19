# Bundle the Windows runtime and compiled, public application code only.
# Never enumerate the user's profile, report directory or web-service presets.
[CmdletBinding()]
param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if($root -notmatch '^[DE]:\\'){throw 'Use the D: or E: checkout.'}
$env:TEMP = $env:TMP = Join-Path $root '.tools\tmp'
$runtime = Join-Path $root 'node_modules\electron\dist'
$desktop = Join-Path $root 'dist\CampusDesk'
$releases = Join-Path $root 'dist\releases'
$backups = Join-Path $root '.tools\backups'
$settings = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $settings.version
if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Unexpected version.'}
$meta = Get-Content -LiteralPath (Join-Path $desktop 'resources\app\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if($meta.name -ne 'campusdesk' -or $meta.version -ne $version){throw 'Please run the full build first.'}
if((Get-Content -LiteralPath (Join-Path $runtime 'version') -Raw).Trim().TrimStart('v') -ne $settings.devDependencies.electron){throw 'Runtime version mismatch.'}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = Join-Path $releases ("CampusDesk-Windows-$version-x64.zip")
$entries = [ordered]@{}
$digests = @{}
function Add-Payload([string]$rel,[string]$original){
  if($rel -match '\.\.|:|^/|\\|[^\w./@-]'){throw 'Bad release name.'}
  $file = Join-Path $desktop $rel
  $name = 'CampusDesk/'+$rel
  if($entries.Contains($name)){throw 'Duplicate payload.'}
  $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
  if((Get-FileHash -LiteralPath $original -Algorithm SHA256).Hash -ne $hash){throw "Rebuild first: $rel"}
  $entries[$name] = $file
  $digests[$name] = $hash
}
$base = @('chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll',
  'ffmpeg.dll','icudtl.dat','LICENSE','LICENSES.chromium.html','resources.pak','snapshot_blob.bin',
  'v8_context_snapshot.bin','version','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll','resources/default_app.asar')
foreach($f in $base){Add-Payload $f (Join-Path $runtime $f)}
Add-Payload 'CampusDesk.exe' (Join-Path $runtime 'electron.exe')
Add-Payload 'CampusDesk_wer.dll' (Join-Path $runtime 'electron_wer.dll')
foreach($f in (Get-ChildItem -LiteralPath (Join-Path $runtime 'locales') -File | Sort-Object Name)){
  if($f.Name -notmatch '^[a-z0-9_@-]+\.pak$'){throw 'Unexpected locale.'}
  Add-Payload ('locales/'+$f.Name) $f.FullName
}
foreach($f in @('main.cjs','preload.cjs','renderer.js','win-input.exe','desktop.node','privacy-screen.exe',
 'THIRD-PARTY-NOTICES.txt','index.html','style.css','package.json')){
  Add-Payload ('resources/app/'+$f) (Join-Path $root ('dist/host/'+$f))
}
function Check-Bundle([string]$path){
  $zip = [IO.Compression.ZipFile]::OpenRead($path)
  try{
    if($zip.Entries.Count -ne $entries.Count){throw 'Unexpected entry count.'}
    $seen = @{}
    foreach($entry in $zip.Entries){
      $key = $entry.FullName
      if(!$entries.Contains($key) -or $seen.ContainsKey($key)){throw 'Unlisted or repeated file.'}
      $seen[$key] = $true
      $stream = $entry.Open()
      try {
        if((Get-FileHash -Algorithm SHA256 -InputStream $stream).Hash -ne $digests[$key]){throw "Integrity check failed: $key"}
      }finally{$stream.Dispose()}
    }
  }finally{$zip.Dispose()}
}
if($VerifyOnly){Check-Bundle $archive}
else{
  [void][IO.Directory]::CreateDirectory($releases)
  [void][IO.Directory]::CreateDirectory($backups)
  $id = [Guid]::NewGuid().ToString('N')
  $tmp = "$archive.$id.tmp"
  $zip = [IO.Compression.ZipFile]::Open($tmp,[IO.Compression.ZipArchiveMode]::Create)
  try{
    foreach($key in $entries.Keys){
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$entries[$key],$key,[IO.Compression.CompressionLevel]::Optimal)
    }
  }finally{$zip.Dispose()}
  Check-Bundle $tmp
  if([IO.File]::Exists($archive)){
    $backup = Join-Path $backups ("CampusDesk-Windows-$version-$id.zip.bak")
    [IO.File]::Copy($archive,$backup,$false)
    [IO.File]::Replace($tmp,$archive,([System.Management.Automation.Language.NullString]::Value))
    Write-Host ('Previous archive: '+$backup)
  }else{[IO.File]::Move($tmp,$archive)}
}
Write-Host ('Verified '+$entries.Count+' files, no service presets or profiles: '+$archive)
Write-Host ('SHA256 '+(Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash)
