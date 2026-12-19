import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeInvite,hostId,identity,inputLine,inviteUrl,LOCAL,pairing,random,service,sign,transcript,verify,wsUrl} from '../packages/protocol'
test('pairing secret stays in the fragment and binds both devices',async()=>{
  const host=await identity(), client=await identity()
  const invite={v:1 as const,pub:host.pub,name:'宿舍电脑',token:random()}
  const u=new URL(inviteUrl(LOCAL,invite))
  assert.deepEqual(decodeInvite(u.hash),invite)
  assert.equal(u.pathname+u.search,'/')
  const a=await pairing(host.pub,client.pub,invite.token)
  assert.match(a.code,/^\d{6}$/)
  assert.notEqual((await pairing(client.pub,host.pub,invite.token)).proof,a.proof)
  assert.notEqual((await pairing(host.pub,client.pub,random())).proof,a.proof)
  assert.equal(client.key.extractable,false)
  assert.equal((await hostId(host.pub)).length,43)
})
test('offer/answer signatures reject changed session, content, author and direction',async()=>{
  const a=await identity(),b=await identity(),sid=random()
  const str=transcript('offer',a.pub,b.pub,sid,'sdp-1')
  const signature=await sign(b.key,str)
  assert.ok(await verify(b.pub,signature,str))
  assert.ok(!await verify(a.pub,signature,str))
  for(const other of [transcript('answer',a.pub,b.pub,sid,'sdp-1'),transcript('offer',a.pub,b.pub,random(),'sdp-1'),transcript('offer',a.pub,b.pub,sid,'sdp-2')])
    assert.ok(!await verify(b.pub,signature,other))
})
test('reject insecure network endpoints and extra URL parts',()=>{
  for(const url of ['http://192.168.1.2','javascript:void(1)','https://a:b@example.org/','https://example.org/?q=1','https://example.org/path'])assert.throws(()=>service(url))
  assert.equal(wsUrl(LOCAL,'a','host'),'ws://127.0.0.1:8787/v1/ws/a?role=host')
  assert.equal(service('https://example.org/'),'https://example.org')
})
test('strict input bridge maps coordinates and drops malformed records',()=>{
  assert.equal(inputLine({t:'button',b:0,down:true,x:0.5,y:1}),'button 0 1 32768 65535')
  assert.equal(inputLine({t:'wheel',dy:8192}),'wheel 4096')
  assert.equal(inputLine({t:'key',code:'KeyA',down:false}),'key KeyA 0')
  for(const m of [{t:'move',x:1.1,y:0},{t:'key',code:'KeyA\nreset',down:true},{t:'wheel',dy:Infinity},{t:'button',b:3,down:true,x:0,y:0},null])assert.equal(inputLine(m),null)
})