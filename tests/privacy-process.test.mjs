// Native watchdog checks use the real process and IPC, never a visible
// curtain, a registered hotkey, physical input or a desktop capture.
import {spawn,spawnSync} from 'node:child_process'
import {resolve} from 'node:path'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
const helper=resolve('dist/privacy-screen.exe')

async function armed(){
  const proc=spawn(helper,['--test-pipe'],{windowsHide:true,stdio:'pipe',timeout:12000})
  const quit=once(proc,'exit')
  const ready=once(proc.stdout,'data',{signal:AbortSignal.timeout(3800)})
  proc.stdin.on('error',()=>{})
  proc.stdin.write('P')
  const [message]=await ready
  assert.equal(String(message),'ON\n')
  return {proc,quit}
}
test('every monitor accepts a hidden opaque curtain with capture exclusion',()=>{
  // Same drawing, DPI, bounds and exclusion checks as a live session;
  // never register a hotkey, show a window or read any desktop pixels.
  const r=spawnSync(helper,['--check-window'],{windowsHide:true,timeout:4000})
  assert.equal(r.status,0,'blackout preflight failed, native status: '+r.status)
  assert.equal(r.stdout.length,0)
})
test('curtain refuses absent permission and malformed heartbeat',()=>{
  for(const args of [[],['--unknown'],['--test-pipe']]){
    const r=spawnSync(helper,args,{input:'X',windowsHide:true,timeout:2500})
    assert.equal(r.status,21)
    assert.equal(r.stdout.length,0)
  }
})
test('a clean close, and loss of the parent pipe, both terminate the helper',async()=>{
  for(const command of ['Q','']){
    const {proc,quit}=await armed()
    const start=performance.now()
    proc.stdin.end(command)
    assert.deepEqual(await quit,[0,null])
    assert.ok(performance.now()-start<1500)
  }
})
test('a frozen viewer with an open pipe cannot keep the screen covered',async()=>{
  const {proc,quit}=await armed()
  await delay(200)
  const start=performance.now()
  proc.stdin.write('P')
  const result=await quit
  assert.deepEqual(result,[24,null])
  const elapsed=performance.now()-start
  assert.ok(elapsed>=6000&&elapsed<9000,'unexpected watchdog: '+elapsed)
})