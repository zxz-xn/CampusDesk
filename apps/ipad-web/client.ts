import {decodeInvite, hostId, identity, importPub, localSDP, pairing, preferH264, random, sign, transcript, verify, wsUrl,
  type Identity, type Invite} from '../../packages/protocol'
import {decodeStatus,viewStatus,type ViewStatus} from '../../packages/protocol/session'
import {stats} from '../../packages/protocol/metrics'
import {getIceServers} from '../../packages/protocol/ice'
import {ControlLease, LIVE_PROTOCOL, PULSE_MS} from '../../packages/protocol/control'
import {SessionIntent,pastedInvitation,tuneReceiver} from './recovery'
import {askToKeepDevice,storage,type Saved} from './device'
export type {Saved} from './device'

type State = {
  phase:'checking'|'reachable'|'unreachable'|'empty'|'pairing'|'offline'|'online'|'connecting'|'streaming'|'error'
  name:string; code?:string; detail?:string; stats?:string; display?:ViewStatus
  waiting?:'manual'|'resume'; provisional?:boolean; retryable?:boolean
}

export function createClient(video:HTMLVideoElement,render:(state:State)=>void,store=storage){
  let saved:Saved|undefined, invite:Invite|undefined, me:Identity|undefined
  let sock:WebSocket|undefined, pc:RTCPeerConnection|undefined, dc:RTCDataChannel|undefined
  let sid='',lastSid='',online=false,phase:State['phase']='empty',epoch=0
  let deadline=0,heartbeat=0,meter=0,retry=0,pairingProof='',code='',waitTimer=0,pulse=0
  let lease:ControlLease|undefined,displayState:ViewStatus|undefined,displayStats=''
  const intent=new SessionIntent()
  let suspended=false,lastReply=0,disconnected=0,lostControl=0
  let initialHash='',blocked=false,pairingSent=false,forgetting=false
  let check=false,connectAt=0,firstFrame='',notice='',retryable=true

  function show(next:State['phase'],detail?:string,metrics?:string){
    phase=next
    clearTimeout(waitTimer)
    const left=next==='offline'?intent.remaining():0
    const waiting=left?(intent.manual?'manual':'resume'):undefined
    if(left && !suspended){
      const gen=epoch
      waitTimer=window.setTimeout(()=>{
        if(gen===epoch&&phase==='offline'){
          intent.cancel()
          show('offline','已停止等待，绑定还在。需要时再点连接。')
        }
      },left)
    }
    if(next==='online'&&!detail)detail=saved?.provisional?
      '上次确认可能被中断。若已在电脑上确认，请点连接，无需再扫码。':notice||undefined
    if(metrics!==undefined)displayStats=metrics
    render({phase,detail,stats:phase==='streaming'?displayStats:undefined,display:phase==='streaming'?displayState:undefined,name:saved?.name||invite?.name||'',code,waiting,provisional:!!saved?.provisional,retryable})
  }
  function send(data:object){
    if(sock?.readyState!==WebSocket.OPEN)throw Error('信令未连接')
    sock.send(JSON.stringify({type:'send',data}))
  }
  function closeMedia(notify=true){
    clearTimeout(deadline);clearInterval(meter);clearTimeout(disconnected);clearTimeout(lostControl);clearInterval(pulse)
    const old=pc,channel=dc,current=lease
    pc=undefined;dc=undefined;lease=undefined;displayState=undefined;displayStats=''
    // Two independent paths. Even when WSS is wedged the verified data channel
    // can tell the host to release keys and stop capture immediately.
    try{if(channel?.readyState==='open')channel.send('{"t":"reset"}')}catch{}
    current?.close()
    try{if(sid && notify && sock?.readyState===WebSocket.OPEN)send({kind:'bye',sid})}catch{}
    if(sid)lastSid=sid
    sid=''
    old?.close()
    video.onloadeddata=null
    video.srcObject=null
  }
  function closeAll(){
    epoch++
    clearInterval(heartbeat);clearTimeout(retry);clearTimeout(waitTimer)
    closeMedia()
    const old=sock;sock=undefined;old?.close();online=false
  }
  function clearInvitation(){
    invite=undefined;me=undefined;initialHash='';code='';pairingProof='';pairingSent=false
  }
  function fail(detail:string,canRetry=false){
    intent.cancel();closeAll();clearInvitation()
    blocked=true;retryable=canRetry
    show('error',detail)
  }
  function disconnect(){
    // Rotate even a live signaling socket. A slow answer, challenge or error
    // from the previous request must never affect a subsequent tap.
    if(!saved||forgetting)return
    intent.cancel()
    notice='已断开，电脑仍在设备列表。需要时可再次连接。'
    blocked=false;retryable=true
    closeAll()
    if(!suspended)void open()
  }
  function recover(detail:string){
    if(blocked||suspended||forgetting)return
    if(invite){fail('确认过程被中断。如果电脑已授权，请刷新状态后连接；否则使用新配对码。');return}
    if(!saved){fail(detail);return}
    intent.interrupted()
    closeAll()
    const gen=epoch
    const more=intent.mayResume()
    if(!more)notice='未自动连接。请检查电脑和网络，绑定已保留。'
    show('offline',detail+(more?' 网络恢复后将尝试连接。':' 绑定已保留，正在查询电脑状态。'))
    // navigator.onLine can lag behind a Wi-Fi hand-off. Recheck even when
    // the browser didn't emit "online"; a foreground user tap is immediate.
    retry=window.setTimeout(()=>{if(gen===epoch)void open()},navigator.onLine===false?5000:intent.delay())
  }
  function input(m:unknown){
    if(dc?.readyState!=='open'||phase!=='streaming')return
    if(dc.bufferedAmount>65536&&(m as any)?.t==='move')return
    try{dc.send(JSON.stringify(m))}catch{recover('控制通道已断开。')}
  }
  function request(){
    if(!saved||suspended||forgetting||invite||phase==='streaming'||phase==='connecting')return
    if(blocked&&!retryable)return
    askToKeepDevice()
    blocked=false;lastSid='';notice=''
    if(online&&phase==='online'){intent.begin();connect(false);return}
    // Allow a single tap before presence arrives. Wait at most 90 s and make
    // cancellation visible throughout; never wake a long-forgotten request.
    intent.queue()
    void open()
  }
  function connect(resuming:boolean){
    if(!online||!saved||phase!=='online'||suspended||forgetting)return
    notice='';connectAt=performance.now();firstFrame=''
    show('connecting',resuming?'正在恢复上一次桌面连接…':undefined)
    const gen=epoch
    deadline=window.setTimeout(()=>{
      if(gen===epoch)recover('建立桌面超时，请检查网络是否允许设备互访。')
    },20000)
    try{send({kind:'connect',pub:saved.me.pub,...(resuming?{resumeFrom:lastSid}:{})})}catch{recover('连接中断。')}
  }
  function hostError(reason:string){
    if(saved&&(reason==='interrupted'||reason==='paused')){
      if(phase==='connecting'||phase==='streaming')recover(reason==='paused'?'电脑锁屏或睡眠，等待恢复。':'宿主的串流已中断。')
      return
    }
    if(reason==='busy'&&saved){
      intent.interrupted()
      if(intent.mayResume()){recover('上一会话尚未释放。');return}
    }
    const reasons:Record<string,string>={
      denied:saved?.provisional?'电脑尚未确认这次绑定。请在电脑旁核对并使用新配对码。':
        saved?'电脑已拒绝访问。若电脑已解除绑定，请在此移除旧记录，再重新配对。':'本次配对未获准，请在电脑上核对授权。',
      'same-device':'这就是已经绑定的入口，请直接连接。',
      expired:'本次配对未完成。已在电脑确认时请先刷新状态；否则请使用新配对码。',
      replaced:'已在另一个窗口连接。需要切回时，请主动点「重新连接」。',
      busy:'电脑繁忙，请稍后重试。',stopped:'电脑端已断开本次会话。绑定已保留。',
      capture:'暂时无法采集主屏，请确认电脑未锁屏且显示器可用。'
    }
    fail(reasons[reason]||'电脑拒绝了连接。',!!saved&&['replaced','busy','stopped','capture'].includes(reason))
  }

  async function negotiate(state:Saved,sessionId:string){
    if(typeof RTCPeerConnection!=='function'){
      fail('当前窗口不支持实时桌面。请使用支持 WebRTC 的普通 Safari 窗口或主屏幕 App。')
      return
    }
    const peer=pc=new RTCPeerConnection({iceServers:getIceServers(location.origin),iceTransportPolicy:'all'})
    preferH264(peer.addTransceiver('video',{direction:'recvonly'}))
    const channel=dc=peer.createDataChannel('control-v1',{ordered:true,protocol:LIVE_PROTOCOL})
    let gotVideo=false
    function first(){
      if(peer!==pc||firstFrame||!video.videoWidth)return
      firstFrame='首帧就绪 '+Math.round(performance.now()-connectAt)+' ms'
      if(phase==='streaming'){clearTimeout(deadline);intent.active()}
    }
    function display(){
      if(peer!==pc||!gotVideo||channel.readyState!=='open'||phase!=='connecting')return
      show('streaming')
      if(firstFrame){clearTimeout(deadline);intent.active()}
      void video.play().catch(()=>{if(pc===peer)fail('请允许 Safari 播放画面后重试。',true)})
      meter=window.setInterval(async()=>{
        if(pc!==peer)return
        if(video.readyState>=2)first()
        try{
          const s=await stats(peer)
          if(pc===peer&&phase==='streaming'){
            const rtt=lease?.rtt
            show('streaming',undefined,[s,firstFrame,rtt!==undefined?'控制往返 '+rtt+' ms':''].filter(Boolean).join(' · '))
          }
        }catch{}
      },1500)
    }
    peer.ontrack=e=>{
      if(peer!==pc||e.track.kind!=='video')return
      tuneReceiver(e.receiver)
      e.track.onended=()=>{if(peer===pc)recover('画面已中断。')}
      video.muted=true;video.playsInline=true
      video.onloadeddata=first
      video.srcObject=new MediaStream([e.track])
      e.track.onunmute=()=>{gotVideo=true;display()}
      if(!e.track.muted){gotVideo=true;display()}
    }
    channel.onopen=()=>{
      if(pc!==peer||lease)return
      const current=lease=new ControlLease('client',text=>channel.send(text),reason=>{
        if(pc===peer)hostError(reason)
      })
      pulse=window.setInterval(()=>current.tick(),PULSE_MS)
      current.tick()
      display()
    }
    channel.onmessage=e=>{
      if(pc!==peer||typeof e.data!=='string'||e.data.length>256)return
      try{
        const message=JSON.parse(e.data)
        if(lease?.consume(message))return
        if(viewStatus(message)){
          displayState=decodeStatus(message)
          if(phase==='streaming')show('streaming')
        }
      }catch{}
    }
    // Leave a brief window for a concurrent explicit stop/revocation.
    channel.onclose=()=>{if(pc===peer)lostControl=window.setTimeout(()=>{if(pc===peer)recover('控制通道已断开。')},800)}
    peer.onconnectionstatechange=()=>{
      if(pc!==peer)return
      clearTimeout(disconnected)
      if(peer.connectionState==='disconnected')disconnected=window.setTimeout(()=>{
        if(pc===peer&&peer.connectionState==='disconnected')recover('媒体网络中断。')
      },3500)
      if(peer.connectionState==='failed'||peer.connectionState==='closed')recover('桌面连接已断开。')
    }
    const sdp=await localSDP(peer,await peer.createOffer())
    if(pc!==peer)return
    const sig=await sign(state.me.key,transcript('offer',state.host,state.me.pub,sessionId,sdp))
    if(pc===peer)send({kind:'offer',sid:sessionId,sdp,sig})
  }
  async function receive(raw:any,gen:number){
    if(gen!==epoch)return
    if(raw.type==='presence'||raw.type==='ready'){
      online=!!raw.online
      if(!online){
        if(invite){fail('配对时电脑不在线。请等电脑上线后使用新码。');return}
        intent.interrupted()
        closeMedia(false)
        show('offline','电脑暂未上线。请确认宿主已启动、已允许远程且 Windows 未锁屏。')
      }else if(invite && me && !pairingSent){
        pairingSent=true
        if(!saved){
          const item:Saved={host:invite.pub,name:invite.name,me,provisional:true}
          try{
            await store(item)
            if(gen!==epoch)return
            // Ensure the non-extractable key survived the browser's structured clone
            // before Windows is even able to confirm this device.
            const staged=await store()
            if(gen!==epoch)return
            if(!staged?.provisional||staged.me.pub!==item.me.pub||staged.host!==item.host||
               !await verify(item.me.pub,await sign(staged.me.key,'storage-check'),'storage-check'))throw Error()
            if(gen!==epoch)return
            saved=staged
          }catch{
            if(gen===epoch)fail('未能可靠保存设备，未向电脑申请授权。请使用普通 Safari 或主屏幕窗口，检查网站存储。')
            return
          }
        }
        send({kind:'pair',pub:me.pub,proof:pairingProof})
        show('pairing')
      }else if(saved&&!pc&&phase!=='connecting'&&!invite){
        intent.online()
        const manual=intent.manual
        if(intent.resume()){
          phase='online'
          connect(!manual)
        }else show('online')
      }
      return
    }
    if(raw.type!=='message')return
    const m=raw.data
    if(m.kind==='error'){
      if(typeof m.sid==='string'&&m.sid!==sid)return
      hostError(m.reason)
      return
    }
    if(invite&&me&&m.kind==='bound'){
      const host=invite.pub,name=invite.name
      if(!await verify(host,m.sig,transcript('bound',host,me.pub,pairingProof,name)))throw Error('配对结果校验失败')
      const item={host,name,me}
      if(gen!==epoch)return
      try{await store(item)}catch{
        if(gen===epoch)fail('电脑已确认。请刷新状态后尝试连接，不要重复扫码。')
        return
      }
      if(gen!==epoch)return
      saved=item;clearInvitation();clearTimeout(deadline);notice='已绑定。下次打开同一入口，点一次就能连接。'
      askToKeepDevice()
      show('online')
      return
    }
    const state=saved
    if(!state||phase!=='connecting')return
    if(m.kind==='challenge'&&!pc&&typeof m.sid==='string'&&/^[\w-]{43}$/.test(m.sid)){
      if(!await verify(state.host,m.sig,transcript('challenge',state.host,state.me.pub,m.sid)))throw Error('电脑身份不符')
      if(gen===epoch&&phase==='connecting'&&!pc){
        sid=m.sid
        // Never block a newer presence/stop frame on ICE gathering.
        void negotiate(state,sid).catch(()=>{if(gen===epoch&&sid===m.sid)recover('无法协商桌面连接。')})
      }
    }else if(m.kind==='answer'&&pc&&m.sid===sid&&typeof m.sdp==='string'){
      const target=pc
      if(!await verify(state.host,m.sig,transcript('answer',state.host,state.me.pub,sid,m.sdp)))throw Error('应答校验失败')
      if(gen!==epoch||pc!==target)return
      if(state.provisional){
        // An authenticated answer recovers a prior approval whose "bound" was lost.
        const confirmed={host:state.host,name:state.name,me:state.me}
        try{await store(confirmed)}
        catch{if(gen===epoch)fail('设备记录已变化，请重新打开首页。');return}
        if(gen!==epoch||pc!==target)return
        saved=confirmed;askToKeepDevice()
      }
      await target.setRemoteDescription({type:'answer',sdp:m.sdp})
    }
  }
  // #check is a public connectivity test. No saved key, pairing or WebRTC session.
  function checkService() {
    show('checking')
    try {
      const ws=sock=new WebSocket(wsUrl(location.origin,random(),'client'))
      let ready=false
      function finish(ok:boolean) {
        if(sock!==ws)return
        closeAll()
        show(ok?'reachable':'unreachable')
      }
      deadline=window.setTimeout(()=>finish(false),14000)
      ws.onerror=ws.onclose=()=>finish(false)
      ws.onmessage=e=>{
        if(sock!==ws)return
        try {
          const m=JSON.parse(e.data)
          if(!ready && m.type==='ready'){
            ready=true;ws.send(JSON.stringify({type:'ping'}))
          } else if(ready && m.type==='pong') finish(true)
        } catch {finish(false)}
      }
    } catch { closeAll();show('unreachable') }
  }
  async function open(){
    if(suspended||forgetting||blocked)return
    closeAll()
    const gen=epoch
    invite=undefined;me=undefined;pairingProof='';code='';pairingSent=false
    if(check)return checkService()
    if(saved)show('offline','正在更新电脑状态…')
    try{
      if(!isSecureContext||!crypto.subtle)throw Error('请通过 HTTPS 打开客户端。')
      const record=await store()
      if(gen!==epoch)return
      saved=record
      if(record&&(!record.provisional||!initialHash)){
        initialHash=''
        show('offline','正在查询电脑状态…')
      }else if(initialHash){
        const request=decodeInvite(initialHash)
        if(record&&record.host!==request.pub)throw Error('本机已有其他电脑的待确认记录。请先核对设备。')
        await importPub(request.pub)
        const id=record?.me??await identity()
        const result=await pairing(request.pub,id.pub,request.token)
        if(gen!==epoch)return
        initialHash='';invite=request;me=id;code=result.code;pairingProof=result.proof
        show('pairing','正在联系电脑，请在宿主端核对下方数字。')
      }else{intent.cancel();show('empty');return}
      const id=await hostId(invite?.pub||saved!.host)
      if(gen!==epoch)return
      if(navigator.onLine===false){recover('iPad 当前离线。');return}
      const ws=sock=new WebSocket(wsUrl(location.origin,id,'client'))
      const pairingNow=!!invite
      deadline=window.setTimeout(()=>{
        if(sock!==ws)return
        if(pairingNow)fail('配对超时。已在电脑确认时请刷新状态，否则请生成新码。')
        else recover('连接服务没有响应。')
      },pairingNow?125000:12000)
      ws.onopen=()=>{
        if(sock!==ws)return
        lastReply=Date.now()
        heartbeat=window.setInterval(()=>{
          if(sock!==ws)return
          if(Date.now()-lastReply>32000){recover('连接服务响应超时。');return}
          try{if(ws.readyState===WebSocket.OPEN)ws.send('{"type":"ping"}')}catch{recover('连接服务已断开。')}
        },12000)
      }
      let incoming=Promise.resolve()
      ws.onmessage=e=>{
        if(sock!==ws)return
        incoming=incoming.then(async()=>{
          if(gen!==epoch)return
          const raw=JSON.parse(e.data)
          if(raw.type==='ready'||raw.type==='pong')lastReply=Date.now()
          if(raw.type==='ready'&&!invite)clearTimeout(deadline)
          await receive(raw,gen)
        }).catch(()=>{if(sock===ws)fail('设备校验或协商失败。请确认使用同一入口。')})
      }
      ws.onclose=ws.onerror=()=>{if(sock===ws)recover('连接服务暂时不可达。')}
    }catch(e){
      if(gen!==epoch)return
      fail(e instanceof Error&&!(e instanceof DOMException)?e.message:'无法打开设备记录，请检查浏览器存储。')
    }
  }
  function start(hash=location.hash){
    if(forgetting)return
    blocked=false;retryable=true;intent.cancel();notice=''
    check=hash==='#check'
    initialHash=hash.startsWith('#pair=')?hash:''
    if(location.hash&&!check)history.replaceState(null,'',location.pathname)
    void open()
  }
  function suspend(){
    if(suspended||blocked||forgetting)return
    if(invite){fail('配对已中止。如果电脑已确认，请刷新状态后连接。');return}
    intent.interrupted();suspended=true
    closeAll()
    if(saved)show('offline','绑定已保留，回到前台后将刷新状态。')
  }
  function resume(){
    if(!suspended)return
    suspended=false
    if(!blocked&&!forgetting)void open()
  }
  window.addEventListener('pagehide',suspend)
  window.addEventListener('pageshow',()=>{if(!document.hidden)resume()})
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      if(!invite&&!initialHash&&!check)suspend()
    }else resume()
  })
  window.addEventListener('offline',()=>{if(saved&&!blocked&&!suspended)recover('iPad 当前离线。')})
  window.addEventListener('online',()=>{
    if(saved&&!suspended&&!blocked&&!forgetting&&phase==='offline')void open()
  })
  return {
    start:()=>start(),connect:request,disconnect,input,
    pair:(text:string)=>{askToKeepDevice();start(pastedInvitation(text,location.origin))},
    forget:()=>{
      if(forgetting)return
      forgetting=true;intent.cancel();closeAll();clearInvitation()
      void store(null).then(()=>{
        saved=undefined;blocked=false;notice='';show('empty')
      }).catch(()=>fail('无法移除本机记录。')).finally(()=>{forgetting=false})
    }
  }
}