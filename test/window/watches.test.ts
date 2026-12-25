// Watching a session that runs in another terminal's tmux pane (S2 7.11), against a scripted tmux
// and registry: the pane found from the session's terminal device, the tmux client's arguments, the
// refusals and their words, the spec the server writes, the end rule. On a real tmux:
// watches-tmux.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { RunResult } from '../../src/platform/types.ts';
import type { WatchSpec } from '../../src/window/frames.ts';
import type { WatchInfo } from '../../src/window/hub.ts';
import { ENDED_AT_ONCE_MS } from '../../src/window/shells.ts';
import {
  createWatches,
  paneOfTty,
  showsPaneOf,
  tmuxProgram,
  tooOldTmux,
  WATCH_OPEN_TEXTS,
  WATCH_SESSION_PREFIX,
  watchArgv,
} from '../../src/window/watches.ts';
import type { WatchesDeps } from '../../src/window/watches.ts';
import { SESSION } from '../helpers/keeper.ts';
import { fakeRunner, runResult, testPlatform } from '../helpers/platform.ts';
import { tmuxTests } from '../helpers/tmux.ts';

const TTY = '/dev/pts/14';
const LINE = `${TTY}:$3:@7:1:0:0:work`;

describe('paneOfTty: the pane of a terminal device', () => {
  test("the pane's session id, window and target", () => {
    assert.deepEqual(paneOfTty(`/dev/pts/2:$1:@1:1:0:0:other\n${LINE}\n`, TTY), {
      sessionId: '$3',
      windowId: '@7',
      target: 'work:0.0',
    });
    assert.deepEqual(paneOfTty(`${TTY}:$3:@12:0:4:2:my work, "quoted" $(x)`, TTY), {
      sessionId: '$3',
      windowId: '@12',
      target: 'my work, "quoted" $(x):4.2',
    });
  });

  test('a session skydeck grouped for a watch is skipped', () => {
    const grouped = `${TTY}:$9:@7:1:0:0:skydeck-watch-0123456789ab`;
    assert.equal(paneOfTty(`${grouped}\n${LINE}`, TTY)?.sessionId, '$3');
  });

  test('no pane of that device, nothing, or a line that is not one: none', () => {
    for (const stdout of [
      LINE.replace('14', '15'),
      '',
      'no server running',
      `${TTY}:x:@7:1:0:0:n`,
      `${TTY}:$3:7:1:0:0:n`,
      `${TTY}:$3:@7:1:0:0:`,
      `${TTY}_$3_@7_1_0_0_work`,
    ]) {
      assert.equal(paneOfTty(stdout, TTY), null, stdout);
    }
  });
});

test('showsPaneOf: the pane is in the window the watch shows, and in a session that is not a watch', () => {
  const name = 'skydeck-watch-0123456789ab';
  const watch = (window: string, active: 0 | 1, tty = TTY): string =>
    `${tty}:$9:${window}:${active}:0:0:${name}`;
  const cases: [string, string[], boolean][] = [
    ['as it opened', [LINE, watch('@7', 1)], true],
    ['the user looks at another window', [LINE.replace(':1:', ':0:'), watch('@7', 1)], true],
    ["the user's session killed: only the watch has the pane", [watch('@7', 1)], false],
    ['only another watch has it', [LINE.replace('work', 'skydeck-watch-b'), watch('@7', 1)], false],
    ['moved to another window', [LINE.replace('@7', '@8'), watch('@7', 1, '/dev/pts/2')], false],
    ['the watch shows another window', [LINE, watch('@7', 0), watch('@8', 1, '/dev/pts/2')], false],
    ['no session of the watch', [LINE], false],
    ['the pane is gone', [watch('@7', 1, '/dev/pts/2')], false],
  ];
  for (const [what, lines, expected] of cases) {
    assert.equal(showsPaneOf(lines.join('\n'), name, TTY), expected, what);
  }
});

