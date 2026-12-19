// Isolated test: only moving canvas pixels, loopback signaling, keyboard dry run.
import { waitHostState } from './wait-host.mjs'
import { _electron as electron } from 'playwright-core'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
import { mkdir } from 'node:fs/promises'
const {startLocal}=await tsImport('../services/signaling/local.ts',import.meta.url)
const root='http://127.0.0.1:8787/'
const server=await startLocal(8787)
let app,host,view
const state=()=>host.evaluate(()=>window.desk.action('state'))
const waitHost=(key,value)=>waitHostState(host,async([k,v])=>(await window.desk.action('state'))[k]===v,[key,value],{timeout:10000})
async function viewer(link){
  const next=app.waitForEvent('window',{timeout:12000})
  await app.evaluate(({BrowserWindow})=>{
    const win=new BrowserWindow({show:false,width:1080,height:800,webPreferences:{
      partition:'lifecycle-ipad',sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
    globalThis._viewers??=[]
    globalThis._viewers.push(win)
    win.loadURL('about:blank')
  })
  const page=await next
  page.setDefaultTimeout(14000)
  await page.goto(link)
  return page
}
const waitPage=(page,phase)=>page.waitForFunction(p=>document.body.dataset.phase===p,phase,{timeout:15000})
async function play(page,click=true){
  if(click){await waitPage(page,'online');await page.click('#primary')}
  await waitPage(page,'streaming')
  await waitHost('connected',true)
  await page.waitForFunction(()=>{const v=document.querySelector('#screen');return v.readyState>=2&&v.videoWidth&&v.currentTime>0})
}
try{
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),
    args:[resolve('dist/host'),'--dry-input','--test-run='+randomUUID().replaceAll('-','')],timeout:25000})
  host=await app.firstWindow({timeout:16000})
  await host.waitForFunction(()=>window.desk!==undefined)
  assert.equal((await state()).test,true)
  assert.equal((await state()).automatic,false)
  assert.equal((await state()).profile,'native')
  await host.evaluate(()=>{
    window._streams=[]
    navigator.mediaDevices.getUserMedia=async opts=>{
      const limits=opts.video.mandatory
      if(limits.chromeMediaSource!=='desktop'||!limits.chromeMediaSourceId||opts.audio!==false)throw Error('capture contract')
      const c=document.createElement('canvas');c.width=640;c.height=360
      const ctx=c.getContext('2d')
      const testStream=c.captureStream(30)
      const frame=setInterval(()=>{
        if(!testStream.active){clearInterval(frame);return}
        ctx.fillStyle='#e3f5f1';ctx.fillRect(0,0,640,360)
        ctx.fillStyle='#085347';ctx.fillRect((performance.now()/4)%540,100,100,100)
      },33)
      window._streams.push({testStream,limits})
      return testStream
    }
  })
  const live=()=>host.evaluate(()=>window._streams.filter(s=>s.testStream.active).length)
  await host.click('#toggle')
  await waitHost('ready',true)
  assert.equal(await live(),0)
  await host.click('#generate')
  await host.waitForSelector('#qr:not([hidden])')
  const link=(await state()).link
  view=await viewer(link)
  await host.waitForSelector('#pending:not([hidden])')
  assert.equal(await view.textContent('#pairCode'),await host.textContent('#code'))
  await host.click('#approve')
  await waitPage(view,'online')
  assert.equal(await live(),0)
  assert.ok(await host.isDisabled('#automatic'))
  await host.selectOption('#quality','sharp')
  await waitHost('profile','sharp')
  assert.ok(await host.evaluate(()=>document.body.scrollWidth<=innerWidth))
  if(process.argv.includes('--preview')&&!process.argv.includes('--live-quality')){
    await mkdir('dist/previews',{recursive:true})
    await host.screenshot({path:'dist/previews/host-standby.png'})
  }
  console.log('PASS one binding; no idle capture; startup disabled for test')
  if(process.argv.includes('--response')){
    const {runResponse}=await import('./response-bench.mjs')
    await runResponse(host,view,play,waitHost,waitPage)
  }else if(process.argv.includes('--live-quality')){
    const {runLiveQuality}=await import('./quality-bench.mjs')
    await runLiveQuality(host,view,play,waitHost,waitPage)
  }else if(process.argv.includes('--quality')){
    const {runQuality}=await import('./quality-bench.mjs')
    await runQuality(host,view,play,waitHost,waitPage)
  }else if(process.argv.includes('--bench')){
    const {runBench}=await import('./loopback-bench.mjs')
    await runBench(host,view,play,waitHost,waitPage)
  }else await checkLifecycle()
  async function checkLifecycle(){
    await play(view)
    assert.equal(await host.evaluate(()=>window._streams[0].limits.maxHeight),1440)
    await view.waitForFunction(()=>document.querySelector('#stats')?.textContent.includes('首帧就绪'),null,{timeout:7000})
    assert.match(await view.textContent('#stats'),/首帧就绪 \d+ ms/)
    console.log('PASS client reports first frame readiness separately from RTT')
    await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
    await waitHost('busy',false)
    await host.waitForFunction(()=>window._streams.every(s=>!s.testStream.active))
    await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await play(view,false)
    console.log('PASS background / foreground recovery; stopped previous tracks')
    await view.evaluate(()=>window.dispatchEvent(new Event('offline')))
    await waitHost('busy',false)
    await view.evaluate(()=>window.dispatchEvent(new Event('online')))
    await play(view,false)
    console.log('PASS network signal interruption / recovery')
    const streamCount=await host.evaluate(()=>window._streams.length)
    await host.evaluate(()=>window._streams.at(-1).testStream.getVideoTracks()[0].dispatchEvent(new Event('ended')))
    await host.waitForFunction(n=>window._streams.length>n,streamCount,{timeout:18000})
    await play(view,false)
    assert.equal(await live(),1)
    console.log('PASS host-side track interruption recovered, without requesting another approval')
    const paused=view
    await paused.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
    await waitHost('busy',false)
    view=await viewer(root)
    await play(view)
    await paused.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await waitPage(paused,'error')
    assert.equal(await view.evaluate(()=>document.body.dataset.phase),'streaming')
    assert.equal(await live(),1)
    await paused.close()
    console.log('PASS foregrounding a stale tab does not displace a newer session')
    const stale=view
    view=await viewer(link)
    await play(view)
    await waitPage(stale,'error')
    assert.equal(await live(),1)
    assert.equal((await state()).code,'')
    await stale.close()
    console.log('PASS same bound client reopened stale QR and replaced old session only after fresh proof')
    await view.close()
    await waitHost('busy',false)
    view=await viewer(root)
    await play(view)
    await view.click('#disconnect')
    await waitPage(view,'online')
    await waitHost('busy',false)
    await view.waitForTimeout(1300)
    assert.equal(await live(),0)
    assert.equal((await state()).bound,true)
    console.log('PASS closed window -> new window -> one click; explicit disconnect stays disconnected')
    await host.click('#toggle')
    await waitHost('enabled',false)
    await host.click('#toggle')
    await waitHost('ready',true)
    await play(view)
    await app.evaluate(({powerMonitor})=>powerMonitor.emit('lock-screen'))
    await waitHost('enabled',false)
    await host.waitForFunction(()=>window._streams.every(s=>!s.testStream.active))
    assert.equal((await state()).bound,true)
    console.log('PASS host stop/start preserved pairing; simulated lock stopped media and control')
  }
} catch(e){
  console.error('Failure stage:',await view?.evaluate(()=>document.body.dataset.phase).catch(()=>'-'),
    String(e.message).replace(/#pair=[\w-]+/g,'#pair=[redacted]').slice(0,400))
  process.exitCode=1
} finally{
  await app?.close().catch(()=>{})
  server.closeAllConnections()
  server.close()
}