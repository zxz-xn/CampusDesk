import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compareShell} from '../scripts/verify-web.mjs'
import {project} from '../scripts/pages.mjs'
const site='https://'+project+'.pages.dev'
const expected=f=>Buffer.from('asset:'+f)
const paths=new Set()
const get=url=>{
  const u=new URL(url)
  assert.equal(u.origin,site)
  assert.equal(u.hash+u.search,'')
  paths.add(u.pathname)
  const file=u.pathname.slice(1)||'index.html'
  const type=file.endsWith('.js')?'application/javascript':file==='style.css'?'text/css':file==='icon.png'?'image/png':'text/html'
  return new Response(expected(file),{headers:{'content-type':type+'; charset=utf-8'}})
}
test('release check compares only allowlisted public files at the pinned production origin',async()=>{
  await assert.rejects(compareShell('https://other.invalid',expected,get))
  assert.equal(paths.size,0)
  assert.equal(await compareShell(site,expected,get),'current')
  assert.deepEqual([...paths].sort(),['/','/icon.png','/manifest.webmanifest','/reader.js','/style.css','/sw.js','/ui.js'])
  assert.equal(await compareShell(site,expected,url=>url.endsWith('ui.js')?new Response('old'):get(url)),'different')
  assert.equal(await compareShell(site,expected,url=>url.endsWith('sw.js')?new Response('',{status:302}):get(url)),'unconfirmed')
  assert.equal(await compareShell(site,expected,()=>{throw Error('offline')}),'unconfirmed')
})