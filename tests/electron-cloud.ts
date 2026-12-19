// Separate profile, no BrowserWindow, desktop capture, pairing, or input.
import { app, session } from 'electron'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { probe } from './cloud-smoke'
const dir=resolve('.tools','tmp','signal-smoke')
if(!/^[DE]:\\/i.test(dir))throw Error('Run from project on D: or E:')
mkdirSync(dir,{recursive:true})
for(const key of ['appData','userData','sessionData','temp','crashDumps','logs'] as const) app.setPath(key,dir)
app.disableHardwareAcceleration()
app.whenReady().then(async()=>{
  console.log('CampusDesk Electron network test, Node '+process.versions.node)
  await probe(url=>session.defaultSession.resolveProxy(url))
  app.exit(0)
}).catch(e=>{ console.error('FAIL',e.code||e.message); app.exit(1) })