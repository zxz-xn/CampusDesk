import {isProfile,shadeHint,type ViewRequest,type ViewStatus} from '../../packages/protocol/session'

const chords={
  escape:['Escape'],swap:['AltLeft','Tab'],desktop:['MetaLeft','KeyD'],
  undo:['ControlLeft','KeyZ'],copy:['ControlLeft','KeyC'],paste:['ControlLeft','KeyV']
}
export function chord(name:string){
  if(!Object.hasOwn(chords,name))return []
  const codes=chords[name as keyof typeof chords]
  return [...codes.map(code=>({t:'key',code,down:true})),
    ...[...codes].reverse().map(code=>({t:'key',code,down:false}))]
}

// If a delayed request resolves after disconnect, release it instead of
// keeping the iPad on. A system release must never turn the lock back on.
export class WakeKeeper {
  private generation=0
  private held?:WakeLockSentinel
  constructor(private request:()=>Promise<WakeLockSentinel>,private label:(on:boolean,note:string)=>void){}
  async start(){
    const version=++this.generation
    if(this.held)return
    this.label(false,'正在申请…')
    try{
      const token=await this.request()
      if(version!==this.generation){await token.release().catch(()=>{});return}
      if(token.released)throw Error('Released')
      this.held=token
      token.addEventListener('release',()=>{
        if(this.held!==token)return
        this.held=undefined;this.label(false,'系统已停止保持亮屏')
      },{once:true})
      this.label(true,'断开或切到后台时自动关闭')
    }catch{if(version===this.generation)this.label(false,'系统未允许，请检查省电模式')}
  }
  stop(){
    this.generation++
    const old=this.held;this.held=undefined
    if(old)void old.release().catch(()=>{})
    this.label(false,'仅在远程窗口位于前台时')
  }
}

