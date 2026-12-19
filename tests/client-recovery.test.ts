import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {SessionIntent,pastedInvitation,tuneReceiver} from '../apps/ipad-web/recovery'
import {createClient,type Saved} from '../apps/ipad-web/client'
import {identity,inviteUrl,random,sign,transcript} from '../packages/protocol'

test('bounded resume is opt-in, expires on long absences, and never survives user disconnect',()=>{
  const state=new SessionIntent()
  state.interrupted(1)
  assert.equal(state.resume(2),false)
  state.begin();state.interrupted(3)
  assert.equal(state.resume(4),true)
  state.interrupted(5);state.resume(6);state.interrupted(7);state.resume(8)
  assert.equal(state.resume(9),false)
  state.active();state.interrupted(10);assert.equal(state.resume(90010),false)
  state.begin();state.interrupted(12);state.cancel()
  assert.equal(state.resume(13),false)
  for(let i=0;i<15;i++)assert.ok(state.delay()<15000)
  state.online();assert.ok(state.delay()<1200)
})
test('pasted pairing URL must match the exact local origin and format',()=>{
  const origin='https://campus.invalid'
  assert.equal(pastedInvitation(' '+origin+'/#pair=abc_1 ',origin),'#pair=abc_1')
  for(const raw of [origin+'/#check',origin+'/path#pair=1',origin+'/?q=a#pair=1',
    origin+'.elsewhere.invalid/#pair=1','https://user@campus.invalid/#pair=1','http://campus.invalid/#pair=1','abc']){
    assert.throws(()=>pastedInvitation(raw,origin))
  }
})
test('low latency hint supports both units and tolerates unsupported/read-only receivers',()=>{
  for(const [field,target] of [['jitterBufferTarget',15],['playoutDelayHint',0.015]] as const){
    const receiver={[field]:999}
    tuneReceiver(receiver as unknown as RTCRtpReceiver)
    assert.equal(receiver[field],target)
    tuneReceiver(Object.freeze(receiver) as unknown as RTCRtpReceiver)
  }
  tuneReceiver({} as RTCRtpReceiver)
})

type View=Parameters<Parameters<typeof createClient>[1]>[0]
async function until(fn:()=>boolean){
  for(let i=0;i<750;i++){if(fn())return;await wait(5)}
  assert.fail('state transition timed out')
}

