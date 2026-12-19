// User-visible reliability acceptance, with an isolated on-disk test account.
// No desktop pixels, real keys, remote network, user profile or login changes.
import { waitHostState } from './wait-host.mjs'
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { mkdir, copyFile, writeFile, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tsImport } from 'tsx/esm/api'
import { setTimeout as wait } from 'node:timers/promises'
const {startLocal}=await tsImport('../services/signaling/local.ts',import.meta.url)
const root='http://127.0.0.1:8787/'
const id=randomUUID().replaceAll('-','')
const previews=process.argv.includes('--preview')
const soak=process.argv.includes('--soak')
const rounds=soak?100:12
const localConnections=new Set()
let timings
async function serve(){
  const http=await startLocal(8787)
  http.on('connection',s=>{
    localConnections.add(s)
    s.once('close',()=>localConnections.delete(s))
  })
  return http
}
let stage='launch',app,host,view,server
const state=()=>host.evaluate(()=>window.desk.action('state'))
const hostIs=(key,value)=>waitHostState(host,async([k,v])=>(await window.desk.action('state'))[k]===v,[key,value],{timeout:18000})
const phase=(value)=>view.waitForFunction(p=>document.body.dataset.phase===p,value,{timeout:16000})
const idle=async()=>{
  await hostIs('busy',false)
  await host.waitForFunction(()=>window.__fake.every(stream=>!stream.active))
  assert.equal((await state()).bound,true)
}
const nStreams=()=>host.evaluate(()=>window.__fake.length)
const image=async(name)=>{
  if(!previews)return
  await mkdir('dist/previews',{recursive:true})
  // Use Chromium's own isolated surface; never screenshot the user's desktop.
  await wait(100)
  const png=await app.evaluate(async()=>{
    const frame=await globalThis.__testWindow.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})
    return frame.toPNG().toString('base64')
  })
  assert.ok(png.length>256)
  const path='dist/previews/'+name+'.png'
  if(existsSync(path))await copyFile(path,'.tools/backups/'+name+'.'+id+'.png')
  await writeFile(path+'.'+id+'.tmp',Buffer.from(png,'base64'),{flag:'wx'})
  await rename(path+'.'+id+'.tmp',path)
}
async function launch(){
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),
    args:[resolve('dist/host'),'--dry-input','--test-run='+id],timeout:25000})
  host=await app.firstWindow({timeout:15000})
  await host.waitForFunction(()=>window.desk!==undefined)
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),resolve('.tools/test-'+id))
  const s=await state()
  assert.equal(s.test,true)
  assert.equal(s.automatic,false)
  assert.equal(s.enabled,false)
  assert.equal(s.endpoint+'/',root)
  await host.evaluate(()=>{
    window.__fake=[]
    navigator.mediaDevices.getUserMedia=async()=>{
      const c=document.createElement('canvas');c.width=480;c.height=270
      const ctx=c.getContext('2d')
      const output=c.captureStream(24)
      window.__fake.push(output)
      const paint=setInterval(()=>{
        if(!output.active){clearInterval(paint);return}
        ctx.fillStyle='#e1f5e8';ctx.fillRect(0,0,c.width,c.height)
        ctx.fillStyle='#12655d';ctx.fillRect((performance.now()/3)%410,76,70,70)
      },41)
      return output
    }
  })
}
async function openViewer(storeName='persist:anytime'){
  const created=app.waitForEvent('window',{timeout:15000})
  await app.evaluate(({BrowserWindow},partition)=>{
    globalThis.__testWindow=new BrowserWindow({show:false,width:1080,height:810,useContentSize:true,
      webPreferences:{offscreen:true,partition,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
    globalThis.__allViews??=[]
    globalThis.__allViews.push(globalThis.__testWindow)
    globalThis.__testWindow.loadURL('about:blank')
  },storeName)
  view=await created
  view.setDefaultTimeout(16000)
  // Confine all simulated loss to the local synthetic client.
  await view.addInitScript(()=>{
    if(location.origin!=='http://127.0.0.1:8787')return
    Object.defineProperty(navigator,'standalone',{value:true})
    const BrowserSocket=WebSocket
    window.WebSocket=class extends BrowserSocket{
      constructor(...args){
        super(...args)
        this.addEventListener('message',e=>{
          if(window.__dropBound&&JSON.parse(e.data)?.data?.kind==='bound'){
            window.__dropBound=false; e.stopImmediatePropagation();this.close()
          }
        },true)
      }
    }
    const send=RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send=function(s){
      if(window.__silent && typeof s==='string'&&JSON.parse(s).t==='pulse')return
      return send.call(this,s)
    }
    const BaseRTC=RTCPeerConnection
    window.__peers=new Set()
    window.RTCPeerConnection=class extends BaseRTC{
      constructor(...args){super(...args);window.__peers.add(this)}
      close(){super.close();window.__peers.delete(this)}
    }
    const offer=RTCPeerConnection.prototype.createOffer
    RTCPeerConnection.prototype.createOffer=async function(...args){
      if(window.__blockOffer)await new Promise(resolve=>window.__releaseOffer=resolve)
      return offer.apply(this,args)
    }
  })
  await view.goto(root)
}
async function stored(){
  return view.evaluate(()=>new Promise((resolve,reject)=>{
    const q=indexedDB.open('campusdesk-v1',1)
    q.onerror=()=>reject(Error('IDB failed'))
    q.onsuccess=()=>{
      const db=q.result
      const get=db.transaction('devices').objectStore('devices').get('host')
      get.onsuccess=()=>{
        const item=get.result
        resolve(item?{provisional:!!item.provisional,exportable:item.me.key.extractable}:null)
        db.close()
      }
    }
  }))
}
const active=async()=>{
  await phase('streaming')
  await hostIs('connected',true)
  await view.waitForFunction(()=>{const v=document.querySelector('#screen');return v.videoWidth>0&&v.readyState>=2&&v.currentTime>0})
  assert.equal(await host.evaluate(()=>window.__fake.filter(s=>s.active).length),1)
}
const play=async()=>{
  await phase('online')
  await view.click('#primary')
  await active()
}
const disconnect=async()=>{
  await view.click('#disconnect')
  await idle()
  await phase('online')
  assert.equal(await view.evaluate(()=>document.querySelector('#screen').srcObject===null&&window.__peers.size===0),true)
}
async function stopServer(){
  if(!server)return
  // closeAllConnections() excludes WebSockets. Drop only connections owned
  // by this isolated loopback server when simulating a signal restart.
  for(const s of localConnections)s.destroy()
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  server=undefined
}
async function assertShell(){
  await view.waitForFunction(()=>!!navigator.serviceWorker?.controller,{},{timeout:12000})
  const entries=await view.evaluate(async()=>{
    await navigator.serviceWorker.ready
    const names=(await caches.keys()).filter(k=>k.startsWith('campusdesk-shell-'))
    return Promise.all(names.map(async name=>(await (await caches.open(name)).keys()).map(r=>r.url).sort()))
  })
  assert.deepEqual(entries,[['','icon.png','manifest.webmanifest','style.css','ui.js'].map(path=>root+path)])
}
try{
  server=await serve()
  await launch()
  await host.click('#toggle')
  await hostIs('ready',true)
  await openViewer()
  await phase('empty')
  await assertShell()
  assert.ok(await view.isHidden('#forget'))
  stage='staged identity and dropped final pairing approval'
  await host.click('#generate')
  await host.waitForSelector('#qr:not([hidden])')
  await view.evaluate(()=>window.__dropBound=true)
  await view.click('#primary')
  await view.fill('#pairUrl',(await state()).link)
  await view.click('#pasteForm button[type=submit]')
  await host.waitForSelector('#pending:not([hidden])')
  assert.equal(await view.textContent('#pairCode'),await host.textContent('#code'))
  assert.deepEqual(await stored(),{provisional:true,exportable:false})
  assert.equal(view.url(),root)
  await host.click('#approve')
  await phase('error')
  await idle()
  assert.equal(await nStreams(),0)
  console.log('PASS no approval before local key persistence; lost acknowledgement leaves a recoverable device')
  stage='cold restart both ends, cancel and manual recovery'
  await app.close();app=undefined
  await launch()
  assert.equal((await state()).bound,true)
  await openViewer()
  await phase('offline')
  assert.deepEqual(await stored(),{provisional:true,exportable:false})
  await view.click('#primary')
  await view.waitForFunction(()=>document.querySelector('#badge').textContent==='等待上线')
  await image('ipad-queue')
  await view.click('#primary')
  await view.waitForFunction(()=>document.querySelector('#primary').textContent==='连接桌面')
  await host.click('#toggle')
  await hostIs('ready',true)
  await phase('online')
  await wait(650)
  assert.equal(await nStreams(),0)
  assert.equal(await view.textContent('#primary'),'验证并连接')
  await play()
  assert.deepEqual(await stored(),{provisional:false,exportable:false})
  await view.waitForFunction(()=>document.querySelector('#stats').textContent.includes('控制往返'))
  assert.ok(await view.isHidden('#tools'))
  await view.click('#toggleBar')
  assert.ok(await view.isVisible('#tools'))
  await view.click('#toggleBar')
  assert.ok(await view.isHidden('#tools'))
  assert.ok(await view.isVisible('#disconnect'))
  await image('ipad-compact')
  await disconnect()
  await image('ipad-ready')
  console.log('PASS both ends cold restarted; approved device recovered without QR, standby idle; disconnect always accessible')
  stage='late offer after cancellation'
  await view.evaluate(()=>window.__blockOffer=true)
  const before=await nStreams()
  await view.click('#primary')
  await view.waitForFunction(()=>typeof window.__releaseOffer==='function')
  await view.click('#primary')
  await view.evaluate(()=>{window.__blockOffer=false;window.__releaseOffer()})
  await phase('online')
  await wait(700)
  await idle()
  assert.equal(await nStreams(),before)
  console.log('PASS delayed negotiation cannot start capture after user cancellation')
  stage='queued offline single tap'
  await host.click('#toggle');await hostIs('enabled',false)
  await phase('offline')
  await view.click('#primary')
  await view.waitForFunction(()=>document.querySelector('#badge').textContent==='等待上线')
  await host.click('#toggle')
  await active()
  await host.click('#hangup')
  await idle()
  await phase('error')
  assert.equal(await view.textContent('#primary'),'重新连接')
  await wait(1350)
  assert.equal((await state()).busy,false)
  await view.click('#primary')
  await active()
  console.log('PASS offline click connects once, host hangup remains off, one tap reconnects')
  stage='silent control channel timeout with media and signaling still active'
  const n=await nStreams()
  await view.waitForFunction(()=>document.querySelector('#stats').textContent.includes('控制往返'))
  await view.evaluate(()=>{window.__silent=true;window.__blockOffer=true})
  await idle()
  await view.waitForFunction(()=>document.querySelector('#primary').textContent.includes('取消')&&!document.querySelector('#primary').hidden)
  await view.click('#primary')
  await view.evaluate(()=>{window.__silent=false;window.__blockOffer=false;window.__releaseOffer?.()})
  await phase('online')
  await wait(1200)
  await idle()
  assert.equal(await nStreams(),n)
  console.log('PASS silent control channel releases the live stream; cancelled recovery stays off')
  stage='repeat start-stop'
  const connectTimes=[],stopTimes=[]
  for(let i=0;i<rounds;i++){
    const start=Date.now()
    await play()
    const seen=Date.now()
    await disconnect()
    connectTimes.push(seen-start);stopTimes.push(Date.now()-seen)
    assert.equal((await state()).code,'')
    assert.equal((await state()).ready,true)
    if(soak&&(i+1)%20===0)console.log('completed',i+1,'cycles')
    if(i%12===5){
      await view.close()
      await openViewer()
      await phase('online')
    }
  }
  await view.evaluate(()=>{
    for(const name of ['pagehide','pageshow','offline','online'])window.dispatchEvent(new Event(name))
  })
  await phase('online')
  await wait(1400)
  assert.equal(await nStreams(),n+rounds)
  await idle()
  const results=times=>{
    times.sort((a,b)=>a-b)
    return {medianMs:Math.round((times[rounds/2-1]+times[rounds/2])/2),p95Ms:times[Math.ceil(rounds*.95)-1],maxMs:times.at(-1)}
  }
  timings={toVideo:results(connectTimes),toIdle:results(stopTimes)}
  console.log('PASS',rounds,'connections and releases on one approval; synthetic loopback incl. automation only',JSON.stringify(timings))
  stage='transport loss while active (no browser offline/online events)'
  await play()
  const a=await nStreams()
  await stopServer()
  await idle()
  await hostIs('ready',false)
  await wait(1600)
  server=await serve()
  await active()
  assert.equal(await nStreams(),a+1)
  console.log('PASS live transport outage and server restart; both peers recover without OS network notifications')
  if(soak){
    stage='long-lived active session and foreground expiry'
    const number=await nStreams()
    // Require at least 5 full WSS keepalive periods and 24 live-channel pulses.
    await wait(65000)
    await active()
    assert.equal(await nStreams(),number)
    await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
    await idle()
    console.log('PASS 65s continuous video and no unexpected new stream; starting 125s absence')
    // Longer than the 90-second resume intent and the 120-second pairing QR.
    await wait(125000)
    await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await phase('online')
    await wait(1300)
    await idle()
    assert.equal(await nStreams(),number)
    await play()
    assert.equal(await nStreams(),number+1)
    console.log('PASS 125s absence: no surprise auto-connect; one tap works without a new pairing code')
  }
  await disconnect()
  stage='cached shell on cold boot while server unavailable'
  await assertShell()
  await app.close();app=undefined
  await stopServer()
  await launch()
  await openViewer()
  await phase('offline')
  assert.deepEqual(await stored(),{provisional:false,exportable:false})
  await assertShell()
  assert.equal(await view.textContent('#title'),'宿舍电脑')
  assert.equal(await view.evaluate(()=>fetch('/healthz').then(()=>true,()=>false)),false)
  await view.click('#primary')
  await view.waitForFunction(()=>document.querySelector('#badge').textContent==='等待上线')
  server=await serve()
  await host.click('#toggle')
  await hostIs('ready',true)
  await view.evaluate(()=>window.dispatchEvent(new Event('online')))
  await active()
  await disconnect()
  console.log('PASS cached shell + saved device across second cold start; uncached health/network; queued click then online')
  stage='two independent storage containers: safe handoff from Safari to home screen'
  const browser=view
  await host.click('#switch');await hostIs('replacing',true)
  await host.click('#switch');await hostIs('replacing',false)
  await play()
  assert.ok(await host.isDisabled('#switch'))
  await disconnect()
  await openViewer('persist:homescreen')
  await phase('empty')
  const standalone=view
  // Do not ask for or use a real camera. The test camera films an in-memory
  // copy of this test run's own generated QR, never prints or saves it.
  stage='permission refusal and late camera permission after cancel'
  assert.ok(await view.isVisible('#scan'))
  assert.equal(await view.evaluate(()=>typeof window.readCampusQR),'undefined')
  await view.evaluate(()=>{
    window.__cameras=[]
    navigator.mediaDevices.getUserMedia=async options=>{
      if(options.audio!==false||options.video.facingMode.ideal!=='environment')throw Error('camera contract')
      if(!window.__cameraImage&&!window.__delayCamera)throw new DOMException('denied','NotAllowedError')
      if(window.__delayCamera)await new Promise(done=>{window.__allowCamera=done})
      const c=document.createElement('canvas')
      c.width=c.height=512
      const ctx=c.getContext('2d')
      const stream=c.captureStream(12)
      window.__cameras.push(stream)
      if(window.__cameraImage){
        const im=new Image()
        im.src=window.__cameraImage
        await im.decode()
        const timer=setInterval(()=>{
          if(!stream.active){clearInterval(timer);return}
          ctx.drawImage(im,0,0,512,512)
        },75)
      }
      return stream
    }
  })
  await view.click('#scan')
  await view.waitForFunction(()=>document.querySelector('#scanNote').textContent.includes('未获得相机权限'))
  await view.click('#pasteInstead')
  assert.ok(await view.isVisible('#pairUrl'))
  await view.click('#cancelPaste')
  await view.evaluate(()=>window.__delayCamera=true)
  await view.click('#scan')
  await view.waitForFunction(()=>!!window.__allowCamera)
  await view.click('#cancelScan')
  await view.evaluate(()=>{window.__delayCamera=false;window.__allowCamera()})
  await view.waitForFunction(()=>window.__cameras.length===1&&window.__cameras.every(s=>!s.active))
  assert.equal(await stored(),null)
  console.log('PASS camera denied -> paste and delayed permission -> no camera retained')
  stage='in-app scan and transfer to a second storage container'
  const pairFromNewWindow=async(scan=false)=>{
    await host.click('#switch')
    await hostIs('replacing',true)
    if(scan){
      await view.evaluate(png=>{window.__cameraImage=png},(await state()).png)
      await view.click('#scan')
    }else{
      await view.click((await stored())?'#retryPair':'#primary')
      await view.fill('#pairUrl',(await state()).link)
      await view.click('#pasteForm button[type=submit]')
    }
    await host.waitForSelector('#pending:not([hidden])',{timeout:12000})
    if(scan){
      assert.equal(await view.evaluate(()=>window.__cameras.length===2&&window.__cameras.every(s=>!s.active)),true)
      assert.equal(view.url(),root)
      assert.equal(await view.isVisible('#scanDialog'),false)
      await view.evaluate(()=>delete window.__cameraImage)
    }
    assert.equal(await host.textContent('#approve'),'确认更换')
    assert.equal(await view.textContent('#pairCode'),await host.textContent('#code'))
  }
  await pairFromNewWindow()
  await host.click('#reject');await phase('error')
  view=browser
  await play();await disconnect()
  view=standalone
  await pairFromNewWindow(true)
  console.log('PASS local scanner decodes actual one-time QR and releases camera before host confirmation')
  await host.click('#approve')
  await phase('online')
  assert.deepEqual(await stored(),{provisional:false,exportable:false})
  assert.equal((await state()).automatic,false)
  assert.equal((await state()).keepAwake,false)
  view=browser
  await view.click('#primary')
  await phase('error')
  assert.match(await view.textContent('#detail'),/拒绝/)
  await idle()
  await browser.close()
  view=standalone
  await play()
  console.log('PASS cancelling or rejecting a switch preserves old device; confirmed switch disables previous client')
  stage='revoke'
  await host.click('#revoke')
  await hostIs('bound',false)
  await phase('error')
  await wait(1200)
  assert.equal((await state()).busy,false)
  assert.equal(await host.evaluate(()=>window.__fake.every(stream=>!stream.active)),true)
  await view.click('#help')
  await view.click('#forget')
  await view.click('#confirmForget')
  await phase('empty')
  assert.equal(await stored(),null)
  console.log('PASS explicit revocation ends stream and blocks retry; forgetting is a separate confirmed action')
  await mkdir('dist/reports',{recursive:true})
  const report='dist/reports/anytime-'+randomUUID()+'.json'
  await writeFile(report,JSON.stringify({
    finishedUTC:new Date().toISOString(),scope:'Electron Chromium + synthetic 480x270 canvas; loopback WebRTC; simulated input only',
    rounds,approvalsDuringRounds:1,allReleased:true,timings,serverRestart:true,coldLaunches:2,validatedAbsenceSeconds:soak?125:null,
    continuousVideoSeconds:soak?65:null,transfer:true,revoke:true,physicalIpad:false,realCampusNetwork:false
  },null,2)+'\n',{flag:'wx'})
  console.log('Report:',report)
}catch(e){
  const status=await view?.evaluate(()=>document.body?.dataset.phase).catch(()=>'-')
  console.error('Failed at',stage,status,String(e.message).replace(/#pair=[\w-]+/g,'#pair=[redacted]').slice(0,300))
  process.exitCode=1
}finally{
  await app?.close().catch(()=>{})
  await stopServer()
}