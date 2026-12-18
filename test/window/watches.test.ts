// Watching a session that runs in another terminal's tmux pane (S2 7.11): the pane found from the
// session's terminal device, the tmux client's arguments, the refusals and their words, the spec
// the server writes, the end rule; then a real watch on a tmux server of the test's own (its
// TMUX_TMPDIR inside the sandbox, never the developer's), with real keepers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { serverEnvironment } from '../../src/window/env.ts';
import type { WatchSpec } from '../../src/window/frames.ts';
import type { WatchInfo } from '../../src/window/hub.ts';
import { ENDED_AT_ONCE_MS } from '../../src/window/shells.ts';
import {
  createWatches,
  paneOfTty,
  tmuxProgram,
  WATCH_OPEN_TEXTS,
  watchArgv,
} from '../../src/window/watches.ts';
import type { WatchesDeps } from '../../src/window/watches.ts';
import { SESSION, until } from '../helpers/keeper.ts';
import { fakeRunner, runResult, testPlatform } from '../helpers/platform.ts';
import { attachMirror, registrySandbox } from '../helpers/registry.ts';

const TTY = '/dev/pts/14';
const LINE = `${TTY}:$3:0:0:work`;

describe('paneOfTty: the pane of a terminal device', () => {
  test("the pane's session id, window and target", () => {
    assert.deepEqual(paneOfTty(`/dev/pts/2:$1:0:0:other\n${LINE}\n`, TTY), {
      sessionId: '$3',
      windowIndex: '0',
      target: 'work:0.0',
    });
  });

  test('a session skydeck grouped for a watch is skipped', () => {
    const grouped = `${TTY}:$9:0:0:skydeck-watch-0123456789ab`;
    assert.equal(paneOfTty(`${grouped}\n${LINE}`, TTY)?.sessionId, '$3');
  });

  test('no pane of that device, nothing, or a line that is not one: none', () => {
    for (const stdout of [
      LINE.replace('14', '15'),
      '',
      'no server running',
      `${TTY}:x:0:0:n`,
      `${TTY}_$3_0_0_work`,
    ]) {
      assert.equal(paneOfTty(stdout, TTY), null, stdout);
    }
  });
});

test("watchArgv: a grouped session, read-only and without a say in the size, gone with its client, on the pane's window; no pane selected", () => {
  assert.deepEqual(
    watchArgv({ sessionId: '$3', windowIndex: '2', target: 'work:2.0' }, 'skydeck-watch-ab'),
    [
      'tmux',
      'new-session',
      '-t',
      '$3',
      '-s',
      'skydeck-watch-ab',
      '-f',
      'read-only,ignore-size',
      ';',
      'set-option',
      '-t',
      '=skydeck-watch-ab:',
      'destroy-unattached',
      'on',
      ';',
      'select-window',
      '-t',
      '=skydeck-watch-ab:2',
    ],
  );
});

