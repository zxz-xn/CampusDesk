import {app,sharedTexture,type WebFrameMain} from 'electron'
import {join} from 'node:path'
import type {Surface,ShadePolicy} from '../../packages/protocol/session'
import {PrivacyScreen} from './privacy'

type Ticket={nv12:0|1;width:number;height:number;slot:number;handle:Buffer;cursor:boolean}
type Native={
  open(cursor:boolean,hwnd:number,vendor:number,gpu:number,notify:()=>void):object
  cursorEnabled(ctx:object):boolean
  poll(ctx:object):Ticket|undefined|number
  cursor(ctx:object,on:boolean):void
  release(ctx:object,index:number):void
  close(ctx:object):void
}

type Options={
  sid:string
  cursor:boolean
  policy:ShadePolicy
  frame:WebFrameMain
  dry:boolean
  fixture?:number
  changed:()=>void
  halt:()=>void
  fallback:()=>void
}

// One owner per proof-verified offer. No desktop bytes pass through the
// signalling service, disk or the JS heap. A texture stays alive until
// Chromium releases it, even if the original session has already closed.
export class WindowsSurface {
  private readonly curtain:PrivacyScreen
  private capture?:{module:Native;ctx:object}
  private phase:'new'|'opening'|'native'|'legacy'|'closed'='new'
  private missed=false
  private pendingCursor?:boolean
  private format=''
  private size=''
  private firstFrame=false
  private busy=0
  private pointer:boolean
  private delivered=false
  private observed=0
  private warning=false
  constructor(private opt:Options){
    this.pointer=opt.cursor
    this.curtain=new PrivacyScreen(opt.policy,opt.dry,opt.changed,opt.halt)
  }
  snapshot():Surface {
    const base=this.curtain.snapshot()
    const native=this.phase==='native'
    return {...base,native,cursor:native?this.pointer:true,
      issue:this.phase==='legacy'&&base.policy!=='off'?'source':base.issue}
  }
  async start(){
    if(this.phase!=='new')return
    this.phase='opening'
    const {dry,fixture}=this.opt
    if((dry&&!fixture)||!sharedTexture?.importSharedTexture){this.fallback();return}
    try{
      const info=await app.getGPUInfo('basic') as {gpuDevice?:Array<{active:boolean;vendorId:number;deviceId:number}>}
      if(this.phase!=='opening')return
      const gpu=info.gpuDevice?.find(g=>g.active)
      const module=require(join(__dirname,'desktop.node')) as Native
      const ctx=module.open(this.pointer,dry?fixture!:0,gpu?.vendorId||0,gpu?.deviceId||0,()=>this.poll())
      this.capture={module,ctx}
    }catch{this.fallback()}
  }
  private poll(){
    const c=this.capture
    if(!c)return
    if(this.busy>=2){this.missed=true;return}
    try{
      if(this.pendingCursor!==undefined){
        const cursor=c.module.cursorEnabled(c.ctx)
        if(this.pendingCursor===cursor)this.pendingCursor=undefined
        if(this.pointer!==cursor){this.pointer=cursor;this.opt.changed()}
      }
      const packet=c.module.poll(c.ctx)
      if(packet===undefined)return
      if(typeof packet==='number'){this.fallback();return}
      this.firstFrame=true
      this.size=packet.width+'×'+packet.height
      this.format=packet.nv12?'nv12':'bgra'
      let released=false
      const release=()=>{
        if(released)return
        released=true
        c.module.release(c.ctx,packet.slot)
      }
      let imported:Electron.SharedTextureImported
      try{
        imported=sharedTexture.importSharedTexture({
          textureInfo:{pixelFormat:packet.nv12?'nv12':'bgra',
            colorSpace:packet.nv12?{matrix:'bt709',primaries:'bt709',transfer:'bt709',range:'limited'}:undefined,
            codedSize:{width:packet.width,height:packet.height},
            handle:{ntHandle:packet.handle},timestamp:Math.round(performance.now()*1000)},
          allReferencesReleased:release
        })
      }catch{release();this.fallback();return}
      this.busy++
      this.observed++
      void this.deliver(imported)
    }catch{this.fallback()}
  }
  private async deliver(imported:Electron.SharedTextureImported){
    try{
      await sharedTexture.sendSharedTexture({frame:this.opt.frame,importedSharedTexture:imported},this.opt.sid)
      this.delivered=true
    }catch{this.fallback()}
    finally{
      this.busy--;imported.release()
      if(this.missed){this.missed=false;this.poll()}
    }
  }
  ready(){
    if(this.phase!=='opening'||!this.firstFrame)return
    this.phase='native';this.curtain.ready()
    this.opt.changed()
  }
  report(){return {format:this.format,size:this.size,frames:this.observed,delivered:this.delivered,fallback:this.warning}}
  pulse(n:number){if(this.phase==='native')this.curtain.pulse(n)}
  routeLost(){if(this.phase==='native')this.curtain.lost()}
  privacy(on:boolean){if(this.phase==='native')this.curtain.set(on)}
  cursor(on:boolean){
    if(this.phase!=='native'||!this.capture)return
    try{this.pendingCursor=on;this.capture.module.cursor(this.capture.ctx,on)}
    catch{this.fallback()}
  }
  private release(){
    // A compatibility fallback keeps the peer and its UI alive. Wait
    // for the helper to exit and publish the final off state; a full
    // disconnect instead suppresses any updates to the next session.
    if(this.phase==='legacy')this.curtain.restore('source')
    else this.curtain.close()
    const c=this.capture;this.capture=undefined
    if(c)c.module.close(c.ctx)
  }
  fallback(){
    if(this.phase==='legacy'||this.phase==='closed')return
    this.phase='legacy';this.warning=true
    this.format='';this.size=''
    this.release()
    this.opt.fallback()
    this.opt.changed()
  }
  close(){
    if(this.phase==='closed')return
    this.phase='closed';this.release()
  }
}