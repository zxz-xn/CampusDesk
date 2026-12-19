// Optional hardware check: ONLY the HWND of an isolated, generated window.
// No monitor source, enumeration, network, pixel sampling or screenshots.
import assert from 'node:assert/strict'
import { _electron as electron } from 'playwright-core'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tsImport } from 'tsx/esm/api'
const {captureLimits}=await tsImport('../apps/windows-host/policy.ts',import.meta.url)
const app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),
  args:[resolve('dist/host'),'--dry-input','--test-run='+randomUUID().replaceAll('-','')],timeout:20000})
try{
  const host=await app.firstWindow({timeout:13000})
  await host.waitForFunction(()=>window.desk!==undefined)
  assert.equal(await host.evaluate(async()=>{
    const s=await window.desk.action('state')
    return s.test&&!s.bound&&!s.enabled
  }),true,'not an isolated application')
  const fixture=await app.evaluate(async({BrowserWindow,screen})=>{
    BrowserWindow.getAllWindows()[0].hide()
    const primary=screen.getPrimaryDisplay()
    const right=Math.max(...screen.getAllDisplays().map(s=>s.bounds.x+s.bounds.width))
    // At 150% DPI an odd DIP origin can introduce a 1-pixel border. Align
    // position and size to four DIP units for 100/125/150/175/200% scale.
    const unit=Math.ceil(40/primary.scaleFactor)*4
    const area={x:Math.ceil((right+96)/4)*4,y:primary.bounds.y,width:unit*16,height:unit*10}
    const win=new BrowserWindow({...area,enableLargerThanScreen:true,frame:false,show:false,focusable:false,
      skipTaskbar:true,hasShadow:false,thickFrame:false,backgroundColor:'#1c645e',webPreferences:{
        sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:'test-window-only'}})
    globalThis.__controlledWindow=win
    win.setIgnoreMouseEvents(true)
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'">'+
      '<style>body{font:30px sans-serif;background:#16444b;color:#fff}div{height:200px;background:linear-gradient(to right,#fff,#16444b);animation:move 1s linear infinite}@keyframes move{to{transform:translateX(80%)}}</style>'+
      '<h1>CampusDesk • synthetic capture fixture</h1><div></div>'))
    win.setBounds(area)
    if(win.getBounds().x<right)throw Error('Fixture would cover a visible display')
    win.showInactive()
    if(win.getBounds().x<right){win.hide();throw Error('Window placement was adjusted by OS')}
    const dimensions=screen.dipToScreenRect(win,win.getContentBounds())
    return {id:win.getMediaSourceId(),size:[dimensions.width,dimensions.height],scale:primary.scaleFactor}
  })
  assert.match(fixture.id,/^window:\d+:\d+$/)
  const results={}
  for(const mode of ['balanced','sharp','native']){
    const dimensions=await host.evaluate(async({id,limits})=>{
      if(!/^window:\d+:\d+$/.test(id))throw Error('Test window only')
      let alarm
      const timer=new AbortController()
      const media=navigator.mediaDevices.getUserMedia({
        audio:false,video:{mandatory:{chromeMediaSource:'desktop',chromeMediaSourceId:id,...limits}}
      })
      const timeout=new Promise((_,reject)=>{alarm=setTimeout(()=>{timer.abort();reject(Error('Window or video timed out'))},9500)})
      media.then(stream=>{if(timer.signal.aborted)stream.getTracks().forEach(t=>t.stop())},()=>{})
      const stream=await Promise.race([media,timeout])
      const video=document.createElement('video')
      video.muted=true;video.playsInline=true
      try{
        const settings=()=>{const {width,height}=stream.getVideoTracks()[0].getSettings();return [width,height]}
        const initial=settings()
        const loaded=new Promise(resolve=>video.addEventListener('loadeddata',resolve,{once:true}))
        video.srcObject=stream
        await Promise.race([Promise.all([video.play(),loaded]),timeout])
        await new Promise(resolve=>setTimeout(resolve,600))
        return {initial,active:settings(),decoded:[video.videoWidth,video.videoHeight]}
      }finally{clearTimeout(alarm);video.srcObject=null;stream.getTracks().forEach(t=>t.stop())}
    },{id:fixture.id,limits:captureLimits(mode)})
    results[mode]=dimensions
  }
  console.log('Window-only native capture, pixel dimensions:',JSON.stringify({fixture:fixture.size,dpi:fixture.scale,results}))
  const [w,h]=results.native.decoded
  assert.ok(w>=2500&&h>=1560&&w<=2560&&h<=1600&&w*h>2*results.balanced.decoded[0]*results.balanced.decoded[1])
  console.log('PASS real Windows getUserMedia constraints on generated HWND, no monitor access')
}finally{
  await app.evaluate(()=>globalThis.__controlledWindow?.destroy()).catch(()=>{})
  await app.close()
}