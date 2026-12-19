import assert from 'node:assert/strict'
import test from 'node:test'
import { Attempts } from '../apps/windows-host/attempts'
import { canStandby, captureLimits, isProfile, senderLimits } from '../apps/windows-host/policy'
import { describePath, streamReport } from '../packages/protocol/metrics'

test('login readiness always requires explicit opt-in, bound production session and unlocked Windows',()=>{
  const ok={automatic:true,bound:true,endpoint:'https://desktop.invalid',locked:false,suspended:false,packaged:true}
  assert.equal(canStandby(ok),true)
  for(const no of [{automatic:false},{bound:false},{endpoint:'http://127.0.0.1:8787'},{locked:true},{suspended:true},{packaged:false}]){
    assert.equal(canStandby({...ok,...no}),false)
  }
})
test('pending and existing clients coexist until proof; stale and expired offers fail',async()=>{
  let now=1000
  const q=new Attempts(()=>now)
  const good=q.issue('new','paired','A')
  q.issue('old','paired','B')
  assert.equal(await q.authenticate('old','B',async()=>false),undefined)
  assert.equal(q.get('new','A'),good)
  assert.equal(await q.authenticate('new','A',async()=>true),good)
  assert.equal(await q.authenticate('new','A',async()=>true),undefined)
  q.issue('new','paired','old')
  now+=26000
  assert.equal(await q.authenticate('new','old',async()=>true),undefined)
})
test('revocation, transport close or a new attempt during an async proof cannot resurrect a session',async()=>{
  for(const operation of ['clear','replace','gone']){
    const q=new Attempts()
    q.issue('one','paired','id')
    const pending=q.authenticate('one','id',async()=>true)
    if(operation==='clear')q.clear()
    if(operation==='gone')q.cancel('one')
    if(operation==='replace')q.issue('one','paired','other')
    assert.equal(await pending,undefined)
  }
})
test('profile is bounded, with no forced 60 fps minimum on a static display',()=>{
  assert.equal(isProfile('constructor'),false)
  assert.equal(isProfile('sharp'),true)
  assert.deepEqual(captureLimits('sharp'),{maxWidth:2560,maxHeight:1440,maxFrameRate:60})
  const settings=senderLimits({encodings:[{}]} as RTCRtpSendParameters,'balanced')
  assert.equal(settings?.encodings[0].maxBitrate,14000000)
  assert.equal(settings?.encodings[0].maxFramerate,60)
  assert.equal(senderLimits({encodings:[]} as unknown as RTCRtpSendParameters,'smooth'),undefined)
})
test('report selected route, not a nominated but unused relay; metrics are interval deltas', async()=>{
  const data:any=new Map()
  data.set('transport',{type:'transport',selectedCandidatePairId:'path'})
  data.set('unused',{type:'candidate-pair',nominated:true,state:'succeeded',localCandidateId:'relay'})
  data.set('path',{type:'candidate-pair',localCandidateId:'a',remoteCandidateId:'b',currentRoundTripTime:0.022})
  data.set('relay',{candidateType:'relay'})
  data.set('a',{candidateType:'srflx',protocol:'udp'});data.set('b',{candidateType:'host'})
  assert.equal(describePath(data),'直连 · UDP · RTT 22 ms')
  data.get('b').candidateType='relay'
  assert.equal(describePath(data),'中继 · UDP · RTT 22 ms')
  const v={type:'inbound-rtp',kind:'video',timestamp:2000,bytesReceived:2000,framesDecoded:25,jitterBufferDelay:3,jitterBufferEmittedCount:25,totalDecodeTime:1}
  data.set('video',v)
  const pc={getStats:async()=>data} as unknown as RTCPeerConnection
  assert.doesNotMatch((await streamReport(pc)).numbers,/Mbps/)
  Object.assign(v,{timestamp:3000,bytesReceived:1002000,framesDecoded:75,jitterBufferDelay:4,jitterBufferEmittedCount:75,totalDecodeTime:1.1})
  const {numbers}=await streamReport(pc)
  assert.match(numbers,/8\.0 Mbps/);assert.match(numbers,/缓冲 20 ms/);assert.match(numbers,/解码 2\.0 ms/)
  data.clear();assert.match(describePath(data),/链路未知.*RTT 未知/)
})