// No network, desktop or user profile. Real WebCrypto, injected in-memory storage and
// an event-driven socket keep open(), retry, visibility and epoch checks under test.
test('pair once; stale invites, hidden tabs, cold startup and reconnect cannot replace the saved key',async t=>{
  const origin='https://campus.invalid'
  const loc={origin,pathname:'/',hash:''}
  const history={replaceState:()=>{loc.hash=''}}
  const sockets:Socket[]=[]
  class Socket {
    static OPEN=1
    readyState=1
    sent:any[]=[]
    onmessage?:(e:{data:string})=>void
    onclose?:()=>void
    onopen?:()=>void
    constructor(public url:string){sockets.push(this);queueMicrotask(()=>this.onopen?.())}
    send(text:string){this.sent.push(JSON.parse(text))}
    close(){this.readyState=3;this.onclose?.()}
    deliver(frame:object){this.onmessage?.({data:JSON.stringify(frame)})}
    ready(){this.deliver({type:'ready',online:true})}
  }
  let heartbeat=()=>{}
  const win=Object.assign(new EventTarget(),{setTimeout,
    setInterval(fn:()=>void,ms:number){heartbeat=fn;return setInterval(fn,ms).unref()}
  })
  const doc=Object.assign(new EventTarget(),{hidden:false})
  const network={onLine:true}
  const globals:Record<string,unknown>={window:win,document:doc,location:loc,history,navigator:network,isSecureContext:true,WebSocket:Socket}
  for(const [name,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else Reflect.deleteProperty(globalThis,name)})
  }
  let saved:Saved|undefined, writes=0
  async function store(change?:Saved|null) {
    if(change!==undefined){saved=change??undefined;writes++}
    return saved
  }
  let view:View={phase:'empty',name:''}
  const client=createClient({} as HTMLVideoElement,s=>{view=s},store)
  t.after(()=>{for(const ws of sockets){ws.onclose=undefined;ws.close()}})
  const host=await identity(), token=random()
  client.pair(inviteUrl(origin,{v:1,name:'test',pub:host.pub,token}))
  await until(()=>sockets.length===1)
  sockets[0].ready()
  await until(()=>!!sockets[0].sent[0])
  const packet=sockets[0].sent[0].data
  assert.equal(packet.kind,'pair')
  assert.equal(writes,1)
  assert.ok(saved?.provisional)
  assert.equal(saved.me.key.extractable,false)
  const sig=await sign(host.key,transcript('bound',host.pub,packet.pub,packet.proof,'test'))
  sockets[0].deliver({type:'message',data:{kind:'bound',sig}})
  await until(()=>view.phase==='online')
  assert.equal(writes,2)
  assert.ok(!saved?.provisional)
  assert.equal(saved?.me.pub,packet.pub)

  loc.hash='#pair=stale'
  client.start()
  await until(()=>sockets.length===2)
  sockets[1].ready();await until(()=>view.phase==='online')
  assert.equal(loc.hash,'')
  assert.equal(sockets[1].sent.length,0)
  client.connect()
  assert.equal(sockets[1].sent[0].data.pub,packet.pub)
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(sockets[1].readyState,3)
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'))
  await until(()=>sockets.length===3)
  sockets[2].ready()
  await until(()=>sockets[2].sent[0]?.data.kind==='connect')
  client.disconnect()
  await until(()=>sockets.length===4)
  sockets[3].ready()
  await until(()=>view.phase==='online')
  assert.equal(sockets[3].sent.length,0)
  sockets[2].deliver({type:'message',data:{kind:'error',reason:'denied'}})
  await wait(1)
  assert.equal(view.phase,'online')
  network.onLine=false
  win.dispatchEvent(new Event('offline'))
  assert.equal(view.phase,'offline')
  network.onLine=true
  win.dispatchEvent(new Event('online'))
  await until(()=>sockets.length===5)
  sockets[4].ready();await until(()=>view.phase==='online')
  assert.equal(sockets[4].sent.length,0)
  client.connect()
  sockets[4].deliver({type:'message',data:{kind:'error',reason:'replaced'}})
  await until(()=>view.phase==='error')
  assert.match(view.detail!,/另一个窗口/)
  win.dispatchEvent(new Event('online'))
  assert.equal(sockets.length,5)
  const second=createClient({} as HTMLVideoElement,s=>{view=s},store)
  second.start()
  await until(()=>sockets.length===6)
  sockets[5].ready();await until(()=>view.phase==='online')
  heartbeat()
  assert.equal(sockets[5].sent[0].type,'ping')
  const elapsed=Date.now()+33000
  const clock=t.mock.method(Date,'now',()=>elapsed)
  try{heartbeat()}finally{clock.mock.restore()}
  assert.equal(sockets[5].readyState,3)
  assert.equal(view.phase,'offline')
  // The stale connection was silently lost without a close event; use the retry timer.
  await until(()=>sockets.length===7)
  sockets[6].ready();await until(()=>view.phase==='online')
  assert.equal(sockets[6].sent.length,0)
  second.connect()
  assert.equal(sockets[6].sent[0].data.pub,packet.pub)
  sockets[6].deliver({type:'message',data:{kind:'error',reason:'denied'}})
  await until(()=>view.phase==='error')
  assert.match(view.detail!,/拒绝/)
  assert.equal(writes,2)
  second.forget()
  await until(()=>view.phase==='empty')
  assert.equal(writes,3)
  assert.equal(saved,undefined)
})
