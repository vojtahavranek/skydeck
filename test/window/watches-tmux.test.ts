// A real watch (S2 7.11) on a tmux server of the test's own (test/helpers/tmux.ts), with real
// keepers: what it shows, what it leaves alone, each way it ends, and what went away while it
// opened. The rules against a scripted tmux are in watches.test.ts.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Runner } from '../../src/platform/types.ts';
import { serverEnvironment } from '../../src/window/env.ts';
import { ENDED_AT_ONCE_MS } from '../../src/window/shells.ts';
import { createWatches, WATCH_OPEN_TEXTS, WATCH_SESSION_PREFIX } from '../../src/window/watches.ts';
import type { Watches, WatchesDeps } from '../../src/window/watches.ts';
import { SESSION, sleep, until } from '../helpers/keeper.ts';
import { attachMirror, framesSpy, registrySandbox } from '../helpers/registry.ts';
import type { FramesSpy, Mirror, RegistryBox, TestRegistry } from '../helpers/registry.ts';
import { hasTmux, testTmux } from '../helpers/tmux.ts';
import type { TestTmux } from '../helpers/tmux.ts';

interface World {
  box: RegistryBox;
  server: TestTmux;
  tmux: TestTmux['run'];
  r: TestRegistry;
  frames: FramesSpy;
  /** createWatches over `registry`, for the pane `pane` of the session `dev`. */
  over(registry: WatchesDeps['registry']): Watches;
  watches: Watches;
  /** How many `list-panes` were answered. */
  looks(): number;
  /** Runs right before the watch's keeper is spawned: what changed since the pane was found. */
  beforeSpawn(step: () => void | Promise<void>): void;
  opened(): Promise<{ id: string; name: string; mirror: Mirror }>;
}

/** The session `dev` (200 x 50) with `program` in the window `window`, before it plain `cat`s. */
async function world(
  t: TestContext,
  options: { window?: number; program?: string; conf?: string[][]; before?: string[][] } = {},
): Promise<World> {
  const server = testTmux(t);
  const box = await registrySandbox(t);
  server.use(box.s);
  const tmux = server.run;
  const window = options.window ?? 0;
  const program = options.program ?? 'cat';
  for (const args of options.before ?? []) tmux(...args);
  const first = window === 0 ? program : 'cat';
  tmux('new-session', '-d', '-s', 'dev', '-x', '200', '-y', '50', first);
  for (const args of options.conf ?? []) tmux(...args);
  for (let n = 1; n <= window; n++) {
    tmux('new-window', '-d', '-t', `dev:${n}`, n === window ? program : 'cat');
  }
  const tty = tmux('display', '-p', '-t', `dev:${window}.0`, '#{pane_tty}');
  let looks = 0;
  const base = box.tp.platform.runner;
  const runner: Runner = {
    ...base,
    async run(command, args, opts) {
      const answer = await base.run(command, args, opts);
      if (args.includes('list-panes')) looks++;
      return answer;
    },
  };
  let step: () => void | Promise<void> = () => {};
  const over = (registry: WatchesDeps['registry']): Watches =>
    createWatches({
      registry: {
        ...registry,
        async spawnWatch(spec, ended) {
          await step();
          return registry.spawnWatch(spec, ended);
        },
      },
      files: box.files,
      platform: { ...box.tp.platform, runner },
      serverEnv: serverEnvironment(box.s.env(server.env())).env,
      coreSoft: null,
      build: 'test-build',
      log: () => {},
      stopping: () => false,
      endedAtOnceMs: ENDED_AT_ONCE_MS,
      elsewhere: () => new Map([[SESSION, { pid: 42, tty }]]),
      firstSize: () => ({ cols: 90, rows: 20 }),
    });
  const frames = framesSpy(box.tp.platform);
  const r = box.registry({ platform: frames.platform });
  const watches = over(r.registry);
  return {
    box,
    server,
    tmux,
    r,
    frames,
    over,
    watches,
    looks: () => looks,
    beforeSpawn(next) {
      step = next;
    },
    async opened() {
      assert.deepEqual(await watches.open(SESSION), { ok: true });
      const [watch, ...more] = r.registry.watches();
      assert.ok(watch !== undefined);
      assert.deepEqual(more, []);
      const mirror = await attachMirror(r.registry, box.modules, watch.id);
      return { id: watch.id, name: `${WATCH_SESSION_PREFIX}${watch.id}`, mirror };
    },
  };
}

/** What tells a program that its terminal lost the focus. */
const FOCUS_OUT = '\x1b[O';

