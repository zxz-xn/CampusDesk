// The control channel exists only inside a verified WebRTC connection. A
// live WSS connection does not prove the iPad is still receiving this desktop.
// Older clients use no protocol and retain the v1 channel close behavior.
export const LIVE_PROTOCOL='campusdesk.live.v1'
export const PULSE_MS=2500
export const SILENCE_MS=12000
export type EndReason='stopped'|'replaced'|'denied'|'paused'|'interrupted'|'capture'
const reasons:EndReason[]=['stopped','replaced','denied','paused','interrupted','capture']

export class ControlLease {
  private last:number
  private begun:boolean
  private sequence=0
  private confirmed=0
  private latestSent=0
  private done=false
  rtt?:number
  constructor(
    private role:'host'|'client',
    private send:(frame:string)=>void,
    private lost:(reason:EndReason|'left')=>void,
    private now=()=>performance.now()
  ){
    this.last=now()
    // An older host can accept the new channel but doesn't acknowledge pings.
    this.begun=role==='host'
  }
  private end(reason:EndReason|'left'){
    if(this.done)return
    this.done=true
    this.lost(reason)
  }
  private write(data:object){
    if(this.done)return
    try{this.send(JSON.stringify(data))}catch{this.end('interrupted')}
  }
  tick(){
    if(this.done)return
    if(this.begun && this.now()-this.last>=SILENCE_MS){this.end('interrupted');return}
    if(this.role==='client'){
      this.latestSent=this.now()
      this.write({t:'pulse',n:++this.sequence})
    }
  }
  consume(data:any){
    if(this.done)return true
    if(!data||typeof data!=='object')return true
    if(this.role==='host' && data.t==='leave'){this.end('left');return true}
    if(this.role==='client' && data.t==='ended'){
      if(reasons.includes(data.reason))this.end(data.reason)
      return true
    }
    if(data.t!=='pulse'&&data.t!=='echo')return false
    if(!Number.isSafeInteger(data.n)||data.n<=this.confirmed)return true
    if(this.role==='host'&&data.t==='pulse'){
      this.last=this.now()
      this.confirmed=data.n
      this.write({t:'echo',n:data.n})
    }else if(this.role==='client'&&data.t==='echo'&&data.n<=this.sequence){
      this.begun=true
      this.last=this.now()
      this.confirmed=data.n
      if(data.n===this.sequence)this.rtt=Math.round(Math.max(0,this.last-this.latestSent))
    }
    return true
  }
  close(reason?:EndReason){
    if(this.done)return
    this.done=true
    try{
      if(this.role==='client')this.send('{"t":"leave"}')
      else if(reason)this.send(JSON.stringify({t:'ended',reason}))
    }catch{/* A closed channel must not prevent local teardown. */}
  }
}