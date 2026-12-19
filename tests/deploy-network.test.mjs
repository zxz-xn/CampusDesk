import test from 'node:test'
import assert from 'node:assert/strict'
import {configure,localProxy} from '../scripts/deploy-network.mjs'

test('inherit only a local HTTP proxy for Wrangler, without changing system or parent',()=>{
  const parent={NO_PROXY:'example.invalid'}
  const {env,mode}=configure(parent,()=> '127.0.0.1:8888')
  assert.equal(mode,'Windows 当前本机代理')
  assert.equal(env.HTTPS_PROXY,'http://127.0.0.1:8888')
  assert.equal(env.HTTP_PROXY,env.HTTPS_PROXY)
  assert.deepEqual(env.NO_PROXY.split(','),['example.invalid','localhost','127.0.0.1','::1'])
  assert.deepEqual(parent,{NO_PROXY:'example.invalid'})
  assert.equal(env.NODE_TLS_REJECT_UNAUTHORIZED,undefined)
})
test('prefer an existing CLI proxy and retain existing exclusions',()=>{
  const {env}=configure({https_proxy:'http://localhost:8765',no_proxy:'foo.invalid,localhost'},()=>{throw Error('unexpected registry lookup')})
  assert.equal(env.https_proxy,'http://localhost:8765')
  assert.equal(env.no_proxy,'foo.invalid,localhost,127.0.0.1,::1')
})
test('reject invalid or remote Windows proxy settings',()=>{
  for(const p of ['','http://name:pass@localhost:9000','http://example.invalid:443','127.0.0.1:0','localhost:65536','socks5://localhost:8000','http=x:1;https=y:2']){
    assert.equal(localProxy(p),'')
    assert.equal(configure({},()=>p).env.HTTPS_PROXY,undefined)
  }
})