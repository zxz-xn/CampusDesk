// Local interactive release only; never run deployment from builds or tests.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync, existsSync, readFileSync, renameSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { configure, checkNetwork } from './deploy-network.mjs';
import { verifyPublic, resultText } from './verify-web.mjs';
import { createServer } from 'node:net';
import {initialized,worker,isWorker} from './cloud-target.mjs';
import { createInterface } from 'node:readline/promises';

function run(exe, args, env) {
  const child = spawnSync(exe, args, { env, stdio: 'inherit', windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(args[1] + ' 未完成，请检查上方输出。');
}

async function confirm(text, answer) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(text)).trim() === answer; }
  finally { rl.close(); }
}

async function main() {
  const pages=process.argv.includes('--pages');
  const updateWeb=process.argv.includes('--update-web');
  if(updateWeb && !pages)throw Error('请从「更新iPad网页版.bat」启动。');
  const checkOnly=process.argv.includes('--check-network');
  if (!checkOnly && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error('只允许手动在交互式终端部署。');
  const root = realpathSync('.');
  const tools = join(root, '.tools');
  if (process.platform !== 'win32' || !/^[DE]:\\/i.test(root) ||
      process.env.CD_TOOLS?.toLowerCase() !== tools.toLowerCase() ||
      !/^[DE]:\\/i.test(realpathSync(join(tools, 'tmp')))) {
    throw new Error('请从 D 或 E 盘的「部署连接服务.bat」启动。');
  }

  const route=configure(process.env);
  const alt=pages?await import('./pages-release.mjs'):null;
  console.log(updateWeb?'CampusDesk · 原址更新 iPad 网页':pages?'CampusDesk · iPad 备用入口':'CampusDesk · 连接服务  /  网络修复版 02');
  if(checkOnly){await checkNetwork(route);console.log('预检结束，未登录、未发布。');return}
  if(!initialized)throw Error('请先在项目目录运行 npm run init:cloud。');
  const target=updateWeb?alt.activePages(root):'';
  if(alt){
    const saved=alt.savedPages(root);
    if(updateWeb)console.log('只更新已启用的入口：'+target+'。不更换地址、不重新绑定。');
    if(saved && !updateWeb && !await confirm('已发布备用入口。直接回车显示检测码；仅更新网页时输入 UPDATE：','UPDATE')){
      await alt.offerPages(root,saved,confirm);
      return;
    }
    console.log('用之前的 Cloudflare 账号登录即可，不用买域名。不会更改原 Worker。');
  }
  console.log('仅此窗口有效。请关闭旧的授权标签，勿分享代码、链接或密码。');
  console.log('仅上传网页与连接服务代码及绑定配置；不上传 Windows 程序、密钥或桌面画面。');
  if (!await confirm('输入 LOGIN 开始，直接回车取消：', 'LOGIN')) return console.log('已取消。');

  await checkNetwork(route);
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd run build -- --quick'], process.env);
  // Use a private CLI profile so this operation cannot use or revoke another project's login.
  const auth = mkdtempSync(join(tools, 'tmp', 'wrangler-session-'));
  const env = { ...route.env, HOME: auth, USERPROFILE: auth, XDG_CONFIG_HOME: auth,
    APPDATA: join(auth, 'Roaming'), LOCALAPPDATA: join(auth, 'Local') };
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL',
    'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN_FILE', 'CLOUDFLARE_API_KEY_FILE',
    'CF_API_TOKEN', 'CF_API_KEY', 'CF_EMAIL', 'CF_ACCOUNT_ID', 'WRANGLER_PROFILE']) delete env[key];

  const wrangler = (...args) => run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], env);
  console.log('\n[1/2] 将打开一个授权页。请在 5 分钟内核对本窗口的代码，匹配后点 Continue 并确认。');
  console.log('如果已有账号请直接登录。不要把一次性授权码发给任何人。');
  try { wrangler('login', '--device', '--browser'); }
  catch {
    // Only check this process's fresh CLI profile; don't print account/session details.
    const p=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','whoami','--json'],
      {env,encoding:'utf8',windowsHide:true,timeout:15000});
    let signedIn=false;
    try { signedIn=p.status===0 && JSON.parse(p.stdout).loggedIn===true; } catch {}
    if(!signedIn)throw new Error('未确认登录成功，未发布。旧授权页请关闭。不要重复开多个窗口。');
  }
  let candidate='';
  try {
    if(alt){
      candidate=await alt.publishPages(root,auth,env,confirm,target);
    } else {
    console.log('[2/2] 已登录。确认目标账号。将公开部署 '+worker+'；该账号下同名 Worker 会被更新。');
    console.log('只使用网页与信令服务，请在控制台核对免费额度；不配置 TURN 或收费套餐。');
    if (!await confirm('输入 DEPLOY 才发布，直接回车取消：', 'DEPLOY')) return console.log('未发布。');
    const output = join(auth, 'publish.jsonl');
    env.WRANGLER_OUTPUT_FILE_PATH = output;
    try { wrangler('deploy', '--config', 'wrangler.jsonc', '--name', worker); }
    catch {
      if(!await confirm('发布未确认。要在当前登录下再发布一次，请输入 RETRY；否则回车退出：','RETRY')) throw Error('未确认发布，请查看控制台。');
      wrangler('deploy','--config','wrangler.jsonc');
    }
    if (existsSync(output)) {
      const record=readFileSync(output,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)).findLast(x=>x.type==='deploy');
      const origin=record?.targets?.find(isWorker);
      if (origin) {
        for (const folder of ['dist', 'dist/host', 'dist/CampusDesk/resources/app']) {
          if (!existsSync(folder)) continue;
          const path=join(root,folder,'service.json');
          if (existsSync(path)) {
            mkdirSync(join(tools,'backups'),{recursive:true});
            copyFileSync(path,join(tools,'backups','service-'+folder.replaceAll('/','-')+'-'+Date.now()+'.json'));
          }
          const tmp=path+'.'+process.pid+'.tmp';
          writeFileSync(tmp, JSON.stringify({origin:new URL(origin).origin})+'\n',{flag:'wx'});
          renameSync(tmp,path);
        }
        console.log('服务地址已写入 dist/service.json，首次启动会自动填充。');
      }
    }
    console.log('复制上方部署结果中的 HTTPS 根地址，不带路径、查询参数或配对片段。');
    console.log('先在 iPad Safari 打开该地址，确认能加载。再在宿主端「连接服务」粘贴同一地址。');
    console.log('点击「允许远程」→「生成配对码」，用 iPad 扫码并核对数字。请保持该域名不变。');
    }
  } finally {
    try { wrangler('logout'); }
    catch {
      console.error('临时登录未能正常注销。请在 Cloudflare 账号中撤销本次 CLI 授权。配置位置：', auth);
      process.exitCode = 1;
    }
  }
  if(alt && candidate){
    if(updateWeb){
      console.log('同一入口已发布，正在比对公开文件。登录会话与日常远程无关。');
      console.log(resultText(await verifyPublic(root,route).catch(()=>'unconfirmed')));
      console.log('iPad 首页：'+candidate+'，已有绑定请直接使用原入口。');
      console.log('更新已有设备时请忽略临时预览网址。在原入口主页联网等待，彻底关闭再打开；显示「随连版 1.0」后连接桌面。');
      console.log('改用主屏幕时，先从新图标打开。若未显示电脑，在 Windows 点「更换入口」，用新窗口的「扫码绑定」核对一次。');
      console.log('平时点 iPad 顶部「断开连接」，不要点 Windows 的「解除绑定」。');
    }
    else await alt.offerPages(root,candidate,confirm);
  }
}
// An OS-owned local pipe is released automatically when the deployment window closes.
const guard=createServer(s=>s.destroy());
guard.on('error',e=>{
  console.error(e.code==='EADDRINUSE'?'已有部署窗口。请回原窗口继续，不要重复登录。':'无法建立本机部署锁：'+e.code);
  process.exitCode=1;
});
guard.listen('\\\\.\\pipe\\CampusDesk-'+worker+'-publish',()=>{
  main().catch(err=>{ console.error(err.message);process.exitCode=1 }).finally(()=>guard.close());
});