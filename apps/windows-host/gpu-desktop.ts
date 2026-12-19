import {profiles,type Profile} from './policy'
type Output=MediaStreamTrack & {writable:WritableStream<VideoFrame>}
type Generator=new (init:{kind:'video'})=>Output
type Consumer={
  mode:Profile;track:Output;writer:WritableStreamDefaultWriter<VideoFrame>
  wrote:number;due:number;since:number;busy:boolean;dirty:boolean
}
export function fitFrame(w:number,h:number,profile:Profile) {
  const p=profiles[profile],portrait=h>w
  const scale=Math.min(1,(portrait?p.height:p.width)/w,(portrait?p.width:p.height)/h)
  const even=(n:number)=>Math.max(2,Math.floor(n/2)*2)
  return {width:even(w*scale),height:even(h*scale)}
}

// Bounded, session-local GPU pipeline. Native capture never changes monitor
// resolution. Full-size frames go straight to WebRTC; only smaller presets
// request scaling without CPU readback. Reuse the last frame when Windows elides
// unchanged desktops so a late subscriber can still decode a first keyframe.
export class GpuDesktop {
  // A transferred VideoFrame must be closed even if a session was stopped
  // between the preload's postMessage and the delivery of that event.
  private static sink?:GpuDesktop
  private static listening=false
  private static dispatch=(event:MessageEvent)=>{
    const m=event.data
    if(event.source!==window||m?.kind!=='campusdesk-frame'||typeof VideoFrame==='undefined'||!(m.frame instanceof VideoFrame))return
    const current=GpuDesktop.sink
    if(!current||m.sid!==current.sid||current.closed||current.inactive){m.frame.close();return}
    current.receive(m.frame)
  }
  private last?:VideoFrame
  private consumers=new Set<Consumer>()
  private started=false
  private inactive=false
  private closed=false
  private timer=0
  private timeout=0
  private first?:()=>void
  constructor(private sid:string,private enabled:boolean,
    private legacy:(profile:Profile)=>Promise<MediaStream>,
    private send:(op:'surface-open'|'surface-ready'|'surface-failed')=>Promise<unknown>,
    private changed:()=>void){
    if(enabled){
      if(!GpuDesktop.listening){
        window.addEventListener('message',GpuDesktop.dispatch)
        GpuDesktop.listening=true
      }
      GpuDesktop.sink=this
    }
  }
  private receive(frame:VideoFrame){
    if(this.last&&this.last.timestamp>=frame.timestamp){frame.close();return}
    this.last?.close()
    this.last=frame
    if(this.first){clearTimeout(this.timeout);this.first();this.first=undefined}
    this.pump(true)
  }
  private dispose(c:Consumer){
    this.consumers.delete(c)
    if(c.track.readyState!=='ended')c.track.stop()
    void c.writer.close().catch(()=>{})
  }
  private pump(dirty=false){
    if(this.inactive||!this.last||this.closed)return
    const now=performance.now()
    for(const c of this.consumers){
      if(c.track.readyState==='ended'){this.dispose(c);continue}
      if(dirty)c.dirty=true
      const elapsed=now-c.wrote
      if(c.busy||now+2<c.due)continue
      if(!c.dirty && elapsed<(now-c.since<3500?85:500))continue
      const gap=1000/profiles[c.mode].fps
      // Preserve the frame clock across a little timer jitter rather than
      // dropping every other frame when 60 Hz occasionally arrives early.
      c.due=Math.max(c.due+gap,now+gap*.65)
      c.busy=true;c.wrote=now;c.dirty=false
      void this.write(c,this.last,Math.round(now*1000))
    }
  }
  private async write(c:Consumer,f:VideoFrame,timestamp:number){
    let output:VideoFrame|undefined
    try{
      const {width,height}=fitFrame(f.displayWidth,f.displayHeight,c.mode)
      // WebRTC's texture adapter performs the target-size conversion,
      // including its own chroma handling. Do not draw a second full desktop.
      output=new VideoFrame(f,{timestamp,displayWidth:width,displayHeight:height})
      await c.writer.write(output)
    }catch{
      if(c.track.readyState!=='ended'&&this.consumers.has(c))this.fallback()
    }finally{output?.close();c.busy=false}
  }
  async open(profile:Profile){
    const create=(window as unknown as {MediaStreamTrackGenerator?:Generator}).MediaStreamTrackGenerator
    if(this.closed)throw Error('Session ended')
    if(this.enabled&&!this.started&&!this.inactive){
      this.started=true
      if(!create||typeof VideoFrame!=='function')this.fallback()
      else {
        await new Promise<void>(res=>{
          this.first=res
          this.timeout=window.setTimeout(()=>this.fallback(),4000)
          void this.send('surface-open').catch(()=>this.fallback())
        })
      }
    }
    if(this.closed)throw Error('Session ended')
    if(this.last&&!this.inactive&&create){
      try{
        const track=new create({kind:'video'})
        const c:Consumer={mode:profile,track,writer:track.writable.getWriter(),wrote:-Infinity,due:0,
          since:performance.now(),busy:false,dirty:true}
        this.consumers.add(c)
        if(!this.timer)this.timer=window.setInterval(()=>this.pump(),15)
        this.pump(true)
        if(!this.inactive){
          void this.send('surface-ready').catch(()=>this.fallback())
          return new MediaStream([track])
        }
      }catch{this.fallback()}
    }
    return this.legacy(profile)
  }
  fallback(fromMain=false){
    if(this.closed||this.inactive)return
    this.inactive=true
    if(!fromMain)void this.send('surface-failed').catch(()=>{})
    const opened=this.consumers.size>0
    this.reset()
    if(opened)this.changed()
  }
  private reset(){
    clearTimeout(this.timeout);clearInterval(this.timer)
    if(GpuDesktop.sink===this)GpuDesktop.sink=undefined
    this.first?.();this.first=undefined
    this.last?.close();this.last=undefined
    for(const c of this.consumers)this.dispose(c)
  }
  close(){this.closed=true;this.reset()}
}