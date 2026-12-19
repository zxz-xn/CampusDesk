// Render only the product UI before permission is granted. No desktop capture.
import { _electron as electron } from 'playwright-core'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { tsImport } from 'tsx/esm/api'
const { startLocal }=await tsImport('../services/signaling/local.ts',import.meta.url)
const srv=await startLocal()
let app
try {
  await mkdir('dist/previews',{recursive:true})
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),
    args:[resolve('dist/host'),'--dry-input'],timeout:22000})
  const host=await app.firstWindow()
  await host.waitForFunction(()=>window.desk!==undefined)
  const state=await host.evaluate(()=>window.desk.action('state'))
  if(!state.test||state.enabled||state.bound||state.png)throw Error('Only an unbound, stopped test host can be previewed.')
  await host.screenshot({path:'dist/previews/host.png'})
  const next=app.waitForEvent('window')
  await app.evaluate(({BrowserWindow})=>{
    globalThis.__preview=new BrowserWindow({show:true,width:1024,height:768,useContentSize:true,webPreferences:{
      contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,partition:'preview'
    }})
    globalThis.__preview.loadURL('http://127.0.0.1:8787/')
  })
  const client=await next
  await client.waitForSelector('body[data-phase="empty"]',{state:'attached',timeout:10000})
  await client.screenshot({path:'dist/previews/client.png',timeout:10000})
  for(const page of [host,client])console.log(await page.evaluate(()=>({width:innerWidth,height:innerHeight,content:[document.body.scrollWidth,document.body.scrollHeight]})))
} finally {
  if(app)await app.close()
  srv.closeAllConnections()
  srv.close()
}