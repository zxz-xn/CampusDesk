// Run from a Windows checkout on D: or E:. --quick skips only the Electron distribution.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'win32' || !/^[DE]:\\/i.test(root)) {
  throw new Error('Build CampusDesk from a Windows project directory on D: or E:.');
}
process.chdir(root);
const quick = process.argv.includes('--quick');
const env = {
  TEMP: 'tmp', TMP: 'tmp', HOME: 'home', USERPROFILE: 'home',
  APPDATA: 'home/Roaming', LOCALAPPDATA: 'home/Local', XDG_CACHE_HOME: 'cache',
  npm_config_cache: 'cache/npm', electron_config_cache: 'cache/electron',
};
for (const [key, folder] of Object.entries(env)) {
  const value = resolve('.tools', folder);
  await mkdir(value, { recursive: true });
  process.env[key] = value;
}
const { build } = await import('esbuild');
const app = JSON.parse(await readFile('package.json', 'utf8'));
const host = 'dist/host';
const web = 'dist/web';
const portable = 'dist/CampusDesk';
const backupDir = resolve('.tools/backups/build');
let backups = 0;

function run(exe, args) {
  const result = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(exe + ' returned ' + result.status);
}
async function hash(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

// Skip byte-identical artifacts. One independent backup per distinct previous
// version, never a second copy of the whole runtime on every incremental build.
async function publish(target, { file, bytes }) {
  await mkdir(dirname(target), { recursive: true });
  if (existsSync(target)) {
    const oldHash = await hash(target);
    const nextHash = file ? await hash(file) : createHash('sha256').update(bytes).digest('hex');
    if (oldHash === nextHash) return;
    const backup = join(backupDir, relative(resolve('dist'), resolve(target)) + '.' + oldHash + '.bak');
    await mkdir(dirname(backup), { recursive: true });
    if (!existsSync(backup)) {
      const tmp = backup + '.' + randomUUID() + '.tmp';
      await copyFile(target, tmp, constants.COPYFILE_EXCL);
      await rename(tmp, backup);
    }
    if (++backups === 1) console.log('Previous artifacts:', backupDir);
  }
  const tmp = target + '.' + randomUUID() + '.tmp';
  if (file) await copyFile(file, tmp, constants.COPYFILE_EXCL);
  else await writeFile(tmp, bytes, { flag: 'wx' });
  await rename(tmp, target);
}

const sources = ['native/win-input/main.cpp', 'native/win-input/build.cmd'];
const exe = 'dist/win-input.exe';
const binaryTime = existsSync(exe) ? (await stat(exe)).mtimeMs : 0;
if ((await Promise.all(sources.map(file => stat(file)))).some(s => s.mtimeMs > binaryTime)) {
  run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'native\\win-input\\build.cmd']);
}

const nativeSurface = [
  ['capture','desktop.node'],
  ['privacy','privacy-screen.exe'],
];
for(const [target,product] of nativeSurface) {
  const to = join('dist',product);
  const time = existsSync(to) ? (await stat(to)).mtimeMs : 0;
  const inputs = ['native/win-surface/' + target + '.cpp','native/win-surface/build.cmd'];
  if(target==='capture') inputs.push('node_modules/node-api-headers/include/node_api.h');
  if ((await Promise.all(inputs.map(file=>stat(file)))).some(s=>s.mtimeMs > time)) {
    run(process.env.ComSpec || 'cmd.exe', ['/d','/c','native\\win-surface\\build.cmd',target]);
  }
  await publish(join(host,product),{file:to});
}

