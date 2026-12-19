// Local, non-secret deployment identity. Never send users to a shared service.
import {randomBytes} from 'node:crypto'
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../',import.meta.url))
const dir=resolve(root,'.tools')
const file=resolve(dir,'cloud-id')
const isCli=process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)
if(isCli){
  if(process.platform!=='win32'||!/^[DE]:\\/i.test(root))throw Error('Use D: or E:')
  mkdirSync(dir,{recursive:true})
  if(!existsSync(file))writeFileSync(file,randomBytes(7).toString('hex')+'\n',{flag:'wx'})
}
const id=existsSync(file)?readFileSync(file,'utf8').trim():''
if(id&&!/^[a-f0-9]{14}$/.test(id))throw Error('Invalid local cloud-id')
export const initialized=!!id
export const worker='campusdesk-'+(id||'example')
export const project=worker+'-ipad'
export function isWorker(url){
  if(typeof url!=='string'||!url.startsWith('https://'+worker+'.'))return false
  return /^[a-z0-9-]+\.workers\.dev\/?$/.test(url.slice(worker.length+9))
}
if(isCli)console.log('Worker: '+worker+'\nPages: '+project+'\n仅生成或读取本地编号。请保留 .tools/cloud-id，不会登录或发布。')
