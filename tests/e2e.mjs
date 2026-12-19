// Run in an interactive Windows session. Capture stays on this machine; no screenshots, user input or public server.
import { waitHostState } from './wait-host.mjs'
import { _electron as electron } from 'playwright-core'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
const { startLocal }=await tsImport('../services/signaling/local.ts',import.meta.url)
const server=await startLocal(8787)
let app, host, web
const getState=()=>host.evaluate(()=>window.desk.action('state'))
async function waitHost(key,value=true) {
  await waitHostState(host,async ([k,v])=>(await window.desk.action('state'))[k]===v,[key,value],{timeout:15000})
}
async function waitPhase(name) {
  await web.waitForSelector('body[data-phase="'+name+'"]',{timeout:21000,state:'attached'})
}
try {
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),
    args:[resolve('dist/host'),'--dry-input'],timeout:25000,env:{...process.env,ELECTRON_ENABLE_LOGGING:'1'}})
  host=await app.firstWindow({timeout:15000})
  host.on('pageerror',e=>console.log('Host page:',e.message))
  host.setDefaultTimeout(12000)
  await host.waitForFunction(()=>window.desk!==undefined)
  const initial=await getState()
  assert.equal(initial.test,true,'Never run automation on a live control session')
  assert.equal(initial.bound,false)
  await host.click('#toggle')
  await waitHost('ready')
  console.log('PASS local host enabled and registered')
  await host.click('#generate')
  await host.waitForSelector('#qr:not([hidden])')
  const invite=(await getState()).link
  assert.ok(invite.startsWith('http://127.0.0.1:8787/#pair='))
  const newTab=app.waitForEvent('window',{timeout:15000})
  await app.evaluate(({BrowserWindow})=>{
    globalThis.__viewer=new BrowserWindow({show:false,width:1024,height:768,webPreferences:{
      contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,partition:'test-ipad'
    }})
    globalThis.__viewer.loadURL('about:blank')
  })
  web=await newTab
  web.setDefaultTimeout(10000)
  web.on('pageerror',e=>console.log('Client page:',e.message))
  await web.goto(invite)
  await host.waitForSelector('#pending:not([hidden])')
  assert.equal(await web.textContent('#pairCode'),await host.textContent('#code'))
  assert.match(await host.textContent('#code'),/^\d{6}$/)
  await host.click('#approve')
  await waitPhase('online')
  assert.equal(await web.evaluate(()=>location.hash),'')
  assert.equal((await getState()).bound,true)
  console.log('PASS one-time pairing, matching code, no token in location')
  await web.reload();await waitPhase('online')
  for(let i=0;i<4;i++){
    await web.click('#primary')
    await waitPhase('streaming')
    await waitHost('connected')
    await web.waitForFunction(()=>{
      const v=document.querySelector('#screen')
      return v.videoWidth>0 && v.videoHeight>0 && v.readyState>=2 && v.currentTime>0
    },null,{timeout:13000})
    const [width,height,t0]=await web.evaluate(()=>{const v=document.querySelector('#screen');return [v.videoWidth,v.videoHeight,v.currentTime]})
    await web.waitForFunction(t=>document.querySelector('#screen').currentTime>t+0.25,t0,{timeout:7000})
    await web.locator('#screen').click({position:{x:480,y:365}})
    await web.keyboard.press('a')
    await web.mouse.wheel(0,120)
    await waitHostState(host,async()=>(await window.desk.action('state')).events>=5)
    console.log('PASS stream',i+1,width+'x'+height,'client playback advanced; input reached dry-run bridge')
    if(i<3){
      await web.click('#disconnect')
      await waitPhase('online')
      await waitHost('busy',false)
    }
  }
  await host.click('#revoke')
  await waitHost('bound',false);await waitHost('busy',false)
  await waitPhase('error')
  await web.reload();await waitPhase('online');await web.click('#primary');await waitPhase('error')
  assert.equal((await getState()).connected,false)
  console.log('PASS live revoke and subsequent connection refused')
  await host.click('#toggle')
  await waitHost('enabled',false)
} catch(e) {
  if(host)console.error('Host state:',await host.evaluate(()=>[document.body.dataset.phase,document.querySelector('#detail')?.textContent]).catch(()=>null))
  if(web)console.error('Web state:',await web.evaluate(()=>[document.body.dataset.phase,document.querySelector('#detail')?.textContent]).catch(()=>null))
  console.error(String(e.message).replace(/#pair=[\w-]+/g,'#pair=[redacted]').slice(0,650));process.exitCode=1
} finally {
  if(app)await app.close().catch(()=>{})
  server.closeAllConnections()
  server.close()
}