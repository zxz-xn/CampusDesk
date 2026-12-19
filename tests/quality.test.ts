import test from 'node:test'
import assert from 'node:assert/strict'
import {captureLimits,initialProfile,isProfile,profiles,QUALITY_SCHEMA,senderLimits,type Profile} from '../apps/windows-host/policy'
import {DesktopPicture,tune} from '../apps/windows-host/desktop-picture'

test('upgrade an old quality default once; respect low-data and all explicit v2 preferences',()=>{
  for(const old of ['balanced','sharp',undefined])assert.equal(initialProfile(old,undefined),'native')
  assert.equal(initialProfile('smooth',undefined),'smooth')
  for(const p of Object.keys(profiles))assert.equal(initialProfile(p,QUALITY_SCHEMA),p)
  for(const invalid of [true,null,1,'toString','__proto__',{},'960p']){
    assert.equal(isProfile(invalid),false)
    assert.equal(initialProfile(invalid,QUALITY_SCHEMA),'native')
  }
})
test('16:10 is no longer bounded by 1080 or 1440 rows; portrait swaps the box',()=>{
  assert.deepEqual(captureLimits('native'),{maxWidth:2560,maxHeight:1600,maxFrameRate:60})
  assert.deepEqual(captureLimits('native',true),{maxWidth:1600,maxHeight:2560,maxFrameRate:60})
  assert.deepEqual(captureLimits('reading'),{maxWidth:2560,maxHeight:1600,maxFrameRate:30})
  for(const name of ['native','reading'] as const){
    const p=senderLimits({encodings:[{scaleResolutionDownBy:2}]} as RTCRtpSendParameters,name)!
    assert.equal(p.degradationPreference,'maintain-resolution')
    assert.equal(p.encodings[0].scaleResolutionDownBy,1)
    assert.equal(p.encodings[0].maxFramerate,name==='reading'?30:60)
    assert.equal(p.encodings[0].maxBitrate,name==='reading'?32e6:48e6)
    assert.equal('minBitrate' in p.encodings[0],false)
  }
})
function source(mode:Profile){
  const config=profiles[mode]
  const track={
    readyState:'live',contentHint:'',onended:null as null|(()=>void),
    getSettings:()=>({width:config.width,height:config.height}),
    stop(){this.readyState='ended'}
  }
  const stream={getVideoTracks:()=>[track],getTracks:()=>[track]} as unknown as MediaStream
  return {stream,track}
}
function dummy(){
  const parameters:RTCRtpSendParameters[]=[]
  const replaces:MediaStreamTrack[]=[]
  const sender={
    getParameters:()=>({encodings:[{}],transactionId:String(parameters.length)}),
    setParameters:async(p:RTCRtpSendParameters)=>{parameters.push(p)},
    replaceTrack:async(t:MediaStreamTrack)=>{replaces.push(t)}
  } as unknown as RTCRtpSender
  return {sender,parameters,replaces}
}
function waitFor<T>(){
  let next!:(value:T)=>void
  const promise=new Promise<T>(resolve=>{next=resolve})
  return {promise,next}
}
const none=()=>{}
test('sender retries only optional preferences with a new transaction and the same rate cap',async()=>{
  const {sender,parameters}=dummy()
  sender.setParameters=async p=>{parameters.push(p);if(parameters.length===1)throw Error('no preference')}
  await tune(sender,'native')
  assert.equal(parameters.length,2)
  assert.notEqual(parameters[0].transactionId,parameters[1].transactionId)
  assert.equal(parameters[1].degradationPreference,undefined)
  assert.equal(parameters[1].encodings[0].scaleResolutionDownBy,undefined)
  assert.equal(parameters[1].encodings[0].maxBitrate,48e6)
  assert.equal(parameters[1].encodings[0].maxFramerate,60)
})
test('late initial media after cancellation cannot publish, reopen or leak a track',async()=>{
  const late=waitFor<MediaStream>(),capture=source('native')
  const picture=new DesktopPicture('native',async()=>late.promise,none,()=>assert.fail('stale status'))
  const start=picture.start()
  picture.close()
  late.next(capture.stream)
  assert.equal(await start,undefined)
  assert.equal(capture.track.readyState,'ended')
  assert.equal(picture.describe(),'')
})
test('unsupported high-size constraints can fall back; a capture permission denial never retries',async()=>{
  const calls:Profile[]=[],fallback=source('balanced')
  const ok=new DesktopPicture('native',async mode=>{
    calls.push(mode)
    if(mode==='native')throw new DOMException('size','OverconstrainedError')
    return fallback.stream
  },none,none)
  await ok.start()
  assert.deepEqual(calls,['native','balanced']);assert.match(ok.describe(),/均衡/)
  ok.close()
  let count=0
  const denied=new DesktopPicture('native',async()=>{count++;throw new DOMException('permission','NotAllowedError')},none,none)
  await assert.rejects(denied.start(),{name:'NotAllowedError'})
  assert.equal(count,1)
  denied.close()
})
test('replacement rejection leaves old media active, next successful update releases it',async()=>{
  const {sender}=dummy(),first=source('native'),second=source('smooth'),third=source('reading')
  const list=[first,second,third]
  let ended=0
  const picture=new DesktopPicture('native',async()=>list.shift()!.stream,()=>ended++,none)
  await picture.start();await picture.attach(sender)
  sender.replaceTrack=async()=>{throw Error('unsupported')}
  await picture.switchTo('smooth')
  assert.match(picture.describe(),/重连/);assert.equal(first.track.readyState,'live')
  assert.equal(second.track.readyState,'ended')
  sender.replaceTrack=async()=>{}
  await picture.switchTo('reading')
  assert.equal(first.track.readyState,'ended')
  assert.equal(first.track.onended,null)
  assert.equal(third.track.readyState,'live')
  assert.doesNotMatch(picture.describe(),/重连/)
  assert.equal(ended,0)
  third.track.onended?.()
  assert.equal(ended,1)
  picture.close()
  assert.equal(third.track.readyState,'ended')
})
test('latest selection wins while a different profile is opening',async()=>{
  const {sender,replaces}=dummy(),primary=source('native'),late=source('smooth'),last=source('balanced')
  const delayed=waitFor<MediaStream>()
  const picture=new DesktopPicture('native',async mode=>mode==='native'?primary.stream:mode==='smooth'?delayed.promise:last.stream,none,none)
  await picture.start();await picture.attach(sender)
  const change=picture.switchTo('smooth')
  await picture.switchTo('balanced')
  delayed.next(late.stream)
  await change
  assert.equal(late.track.readyState,'ended')
  assert.equal(replaces.length,1)
  assert.equal(replaces[0],last.track)
  assert.equal(primary.track.readyState,'ended')
  assert.equal(last.track.readyState,'live')
  picture.close()
})
test('ending the session during replaceTrack immediately releases both tracks and prevents late retuning',async()=>{
  const {sender,parameters}=dummy(),primary=source('native'),next=source('sharp')
  const entered=waitFor<boolean>(),wait=waitFor<boolean>()
  sender.replaceTrack=async()=>{entered.next(true);await wait.promise}
  const picture=new DesktopPicture('native',async mode=>mode==='native'?primary.stream:next.stream,none,none)
  await picture.start();await picture.attach(sender)
  const change=picture.switchTo('sharp')
  await entered.promise
  picture.close()
  assert.equal(primary.track.readyState,'ended');assert.equal(next.track.readyState,'ended')
  wait.next(true);await change
  assert.equal(parameters.length,1)
  assert.equal(picture.describe(),'')
})
test('a selection changed during initial negotiation is applied to the same sender',async()=>{
  const {sender,parameters,replaces}=dummy(),primary=source('native'),next=source('reading')
  const picture=new DesktopPicture('native',async mode=>mode==='native'?primary.stream:next.stream,none,none)
  await picture.start()
  await picture.switchTo('reading')
  await picture.attach(sender)
  assert.equal(replaces.length,1)
  assert.equal(parameters.at(-1)?.encodings[0].maxFramerate,30)
  assert.equal(primary.track.readyState,'ended')
  picture.close()
})