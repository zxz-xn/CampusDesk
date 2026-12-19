import { createClient } from './client';
import { sessionTools } from './session-tools';
import { scanner } from './scanner';

type State = Parameters<Parameters<typeof createClient>[1]>[0];
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const video = el<HTMLVideoElement>('screen');
const guide = el<HTMLDialogElement>('guide');
const confirmation = el<HTMLDialogElement>('confirm');
const pasteDialog = el<HTMLDialogElement>('pairDialog');
const pairUrl = el<HTMLInputElement>('pairUrl');
const standalone = window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & {standalone?:boolean}).standalone === true;
const primary = el<HTMLButtonElement>('primary');
const stats = el('stats');
const displayFit = el<HTMLSelectElement>('displayFit');
const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
let phase: State['phase'] | 'loading' = 'loading';
let last: State | undefined;
let captured: number | null = null;
let buttons = 0;
const keys = new Set<string>();
const client = createClient(video, render);
const tools=sessionTools({ video, clearInput, focus:focusRemote, hideStats:()=>diagnostics(false), send:client.input });
const camera = scanner(link => client.pair(link), openPaste);
function openPaste() { pasteDialog.showModal(); pairUrl.focus(); }

function focusRemote() {
  if (phase === 'streaming') video.focus({ preventScroll: true });
}
function diagnostics(show: boolean) {
  stats.hidden = !show;
  el('diagnose').setAttribute('aria-expanded', String(show));
}
function showToolbar(show: boolean) {
  el('toolbar').dataset.folded = String(!show);
  el('tools').hidden = !show;
  el('toggleBar').setAttribute('aria-expanded', String(show));
  el('toggleBar').setAttribute('aria-label', show ? '收起侧栏' : '展开侧栏');
  if (!show) { diagnostics(false); tools.close(); }
}
function clearInput() {
  if (phase === 'streaming') client.input({ t: 'reset' });
  const old = captured;
  captured = null;
  buttons = 0;
  keys.clear();
  if (old !== null && video.hasPointerCapture(old)) video.releasePointerCapture(old);
}