test('tooOldTmux: a release before 3.2 is named with the one needed; a text that names no release is not refused', () => {
  for (const version of ['tmux 3.1c', 'tmux 2.9a', 'tmux 3.0', 'tmux 1.8\n']) {
    assert.equal(
      tooOldTmux(version),
      `watching needs tmux 3.2 or newer; this one is ${version.slice(5).trim()}`,
    );
  }
  for (const version of [
    ...['tmux 3.2', 'tmux 3.2a', 'tmux 3.10', 'tmux 4.0'],
    ...['tmux next-3.1', 'tmux openbsd-7.4', 'tmux master', ''],
  ]) {
    assert.equal(tooOldTmux(version), null, version);
  }
});

test("watchArgv: no server started, the pane's window checked first, a grouped session, read-only and without a say in the size, gone with its client and never shown another, on the pane's window by its id; no pane selected", () => {
  assert.deepEqual(
    watchArgv({ sessionId: '$3', windowId: '@7', target: 'work:2.0' }, 'skydeck-watch-ab').join(
      ' ',
    ),
    'tmux -N -u has-session -t $3:@7' +
      ' ; new-session -t $3 -s skydeck-watch-ab -f read-only,ignore-size' +
      ' ; set-option -t =skydeck-watch-ab: detach-on-destroy on' +
      ' ; set-option -t =skydeck-watch-ab: destroy-unattached on' +
      ' ; select-window -t =skydeck-watch-ab:@7',
  );
});

