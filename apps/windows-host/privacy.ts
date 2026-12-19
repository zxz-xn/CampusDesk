import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process'
import {join} from 'node:path'
import type {Shade,ShadeIssue,ShadePolicy} from '../../packages/protocol/session'

// The production executable is a GUI-subsystem application. Its windows
// are hidden until a locally permitted session finishes the native preflight;
// do not override its first display with libuv's STARTF_USESHOWWINDOW/SW_HIDE.
const launchHelper=(dry:boolean)=>spawn(join(__dirname,'privacy-screen.exe'),
  [dry?'--test-pipe':'--cover'],{windowsHide:dry,stdio:'pipe'})
const FRESH_MS=4000, MIN_SPAWN_MS=800

// Only a verified, current viewer's heartbeats can renew this lease. No
// main-process timer renews it. If main, renderer or iPad freezes, the
// independent helper restores the physical displays even before WebRTC times out.
export class PrivacyScreen {
  private child?:ChildProcessWithoutNullStreams
  private last=-Infinity
  private seq=0
  private armed=false
  private stopped=false
  private status:Shade='off'
  private issue:ShadeIssue='none'
  private wanted:boolean
  private boot?:NodeJS.Timeout
  private force?:NodeJS.Timeout
  private retry?:NodeJS.Timeout
  private spawned=-Infinity
  constructor(private policy:ShadePolicy,private dry:boolean,
    private change:()=>void,private localBreak:()=>void,
    private now=()=>performance.now(),private launch=launchHelper){
    this.wanted=policy==='auto'
  }
  snapshot(){return {policy:this.policy,shade:this.status,issue:this.issue}}
  private publish(status:Shade,issue:ShadeIssue='none'){
    if(status===this.status&&issue===this.issue)return
    this.status=status;this.issue=issue
    if(!this.stopped)this.change()
  }
  private fresh(){return this.now()-this.last<FRESH_MS}
  ready(){
    if(this.stopped)return
    this.armed=true
    if(this.wanted&&this.fresh())this.start()
  }
  pulse(n:number){
    if(this.stopped||!Number.isSafeInteger(n)||n<=this.seq)return
    this.seq=n;this.last=this.now()
    if(!this.armed||!this.wanted)return
    const child=this.child
    if(!child){this.start();return}
    // The first P starts the helper. During drawing, queued bytes must be
    // reserved for cancellation. Record fresh pulses but do not send more
    // P bytes until the helper confirms every display has been covered.
    if(this.status==='on'&&child.stdin.writable){
      if(child.stdin.writableLength>4){this.restore('timeout');return}
      child.stdin.write('P')
    }
  }
  set(on:boolean){
    if(this.stopped)return
    if(!on){this.restore();return}
    if(!this.armed||this.policy==='off'||(this.child&&this.status!=='stopping'))return
    if(!this.fresh()){
      if(!this.child)this.publish('off','link')
      return
    }
    this.wanted=true
    this.start()
  }
  private start(){
    if(this.stopped||!this.armed||this.policy==='off'||this.child||!this.wanted||this.retry)return
    if(!this.fresh()){this.restore('link');return}
    const delay=MIN_SPAWN_MS-(this.now()-this.spawned)
    if(delay>0){
      // Coalesce rapid toggles instead of silently losing the last request.
      // The delayed task may only start on a still-fresh viewer heartbeat.
      this.retry=setTimeout(()=>{this.retry=undefined;this.start()},delay)
      this.publish('starting')
      return
    }
    this.spawned=this.now()
    this.publish('starting')
    let p:ChildProcessWithoutNullStreams
    try{p=this.child=this.launch(this.dry)}
    catch{this.wanted=false;this.publish('off','unavailable');return}
    let output=''
    const ended=(code:number|null)=>{
      if(p!==this.child)return
      clearTimeout(this.force);clearTimeout(this.boot)
      this.child=undefined
      if(this.stopped)return
      if(code===20){this.wanted=false;this.localBreak();return}
      const closing=this.status==='stopping'
      const why=code===22?'hotkey':code===23?'display':code===24?'timeout':
        code===25?'paint':code===26?'exclude':code===27?'cover':'unavailable'
      // A heartbeat can arrive between Q and exit. Preserve re-arm intent,
      // but never retry a failed helper or a locally cancelled session.
      if(!closing){
        this.wanted=code===24&&this.wanted&&this.policy==='auto'
        if(this.wanted)this.last=-Infinity
      }
      this.publish('off',closing?this.issue:why)
      if(closing&&this.wanted&&this.fresh())this.start()
    }
    p.once('error',()=>ended(null))
    p.once('exit',ended)
    p.stdin.on('error',()=>{if(p===this.child&&this.status!=='stopping'&&p.exitCode===null)this.restore('unavailable')})
    p.stdout.on('data',buf=>{
      if(this.child!==p||this.status!=='starting')return
      output+=String(buf)
      if(output==='ON\n'){
        clearTimeout(this.boot);this.publish('on')
      }else if(!'ON\n'.startsWith(output))this.restore('unavailable')
    })
    p.stderr.resume()
    this.boot=setTimeout(()=>{if(this.child===p)this.restore('unavailable')},2500)
    p.stdin.write('P')
  }
  // A route break restores now rather than waiting for the ICE grace period.
  // No re-arm based on the old route; wait for a strictly newer pulse.
  lost(){
    if(this.stopped)return
    this.last=-Infinity
    if(!this.wanted)return
    this.restore('timeout')
    this.wanted=this.policy==='auto'
  }
  restore(reason:ShadeIssue='none'){
    this.wanted=false
    clearTimeout(this.retry);this.retry=undefined
    clearTimeout(this.boot)
    const child=this.child
    if(!child){this.publish('off',reason);return}
    if(this.status==='stopping')return
    this.publish('stopping',reason)
    if(child.stdin.writable)child.stdin.end('Q')
    // Even an unresponsive window must disappear. Only our own helper
    // process can be targeted; never touch another process or display.
    this.force=setTimeout(()=>{if(child===this.child)child.kill()},600)
  }
  close(){
    if(this.stopped)return
    this.stopped=true;this.armed=false
    this.restore()
  }
}
