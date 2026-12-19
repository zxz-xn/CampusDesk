// Quantify the decoded desktop, not the requested resolution. Only generated
// patterns are used here: this test never captures, stores or reads a real desktop.
// Use a repeated 1600-pixel scroll strip and an 8-bit frame index + complement.
// It lets us align to the decoded frame (not time), even when frames are dropped.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, rename, readFile } from 'node:fs/promises'
import { join } from 'node:path'
const W=2560,H=1600
const rnd=n=>Number.isFinite(n)?Number(n.toFixed(2)):null
const median=arr=>[...arr].sort((a,b)=>a-b)[Math.floor(arr.length/2)]
async function atomic(path,buf){
  const tmp=path+'.'+randomUUID()+'.tmp'
  await writeFile(tmp,buf,{flag:'wx'});await rename(tmp,path)
}
async function instrument(page){
  await page.evaluate(()=>{
    const PC=window.RTCPeerConnection
    window.RTCPeerConnection=class extends PC{
      constructor(...args){super(...args);window.__testPc=this}
    }
  })
}
export async function pattern(host,stress){
  return host.evaluate(([W,H,stress])=>{
    const sheet=document.createElement('canvas')
    sheet.width=W;sheet.height=H
    const ctx=sheet.getContext('2d',{alpha:false})
    const box=(color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(x,y,w,h)}
    const line=(s,x,y,px,color,font='Microsoft YaHei')=>{
      ctx.font=px+'px "'+font+'", "Microsoft YaHei",sans-serif'
      ctx.fillStyle=color;ctx.fillText(s,x,y)
    }
    box('#f5f7f9',0,0,W,H)
    box('#ffffff',0,0,1324,H)
    box('#112238',1324,0,850,H)
    const samples=['函数定义  像素对齐  独立显示  键盘输入  1234567890','快速浏览文档 · 校园网远程桌面  AaBb  0Oo  1lI','远处的图书馆，窗边的那台电脑。 17:35  周五','显示细线与标点：清晰、锐利？确认。  [1.0]']
    const colors=['#12202b','#153d73','#223a30','#222328']
    for(let r=0;r<8;r++){
      const y=r*200
      box('#e2e7eb',0,y,1324,1)
      for(let j=0;j<4;j++){
        line(samples[(j+r)%4],48,y+29+32*j,14+j*2,colors[j])
        line('const value = data['+(r*4+j)+'] ?? 0;  // 读取分辨率',762,y+29+32*j,15+j,'#192634','Consolas')
      }
      line('A a 01  |  const fps = 60;  pixels.push(i + 1)  // '+(r+1),48,y+157,17,'#2d4554','Consolas')
      for(let j=0;j<4;j++){
        const size=j+1
        for(let x=0;x<148;x+=size*2)box('#203442',48+156*j+x,y+169,size,18)
      }
      box('#1d3c55',1324,y,850,2)
      line('function renderFrame(source, frameIndex) {',1370,y+32,21,'#9edaff','Consolas')
      line('  // 颜色与对比度 · 段落 '+(r+1),1370,y+67,16,'#c8e1ce')
      line('  const scale = Math.min(1, limit / height);',1370,y+98,18,'#f5fafb','Consolas')
      line('  return source.width * scale;',1370,y+128,18,'#ffd878','Consolas')
      line('}',1370,y+159,18,'#b7d6ff','Consolas')
      for(let j=0;j<20;j++)box(j%4===0?'#0d7d6b':'#74bbaf',2200+16*j,y+168-((r*13+j*17)%120),11,((r*13+j*17)%120)+5)
    }
    // Mixed desktop: a deterministic textured moving pane on the right.
    // It competes with the text for the same video budget. Do not use random
    // noise per frame (that would be uncompressible and unlike desktop use).
    const pane=document.createElement('canvas')
    if(stress){
      pane.width=1600;pane.height=1200
      const p=pane.getContext('2d',{alpha:false})
      const gradient=p.createLinearGradient(0,0,560,1200)
      gradient.addColorStop(0,'#0a3446');gradient.addColorStop(.52,'#539688');gradient.addColorStop(1,'#ffb684')
      p.fillStyle=gradient;p.fillRect(0,0,1600,1200)
      let seed=2886
      const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296}
      for(let j=0;j<6000;j++){
        const x=1600*rand(),y=1200*rand()
        p.fillStyle='hsla('+(y/7+130*rand())+',50%,55%,0.42)'
        p.beginPath();p.arc(x,y,1+13*rand(),0,Math.PI*2);p.fill()
      }
    }
    window.__scroll=false
    navigator.mediaDevices.getUserMedia=async opts=>{
      const limits=opts.video.mandatory
      if(limits.chromeMediaSource!=='desktop'||!limits.chromeMediaSourceId||opts.audio!==false)throw Error('capture contract')
      const {maxWidth=W,maxHeight=H,maxFrameRate=60}=limits
      const factor=Math.min(1,maxWidth/W,maxHeight/H)
      const canvas=document.createElement('canvas')
      const w=canvas.width=2*Math.round(W*factor/2),h=canvas.height=2*Math.round(H*factor/2)
      const g=canvas.getContext('2d',{alpha:false})
      const stream=canvas.captureStream(maxFrameRate)
      window._streams.push({testStream:stream,limits})
      window.__capture={width:w,height:h,maxFrameRate}
      let start=performance.now(),last=-1
      const draw=()=>{
        if(!stream.active)return
        const n=Math.floor((performance.now()-start)*maxFrameRate/1000)
        if(n!==last){
          last=n
          // Match the scroll speed between reading (30 fps) and desktop (60).
          const index=window.__scroll?Math.floor(n*60/maxFrameRate)%200:0
          const shift=index*(stress?7:8)
          g.setTransform(w/W,0,0,h/H,0,0)
          g.drawImage(sheet,0,-shift)
          if(shift)g.drawImage(sheet,0,H-shift)
          if(stress){
            const k=index*Math.PI/100
            g.drawImage(pane,Math.round(170+170*Math.sin(k)),Math.round(145+145*Math.cos(2*k)),1260,900,1230,240,1260,900)
            for(let band=0;band<12;band++){
              g.fillStyle=band%2?'#e6eef1':'#7d4326'
              g.fillRect(1240+(index*(7+band))%840,262+band*72,200,18)
            }
          }
          // Left marker is excluded from the measured area. Render a tiny
          // changing square as well to ensure the encoder gets static samples.
          for(let k=0;k<16;k++){
            g.fillStyle=(((index>>(k%8))&1)^(k>>3))?'#fff':'#000'
            g.fillRect(0,32*k,32,32)
          }
          g.fillStyle=n%2?'#406baa':'#fff';g.fillRect(0,H-16,16,16)
          window.__testPaint?.(g)
        }
        setTimeout(draw,5)
      }
      draw()
      return stream
    }
    return {url:sheet.toDataURL(),texture:stress?pane.toDataURL():null}
  },[W,H,stress])
}
async function prepare(view,images,stress){
  await view.evaluate(async({url,texture,W,H,stress})=>{
    const src=new Image();src.src=url;await src.decode()
    const plane=()=>{
      const c=document.createElement('canvas');c.width=W;c.height=H
      return c.getContext('2d',{alpha:false,willReadFrequently:true})
    }
    const original=plane(),rx=plane()
    original.drawImage(src,0,0)
    const rect=[48,200,640,400]
    const crop=(ctx)=>{
      const c=document.createElement('canvas');c.width=rect[2];c.height=rect[3]
      c.getContext('2d').drawImage(ctx.canvas,...rect,0,0,c.width,c.height)
      return c.toDataURL()
    }
    // A second, direct-to-viewport draw simulates a 2048-pixel tablet.
    // Do not measure the 2560 reconstruction downscaled for a second time.
    const fit=(width,height)=>{
      const temp=document.createElement('canvas');temp.width=width;temp.height=height
      return temp.getContext('2d',{alpha:false,willReadFrequently:true})
    }
    const idealFit=fit(512,320),videoFit=fit(512,320)
    const textureSource=new Image(),paneRef=fit(1260,900)
    if(stress){textureSource.src=texture;await textureSource.decode()}
    function fittedPSNR(video,shift){
      idealFit.drawImage(src,-40,-160-shift*.8,2048,1280)
      idealFit.drawImage(src,-40,1120-shift*.8,2048,1280)
      videoFit.drawImage(video,-40,-160,2048,1280)
      const a=idealFit.getImageData(0,0,512,320).data,b=videoFit.getImageData(0,0,512,320).data
      let total=0,n=0
      for(let y=0;y<320;y++){
        if((Math.floor(y/.8)+shift)%200>=166)continue
        for(let x=0;x<512;x++){
          const i=4*(y*512+x),error=lum(a,i)-lum(b,i)
          total+=error*error;n++
        }
      }
      return 10*Math.log10(255**2*n/Math.max(1,total))
    }
    function panelPSNR(idx){
      const k=idx*Math.PI/100
      paneRef.drawImage(textureSource,Math.round(170+170*Math.sin(k)),Math.round(145+145*Math.cos(2*k)),1260,900,0,0,1260,900)
      for(let band=0;band<12;band++){
        paneRef.fillStyle=band%2?'#e6eef1':'#7d4326'
        paneRef.fillRect(10+(idx*(7+band))%840,22+band*72,200,18)
      }
      const a=paneRef.getImageData(178,180,640,448).data
      const b=rx.getImageData(1408,420,640,448).data
      let total=0
      for(let i=0;i<a.length;i+=4)for(let c=0;c<3;c++)total+=(a[i+c]-b[i+c])**2
      return 10*Math.log10(255**2*(a.length*.75)/Math.max(1,total))
    }
    window.__ref=crop(original)
    const ref=original.getImageData(0,0,720,H).data
    const lum=(p,i)=>(54*p[i]+183*p[i+1]+19*p[i+2])/256
    window.__measure=save=>{
      // Pin the decoded frame. A live <video> might advance while we measure
      // its edges; comparing the next frame to the previous shift is invalid.
      const frame=new VideoFrame(document.getElementById('screen'))
      try{
        rx.drawImage(frame,0,0,W,H)
        const marker=rx.getImageData(16,0,1,512).data
        let id=0
        for(let j=0;j<16;j++)if(marker[4*(16+j*32)]>128)id|=1<<j
        const idx=id&255
        if((id>>8)!==(255-idx)||idx>=200)return {invalid:true}
        const shift=idx*(stress?7:8)
        const a=rx.getImageData(...rect).data
        let se=0,ae=0,edgeAbs=0,edgeCount=0,count=0,lineSe=0,lineCount=0
        for(let y=0;y<rect[3];y++){
          const row=(rect[1]+shift+y)%H
          // Exclude the repeated strip joint and only measure the white-paper text.
          if(row<4||row>H-5)continue
          for(let x=0;x<rect[2];x++){
            const i=(row*720+rect[0]+x)*4
            const j=(y*rect[2]+x)*4
            const expected=lum(ref,i),actual=lum(a,j),error=actual-expected
            if(row%200>=166){
              if(x<148){lineSe+=error*error;lineCount++}
              continue
            }
            se+=error*error;ae+=Math.abs(error);count++
            if(Math.abs(expected-lum(ref,i-4))>=48||Math.abs(expected-lum(ref,i-720*4))>=48){
              edgeAbs+=Math.abs(error);edgeCount++
            }
          }
        }
        return {idx,width:frame.displayWidth,height:frame.displayHeight,textPSNR:10*Math.log10(255**2*count/Math.max(1,se)),
          textMAE:ae/count,edgeMAE:edgeAbs/edgeCount,hairlineMSE:lineSe/lineCount,
          fitPSNR:fittedPSNR(frame,shift),...(stress?{panePSNR:panelPSNR(idx)}:{}),
          crop:save&&idx===0?crop(rx):undefined}
      }finally{frame.close()}
    }
  },{...images,W,H,stress})
}
async function stats(page,sending){
  return page.evaluate(async sending=>{
    const pc=window.__testPc,r=await pc.getStats()
    const row=[...r.values()].find(x=>x.type===(sending?'outbound-rtp':'inbound-rtp')&&x.kind==='video')
    if(!row)throw Error('Missing video stats')
    const {timestamp,framesDecoded,framesEncoded,bytesReceived,framesDropped,totalEncodeTime,totalDecodeTime,qpSum,
      frameWidth,frameHeight,qualityLimitationReason,targetBitrate,encoderImplementation}=row
    return {timestamp,framesDecoded,framesEncoded,bytesReceived,framesDropped,totalEncodeTime,totalDecodeTime,qpSum,
      frameWidth,frameHeight,qualityLimitationReason,targetBitrate,encoderImplementation,codec:r.get(row.codecId)?.mimeType}
  },sending)
}
async function measure(view,save=false){
  for(let n=0;n<12;n++){
    const frame=await view.evaluate(s=>window.__measure(s),save)
    if(!frame.invalid&&(!save||frame.crop))return frame
    await view.waitForTimeout(75)
  }
  throw Error('No decodable test marker')
}
function summarize(frames){
  const fields=['textPSNR','textMAE','edgeMAE','hairlineMSE','fitPSNR']
  if('panePSNR' in frames[0])fields.push('panePSNR')
  return {sizes:[...new Set(frames.map(f=>f.width+'x'+f.height))],...Object.fromEntries(fields.map(k=>[k,rnd(median(frames.map(f=>f[k])))]))}
}
async function mosaic(view,images){
  return view.evaluate(async imgs=>{
    const canvas=document.createElement('canvas')
    canvas.width=imgs.length*672+24;canvas.height=526
    const ctx=canvas.getContext('2d',{alpha:false})
    ctx.fillStyle='#edf3f2';ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.fillStyle='#0d3631';ctx.font='bold 23px "Microsoft YaHei"'
    ctx.fillText('CampusDesk   /   2560 × 1600  合成桌面    ·    静止文字局部对比',38,40)
    for(let j=0;j<imgs.length;j++){
      const {image,label}=imgs[j],x=34+j*672
      const img=new Image();img.src=image;await img.decode()
      ctx.fillStyle='#135e54';ctx.font='bold 19px "Microsoft YaHei"'
      ctx.fillText(label,x,82)
      ctx.drawImage(img,x,99)
    }
    return canvas.toDataURL()
  },images)
}
function interval([a,b],[c,d]){
  const seconds=(d.timestamp-b.timestamp)/1000
  const tx=c.framesEncoded-a.framesEncoded,rx=d.framesDecoded-b.framesDecoded
  assert.ok(rx>0&&tx>0&&seconds>0,'motion did not progress')
  return {
    seconds:rnd(seconds),fps:rnd(rx/seconds),drops:d.framesDropped-b.framesDropped,
    mbps:rnd(8*(d.bytesReceived-b.bytesReceived)/1e6/seconds),
    encodeMs:rnd(1000*(c.totalEncodeTime-a.totalEncodeTime)/tx),
    decodeMs:rnd(1000*(d.totalDecodeTime-b.totalDecodeTime)/rx),qp:rnd((c.qpSum-a.qpSum)/tx),
    reason:c.qualityLimitationReason,targetMbps:rnd(c.targetBitrate/1e6)
  }
}
export async function runQuality(host,view,play,waitHost,waitPage){
  const version=JSON.parse(await readFile('dist/host/package.json','utf-8')).version
  await instrument(host);await instrument(view)
  const stress=process.argv.includes('--mixed')
  const maxMbps=Number(process.env.CD_BENCH_MAX_MBPS)||null
  if(maxMbps){
    assert.ok(maxMbps>0&&maxMbps<=100)
    await host.evaluate(max=>{
      const original=RTCRtpSender.prototype.setParameters
      RTCRtpSender.prototype.setParameters=function(p){
        if(p.encodings?.[0])p.encodings[0].maxBitrate=Math.min(p.encodings[0].maxBitrate??Infinity,max*1e6)
        return original.call(this,p)
      }
    },maxMbps)
  }
  await prepare(view,await pattern(host,stress),stress)
  const reference=await view.evaluate(()=>window.__ref)
  const results=[],imgs=[]
  const available=await host.locator('#quality option').evaluateAll(list=>list.map(e=>e.value))
  const modes=process.env.CD_TEST_MODES?.split(',')||['balanced','sharp','native'].filter(v=>available.includes(v))
  for(const mode of modes){
    assert.ok(available.includes(mode))
    await host.selectOption('#quality',mode);await waitHost('profile',mode)
    await play(view)
    await view.waitForTimeout(500)
    const initial=await measure(view)
    await view.waitForTimeout(3200)
    const still=await measure(view,true)
    const take=()=>Promise.all([stats(host,true),stats(view,false)])
    const capture=await host.evaluate(()=>{
      const sender=window.__testPc.getSenders().find(s=>s.track?.kind==='video')
      const p=sender?.getParameters()?.encodings?.[0]
      return {...window.__capture,maxMbps:p?.maxBitrate/1e6}
    })
    if(maxMbps)assert.ok(capture.maxMbps<=maxMbps,'test bitrate ceiling was not applied')
    await host.evaluate(()=>window.__scroll=true)
    await view.waitForTimeout(1800)
    const [a,b]=await take()
    const moving=[]
    for(let j=0;j<11;j++){
      await view.waitForTimeout(490)
      moving.push(await measure(view))
    }
    const [c,d]=await take()
    // Pixel readback and scoring can itself stall presentation. Measure
    // throughput separately with continuous movement and no canvas readbacks.
    let steady
    if(stress){
      await view.waitForTimeout(1000)
      const baseline=await take()
      await view.waitForTimeout(10000)
      steady=interval(baseline,await take())
    }
    await host.evaluate(()=>window.__scroll=false)
    await view.waitForTimeout(2700)
    const settled=await measure(view,true)
    assert.ok(new Set(moving.map(f=>f.idx)).size>=5,'motion frame markers did not advance')
    const summary={mode,capture,codec:d.codec,encoder:c.encoderImplementation,
      initial:summarize([initial]),still:summarize([still]),moving:summarize(moving),settled:summarize([settled]),
      motionStats:interval([a,b],[c,d]),steady}
    results.push(summary)
    console.log('Quality',JSON.stringify(summary))
    imgs.push({image:settled.crop,label:({balanced:'均衡',sharp:'清晰',native:'原画',reading:'阅读',smooth:'流畅'})[mode]+'    '+summary.settled.sizes.join(' / ')})
    await view.click('#disconnect')
    await waitPage(view,'online');await waitHost('busy',false)
    assert.equal(await host.evaluate(()=>window._streams.filter(x=>x.testStream.active).length),0)
  }
  const id=(stress?'mixed-':'quality-')+version+'-'+randomUUID()
  const png=await mosaic(view,[{image:reference,label:'参考原图   /   未编码'},imgs[0],...(imgs.length>1?[imgs.at(-1)]:[])])
  await mkdir('dist/reports',{recursive:true});await mkdir('dist/previews',{recursive:true})
  const picture=join('dist/previews',id+'.png')
  await atomic(picture,Buffer.from(png.split(',')[1],'base64'))
  const file=join('dist/reports',id+'.json')
  await atomic(file,JSON.stringify({version,revision:3,stress,maxMbps,scenario:'Synthetic 2560x1600 desktop via decoded loopback; static and 11 matched scrolling frames; not physical capture or iPad measurements.',metrics:'Light text panel luma PSNR dB (higher better); MAE on all text rows and on high contrast edges, 1px stripe MSE (lower better). All images at source size. Motion: median. fitPSNR: tablet simulation at 2048px wide; panePSNR: textured RGB panel. Encoder metrics are interval deltas. motionStats includes pixel readback, steady is the separate 10-second throughput interval for mixed scenes. maxMbps is a sender configuration limit, not network shaping.',picture,results},null,2)+'\n')
  console.log('Aggregate metrics:',file,'Comparison:',picture)
  const before=results.find(v=>v.mode==='balanced'),after=results.find(v=>v.mode==='native')
  if(before&&after&&!maxMbps&&!stress){
    for(const group of ['still','moving','settled']){
      assert.ok(after[group].edgeMAE<before[group].edgeMAE*0.80,'Less than 20% improvement for '+group+' text edges')
      assert.ok(after[group].textPSNR>before[group].textPSNR+2,'Less than 2 dB gain on '+group+' text rows')
      assert.ok(after[group].fitPSNR>before[group].fitPSNR+2,'Less than 2 dB gain at 2048px on '+group)
    }
    assert.deepEqual(after.settled.sizes,['2560x1600'])
    console.log('PASS native desktop resolution and decoded edge improvement on static + moving test')
  }
}

