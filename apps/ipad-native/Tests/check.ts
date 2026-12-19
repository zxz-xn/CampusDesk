// Run from repository root using the project's pinned tsx. No network or private identities.
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import { decodeInvite, hostId, inviteUrl, pairing, transcript, verify, wsUrl } from '../../../packages/protocol'

const here = join(process.cwd(), 'apps', 'ipad-native')
const read = (file: string) => readFileSync(join(here, file), 'utf8')
async function main() {
  const f = JSON.parse(read('Tests/fixture.json'))
  assert.equal(await hostId(f.host), f.room)
  assert.deepEqual(await pairing(f.host, f.client, f.token), {proof: f.proof, code:f.code})
  const message = transcript('answer',f.host,f.client,f.sid,f.sdp)
  assert.equal(Buffer.from(message).toString('base64url'),f.bytes)
  assert.ok(await verify(f.host,f.answer,message))
  assert.equal(await verify(f.host,f.answer,message+'x'),false)
  const wire=read('Sources/Wire.swift')
  const origin=wire.match(/static let origin = "(https:\/\/[a-z0-9.-]+)"/)?.[1]
  assert.ok(origin,'Wire.origin must be an HTTPS root')
  const invitation={v:1 as const,name:'宿舍电脑',pub:f.host,token:f.token}
  const url=new URL(inviteUrl(origin,invitation))
  assert.deepEqual(decodeInvite(url.hash),invitation)
  assert.equal(wsUrl(origin,f.room,'client'),'wss://'+new URL(origin).host+'/v1/ws/'+f.room+'?role=client')
  assert.ok(wire.includes(origin))
  assert.ok(wire.includes('.withoutEscapingSlashes') && wire.includes('kSecAttrAccessibleWhenUnlockedThisDeviceOnly'))
  const project=read('CampusDesk.xcodeproj/project.pbxproj')
  assert.ok(project.includes('version = 159.0.0;'))
  const sources=readdirSync(join(here,'Sources')).filter(f=>f.endsWith('.swift'))
  assert.ok(sources.length>=5)
  for (const src of sources) {
    assert.equal(project.split('path = '+src+';').length,2)
    assert.equal(/WKWebView|UIWebView/.test(read('Sources/'+src)),false)
  }
  const refs=new Set(project.match(/\b[0-9A-F]{24}\b/g))
  for(const ref of refs) assert.ok(project.includes(ref+' = {'), 'missing PBX object '+ref)
  const scheme=read('CampusDesk.xcodeproj/xcshareddata/xcschemes/CampusDesk.xcscheme')
  const id=scheme.match(/BlueprintIdentifier="([A-F0-9]{24})"/)?.[1]
  assert.ok(id && refs.has(id))
  assert.equal((project.match(/isa = PBXSourcesBuildPhase;/g)||[]).length,1)
  const buildIDs=[...project.matchAll(/([0-9A-F]{24}) = \{\s*isa = PBXBuildFile;\s*fileRef = ([0-9A-F]{24});/g)].filter(([, , id])=>id!=='CD0000000000000000000081')
  assert.equal(buildIDs.length,sources.length)
  const compiled=project.match(/isa = PBXSourcesBuildPhase;[^}]*files = \(([^)]*)\);/)?.[1] || ''
  for(const [_,build] of buildIDs)assert.ok(compiled.includes(build))
  console.log('PASS v1 SPKI / room / pairing proof / six-digit code / signed SDP / tamper rejection')
  console.log('PASS Xcode source membership, target, scheme, WebRTC pin, native-only UI. Not a Swift build.')
}
main().catch(e=>{console.error(e);process.exitCode=1})
