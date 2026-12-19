import QRCode from 'qrcode'
import {activePages} from './pages-release.mjs'
import {mkdir,copyFile,writeFile,rename} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {realpathSync} from 'node:fs'
const root=realpathSync('.')
if(!/^[DE]:\\/i.test(root))throw Error('D: or E: only')
const origin=activePages(root)
const home=new URL('/',origin).href
if(home!==origin+'/')throw Error('Expected root only')
const dest='dist/previews/ipad-home.png',tmp=dest+'.'+randomUUID()+'.tmp'
await mkdir('dist/previews',{recursive:true})
await mkdir('.tools/backups',{recursive:true})
if(existsSync(dest))await copyFile(dest,'.tools/backups/ipad-home.'+randomUUID()+'.png.bak')
await writeFile(tmp,await QRCode.toBuffer(home,{width:480,margin:4,errorCorrectionLevel:'M'}),{flag:'wx'})
await rename(tmp,dest)
console.log('Public homepage only; no invitation or room: '+dest)