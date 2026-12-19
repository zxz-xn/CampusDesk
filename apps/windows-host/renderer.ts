import {ControlLease,LIVE_PROTOCOL,PULSE_MS,type EndReason} from '../../packages/protocol/control'
import {encodeStatus,viewRequest,shadeHint,type ShadePolicy,type Surface,type ViewStatus} from '../../packages/protocol/session'
import {GpuDesktop} from './gpu-desktop'
import {LOCAL,service,localSDP} from '../../packages/protocol'
import {isProfile,profiles,type Profile} from './policy'
import {DesktopPicture,desktopSource} from './desktop-picture'
import {streamReport} from '../../packages/protocol/metrics'
type Snapshot={
  automatic:boolean;replacing:boolean;keepAwake:boolean;profile:Profile;networkNote:string;canRegister:boolean;
  endpoint:string;enabled:boolean;ready:boolean;info:string;bound:boolean;connected:boolean;busy:boolean;
  code:string;png:string;expires:number;test:boolean
  shadePolicy:ShadePolicy;captureMode:'single'|'windows'|'compat';canSetShade:boolean
  live?:Surface;liveSid?:string
}
declare global {
  interface Window {desk:{
    action(type:string,arg?:unknown):Promise<Snapshot>
    input(sid:string,data:unknown):void
    listen(cb:(e:{topic:string,data:any})=>void):void
  }}
}
const desk=window.desk
const el=<T extends HTMLElement=HTMLButtonElement>(id:string)=>document.getElementById(id) as T
const endpoint=el<HTMLInputElement>('endpoint'),img=el<HTMLImageElement>('qr')
let state:Snapshot|undefined, picture:DesktopPicture|undefined, peer:RTCPeerConnection|undefined, sid='', starting=false
let lease:ControlLease|undefined, pulse=0
let gpu:GpuDesktop|undefined, updates:RTCDataChannel|undefined, lastStatus=''
function publish(force=false){
  if(!state?.connected||state.liveSid!==sid||!state.live||!picture||updates?.readyState!=='open')return
  const data:ViewStatus={t:'desk',v:1,...state.live,...picture.status()}
  const text=encodeStatus(data)
  if(!force&&lastStatus===text)return
  try{updates.send(text);lastStatus=text}catch{/* normal channel loss is handled by the lease */}
}
function displaySettings(s:Snapshot){
  el('displayBlock').hidden=!s.bound||s.replacing
  const policy=el<HTMLSelectElement>('shadePolicy'),mode=el<HTMLSelectElement>('captureMode')
  policy.value=s.shadePolicy
  mode.value=s.captureMode
  policy.disabled=s.busy||!s.canSetShade||s.captureMode==='compat'
  mode.disabled=s.busy||!s.bound
  el<HTMLOptionElement>('compatOption').disabled=s.shadePolicy!=='off'
  const live=s.live
  const on=live?.shade==='on',pending=live?.shade==='starting'
  el('shadeNow').hidden=!s.connected||s.shadePolicy==='off'
  el('shadeNow').disabled=!live?.native||live.shade==='stopping'
  el('shadeNow').textContent=on||pending?'恢复屏幕':'本次黑屏'
  el('shadeNow').setAttribute('aria-pressed',String(on))
  const hint=el('shadeHint')
  hint.classList.toggle('alert',!!live&&(live.issue!=='none'||(s.connected&&s.shadePolicy==='off')))
  hint.textContent=s.connected&&live?
    [live.native?(live.cursor?'含电脑光标':'只保留 iPad 光标'):'兼容采集',
      s.shadePolicy==='off'?'实体屏可见，断开后选择「连接时自动黑屏」':shadeHint(live)].join(' · '):
    !s.canSetShade?'正式 HTTPS 入口绑定后才可开启隐私屏。':
    s.captureMode==='compat'?'使用 0.4 采集方式，含电脑光标，不支持隐私屏。':
    s.shadePolicy==='auto'?'连接后自动请求遮挡，断开恢复。请在电脑旁确认首次效果。':
    s.shadePolicy==='manual'?'仅在本次会话点击黑屏时遮挡，断开自动恢复。':
    '实体屏可见。若要遮挡，先在此选择「连接时自动黑屏」。采集边框不代表黑屏。'
  el('escapeHint').hidden=s.shadePolicy==='off'
  publish()
}
let disconnectTimer=0, busy=false, meter=0
function note(msg:string) {el('detail').textContent=msg}
function clock(){
  const s=state
  if(!s)return
  const secs=Math.max(0,Math.ceil((s.expires-Date.now())/1000))
  el('expires').textContent=s.png && secs?'剩余 '+secs+' 秒 · 仅可使用一次':
    s.bound?'请在新窗口核对，仅在本人操作时确认':s.ready?'点击下方按钮开始绑定':'请先开启远程访问'
}
function draw(s:Snapshot){
  if(!state||s.enabled||s.endpoint!==state.endpoint)endpoint.value=s.endpoint
  state=s
  displaySettings(s)
  el('pairPanel').hidden=s.bound&&!s.replacing
  el('standbyPanel').hidden=!s.bound||s.replacing
  el('pairTitle').textContent=s.replacing?'更换使用入口':'绑定 iPad'
  el('pairHint').textContent=s.replacing?'从新入口扫码或粘贴链接，确认前保留旧绑定。':'在 iPad 客户端扫码；只需绑定一次。'
  el('switch').hidden=!s.bound
  el('switch').disabled=!s.ready||s.busy||!!s.code
  el('switch').textContent=s.replacing?'取消更换':'更换入口'
  el('switch').title=s.busy?'请先断开会话':!s.ready?'请先允许远程':'更换浏览器或主屏幕 App，不必先删除旧记录'
  el('confirmTitle').textContent=s.replacing?'确认改用新入口？':'确认绑定这台设备？'
  el('confirmHint').textContent=s.replacing?
    '仅在两端数字一致时确认。原入口会立即失效，登录自动就绪与防睡眠需要重新开启。':
    '请核对 iPad 上显示的数字。只有两端一致，且本次操作由你发起时，才允许绑定。'
  el('approve').textContent=s.replacing?'确认更换':'确认绑定'
  const auto=el<HTMLInputElement>('automatic')
  auto.checked=s.automatic
  auto.disabled=!s.canRegister || !s.bound || !s.endpoint.startsWith('https:') || (!s.automatic && !s.ready)
  el('autoHint').textContent=s.automatic?'已启用。锁屏时暂停，解锁后恢复。取消会停止远程。':
    !s.canRegister||s.endpoint.startsWith('http:')?'仅正式版 HTTPS 连接可启用。':!s.ready?'先点「允许远程」，上线后可开启。':'只允许已绑定设备。锁屏时暂停，解锁后恢复。'
  el<HTMLInputElement>('keepAwake').checked=s.keepAwake
  el<HTMLInputElement>('keepAwake').disabled=s.test||!s.bound
  el<HTMLSelectElement>('quality').value=s.profile
  const preset=profiles[s.profile]
  el('qualityHint').textContent=({
    native:'保留细节，流量较高',
    reading:'保留分辨率，降低帧率',
    sharp:'适合 16:9 屏幕',
    balanced:'兼顾画面和帧率',
    smooth:'优先流畅，节省流量'
  })[s.profile]+' · 上限 '+preset.bitrate/1e6+' Mbps'
  el('networkNote').textContent=s.networkNote
  if(!s.connected){el('path').textContent=s.busy?'验证通过，正在建立画面…':s.ready?'等待 iPad 连接':'未连接';el('numbers').textContent=''}
  const phase=s.connected?'connected':s.ready?'online':s.info?'error':s.enabled?'waiting':'off'
  document.body.dataset.phase=phase
  el('status').textContent=({off:'远程访问已关闭',online:'在线 · 等待连接',connected:'正在共享桌面',waiting:'正在连接服务',error:'需要处理'})[phase]
  note(s.info||(s.test?'本机验收 · 不向 Windows 发送真实键鼠。':
    s.connected?(s.endpoint.startsWith('http:')?'本机回环仅验证画面和键鼠通道，不回写本机输入。':'已绑定设备正在查看并操作此电脑。'):s.ready?s.bound?'可最小化到托盘。iPad 断开后仍可再次连接。':
    s.endpoint===LOCAL?'本机联调：生成后复制链接，在本机浏览器打开。':'请生成配对码并使用 iPad 扫描。':
    s.enabled?'正在注册电脑…':'仅在已绑定的设备验证通过后共享主屏。'))
  el('toggle').textContent=s.enabled?'停止远程':'允许远程'
  endpoint.disabled=el('local').disabled=s.enabled||s.bound||starting
  el('toggle').disabled=starting
  el('hangup').disabled=!s.busy
  el('revoke').disabled=!s.bound
  el('bound').textContent=s.replacing?'旧入口仍有效':s.bound?'已授权 1 台设备':'暂无绑定设备'
  el('generate').disabled=!s.ready||(s.bound&&!s.replacing)||!!s.code
  el('generate').textContent=s.png?'刷新配对码':'生成配对码'
  el('copy').disabled=!s.png
  if(s.png){if(img.getAttribute('src')!==s.png)img.src=s.png}else img.removeAttribute('src')
  img.hidden=!s.png;el('qrEmpty').hidden=!!s.png
  el('qrEmpty').querySelector('span')!.textContent=s.bound?'已完成绑定':'等待生成配对码'
  el('pending').hidden=!s.code;el('code').textContent=s.code
  clock()
}
function end(reason?:EndReason){
  clearInterval(pulse)
  updates=undefined;lastStatus=''
  const previous=lease;lease=undefined
  previous?.close(reason)
  clearTimeout(disconnectTimer);clearInterval(meter)
  const old=peer;peer=undefined;sid=''
  old?.close()
}
function release(reason?:EndReason){
  end(reason)
  const old=picture;picture=undefined
  old?.close()
  gpu?.close();gpu=undefined
  el('capture').textContent=''
}
async function offer(msg:{sid:string,sdp:string,source:string,portrait:boolean,profile:Profile,iceServers:RTCIceServer[],gpu:boolean}) {
  release();sid=msg.sid
  if(!state?.enabled)return
  let control=false
  try{
    const pc=peer=new RTCPeerConnection({iceServers:msg.iceServers,iceTransportPolicy:'all'})
    // Only the main process can send this event, after verifying the bound peer's signed SDP.
    let pictureRevision=0
    const source=gpu=new GpuDesktop(msg.sid,msg.gpu,desktopSource(msg.source,msg.portrait),
      op=>desk.action(op,{sid:msg.sid}),()=>{if(peer===pc)picture?.recoverSource()})
    const display=picture=new DesktopPicture(msg.profile,mode=>source.open(mode),
      ()=>{if(peer===pc)void desk.action('ended',{sid:msg.sid})},
      text=>{
        if(peer!==pc)return
        pictureRevision++
        publish()
        el('capture').textContent=text
        el('numbers').textContent=''
      })
    const opened=await display.start()
    if(!opened||peer!==pc||sid!==msg.sid||!state?.enabled){display.close();return}
    pc.ondatachannel=e=>{
      const ch=e.channel
      if(control||ch.label!=='control-v1'||!ch.ordered||pc!==peer){ch.close();return}
      control=true
      let initialized=false
      const started=()=>{
        if(peer!==pc||initialized)return
        initialized=true
        // Old clients do not advertise a heartbeat. Only require it when negotiated.
        if(ch.protocol===LIVE_PROTOCOL){
          const live=lease=new ControlLease('host',text=>ch.send(text),reason=>{
            if(peer!==pc)return
            desk.input(msg.sid,{t:'reset'})
            void desk.action(reason==='left'?'left':'ended',{sid:msg.sid})
          })
          updates=ch
          pulse=window.setInterval(()=>live.tick(),PULSE_MS)
        }
        void desk.action('active',{sid:msg.sid})
        clearInterval(meter)
        meter=window.setInterval(async()=>{
          try{
            const version=pictureRevision
            const report=await streamReport(pc,true)
            if(peer!==pc||version!==pictureRevision)return
            el('path').textContent=report.path
            if(/^\d+×\d+/.test(report.numbers))el('capture').textContent=display.describe()
            el('numbers').textContent=report.numbers.replace(/^(\d+×\d+)/,'发送 $1')
          }catch{/* peer ended during sampling */}
        },1500)
      }
      ch.onopen=started
      if(ch.readyState==='open')started()
      let updateAt=0,credits=8,sequence=0
      ch.onmessage=e=>{
        if(pc!==peer||typeof e.data!=='string'||e.data.length>512)return
        try{
          const data=JSON.parse(e.data)
          if(lease?.consume(data)){
            if(data?.t==='pulse'&&Number.isSafeInteger(data.n)&&data.n>sequence){
              sequence=data.n
              if(msg.gpu)void desk.action('surface-pulse',{sid:msg.sid,n:sequence})
            }
            return
          }
          if(data?.t==='view'){
            if(!initialized||ch!==updates||!viewRequest(data))return
            const now=performance.now()
            // A restore command must never be dropped by the rate limiter.
            credits=Math.min(8,credits+(now-updateAt)/150)
            updateAt=now
            if(credits<1&&!(data.op==='privacy'&&!data.value))return
            credits=Math.max(0,credits-1)
            void desk.action('view',{sid:msg.sid,request:data}).then(()=>{if(peer===pc)publish(true)})
            return
          }
          desk.input(msg.sid,data)
        }catch{}
      }
      ch.onclose=()=>{if(pc===peer)void desk.action('ended',{sid:msg.sid})}
    }
    pc.onconnectionstatechange=()=>{
      if(peer!==pc)return
      clearTimeout(disconnectTimer)
      if(pc.connectionState==='disconnected'){
        void desk.action('surface-lost',{sid:msg.sid})
        desk.input(msg.sid,{t:'reset'})
        disconnectTimer=window.setTimeout(()=>{if(peer===pc)void desk.action('ended',{sid:msg.sid})},4500)
      }
      if(pc.connectionState==='failed')void desk.action('ended',{sid:msg.sid})
    }
    await pc.setRemoteDescription({type:'offer',sdp:msg.sdp})
    if(peer!==pc)return
    const sender=pc.addTrack(opened.track,opened.stream)
    const answer=await pc.createAnswer()
    const sdp=await localSDP(pc,answer)
    if(peer!==pc)return
    await display.attach(sender)
    if(peer===pc)await desk.action('answer',{sid:msg.sid,sdp})
  }catch(e){
    if(sid===msg.sid){
      if(state?.test)console.warn('test negotiation',e instanceof Error?e.name+': '+e.message:'unknown')
      release();await desk.action('failed',{sid:msg.sid})
    }
  }
}
desk.listen(({topic,data})=>{
  if(topic==='state')draw(data)
  if(topic==='end' && data.sid===sid)release(data.reason)
  if(topic==='compat' && data.sid===sid)gpu?.fallback(true)
  if(topic==='stop')release()
  if(topic==='offer')void offer(data)
  if(topic==='quality' && data.sid===sid && isProfile(data.profile))void picture?.switchTo(data.profile)
})
async function toggle() {
  if(starting||!state)return
  if(state.enabled){await desk.action('stop');return}
  starting=true;el('toggle').disabled=true
  try{
    const url=service(endpoint.value)
    await desk.action('start',url)
  }catch(e){
    release()
    note(e instanceof Error && e.message.includes('HTTPS')?e.message:'无法开启：请确认已登录、已解锁且服务地址正确。')
  }finally{starting=false;el('toggle').disabled=false}
}
el('toggle').onclick=()=>void toggle()
el('local').onclick=()=>{endpoint.value=LOCAL}
const actions:Record<string,string>={generate:'invite',copy:'copy',approve:'approve',reject:'reject',hangup:'hangup',revoke:'revoke',switch:'switch'}
for(const [id,cmd] of Object.entries(actions))el(id).onclick=async()=>{
  if(busy)return
  busy=true
  try{
    const op=id==='switch'&&state?.replacing?'cancel-switch':id==='generate'&&state?.replacing?'switch':cmd
    await desk.action(op)
    if(id==='copy'){
      el('copy').textContent='已复制 · 请勿转发'
      setTimeout(()=>el('copy').textContent='复制配对链接',2200)
    }
  }catch{note('操作未完成，请检查设备授权和本地存储。')}
  finally{busy=false}
}
el('shadeNow').onclick=()=>{
  const live=state?.live
  if(live)void desk.action('shadeNow',live.shade==='off')
}
for(const key of ['automatic','keepAwake','quality','captureMode','shadePolicy']){
  const input=el<HTMLInputElement|HTMLSelectElement>(key)
  input.onchange=async()=>{
    if(!state||busy){if(state)draw(state);return}
    busy=true;input.disabled=true
    try{
      const next=await desk.action(key,input instanceof HTMLInputElement?input.checked:input.value)
      if(key==='quality')input.disabled=false
      draw(next)
    }catch{
      if(key==='quality')input.disabled=false
      if(state)draw(state)
      note('设置未保存，请检查写入权限。')
    }finally{busy=false}
  }
}
setInterval(clock,500)
void desk.action('state').then(draw)