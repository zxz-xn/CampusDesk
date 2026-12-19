// Normal read-only browser asset checks on the user's existing public Pages
// origin. Never follow a redirect, open a room, read credentials or log response
// contents. Exact matches matter because the offline worker pins public files.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Agent, EnvHttpProxyAgent, fetch } from 'undici'
import { activePages, checkedRoot } from './pages-release.mjs'
import { configure } from './deploy-network.mjs'

const assets=['index.html','ui.js','style.css','manifest.webmanifest','icon.png','sw.js','reader.js']
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
export async function compareShell(origin,expected,get){
  checkedRoot(origin)
  const results=await Promise.all(assets.map(async file=>{
    const path=file==='index.html'?'/':'/'+file
    try{
      const response=await get(origin+path)
      if(response.status!==200||response.redirected){
        await response.body?.cancel()
        return 'unreachable'
      }
      const type=response.headers.get('content-type')?.split(';')[0]?.trim()??''
      const valid=file.endsWith('.js')?/^(text|application)\/(java|ecma)script$/i.test(type):
        file==='index.html'?type==='text/html':file==='style.css'?type==='text/css':
        file==='icon.png'?type==='image/png':true
      let length=0
      const hash=createHash('sha256')
      for await(const chunk of response.body){
        length+=chunk.length
        if(length>1024*1024)return 'mismatch'
        hash.update(chunk)
      }
      return valid && hash.digest('hex')===digest(await expected(file))?'current':'mismatch'
    }catch{return 'unreachable'}
  }))
  if(results.every(v=>v==='current'))return 'current'
  if(results[0]==='mismatch'||results[1]==='mismatch')return 'different'
  return results.includes('unreachable')?'unconfirmed':'different'
}

export async function verifyPublic(root,route){
  const origin=activePages(root)
  const {env}=route
  const httpsProxy=env.https_proxy||env.HTTPS_PROXY||env.http_proxy||env.HTTP_PROXY
  const dispatcher=httpsProxy?new EnvHttpProxyAgent({httpsProxy,noProxy:env.no_proxy||env.NO_PROXY}):new Agent()
  try{
    return await compareShell(origin,file=>readFile(join(root,'dist','web',file)),url=>fetch(url,{
      dispatcher,headers:{'Cache-Control':'no-cache'},credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(12500)
    }))
  } finally {await dispatcher.destroy()}
}
export function resultText(result) {
  if(result==='current')return '原站 7 个公开文件与这版完全一致。请在 iPad 打开首页查看「随连版 1.1」。这不代表校园网串流已通过。'
  if(result==='different')return '原站返回的文件与这版不一致。若刚更新，请稍后重新检查；不要清除网站数据或解除绑定。'
  return '暂不能从这台电脑确认原站版本。请在 iPad 上看首页是否显示「随连版 1.1」，不要删除绑定。'
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const outcome=await verifyPublic(resolve('.'),configure(process.env))
    console.log(resultText(outcome))
    if(outcome!=='current')process.exitCode=outcome==='different'?2:3
  }catch{
    console.error('本地发布记录不完整或检查失败。未更换入口。')
    process.exitCode=1
  }
}