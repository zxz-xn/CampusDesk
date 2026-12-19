// Read only the built programs and, on request, the pinned site's public
// assets. No activation, pairing, tray restart, deployment or desktop capture.
import {createHash} from 'node:crypto'
import {readFile,access} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {configure} from './deploy-network.mjs'
import {verifyPublic} from './verify-web.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const app=join(root,'dist/CampusDesk/resources/app')
const hash=async path=>createHash('sha256').update(await readFile(path)).digest('hex')
export async function checkPortable(location=root){
  const dir=join(location,'dist/CampusDesk/resources/app')
  const stages=['package.json','index.html','style.css','main.cjs','preload.cjs','renderer.js',
    'win-input.exe','desktop.node','privacy-screen.exe','THIRD-PARTY-NOTICES.txt']
  const missing=[]
  for(const file of stages){
    try{
      const a=await hash(join(dir,file))
      const b=await hash(join(location,'dist/host',file))
      if(a!==b)missing.push(file)
    }catch{missing.push(file)}
  }
  try{await access(join(location,'dist/CampusDesk/CampusDesk.exe'))}catch{missing.push('CampusDesk.exe')}
  const version=JSON.parse(await readFile(join(location,'package.json'),'utf8')).version
  const meta=await readFile(join(dir,'package.json'),'utf8').catch(()=>'{}')
  if(!missing.includes('package.json')&&JSON.parse(meta).version!==version)missing.push('package.json')
  return {version,missing}
}
export function webMessage(status){
  if(status==='current')return '原站已更新。iPad 沿用原图标或 Safari，确认首页显示「随连版 1.1」。'
  if(status==='different')return '原站与本机不同。请运行「更新iPad网页版.bat」。若刚发布，请稍后再查，无需反复登录。'
  return '暂时无法核实。请用 iPad 打开原入口核对「随连版 1.1」，不要删除网站数据。'
}
async function main(){
  if(!/^[DE]:\\/i.test(root)||process.platform!=='win32')throw Error('Data drive only')
  const {version,missing}=await checkPortable()
  if(missing.length){
    console.error('  便携程序与本机构建不一致：'+missing.join('、'))
    console.error('  请在电脑旁核对完整版本，暂不替换正在运行的宿主。')
    process.exitCode=1
  }else{
    console.log('  Windows 便携程序 '+version+' · 应用文件一致。')
    const probe=spawnSync(join(app,'privacy-screen.exe'),['--check-window'],{
      windowsHide:true,timeout:4000,stdio:'ignore'
    })
    const reason={21:'系统合成或 DPI 初始化失败',25:'不透明黑底绘制失败',26:'无法从采集中排除遮罩',27:'显示器范围校验失败'}
    console.log(probe.status===0?'  全部显示器的隐藏窗口黑底绘制及排除采集检查通过。仍需在电脑旁实测遮挡和恢复。':
      '  隐私屏检查未通过：'+(reason[probe.status]||'系统未确认')+'。请保持关闭。')
    if(probe.status!==0)process.exitCode=4
  }
  if(process.argv.includes('--local'))return
  console.log('\n[3/3] 原站网页 · 只核对 7 个公开文件')
  const status=await verifyPublic(root,configure(process.env)).catch(()=>'unconfirmed')
  console.log('  '+webMessage(status))
  if(status!=='current'&&!process.exitCode)process.exitCode=status==='different'?2:3
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(()=>{console.error('无法核对当前安装，请确认目录与项目文件齐全。');process.exitCode=1})
}
