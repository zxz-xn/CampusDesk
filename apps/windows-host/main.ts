import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, powerMonitor, powerSaveBlocker, safeStorage, screen, session, Tray } from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, copyFileSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import QRCode from 'qrcode'
import WS from 'ws'
import { isProfile, canStandby, initialProfile, QUALITY_SCHEMA, type Profile } from './policy'
import type {EndReason} from '../../packages/protocol/control'
import {WindowsSurface} from './windows-surface'
import {isPolicy,viewRequest,type ShadePolicy} from '../../packages/protocol/session'
import { Attempts } from './attempts'
import { hostIce, getRelayStatus } from './turn'
import { signalingAgent } from './signaling-network'
import { LOCAL, PAIR_LIFETIME, b64, bytes, hostId, identity, importPub, inputLine, inviteUrl, pairing, random,
  service, sign, transcript, verify, wsUrl, type Identity } from '../../packages/protocol'

const test=!app.isPackaged && process.argv.includes('--dry-input')
const testSurface=test&&process.argv.includes('--test-surface')
// A dry-run can reuse its own test identity across a cold restart. Test runs
// are strictly local, separate from the production device and its settings.
const testRun=test?process.argv.map(x=>/^--test-run=([a-f0-9]{32})$/.exec(x)?.[1]).find(Boolean):undefined
// Resolve from dist/host or dist/CampusDesk/resources/app, never from cwd.
const home=resolve(__dirname,app.isPackaged?'../../../..':'../..')
if(!/^[DE]:\\/i.test(home))throw Error('Use a D: or E: checkout.')
const dataDir=join(home,'.tools',test?'test-'+(testRun||process.pid):'profile')
mkdirSync(dataDir,{recursive:true})
for(const name of ['appData','userData','sessionData','temp','crashDumps','logs'] as const) {
  const path=name==='userData'?dataDir:join(dataDir,name)
  mkdirSync(path,{recursive:true});app.setPath(name,path)
}
process.env.TEMP=process.env.TMP=app.getPath('temp')
const file=join(dataDir,'device.bin')
const page=pathToFileURL(join(__dirname,'index.html')).href
const name='宿舍电脑'
type Access={peer:string,sid:string,pub:string,stage:'offered'|'answered'|'active',surface?:WindowsSurface}
type Pending={peer:string,pub:string,code:string,proof:string}
let win:BrowserWindow, tray:Tray, quitting=false, me:Identity, priv='', id='', bound='', endpoint=LOCAL
let enabled=false, ready=false, info='', socket:WS|undefined, invite:{token:string,expires:number,url:string,png:string,replaces:string}|undefined
let pending:Pending|undefined, access:Access|undefined, native:ChildProcess|undefined
let reconnect:NodeJS.Timeout|undefined, ping:NodeJS.Timeout|undefined, expire:NodeJS.Timeout|undefined, timeout:NodeJS.Timeout|undefined
let lastStopped=''
let lastPong=0, count=0, dialVersion=0
const attempts=new Attempts()
const login={path:process.execPath,args:['--campusdesk-login']}
let requestedAtLogin=process.argv.includes('--campusdesk-login'), uiReady=false
let automatic=false, profile:Profile='native', keepAwake=false, lock=false, suspended=false
type CaptureMode='single'|'windows'|'compat'
let captureMode:CaptureMode='single',shadePolicy:ShadePolicy='off'
const canSetShade=()=>!!bound&&(testSurface||(!test&&endpoint.startsWith('https:')))
let blocker:number|undefined
let networkNote=''
function updatePower(){
  const prevent=enabled && keepAwake && !!bound && !test && !lock && !suspended
  if(prevent && blocker===undefined)blocker=powerSaveBlocker.start('prevent-app-suspension')
  if(!prevent && blocker!==undefined){powerSaveBlocker.stop(blocker);blocker=undefined}
}
function save() {
  const data=safeStorage.encryptString(JSON.stringify({v:1,priv,pub:me.pub,bound,endpoint,automatic,profile,qualitySchema:QUALITY_SCHEMA,keepAwake,captureMode,shadePolicy}))
  const tmp=file+'.'+random()+'.tmp'
  writeFileSync(tmp,data,{flag:'wx'})
  if(existsSync(file))copyFileSync(file,file+'.previous')
  renameSync(tmp,file)
}
async function load() {
  if(!safeStorage.isEncryptionAvailable()) throw Error('Windows 设备加密不可用，已停止启动。')
  if(existsSync(file)){
    const saved=JSON.parse(safeStorage.decryptString(readFileSync(file)))
    const key=await crypto.subtle.importKey('pkcs8',bytes(saved.priv),{name:'ECDSA',namedCurve:'P-256'},false,['sign'])
    if(saved.v!==1 || !await verify(saved.pub,await sign(key,'check'),'check'))throw Error('设备记录无效。')
    priv=saved.priv;me={pub:saved.pub,key};bound=saved.bound;endpoint=service(saved.endpoint)
    if(bound)await importPub(bound)
    profile=initialProfile(saved.profile,saved.qualitySchema)
    keepAwake=saved.keepAwake===true && !!bound
    if(bound&&(saved.captureMode==='windows'||saved.captureMode==='compat'))captureMode=saved.captureMode
    if(canSetShade()&&captureMode!=='compat'&&isPolicy(saved.shadePolicy))shadePolicy=saved.shadePolicy
    if(app.isPackaged && !test && bound && endpoint.startsWith('https:') && saved.automatic===true){
      const existing=app.getLoginItemSettings(login)
      automatic=existing.openAtLogin && existing.executableWillLaunchAtLogin
      if(!automatic)info='系统登录启动已停用。需要时请重新开启自动就绪。'
    }
  }else{
    me=await identity(true)
    priv=b64(new Uint8Array(await crypto.subtle.exportKey('pkcs8',me.key)))
    save()
  }
  const preset=join(__dirname,'service.json')
  if(!test && !bound && existsSync(preset)) {
    try {
      const config=JSON.parse(readFileSync(preset,'utf8'))
      // A confirmed switch may replace the old deployment, never a custom or bound origin.
      if(endpoint===LOCAL || endpoint===config.previousOrigin) endpoint=service(config.origin)
    }
    catch {info='预置地址无效，请手动填写 HTTPS 服务地址。'}
  }
  id=await hostId(me.pub)
  networkNote=getRelayStatus(endpoint,dataDir).notice
}
function emit(topic:string,data?:unknown) {
  if(win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('host:event',{topic,data})
}
function state(){
  return {endpoint,enabled,ready,info,automatic,keepAwake,profile,networkNote,captureMode,shadePolicy,
    canSetShade:canSetShade(),live:access?.surface?.snapshot(),liveSid:access?.sid,replacing:!!invite?.replaces,canRegister:app.isPackaged && !test,bound:!!bound,connected:access?.stage==='active',busy:!!access,
    code:pending?.code||'',png:invite?.png||'',expires:invite?.expires||0, test, ...(test?{link:invite?.url,events:count,surfaceReport:access?.surface?.report()}:{})}
}
function refresh(){
  updatePower()
  emit('state',state())
  tray?.setToolTip('CampusDesk · '+(access?.stage==='active'?'正在共享桌面':ready?'允许远程':'未连接'))
}
function send(peer:string,data:object) {
  if(socket?.readyState===WS.OPEN && ready)socket.send(JSON.stringify({type:'send',peer,data}))
}
function deny(peer:string,reason:string) {send(peer,{kind:'error',reason})}
function cancelInvite(reject=false) {
  if(reject && pending) deny(pending.peer,'expired')
  clearTimeout(expire);invite=undefined;pending=undefined;refresh()
}
function hangup(reason?:EndReason) {
  const previous=access
  access=undefined;clearTimeout(timeout)
  previous?.surface?.close()
  if(previous && reason)send(previous.peer,{kind:'error',reason,sid:previous.sid})
  if(previous && reason==='stopped')lastStopped=previous.sid
  const child=native;native=undefined
  if(child?.stdin?.writable)child.stdin.end('reset\n')
  if(previous)emit('end',{sid:previous.sid,reason})
  refresh()
}
function stop(reason='',endReason:EndReason='stopped') {
  attempts.clear()
  ++dialVersion;enabled=false;info=reason;clearTimeout(reconnect);clearInterval(ping)
  hangup(endReason);cancelInvite(true);ready=false
  const old=socket;socket=undefined;old?.close()
  emit('stop');refresh()
}
function startService(){
  if(enabled || lock || suspended || quitting)return
  networkNote=getRelayStatus(endpoint,dataDir).notice
  enabled=true;info='';refresh();void dial()
}
function maybeResume(){
  if(canStandby({automatic,bound:!!bound,endpoint,locked:lock,suspended,packaged:app.isPackaged && !test}) &&
     powerMonitor.getSystemIdleState(1)!=='locked')startService()
}
function removeStartup() {
  if(!automatic)return
  automatic=false
  // Persist denial before removing the OS launch item, so stale entries cannot grant access.
  try {save()} finally {app.setLoginItemSettings({...login,openAtLogin:false})}
}
function manualStop(){
  requestedAtLogin=false
  stop()
  try{removeStartup()}catch{info='远程已停止，无法保存启动设置，请在 Windows 启动应用中检查。'}
  refresh()
}
async function configureStartup(on:boolean){
  if(!app.isPackaged||test)return
  if(!on){manualStop();return}
  if(automatic||!bound||!enabled||!ready||!endpoint.startsWith('https:')||lock||suspended)return
  const previous=bound,site=endpoint
  const choice=await dialog.showMessageBox(win,{type:'question',title:'登录后自动就绪',
    message:'允许这台已绑定的 iPad 在你登录 Windows 后连接？',
    detail:'CampusDesk 会在本用户登录时启动并显示窗口。仅在已绑定设备验证通过后采集主屏和接收键鼠。锁屏或睡眠会断开，解锁后恢复待机。点击「停止远程」或解除绑定会同时关闭登录启动。',
    buttons:['取消','开启自动就绪'],defaultId:0,cancelId:0,noLink:true})
  if(choice.response!==1 || previous!==bound || endpoint!==site || !ready || !enabled || lock || suspended)return
  try{
    app.setLoginItemSettings({...login,openAtLogin:true})
    const readback=app.getLoginItemSettings(login)
    if(!readback.openAtLogin||!readback.executableWillLaunchAtLogin)throw Error('Windows 已禁用此启动项')
    automatic=true;save();info=''
  }catch{
    automatic=false
    app.setLoginItemSettings({...login,openAtLogin:false})
    info='未能启用登录启动，请检查 Windows「启动应用」或写入权限。'
  }
  refresh()
}
function startInput(a:Access) {
  // Never reflect the local browser's own pointer events back into itself.
  const simulate=test||endpoint.startsWith('http:')
  const child=native=spawn(join(__dirname,'win-input.exe'),simulate?['--dry-run']:[],{
    windowsHide:true,stdio:['pipe',test?'pipe':'ignore','pipe']
  })
  const failed=()=>{if(child===native && access===a){info='键鼠模块未能运行。请以普通用户启动，检查桌面状态。';hangup('capture')}}
  child.once('error',failed);child.once('exit',failed);child.stdin?.on('error',failed)
  child.stderr?.on('data',failed)
  if(test)child.stdout?.on('data',d=>{if(String(d).includes('REJECT'))failed()})
}
async function message(peer:string,m:any,ws:WS) {
  if(!ready||!enabled||socket!==ws||typeof peer!=='string'||!m)return
  if(m.kind==='pair') {
    const q=invite
    if(!q||q.replaces!==bound||q.expires<Date.now())return deny(peer,'expired')
    if(bound && m.pub===bound)return deny(peer,'same-device')
    if(pending)return deny(peer,'busy')
    if(typeof m.pub!=='string'||m.pub.length!==122||typeof m.proof!=='string'||!/^[\w-]{43}$/.test(m.proof))return deny(peer,'denied')
    const {proof,code}=await pairing(me.pub,m.pub,q.token)
    if(!timingSafeEqual(Buffer.from(proof),Buffer.from(m.proof)))return deny(peer,'denied')
    await importPub(m.pub)
    if(socket!==ws||q!==invite||Date.now()>=q.expires||pending)return
    pending={peer,pub:m.pub,proof,code}
    if(!test){win.show();win.focus()}
    refresh();return
  }
  if(m.kind==='connect') {
    if(!bound||bound!==m.pub)return deny(peer,'denied')
    // An automatic resume from a suspended tab must not evict a newer session.
    // A deliberate tap may replace it, but only after proving the new signed offer.
    if(lastStopped && m.resumeFrom===lastStopped)return deny(peer,'stopped')
    if(access && m.resumeFrom!==undefined && m.resumeFrom!==access.sid)return deny(peer,'replaced')
    const a=attempts.issue(peer,bound,random())
    if(!a)return deny(peer,'busy')
    const sig=await sign(me.key,transcript('challenge',me.pub,a.pub,a.sid))
    if(attempts.get(peer,a.sid)===a && socket===ws)send(peer,{kind:'challenge',sid:a.sid,sig})
    return
  }
  if(typeof m.sid!=='string')return
  if(m.kind==='bye'){
    if(attempts.get(peer,m.sid))attempts.cancel(peer)
    if(access && access.sid===m.sid && access.peer===peer)hangup()
    return
  }
  if(m.kind!=='offer'||typeof m.sdp!=='string'||!attempts.get(peer,m.sid))return
  const verified=await attempts.authenticate(peer,m.sid,a=>verify(a.pub,m.sig,transcript('offer',me.pub,a.pub,a.sid,m.sdp)))
  if(!enabled || socket!==ws || !ready || lock || suspended)return
  if(!verified || verified.pub!==bound)return deny(peer,'denied')
  // Until the local user confirms a switch, the previous device remains
  // authoritative. Resuming it cancels any outstanding switch invitation.
  if(invite?.replaces)cancelInvite(true)
  if(access)hangup(access.peer===peer?undefined:'replaced')
  const a:Access={peer,sid:verified.sid,pub:verified.pub,stage:'offered'}
  access=a;info='';refresh()
  timeout=setTimeout(()=>{if(access===a)hangup('interrupted')},25000)
  try{
    const display=screen.getPrimaryDisplay()
    const primary=String(display.id)
    const portrait=display.size.height>display.size.width
    // A hardware integration test may only select an offscreen window
    // created by its own process. No IPC accepts a window ID or path.
    const fixture=testSurface?BrowserWindow.getAllWindows().find(w=>w!==win&&!w.isDestroyed()&&
      w.getTitle()==='CampusDesk.test.surface'&&w.webContents.getURL().startsWith('data:text/html')):undefined
    if(testSurface&&!fixture)throw Error('Missing test window')
    const sources=fixture?[]:await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}})
    if(access!==a||!enabled||socket!==ws||lock||suspended)return
    const src=fixture?{id:fixture.getMediaSourceId()}:sources.find(x=>x.display_id===primary) || (sources.length===1?sources[0]:undefined)
    if(!src)throw Error('no primary')
    const {iceServers,notice}=hostIce(endpoint,dataDir)
    networkNote=notice
    const gpu=captureMode!=='compat'&&(!test||!!fixture)
    const target=fixture?.getNativeWindowHandle().readUInt32LE()
    if(testSurface&&!target)throw Error('Invalid test window')
    a.surface=new WindowsSurface({
      sid:a.sid,cursor:captureMode!=='single',policy:canSetShade()?shadePolicy:'off',
      dry:test,fixture:target,frame:win.webContents.mainFrame,
      changed:()=>{if(access===a)refresh()},
      halt:()=>{if(access===a){attempts.clear();info='已通过本机快捷键恢复显示并断开会话。';hangup('stopped')}},
      fallback:()=>{if(access===a)emit('compat',{sid:a.sid})}
    })
    emit('offer',{sid:a.sid,sdp:m.sdp,source:src.id,portrait,profile,iceServers,gpu})
  }catch{
    if(access===a){info='主屏不可用，请检查显示器。之后可直接重连。';hangup('capture')}
  }
}
async function dial() {
  if(!enabled)return
  const version=++dialVersion
  let agent:Awaited<ReturnType<typeof signalingAgent>>
  let ws:WS
  try {
    agent=await signalingAgent(endpoint,url=>session.defaultSession.resolveProxy(url))
    if(!enabled||version!==dialVersion){agent?.destroy();return}
    ws=socket=new WS(wsUrl(endpoint,id,'host'),{agent,handshakeTimeout:10000,maxPayload:110000,perMessageDeflate:false})
  } catch {
    agent?.destroy()
    if(enabled&&version===dialVersion){
      info='系统网络设置无法用于连接服务，请核对设置。正在重试…'
      refresh();reconnect=setTimeout(dial,4000)
    }
    return
  }
  ws.once('close',()=>agent?.destroy())
  let queue=Promise.resolve()
  ws.on('message',raw=>{
    queue=queue.then(async()=>{
      if(!enabled||socket!==ws)return
      const p=JSON.parse(String(raw))
      if(p.type==='ready'||p.type==='pong')lastPong=Date.now()
      if(p.type==='challenge'&&!ready && /^[\w-]{43}$/.test(p.nonce)){
        const sig=await sign(me.key,'campusdesk-host-v1:'+p.nonce)
        if(socket===ws && ws.readyState===WS.OPEN)ws.send(JSON.stringify({type:'register',pub:me.pub,sig}))
      }else if(p.type==='ready'){
        ready=true;info='';refresh()
      }else if(p.type==='gone'){
        attempts.cancel(p.peer)
        if(access?.peer===p.peer)hangup()
        if(pending?.peer===p.peer)cancelInvite()
      }else if(p.type==='message')await message(p.peer,p.data,ws)
    }).catch(()=>{if(socket===ws){info='已拒绝无效的信令消息。';refresh()}})
  })
  ws.on('open',()=>{
    if(ws!==socket)return
    lastPong=Date.now();clearInterval(ping)
    ping=setInterval(()=>{
      if(Date.now()-lastPong>36000)ws.terminate()
      else if(ready&&ws.readyState===WS.OPEN)ws.send('{"type":"ping"}')
    },12000)
  })
  ws.on('error',()=>{if(socket===ws){info=endpoint===LOCAL?'请启动「本地联调」，或填写已部署的 HTTPS 地址。':'连接服务不可达，请核对地址和网络。';refresh()}})
  ws.on('close',code=>{
    if(ws!==socket)return
    ready=false;socket=undefined;clearInterval(ping);attempts.clear();hangup();cancelInvite()
    if(code===4001||code===4003){stop('设备注册失败或已在其他窗口启动。');return}
    if(enabled){info=info||'信令已断开，正在尝试重新连接…';refresh();reconnect=setTimeout(dial,4000)}
  })
}
async function action(type:string,arg:any) {
  if(type==='state')return state()
  if(type==='start'&&!enabled){
    const dest=service(arg)
    if(test&&dest!==LOCAL)throw Error('联调只允许回环连接')
    if(bound&&endpoint!==dest)throw Error('请先解除原服务的设备绑定。')
    if(lock||suspended||powerMonitor.getSystemIdleState(1)==='locked')throw Error('请先解锁 Windows。')
    endpoint=dest;save();startService()
  }else if(type==='stop')manualStop()
  else if(type==='automatic' && typeof arg==='boolean')await configureStartup(arg)
  else if(type==='keepAwake' && typeof arg==='boolean' && bound && !test){
    const old=keepAwake;keepAwake=arg
    try{save()}catch(e){keepAwake=old;throw e}
    refresh()
  }else if(type==='shadePolicy' && canSetShade() && !access && isPolicy(arg) && captureMode!=='compat'){
    // Persistent consent can only be changed while no one is connected.
    const old=shadePolicy;shadePolicy=arg
    try{save()}catch(e){shadePolicy=old;throw e}
    refresh()
  }else if(type==='captureMode'&&bound&&!access&&
    (arg==='single'||arg==='windows'||(arg==='compat'&&shadePolicy==='off'))){
    const old=captureMode;captureMode=arg
    try{save()}catch(e){captureMode=old;throw e}
    refresh()
  }else if(type==='shadeNow'&&typeof arg==='boolean'&&access?.stage==='active'){
    access.surface?.privacy(arg)
  }else if(type==='quality' && isProfile(arg)){
    const old=profile;profile=arg
    try{save()}catch(e){profile=old;throw e}
    if(access)emit('quality',{sid:access.sid,profile})
    refresh()
  }else if(type==='hangup'){attempts.clear();hangup('stopped')}
  else if(type==='revoke'){
    attempts.clear();hangup('denied');cancelInvite(true);bound='';keepAwake=false;shadePolicy='off';captureMode='single'
    if(automatic){automatic=false;app.setLoginItemSettings({...login,openAtLogin:false})}
    try{save()}catch{stop('无法保存解除授权状态，请勿重启并检查磁盘。');throw Error('授权记录写入失败')}
    refresh()
  }else if(type==='cancel-switch'&&invite?.replaces){
    cancelInvite(true)
  }else if(ready && !access && ((type==='invite'&&!bound)||(type==='switch'&&!!bound))){
    cancelInvite(true)
    const token=random(), expires=Date.now()+PAIR_LIFETIME
    const url=inviteUrl(endpoint,{v:1,name,pub:me.pub,token})
    const current=invite={token,expires,url,png:'',replaces:bound}
    const png=await QRCode.toDataURL(url,{width:512,margin:4,errorCorrectionLevel:'M'})
    if(invite!==current)return
    current.png=png;expire=setTimeout(()=>cancelInvite(true),Math.max(0,expires-Date.now()));refresh()
  }else if(type==='copy'&&invite && Date.now()<invite.expires){
    clipboard.writeText(invite.url)
  }else if(type==='approve'&&pending&&invite){
    const p=pending,q=invite
    const sig=await sign(me.key,transcript('bound',me.pub,p.pub,p.proof,name))
    if(q!==invite||p!==pending||Date.now()>=q.expires||!ready||q.replaces!==bound||access)return
    // Switch atomically. Cancellation, a stale request or a failed save must
    // never discard the user's old device, and login consent does not transfer.
    const before={bound,automatic,keepAwake,shadePolicy,captureMode}
    bound=p.pub
    automatic=false;keepAwake=false;shadePolicy='off';captureMode='single'
    try {save()}catch{
      bound=before.bound;automatic=before.automatic;keepAwake=before.keepAwake;shadePolicy=before.shadePolicy;captureMode=before.captureMode
      throw Error('设备记录保存失败')
    }
    attempts.clear()
    if(before.automatic){
      try {app.setLoginItemSettings({...login,openAtLogin:false})}
      catch {info='已换绑且不再自动就绪。请核对 Windows 的启动应用。'}
    }
    send(p.peer,{kind:'bound',sig});cancelInvite()
  }else if(type==='reject')cancelInvite(true)
  else if(access && access.sid===arg?.sid) {
    const a=access
    if(type==='surface-open'&&a.stage==='offered'&&captureMode!=='compat'&&(!test||testSurface)){
      void a.surface?.start()
    }else if(type==='surface-ready')a.surface?.ready()
    else if(type==='surface-failed')a.surface?.fallback()
    else if(type==='surface-pulse'&&a.stage==='active')a.surface?.pulse(arg.n)
    else if(type==='surface-lost'&&a.stage==='active')a.surface?.routeLost()
    else if(type==='view'&&a.stage==='active'&&viewRequest(arg.request)){
      const m=arg.request
      if(m.op==='privacy')a.surface?.privacy(m.value)
      else if(m.op==='cursor')a.surface?.cursor(m.value)
      // Session-only: unlike the Windows selector, this never calls save().
      else if(m.op==='quality')emit('quality',{sid:a.sid,profile:m.value})
    }else if(type==='answer'&&a.stage==='offered'&&typeof arg.sdp==='string'){
      const sig=await sign(me.key,transcript('answer',me.pub,a.pub,a.sid,arg.sdp))
      if(access!==a)return
      a.stage='answered';send(a.peer,{kind:'answer',sid:a.sid,sdp:arg.sdp,sig})
    }else if(type==='active'&&a.stage==='answered'){
      clearTimeout(timeout);a.stage='active';count=0;info='';startInput(a);refresh()
    }else if(type==='left')hangup()
    else if(type==='ended')hangup('interrupted')
    else if(type==='failed'){info='桌面串流协商失败，请检查网络和主显示器。';hangup('capture')}
  }
  return state()
}

