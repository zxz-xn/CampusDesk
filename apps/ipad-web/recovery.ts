export const RESUME_WINDOW_MS=90_000
// Only an explicit tap or a recently interrupted foreground session can
// cause a connection. Neither intent is persisted across an app restart.
export class SessionIntent {
  private connecting=false
  private until=0
  private attempts=0
  private failedSignals=0
  private queued=false
  begin(){this.connecting=true;this.queued=false;this.until=0;this.attempts=0}
  queue(now=Date.now()){
    this.begin()
    this.queued=true
    this.until=now+RESUME_WINDOW_MS
  }
  get manual(){return this.queued}
  active(){this.begin();this.online()}
  cancel(){this.connecting=false;this.queued=false;this.until=0;this.attempts=0}
  interrupted(now=Date.now()){
    if(this.connecting&&!this.until)this.until=now+RESUME_WINDOW_MS
  }
  remaining(now=Date.now()){
    return this.mayResume(now)?this.until-now:0
  }
  mayResume(now=Date.now()){
    if(!this.connecting || !this.until)return false
    if(now>=this.until || this.attempts>=3){this.cancel();return false}
    return true
  }
  resume(now=Date.now()){
    if(!this.mayResume(now))return false
    if(this.queued)this.begin()
    else this.attempts++
    return true
  }
  online(){this.failedSignals=0}
  delay(){
    const backoff=Math.min(14000,700*2**Math.min(this.failedSignals++,5))
    return backoff+Math.floor(Math.random()*500)
  }
}

export function pastedInvitation(text:string,origin:string){
  let url:URL
  try{url=new URL(text.trim())}catch{throw Error('请粘贴电脑生成的完整配对链接。')}
  if(url.origin!==origin || url.username || url.password || url.pathname!=='/' || url.search ||
      !/^#pair=[\w-]{1,2048}$/.test(url.hash)){
    throw Error('这不是当前服务的配对链接。请核对电脑上的连接服务地址。')
  }
  return url.hash
}

export function tuneReceiver(receiver:RTCRtpReceiver) {
  const target=receiver as {jitterBufferTarget?:number;playoutDelayHint?:number}
  // A hint, not guaranteed latency. Unsupported Safari releases keep default buffering.
  try {
    if('jitterBufferTarget' in target)target.jitterBufferTarget=15
    else if('playoutDelayHint' in target)target.playoutDelayHint=0.015
  } catch { /* an exposed read-only hint must not interrupt pairing */ }
}