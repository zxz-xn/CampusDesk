import test from 'node:test'
import assert from 'node:assert/strict'
import {encodeStatus,decodeStatus,isPolicy,qualityLabels,shadeHint,viewRequest,viewStatus,type ViewStatus} from '../packages/protocol/session'
import {profiles} from '../apps/windows-host/policy'
import {inputLine} from '../packages/protocol'
import {chord,WakeKeeper,pointerState,pointerMode} from '../apps/ipad-web/session-tools'
import {fitFrame} from '../apps/windows-host/gpu-desktop'

const status:ViewStatus={t:'desk',v:1,native:true,policy:'manual',cursor:false,shade:'off',issue:'none',
  quality:'reading',switching:false}

test('video options cannot grant permission, impersonate input or request a different screen',()=>{
  for(const op of ['privacy','cursor'])for(const value of [true,false]){
    assert.ok(viewRequest({t:'view',op,value}))
    assert.equal(inputLine({t:'view',op,value}),null)
  }
  for(const value of Object.keys(profiles))assert.ok(viewRequest({t:'view',op:'quality',value}))
  assert.deepEqual(Object.keys(qualityLabels).sort(),Object.keys(profiles).sort())
  for(const event of [
    {op:'policy',value:'auto'},{op:'cursor',value:1},{op:'quality',value:'__proto__'},
    {op:'privacy',value:'true'},{op:'privacy',value:true,path:'new.exe'},
    {op:'quality',value:'constructor'},{op:'source',value:2},{op:'stop'},
    {op:'key',value:'KeyD'},{op:'quality',value:'premium'}
  ])assert.equal(viewRequest({t:'view',...event}),false)
  for(const item of [null,undefined,[],{},'auto','off',0])assert.equal(viewRequest(item),false)
  assert.ok(isPolicy('auto')&&isPolicy('manual')&&isPolicy('off')&&!isPolicy(true))
})
test('new control states fit within v1 framing, reject broken enums and signal real status',()=>{
  assert.ok(viewStatus(status))
  assert.match(shadeHint(status),/可见/)
  assert.match(shadeHint({...status,shade:'starting'}),/正在开启/)
  assert.match(shadeHint({...status,shade:'on'}),/已开/)
  assert.match(shadeHint({...status,native:false}),/不支持/)
  assert.match(shadeHint({...status,issue:'hotkey'}),/快捷键/)
  for(const change of [{v:2},{native:'yes'},{issue:'unknown'},{quality:'high'},{shade:'black'},{cursor:123},{policy:'always'}])
    assert.equal(viewStatus({...status,...change}),false)
  assert.ok(JSON.stringify({...status,issue:'unavailable',shade:'starting',quality:'balanced'}).length<=256)
})
test('preserve native 16:10 and portrait pixel count, never upscale a small source',()=>{
  assert.deepEqual(fitFrame(2560,1600,'native'),{width:2560,height:1600})
  assert.deepEqual(fitFrame(1600,2560,'native'),{width:1600,height:2560})
  assert.deepEqual(fitFrame(2560,1600,'smooth'),{width:1152,height:720})
  assert.deepEqual(fitFrame(2560,1600,'balanced'),{width:1728,height:1080})
  assert.deepEqual(fitFrame(3840,2160,'native'),{width:2560,height:1440})
  assert.deepEqual(fitFrame(1331,801,'reading'),{width:1330,height:800})
})
test('each iPad shortcut is bounded to known keys and releases in reverse order',()=>{
  for(const name of ['swap','copy','desktop','paste','undo','escape']){
    const ready=chord(name)
    const keys:string[]=[]
    for(const event of ready){
      assert.match(inputLine(event)!,/^key /)
      if(event.down)keys.push(event.code)
      else assert.equal(keys.pop(),event.code)
    }
    assert.equal(keys.length,0)
    assert.ok(ready.length===4||ready.length===2)
  }
  for(const v of ['run','constructor','__proto__',''])assert.deepEqual(chord(v),[])
})

class Wake extends EventTarget {
  released=false
  async release(){this.released=true;this.dispatchEvent(new Event('release'))}
}
test('a wake lock requested before disconnect is released if it arrives late',async()=>{
  let resolve!:(t:WakeLockSentinel)=>void,on=false
  const keeper=new WakeKeeper(()=>new Promise(r=>{resolve=r}),value=>{on=value})
  const token=new Wake()
  const starting=keeper.start()
  keeper.stop()
  resolve(token as unknown as WakeLockSentinel)
  await starting
  assert.equal(token.released,true)
  assert.equal(on,false)
})
test('a system wake-lock release updates the switch; denials are nonfatal',async()=>{
  const token=new Wake()
  const labels:boolean[]=[]
  const keeper=new WakeKeeper(async()=>token as unknown as WakeLockSentinel,b=>labels.push(b))
  await keeper.start()
  assert.equal(labels.at(-1),true)
  await token.release()
  assert.equal(labels.at(-1),false)
  const denied=new WakeKeeper(async()=>{throw Error()},b=>labels.push(b))
  await denied.start()
  assert.equal(labels.at(-1),false)
})
test('hide local cursor only on a reported Windows pointer, never on stale or missing status',()=>{
  assert.equal(pointerMode(undefined),'computer')
  assert.equal(pointerMode('bad-value'),'computer')
  assert.equal(pointerState('computer').hideLocal,false)
  assert.deepEqual(pointerState('computer',status),{hideLocal:false,includeCursor:true,pending:true})
  const confirmed={...status,cursor:true}
  assert.deepEqual(pointerState('computer',confirmed),{hideLocal:true,includeCursor:true,pending:false})
  assert.equal(pointerState('both',confirmed).hideLocal,false)
  assert.deepEqual(pointerState('ipad',confirmed),{hideLocal:false,includeCursor:false,pending:true})
  assert.equal(pointerState('computer',{...status,native:false}).pending,false)
})
test('v1.0 viewers still receive OFF on new curtain faults; v1.1 also reports the specific reason',()=>{
  for(const issue of ['paint','exclude','cover'] as const){
    const msg=encodeStatus({...status,issue})
    const v1=JSON.parse(msg)
    assert.ok(msg.length<=256&&viewStatus(v1))
    assert.equal(v1.shade,'off')
    assert.equal(v1.issue,'unavailable')
    assert.equal(decodeStatus(v1).issue,issue)
    assert.match(shadeHint(decodeStatus(v1)),/可见/)
    assert.equal(decodeStatus(Object.assign(v1,{detail:'unknown'})).issue,'unavailable')
  }
})