function restore(){if(access?.surface)access.surface.privacy(false);win.show();if(win.isMinimized())win.restore();win.focus()}
function trayIcon() {
  const buf=Buffer.alloc(32*32*4)
  for(let y=2;y<30;y++)for(let x=1;x<31;x++){
    const i=(y*32+x)*4
    const light=((x===6||x===25)&&y>=7&&y<=21)||((y===7||y===21)&&x>=6&&x<=25)
      ||(y===25&&x>=11&&x<=20)||(x===16&&y>=21&&y<=25)
    buf.set(light?[197,255,189,255]:[72,81,10,255],i)
  }
  return nativeImage.createFromBitmap(buf,{width:32,height:32})
}
function setup() {
  win=new BrowserWindow({show:!test,width:1020,height:790,minWidth:820,minHeight:620,icon:trayIcon(),title:'CampusDesk',autoHideMenuBar:true,
    webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,
      backgroundThrottling:false,webSecurity:true,devTools:!app.isPackaged}})
  Menu.setApplicationMenu(null)
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  win.webContents.on('render-process-gone',()=>{stop();app.quit()})
  win.webContents.on('will-prevent-unload',e=>e.preventDefault())
  win.webContents.on('did-start-navigation',(_,url,_inPlace,main)=>{if(main&&enabled)stop()})
  win.on('minimize',()=>{if(!test) win.hide()})
  win.on('close',()=>{stop()})
  win.on('closed',()=>{if(!quitting)app.quit()})
  tray=new Tray(trayIcon())
  tray.setContextMenu(Menu.buildFromTemplate([{label:'显示 CampusDesk',click:restore},
    {label:'恢复屏幕并断开本次会话',click:()=>{if(access){attempts.clear();hangup('stopped')}}},
    {label:'停止远程并取消登录启动',click:manualStop},{type:'separator'},{label:'退出',click:()=>app.quit()}]))
  tray.on('click',restore)
  lock=powerMonitor.getSystemIdleState(1)==='locked'
  powerMonitor.on('lock-screen',()=>{lock=true;stop(automatic?'锁屏暂停，解锁后自动就绪。':'已锁屏，解锁后请允许远程。',automatic?'paused':'stopped')})
  powerMonitor.on('unlock-screen',()=>{lock=false;maybeResume()})
  powerMonitor.on('suspend',()=>{suspended=true;stop('电脑睡眠，远程连接已暂停。',automatic?'paused':'stopped')})
  powerMonitor.on('resume',()=>{suspended=false;maybeResume()})
  const layoutChanged=()=>{attempts.clear();if(access)hangup('capture')}
  screen.on('display-removed',layoutChanged)
  screen.on('display-added',layoutChanged)
  screen.on('display-metrics-changed',(_event,_d,keys)=>{
    if(keys.includes('bounds')||keys.includes('rotation'))layoutChanged()
  })
  const trusted=(frame:Electron.WebFrameMain|null|undefined)=>frame===win.webContents.mainFrame&&frame?.url===page
  // No general display picker; a source is supplied only for a verified, current session.
  session.defaultSession.setDisplayMediaRequestHandler((_req,respond)=>respond({}))
  ipcMain.handle('host:action',(e,type,arg)=>{
    if(!trusted(e.senderFrame))throw Error('非本机控制页面')
    return action(type,arg)
  })
  ipcMain.on('host:input',(e,sid,m)=>{
    if(!trusted(e.senderFrame)||!enabled||access?.stage!=='active'||access.sid!==sid||!native?.stdin?.writable)return
    const line=inputLine(m)
    if(!line)return
    if(native.stdin.writableLength>65536){hangup('stopped');return}
    native.stdin.write(line+'\n')
    if(test)count++
  })
  void win.loadFile(join(__dirname,'index.html')).then(()=>{
    uiReady=true
    if(requestedAtLogin)maybeResume()
  })
}
if(!app.requestSingleInstanceLock())app.quit()
else {
  app.on('second-instance',(_event,argv)=>{
    if(argv.includes('--campusdesk-login')&&!quitting) {
      requestedAtLogin=true
      if(uiReady)maybeResume()
    }
    if(win&&!win.isDestroyed()&&!quitting)restore()
  })
  app.on('before-quit',()=>{quitting=true;stop()})
  app.whenReady().then(load).then(setup).catch(e=>{
    if(!test)dialog.showErrorBox('无法启动 CampusDesk',e.message)
    console.error('startup:',e.message)
    app.exit(1)
  })
}