type PointerMode='computer'|'ipad'|'both'
export function pointerMode(s:unknown):PointerMode{
  return s==='ipad'||s==='both'?s:'computer'
}
// Never make an unconfirmed request the reason to hide the only pointer.
// An old host without status keeps the local pointer visible.
export function pointerState(mode:PointerMode,s?:ViewStatus){
  return {hideLocal:mode==='computer'&&!!s?.cursor,includeCursor:mode!=='ipad',
    pending:!!s?.native&&s.cursor!==(mode!=='ipad')}
}
type Hooks={
  video:HTMLVideoElement;clearInput:()=>void;focus:()=>void;hideStats:()=>void;send:(m:unknown)=>void
}
export function sessionTools({video,clearInput,focus,hideStats,send}:Hooks){
  const el=<T extends HTMLElement=HTMLButtonElement>(id:string)=>document.getElementById(id) as T
  const panel=el('sessionPanel'),privacy=el('shadeButton'),settings=el('settingsButton')
  const pointer=el<HTMLSelectElement>('remotePointer'),quality=el<HTMLSelectElement>('remoteQuality')
  const readonly=el('watchOnly'),wake=el('wake'),full=el('fullscreen')
  const bar=el('toolbar'),unlock=el('unlockInput')
  let status:ViewStatus|undefined,active=false,locked=false,flashTimer=0
  let wasPending=false
  const set=(btn:HTMLElement,value:boolean)=>btn.setAttribute('aria-checked',String(value))
  const check=(btn:HTMLElement)=>btn.getAttribute('aria-checked')==='true'
  let preferred=pointerMode(null)
  function dock(left:boolean){
    bar.dataset.dock=left?'left':'right'
    el('dock').textContent=left?'移至右侧':'移至左侧'
  }
  try{
    dock(localStorage.getItem('campusdesk.dock')==='left')
    preferred=pointerMode(localStorage.getItem('campusdesk.pointer'))
  }catch{dock(false)}
  el('dock').onclick=()=>{
    dock(bar.dataset.dock!=='left')
    try{localStorage.setItem('campusdesk.dock',bar.dataset.dock!)}catch{}
  }
  function showPanel(open:boolean){
    if(open){
      clearInput();hideStats()
      el('flash').hidden=true
    }
    settings.setAttribute('aria-expanded',String(open))
    panel.hidden=el('panelBack').hidden=!open
    if(open){panel.scrollTop=0;el('panelClose').focus({preventScroll:true})}
    else focus()
  }
  const close=()=>{if(!panel.hidden)showPanel(false)}
  const flash=(text:string)=>{
    clearTimeout(flashTimer)
    el('flash').textContent=text;el('flash').hidden=false
    flashTimer=window.setTimeout(()=>{el('flash').hidden=true},3000)
  }
  settings.onclick=()=>showPanel(panel.hidden)
  el('panelClose').onclick=el('panelBack').onclick=close
  window.addEventListener('keydown',e=>{
    if(!active||panel.hidden||e.code!=='Escape')return
    e.preventDefault();e.stopImmediatePropagation();close()
  },true)
  function editing(readOnly:boolean){
    clearInput()
    locked=readOnly
    set(readonly,locked)
    unlock.hidden=!locked
    for(const btn of el('quickKeys').querySelectorAll('button'))btn.disabled=locked
  }
  readonly.onclick=()=>editing(!locked)
  unlock.onclick=()=>{editing(false);focus()}
  for(const btn of el('quickKeys').querySelectorAll('button')){
    btn.onclick=()=>{
      if(!active||locked)return
      clearInput()
      for(const packet of chord(btn.dataset.chord||''))send(packet)
      close()
    }
  }
  const keeper=new WakeKeeper(()=>navigator.wakeLock.request('screen'),(on,text)=>{
    set(wake,on);el('wakeNote').textContent=text
  })
  wake.disabled=!navigator.wakeLock?.request
  if(wake.disabled)el('wakeNote').textContent='当前浏览器不支持'
  wake.onclick=()=>{if(active){if(check(wake))keeper.stop();else void keeper.start()}}
  // Only fullscreen the document. Native video fullscreen would swallow
  // input and the emergency disconnect control on the iPad.
  const doc=document as Document & {webkitFullscreenElement?:Element;webkitFullscreenEnabled?:boolean;webkitExitFullscreen?:()=>void}
  const root=document.documentElement as HTMLElement & {webkitRequestFullscreen?:()=>void}
  const fullscreen=()=>!!(document.fullscreenElement||doc.webkitFullscreenElement)
  const exitFull=async()=>{
    if(document.fullscreenElement)await document.exitFullscreen()
    else if(doc.webkitFullscreenElement)doc.webkitExitFullscreen?.()
  }
  function fullLabel(){
    full.hidden=!(document.fullscreenEnabled&&root.requestFullscreen)&&
      !(doc.webkitFullscreenEnabled&&root.webkitRequestFullscreen&&doc.webkitExitFullscreen)
    full.textContent=fullscreen()?'退出全屏':'全屏显示'
  }
  fullLabel()
  for(const name of ['fullscreenchange','webkitfullscreenchange'])document.addEventListener(name,fullLabel)
  full.onclick=async()=>{
    if(!active)return
    try{
      if(fullscreen())await exitFull()
      else if(document.fullscreenEnabled&&root.requestFullscreen)await root.requestFullscreen()
      else root.webkitRequestFullscreen?.()
      if(!active)await exitFull()
      close()
    }catch{close();flash('此窗口无法全屏，可从主屏幕打开网页版')}
  }
  function issue(m:ViewRequest){if(active&&status)send(m)}
  function hint(s?:ViewStatus){
    return !s?'等待 1.0 宿主端，旧版仍可观看与操作':
      !s.native?'兼容采集不支持隐私屏。断开后在电脑选择原生采集。':
      s.policy==='off'?'电脑屏幕可见。断开后在电脑「本机隐私屏」选「连接时自动黑屏」。':shadeHint(s)
  }
  privacy.onclick=()=>{
    if(!active)return
    if(!status||status.policy==='off'||!status.native){showPanel(true);return}
    close()
    if(status.shade==='stopping')return
    issue({t:'view',op:'privacy',value:status.shade==='off'})
    focus()
  }
  let waitPointer=0
  function syncPointer(s?:ViewStatus){
    const {hideLocal,pending}=pointerState(preferred,s)
    video.dataset.computerCursor=String(!!s?.cursor)
    video.dataset.hideLocal=String(hideLocal)
    pointer.disabled=!s?.native
    pointer.value=preferred
    if(!pending)clearTimeout(waitPointer)
    el('pointerNote').textContent=pointer.disabled?'切换需要 Windows 原生采集':
      pending?'正在等待电脑确认…':preferred==='ipad'?'仅使用 iPad 指针':
      preferred==='both'?'同时显示两个指针':'画面内隐藏本地指针，系统界面除外'
  }
  function requestPointer(){
    if(!status?.native)return
    clearTimeout(waitPointer)
    waitPointer=window.setTimeout(()=>{
      if(active&&pointerState(preferred,status).pending)
        el('pointerNote').textContent='电脑未确认，保留当前指针。请切换后重试。'
    },2200)
    issue({t:'view',op:'cursor',value:preferred!=='ipad'})
  }
  pointer.onchange=()=>{
    if(!active||!status?.native)return
    preferred=pointerMode(pointer.value)
    try{localStorage.setItem('campusdesk.pointer',preferred)}catch{}
    syncPointer(status)
    // Also send when the previous request is still in flight.
    requestPointer()
  }
  quality.onchange=()=>{
    if(status&&isProfile(quality.value))issue({t:'view',op:'quality',value:quality.value})
  }
  function update(next?:ViewStatus){
    const prev=status
    status=next
    const on=next?.shade==='on',pending=next?.shade==='starting'
    const changed=prev?.shade!==next?.shade || prev?.issue!==next?.issue
    privacy.setAttribute('aria-pressed',String(on))
    privacy.disabled=next?.shade==='stopping'
    // Keep an unsuccessful curtain visible after the toast expires and
    // even if the dock is folded. Only a confirmed helper ACK means "on".
    const failed=next?.shade==='off'&&next.issue!=='none'
    const denied=next?.policy==='off'
    bar.dataset.privacy=on?'on':failed?'warn':'off'
    const label=on?'恢复屏幕':pending?'取消黑屏':privacy.disabled?'恢复中':failed?'屏幕可见':denied?'未授权黑屏':'隐私屏'
    el('shadeCaption').textContent=label
    privacy.setAttribute('aria-label',failed||denied?label+'，'+hint(next):label)
    el('panelMessage').textContent=hint(next)
    el('panelState').dataset.shade=next?.shade||'off'
    el('panelState').dataset.warn=String(!!next&&next.issue!=='none')
    if(changed&&next&&panel.hidden&&(on||denied||next.issue!=='none'||prev?.shade==='on'||wasPending)&&!privacy.disabled&&!pending){
      flash(hint(next))
    }
    wasPending=pending||privacy.disabled
    syncPointer(next)
    quality.disabled=!next||next.switching
    if(next&&!next.switching&&quality.value!==next.quality)quality.value=next.quality
    el('qualityLabel').textContent=next?.switching?'切换中…':next?'仅本次连接生效':'需 1.0 宿主端'
    if(!prev?.native&&pointerState(preferred,next).pending)requestPointer()
  }
  return {
    close,
    blocked:()=>locked||!panel.hidden,
    render(streaming:boolean,s?:ViewStatus){
      if(!streaming){
        if(active){
          close();clearTimeout(flashTimer);el('flash').hidden=true
          if(!wake.disabled)keeper.stop()
          if(fullscreen())void exitFull().catch(()=>{})
          clearTimeout(waitPointer);video.dataset.hideLocal='false'
          status=undefined;wasPending=false
        }
        active=false;return
      }
      if(active&&s===status)return
      active=true
      update(s)
    }
  }
}