test('tmuxProgram: the first executable tmux in an absolute folder of PATH', (t) => {
  const tp = testPlatform(t);
  const plain = join(tp.sandbox.root, 'plain');
  const good = join(tp.sandbox.root, 'good');
  const folder = join(tp.sandbox.root, 'folder');
  mkdirSync(plain);
  mkdirSync(join(folder, 'tmux'), { recursive: true });
  mkdirSync(good);
  writeFileSync(join(plain, 'tmux'), '', { mode: 0o644 });
  writeFileSync(join(good, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  const files = tp.platform.files;
  assert.equal(tmuxProgram(`relative:${plain}:${folder}:${good}`, files), join(good, 'tmux'));
  assert.equal(tmuxProgram(plain, files), null);
  assert.equal(tmuxProgram(undefined, files), null);
});

const ID = '0123456789ab';
const OTHER = '11111111-2222-4333-8444-555555555555';

const watchInfo = (id: string, sessionId: string, over: Partial<WatchInfo> = {}): WatchInfo => ({
  id,
  sessionId,
  target: 'work:0.0',
  state: 'running',
  program: { pid: 4242, procStart: 1 },
  cols: 90,
  rows: 20,
  ...over,
});

/** createWatches over a registry that records every spawn and a runner that answers for tmux. */
function scripted(
  t: Parameters<typeof testPlatform>[0],
  options: {
    elsewhere?: () => Map<string, { pid: number; tty: string | null }>;
    /** The answer to `tmux -V` (default: 3.4). */
    version?: Partial<RunResult>;
    /** The answer to `tmux list-panes` (default: LINE). */
    panes?: () => Partial<RunResult> | Promise<Partial<RunResult>>;
    watches?: () => WatchInfo[];
    stopping?: () => boolean;
    tmux?: boolean;
    spawnWatch?: WatchesDeps['registry']['spawnWatch'];
  } = {},
) {
  const tp = testPlatform(t);
  const bin = join(tp.sandbox.root, 'tmux-bin');
  mkdirSync(bin);
  if (options.tmux !== false) writeFileSync(join(bin, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  const runner = fakeRunner(async ({ args }) =>
    runResult(
      args[0] === '-V'
        ? { code: 0, stdout: 'tmux 3.4\n', ...options.version }
        : { code: 0, ...((await options.panes?.()) ?? { stdout: LINE }) },
    ),
  );
  const spawned: WatchSpec[] = [];
  const ended: [string, string][] = [];
  const deps: WatchesDeps = {
    registry: {
      watches: () => (options.watches?.() ?? []).filter(({ id }) => ended.every(([e]) => e !== id)),
      spawnWatch: async (spec, whenEnded) => {
        spawned.push(spec);
        if (options.spawnWatch !== undefined) return options.spawnWatch(spec, whenEnded);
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
    stopping: () => options.stopping?.() ?? false,
    endedAtOnceMs: ENDED_AT_ONCE_MS,
    elsewhere: options.elsewhere ?? (() => new Map([[SESSION, { pid: 42, tty: TTY }]])),
    firstSize: () => ({ cols: 90, rows: 20 }),
  };
  return { watches: createWatches(deps), spawned, ended, runner, bin };
}

/** Lets what a settle started (its look) come to its end. */
const looked = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('opening a watch: the refusals', () => {
  test('each in its words, and nothing spawned', async (t) => {
    const late = { code: null, timedOut: true };
    const cases: [string, Parameters<typeof scripted>[1]][] = [
      [WATCH_OPEN_TEXTS.notElsewhere, { elsewhere: () => new Map() }],
      [WATCH_OPEN_TEXTS.noTty, { elsewhere: () => new Map([[SESSION, { pid: 42, tty: null }]]) }],
      [WATCH_OPEN_TEXTS.noTmux, { tmux: false }],
      [
        'watching needs tmux 3.2 or newer; this one is 3.1c',
        { version: { stdout: 'tmux 3.1c\n' } },
      ],
      [WATCH_OPEN_TEXTS.noAnswer, { version: late }],
      [WATCH_OPEN_TEXTS.noAnswer, { panes: () => late }],
      [WATCH_OPEN_TEXTS.notPane, { panes: () => ({ code: 1, stdout: LINE }) }],
      [WATCH_OPEN_TEXTS.notPane, { panes: () => ({ stdout: LINE.replace('14', '3') }) }],
      [WATCH_OPEN_TEXTS.notPane, { panes: () => Promise.reject(new Error('EMFILE')) }],
    ];
    for (const [error, options] of cases) {
      const s = scripted(t, options);
      assert.deepEqual(await s.watches.open(SESSION), { ok: false, error }, error);
      assert.deepEqual(s.spawned, [], error);
    }
  });

  test('a server that stops: at the press nothing is run; while tmux is asked nothing is spawned', async (t) => {
    const refused = { ok: false, error: WATCH_OPEN_TEXTS.stopping };
    const before = scripted(t, { stopping: () => true });
    assert.deepEqual(await before.watches.open(SESSION), refused);
    assert.equal(before.runner.calls.length, 0);

    let stopping = false;
    const during = scripted(t, {
      stopping: () => stopping,
      panes: () => {
        stopping = true;
        return { stdout: LINE };
      },
    });
    assert.deepEqual(await during.watches.open(SESSION), refused);
    assert.deepEqual(during.spawned, []);
  });

  test('endAll ends every watch and says how many; from then on none is opened, one being opened neither; those found later are ended', async (t) => {
    const refused = { ok: false, error: WATCH_OPEN_TEXTS.stopping };
    let watches = [watchInfo(ID, SESSION), watchInfo('aaaaaaaaaaaa', OTHER)];
    const s = scripted(t, { watches: () => watches });
    s.watches.found();
    assert.deepEqual(s.ended, [], 'nothing was asked for yet');
    assert.equal(s.watches.endAll(), 2);
    const why = WATCH_OPEN_TEXTS.stopping;
    assert.deepEqual(s.ended, [
      [ID, why],
      ['aaaaaaaaaaaa', why],
    ]);
    assert.equal(s.watches.endAll(), 0);
    assert.deepEqual(await s.watches.open(SESSION), refused);
    assert.equal(s.runner.calls.length, 0);
    watches = [watchInfo('bbbbbbbbbbbb', SESSION)];
    s.watches.found();
    assert.deepEqual(s.ended.at(-1), ['bbbbbbbbbbbb', why]);

    const during = scripted(t, {
      panes: () => {
        during.watches.endAll();
        return { stdout: LINE };
      },
    });
    assert.deepEqual(await during.watches.open(SESSION), refused);
    assert.deepEqual(during.spawned, []);
  });

  test('every call of tmux has a time limit and an output limit', async (t) => {
    const s = scripted(t);
    await s.watches.open(SESSION);
    assert.equal(s.runner.calls.length, 2);
    for (const { options } of s.runner.calls) {
      assert.equal(options?.timeoutMs, 3000);
      assert.equal(options?.maxOutputBytes, 256 * 1024);
    }
  });

  test('a version text that names no release, or a `tmux -V` that fails, opens the watch', async (t) => {
    for (const version of [{ stdout: 'tmux next-3.5\n' }, { code: 1, stdout: '' }]) {
      const s = scripted(t, { version });
      await s.watches.open(SESSION);
      assert.equal(s.spawned.length, 1, JSON.stringify(version));
    }
  });

  test("a watch that ends while it opens: tmux's own end, that the pane went, or that the server stops, each only when it is known", async (t) => {
    const elsewhere = { stdout: LINE.replace('@7', '@8') };
    const late = { code: null, timedOut: true };
    const ended = 'the watch ended at once (status 1)';
    const cases: [string, Partial<RunResult>, { ran?: false; stops?: true }, string][] = [
      ['the pane where it was', { stdout: LINE }, {}, ended],
      ['the pane gone', { stdout: '' }, {}, WATCH_OPEN_TEXTS.went],
      ['the pane moved', elsewhere, {}, WATCH_OPEN_TEXTS.went],
      ['no answer to the second look', late, {}, ended],
      ['its client never ran', { stdout: '' }, { ran: false }, WATCH_OPEN_TEXTS.didNotStart],
      ['the server stops', { stdout: '' }, { stops: true }, WATCH_OPEN_TEXTS.stopping],
    ];
    for (const [name, second, { ran, stops }, error] of cases) {
      let looks = 0;
      let stopping = false;
      const s = scripted(t, {
        panes: () => (looks++ === 0 ? { stdout: LINE } : second),
        stopping: () => stopping,
        spawnWatch: (spec, whenEnded) => {
          stopping = stops === true;
          const notStarted = ran === false ? 'spawn-failed' : null;
          whenEnded?.({ code: 1, signal: null, atNs: '0', notStarted });
          return Promise.resolve(watchInfo(spec.id, SESSION));
        },
      });
      assert.deepEqual(await s.watches.open(SESSION), { ok: false, error }, name);
    }
  });

  test("a keeper that cannot start: the answer is its error's words", async (t) => {
    const s = scripted(t);
    assert.deepEqual(await s.watches.open(SESSION), { ok: false, error: 'not in this test' });
    assert.equal(s.spawned.length, 1);
  });

  test('a session watched already: ok, nothing run or spawned; one that came while tmux was asked: ok, none spawned', async (t) => {
    const s = scripted(t, { watches: () => [watchInfo(ID, SESSION)] });
    assert.deepEqual(await s.watches.open(SESSION), { ok: true });
    assert.equal(s.runner.calls.length, 0);
    assert.deepEqual(s.spawned, []);

    let watches: WatchInfo[] = [];
    const meanwhile = scripted(t, {
      watches: () => watches,
      panes: () => {
        watches = [watchInfo(ID, SESSION)];
        return { stdout: LINE };
      },
    });
    assert.deepEqual(await meanwhile.watches.open(SESSION), { ok: true });
    assert.deepEqual(meanwhile.spawned, []);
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
  assert.deepEqual(
    spec.argv,
    watchArgv(
      { sessionId: '$3', windowId: '@7', target: 'work:0.0' },
      `${WATCH_SESSION_PREFIX}${spec.id}`,
    ),
  );
  assert.deepEqual(spec.meta, {
    kind: 'watch',
    sessionId: SESSION,
    target: 'work:0.0',
    openedNs: '7',
    build: 'test-build',
    dir: '/',
  });
  for (const env of [spec.env, ...s.runner.calls.map((call) => call.options?.env ?? {})]) {
    assert.equal(env['TMUX'], undefined);
    assert.equal(env['TMUX_PANE'], undefined);
  }
  assert.ok(s.runner.calls.every((call) => call.command === tmux));
});

describe('the end rule', () => {
  const shown = `${LINE}\n${TTY}:$9:@7:1:0:0:${WATCH_SESSION_PREFIX}${ID}`;

  test('a watch whose session is not elsewhere at two settles in a row is ended, and only that one', (t) => {
    const s = scripted(t, {
      watches: () => [watchInfo(ID, SESSION), watchInfo('bbbbbbbbbbbb', OTHER)],
    });
    s.watches.settle();
    assert.deepEqual(s.ended, [], 'one miss: perhaps the first refresh after a restart');
    s.watches.settle();
    assert.deepEqual(s.ended, [['bbbbbbbbbbbb', WATCH_OPEN_TEXTS.gone]]);
  });

  test('a session seen again between two misses is not ended', (t) => {
    let there = false;
    const s = scripted(t, {
      elsewhere: () => (there ? new Map([[SESSION, { pid: 42, tty: TTY }]]) : new Map()),
      watches: () => [watchInfo(ID, SESSION)],
    });
    for (const now of [false, true, false]) {
      there = now;
      s.watches.settle();
    }
    assert.deepEqual(s.ended, []);
    s.watches.settle();
    assert.deepEqual(s.ended, [[ID, WATCH_OPEN_TEXTS.gone]]);
  });

  test("the session's pane not in the window the watch shows at two looks in a row: ended; seen between, or a look that failed, was cut off or did not answer: not", async (t) => {
    let answer: Partial<RunResult> | null = { stdout: shown };
    const s = scripted(t, {
      watches: () => [watchInfo(ID, SESSION)],
      panes: () => answer ?? Promise.reject(new Error('EMFILE')),
    });
    const look = async (next: Partial<RunResult> | null): Promise<void> => {
      answer = next;
      s.watches.settle();
      await looked();
    };
    const gone = { stdout: LINE };
    await look(gone);
    await look({ stdout: shown });
    await look(gone);
    for (const nothing of [
      { code: 1, stdout: '' },
      { code: null, timedOut: true },
      { stdout: `${LINE}\n${'x'.repeat(256 * 1024)}`.slice(0, 256 * 1024) },
      null,
    ]) {
      await look(nothing);
      await look(nothing);
    }
    assert.deepEqual(s.ended, []);
    await look(gone);
    assert.deepEqual(s.ended, [[ID, WATCH_OPEN_TEXTS.paneGone]]);
  });

  test('one look at a time, never waited for; none without a watch that runs, and none once the server stops', async (t) => {
    let answer = (_: Partial<RunResult>): void => {};
    let watches: WatchInfo[] = [];
    let stopping = false;
    const s = scripted(t, {
      watches: () => watches,
      stopping: () => stopping,
      panes: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    s.watches.settle();
    await looked();
    watches = [watchInfo(ID, SESSION, { state: 'starting', program: null })];
    s.watches.settle();
    await looked();
    assert.equal(s.runner.calls.length, 0, 'nothing to look at');

    watches = [watchInfo(ID, SESSION)];
    for (let n = 0; n < 3; n++) {
      s.watches.settle();
      await looked();
    }
    assert.equal(s.runner.calls.length, 1, 'the first look still runs');
    answer({ stdout: LINE });
    await looked();
    s.watches.settle();
    await looked();
    assert.equal(s.runner.calls.length, 2);
    stopping = true;
    answer({ stdout: LINE }); // the second miss, answered to a server that stops
    await looked();
    assert.deepEqual(s.ended, []);
    s.watches.settle();
    await looked();
    assert.equal(s.runner.calls.length, 2);
  });
});

test('the tests on a real tmux: run with one, skipped without, failed without on CI', () => {
  assert.equal(tmuxTests(true, 'true'), 'run');
  assert.equal(tmuxTests(true, undefined), 'run');
  assert.equal(tmuxTests(false, undefined), 'skip');
  assert.equal(tmuxTests(false, 'false'), 'skip');
  assert.equal(tmuxTests(false, 'true'), 'fail');
  assert.equal(tmuxTests(false, '1'), 'fail');
});
