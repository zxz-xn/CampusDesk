import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {checkPortable,webMessage} from '../scripts/check-release.mjs'

test('read-only status distinguishes unpublished shell, current shell and no network',()=>{
  assert.match(webMessage('current'),/原站已更新/)
  assert.match(webMessage('different'),/更新iPad网页版/)
  assert.doesNotMatch(webMessage('unconfirmed'),/原站已更新/)
  assert.match(webMessage('unconfirmed'),/不要删除/)
})
test('release status never trusts one matching resource or a different helper',async()=>{
  const dir=await mkdtemp(join(fileURLToPath(new URL('../.tools/tmp/',import.meta.url)),'release-check-'))
  const manifest=JSON.stringify({version:'1.0.0'})
  await writeFile(join(dir,'package.json'),manifest,{flag:'wx'})
  for(const path of ['dist/host','dist/CampusDesk/resources/app']){
    await mkdir(join(dir,path),{recursive:true})
    await writeFile(join(dir,path,'package.json'),manifest,{flag:'wx'})
    await writeFile(join(dir,path,'privacy-screen.exe'),path,{flag:'wx'})
  }
  const {missing}=await checkPortable(dir)
  assert.ok(missing.includes('privacy-screen.exe'))
  assert.ok(missing.includes('CampusDesk.exe'))
  assert.ok(missing.includes('desktop.node'))
  assert.ok(!missing.includes('package.json'))
})
