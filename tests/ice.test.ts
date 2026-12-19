import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LOCAL } from '../packages/protocol'
import { getIceServers } from '../packages/protocol/ice'
import { getRelayStatus, hostIce } from '../apps/windows-host/turn'

const origin = 'https://test.invalid'
const stun = [{ urls: 'stun:stun.cloudflare.com:3478' }]
const example = {
  urls: ['turn:relay.example.invalid:3478?transport=udp','turns:relay.example.invalid:5349?transport=tcp'],
  secret: 'test-only-not-a-secret-abcdefghij', ttlSeconds: 600
}
function fixture(config?: unknown) {
  const folder = fileURLToPath(new URL('../.tools/tmp/',import.meta.url))
  mkdirSync(folder, { recursive: true })
  const dir = mkdtempSync(join(folder,'ice-offline-'))
  if (config !== undefined) writeFileSync(join(dir,'turn.json'), typeof config === 'string' ? config : JSON.stringify(config), {flag:'wx'})
  return dir
}

test('loopback never uses any public ICE service or relay configuration', () => {
  const dir = fixture(example)
  for (const url of [LOCAL,'http://localhost:8787','https://127.0.0.1:8443','https://[::1]','https://ui.localhost','https://[::ffff:127.0.0.1]']) {
    assert.deepEqual(getIceServers(url), [])
    assert.deepEqual(hostIce(url, dir).iceServers, [])
    assert.equal(getRelayStatus(url, dir).relay,'off')
  }
})
test('public client has only STUN, fresh instances, and no untrusted service paths', () => {
  const dir = fixture()
  const a = getIceServers(origin)
  assert.deepEqual(a, stun)
  a[0].urls='turn:other.invalid:3478'
  assert.deepEqual(getIceServers(origin), stun)
  assert.deepEqual(hostIce(origin, dir).iceServers, stun)
  assert.equal(getRelayStatus(origin, dir).relay, 'off')
  for(const url of ['http://test.invalid','https://test.invalid/x','https://user@test.invalid','https://test.invalid/#pair=anything'])
    assert.throws(()=>getIceServers(url))
})
test('coturn REST issue: use one-time username, bounded expiry and ordinary base64 HMAC; status omits credentials', () => {
  const dir = fixture(example)
  const before = Math.floor(Date.now()/1000) + 600
  const result = hostIce(origin, dir)
  const after = Math.floor(Date.now()/1000) + 600
  assert.equal(result.relay,'configured')
  assert.equal(result.iceServers.length,2)
  assert.deepEqual(result.iceServers[0],stun[0])
  const turn = result.iceServers[1]
  assert.deepEqual(turn.urls, example.urls)
  assert.match(turn.username!,/^\d+:[a-f0-9]{32}$/)
  const expiry = Number(turn.username!.split(':')[0])
  assert.ok(expiry >= before && expiry <= after)
  const expected = createHmac('sha1',example.secret).update(turn.username!).digest('base64')
  assert.equal(turn.credential, expected)
  assert.notEqual(hostIce(origin,dir).iceServers[1].username, turn.username)
  assert.ok(!JSON.stringify(result).includes(example.secret))
  const status = getRelayStatus(origin,dir)
  assert.deepEqual(Object.keys(status).sort(),['notice','relay'])
  assert.equal(status.relay,'configured')
  assert.ok(!JSON.stringify(status).includes(example.secret))
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'turn.json'),'utf8')),example)
})
test('invalid/oversized configuration and unsupported servers fall back without exposing parser input', () => {
  const bad:unknown[] = [
    '{broken'+example.secret,' '.repeat(8193),null,{...example,secret:'bad'},
    {...example,ttlSeconds:0},{...example,ttlSeconds:3601},{...example,ttlSeconds:600.5},
    {...example,urls:[]},{...example,urls:Array(5).fill('turn:host:123')},{...example,ttl:12},
    ...['stun:relay:3478','turn:me@host:3478','turn:relay:0','turn:relay:65536','turn:host/path:1',
      'turns:relay:5349?transport=udp','turn:relay:3478#x','turn:1.2.3.999:4','turn:relay:3478?transport=udp&x=1',
      'turn:relay:3478\n','turn:relay:3478?transport=ftp'].map(url=>({...example,urls:[url]}))
  ]
  for (const config of bad) {
    const dir=fixture(config)
    const result=hostIce(origin,dir)
    assert.equal(result.relay,'invalid')
    assert.deepEqual(result.iceServers,stun)
    assert.ok(!JSON.stringify(result).includes(example.secret))
    assert.equal(getRelayStatus(origin,dir).relay,'invalid')
  }
})
test('bracketed IPv6 and explicit TURN TCP are accepted without altering public STUN', () => {
  const dir=fixture({...example,urls:['turn:[2001:db8::1]:3478?transport=tcp','turns:relay.example.invalid:443']})
  assert.equal(hostIce(origin,dir).relay,'configured')
  assert.deepEqual(getIceServers(origin),stun)
})