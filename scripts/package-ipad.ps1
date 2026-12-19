# Windows PowerShell or pwsh. Package only the Mac project. Does not sign or publish.
$ErrorActionPreference='Stop'
$repo=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if($repo -notmatch '^[DE]:\\'){ throw 'Run from the project on D: or E:.' }
$src=Join-Path $repo 'apps\ipad-native'
$release=Join-Path $repo 'dist\releases'
$backup=Join-Path $repo '.tools\backups'
[IO.Directory]::CreateDirectory($release) | Out-Null
[IO.Directory]::CreateDirectory($backup) | Out-Null
$version=([IO.File]::ReadAllText((Join-Path $repo 'package.json'))|ConvertFrom-Json).nativeVersion
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected release version' }
$path=Join-Path $release "CampusDesk-iPad-source-$version.zip"
$files=@(
 'README.md','Info.plist','verify-mac.sh','.gitignore',
 'CampusDesk.xcodeproj/project.pbxproj',
 'CampusDesk.xcodeproj/xcshareddata/xcschemes/CampusDesk.xcscheme',
 'Assets.xcassets/Contents.json','Assets.xcassets/AppIcon.appiconset/Contents.json',
 'Assets.xcassets/AppIcon.appiconset/AppIcon.png',
 'Sources/Wire.swift','Sources/CampusDeskApp.swift','Sources/Desktop.swift','Sources/InputView.swift','Sources/MediaSession.swift',
 'Tests/check.ts','Tests/fixture.json','Tests/main.swift'
)
if ((Get-ChildItem (Join-Path $src 'Sources') -File -Filter '*.swift').Count -ne 5) {throw 'Review package allowlist.'}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$tmp=$path+'.'+[guid]::NewGuid()+'.tmp'
$zip=[IO.Compression.ZipFile]::Open($tmp,[IO.Compression.ZipArchiveMode]::Create)
try {
  foreach($rel in $files){
    $file=Join-Path $src $rel
    $item=Get-Item -LiteralPath $file -Force
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link in release'}
    if($rel -eq 'verify-mac.sh' -and [IO.File]::ReadAllText($file).Contains([string][char]13)){
      $entry=$zip.CreateEntry('ipad-native/'+$rel)
      $out=$entry.Open()
      try {
        $data=[Text.UTF8Encoding]::new($false).GetBytes([IO.File]::ReadAllText($file).Replace([string][char]13,''))
        $out.Write($data,0,$data.Length)
      } finally { $out.Dispose() }
    } else {
      [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,'ipad-native/'+$rel,[IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
  }
} finally { $zip.Dispose() }
$check=[IO.Compression.ZipFile]::OpenRead($tmp)
try {
  if ($check.Entries.Count -ne $files.Count) { throw 'Unexpected entry count' }
  foreach($rel in $files) {
    $entry=$check.GetEntry('ipad-native/'+$rel)
    if(!$entry -or $entry.Length -le 0){ throw ('Bad release entry: '+$rel) }
    $stream=$entry.Open()
    try {
      $sha=[Security.Cryptography.SHA256]::Create()
      try {
        $actual=[BitConverter]::ToString($sha.ComputeHash($stream))
        $data=[IO.File]::ReadAllBytes((Join-Path $src $rel))
        if($rel -eq 'verify-mac.sh'){$data=[Text.Encoding]::UTF8.GetBytes([Text.Encoding]::UTF8.GetString($data).Replace([string][char]13,''))}
        if($actual -ne [BitConverter]::ToString($sha.ComputeHash($data))){throw ('Hash mismatch: '+$rel)}
      } finally {$sha.Dispose()}
    } finally {$stream.Dispose()}
  }
} finally {$check.Dispose()}
if([IO.File]::Exists($path)){
  $prev=Join-Path $backup ('ipad-release-'+[guid]::NewGuid()+'.zip.bak')
  [IO.File]::Replace($tmp,$path,$prev)
  Write-Output "Previous ZIP: $prev"
}else{[IO.File]::Move($tmp,$path)}
Write-Output ("Verified {0} files: {1}" -f $files.Count,$path)
Write-Output ('SHA256: '+(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash)