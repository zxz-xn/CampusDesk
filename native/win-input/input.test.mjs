import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const exe = fileURLToPath(new URL('../../dist/win-input.exe', import.meta.url));
function simulate(input) {
  const proc = spawnSync(exe, ['--dry-run'], { input, encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(proc.error);
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(proc.stderr, '');
  return proc.stdout.trim().split(/\r?\n/).filter(Boolean);
}

test('native: absolute endpoints, drag, wheel and release at original button-up position', () => {
  assert.deepEqual(simulate('move 0 65535\nbutton 0 1 1 2\nmove 3 4\nbutton 0 0 3 4\nwheel 100\nwheel -100\n'), [
    'M 32769 0 65535 0', 'M 32771 1 2 0', 'M 32769 3 4 0', 'M 32773 3 4 0',
    'M 2048 0 0 -120', 'M 2048 0 0 120',
  ]);
});

test('native: physical letters, repeat, extended keys, reset does not send unrelated releases', () => {
  assert.deepEqual(simulate('key KeyA 0\nkey KeyA 1\nkey KeyA 1\nkey KeyA 0\nkey ControlRight 1\nreset\nreset\n'), [
    'K 30 8', 'K 30 8', 'K 30 10', 'K 29 9', 'K 29 11',
  ]);
});

test('native: EOF releases held buttons/keys and discards partial frame', () => {
  assert.deepEqual(simulate('button 1 1 0 0\r\nbutton 2 1 5 6\r\nkey ShiftLeft 1\r\nkey KeyX 1'), [
    'M 32801 0 0 0', 'M 32777 5 6 0', 'K 42 8', 'M 64 0 0 0', 'M 16 0 0 0', 'K 42 10',
  ]);
});

test('native: malformed, unknown, oversized and out of range inputs cannot produce events', () => {
  const bad = [
    'move -1 0', 'move 65536 1', 'move 0 0 trailing', 'move 4.5 1', 'wheel 4097',
    'wheel 999999999999', 'key 29 1', 'key KeyA 2', 'button 3 1 42 0', 'button 1 0 1 0 0',
    'key KeyA 1\0', 'bad', 'reset 0', 'a'.repeat(50000),
  ];
  assert.deepEqual(simulate([...bad, 'move 5 6', ''].join('\n')), [...bad.map(() => 'REJECT'), 'M 32769 5 6 0']);
});
