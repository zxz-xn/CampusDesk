import {contextBridge,ipcRenderer,sharedTexture} from 'electron'
contextBridge.exposeInMainWorld('desk',{
  action:(type:string,arg?:unknown)=>ipcRenderer.invoke('host:action',type,arg),
  input:(sid:string,data:unknown)=>ipcRenderer.send('host:input',sid,data),
  listen:(cb:(evt:unknown)=>void)=>ipcRenderer.on('host:event',(_e,msg)=>cb(msg)) && undefined
})
// Only the bundled, sandboxed host frame receives approved desktop textures.
// Transfer VideoFrame ownership into its main world, not the handle or IPC.
if (sharedTexture?.setSharedTextureReceiver) {
  sharedTexture.setSharedTextureReceiver(async({importedSharedTexture:tex},sid)=>{
    let frame:VideoFrame|undefined
    try{
      frame=tex.getVideoFrame()
      window.postMessage({kind:'campusdesk-frame',sid,frame},'*',[frame])
      frame=undefined
    }finally{frame?.close();tex.release()}
  })
}