const licenses = new Set(['node_modules/node-api-headers']);
async function bundle(entry, out, platform, external = []) {
  const result = await build({
    entryPoints: [entry], outfile: out, bundle: true, write: false, metafile: true,
    platform, external, charset: 'utf8', legalComments: 'eof',
    target: platform === 'node' ? 'node22' : ['safari16', 'chrome110'],
    format: platform === 'node' ? 'cjs' : 'iife',
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    const match = input.replaceAll('\\', '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match) licenses.add(match[1]);
  }
  for (const output of result.outputFiles) await publish(output.path, { bytes: output.contents });
}

await bundle('apps/ipad-web/ui.ts', web + '/ui.js', 'browser');
// Keep the optional local QR reader out of the normal launch/connection path.
// Include the entire upstream license in the browser artifact, not just the host notices.
const license = await readFile('node_modules/jsqr/LICENSE','utf8');
if (license.includes('*/')) throw Error('Invalid QR library notice');
const reader = await build({
  entryPoints: ['apps/ipad-web/reader.ts'], bundle: true, write: false, platform: 'browser',
  target: ['safari16','chrome110'], format: 'iife', minify: true, legalComments: 'eof',
  banner: { js: '/*! jsQR 1.4.0, jsQR contributors. Bundled/minified for CampusDesk.\n' + license + '\n*/' }
});
await publish(web + '/reader.js', { bytes: reader.outputFiles[0].contents });
await bundle('apps/windows-host/main.ts', host + '/main.cjs', 'node',
  ['electron', 'bufferutil', 'utf-8-validate']);
await bundle('apps/windows-host/preload.ts', host + '/preload.cjs', 'node', ['electron']);
await bundle('apps/windows-host/renderer.ts', host + '/renderer.js', 'browser');
for (const [src, destination] of [['apps/ipad-web', web], ['apps/windows-host', host]]) {
  for (const name of ['index.html', 'style.css']) {
    await publish(join(destination, name), { file: join(src, name) });
  }
}
for(const name of ['manifest.webmanifest','icon.png']) await publish(join(web,name),{file:join('apps/ipad-web',name)});
// Public client only. Pin the service worker to the exact assets in this build.
const shell = {};
for (const name of ['index.html','style.css','ui.js','manifest.webmanifest','icon.png']) {
  shell[name === 'index.html' ? '/' : '/' + name] = await hash(join(web, name));
}
const template = await readFile('apps/ipad-web/sw.js', 'utf8');
const version = createHash('sha256').update(template).update(JSON.stringify(shell)).digest('hex');
const sw = template.replace('__SHELL_VERSION__', version).replace('__PUBLIC_ASSETS__', JSON.stringify(shell));
await publish(web + '/sw.js', { bytes: sw });
await publish(host + '/win-input.exe', { file: exe });
const metadata = { name: app.name, productName: 'CampusDesk', version: app.version, main: 'main.cjs', private: true };
await publish(host + '/package.json', { bytes: JSON.stringify(metadata, null, 2) + '\n' });
const notices = [];
for (const folder of [...licenses].sort()) {
  const meta = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
  const files = (await readdir(folder)).filter(f => /^(licen[cs]e|copying|notice)(\..+)?$/i.test(f));
  notices.push(meta.name + '@' + meta.version + ' (' + meta.license + ')');
  if (!files.length) console.warn('Check redistribution terms manually:', meta.name);
  for (const file of files) notices.push(await readFile(join(folder, file), 'utf8'));
}
await publish(host + '/THIRD-PARTY-NOTICES.txt', { bytes: notices.join('\n\n') + '\n' });
console.log('Built:', resolve(web), resolve(host));

if (!quick) {
  const runtime = resolve('node_modules/electron/dist');
  if (!existsSync(join(runtime, 'electron.exe'))) {
    // Use the pinned package installer, including its bundled release checksums.
    delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
    run(process.execPath, ['node_modules/electron/install.js']);
  }
  const version = (await readFile(join(runtime, 'version'), 'utf8')).trim().replace(/^v/, '');
  if (version !== app.devDependencies.electron) throw new Error('Electron version mismatch. Run npm ci first.');
  const names = new Map([['electron.exe', 'CampusDesk.exe'], ['electron_wer.dll', 'CampusDesk_wer.dll']]);
  async function runtimeFiles(folder = '') {
    for (const item of await readdir(join(runtime, folder), { withFileTypes: true })) {
      const rel = join(folder, item.name);
      if (item.isDirectory()) await runtimeFiles(rel);
      else if (item.isFile() && rel !== 'electron.exe') {
        await publish(join(portable, names.get(rel) || rel), { file: join(runtime, rel) });
      }
    }
  }
  await runtimeFiles();
  if (!existsSync(join(runtime, 'LICENSE'))) {
    await publish(join(portable, 'LICENSE'), { file: 'node_modules/electron/LICENSE' });
  }
  // Only ship our build manifest, never local configs, backups or device state.
  const manifest = ['main.cjs', 'preload.cjs', 'renderer.js', 'win-input.exe', ...nativeSurface.map(([,file])=>file),
    'THIRD-PARTY-NOTICES.txt', 'index.html', 'style.css', 'package.json'];
  for (const name of manifest) {
    await publish(join(portable, 'resources/app', name), { file: join(host, name) });
  }
  const target = join(portable, names.get('electron.exe'));
  await publish(target, { file: join(runtime, 'electron.exe') });
  console.log('Portable:', resolve(target), '(keep the entire CampusDesk directory)');
}
