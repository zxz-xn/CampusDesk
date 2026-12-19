// Safari-adjacent *storage/UI* tests. Windows Playwright WebKit may have no
// RTCPeerConnection. Never equate this to a physical iPad media measurement.
import { waitHostState } from './wait-host.mjs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
const {startLocal}=await tsImport('../services/signaling/local.ts',import.meta.url)
const base='http://127.0.0.1:8787/'
const browsers=resolve('.tools/cache/browsers')
process.env.PLAYWRIGHT_BROWSERS_PATH=browsers
const { _electron:electron, webkit }=await import('playwright-core')
if(!webkit.executablePath().startsWith(browsers+'\\')||!existsSync(webkit.executablePath()))
  throw Error('WebKit must already be installed in the D: or E: project cache. See README.')
const profile=resolve('.tools/tmp/ipad-webkit-'+randomUUID())
let app,context,page,host,server,stage='launch'
async function open(){
  context=await webkit.launchPersistentContext(profile,{
    headless:true,hasTouch:true,isMobile:true,viewport:{width:1024,height:768},timeout:32000
  })
  page=await context.newPage()
  page.setDefaultTimeout(15000)
  await page.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}))
  await page.goto(base)
}
const phase=async next=>page.waitForFunction(v=>document.body.dataset.phase===v,next)
const state=async()=>host.evaluate(()=>window.desk.action('state'))
const hostIs=(key,value)=>waitHostState(host,async([k,v])=>(await window.desk.action('state'))[k]===v,[key,value],{timeout:16000})
const verifyStorage=async()=>page.evaluate(()=>new Promise((resolve,reject)=>{
  const q=indexedDB.open('campusdesk-v1',1)
  q.onsuccess=()=>{
    const db=q.result
    const r=db.transaction('devices').objectStore('devices').get('host')
    r.onsuccess=async()=>{
      const record=r.result
      db.close()
      if(!record)return resolve(false)
      try {
        const signed=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},record.me.key,new TextEncoder().encode('only-check-private-key-roundtrip'))
        resolve(!record.provisional && !record.me.key.extractable && signed.byteLength===64)
      }catch{resolve(false)}
    }
    r.onerror=()=>reject(Error('IDB read failed'))
  }
  q.onerror=()=>reject(Error('IDB open failed'))
}))
try {
  server=await startLocal(8787)
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),args:[resolve('dist/host'),'--dry-input']})
  host=await app.firstWindow()
  await host.waitForFunction(()=>window.desk!==undefined)
  assert.equal((await state()).test,true)
  await host.evaluate(()=>{
    navigator.mediaDevices.getUserMedia=async()=>{throw Error('this test never captures pixels')}
  })
  await host.click('#toggle')
  await hostIs('ready',true)
  await open()
  await phase('empty')
  stage='WebKit public shell'
  await page.waitForFunction(()=>!!navigator.serviceWorker?.controller)
  assert.equal(await page.evaluate(async()=>(await caches.keys()).filter(x=>x.startsWith('campusdesk-shell-')).length),1)
  for (const [width,height] of [[1024,768],[768,1024],[390,780],[320,680]]) {
    await page.setViewportSize({width,height})
    await page.waitForFunction(()=>document.body.scrollWidth<=innerWidth)
    await page.tap('#help')
    assert.equal(await page.evaluate(()=>{const d=document.querySelector('#guide');return d.clientWidth>=d.scrollWidth-1&&d.getBoundingClientRect().right<=innerWidth}),true)
    await page.tap('#guide button.primary')
  }
  console.log('PASS WebKit shell load, help dialog, landscape, portrait and narrow layouts')
  stage='WebKit pair + non-exportable IndexedDB key'
  await page.setViewportSize({width:1024,height:768})
  await host.click('#generate')
  await host.waitForSelector('#qr:not([hidden])')
  await page.tap('#primary')
  await page.fill('#pairUrl',(await state()).link)
  await page.tap('#pasteForm button[type=submit]')
  await host.waitForSelector('#pending:not([hidden])',{timeout:11000})
  assert.equal(await page.textContent('#pairCode'),await host.textContent('#code'))
  await host.click('#approve')
  await phase('online')
  assert.ok(await verifyStorage())
  assert.equal(page.url(),base)
  await page.reload()
  await phase('online')
  assert.ok(await verifyStorage())
  console.log('PASS WebKit initial approval + reload and non-extractable ECDSA signing after IndexedDB roundtrip')
  stage='WebKit complete browser restart'
  await context.close();context=undefined
  await open()
  await phase('online')
  assert.ok(await verifyStorage())
  assert.equal(await page.textContent('#title'),'宿舍电脑')
  await host.click('#toggle')
  await phase('offline')
  await page.tap('#primary')
  await page.waitForFunction(()=>document.querySelector('#badge').textContent==='等待上线')
  await page.tap('#primary')
  await page.waitForFunction(()=>document.querySelector('#primary').textContent==='连接桌面')
  await host.click('#toggle')
  await phase('online')
  assert.equal((await state()).busy,false)
  if(!await page.evaluate(()=>typeof RTCPeerConnection==='function')){
    stage='WebKit no RTC warning'
    await page.tap('#primary')
    await phase('error')
    assert.match(await page.textContent('#detail'),/WebRTC/)
    assert.ok(await verifyStorage())
    console.log('PASS Windows WebKit has no RTC: clear warning, no capture or lost binding')
  }
  console.log('PASS WebKit persistent cold start, one-tap offline wait and cancellation; no physical iPad or media tested')
}catch(e){
  const detail=await page?.evaluate(()=>({phase:document.body?.dataset.phase,notice:document.querySelector('#detail')?.textContent})).catch(()=>null)
  console.error('Failure at',stage,detail,String(e.message).replace(/#pair=[\w-]+/g,'#pair=[redacted]').slice(0,240))
  process.exitCode=1
} finally {
  await context?.close().catch(()=>{})
  await app?.close().catch(()=>{})
  if(server){server.closeAllConnections();server.close()}
}