// Same sender, same signed session, changing video resolution mid-stream.
// Failure injection at capture/replace is covered separately in quality.test.ts.
export async function runLiveQuality(host,view,play,waitHost,waitPage){
  await instrument(host);await instrument(view)
  await pattern(host,false)
  const change=async mode=>{
    await host.selectOption('#quality',mode)
    await waitHost('profile',mode)
  }
  const check=async (w,h,fps,max)=>{
    await view.waitForFunction(([w,h])=>{
      const v=document.getElementById('screen')
      return v.videoWidth===w&&v.videoHeight===h
    },[w,h],{timeout:10000})
    await host.waitForFunction(([w,h,fps,max])=>{
      const active=window._streams.filter(s=>s.testStream.active)
      const pc=window.__testPc
      const sender=pc.getSenders().find(s=>s.track?.kind==='video')
      const p=sender?.getParameters()?.encodings?.[0]
      return pc===window.__oldPc && active.length===1 && sender.track===active[0].testStream.getVideoTracks()[0] &&
        p?.maxFramerate===fps && p?.maxBitrate===max*1e6 &&
        document.getElementById('capture').textContent==='采集 '+w+'×'+h
    },[w,h,fps,max],{timeout:8000})
    assert.equal(await view.evaluate(()=>window.__oldPc===window.__testPc &&
      document.getElementById('screen').srcObject===window.__src &&
      document.body.dataset.phase==='streaming'),true)
    await waitHost('connected',true)
  }
  await change('native')
  await play(view)
  await host.evaluate(()=>{window.__oldPc=window.__testPc})
  await view.evaluate(()=>{window.__oldPc=window.__testPc;window.__src=document.getElementById('screen').srcObject})
  await check(2560,1600,60,48)
  await change('balanced');await check(1728,1080,60,14)
  await change('smooth');await check(1152,720,60,7)
  await change('reading');await check(2560,1600,30,32)
  await change('sharp');await check(2304,1440,60,26)
  await change('native');await check(2560,1600,60,48)
  await host.waitForFunction(()=>document.querySelector('#numbers').textContent.includes('发送 2560×1600'))
  assert.ok(await host.evaluate(()=>document.body.scrollWidth<=innerWidth))
  console.log('PASS live 1600 → 1080 → 720 → 1600/30 → 1440 → 1600/60, one signed peer, negotiated dimensions, caps & cleanup')
  if(process.argv.includes('--preview')){
    const id=randomUUID()
    await mkdir('dist/previews',{recursive:true})
    // Only an isolated loopback test window, after approval, no pairing QR or key.
    assert.ok(await host.isHidden('#pending')&&await host.isHidden('#pairPanel'))
    const file='dist/previews/host-quality-'+id+'.png'
    await host.screenshot({path:file,fullPage:true})
    console.log('Isolated test window preview:',file)
  }
  await view.click('#disconnect')
  await waitPage(view,'online');await waitHost('busy',false)
  await host.waitForFunction(()=>window._streams.every(s=>!s.testStream.active) &&
    !document.querySelector('#capture').textContent)
  await play(view)
  await view.waitForFunction(()=>document.querySelector('#screen').videoWidth===2560)
  await view.click('#disconnect')
  await waitHost('busy',false)
  assert.equal(await host.evaluate(()=>window._streams.filter(s=>s.testStream.active).length),0)
  console.log('PASS selected quality survives disconnect and reconnect, no second pairing')
}