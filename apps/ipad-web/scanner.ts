import {decodeInvite} from '../../packages/protocol'
import {pastedInvitation} from './recovery'

type Reader=NonNullable<Window['readCampusQR']>
let loading:Promise<Reader>|undefined
function loadReader():Promise<Reader>{
  if(window.readCampusQR)return Promise.resolve(window.readCampusQR)
  if(loading)return loading
  return loading=new Promise<Reader>((resolve,reject)=>{
    const tag=document.createElement('script')
    const failed=()=>{clearTimeout(timer);tag.remove();loading=undefined;reject(Error('reader'))}
    const timer=window.setTimeout(failed,12000)
    tag.src='/reader.js'
    tag.onerror=failed
    tag.onload=()=>{
      clearTimeout(timer)
      if(!window.readCampusQR)failed()
      else resolve(window.readCampusQR)
    }
    document.head.append(tag)
  })
}

export function scanner(onPair:(link:string)=>void,onPaste:()=>void){
  const dlg=document.getElementById('scanDialog') as HTMLDialogElement
  const cam=document.getElementById('camera') as HTMLVideoElement
  const msg=document.getElementById('scanNote')!
  const canvas=document.createElement('canvas')
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  let generation=0,frame=0,timeout=0
  let live:MediaStream|undefined

  function release(){
    generation++
    clearTimeout(frame);clearTimeout(timeout)
    const previous=live;live=undefined
    previous?.getTracks().forEach(t=>t.stop())
    cam.srcObject=null
    cam.hidden=true
    // Do not keep even the last camera frame in the canvas.
    canvas.width=canvas.height=1
  }
  function close(){release();if(dlg.open)dlg.close()}
  function error(note:string){release();msg.textContent=note}
  function start(){
    if(dlg.open||document.hidden)return
    release()
    const current=generation
    msg.textContent='仅在本机识别二维码，不上传、不保存相机画面。'
    dlg.showModal()
    timeout=window.setTimeout(()=>error('已关闭相机。请使用新配对码重试，或粘贴链接。'),60000)
    // Ask only from an explicit tap; stop a late permission grant after Cancel.
    void (async()=>{
      try{
        if(!ctx)throw Error('canvas')
        const stream=await navigator.mediaDevices.getUserMedia({
          audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960}}
        })
        if(current!==generation||document.hidden||!dlg.open){
          stream.getTracks().forEach(t=>t.stop());return
        }
        live=stream
        for(const track of stream.getTracks())track.onended=()=>{
          if(current===generation)error('相机已关闭，也可以粘贴配对链接。')
        }
        cam.hidden=false
        cam.srcObject=stream
        const [read]=await Promise.all([loadReader(),cam.play()])
        if(current!==generation)return
        msg.textContent='请将电脑上的配对码放在画面中央。画面仅在本机处理。'
        function scanFrame(){
          if(current!==generation||!live||!ctx)return
          if(document.hidden||!dlg.open){close();return}
          try{
            if(cam.videoWidth&&cam.videoHeight&&cam.readyState>=2){
              const side=Math.min(cam.videoWidth,cam.videoHeight)
              const size=Math.min(800,side)
              if(canvas.width!==size)canvas.width=canvas.height=size
              ctx.drawImage(cam,(cam.videoWidth-side)/2,(cam.videoHeight-side)/2,side,side,0,0,size,size)
              const text=read(ctx.getImageData(0,0,size,size))
              if(text){
                try{
                  // No navigation or external lookup, even for a foreign QR code.
                  decodeInvite(pastedInvitation(text,location.origin))
                }catch{
                  msg.textContent='不是此服务的配对码。请扫描电脑上「生成配对码」或「更换入口」生成的新码。'
                  frame=window.setTimeout(scanFrame,350)
                  return
                }
                close()
                onPair(text)
                return
              }
            }
          }catch{
            error('未能读取相机画面。请改用配对链接。')
            return
          }
          frame=window.setTimeout(scanFrame,180)
        }
        scanFrame()
      }catch(e){
        if(current!==generation)return
        error(e instanceof DOMException&&e.name==='NotAllowedError'?
          '未获得相机权限。可直接粘贴配对链接，无需开启相机。':'相机或扫码组件不可用，请改用粘贴链接。')
      }
    })()
  }
  const canScan=!!ctx && typeof navigator.mediaDevices?.getUserMedia==='function'
  document.getElementById('scan')!.onclick=start
  document.getElementById('cancelScan')!.onclick=close
  document.getElementById('pasteInstead')!.onclick=()=>{close();onPaste()}
  dlg.addEventListener('cancel',release)
  dlg.addEventListener('close',()=>{if(!dlg.open)release()})
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&dlg.open)close()})
  window.addEventListener('pagehide',close)
  return {canScan,close}
}