test('tmuxProgram: the first executable tmux in an absolute folder of PATH', (t) => {
  const tp = testPlatform(t);
  const plain = join(tp.sandbox.root, 'plain');
  const good = join(tp.sandbox.root, 'good');
  mkdirSync(plain);
  mkdirSync(good);
  writeFileSync(join(plain, 'tmux'), '', { mode: 0o644 });
  writeFileSync(join(good, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  const files = tp.platform.files;
  assert.equal(tmuxProgram(`relative:${plain}:${good}`, files), join(good, 'tmux'));
  assert.equal(tmuxProgram(plain, files), null);
  assert.equal(tmuxProgram(undefined, files), null);
});

/** createWatches over a registry that records every spawn and a runner that answers `panes`. */
function scripted(
  t: Parameters<typeof testPlatform>[0],
  options: {
    elsewhere?: Map<string, { pid: number; tty: string | null }>;
    panes?: { code: number; stdout: string };
    watches?: WatchInfo[];
    stopping?: boolean;
    tmux?: boolean;
  } = {},
) {
  const tp = testPlatform(t);
  const bin = join(tp.sandbox.root, 'tmux-bin');
  mkdirSync(bin);
  if (options.tmux !== false) writeFileSync(join(bin, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  const runner = fakeRunner(() => runResult(options.panes ?? { code: 0, stdout: LINE }));
  const spawned: WatchSpec[] = [];
  const ended: [string, string][] = [];
  const deps: WatchesDeps = {
    registry: {
      watches: () => options.watches ?? [],
      spawnWatch: async (spec) => {
        spawned.push(spec);
        throw new Error('not in this test');
      },
      start: () => {},
      endWatch: (id, why) => {
        ended.push([id, why]);
      },
      nextOpenedNs: () => 7n,
      onChange: () => () => {},
    },
    files: { termSock: (id: string) => `/sockets/${id}` } as unknown as WatchesDeps['files'],
    platform: { ...tp.platform, runner },
    serverEnv: { PATH: bin, TMUX: '/tmp/tmux-1000/default,1,0', TMUX_PANE: '%1' },
    coreSoft: null,
    build: 'test-build',
    log: () => {},
    stopping: () => options.stopping ?? false,
    endedAtOnceMs: ENDED_AT_ONCE_MS,
    elsewhere: () => options.elsewhere ?? new Map([[SESSION, { pid: 42, tty: TTY }]]),
    firstSize: () => ({ cols: 90, rows: 20 }),
  };
  return { watches: createWatches(deps), spawned, ended, runner, bin };
}

describe('opening a watch: the refusals', () => {
  test('each in its words, and nothing spawned', async (t) => {
    const cases: [string, Parameters<typeof scripted>[1]][] = [
      [WATCH_OPEN_TEXTS.stopping, { stopping: true }],
      [WATCH_OPEN_TEXTS.notElsewhere, { elsewhere: new Map() }],
      [WATCH_OPEN_TEXTS.noTty, { elsewhere: new Map([[SESSION, { pid: 42, tty: null }]]) }],
      [WATCH_OPEN_TEXTS.noTmux, { tmux: false }],
      [WATCH_OPEN_TEXTS.notPane, { panes: { code: 1, stdout: '' } }],
      [WATCH_OPEN_TEXTS.notPane, { panes: { code: 0, stdout: LINE.replace('14', '3') } }],
    ];
    for (const [error, options] of cases) {
      const s = scripted(t, options);
      assert.deepEqual(await s.watches.open(SESSION), { ok: false, error }, error);
      assert.deepEqual(s.spawned, [], error);
    }
  });

  test('a session watched already: ok, nothing run or spawned', async (t) => {
    const s = scripted(t, {
      watches: [
        {
          id: '0123456789ab',
          sessionId: SESSION,
          target: 'work:0.0',
          state: 'running',
          program: null,
          cols: 90,
          rows: 20,
        },
      ],
    });
    assert.deepEqual(await s.watches.open(SESSION), { ok: true });
    assert.equal(s.runner.calls.length, 0);
    assert.deepEqual(s.spawned, []);
  });
});

test("the spec: tmux by its path, the watch's meta, no lock, no TMUX for tmux or the pane lookup", async (t) => {
  const s = scripted(t);
  await s.watches.open(SESSION);
  const [spec] = s.spawned;
  assert.ok(spec !== undefined);
  const tmux = join(s.bin, 'tmux');
  assert.equal(spec.file, tmux);
  assert.equal(spec.lock, null);
  assert.equal(spec.cwd, '/');
  assert.deepEqual([spec.cols, spec.rows], [90, 20]);
  assert.deepEqual(spec.argv.slice(0, 6), [
    'tmux',
    'new-session',
    '-t',
    '$3',
    '-s',
    `skydeck-watch-${spec.id}`,
  ]);
  assert.deepEqual(spec.meta, {
    kind: 'watch',
    sessionId: SESSION,
    target: 'work:0.0',
    openedNs: '7',
    build: 'test-build',
    dir: '/',
  });
  for (const env of [spec.env, s.runner.calls[0]?.options?.env ?? {}]) {
    assert.equal(env['TMUX'], undefined);
    assert.equal(env['TMUX_PANE'], undefined);
  }
  assert.equal(s.runner.calls[0]?.command, tmux);
});

test('settle ends a watch whose session is not elsewhere at two settles in a row, and only that one', (t) => {
  const watch = (id: string, sessionId: string): WatchInfo => ({
    id,
    sessionId,
    target: 't:0.0',
    state: 'running',
    program: null,
    cols: 1,
    rows: 1,
  });
  const other = '11111111-2222-4333-8444-555555555555';
  const s = scripted(t, {
    watches: [watch('aaaaaaaaaaaa', SESSION), watch('bbbbbbbbbbbb', other)],
  });
  s.watches.settle();
  assert.deepEqual(s.ended, [], 'one miss: perhaps the first refresh after a restart');
  s.watches.settle();
  assert.deepEqual(s.ended, [['bbbbbbbbbbbb', WATCH_OPEN_TEXTS.gone]]);
});

const TMUX = ['/usr/bin/tmux', '/bin/tmux'].find((path) => existsSync(path));

describe('a real watch, on a tmux server of the test', { skip: TMUX === undefined }, () => {
  test('it shows the pane, read-only and ignoring size, leaves the session on its window, drops input, is found again after a restart, and Stop removes its tmux session', async (t) => {
    const box = await registrySandbox(t);
    box.s.link('tmux', 'sh', 'cat');
    const tmuxDir = join(box.s.root, 'tmux');
    mkdirSync(tmuxDir);
    const env = box.s.env({ TMUX_TMPDIR: tmuxDir, SHELL: join(box.s.bin, 'sh') });
    const tmux = (...args: string[]): string =>
      execFileSync(join(box.s.bin, 'tmux'), ['-f', '/dev/null', ...args], {
        env,
        encoding: 'utf8',
      }).trim();
    t.after(() => {
      try {
        tmux('kill-server');
      } catch {
        return;
      }
    });
    tmux('new-session', '-d', '-s', 'dev', '-x', '200', '-y', '50', 'cat');
    tmux('new-window', '-d', '-t', 'dev:1', 'cat');
    const tty = tmux('display', '-p', '-t', 'dev:1.0', '#{pane_tty}');

    const r1 = box.registry();
    const deps = (registry: WatchesDeps['registry']): WatchesDeps => ({
      registry,
      files: box.files,
      platform: box.tp.platform,
      serverEnv: serverEnvironment(env).env,
      coreSoft: null,
      build: 'test-build',
      log: () => {},
      stopping: () => false,
      endedAtOnceMs: ENDED_AT_ONCE_MS,
      elsewhere: () => new Map([[SESSION, { pid: 42, tty }]]),
      firstSize: () => ({ cols: 90, rows: 20 }),
    });
    assert.deepEqual(await createWatches(deps(r1.registry)).open(SESSION), { ok: true });
    const [watch] = r1.registry.watches();
    assert.ok(watch !== undefined);
    assert.equal(watch.target, 'dev:1.0');
    assert.deepEqual(r1.registry.list(), []);
    assert.deepEqual(r1.registry.shells(), []);
    const name = `skydeck-watch-${watch.id}`;

    const m = await attachMirror(r1.registry, box.modules, watch.id);
    tmux('send-keys', '-t', 'dev:1.0', 'shown-in-the-watch');
    await until(() => m.text().includes('shown-in-the-watch'), 'the pane in the watch');
    const flags = tmux('list-clients', '-F', '#{client_session} #{client_flags}');
    assert.match(flags, new RegExp(`^${name} .*ignore-size`, 'm'));
    assert.match(flags, new RegExp(`^${name} .*read-only`, 'm'));
    assert.equal(tmux('show-options', '-v', '-t', `=${name}:`, 'destroy-unattached'), 'on');
    assert.equal(tmux('display', '-p', '-t', `=${name}:`, '#{window_index}'), '1');
    assert.equal(tmux('display', '-p', '-t', '=dev:', '#{window_index}'), '0');

    assert.equal(r1.registry.input(watch.id, new TextEncoder().encode('typed-in-skydeck')), 'ok');
    await m.settled();
    assert.ok(!tmux('capture-pane', '-p', '-t', 'dev:1.0').includes('typed-in-skydeck'));

    await r1.registry.stopAll();
    const r2 = box.registry();
    await r2.registry.rediscover();
    await until(() => r2.registry.watches().length === 1, 'the watch found again');
    assert.equal(r2.registry.watches()[0]?.sessionId, SESSION);

    createWatches(deps(r2.registry)).stop(watch.id);
    await until(() => r2.registry.watches().length === 0, 'the watch ended');
    await until(() => !tmux('ls', '-F', '#{session_name}').includes(name), 'its tmux session gone');
    assert.match(tmux('ls', '-F', '#{session_name}'), /^dev$/m);
  });
});
