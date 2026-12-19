// Local production WebRTC path, except for a synthetic capture and a dry-run input bridge.
// Never log candidates, endpoints, event payloads, video, or device identifiers.
import { mkdir, writeFile, rename } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
const decimal=n=>Number.isFinite(n)?Number(n.toFixed(2)):null
const delta=(before,after,key)=>Number.isFinite(before[key])&&after[key]>=before[key]?after[key]-before[key]:null
const quantile=(values,p)=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b)
  return sorted.length?decimal(sorted[Math.ceil(sorted.length*p)-1]):null
}
async function setup(page){
  await page.evaluate(()=>{
    const PC=window.RTCPeerConnection
    window.RTCPeerConnection=class extends PC{
      constructor(...args){super(...args);window.benchPC=this}
    }
  })
}
async function sample(page,sender){
  return page.evaluate(async sender=>{
    const report=await window.benchPC.getStats()
    const v=Array.from(report.values()).find(s=>s.type===(sender?'outbound-rtp':'inbound-rtp')&&s.kind==='video')
    if(!v)throw Error('no video stats')
    const {timestamp,framesEncoded,framesDecoded,framesDropped,bytesReceived,totalEncodeTime,totalDecodeTime,
      frameWidth,frameHeight,qualityLimitationReason}=v
    return {timestamp,framesEncoded,framesDecoded,framesDropped,bytesReceived,totalEncodeTime,totalDecodeTime,
      frameWidth,frameHeight,qualityLimitationReason,codec:report.get(v.codecId)?.mimeType}
  },sender)
}
async function syntheticVideo(host){
  await host.evaluate(()=>{
    navigator.mediaDevices.getUserMedia=async opts=>{
      const {maxWidth:w,maxHeight:h,maxFrameRate:fps}=opts.video.mandatory
      const c=document.createElement('canvas')
      c.width=w;c.height=h
      const ctx=c.getContext('2d',{alpha:false})
      const stream=c.captureStream(fps)
      const start=performance.now()
      let lastFrame=-1
      const update=()=>{
        if(!stream.active)return
        const n=Math.floor((performance.now()-start)*fps/1000)
        if(n!==lastFrame){
          lastFrame=n
          ctx.fillStyle='#f3f7f8';ctx.fillRect(0,0,w,h)
          ctx.fillStyle='#0a5249';ctx.fillRect(0,0,w,94)
          ctx.font='bold 30px sans-serif';ctx.fillStyle='white';ctx.fillText('CampusDesk    /    Local motion test    /    '+n,56,58)
          ctx.font='21px monospace'
          for(let y=100-(n*5)%45;y<h;y+=45){
            if(y<96)continue
            ctx.fillStyle='#d4e6df';ctx.fillRect(42,y,w-84,41)
            ctx.fillStyle='#233c3b';ctx.fillText('Local canvas   •   '+Math.floor((y+n*5)/45)+'   /   The quick brown fox jumps over the lazy dog.',56,y+27)
            ctx.fillStyle='#60ae8d';ctx.fillRect(w*0.6,y+6,Math.max(4,(w*0.3)*(1+Math.sin((y+n*5)/90))/2),27)
          }
          ctx.fillStyle='#c6511f';ctx.fillRect((n*11)%(w-128),h*0.48,128,72)
        }
        setTimeout(update,6)
      }
      update()
      return stream
    }
  })
}
export async function runBench(host,view,play,waitHost,waitPage){
  await setup(host);await setup(view);await syntheticVideo(host)
  const results=[]
  for(const profile of ['balanced','sharp','native']){
    await host.selectOption('#quality',profile)
    await waitHost('profile',profile)
    await view.evaluate(()=>{
      window.benchFirst=null
      document.querySelector('#primary').addEventListener('click',()=>{
        const begin=performance.now()
        document.querySelector('#screen').addEventListener('loadeddata',()=>{
          window.benchFirst=performance.now()-begin
        },{once:true})
      },{once:true,capture:true})
    })
    await play(view)
    await view.waitForTimeout(2300)
    const take=()=>Promise.all([sample(host,true),sample(view,false)])
    const [tx0,rx0]=await take()
    const samples=[]
    let tx=tx0,rx=rx0
    for(let i=0;i<12;i++){
      await view.waitForTimeout(1000)
      const prev=rx
      ;[tx,rx]=await take()
      const frames=delta(prev,rx,'framesDecoded'),elapsed=rx.timestamp-prev.timestamp
      samples.push({size:rx.frameWidth+'x'+rx.frameHeight,fps:frames!==null&&elapsed>0?decimal(1000*frames/elapsed):null,
        reason:tx.qualityLimitationReason??null})
    }
    const time=rx.timestamp-rx0.timestamp
    const received=delta(rx0,rx,'framesDecoded'),encoded=delta(tx0,tx,'framesEncoded')
    const bytes=delta(rx0,rx,'bytesReceived'),encoding=delta(tx0,tx,'totalEncodeTime'),decoding=delta(rx0,rx,'totalDecodeTime')
    assert.ok(time>0&&received>0&&encoded>0,'no video progress')
    const summary={profile,codec:rx.codec??null,seconds:decimal(time/1000),
      clickToLoadedDataMs:decimal(await view.evaluate(()=>window.benchFirst)),
      sizes:[...new Set(samples.map(s=>s.size))],decodedFPS:decimal(1000*received/time),
      p10FPS:quantile(samples.map(s=>s.fps),0.1),drops:delta(rx0,rx,'framesDropped'),
      mbps:bytes===null?null:decimal(8*bytes/time/1000),
      encodeMs:encoding===null?null:decimal(encoding*1000/encoded),
      decodeMs:decoding===null?null:decimal(decoding*1000/received)}
    results.push({...summary,samples})
    console.log('Local canvas:',JSON.stringify(summary))
    await view.click('#disconnect')
    await waitPage(view,'online');await waitHost('busy',false)
  }
  const dir='dist/reports'
  await mkdir(dir,{recursive:true})
  const file=join(dir,'loopback-'+randomUUID()+'.json')
  await writeFile(file+'.tmp',JSON.stringify({scenario:'synthetic scrolling canvas, loopback Electron, no physical screen, not an iPad or campus network; loadeddata is not glass-to-glass latency',results},null,2)+'\n',{flag:'wx'})
  await rename(file+'.tmp',file)
  console.log('Aggregate metrics:',file)
}