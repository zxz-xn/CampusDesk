import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { project } from '../scripts/pages.mjs'
import { activePages, checkUpdateProject, checkedRoot, productionRoot, offerPages } from '../scripts/pages-release.mjs'
import QRCode from 'qrcode'

import {isWorker,worker} from '../scripts/cloud-target.mjs'
const original='https://'+worker+'.example.workers.dev'
test('Worker is restricted to this deployment and a bare service origin',()=>{
  assert.ok(isWorker(original)&&isWorker(original+'/'))
  for(const other of [null,'http://'+worker+'.example.workers.dev',original+'/api',original+'.invalid',original+'?code=x',original.replace(worker,'other')]){
    assert.equal(isWorker(other),false)
  }
})
const target='https://'+project+'.pages.dev'
const record={type:'pages-deploy-detailed',pages_project:project,environment:'production',production_branch:'main',url:'https://abcdef12.'+project+'.pages.dev'}
test('use stable project origin, refuse previews, foreign hosts and invalid records',()=>{
  assert.equal(productionRoot(record),target)
  assert.equal(productionRoot({...record,url:record.url.replace('.pages.dev','-a12.pages.dev/')}),target.replace('.pages.dev','-a12.pages.dev'))
  for(const change of [{pages_project:'someone-else'},{production_branch:'dev'},{environment:'preview'},{url:'https://other.pages.dev'},{url:record.url+'/?x=1'},{url:record.url+'.example.invalid'},{url:record.url.replace('https:','http:')}]){
    assert.throws(()=>productionRoot({...record,...change}))
  }
  for(const value of [target+'/path',target+'/#pair=secret',target+'.example.invalid',target.replace('https://','https://name@')])
    assert.throws(()=>checkedRoot(value))
})
test('update-only requires all local presets to target the saved project',()=>{
  const root=mkdtempSync(join(fileURLToPath(new URL('../.tools/tmp/',import.meta.url)),'pages-update-'))
  assert.throws(()=>activePages(root))
  for(const dir of ['dist','dist/host','dist/CampusDesk/resources/app']){
    mkdirSync(join(root,dir),{recursive:true})
    writeFileSync(join(root,dir,'service.json'),JSON.stringify({origin:target}))
  }
  writeFileSync(join(root,'dist/pages-candidate.json'),JSON.stringify({origin:target}))
  assert.equal(activePages(root),target)
  writeFileSync(join(root,'dist/host/service.json'),JSON.stringify({origin:original}))
  assert.throws(()=>activePages(root))
})
test('update-only refuses missing, renamed, Git-managed and different-domain projects',()=>{
  const row={'Project Name':project,'Git Provider':'No','Project Domains':'other.invalid, '+new URL(target).hostname}
  checkUpdateProject(row,target)
  for(const entry of [undefined,{}, {...row,'Project Name':'different'}, {...row,'Git Provider':'Yes'}, {...row,'Project Domains':new URL(target).hostname+'.invalid'}])
    assert.throws(()=>checkUpdateProject(entry,target))
})
test('a failed check never replaces the host preset; explicit confirmation switches only known origins',async t=>{
  // Keep the simulated deployment's QR, paths and prompts out of the
  // parent test runner's IPC stream. Assert the messages here instead.
  const messages=[]
  t.mock.method(console,'log',(...args)=>messages.push(args.join(' ')))
  const base=fileURLToPath(new URL('../.tools/tmp/',import.meta.url))
  const root=mkdtempSync(join(base,'pages-check-'))
  const paths=['dist','dist/host','dist/CampusDesk/resources/app'].map(d=>{
    mkdirSync(join(root,d),{recursive:true})
    const path=join(root,d,'service.json')
    writeFileSync(path,JSON.stringify({origin:original}))
    return path
  })
  function read(path){return JSON.parse(readFileSync(path,'utf8'))}
  assert.equal(await offerPages(root,target,async()=>false,false),false)
  assert.ok(paths.every(p=>read(p).origin===original))
  assert.ok(messages.some(line=>line.includes('未切换')))
  assert.deepEqual(readFileSync(join(root,'dist/previews/ipad-pages-check.png')),await QRCode.toBuffer(target+'/#check',{width:480,margin:4,errorCorrectionLevel:'M'}))
  assert.equal(await offerPages(root,target,async()=>true,false),true)
  for(const path of paths)assert.deepEqual(read(path),{origin:target,previousOrigin:original})
  assert.ok(messages.some(line=>line.includes('已为未绑定的宿主设置新入口')))
  writeFileSync(paths[2],JSON.stringify({origin:'https://different.invalid'}))
  await assert.rejects(offerPages(root,target,async()=>true,false))
  assert.equal(read(paths[2]).origin,'https://different.invalid')
})