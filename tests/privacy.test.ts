import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import type {ChildProcessWithoutNullStreams} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {PrivacyScreen} from '../apps/windows-host/privacy'
import type {ShadePolicy} from '../packages/protocol/session'

// Real process tests are separate. A fake pipe lets us order Q, ON, late P,
// process exit and disconnection exactly. No window or system hotkey.
class Pipe extends EventEmitter{
  stdin=new PassThrough()
  stdout=new PassThrough()
  stderr=new PassThrough()
  sent=''
  exitCode:number|null=null
  constructor(){super();this.stdin.on('data',data=>{this.sent+=String(data)})}
  ack(){this.stdout.write('ON\n')}
  exit(code=0){this.exitCode=code;this.emit('exit',code)}
  kill(){this.exit();return true}
}
function fixture(policy:ShadePolicy='auto'){
  const children:Pipe[]=[],log:string[]=[]
  let now=1,localBreaks=0
  const p=new PrivacyScreen(policy,true,()=>log.push(p.snapshot().shade),()=>{localBreaks++;p.close()},
    ()=>now,dry=>{
      assert.equal(dry,true)
      const child=new Pipe()
      children.push(child)
      return child as unknown as ChildProcessWithoutNullStreams
    })
  return {p,children,log,advance:(dt=1000)=>{now+=dt},breaks:()=>localBreaks}
}
test('off grants nothing; auto requires first frame AND a positive heartbeat, not a timer',()=>{
  const locked=fixture('off')
  locked.p.ready();locked.p.pulse(1);locked.p.set(true)
  assert.equal(locked.children.length,0)
  const {p,children,log}=fixture()
  p.pulse(0);p.pulse(NaN);p.set(true);p.ready()
  assert.equal(children.length,0)
  p.pulse(1)
  assert.equal(p.snapshot().shade,'starting')
  const first=children[0]
  first.ack();p.pulse(1);p.pulse(0);p.pulse(2)
  assert.equal(first.sent,'PP')
  p.set(false);p.set(false);first.exit();p.pulse(3);p.pulse(4)
  assert.equal(first.sent,'PPQ')
  assert.deepEqual(log,['starting','on','stopping','off'])
  assert.equal(children.length,1)
  p.close()
})
test('route loss restores now; fresh pulse before or after helper exit may re-arm auto',()=>{
  for(const early of [true,false]){
    const {p,children,advance}=fixture()
    p.ready();p.pulse(1);children[0].ack();advance()
    p.lost();p.pulse(1)
    assert.equal(children[0].sent,'PQ')
    if(early)p.pulse(2)
    children[0].exit()
    if(!early){assert.equal(children.length,1);p.pulse(2)}
    assert.equal(children.length,2)
    children[1].ack()
    assert.equal(p.snapshot().shade,'on')
    p.close();children[1].exit();p.pulse(3)
    assert.equal(children.length,2)
  }
})
test('manual or locally restored screens stay visible after stale or new heartbeats',()=>{
  for(const policy of ['manual','auto'] as const){
    const {p,children,advance}=fixture(policy)
    p.ready();p.pulse(1)
    if(policy==='manual'){assert.equal(children.length,0);p.set(true)}
    children[0].ack();advance();p.lost()
    if(policy==='auto')p.set(false)
    children[0].exit();p.pulse(2);advance(5000);p.set(true)
    assert.equal(p.snapshot().issue,'link')
    assert.equal(children.length,1)
    p.close()
  }
})
test('timeout may re-arm only with a new pulse; hotkey or monitor errors never restart themselves',()=>{
  for(const [code,issue] of [[21,'unavailable'],[22,'hotkey'],[23,'display'],[24,'timeout'],
    [25,'paint'],[26,'exclude'],[27,'cover']] as const){
    const {p,children,advance}=fixture()
    p.ready();p.pulse(1);advance(7000);children[0].exit(code)
    assert.equal(p.snapshot().issue,issue)
    assert.equal(p.snapshot().shade,'off')
    p.pulse(1);assert.equal(children.length,1)
    p.pulse(2);assert.equal(children.length,code===24?2:1)
    p.close();children[1]?.exit()
  }
})
test('a local emergency release wins over a reconnect racing the old process',()=>{
  const {p,children,breaks}=fixture()
  p.ready();p.pulse(1);children[0].ack();p.lost();p.pulse(2)
  children[0].exit(20);p.pulse(3);p.set(true)
  assert.equal(breaks(),1)
  assert.equal(children.length,1)
})
test('a queued quick re-enable honors latest intent, including closure and late ACKs',async()=>{
  const {p,children,advance}=fixture()
  p.ready();p.pulse(1);p.set(false);children[0].ack()
  assert.equal(p.snapshot().shade,'stopping')
  children[0].exit();advance(750);p.set(true)
  assert.equal(p.snapshot().shade,'starting')
  assert.equal(children.length,1)
  advance(100);await wait(110)
  assert.equal(children.length,2)
  children[1].ack();p.set(false);children[1].exit()
  advance(760);p.set(true);p.close();advance(100);await wait(100)
  assert.equal(children.length,2)
})

test('slow blackout setup reserves the pipe for cancellation until all windows are acknowledged',()=>{
  for(const cancel of [true,false]){
    const {p,children,advance}=fixture()
    p.ready();p.pulse(1)
    const child=children[0]
    child.stdout.write('O')
    advance();p.pulse(2);p.pulse(3)
    assert.equal(child.sent,'P')
    assert.equal(p.snapshot().shade,'starting')
    if(cancel)p.set(false)
    child.stdout.write('N\n')
    p.pulse(4)
    assert.equal(child.sent,cancel?'PQ':'PP')
    assert.equal(p.snapshot().shade,cancel?'stopping':'on')
    p.close();child.exit()
  }
})