function screen(mirror: Mirror): string {
  const buffer = mirror.term.buffer.active;
  return Array.from({ length: buffer.length }, (_, y) =>
    buffer.getLine(y)?.translateToString(true),
  ).join('\n');
}

/** The end rule, run until the watch is over (as the server's refreshes do). */
async function settledAway(w: World): Promise<void> {
  await until(() => {
    w.watches.settle();
    return w.r.registry.watches().length === 0;
  }, 'the end rule ended the watch');
}

/** The end rule run until tmux was looked at `n` times more. */
async function settledFor(w: World, n: number): Promise<void> {
  const to = w.looks() + n;
  await until(() => {
    w.watches.settle();
    return w.looks() >= to;
  }, `${n} looks`);
  await sleep(50); // the last look judged
}

describe('a real watch', () => {
  test('it shows the pane, read-only and ignoring size, leaves the session on its window, is found again after a restart, and Stop removes its tmux session', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t, { window: 1 });
    const { r, box, tmux } = w;
    const { id, name, mirror } = await w.opened();
    assert.equal(r.registry.watches()[0]?.target, 'dev:1.0');
    assert.deepEqual(r.registry.list(), []);
    assert.deepEqual(r.registry.shells(), []);
    tmux('send-keys', '-t', 'dev:1.0', 'shown-in-the-watch');
    await until(() => mirror.text().includes('shown-in-the-watch'), 'the pane in the watch');
    const flags = tmux('list-clients', '-F', '#{client_session} #{client_flags}');
    assert.match(flags, new RegExp(`^${name} .*ignore-size`, 'm'));
    assert.match(flags, new RegExp(`^${name} .*read-only`, 'm'));
    assert.equal(tmux('show-options', '-v', '-t', `=${name}:`, 'destroy-unattached'), 'on');
    assert.equal(tmux('display', '-p', '-t', `=${name}:`, '#{window_index}'), '1');
    assert.equal(tmux('display', '-p', '-t', '=dev:', '#{window_index}'), '0');
    await settledFor(w, 3);
    assert.equal(r.registry.watches().length, 1, 'the end rule leaves it');

    await r.registry.stopAll();
    const frames = framesSpy(box.tp.platform);
    const r2 = box.registry({ platform: frames.platform });
    await r2.registry.rediscover();
    await until(() => r2.registry.watches().length === 1, 'the watch found again');
    const [again] = r2.registry.watches();
    assert.deepEqual([again?.sessionId, again?.target], [SESSION, 'dev:1.0']);
    const after = await attachMirror(r2.registry, box.modules, id);
    tmux('send-keys', '-t', 'dev:1.0', 'after-the-restart');
    await until(() => after.text().includes('after-the-restart'), 'the pane after the restart');
    assert.ok(w.frames.inputs(box.files.termSock(id)).includes(FOCUS_OUT), 'told when it opened');
    assert.ok(!frames.inputs(box.files.termSock(id)).includes(FOCUS_OUT), 'and not once more');

    w.over(r2.registry).stop(id);
    assert.deepEqual(r2.registry.watches(), [], 'out of the list at once');
    await until(() => w.server.sessions().join() === 'dev', 'its tmux session gone');
  });

  test('input to it goes no further than the server, and reaches nothing in the pane', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    const { id, mirror } = await w.opened();
    const socket = w.box.files.termSock(id);
    assert.equal(w.r.registry.input(id, new TextEncoder().encode('typed-in-skydeck')), 'ok');
    w.tmux('send-keys', '-t', 'dev:0.0', 'sent-after-it');
    await until(() => mirror.text().includes('sent-after-it'), 'what came after the input');
    assert.ok(!w.tmux('capture-pane', '-p', '-t', 'dev:0.0').includes('typed-in-skydeck'));
    const inputs = w.frames.inputs(socket).join('');
    assert.ok(!inputs.includes('typed-in-skydeck'), 'no input frame to its keeper');
  });

  test('characters beyond ASCII are shown without a UTF-8 locale', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    assert.ok(!('LANG' in w.box.s.env()) && !('LC_ALL' in w.box.s.env()));
    const { mirror } = await w.opened();
    w.tmux('-u', 'send-keys', '-l', '-t', 'dev:0.0', '│ ● čeština');
    await until(() => mirror.text().includes('│ ● čeština'), 'the characters themselves');
  });

  test('two presses at once open one watch', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    assert.deepEqual(await Promise.all([w.watches.open(SESSION), w.watches.open(SESSION)]), [
      { ok: true },
      { ok: true },
    ]);
    assert.equal(w.r.registry.watches().length, 1);
    assert.equal(w.server.sessions().length, 2, 'dev and one watch');
  });

  test("a client of the user's keeps its size, window and pane; the sessions and options are as before once it ended", async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t, { window: 1 });
    const { tmux } = w;
    tmux('split-window', '-d', '-t', 'dev:1', 'cat');
    // The user's client: tmux in a pane of a session of its own.
    const attach = `TMUX= exec ${join(w.box.s.bin, 'tmux')} attach -t dev`;
    tmux('new-session', '-d', '-s', 'outer', '-x', '120', '-y', '31', attach);
    await until(() => tmux('list-clients', '-F', '#{client_session}') === 'dev', 'attached');
    const windows = (): string =>
      tmux(
        ...['list-panes', '-s', '-t', 'dev', '-F'],
        '#{window_index}#{window_active} #{window_width}x#{window_height} #{pane_id}#{pane_active} #{pane_width}x#{pane_height}',
      );
    const facts = (): string =>
      [
        windows(),
        tmux('ls', '-F', '#{session_name} #{session_windows} #{session_attached}'),
        tmux('show-options', '-g'),
        tmux('show-options', '-t', 'dev'),
        tmux('show-options', '-w', '-t', 'dev:1'),
        tmux('show-hooks', '-g'),
      ].join('\n');
    tmux('select-window', '-t', 'dev:1'); // a window takes a client's size once it was shown
    tmux('select-window', '-t', 'dev:0');
    await until(
      () =>
        windows()
          .split('\n')
          .every((one) => one.includes(' 120x30 ')),
      'sized',
    );
    const before = facts();
    const size = windows();

    const { id } = await w.opened();
    w.r.registry.resize(id, 70, 15);
    await until(() => w.r.registry.watches()[0]?.cols === 70, 'the watch resized');
    await sleep(300);
    assert.equal(windows(), size, 'while it is watched');

    w.watches.stop(id);
    await until(() => w.server.sessions().length === 2, 'the watch gone');
    assert.equal(facts(), before);
  });

  test('a program that asks for the focus is told that nobody looks', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t, {
      window: 1,
      program: "printf '\\033[?1004h'; echo asked; exec cat -v",
      conf: [['set-option', '-g', 'focus-events', 'on']],
    });
    const seen = (): string => w.tmux('capture-pane', '-p', '-t', 'dev:1.0').trim();
    await until(() => seen() === 'asked', 'the program has asked for the focus');
    const { id, mirror } = await w.opened();
    await until(() => seen().endsWith('^[[O'), 'told that the focus went');
    const told = seen();
    assert.equal(w.r.registry.input(id, new TextEncoder().encode('\x1b[I')), 'ok');
    await sleep(300);
    assert.equal(seen(), told, "a page's own report of the focus goes nowhere");
    w.tmux('send-keys', '-t', 'dev:1.0', 'more-output');
    await until(() => mirror.text().includes('more-output'), 'output after the first');
    // The other input frames are the screen's answers to what tmux asks its terminal.
    const inputs = w.frames.inputs(w.box.files.termSock(id));
    assert.equal(
      inputs.filter((text) => text === FOCUS_OUT).length,
      1,
      'told once, whatever comes after',
    );
  });
});

