import { build } from 'esbuild';
import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

import {project,worker} from './cloud-target.mjs';
export {project,worker};

export async function stagePages(root, dir) {
  // Fresh, allow-listed directory only. Never upload dist/, host binaries or profiles.
  const source=JSON.parse(await readFile(join(root,'wrangler.jsonc'),'utf8'));
  const room=source.durable_objects.bindings.find(b=>b.name==='ROOMS');
  if(source.name!=='campusdesk-example' || room?.class_name!=='SignalRoom') throw Error('原服务配置已变，未生成备用包。');
  const config={
    name:project, compatibility_date:source.compatibility_date, pages_build_output_dir:'./public',
    durable_objects:{bindings:[{name:'ROOMS',class_name:'SignalRoom',script_name:worker}]},
    env:{preview:{durable_objects:{bindings:[]}}}
  };
  const result=await build({
    stdin:{contents:"export {default} from './services/signaling/worker.ts';",resolveDir:root},
    platform:'browser',format:'esm',target:'es2022',bundle:true,write:false,metafile:true
  });
  const [output]=Object.values(result.metafile.outputs);
  if(result.outputFiles.length!==1 || output.exports.join(',')!=='default') throw Error('备用入口包异常。');
  const assets=join(dir,'public');
  await mkdir(dir,{recursive:true});
  await mkdir(assets);
  for(const name of ['index.html','style.css','ui.js','manifest.webmanifest','icon.png','sw.js','reader.js'])
    await copyFile(join(root,'dist','web',name),join(assets,name),constants.COPYFILE_EXCL);
  await writeFile(join(assets,'_worker.js'),result.outputFiles[0].contents,{flag:'wx'});
  await writeFile(join(dir,'wrangler.json'),JSON.stringify(config,null,2)+'\n',{flag:'wx'});
  return config;
}