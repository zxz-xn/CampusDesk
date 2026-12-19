import { Agent, type AgentOptions } from 'node:https'

// Resolve only the public service origin, never a pairing URL or device id.
// No changes to system settings, process-wide agents, or the WebRTC media path.
export async function signalingAgent(origin:string, resolve:(url:string)=>Promise<string>) {
  if(!origin.startsWith('https:')) return undefined
  const route=(await resolve(new URL(origin).origin+'/')).split(';')[0].trim()
  if(route==='DIRECT') return undefined
  const local=/^PROXY (127\.0\.0\.1|localhost):(\d{1,5})$/i.exec(route)
  if(!local || +local[2]<1 || +local[2]>65535)
    throw Error('当前系统代理类型暂不支持，请检查连接服务的网络设置。')
  // Node >=22.21 (including the packaged Electron runtime) supports per-agent
  // proxyEnv; the pinned @types/node 22 declarations predate this backport.
  const options:AgentOptions & {proxyEnv:{HTTPS_PROXY:string}}={
    keepAlive:false, proxyEnv:{HTTPS_PROXY:'http://'+local[1]+':'+Number(local[2])}
  }
  return new Agent(options)
}