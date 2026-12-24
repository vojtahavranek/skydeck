// The title bar's status buttons (src/window/buttons.ts): what a program's answer becomes, and
// how status and actions are run, with a fake runner; the end of a running program with a real one.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { realPlatform } from '../../src/platform/real.ts';
import type { RunResult } from '../../src/platform/types.ts';
import { createButtons, NOTICE_MS, readStatus } from '../../src/window/buttons.ts';
import type { Buttons, ButtonsDeps } from '../../src/window/buttons.ts';
import { procStartOf, stillRuns, until } from '../helpers/keeper.ts';
import { fakeClock, fakeRunner, runResult, T0 } from '../helpers/platform.ts';
import type { RunCall } from '../helpers/platform.ts';
import { sandbox } from '../helpers/sandbox.ts';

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

/** Buttons on a fake runner that answers with `handler`, one rule unless `more` gives others. */
function made(
  handler: (call: RunCall) => RunResult | Promise<RunResult>,
  more: Partial<ButtonsDeps> = {},
) {
  const runner = fakeRunner(handler);
  const clock = fakeClock(T0);
  const logs: string[] = [];
  const buttons = createButtons({
    rules: [{ name: 'Tunnels', command: ['/bin/tunnels'], every: 30 }],
    runner,
    clock,
    homeDir: '/home/u',
    env: {},
    log: (line) => logs.push(line),
    ...more,
  });
  return { buttons, runner, clock, logs };
}