describe('a real watch: its ends', () => {
  test('its tmux session killed: the watch ends, and its page is told', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    const { name, mirror } = await w.opened();
    w.tmux('kill-session', '-t', `=${name}`);
    await until(() => w.r.registry.watches().length === 0, 'the watch ended');
    assert.deepEqual(
      mirror.exits.map((one) => one.lost),
      [false],
    );
    assert.deepEqual(w.server.sessions(), ['dev']);
  });

  test('the tmux server gone: the watch ends, and starts none', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    const { mirror } = await w.opened();
    await w.server.kill();
    await until(() => w.r.registry.watches().length === 0, 'the watch ended');
    assert.equal(mirror.exits.length, 1);
    assert.equal(w.server.serverPid(), null);
  });

  test('its keeper killed: no watch and no tmux session of it is left', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    const { id, mirror } = await w.opened();
    w.box.signalKeeper(w.box.keeperOf(id), 'SIGKILL');
    await until(() => w.server.sessions().join() === 'dev', 'its tmux session gone');
    await until(() => w.r.registry.watches().length === 0, 'the watch cleared', 20_000);
    assert.deepEqual(
      mirror.exits.map((one) => one.lost),
      [true],
    );
  });

  test("the user kills the pane's own session: the watch ends, and with it the program", async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    w.tmux('new-session', '-d', '-s', 'keep', 'cat');
    const pid = Number(w.tmux('display', '-p', '-t', 'dev:0.0', '#{pane_pid}'));
    const start = w.box.tp.platform.proc.stat(pid);
    assert.ok(start !== null);
    await w.opened();
    w.tmux('kill-session', '-t', '=dev');
    await settledAway(w);
    await until(() => w.server.sessions().join() === 'keep', 'nothing of the session left');
    await until(() => w.box.tp.platform.proc.stat(pid) === null, 'its program ended');
  });

  test('the pane moved to another window: the watch ends, the pane stays', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    w.tmux('split-window', '-d', '-t', 'dev:0', 'cat');
    const pane = w.tmux('display', '-p', '-t', 'dev:0.0', '#{pane_id}');
    await w.opened();
    w.tmux('break-pane', '-d', '-s', pane);
    await settledAway(w);
    await until(() => w.server.sessions().join() === 'dev', 'its tmux session gone');
    assert.match(w.tmux('list-panes', '-a', '-F', '#{pane_id}'), new RegExp(`^\\${pane}$`, 'm'));
  });

  for (const [what, end] of [
    ["the pane's program ends", (w: World) => w.tmux('send-keys', '-t', 'dev:0.0', 'C-d')],
    [
      "the watch's tmux session is killed",
      (w: World, name: string) => w.tmux('kill-session', '-t', `=${name}`),
    ],
  ] as const) {
    test(`with the user's detach-on-destroy off, ${what}: the watch ends and never shows another session`, async (t) => {
      if (!hasTmux(t)) return;
      const w = await world(t, {
        before: [
          ['new-session', '-d', '-s', 'private', '-x', '100', '-y', '30', 'echo SECRET; exec cat'],
        ],
        conf: [['set-option', '-g', 'detach-on-destroy', 'off']],
      });
      const size = (): string =>
        w.tmux('display', '-p', '-t', '=private:', '#{window_width}x#{window_height}');
      const before = size();
      const { name, mirror } = await w.opened();
      end(w, name);
      await until(() => mirror.exits.length === 1, 'the watch ended');
      assert.ok(!mirror.text().includes('SECRET'), 'nothing of the other session');
      assert.equal(size(), before);
    });
  }
});

