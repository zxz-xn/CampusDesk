import test from 'node:test'
import assert from 'node:assert/strict'
import { signalingAgent } from '../apps/windows-host/signaling-network'

test('local development never looks up system proxy settings', async()=>{
  for(const s of ['http://127.0.0.1:8787','http://localhost:8787']){
    assert.equal(await signalingAgent(s,async()=>{throw Error('unexpected lookup')}),undefined)
  }
})
test('only the public origin is resolved and system DIRECT stays direct',async()=>{
  const a=await signalingAgent('https://test.invalid/#pair=not-a-real-invite',async u=>{
    assert.equal(u,'https://test.invalid/')
    return 'DIRECT; PROXY 127.0.0.1:9812'
  })
  assert.equal(a,undefined)
})
test('system HTTP proxy is scoped to a single agent and keeps TLS verification',async()=>{
  const old=process.env.HTTPS_PROXY
  for(const host of ['localhost','127.0.0.1']){
    const a=await signalingAgent('https://test.invalid',async()=> 'PROXY '+host+':9812; DIRECT')
    assert.ok(a)
    assert.equal((a.options as {proxyEnv:{HTTPS_PROXY:string}}).proxyEnv.HTTPS_PROXY,'http://'+host+':9812')
    assert.notEqual(a.options.rejectUnauthorized,false)
    assert.equal(process.env.HTTPS_PROXY,old)
    a.destroy()
  }
})
test('never send to an unrecognized proxy or silently choose the next route',async()=>{
  for(const s of ['','PROXY example.invalid:80','SOCKS 127.0.0.1:12','PROXY localhost:0','PROXY localhost:65536','PROXY user@localhost:123; DIRECT'])
    await assert.rejects(signalingAgent('https://test.invalid',async()=>s))
})