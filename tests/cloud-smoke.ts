// Isolated one-time test identity. Sends no desktop, pairing secret, or device profile.
import { readFileSync } from 'node:fs'
import WebSocket from 'ws'
import {get, type Agent} from 'node:https'
import {signalingAgent} from '../apps/windows-host/signaling-network'
import assert from 'node:assert/strict'
import { hostId, identity, service, sign, wsUrl } from '../packages/protocol'
function load(url:string,agent:Agent|undefined){
  return new Promise<{body:string,csp:boolean}>((resolve,reject)=>{
    const req=get(url,{agent,signal:AbortSignal.timeout(12500)},res=>{
      if(res.statusCode!==200){res.resume();reject(Error('HTTP '+res.statusCode));return}
      const chunks:Buffer[]=[]
      res.on('data',b=>chunks.push(b))
      res.on('error',reject)
      res.on('end',()=>resolve({body:Buffer.concat(chunks).toString('utf8'),csp:!!res.headers['content-security-policy']}))
    })
    req.on('error',reject)
  })
}
export async function probe(resolveRoute:(url:string)=>Promise<string>){
  const origin=service(JSON.parse(readFileSync('dist/service.json','utf8')).origin)
  const tag=readFileSync('.tools/cloud-id','utf8').trim()
  if(!/^[a-f0-9]{14}$/.test(tag))throw Error('Invalid local cloud-id')
  const worker='campusdesk-'+tag
  const hostname=new URL(origin).hostname
  const ownWorker=hostname.startsWith(worker+'.')&&/^[a-z0-9-]+\.workers\.dev$/.test(hostname.slice(worker.length+1))
  const ownPages=hostname.startsWith(worker+'-ipad')&&/^(?:-[a-z0-9]{1,16})?\.pages\.dev$/.test(hostname.slice(worker.length+5))
  if(!origin.startsWith('https://')||(!ownWorker&&!ownPages))throw Error('Expected this project’s deployed origin')
  const agent=await signalingAgent(origin,resolveRoute)
  console.log(agent?'Using existing Windows local proxy':'Direct connection')
  try{
  const [health,html,js]=await Promise.all(['/healthz','/','/ui.js'].map(p=>load(origin+p,agent)))
  assert.equal(JSON.parse(health.body).ok,true)
  assert.ok(html.csp&&html.body.includes('CampusDesk'))
  assert.ok(js.body.includes('campusdesk-v1'))
  console.log('PASS HTTPS assets, CSP, health')
  const h=await identity(), id=await hostId(h.pub)
  const host=new WebSocket(wsUrl(origin,id,'host'),{agent,handshakeTimeout:10000,perMessageDeflate:false})
  let client:WebSocket|undefined
  try{
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('WSS exchange timeout')),23000)
      timer.unref()
      host.on('error',reject)
      host.on('message',async b=>{
        try {
          const m=JSON.parse(String(b))
          if(m.type==='challenge'){
            const sig=await sign(h.key,'campusdesk-host-v1:'+m.nonce)
            host.send(JSON.stringify({type:'register',pub:h.pub,sig}))
          }else if(m.type==='ready'){
            client=new WebSocket(wsUrl(origin,id,'client'),{agent,origin,handshakeTimeout:10000})
            client.on('error',reject)
            client.on('message',b=>{
              const m=JSON.parse(String(b))
              if(m.type==='ready'&&m.online)client!.send(JSON.stringify({type:'send',data:{kind:'hello'}}))
              else if(m.type==='message'&&m.data?.kind==='ack'){clearTimeout(timer);resolve()}
            })
          }else if(m.type==='message'&&m.data?.kind==='hello'){
            host.send(JSON.stringify({type:'send',peer:m.peer,data:{kind:'ack'}}))
          }
        }catch(e){reject(e)}
      })
    })
    console.log('PASS WSS signed registration, presence and bidirectional message')
  }finally{client?.terminate();host.terminate()}
  }finally{agent?.destroy()}
}
if(!process.versions.electron)probe(async()=> 'DIRECT').catch(e=>{console.error(e.message);process.exitCode=1})