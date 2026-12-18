// The title bar's status buttons (src/window/buttons.ts): what a program's answer becomes, and
// how status and actions are run, with a fake runner.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createButtons, readStatus } from '../../src/window/buttons.ts';
import { fakeRunner, runResult } from '../helpers/platform.ts';

const TUNNELS = JSON.stringify({
  label: 'Tunnels 2/3',
  color: 'yellow',
  lines: [
    { text: 'MFA until 20:56', color: 'green' },
    { text: 'staging', color: 'green', note: 'up' },
    { text: 'produ\u001b[31mction', color: 'red', note: 'down' },
    'not a line',
  ],
  actions: [
    { id: 'retunnel', label: 'Retunnel' },
    { id: 'Bad Id', label: 'x' },
  ],
});

test('readStatus: the answer as drawn, escapes removed, bad parts left out', () => {
  const view = readStatus('Tunnels', `starting\n${TUNNELS}\n`);
  assert.equal(view.label, 'Tunnels 2/3');
  assert.equal(view.colour, 'yellow');
  assert.deepEqual(
    view.lines.map((line) => [line.text, line.colour, line.note]),
    [
      ['MFA until 20:56', 'green', null],
      ['staging', 'green', 'up'],
      ['production', 'red', 'down'],
    ],
  );
  assert.deepEqual(view.actions, [{ id: 'retunnel', label: 'Retunnel' }]);
});

test('readStatus: not JSON is a grey button that says it cannot read the state', () => {
  const view = readStatus('Tunnels', 'Traceback (most recent call last)');
  assert.equal(view.colour, 'grey');
  assert.equal(view.lines[0]?.text, 'cannot read the state');
});

test('createButtons: status runs the program with "status"; an action runs it, tells, and reads again', async () => {
  const runner = fakeRunner((call) =>
    runResult({
      stdout:
        call.args.at(-2) === 'action' ? JSON.stringify({ notify: 'All tunnels are up' }) : TUNNELS,
    }),
  );
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels', '--quiet'], every: 30 }],
    runner,
    homeDir: '/home/u',
    env: { PATH: '/bin', GONE: undefined },
    log: () => {},
  });
  assert.equal(buttons.views()[0]?.busy, 'checking');
  await buttons.refresh(0);
  assert.deepEqual(runner.calls[0]?.args, ['--quiet', 'status']);
  assert.equal(runner.calls[0]?.command, '/bin/tunnels');
  assert.equal(runner.calls[0]?.options?.cwd, '/home/u');
  assert.deepEqual(runner.calls[0]?.options?.env, { PATH: '/bin' });
  assert.equal(runner.calls[0]?.options?.newSession, true);
  assert.equal(runner.calls[0]?.options?.killGroup, true);
  assert.equal(buttons.views()[0]?.busy, null);
  assert.deepEqual(buttons.act(0, 'nope'), { ok: false, error: 'no such action' });
  assert.deepEqual(buttons.act(0, 'retunnel'), { ok: true });
  assert.equal(buttons.views()[0]?.busy, 'Retunnel');
  assert.equal(buttons.act(0, 'retunnel').ok, false);
  for (let i = 0; i < 20 && buttons.views()[0]?.busy !== null; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runner.calls[1]?.args, ['--quiet', 'action', 'retunnel']);
  assert.deepEqual(runner.calls[2]?.args, ['--quiet', 'status']);
  assert.equal(buttons.views()[0]?.notice?.text, 'All tunnels are up');
});

test('createButtons: a tick while a read runs is skipped; that read is drawn when it ends', async () => {
  let release: () => void = () => {};
  const runner = fakeRunner(async () => {
    if (runner.calls.length === 1) await new Promise<void>((resolve) => (release = resolve));
    return runResult({ stdout: TUNNELS });
  });
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels'], every: 30 }],
    runner,
    homeDir: '/home/u',
    env: {},
    log: () => {},
  });
  const first = buttons.refresh(0);
  await buttons.refresh(0);
  release();
  await first;
  assert.equal(buttons.views()[0]?.label, 'Tunnels 2/3');
  assert.equal(buttons.views()[0]?.busy, null);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  assert.equal(runner.calls.length, 1);
});

test('createButtons: an action that ends during a read keeps its notice, and a read follows', async () => {
  let release: () => void = () => {};
  const runner = fakeRunner(async (call) => {
    if (call.args.at(-2) === 'action') return runResult({ stdout: '{"notify":"Retunnelled"}' });
    if (runner.calls.length === 2) await new Promise<void>((resolve) => (release = resolve));
    return runResult({
      stdout: JSON.stringify({ ...JSON.parse(TUNNELS), notify: 'from a read' }),
    });
  });
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels'], every: 30 }],
    runner,
    homeDir: '/home/u',
    env: {},
    log: () => {},
  });
  await buttons.refresh(0);
  const slow = buttons.refresh(0);
  assert.deepEqual(buttons.act(0, 'retunnel'), { ok: true });
  for (let i = 0; i < 20 && buttons.views()[0]?.busy !== null; i += 1) await Promise.resolve();
  assert.equal(buttons.views()[0]?.notice?.text, 'Retunnelled');
  release();
  await slow;
  assert.equal(buttons.views()[0]?.notice?.text, 'Retunnelled');
  for (let i = 0; i < 20 && runner.calls.length < 4; i += 1) await Promise.resolve();
  assert.deepEqual(runner.calls[3]?.args, ['status']);
});

test('createButtons: a status that prints the same notify each read tells it once, and again after a read without it', async () => {
  let notify = 'Reconnecting: one';
  const runner = fakeRunner(() => runResult({ stdout: JSON.stringify({ label: 'x', notify }) }));
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels'], every: 30 }],
    runner,
    homeDir: '/home/u',
    env: {},
    log: () => {},
  });
  const seqs: (number | undefined)[] = [];
  for (const next of ['Reconnecting: one', 'Reconnecting: one', '', 'Reconnecting: one']) {
    notify = next;
    await buttons.refresh(0);
    seqs.push(buttons.views()[0]?.notice?.seq);
  }
  assert.deepEqual(seqs, [1, 1, 1, 2]);
});

test('readStatus: a text is cut at 200 characters, never inside a character', () => {
  for (const one of [
    '\u{1F600}',
    '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
    '\u{1F1E8}\u{1F1FF}',
    'e\u0301',
  ]) {
    const label = `${'a'.repeat(199)}${one}b`;
    const view = readStatus('Tunnels', JSON.stringify({ label }));
    assert.equal(view.label, `${'a'.repeat(199)}${one}`, one);
  }
});

test("createButtons: an action's notify is told even when it repeats the last read's", async () => {
  const runner = fakeRunner(() =>
    runResult({
      stdout: JSON.stringify({
        label: 'x',
        notify: 'All up',
        actions: [{ id: 'go', label: 'Go' }],
      }),
    }),
  );
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels'], every: 30 }],
    runner,
    homeDir: '/home/u',
    env: {},
    log: () => {},
  });
  await buttons.refresh(0);
  assert.equal(buttons.views()[0]?.notice?.seq, 1);
  assert.deepEqual(buttons.act(0, 'go'), { ok: true });
  for (let i = 0; i < 20 && buttons.views()[0]?.busy !== null; i += 1) await Promise.resolve();
  assert.deepEqual(buttons.views()[0]?.notice, { seq: 2, text: 'All up' });
});