const isAction = (call: RunCall): boolean => call.args.at(-2) === 'action';
const said = (answer: object): RunResult => runResult({ stdout: JSON.stringify(answer) });
const GO = [{ id: 'go', label: 'Go' }];
/** Every run answered by the fake runner has been drawn. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const textsOf = (buttons: Buttons, index = 0): string[] =>
  (buttons.views()[index]?.notices ?? []).map((one) => one.text);

test('createButtons: status runs the program with "status"; an action runs it, tells, and reads again', async () => {
  const { buttons, runner } = made(
    (call) => runResult({ stdout: isAction(call) ? '{"notify":"All tunnels are up"}' : TUNNELS }),
    {
      rules: [{ name: 'Tunnels', command: ['/bin/tunnels', '--quiet'], every: 30 }],
      env: { PATH: '/bin', GONE: undefined },
    },
  );
  assert.equal(buttons.views()[0]?.busy, 'checking');
  await buttons.refresh(0);
  assert.equal(buttons.views()[0]?.busy, null);
  assert.deepEqual(buttons.act(0, 'nope'), { ok: false, error: 'no such action' });
  assert.deepEqual(buttons.act(0, 'retunnel'), { ok: true });
  assert.equal(buttons.views()[0]?.busy, 'Retunnel');
  assert.deepEqual(buttons.act(0, 'retunnel'), {
    ok: false,
    error: 'Tunnels is busy: Retunnel',
  });
  await settled();
  assert.deepEqual(textsOf(buttons), ['All tunnels are up']);
  assert.equal(buttons.views()[0]?.busy, null, 'the action ended');
  assert.deepEqual(buttons.act(0, 'retunnel'), { ok: true }, 'and another is accepted');
  await settled();
  assert.deepEqual(
    runner.calls.map((call) => [call.command, ...call.args]),
    [
      ['/bin/tunnels', '--quiet', 'status'],
      ['/bin/tunnels', '--quiet', 'action', 'retunnel'],
      ['/bin/tunnels', '--quiet', 'status'],
      ['/bin/tunnels', '--quiet', 'action', 'retunnel'],
      ['/bin/tunnels', '--quiet', 'status'],
    ],
  );
  for (const call of runner.calls) {
    const { signal, ...options } = call.options ?? {};
    assert.ok(signal !== undefined);
    // No killGraceMs: with it a program that ends on the SIGTERM leaves its group running.
    assert.deepEqual(options, {
      cwd: '/home/u',
      env: { PATH: '/bin' },
      timeoutMs: isAction(call) ? 180_000 : 10_000,
      maxOutputBytes: 16_384,
      newSession: true,
      killGroup: true,
    });
  }
});

test('createButtons: a stop ends a running program with what it started, and nothing starts after it', async (t) => {
  const s = sandbox(t);
  s.link('sh', 'sleep');
  const pidFile = join(s.root, 'pid');
  const script = `echo run >> '${s.root}/runs'; sleep 120 & echo $! > '${pidFile}'; wait`;
  const { buttons, logs } = made(() => runResult({}), {
    rules: [{ name: 'T', command: ['sh', '-c', script, 'sh'], every: 30 }],
    runner: realPlatform().runner,
    homeDir: s.home,
    env: s.env(),
  });
  const reading = buttons.refresh(0);
  const pidText = (): string => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8') : '');
  await until(() => pidText().endsWith('\n'), 'the program started its sleep', 20_000);
  const pid = Number(pidText());
  const start = procStartOf(pid);
  assert.ok(start !== null);
  const runs = (): boolean => stillRuns(pid, start);
  t.after(() => {
    if (runs()) process.kill(pid, 'SIGKILL');
  });
  buttons.stop();
  await reading;
  await until(() => !runs(), 'the sleep the program started ended', 5000);
  assert.equal(logs.length, 1);
  await buttons.refresh(0);
  assert.equal(readFileSync(join(s.root, 'runs'), 'utf8'), 'run\n', 'no run after the stop');
});

test('createButtons: a tick while a read runs is skipped; that read is drawn when it ends', async () => {
  let release: () => void = () => {};
  const { buttons, runner } = made(async () => {
    if (runner.calls.length === 1) await new Promise<void>((resolve) => (release = resolve));
    return runResult({ stdout: TUNNELS });
  });
  const first = buttons.refresh(0);
  await buttons.refresh(0);
  release();
  await first;
  assert.equal(buttons.views()[0]?.label, 'Tunnels 2/3');
  assert.equal(buttons.views()[0]?.busy, null);
  await settled();
  assert.equal(runner.calls.length, 1);
});

test('createButtons: an action that ends during a read keeps its notice, and a read follows', async () => {
  let release: () => void = () => {};
  const { buttons, runner } = made(async (call) => {
    if (isAction(call)) return said({ notify: 'Retunnelled' });
    if (runner.calls.length === 2) await new Promise<void>((resolve) => (release = resolve));
    const notify = runner.calls.length > 1 ? `read ${runner.calls.length}` : '';
    return said({ actions: GO, notify });
  });
  await buttons.refresh(0);
  const slow = buttons.refresh(0);
  assert.deepEqual(buttons.act(0, 'go'), { ok: true });
  await settled();
  assert.deepEqual(textsOf(buttons), ['Retunnelled']);
  release();
  await slow;
  assert.deepEqual(textsOf(buttons), ['Retunnelled'], "the overtaken read's text is not told");
  await settled();
  assert.deepEqual(runner.calls[3]?.args, ['status']);
  assert.deepEqual(textsOf(buttons), ['Retunnelled', 'read 4']);
});

test('createButtons: a status that prints the same notify each read tells it once, and again after a read without it', async () => {
  let notify = '';
  const { buttons } = made(() => said({ label: 'x', notify }));
  const seqs: (number | undefined)[] = [];
  for (const next of ['Reconnecting: one', 'Reconnecting: one', '', 'Reconnecting: one']) {
    notify = next;
    await buttons.refresh(0);
    seqs.push(buttons.views()[0]?.notices.at(-1)?.seq);
  }
  assert.deepEqual(seqs, [1, 1, 1, 2]);
});

test("createButtons: an action's notify is told even when it repeats the last read's, and beside a new one of the read after it", async () => {
  let read = 'All up';
  const { buttons } = made((call) =>
    said(isAction(call) ? { notify: 'All up' } : { actions: GO, notify: read }),
  );
  await buttons.refresh(0);
  assert.deepEqual(buttons.act(0, 'go'), { ok: true });
  await settled();
  assert.deepEqual(buttons.views()[0]?.notices, [
    { seq: 1, text: 'All up' },
    { seq: 2, text: 'All up' },
  ]);
  read = 'One is down';
  assert.deepEqual(buttons.act(0, 'go'), { ok: true });
  await settled();
  assert.deepEqual(textsOf(buttons), ['All up', 'All up', 'All up', 'One is down']);
  read = 'All up again';
  await buttons.refresh(0);
  assert.deepEqual(
    buttons.views()[0]?.notices.map((one) => one.seq),
    [2, 3, 4, 5],
    'the last 4 are kept',
  );
});

test('createButtons: a text is kept for 5 minutes, whatever the wall clock does; a later one counts on', async () => {
  let notify = 'old';
  const { buttons, clock } = made(() => said({ notify }));
  await buttons.refresh(0);
  clock.advanceMs(NOTICE_MS - 1000);
  clock.setNs(T0 + 86_400_000_000_000n);
  assert.equal(NOTICE_MS, 300_000);
  assert.deepEqual(textsOf(buttons), ['old']);
  notify = 'new';
  await buttons.refresh(0);
  clock.advanceMs(1000);
  assert.deepEqual(buttons.views()[0]?.notices, [{ seq: 2, text: 'new' }], 'only the old one went');
});

test('createButtons: an action that fails without a notify is told as failed; a quiet success tells nothing', async () => {
  const failed = ['Go: failed'];
  const ends: [string, () => RunResult, string[]][] = [
    ['code 0, no output', () => runResult({}), []],
    ['code 1', () => runResult({ code: 1 }), failed],
    ['the time limit', () => runResult({ code: null, timedOut: true }), failed],
    ['not found', () => runResult({ code: null, notFound: true }), failed],
    ['a run that throws', () => assert.fail('EACCES'), failed],
    [
      'code 1 with a notify',
      () => runResult({ code: 1, stdout: '{"notify":"No key"}' }),
      ['No key'],
    ],
  ];
  for (const [what, end, told] of ends) {
    const { buttons } = made((call) => (isAction(call) ? end() : said({ actions: GO })));
    await buttons.refresh(0);
    assert.deepEqual(buttons.act(0, 'go'), { ok: true });
    await settled();
    assert.deepEqual(textsOf(buttons), told, what);
    assert.equal(buttons.views()[0]?.busy, null, what);
  }
});

test('createButtons: a status that cannot be run is a grey button that says so, and the next good read is drawn', async () => {
  const ends: [string, () => RunResult, number][] = [
    ['a run that throws', () => assert.fail('EACCES'), 1],
    ['not found', () => runResult({ code: null, notFound: true }), 0],
    ['the time limit', () => runResult({ code: null, timedOut: true }), 0],
  ];
  for (const [what, end, logged] of ends) {
    let good = false;
    const { buttons, logs } = made(() => (good ? runResult({ stdout: TUNNELS }) : end()));
    await buttons.refresh(0);
    assert.deepEqual(
      buttons.views(),
      [
        {
          name: 'Tunnels',
          label: 'Tunnels',
          colour: 'grey',
          lines: [{ text: 'cannot read the state', colour: 'red', note: null }],
          actions: [],
          busy: null,
          notices: [],
        },
      ],
      what,
    );
    assert.equal(logs.length, logged, what);
    good = true;
    await buttons.refresh(0);
    assert.equal(buttons.views()[0]?.label, 'Tunnels 2/3', what);
  }
});

test('createButtons: a read that ends while an action runs leaves its button busy', async () => {
  let release: () => void = () => {};
  const { buttons } = made(async (call) => {
    if (isAction(call)) await new Promise<void>((resolve) => (release = resolve));
    return said({ actions: GO });
  });
  await buttons.refresh(0);
  assert.deepEqual(buttons.act(0, 'go'), { ok: true });
  await buttons.refresh(0);
  assert.equal(buttons.views()[0]?.busy, 'Go');
  assert.deepEqual(buttons.act(0, 'go'), { ok: false, error: 'Tunnels is busy: Go' });
  release();
  await settled();
  assert.equal(buttons.views()[0]?.busy, null);
});

test('createButtons: two buttons with the same notify are told each, once; an index with no button is refused', async () => {
  const { buttons } = made(() => said({ actions: GO, notify: 'Up' }), {
    rules: ['A', 'B'].map((name) => ({ name, command: [`/bin/${name}`], every: 30 })),
  });
  await buttons.refresh(0);
  await buttons.refresh(1);
  await buttons.refresh(1);
  assert.deepEqual(
    buttons.views().map((view) => view.notices),
    [[{ seq: 1, text: 'Up' }], [{ seq: 2, text: 'Up' }]],
  );
  assert.deepEqual(buttons.act(2, 'go'), { ok: false, error: 'no such button' });
});

test('readStatus: what is not as described falls back, and the lists are cut', () => {
  const read = (answer: unknown) => readStatus('T', JSON.stringify(answer));
  for (const answer of [null, []]) {
    assert.equal(read(answer).lines[0]?.text, 'cannot read the state', JSON.stringify(answer));
  }
  const odd = read({
    color: 'blue',
    lines: [{ text: 'a', color: 'blue' }],
    actions: [null, { id: 'go' }],
  });
  assert.deepEqual(odd, {
    name: 'T',
    label: 'T',
    colour: 'grey',
    lines: [{ text: 'a', colour: null, note: null }],
    actions: [{ id: 'go', label: 'go' }],
    notify: '',
  });
  const many = read({
    lines: Array.from({ length: 41 }, (_, i) => ({ text: `${i}` })),
    actions: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}` })),
  });
  assert.equal(many.lines.length, 40);
  assert.equal(many.actions.length, 6);
});
