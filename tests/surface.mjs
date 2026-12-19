// Real Windows.Graphics.Capture of an owned off-screen synthetic chart.
// All input is simulated. --test-surface CANNOT open a monitor or cover it.
import { waitHostState } from './wait-host.mjs'
import { _electron as electron } from 'playwright-core'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
import { mkdir,writeFile } from 'node:fs/promises'
import { openChart } from './surface-fixture.mjs'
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
      partition:'surface-ipad',sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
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
    args:[resolve('dist/host'),'--dry-input','--test-surface',
      ...(process.argv.includes('--native-size')?['--force-device-scale-factor=1']:[]),'--test-run='+randomUUID().replaceAll('-','')],timeout:25000})
  host=await app.firstWindow({timeout:16000})
  await host.waitForFunction(()=>window.desk!==undefined)
  assert.equal((await state()).test,true)
  assert.equal((await state()).automatic,false)
  assert.equal((await state()).profile,'native')
  const errors=[]
  host.on('pageerror',err=>errors.push(err.name))
  await host.evaluate(()=>{
    window.testFallbackStreams=[]
    const legacy=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia=opts=>{
      if(!/^window:\d+:\d+$/.test(opts.video.mandatory.chromeMediaSourceId))throw Error('Own fixture only')
      return legacy(opts).then(s=>{window.testFallbackStreams.push(s);return s})
    }
  })
  const {chart,size}=await openChart(app)
  console.log('Fixture:',size)
  const waitLive=(key,value)=>waitHostState(host,async([k,v])=>(await window.desk.action('state')).live?.[k]===v,[key,value],{timeout:8000})
  await host.click('#toggle')
  await waitHost('ready',true)
  await host.click('#generate')
  await host.waitForSelector('#qr:not([hidden])')
  view=await viewer((await state()).link)
  if(process.argv.includes('--motion')||process.argv.includes('--preview')||process.argv.includes('--soak'))await app.evaluate(({screen})=>{
    const win=globalThis._viewers.at(-1)
    const right=Math.max(...screen.getAllDisplays().map(d=>d.bounds.x+d.bounds.width))
    win.setFocusable(false);win.setSkipTaskbar(true);win.setPosition(right+300,100)
    if(win.getBounds().x<right)throw Error('Require offscreen viewer')
    win.showInactive()
    if(win.getBounds().x<right){win.hide();throw Error('Position changed')}
  })
  view.on('pageerror',err=>errors.push(err.name))
  await host.waitForSelector('#pending:not([hidden])')
  assert.equal(await view.textContent('#pairCode'),await host.textContent('#code'))
  await host.click('#approve')
  await waitPage(view,'online')
  assert.equal((await state()).shadePolicy,'off')
  await host.selectOption('#shadePolicy','auto')
  await waitHost('shadePolicy','auto')
  assert.equal((await state()).live,undefined)
  await play(view)
  await waitLive('native',true)
  await waitLive('shade','on')
  await waitLive('cursor',true)
  assert.equal((await state()).surfaceReport.delivered,true)
  assert.equal(await host.isDisabled('#shadePolicy'),true)
  assert.equal(await host.evaluate(async()=>(await window.desk.action('shadePolicy','off')).shadePolicy),'auto')
  await view.waitForFunction(()=>document.getElementById('screen').videoWidth>=2450,undefined,{timeout:8500})
  const first=await view.evaluate(()=>{
    const v=document.getElementById('screen')
    const ctx=document.createElement('canvas').getContext('2d')
    // Solid green on the left, a white test card in the middle.
    ctx.drawImage(v,0,0,100,60)
    const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3)
    return {size:[v.videoWidth,v.videoHeight],color:pixel(5,30),white:pixel(80,35)}
  })
  console.log('Received synthetic content:',first)
  assert.ok(first.color[1]>90&&first.color[1]>first.color[0]+45)
  assert.ok(first.white[0]>200&&first.white[1]>200&&first.white[2]>200)
  console.log('PASS signed WGC desktop source on isolated HWND, D3D11 → sandbox → WebRTC, auto privacy dry-run')
  if(process.argv.includes('--motion')){
    const {measureMotion}=await import('./surface-motion.mjs')
    await measureMotion(chart,view,host,state)
    await view.click('#disconnect');await waitHost('busy',false)
  }else if(process.argv.includes('--soak')){
    // Old actions must never control the next session, even with the same identity.
    const long=process.argv.includes('--long')
    const rounds=long?100:20,elapsed=[],release=[],samples=[],ids=new Set()
    const sample=async(round,phase)=>{
      // Only the isolated app instance - never enumerate the user's other processes.
      const usage=await app.evaluate(({app})=>app.getAppMetrics().map(p=>({
        type:p.type,mb:Math.round(p.memory.workingSetSize/1024),
        privateMB:p.memory.privateBytes==null?null:Math.round(p.memory.privateBytes/1024)
      })))
      const row={round,phase,processes:usage.length,workingSetMB:usage.reduce((n,p)=>n+p.mb,0),
        privateMB:usage.every(p=>p.privateMB!==null)?usage.reduce((n,p)=>n+p.privateMB,0):null,
        components:usage}
      samples.push(row)
      // Avoid resource pressure if a regression makes the test process grow.
      assert.ok(row.workingSetMB<3200,'Excessive memory usage: '+row.workingSetMB+' MB')
      return row
    }
    if(long)await sample(0,'active')
    // Exclude automation waiting for a stable, clickable layout from both timers.
    await view.evaluate(()=>{
      window.clickStamp={}
      document.addEventListener('click',event=>{
        const id=event.target.closest?.('button')?.id
        if(id==='primary'||id==='disconnect')window.clickStamp[id]=Date.now()
      },true)
    })
    for(let i=0;i<rounds;i++){
      const sid=(await state()).liveSid
      assert.ok(sid&&!ids.has(sid))
      ids.add(sid)
      await view.click('#disconnect')
      await waitHost('busy',false)
      assert.equal((await state()).live,undefined)
      const idle=Date.now(),tick=await view.evaluate(()=>window.clickStamp.disconnect)
      assert.ok(Number.isFinite(tick)&&tick<=idle)
      release.push(idle-tick)
      if(long&&(i+1)%20===0)await sample(i+1,'idle')
      await waitPage(view,'online')
      await play(view);await waitLive('shade','on');await waitLive('native',true)
      await view.waitForFunction(()=>document.querySelector('#screen').videoWidth>=2450)
      const full=Date.now(),before=await view.evaluate(()=>window.clickStamp.primary)
      assert.ok(Number.isFinite(before)&&before>tick&&before<=full)
      elapsed.push(full-before)
      await host.evaluate(async old=>{
        const send=(op,value)=>window.desk.action('view',{sid:old,request:{t:'view',op,value}})
        await send('cursor',false);await send('privacy',false)
        await window.desk.action('surface-failed',{sid:old})
        await window.desk.action('ended',{sid:old})
      },sid)
      const next=await state()
      assert.notEqual(next.liveSid,sid)
      assert.ok(next.bound&&next.connected&&!next.surfaceReport.fallback)
      assert.deepEqual([next.live.native,next.live.cursor,next.live.shade],[true,true,'on'])
      if((i+1)%5===0){
        const {processes,workingSetMB,privateMB}=await sample(i+1,'active')
        console.log('PASS native reconnect',i+1,'of',rounds,{processes,workingSetMB,privateMB})
      }
    }
    // Simulate a frozen client without closing the data channel or stopping
    // the video stream. The curtain must expire before the session does.
    const silentSid=(await state()).liveSid
    await view.evaluate(()=>{
      const original=RTCDataChannel.prototype.send
      window.restartPulses=()=>{RTCDataChannel.prototype.send=original}
      RTCDataChannel.prototype.send=function(frame){
        if(typeof frame==='string'&&frame.startsWith('{"t":"pulse"'))return
        return original.call(this,frame)
      }
    })
    const silenceAt=Date.now()
    await waitLive('issue','timeout')
    await waitLive('shade','off')
    assert.equal((await state()).connected,true)
    await view.waitForFunction(()=>document.querySelector('#toolbar').dataset.privacy==='warn')
    const restoreAfterSilenceMs=Date.now()-silenceAt
    await view.evaluate(()=>window.restartPulses())
    await waitLive('shade','on')
    assert.equal((await state()).liveSid,silentSid)
    await view.waitForFunction(()=>document.querySelector('#toolbar').dataset.privacy==='on')
    console.log('PASS silent pulse expiry, visible warning and recovery on new pulse, dry helper:',restoreAfterSilenceMs,'ms')
    await view.click('#disconnect');await waitHost('busy',false)
    assert.equal((await state()).live,undefined)
    assert.deepEqual(errors,[])
    if(long){
      await new Promise(resolve=>setTimeout(resolve,5000))
      await sample(rounds,'idle-5s')
      assert.equal((await state()).live,undefined)
    }
    const summary=list=>{
      const sorted=[...list].sort((a,b)=>a-b)
      return {p50:sorted[Math.ceil(.5*list.length)-1],p95:sorted[Math.ceil(.95*list.length)-1],max:sorted.at(-1)}
    }
    const output={rounds,scope:'WGC synthetic test window + real loopback WebRTC, dry curtain and input',realIpad:false,
      startedOnce:true,staleSidIsolated:true,restoreAfterSilenceMs,resumedSameSession:true,fixture:size,decoded:first.size,
      clickToFullFrameMs:summary(elapsed),clickToIdleMs:summary(release),samples}
    const name='dist/reports/surface-soak-'+randomUUID().slice(0,8)+'.json'
    await mkdir('dist/reports',{recursive:true})
    await writeFile(name,JSON.stringify(output,null,2),{flag:'wx'})
    console.log('PASS same pairing, native clean disconnect and reconnect:',name,output.clickToFullFrameMs,output.clickToIdleMs)
  }else{
  await host.click('#shadeNow')
  await waitLive('shade','off')
  await host.click('#shadeNow')
  await waitLive('shade','on')
  assert.equal((await state()).bound,true)
  console.log('PASS Windows manual restore and re-arm; cannot grant permission from an active session')
  const shade=(on)=>view.waitForFunction(want=>document.querySelector('#shadeButton').getAttribute('aria-pressed')===String(want),on,{timeout:8000})
  await shade(true)
  assert.ok(await view.isHidden('#tools'))
  await view.click('#toggleBar')
  await view.click('#shadeButton');await waitLive('shade','off');await shade(false)
  await view.click('#settingsButton')
  await view.waitForSelector('#sessionPanel:not([hidden])')
  await view.waitForFunction(()=>document.querySelector('#remotePointer').value==='computer'&&document.querySelector('#screen').dataset.hideLocal==='true')
  if(process.argv.includes('--preview')){
    await mkdir('dist/previews',{recursive:true})
    const id=randomUUID().slice(0,8)
    const both=['host-1-'+id,'ipad-1-'+id]
    await host.screenshot({path:'dist/previews/'+both[0]+'.png'})
    const png=await app.evaluate(async()=>{
      const frame=await globalThis._viewers.at(-1).webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})
      return frame.toPNG().toString('base64')
    })
    assert.ok(png.length>1024)
    await writeFile('dist/previews/'+both[1]+'.png',Buffer.from(png,'base64'),{flag:'wx'})
    console.log('Previews:',both.join(' '))
  }
  await view.selectOption('#remotePointer','both')
  await view.waitForFunction(()=>document.querySelector('#screen').dataset.hideLocal==='false')
  await waitLive('cursor',true)
  console.log('PASS cursor on (native)')
  await view.waitForFunction(()=>document.querySelector('#screen').dataset.computerCursor==='true')
  await view.selectOption('#remotePointer','ipad')
  await waitLive('cursor',false)
  await view.waitForFunction(()=>document.querySelector('#screen').dataset.computerCursor==='false')
  assert.equal(await view.getAttribute('#screen','data-hide-local'),'false')
  await view.selectOption('#remotePointer','computer')
  await waitLive('cursor',true)
  await view.waitForFunction(()=>document.querySelector('#screen').dataset.hideLocal==='true')
  console.log('PASS computer, both and iPad cursor modes with capture acknowledgement')
  await view.selectOption('#remoteQuality','smooth')
  await view.waitForFunction(()=>{const w=document.getElementById('screen').videoWidth;return w>0&&w<=1280},null,{timeout:9500})
  assert.equal((await state()).profile,'native')
  await view.selectOption('#remoteQuality','native')
  await view.waitForFunction(()=>document.getElementById('screen').videoWidth>=2450,null,{timeout:9500})
  console.log('PASS iPad live control: privacy, cursor toggle + display confirmation, 720p → original without changing saved preference')
  await view.click('#watchOnly')
  assert.equal(await view.isDisabled('[data-chord=swap]'),true)
  await view.click('#panelClose')
  await view.waitForTimeout(200)
  const events=(await state()).events
  await view.mouse.click(700,400)
  await view.keyboard.press('KeyF')
  await view.waitForTimeout(200)
  assert.equal((await state()).events,events,'watch-only leaked input')
  await view.click('#unlockInput')
  await view.click('#settingsButton')
  await view.click('[data-chord=swap]')
  await waitHostState(host,async old=>(await window.desk.action('state')).events>=old+4,events,{timeout:3500})
  console.log('PASS watch-only blocked mouse + keyboard; shortcut released all keys using dry input')
  await view.click('#settingsButton')
  await view.click('#dock')
  assert.equal(await view.getAttribute('#toolbar','data-dock'),'left')
  await view.click('#panelBack',{position:{x:650,y:190}})
  await view.click('#toggleBar')
  assert.equal(await view.isVisible('#disconnect'),true)
  await view.click('#toggleBar')
  await view.click('#shadeButton');await shade(true)
  await view.click('#disconnect')
  await waitHost('busy',false);await waitPage(view,'online')
  assert.equal((await state()).live,undefined)
  await play(view)
  await waitLive('shade','on')
  await shade(true)
  await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
  await waitHost('busy',false)
  assert.equal((await state()).live,undefined)
  await view.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
  await play(view,false)
  await shade(true)
  console.log('PASS auto-privacy on fresh reconnect and background/foreground without pairing')
  const loss=await host.evaluate(async()=>{
    const sid=(await window.desk.action('state')).liveSid
    return (await window.desk.action('surface-lost',{sid})).live.shade
  })
  assert.ok(loss==='off'||loss==='stopping')
  await waitLive('shade','on')
  await shade(true)
  console.log('PASS transient route loss releases curtain and recovers after fresh heartbeat')
  await host.evaluate(async()=>{const sid=(await window.desk.action('state')).liveSid;await window.desk.action('surface-failed',{sid})})
  await waitLive('native',false)
  await waitLive('shade','off')
  await host.waitForFunction(()=>window.testFallbackStreams.some(s=>s.active),null,{timeout:9000})
  await host.waitForTimeout(550)
  await view.waitForFunction(()=>document.querySelector('#remotePointer').disabled)
  await view.waitForFunction(()=>document.querySelector('#toolbar').dataset.privacy==='warn')
  assert.equal(await view.textContent('#shadeCaption'),'屏幕可见')
  assert.equal(await view.isDisabled('#shadeButton'),false)
  await view.waitForFunction(()=>document.querySelector('#screen').videoWidth>0&&document.querySelector('#screen').readyState>=2)
  assert.equal((await state()).connected,true)
  console.log('PASS injected WGC loss restored test curtain and kept the peer via compatibility capture')
  await view.click('#disconnect')
  await waitHost('busy',false);await waitPage(view,'online')
  await host.selectOption('#shadePolicy','manual')
  await waitHost('shadePolicy','manual')
  await play(view)
  await waitLive('native',true);await waitLive('shade','off')
  await view.waitForFunction(()=>!document.getElementById('remotePointer').disabled)
  await view.click('#toggleBar')
  await view.click('#shadeButton')
  await shade(true)
  await host.click('#hangup')
  await waitHost('busy',false)
  await waitPage(view,'error')
  assert.equal((await state()).bound,true)
  console.log('PASS manual-only privacy and host hangup')
  await host.selectOption('#shadePolicy','off')
  await waitHost('shadePolicy','off')
  await view.click('#primary')
  await play(view,false)
  await waitLive('native',true)
  await view.click('#toggleBar')
  await view.click('#shadeButton')
  await view.waitForSelector('#sessionPanel:not([hidden])')
  assert.match(await view.textContent('#panelMessage'),/断开后/)
  await host.evaluate(async()=>{const sid=(await window.desk.action('state')).liveSid;await window.desk.action('view',{sid,request:{t:'view',op:'privacy',value:true}})})
  await waitLive('shade','off')
  await view.click('#disconnect')
  await waitHost('busy',false)
  console.log('PASS off policy cannot be overridden by verified viewer')
  await waitPage(view,'online')
  await host.selectOption('#shadePolicy','auto')
  await waitHost('shadePolicy','auto')
  await play(view);await waitLive('shade','on')
  // Synthetic notifications in the isolated Electron app only. Never change
  // a display, lock the actual workstation, suspend Windows or move a mouse.
  await app.evaluate(({screen})=>{screen.emit('display-removed',{}, {})})
  await waitHost('busy',false)
  assert.equal((await state()).live,undefined)
  await waitPage(view,'error')
  await view.click('#primary')
  await play(view,false);await waitLive('shade','on')
  await app.evaluate(({powerMonitor})=>{powerMonitor.emit('lock-screen')})
  await waitHost('enabled',false);await waitHost('busy',false)
  const after=await state()
  assert.equal(after.live,undefined)
  assert.equal(after.bound,true)
  console.log('PASS isolated display removal + lock notification released capture without revoking device')


  assert.deepEqual(errors,[])
  console.log('PASS disconnect released test curtain and capture, pairing retained')
  }
} catch(e){
  const s=await state().catch(()=>({}))
  console.error('Capture diagnostics:',s.live,s.surfaceReport,await view?.evaluate(()=>({
    flipped:document.querySelector('#screen')?.dataset.computerCursor,
    selected:document.querySelector('#remotePointer')?.value,
    quality:document.querySelector('#remoteQuality')?.value,
    width:document.querySelector('#screen')?.videoWidth
  })).catch(()=>({})),e.stack?.match(/surface\.mjs:\d+/g))
  console.error('Failure stage:',await view?.evaluate(()=>document.body.dataset.phase).catch(()=>'-'),
    String(e.message).replace(/#pair=[\w-]+/g,'#pair=[redacted]').slice(0,400))
  process.exitCode=1
} finally{
  await app?.close().catch(()=>{})
  server.closeAllConnections()
  server.close()
}
