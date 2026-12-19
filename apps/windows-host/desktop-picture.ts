import {captureLimits,profiles,senderLimits,type Profile} from './policy'

// One instance per signed SDP exchange. The source ID comes only from main;
// changing the quality cannot change the display, create a second peer, or
// reopen a session after the owner has ended it.
type Capture={stream:MediaStream,track:MediaStreamTrack,profile:Profile,revision:number}
type Open=(profile:Profile)=>Promise<MediaStream>
function stop(capture?:Capture){
  if(!capture)return
  capture.track.onended=null
  for(const track of capture.stream.getTracks())track.stop()
}
export function desktopSource(id:string,portrait:boolean):Open{
  return profile=>navigator.mediaDevices.getUserMedia({
    audio:false,video:{mandatory:{
      chromeMediaSource:'desktop',chromeMediaSourceId:id,...captureLimits(profile,portrait)
    }} as MediaTrackConstraints
  })
}
export async function tune(sender:RTCRtpSender,profile:Profile){
  const settings=senderLimits(sender.getParameters(),profile)
  if(!settings)return
  try{await sender.setParameters(settings)}
  catch{
    // Rejected optional preferences must not prevent video. Read a fresh
    // transaction ID; never drop the frame rate or bitrate ceiling.
    const fallback=senderLimits(sender.getParameters(),profile)
    if(!fallback)return
    delete fallback.degradationPreference
    delete fallback.encodings[0].scaleResolutionDownBy
    await sender.setParameters(fallback)
  }
}

export class DesktopPicture {
  private current?:Capture
  private pending?:Capture
  private sender?:RTCRtpSender
  private closed=false
  private switching=false
  private notice=''
  private revision=0
  status(){return {quality:this.current?.profile??this.requested,switching:this.switching}}
  // If the GPU driver disappears, reopen the same signed display through
  // the original capture path. No renegotiation, new pairing or new viewer.
  recoverSource(){
    if(this.closed)return
    this.revision++
    if(this.current&&this.sender)void this.switchTo(this.requested)
  }
  constructor(private requested:Profile,private readonly open:Open,
    private readonly ended:()=>void,private readonly changed:(message:string)=>void){}
  private async capture(profile:Profile):Promise<Capture|undefined>{
    if(this.closed)return
    const revision=this.revision
    const stream=await this.open(profile)
    if(revision!==this.revision&&!this.closed){
      stream.getTracks().forEach(t=>t.stop())
      return this.capture(profile)
    }
    const track=stream.getVideoTracks()[0]
    if(this.closed || !track || track.readyState!=='live'){
      stream.getTracks().forEach(t=>t.stop())
      if(!this.closed)throw Error('没有可用的视频轨')
      return
    }
    try{track.contentHint=profiles[profile].hint}
    catch{/* A hint is optional; do not discard a working capture. */}
    track.onended=()=>{if(!this.closed && this.current?.track===track)this.ended()}
    return {stream,track,profile,revision}
  }
  describe(){
    if(!this.current||this.closed)return ''
    const {width,height}=this.current.track.getSettings()
    const size=width&&height?'采集 '+width+'×'+height:''
    return [size,this.switching?'切换画质中…':this.notice].filter(Boolean).join(' · ')
  }
  // Until the first delivered frame Chromium can report the requested box
  // rather than the real size. Publish measurements from the sender poll only.
  private refresh(){
    if(!this.closed)this.changed(this.switching?'切换画质中…':this.notice||'正在读取画面尺寸…')
  }
  async start(){
    const mode=this.requested
    let opened
    try{opened=await this.capture(mode)}
    catch(err){
      if(this.closed || !(err instanceof DOMException) || err.name!=='OverconstrainedError' ||
         (mode!=='native' && mode!=='reading'))throw err
      // If a driver cannot deliver the larger size, keep this session usable.
      opened=await this.capture('balanced')
      this.notice='采集规格不支持，本次使用均衡'
      if(this.requested===mode)this.requested='balanced'
    }
    if(this.closed){stop(opened);return}
    if(!opened)throw Error('桌面采集未打开')
    this.current=opened
    this.refresh()
    return opened
  }
  async attach(sender:RTCRtpSender){
    if(!this.current||this.closed)return
    await tune(sender,this.current.profile)
    if(this.closed)return
    this.sender=sender
    if(this.requested!==this.current.profile||this.revision!==this.current.revision)await this.switchTo(this.requested)
  }
  async switchTo(mode:Profile){
    if(this.closed)return
    this.requested=mode
    // Serialize local changes and coalesce clicks during acquisition. A newly
    // opened track is not owned by the sender until replaceTrack resolves.
    if(!this.sender||!this.current||this.switching)return
    this.switching=true
    this.notice=''
    try{
      while(!this.closed&&(this.requested!==this.current.profile||this.revision!==this.current.revision)){
        const target:Profile=this.requested
        this.refresh()
        try{
          const fresh=await this.capture(target)
          if(!fresh)return
          if(this.closed||target!==this.requested||fresh.revision!==this.revision){stop(fresh);continue}
          this.pending=fresh
          await this.sender.replaceTrack(fresh.track)
          if(this.closed)return
          const prev=this.current
          this.current=fresh
          this.pending=undefined
          stop(prev)
          if(fresh.revision!==this.revision)continue
          if(fresh.track.readyState!=='live'){this.ended();return}
          await tune(this.sender,target)
          this.notice=''
        }catch{
          stop(this.pending);this.pending=undefined
          if(this.closed)return
          if(target!==this.requested)continue
          if(this.current.revision!==this.revision||this.current.track.readyState!=='live'){this.ended();return}
          this.notice=this.current.profile===target?'编码参数未全部应用，重连后重试':'仍在用原画面，重连后应用设置'
          break
        }
      }
    }finally{this.switching=false;this.refresh()}
  }
  close(){
    this.closed=true
    stop(this.current);stop(this.pending)
    this.pending=this.current=this.sender=undefined
  }
}