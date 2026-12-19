import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, copyFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { project, stagePages } from './pages.mjs';

import { isWorker } from './cloud-target.mjs';
const pageHost=new RegExp('^'+project+'(?:-[a-z0-9]{1,16})?\\.pages\\.dev$');
export function checkedRoot(raw) {
  const url=new URL(raw);
  if(url.protocol!=='https:' || raw!==url.origin || !pageHost.test(url.host)) throw Error('非本项目的 Pages 正式入口。');
  return url.origin;
}
export function productionRoot(record) {
  if(record?.type!=='pages-deploy-detailed'||record.environment!=='production'||record.pages_project!==project||record.production_branch!=='main')
    throw Error('未确认正式发布，请检查项目和生产分支。');
  const url=new URL(record.url);
  if(url.protocol!=='https:' || url.pathname!=='/' || url.username || url.password || url.port || url.search || url.hash)
    throw Error('发布结果地址无效。');
  const host=url.hostname.replace(/^[a-f0-9]{6,64}\./,'');
  return checkedRoot('https://'+host);
}
function put(root,path,data) {
  mkdirSync(dirname(path),{recursive:true});
  if(existsSync(path)) {
    const backup=join(root,'.tools','backups',basename(path)+'.'+randomUUID()+'.bak');
    mkdirSync(dirname(backup),{recursive:true}); copyFileSync(path,backup);
    console.log('旧版备份：'+backup);
  }
  const tmp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,data,{flag:'wx'}); renameSync(tmp,path);
}
export function savedPages(root) {
  const file=join(root,'dist','pages-candidate.json');
  if(!existsSync(file))return '';
  return checkedRoot(JSON.parse(readFileSync(file,'utf8')).origin);
}
export function activePages(root) {
  const expected=savedPages(root);
  if(!expected)throw Error('没有之前的 Pages 发布记录，不会新建站点。');
  for(const dir of ['dist','dist/host','dist/CampusDesk/resources/app']){
    const file=join(root,dir,'service.json');
    if(!existsSync(file)||JSON.parse(readFileSync(file,'utf8')).origin!==expected)
      throw Error('本机默认服务与发布记录不一致。为避免丢失原站绑定，已停止。');
  }
  return expected;
}
export function checkUpdateProject(existing,expected) {
  const host=new URL(checkedRoot(expected)).hostname;
  if(existing?.['Project Name']!==project || existing['Git Provider']!=='No' ||
     typeof existing['Project Domains']!=='string' ||
     !existing['Project Domains'].split(',').some(d=>d.trim()===host))
    throw Error('未找到原来的 Pages 项目与域名，请核对账号。不会创建新项目或修改入口。');
}
export async function publishPages(root,auth,env,confirm,expected='') {
  const cwd=join(auth,'release');
  await stagePages(root,cwd);
  const cli=join(root,'node_modules','wrangler','bin','wrangler.js');
  const output=join(auth,'pages-result.jsonl');
  const run=(args,quiet=false)=>{
    const p=spawnSync(process.execPath,[cli,'pages',...args],{
      cwd,env:{...env,WRANGLER_OUTPUT_FILE_PATH:output},
      stdio:quiet?['ignore','pipe','pipe']:'inherit',encoding:'utf8',windowsHide:true,timeout:quiet?30000:180000
    });
    if(p.error||p.status!==0)throw Error('Pages '+args[0]+' 操作未完成，未修改宿主地址。');
    return p.stdout;
  };
  // Restrict all mutations to the named project in the account the user selected.
  const items=JSON.parse(run(['project','list','--json'],true));
  if(!Array.isArray(items)||items.some(x=>typeof x['Project Name']!=='string'))throw Error('无法确认 Pages 项目，已停止。');
  const existing=items.find(x=>x['Project Name']===project);
  if(expected)checkUpdateProject(existing,expected);
  if(existing && existing['Git Provider']!=='No') throw Error('已有同名 Git 项目，不会覆盖。');
  console.log('[2/2] '+(existing?'更新':'创建')+'同账号下的备用 Pages 项目：'+project);
  console.log('仅发布网页和同源连接入口，复用原有房间服务。不会删除原 Worker、开通付费套餐或共享桌面。');
  if(!await confirm('确认这是你的项目后输入 DEPLOY 并回车；直接回车取消：','DEPLOY'))return '';
  if(!existing)run(['project','create',project,'--production-branch','main','--force']);
  run(['deploy','public','--project-name',project,'--branch','main','--commit-dirty=true','--commit-message','CampusDesk iPad entry','--force']);
  if(!existsSync(output))throw Error('未收到发布记录，宿主仍使用原入口。');
  const record=readFileSync(output,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)).findLast(x=>x.type==='pages-deploy-detailed');
  const origin=productionRoot(record);
  if(expected){
    if(expected!==origin)throw Error('发布结果不是预期的原入口，请在控制台核对。未变更本机地址。');
    return origin;
  }
  put(root,join(root,'dist','pages-candidate.json'),JSON.stringify({origin})+'\n');
  return origin;
}

// The test QR is independent of pairing, and contains neither keys nor room ids.
export async function offerPages(root,origin,confirm,show=true) {
  checkedRoot(origin);
  const url=origin+'/#check';
  const png=join(root,'dist','previews','ipad-pages-check.png');
  put(root,png,await QRCode.toBuffer(url,{width:480,margin:4,errorCorrectionLevel:'M'}));
  console.log('\n请用 iPad 相机扫新打开的二维码，在 Safari 中打开。只测网络，不会绑定或查看电脑。');
  console.log('如图片未弹出，请手动打开：'+png);
  console.log('检测地址：'+url);
  if(show)spawnSync(join(process.env.SystemRoot,'explorer.exe'),[png],{windowsHide:true,timeout:5000,stdio:'ignore'});
  console.log('新站可能需要等待片刻。即使关掉窗口，下次运行也能复测，不必重新登录。');
  if(!await confirm('只有 iPad 显示「网页和配对服务已连通」才输入 Y 并回车；否则直接回车：','Y')){
    console.log('未切换。原服务和绑定保持不变。');return false;
  }
  const targets=['dist','dist/host','dist/CampusDesk/resources/app'].map(d=>join(root,d,'service.json'));
  const preset=existsSync(targets[0])?JSON.parse(readFileSync(targets[0],'utf8')):{};
  const original=preset.origin===origin?preset.previousOrigin:preset.origin;
  if(!isWorker(original))throw Error('请先完成本项目 Worker 部署。');
  for(const path of targets){
    if(!existsSync(path)||![original,origin].includes(JSON.parse(readFileSync(path,'utf8')).origin))
      throw Error('当前存在其他配置或缺少宿主文件，未覆盖。请手动填写此 HTTPS 根地址：'+origin);
  }
  const config=JSON.stringify({origin,previousOrigin:original})+'\n';
  for(const path of targets)put(root,path,config);
  console.log('已为未绑定的宿主设置新入口：'+origin);
  console.log('请完整退出旧宿主，双击「启动宿主端.bat」，核对地址后选择「允许远程」→「生成配对码」。');
  console.log('换成这个新配对码扫码，核对两端数字，再在电脑上确认。已绑定设备不会自动换站。');
  return true;
}