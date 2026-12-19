// Deployment network settings are local to this invocation, never persisted.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Agent, EnvHttpProxyAgent, fetch } from 'undici';

export function localProxy(raw) {
  // Only an enabled local Windows HTTP proxy, never PAC, credentials or a remote host.
  const match = /^(?:http:\/\/)?(127\.0\.0\.1|localhost):(\d{1,5})$/i.exec(String(raw).trim());
  return match && +match[2]>0 && +match[2]<=65535 ? 'http://'+match[1]+':'+Number(match[2]) : '';
}
function systemProxy() {
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const query=" $s=Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction SilentlyContinue; if ($s.ProxyEnable -eq 1 -and !$s.AutoConfigURL) { [Console]::Write($s.ProxyServer) }";
  const p=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
    {encoding:'utf8',windowsHide:true,timeout:6000});
  return p.status===0 ? localProxy(p.stdout) : '';
}
export function configure(source, lookup=systemProxy) {
  const env={...source,WRANGLER_HIDE_BANNER:'true'};
  const explicit=env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
  const proxy=explicit || localProxy(lookup());
  if (proxy) {
    if (!explicit) env.HTTPS_PROXY=env.HTTP_PROXY=proxy;
    const values=[...(env.no_proxy||env.NO_PROXY||'').split(','),'localhost','127.0.0.1','::1'];
    const bypass=[...new Set(values.map(x=>x.trim()).filter(Boolean))].join(',');
    if ('no_proxy' in env) env.no_proxy=bypass;
    env.NO_PROXY=bypass;
  }
  return {env,mode:explicit?'已有命令行代理':proxy?'Windows 当前本机代理':'直接连接'};
}
export async function checkNetwork({env,mode}) {
  const httpsProxy=env.https_proxy||env.HTTPS_PROXY||env.http_proxy||env.HTTP_PROXY;
  const dispatcher=httpsProxy?new EnvHttpProxyAgent({httpsProxy,httpProxy:env.http_proxy||env.HTTP_PROXY||httpsProxy,noProxy:env.no_proxy||env.NO_PROXY}):new Agent();
  console.log('连接方式：'+mode+'（仅本次部署，未改系统设置）');
  try {
    for(const [label,url] of [['登录服务','https://dash.cloudflare.com/'],['发布服务','https://api.cloudflare.com/client/v4/']]){
      let reason='';
      for(let i=0;i<2;i++){
        try{
          const t=Date.now();
          const res=await fetch(url,{method:'HEAD',dispatcher,redirect:'manual',signal:AbortSignal.timeout(9500)});
          if(res.status===407 || res.status===429 || res.status>=500) {reason='HTTP '+res.status;continue}
          // A 403/404 at a bare host is an HTTP response, not a successful login.
          console.log('  '+label+'：HTTPS 已响应 ('+(Date.now()-t)+' ms)');
          reason='';break;
        }catch(e){
          const code=e.cause?.code||e.name;
          reason=/^[\w-]{1,60}$/.test(code)?code:'连接失败';
        }
      }
      if(reason)throw new Error(label+'无法连接 ('+reason+')。还未开启授权，请确认 Windows 当前网络设置。');
    }
  }finally{await dispatcher.destroy()}
}