import test from 'node:test'
import assert from 'node:assert/strict'
import {ControlLease, PULSE_MS, SILENCE_MS} from '../packages/protocol/control'
import {SessionIntent, RESUME_WINDOW_MS} from '../apps/ipad-web/recovery'
import {mayCommit, type Saved} from '../apps/ipad-web/device'
import {identity} from '../packages/protocol'

test('an offline tap is a single expiring request; stop and cold start have no intent',()=>{
  const intent=new SessionIntent()
  intent.queue(100)
  assert.equal(intent.manual,true)
  assert.equal(intent.remaining(110),RESUME_WINDOW_MS-10)
  intent.interrupted(200)
  assert.equal(intent.remaining(210),RESUME_WINDOW_MS-110)
  assert.equal(intent.resume(220),true)
  assert.equal(intent.manual,false)
  assert.equal(intent.resume(221),false)
  intent.active();intent.interrupted(230)
  assert.equal(intent.resume(240),true)
  intent.cancel();intent.interrupted(250)
  assert.equal(intent.resume(260),false)
  intent.queue(300)
  assert.equal(intent.resume(300+RESUME_WINDOW_MS),false)
  assert.equal(intent.manual,false)
  assert.equal(new SessionIntent().resume(400),false)
})

test('a stored identity is never silently replaced or resurrected',async()=>{
  const me=await identity(),second=await identity()
  const staged:Saved={host:'a',name:'device',me,provisional:true}
  const ok:Saved={host:'a',name:'device',me}
  assert.equal(mayCommit(undefined,staged),true)
  assert.equal(mayCommit(undefined,ok),false)
  assert.equal(mayCommit(staged,ok),true)
  assert.equal(mayCommit(staged,staged),false)
  assert.equal(mayCommit(staged,{...ok,host:'b'}),false)
  assert.equal(mayCommit(staged,{...ok,me:second}),false)
  assert.equal(mayCommit(ok,staged),false)
  assert.equal(mayCommit(ok,{...ok,me:second}),false)
})

test('a verified channel echoes activity without creating input; leave stops both leases exactly once',()=>{
  let time=0
  const ended:string[]=[]
  let host:ControlLease
  const client=new ControlLease('client',s=>{time+=3;host.consume(JSON.parse(s))},r=>ended.push('client:'+r),()=>time)
  host=new ControlLease('host',s=>{time+=5;client.consume(JSON.parse(s))},r=>ended.push('host:'+r),()=>time)
  for(let i=0;i<24;i++){
    time+=PULSE_MS
    host.tick();client.tick()
    assert.equal(client.rtt,8)
    assert.equal(host.consume({t:'key',code:'KeyA',down:false}),false)
  }
  assert.deepEqual(ended,[])
  client.close();client.close();host.tick()
  time+=SILENCE_MS;host.tick();client.tick()
  assert.deepEqual(ended,['host:left'])
  assert.equal(host.consume({t:'move',x:0,y:0}),true)
})

test('silent dead channels stop capture; sending arbitrary input does not renew a lease',()=>{
  let time=0
  const ended:string[]=[],outgoing:string[]=[]
  const host=new ControlLease('host',s=>outgoing.push(s),r=>ended.push(r),()=>time)
  host.consume({t:'pulse',n:4})
  time+=SILENCE_MS-1
  for(const n of [4,3,0,-1,1.5,'6',NaN,Infinity,Number.MAX_SAFE_INTEGER+1])host.consume({t:'pulse',n})
  assert.equal(outgoing.length,1)
  host.consume({t:'move',x:.1,y:.4});host.tick()
  assert.deepEqual(ended,[])
  time++;host.tick();host.tick()
  assert.deepEqual(ended,['interrupted'])
})

test('legacy hosts do not need to reply; upgraded hosts can stop; echo timeouts are bounded',()=>{
  let time=0
  const results:string[]=[]
  const c=new ControlLease('client',()=>{},r=>results.push(r),()=>time)
  c.tick();time+=SILENCE_MS*5;c.tick()
  assert.equal(results.length,0)
  c.consume({t:'echo',n:2})
  time+=SILENCE_MS-1
  c.consume({t:'echo',n:2});c.consume({t:'echo',n:42})
  c.tick();time++;c.tick()
  assert.deepEqual(results,['interrupted'])
  for(const reason of ['stopped','denied','paused','replaced','capture'] as const){
    const b=new ControlLease('client',()=>{},r=>results.push(r),()=>time)
    const h=new ControlLease('host',s=>b.consume(JSON.parse(s)),()=>assert.fail(),()=>time)
    b.consume({t:'ended',reason:'unknown'})
    h.close(reason);h.close('denied')
    assert.equal(results.at(-1),reason)
  }
  assert.equal(results.length,6)
  const broken=new ControlLease('client',()=>{throw Error()},r=>results.push(r),()=>time)
  broken.tick();broken.tick()
  assert.equal(results.length,7)
  assert.equal(results.at(-1),'interrupted')
})