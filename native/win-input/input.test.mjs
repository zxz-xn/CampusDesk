import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const exe = fileURLToPath(new URL('../../dist/win-input.exe', import.meta.url));
function simulate(input, ...dimensions) {
  const proc = spawnSync(exe, ['--dry-run', ...dimensions.map(String)], { input, encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(proc.error);
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(proc.stderr, '');
  return proc.stdout.trim().split(/\r?\n/).filter(Boolean);
}

test('native: clamp drag, button and pre-wheel coordinates without shifting the interior', () => {
  assert.deepEqual(simulate('move 0 65535\nbutton 0 1 1 2\nmove 32768 9000\nbutton 0 0 65535 65535\nmove 0 0\nwheel 100\nwheel -100\n'), [
    'M 32769 205 65170 0', 'M 32771 205 365 0', 'M 32769 32768 9000 0',
    'M 32773 65330 65170 0', 'M 32769 205 365 0',
    'M 2048 0 0 -120', 'M 2048 0 0 120',
  ]);
});

test('native: primary-monitor pixels on high DPI, portrait, odd and tiny displays', () => {
  for (const [w,h] of [[3840,2160], [1600,2560], [1919,1079], [13,12], [2,1]]) {
    const rows = simulate('move 0 0\nmove 65535 65535\nmove 32768 32768\n', w, h);
    const points = rows.map(row => {
      const [,flags,x,y] = row.split(' ').map(Number);
      assert.equal(flags, 32769); // absolute move on primary, never the full virtual desktop
      return [Math.floor(x * w / 65536), Math.floor(y * h / 65536)];
    });
    const mx = Math.min(6, Math.floor((w - 1) / 2)), my = Math.min(6, Math.floor((h - 1) / 2));
    assert.deepEqual(points, [[mx,my], [w-1-mx,h-1-my], [Math.floor(w/2),Math.floor(h/2)]]);
  }
});

test('native: do not inject moves or button presses without valid display bounds', () => {
  assert.deepEqual(simulate('move 32 45\nbutton 1 1 0 0\nbutton 1 0 0 0\n', 0, 1080), []);
});

test('native: physical letters, repeat, extended keys, reset does not send unrelated releases', () => {
  assert.deepEqual(simulate('key KeyA 0\nkey KeyA 1\nkey KeyA 1\nkey KeyA 0\nkey ControlRight 1\nreset\nreset\n'), [
    'K 30 8', 'K 30 8', 'K 30 10', 'K 29 9', 'K 29 11',
  ]);
});

test('native: EOF releases held buttons/keys and discards partial frame', () => {
  assert.deepEqual(simulate('button 1 1 0 0\r\nbutton 2 1 5 6\r\nkey ShiftLeft 1\r\nkey KeyX 1'), [
    'M 32801 205 365 0', 'M 32777 205 365 0', 'K 42 8', 'M 64 0 0 0', 'M 16 0 0 0', 'K 42 10',
  ]);
});

test('native: malformed, unknown, oversized and out of range inputs cannot produce events', () => {
  const bad = [
    'move -1 0', 'move 65536 1', 'move 0 0 trailing', 'move 4.5 1', 'wheel 4097',
    'wheel 999999999999', 'key 29 1', 'key KeyA 2', 'button 3 1 42 0', 'button 1 0 1 0 0',
    'key KeyA 1\0', 'bad', 'reset 0', 'a'.repeat(50000),
  ];
  assert.deepEqual(simulate([...bad, 'move 5 6', ''].join('\n')), [...bad.map(() => 'REJECT'), 'M 32769 205 365 0']);
});
