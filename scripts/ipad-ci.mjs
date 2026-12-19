// Prepare browser-uploadable workflow next to the allowlisted iPad ZIP. Never pushes anything.
import { readFileSync,writeFileSync,renameSync,copyFileSync,existsSync,realpathSync,mkdirSync } from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {dirname,resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const repo=realpathSync(resolve(dirname(fileURLToPath(import.meta.url)),'..'))
if (!/^[DE]:\\/i.test(repo))throw Error('Use a D: or E: project')
const {nativeVersion:version}=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'))
if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Unexpected version')
const dir=join(repo,'dist','releases')
const archive='CampusDesk-iPad-source-'+version+'.zip'
const digest=createHash('sha256').update(readFileSync(join(dir,archive))).digest('hex')
const config=`name: CampusDesk iPad verify
on:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  verify:
    if: github.event.repository.private == true && github.ref_name == github.event.repository.default_branch
    runs-on: macos-26
    timeout-minutes: 15
    steps:
      - name: Read private repository
        uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
        with:
          persist-credentials: false
      - name: Verify source archive
        shell: bash
        run: |
          set -euo pipefail
          echo '${digest}  ${archive}' | shasum -a 256 -c -
          mkdir "$RUNNER_TEMP/campusdesk"
          unzip -q '${archive}' -d "$RUNNER_TEMP/campusdesk"
          cd "$RUNNER_TEMP/campusdesk/ipad-native"
          plutil -lint Info.plist
          test -f CampusDesk.xcodeproj/xcshareddata/xcschemes/CampusDesk.xcscheme
          sh -n verify-mac.sh
      - name: Build for iPad without signing
        shell: bash
        run: |
          set -euo pipefail
          cd "$RUNNER_TEMP/campusdesk/ipad-native"
          xcodebuild -version
          sh verify-mac.sh
          app=".build/DerivedData/Build/Products/Debug-iphoneos/CampusDesk.app"
          test -s "$app/CampusDesk"
          xcrun lipo -verify_arch arm64 "$app/CampusDesk"
          echo 'PASS: unsigned arm64 iPad build. No IPA, signing or upload.' >> "$GITHUB_STEP_SUMMARY"
`
const out=join(dir,'verify-ipad.yml')
if(existsSync(out)){
  const backups=join(repo,'.tools','backups')
  mkdirSync(backups,{recursive:true})
  const old=join(backups,'verify-ipad.yml.'+randomUUID()+'.bak')
  copyFileSync(out,old)
  console.log('Previous:',old)
}
const tmp=out+'.'+randomUUID()+'.tmp'
writeFileSync(tmp,config,{flag:'wx'})
renameSync(tmp,out)
console.log('Prepared:',out,'for',archive,digest)