function render(s: State) {
  const previous = phase;
  last = s;
  if (previous === 'streaming' && s.phase !== 'streaming') clearInput();
  phase = s.phase;
  tools.render(phase==='streaming',s.display);
  document.body.dataset.phase = phase;
  if (theme && previous !== phase) theme.content = phase === 'streaming' ? '#090c10' : '#f4f7f6';
  el('home').hidden = phase === 'streaming';
  el('viewer').hidden = phase !== 'streaming';
  if (phase === 'streaming') {
    stats.textContent = s.stats || '正在读取连接信息…';
    if (previous !== phase) {
      guide.close();
      confirmation.close();
      pasteDialog.close();
      camera.close();
      diagnostics(false);
      showToolbar(false);
      applyDisplayFit();
      focusRemote();
    }
    return;
  }
  const copy = {
    checking:   ['检测中', '网页已打开', '正在检测配对服务，请稍候…', ''],
    reachable:  ['检测通过', '网页和配对服务已连通', '如果电脑的部署窗口正等待确认，请输入 Y 并回车。已绑定？点「我的设备」即可。', '重新检测'],
    unreachable:['未连通', '网页能打开，配对服务未响应', '暂时不要切换电脑端。请稍后再试；若仍未连通，请反馈这行提示。', '重新检测'],
    empty:      ['尚未绑定', '添加你的电脑', camera.canScan ?
      '在电脑上生成配对码，点下方按钮扫码。只需确认一次，以后直接连接。' : standalone ?
      '在电脑上生成配对码，复制二维码中的链接到这里。只需绑定一次。' :
      '首次使用，请用 iPad 相机扫描电脑上的配对码。若要从主屏幕使用，请先添加到主屏幕，再从那里绑定。', '粘贴配对链接'],
    pairing:    ['正在绑定', '请在电脑上确认', '检查两端的核对码是否一致，再在电脑上允许绑定。', ''],
    offline:    ['离线', s.name || '等待电脑上线', '确认电脑已联网并开启「允许远程」，再刷新设备状态。', '刷新状态'],
    online:     ['在线', s.name, '电脑已就绪。连接后可用外接键鼠，也可以直接触控。', '连接桌面'],
    connecting: ['正在连接', s.name, '正在建立加密连接，等待桌面画面。', '取消连接'],
    error:      ['连接未完成', s.name || '无法连接', '请检查网络和电脑上的远程访问设置。', s.name ? '刷新状态' : '粘贴配对链接'],
  }[phase];
  if (s.waiting) {
    copy[0] = s.waiting === 'manual' ? '等待上线' : '恢复中';
    copy[3] = s.waiting === 'manual' ? '取消连接' : '取消重连';
  } else if (phase === 'offline' && s.name) {
    copy[3] = '连接桌面';
  } else if (phase === 'online' && s.provisional) {
    copy[3] = '验证并连接';
  } else if (phase === 'error' && s.name && s.retryable) {
    copy[3] = '重新连接';
  }
  el('badge').textContent = copy[0];
  el('title').textContent = copy[1];
  el('detail').textContent = s.waiting ?
    (s.waiting === 'manual' ? '电脑或网络就绪后将连接，最多等待 90 秒。' : '正在尝试恢复桌面，最多 90 秒。') + '可以随时取消。' :
    s.detail || copy[2];
  const showCode = phase === 'pairing' && !!s.code;
  el('pairCode').hidden = !showCode;
  el('pairCode').textContent = showCode ? s.code! : '';
  primary.hidden = !copy[3];
  primary.textContent = copy[3];
  const idle = !!s.name && !s.waiting && ['online', 'offline', 'error'].includes(phase);
  el('forget').hidden = !idle;
  el('retryPair').hidden = !idle || !s.provisional;
  const fresh = phase === 'empty' || (phase === 'error' && !s.name);
  const scan = el('scan');
  scan.hidden = !camera.canScan || !(fresh || (idle && s.provisional));
  scan.className = fresh ? 'primary' : 'quiet';
  scan.textContent = fresh ? '扫码绑定' : '扫描新码';
  el('retryPair').textContent = camera.canScan ? '粘贴新码' : '使用新配对码';
  primary.className = fresh && camera.canScan ? 'quiet' : 'primary';
  const diagnostic = phase === 'reachable' || phase === 'unreachable';
  el('homeButton').hidden = !diagnostic;
  el('tip').textContent = s.waiting ? (s.detail || '请保持窗口在前台，Windows 已登录且未锁屏。') :
    diagnostic ? '本页只检测网络，不会绑定电脑。' :
    s.name ? '断开不会解除绑定。下次从同一入口打开，点「连接桌面」即可。' :
    standalone ? '主屏幕网页版 · 绑定记录保存在此窗口所属的网站数据中。' :
      '请使用普通 Safari 窗口。若在扫码预览中，请先选择「在 Safari 中打开」。';
}

primary.onclick = () => {
  if (phase === 'reachable' || phase === 'unreachable') client.start();
  else if (phase === 'connecting' || last?.waiting) client.disconnect();
  else if (phase === 'online' || (last?.name && (phase === 'offline' || (phase === 'error' && last.retryable)))) client.connect();
  else if (phase === 'offline' || (phase === 'error' && last?.name)) client.start();
  else openPaste();
};
el('homeButton').onclick = () => {
  history.replaceState(null, '', '/');
  client.start();
};
el('retryPair').onclick = openPaste;
el('cancelPaste').onclick = () => pasteDialog.close();
pasteDialog.onclose = () => { pairUrl.value = ''; el('pasteError').hidden = true; };
el<HTMLFormElement>('pasteForm').onsubmit = e => {
  e.preventDefault();
  const text = pairUrl.value;
  pairUrl.value = '';
  try {
    client.pair(text);
    pasteDialog.close();
  } catch (err) {
    const message = el('pasteError');
    message.textContent = err instanceof Error ? err.message : '链接无效，请重新粘贴。';
    message.hidden = false;
  }
};
el('help').onclick = () => guide.showModal();
el('forget').onclick = () => { guide.close(); confirmation.showModal(); };
el('confirmForget').onclick = () => { confirmation.close(); client.forget(); };
el('disconnect').onclick = () => { clearInput(); client.disconnect(); };
el('toggleBar').onclick = () => { showToolbar(el('tools').hidden); focusRemote(); };
el('diagnose').onclick = () => { tools.close(); diagnostics(stats.hidden); focusRemote(); };

