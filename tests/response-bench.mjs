// A test-only control message makes the synthetic source paint a new marker.
// Start and stop the clock on the same viewer. This covers the data channel,
// next synthetic update, encode, loopback and delivery of a decoded frame.
// It is NOT a physical iPad, an actual Windows input event or glass-to-glass.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, rename } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { pattern } from './quality-bench.mjs'

async function installHost(host){
  await pattern(host,true)
  await host.evaluate(()=>{
    const Base=window.RTCPeerConnection
    let last=0
    window.RTCPeerConnection=class extends Base {
      constructor(...args){
        super(...args)
        this.addEventListener('datachannel',({channel})=>{
          if(channel.label!=='control-v1')return
          channel.addEventListener('message',event=>{
            const match=typeof event.data==='string' && /^test-frame-(\d{1,3})$/.exec(event.data)
            if(!match)return
            // Intentionally not JSON. No probe can be interpreted as input.
            event.stopImmediatePropagation()
            last=Number(match[1])&255
          },true)
        })
      }
    }
    window.__testPaint=g=>{
      for(let k=0;k<16;k++){
        g.fillStyle=(((last>>(k%8))&1)^(k>>3))?'#fff':'#000'
        g.fillRect(480+k*32,32,32,32)
      }
    }
    window.__scroll=true
  })
}
async function installView(view){
  await view.evaluate(()=>{
    const Base=window.RTCPeerConnection
    window.RTCPeerConnection=class extends Base {
      createDataChannel(label,...args){
        const channel=super.createDataChannel(label,...args)
        if(label==='control-v1')window.__testControl=channel
        return channel
      }
    }
    // Hidden browser windows can run requestVideoFrameCallback at 1 Hz.
    // Observe a clone of the decoded video track, not the compositor timer.
    window.__createObserver=()=>{
      const ch=window.__testControl,video=document.querySelector('#screen')
      if(ch?.readyState!=='open'||!video.videoWidth)throw Error('missing control or video')
      if(!window.MediaStreamTrackProcessor)throw Error('Decoded track observation unavailable')
      const track=video.srcObject.getVideoTracks()[0].clone()
      const reader=new MediaStreamTrackProcessor({track,maxBufferSize:1}).readable.getReader()
      const c=document.createElement('canvas')
      c.width=16;c.height=1
      const ctx=c.getContext('2d',{alpha:false,willReadFrequently:true})
      ctx.imageSmoothingEnabled=false
      return {
        async dispose(){track.stop();await reader.cancel().catch(()=>{})},
        async measure(id){
          let timer
          const timeout=new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error('decoded marker timeout')),3500)
          })
          try{
            const start=performance.now()
            ch.send('test-frame-'+id)
            while(true){
              const {done,value:frame}=await Promise.race([reader.read(),timeout])
              if(done)throw Error('visible video ended')
              const timestamp=performance.now()
              try{
                const w=frame.displayWidth/2560,h=frame.displayHeight/1600
                ctx.drawImage(frame,480*w,32*h,512*w,32*h,0,0,16,1)
                const pixels=ctx.getImageData(0,0,16,1).data
                let bits=0
                for(let i=0;i<16;i++)if(pixels[i*4]>128)bits|=1<<i
                if(bits===(id|((255-id)<<8)))return {elapsed:Number((timestamp-start).toFixed(2)),
                  size:frame.displayWidth+'x'+frame.displayHeight}
              }finally{frame.close()}
            }
          }finally{clearTimeout(timer)}
        }
      }
    }
  })
}
export async function runResponse(host,view,play,waitHost,waitPage){
  await installHost(host);await installView(view)
  const results=[]
  let offset=0
  for(const mode of ['native','reading','balanced','smooth']){
    await host.selectOption('#quality',mode);await waitHost('profile',mode)
    await play(view)
    await view.waitForTimeout(4500)
    const samples=await view.evaluate(async start=>{
      const observer=window.__createObserver()
      try{
        const samples=[]
        for(let i=1;i<=42;i++){
          await new Promise(resolve=>setTimeout(resolve,130+(i*17)%53))
          const observation=await observer.measure(start+i)
          if(i>2)samples.push(observation)
        }
        return samples
      }finally{await observer.dispose()}
    },offset)
    offset+=60
    const times=samples.map(s=>s.elapsed)
    const values=times.slice().sort((a,b)=>a-b)
    assert.equal(values.length,40)
    const sizes=[...new Set(samples.map(s=>s.size))]
    const summary={mode,sizes,samples:values.length,medianMs:Number(((values[19]+values[20])/2).toFixed(2)),p95Ms:values[37],maxMs:values.at(-1)}
    console.log('Local synthetic control to frame:',JSON.stringify(summary))
    results.push({...summary,timesMs:times})
    await view.click('#disconnect');await waitPage(view,'online');await waitHost('busy',false)
    assert.equal(await host.evaluate(()=>window._streams.filter(x=>x.testStream.active).length),0)
  }
  const file='dist/reports/response-'+randomUUID()+'.json'
  await mkdir('dist/reports',{recursive:true})
  await writeFile(file+'.tmp',JSON.stringify({
    revision:2,scope:'Viewer send test marker -> synthetic moving desktop -> decoded track marker (MediaStreamTrackProcessor). Same clock, 2 warmups, 40 probes per mode. No physical input, iPad, screen capture, display scanout, or campus network.',
    results},null,2)+'\n',{flag:'wx'})
  await rename(file+'.tmp',file)
  console.log('Response report:',file)
}