describe('a real watch: what went away between the look for the pane and the start', () => {
  const went = { ok: false, error: WATCH_OPEN_TEXTS.went };

  test('its session: refused in plain words, no session made', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    w.tmux('new-session', '-d', '-s', 'keep', 'cat');
    w.beforeSpawn(() => {
      w.tmux('kill-session', '-t', '=dev');
    });
    assert.deepEqual(await w.watches.open(SESSION), went);
    assert.deepEqual(w.server.sessions(), ['keep']);
    assert.deepEqual(w.r.registry.watches(), []);
  });

  test('the tmux server: refused in plain words, none started', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    w.beforeSpawn(() => w.server.kill());
    assert.deepEqual(await w.watches.open(SESSION), went);
    assert.equal(w.server.serverPid(), null);
    assert.deepEqual(w.r.registry.watches(), []);
  });

  test('its window: refused in plain words, no other window shown', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t, { window: 1 });
    w.beforeSpawn(() => {
      w.tmux('kill-window', '-t', 'dev:1');
    });
    assert.deepEqual(await w.watches.open(SESSION), went);
    assert.deepEqual(w.server.sessions(), ['dev']);
  });

  test("another window, with renumber-windows on: the pane's own window is shown", async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t, {
      window: 2,
      program: 'echo THE-PANE; exec cat',
      conf: [['set-option', '-g', 'renumber-windows', 'on']],
    });
    w.tmux('new-window', '-d', '-t', 'dev:3', 'echo ANOTHER; exec cat');
    w.beforeSpawn(() => {
      w.tmux('kill-window', '-t', 'dev:1');
    });
    const { mirror } = await w.opened();
    await until(() => screen(mirror).includes('THE-PANE'), "the pane's window");
    assert.ok(!screen(mirror).includes('ANOTHER'));
  });

  test('a tmux that refuses for another reason: its status is named', async (t) => {
    if (!hasTmux(t)) return;
    const w = await world(t);
    const real = join(w.box.s.bin, 'tmux-real');
    w.box.tp.platform.files.rename(join(w.box.s.bin, 'tmux'), real);
    writeFileSync(
      join(w.box.s.bin, 'tmux'),
      `#!/bin/sh\ncase "$*" in *new-session*) exit 7;; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    assert.deepEqual(await w.watches.open(SESSION), {
      ok: false,
      error: 'the watch ended at once (status 7)',
    });
  });
});
