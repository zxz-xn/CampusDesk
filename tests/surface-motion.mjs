// Motion benchmark for a WGC-owned window only. Encode a clock into pixels
// before composition and sample via requestVideoFrameCallback after decoding.
// Local loopback, not a measurement of iPad or campus network latency.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFile,mkdir} from 'node:fs/promises'
export async function measureMotion(chart,view,host,state){
  await chart.evaluate(()=>{
    if(document.title!=='CampusDesk.test.surface')throw Error('wrong benchmark source')
    const c=document.createElement('canvas')
    c.width=2560;c.height=1600
    c.style.cssText='position:fixed;inset:0;width:100%;height:100%;z-index:2'
    document.body.appendChild(c)
    const ctx=c.getContext('2d',{alpha:false})
    const lines=document.createElement('canvas')
    lines.width=2560;lines.height=1800
    const t=lines.getContext('2d')
    for(let k=0;k<36;k++){
      t.fillStyle=k%2?'#e7f1ef':'#f4faf8';t.fillRect(0,k*50,2560,50)
      t.font='24px Segoe UI, Microsoft YaHei';t.fillStyle='#0b4946'
      t.fillText((k+1)+'    CampusDesk   ·   Windows                         内部测试  0123456789    这一行正在快速滚动。                '+('AaBbCc 1234    '.repeat(5)),70,k*50+36)
      t.fillStyle='#c5dfd2';t.fillRect(32,k*50+8,6,34)
    }
    window.framesDrawn=0
    function draw(now){
      window.framesDrawn++
      const shift=Math.floor((now/2)%100)
      ctx.drawImage(lines,0,-shift)
      const stamp=Date.now()&65535
      const bits=(0xa5<<16)|stamp
      for(let i=0;i<24;i++){
        ctx.fillStyle=(bits>>>i)&1?'white':'black'
        ctx.fillRect(80+i*100,90,100,140)
      }
      window._drawId=requestAnimationFrame(draw)
    }
    draw(performance.now())
  })
  const result=[]
  const record=async name=>{
    await view.waitForTimeout(2600)
    const n=(await state()).surfaceReport.frames
    const drawn=await chart.evaluate(()=>window.framesDrawn)
    const sample=await view.evaluate(async()=>{
      const video=document.getElementById('screen'),c=document.createElement('canvas')
      c.width=256;c.height=1
      const ctx=c.getContext('2d',{willReadFrequently:true})
      const b=video.getVideoPlaybackQuality()
      const latencies=[]
      const began=performance.now()
      let last,received=0,corrupt=0
      let token
      const read=()=>{
        received++
        ctx.drawImage(video,0,Math.floor(video.videoHeight*.10),video.videoWidth,1,0,0,256,1)
        const row=ctx.getImageData(0,0,256,1).data
        let bits=0
        for(let i=0;i<24;i++)if(row[4*(13+10*i)]>=128)bits|=(1<<i)
        if(bits>>>16!==0xa5)corrupt++
        else if(last!==bits){
          const delay=(Date.now()-(bits&65535))&65535
          if(delay<3000)latencies.push(delay)
          last=bits
        }
        token=video.requestVideoFrameCallback(read)
      }
      token=video.requestVideoFrameCallback(read)
      await new Promise(res=>setTimeout(res,10000))
      video.cancelVideoFrameCallback(token)
      const dt=(performance.now()-began)/1000
      const a=video.getVideoPlaybackQuality()
      latencies.sort((a,b)=>a-b)
      return {seconds:+dt.toFixed(2),size:[video.videoWidth,video.videoHeight],
        videoFps:+((a.totalVideoFrames-b.totalVideoFrames)/dt).toFixed(1),dropped:a.droppedVideoFrames-b.droppedVideoFrames,
        clockFps:+(latencies.length/dt).toFixed(1),received,corrupt,
        p50:latencies[Math.floor(latencies.length*.5)],p95:latencies[Math.floor(latencies.length*.95)],
        stats:document.getElementById('stats').textContent}
    })
    const s=await state()
    const h=await host.textContent('#numbers')
    const sourceFps=+(((await chart.evaluate(()=>window.framesDrawn))-drawn)/sample.seconds).toFixed(1)
    const captureFps=+((s.surfaceReport.frames-n)/sample.seconds).toFixed(1)
    result.push({name,format:s.live.native?s.surfaceReport.format:'chromium',source:s.surfaceReport.size||null,sourceFps,captureFps,host:h,...sample})
    console.log('Motion sample',JSON.stringify(result.at(-1)))
    assert.equal(s.connected,true)
    assert.equal(s.live.native,name==='gpu')
    assert.ok(sample.size[0]>0&&sample.size[1]>0&&sample.clockFps>0)
  }
  await record('gpu')
  await host.evaluate(async()=>{const sid=(await window.desk.action('state')).liveSid;await window.desk.action('surface-failed',{sid})})
  await host.waitForFunction(()=>window.testFallbackStreams.some(s=>s.active))
  await record('compat')
  const path='dist/reports/surface-motion-'+randomUUID().slice(0,8)+'.json'
  await mkdir('dist/reports',{recursive:true})
  await writeFile(path,JSON.stringify({syntheticWindowOnly:true,realIpad:false,result},null,2),{flag:'wx'})
  console.log('PASS measured native vs. compatibility paths:',path)
}