// Never crop a remote desktop. In landscape, auto fills small aspect-ratio
// mismatches (e.g. 16:10 on a 4:3 iPad); portrait and ultrawide stay letterboxed.
function applyDisplayFit() {
  if (phase !== 'streaming') return;
  const { width, height } = video.getBoundingClientRect();
  if (!width || !height || !video.videoWidth || !video.videoHeight) return;
  const ratio = (width * video.videoHeight) / (height * video.videoWidth);
  const similar = width > height && video.videoWidth > video.videoHeight &&
    ratio >= .8 && ratio <= 1.25;
  const fill = displayFit.value === 'fill' || (displayFit.value === 'auto' && similar);
  const fit = fill ? 'fill' : 'contain';
  if (video.dataset.fit !== fit) {
    if (captured !== null) clearInput();
    video.dataset.fit = fit;
  }
  el('fitNote').textContent = fill && Math.abs(1 - ratio) > .01
    ? '已拉伸，画面变形时请选等比'
    : '完整显示桌面，保持原比例';
}
try {
  const saved = localStorage.getItem('campusdesk.fit');
  if (saved === 'fill' || saved === 'contain') displayFit.value = saved;
} catch {}
displayFit.onchange = () => {
  applyDisplayFit();
  try { localStorage.setItem('campusdesk.fit', displayFit.value); } catch {}
};
video.addEventListener('loadedmetadata', applyDisplayFit);
video.addEventListener('resize', applyDisplayFit);
if (typeof ResizeObserver === 'function') new ResizeObserver(applyDisplayFit).observe(video);
else window.addEventListener('resize', applyDisplayFit);

// Match the active CSS fit. Ignore letterboxing; a drag crossing it must still end.
function point(e: MouseEvent, clamp = false) {
  const { left, top, width, height } = video.getBoundingClientRect();
  if (!width || !height || !video.videoWidth || !video.videoHeight) return;
  const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
  const fill = video.dataset.fit === 'fill';
  const w = fill ? width : video.videoWidth * scale;
  const h = fill ? height : video.videoHeight * scale;
  const x = (e.clientX - left - (width - w) / 2) / w;
  const y = (e.clientY - top - (height - h) / 2) / h;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return;
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}

// Pointer Events report secondary mouse button transitions as pointermove
// when another button is held. Track the bitmask rather than only pointerup.
function pointer(e: PointerEvent) {
  if (phase !== 'streaming' || tools.blocked() || !e.isPrimary || (captured !== null && captured !== e.pointerId)) return;
  e.preventDefault();
  const pos = point(e, captured !== null);
  if (!pos) {
    if (e.type === 'pointerup' && captured !== null) clearInput();
    return;
  }
  if (e.type === 'pointerdown') {
    if (e.button < 0 || e.button > 2) return;
    focusRemote();
    captured = e.pointerId;
    try { video.setPointerCapture(e.pointerId); } catch { clearInput(); return; }
  }
  if (captured === null && e.buttons) return; // Drag began outside the desktop.
  const next = e.type === 'pointerup' ? 0 : e.buttons & 7;
  if (e.type === 'pointermove' && next === buttons) client.input({ t: 'move', ...pos });
  for (const b of [0, 1, 2] as const) {
    const mask = [1, 4, 2][b];
    if ((next ^ buttons) & mask) client.input({ t: 'button', b, down: !!(next & mask), ...pos });
  }
  buttons = next;
  if (e.type === 'pointerup') captured = null;
}
video.onpointerdown = video.onpointermove = video.onpointerup = pointer;
video.onlostpointercapture = video.onpointercancel = e => {
  if (captured === e.pointerId) clearInput();
};
video.oncontextmenu = e => e.preventDefault();
video.ondragstart = e => e.preventDefault();
video.addEventListener('wheel', e => {
  if (phase !== 'streaming' || tools.blocked()) return;
  e.preventDefault();
  const pos = point(e);
  if (!pos || !e.deltaY) return;
  const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? video.clientHeight : 1);
  client.input({ t: 'move', ...pos });
  client.input({ t: 'wheel', dy });
}, { passive: false });

function keyboard(e: KeyboardEvent) {
  if (phase !== 'streaming' || tools.blocked() || !e.code || e.isComposing) return;
  const down = e.type === 'keydown';
  if (down && e.target !== video && e.target !== document.body) return;
  if (!down && !keys.has(e.code)) return;
  e.preventDefault();
  if (down) keys.add(e.code);
  else keys.delete(e.code);
  client.input({ t: 'key', code: e.code, down });
}
window.addEventListener('keydown', keyboard);
window.addEventListener('keyup', keyboard);
window.addEventListener('blur', clearInput);
window.addEventListener('pagehide', clearInput);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearInput();
  else focusRemote();
});
client.start();
// Caching the public shell is optional. The signed session never depends on it.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  }, { once: true });
}
