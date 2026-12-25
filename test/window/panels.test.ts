// The window's panels (S2 7.12) over real folders and a real store, with programs, a clock and
// pages that are fakes: what is started and when, what reaches the page and the program, every end.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { MAX_PANELS } from '../../src/panels/folder.ts';
import { readRecord, setOrigin } from '../../src/panels/record.ts';
import { openStore } from '../../src/store/store.ts';
import type { Store } from '../../src/store/store.ts';
import {
  createPanels,
  GAP_MS,
  GATHER_BYTES,
  MAX_LINE_BYTES,
  panelSession,
} from '../../src/window/panels.ts';
import type { Panels } from '../../src/window/panels.ts';
import type { PanelMessage, PanelSession, PanelView } from '../../src/window/protocol.ts';
import { fakePipes, T0, testPlatform } from '../helpers/platform.ts';
import type { FakeClock, FakePiped, FakePipes } from '../helpers/platform.ts';

const PAGE = '<p>the page</p>';
const SESSION: PanelSession = {
  id: 's1',
  title: 'One',
  folder: '/work',
  group: null,
  state: 'working',
  prs: [],
};

interface World {
  panels: Panels;
  pipes: FakePipes;
  clock: FakeClock;
  store: Store;
  dir: string;
  logs: string[];
  /** What each page got, by its id. */
  sent: { to: string; message: PanelMessage }[];
  /** What `page` got since the last call, without `t`. */
  news(page?: string): Omit<PanelMessage, 't'>[];
  put(name: string, json: unknown, html?: string): void;
  view(name: string): PanelView;
  on(name: string): void;
  /** Writes a panel with a program, turns it on and opens it as `run` 1 of `page`, `a` unless told;
   *  its program. */
  opened(name?: string, page?: string): Promise<FakePiped>;
  program(at?: number): FakePiped;
}

function world(
  t: TestContext,
  start?: (program: FakePiped) => void | Promise<void>,
  fail?: () => void,
): World {
  const { platform, places, clock } = testPlatform(t);
  mkdirSync(places.dataDir, { recursive: true });
  const store = openStore(places.dbPath);
  t.after(() => store.close());
  const pipes = fakePipes(start);
  const dir = places.panelsDir;
  const logs: string[] = [];
  const sent: World['sent'] = [];
  const panels = createPanels({
    files: {
      ...platform.files,
      list(path) {
        fail?.();
        return platform.files.list(path);
      },
    },
    store,
    pipes,
    clock,
    dir,
    homeDir: dirname(dir),
    uid: platform.uid,
    env: { PATH: '/bin', NOT_SET: undefined },
    send(to, message) {
      sent.push({ to, message });
      return true;
    },
    log: (line) => logs.push(line),
  });
  let read = 0;
  const w: World = {
    panels,
    pipes,
    clock,
    store,
    dir,
    logs,
    sent,
    news(page = 'a') {
      const fresh = sent.slice(read);
      read = sent.length;
      return fresh
        .filter(({ to }) => to === page)
        .map(({ message: { t: kind, ...rest } }) => {
          assert.equal(kind, 'panel');
          return rest;
        });
    },
    put(name, json, html = PAGE) {
      mkdirSync(join(dir, name), { recursive: true });
      const text = typeof json === 'string' ? json : JSON.stringify(json);
      writeFileSync(join(dir, name, 'panel.json'), text);
      writeFileSync(join(dir, name, 'panel.html'), html);
    },
    view(name) {
      const view = panels.views().find((one) => one.name === name);
      assert.ok(view !== undefined, name);
      return view;
    },
    on(name) {
      assert.deepEqual(panels.turnOn(name, w.view(name).rev), { ok: true });
    },
    async opened(name = 'p', page = 'a') {
      w.put(name, { title: 'P', program: ['node', 'data.mjs'] });
      w.on(name);
      assert.deepEqual(await panels.open(page, name, 1), { ok: true, html: PAGE, title: 'P' });
      return w.program(pipes.programs.length - 1);
    },
    program(at = 0) {
      const program = pipes.programs[at];
      assert.ok(program !== undefined, `program ${at}`);
      return program;
    },
  };
  return w;
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** A JSON text whose bytes as a string within JSON are `bytes`. */
const lineOf = (bytes: number): string => `"${'x'.repeat(bytes - 6)}"`;

describe('the list of panels', () => {
  test('each with its state, what it runs and where it is from', (t) => {
    const w = world(t);
    w.put('a', { title: 'A\u001b[31m!', program: ['sh', '-c', '\u001b]0;x\u202e'] });
    w.put('b', { title: 'B' });
    w.put('c', '{');
    assert.deepEqual(w.panels.views(), [
      {
        name: 'a',
        title: 'A!',
        state: 'new',
        rev: w.view('a').rev,
        program: ['sh', '-c', '\\u{1b}]0;x\\u{202e}'],
        folder: '~/panels/a',
        from: null,
        problem: null,
      },
      {
        name: 'b',
        title: 'B',
        state: 'new',
        rev: w.view('b').rev,
        program: null,
        folder: '~/panels/b',
        from: null,
        problem: null,
      },
      {
        name: 'c',
        title: 'c',
        state: 'new',
        rev: w.view('c').rev,
        program: null,
        folder: '~/panels/c',
        from: null,
        problem: 'panel.json is not JSON',
      },
    ]);
  });

  test('new, on, off, and changed when its program did; where it was fetched from', (t) => {
    const w = world(t);
    w.put('p', { title: 'P', program: ['a'] });
    w.on('p');
    assert.equal(w.view('p').state, 'on');
    w.put('p', { title: 'P', program: ['b'] });
    assert.equal(w.view('p').state, 'changed');
    w.panels.turnOff('p');
    assert.equal(w.view('p').state, 'off');
    const { ino } = statSync(join(w.dir, 'p'), { bigint: true });
    const from = { repo: 'o/r', commit: '1a2b3c4'.padEnd(40, '0'), atNs: T0, ino };
    setOrigin(w.store, 'p', from);
    assert.equal(w.view('p').from, 'o/r at 1a2b3c4');
    setOrigin(w.store, 'p', { ...from, folder: { name: 'tests', tree: 'b'.repeat(40) } });
    assert.equal(w.view('p').from, 'o/r/tests at 1a2b3c4');
  });

  test('turning on is refused for what was not shown, what has a problem and what is not there', (t) => {
    const w = world(t);
    w.put('p', { title: 'P', program: ['a'] });
    const { rev } = w.view('p');
    w.put('p', { title: 'P', program: ['b'] });
    const changed = 'this panel changed since it was shown; look again';
    assert.deepEqual(w.panels.turnOn('p', rev), { ok: false, error: changed });
    w.put('p', '[]');
    const broken = 'panel.json is not a JSON object';
    assert.deepEqual(w.panels.turnOn('p', w.view('p').rev), { ok: false, error: broken });
    const gone = 'this panel is no longer there';
    assert.deepEqual(w.panels.turnOn('q', rev), { ok: false, error: gone });
    assert.equal(w.store.getKv('panels'), null);
  });

  test('the count is of the last scan; a folder that is gone is forgotten, one not listed is not', (t) => {
    const w = world(t);
    w.panels.scan();
    assert.equal(w.panels.count(), 0);
    w.put('p', { title: 'P' });
    w.put('zz', { title: 'Z' });
    w.on('p');
    w.on('zz');
    w.panels.scan();
    assert.equal(w.panels.count(), 2);
    assert.deepEqual(w.panels.listed(), [
      { name: 'p', title: 'P' },
      { name: 'zz', title: 'Z' },
    ]);
    w.put('Tests', { title: 'cannot be turned on' });
    w.panels.scan();
    assert.equal(w.panels.count(), 3);
    assert.equal(w.panels.listed().length, 2, 'only those that can be opened are offered');
    for (let n = 0; n < MAX_PANELS; n++) mkdirSync(join(w.dir, `b${n}`));
    rmSync(join(w.dir, 'p'), { recursive: true });
    w.panels.scan();
    assert.equal(w.panels.count(), MAX_PANELS);
    assert.deepEqual([...readRecord(w.store).keys()], ['zz'], 'past the limit, but there');
  });

  test('a look that fails is logged once and throws nothing', (t) => {
    let broken = true;
    const w = world(t, undefined, () => {
      if (broken) throw Object.assign(new Error('secret words'), { code: 'EIO' });
    });
    mkdirSync(w.dir, { recursive: true });
    w.panels.scan();
    w.panels.scan();
    assert.equal(w.logs.length, 1);
    assert.match(w.logs[0] ?? '', /EIO/);
    assert.doesNotMatch(w.logs[0] ?? '', /secret/);
    broken = false;
    w.panels.scan();
    broken = true;
    w.panels.scan();
    assert.equal(w.logs.length, 2);
  });
});

describe('opening a panel', () => {
  test('its program starts in its folder, and gets the session first', async (t) => {
    const w = world(t);
    w.panels.session('a', SESSION);
    const program = await w.opened();
    const { command, args, options } = program;
    assert.deepEqual([command, args], ['node', ['data.mjs']]);
    assert.equal(options.cwd, join(w.dir, 'p'));
    assert.deepEqual(options.env, { PATH: '/bin' });
    assert.equal(options.maxLineBytes, MAX_LINE_BYTES);
    assert.deepEqual(program.stdin, [JSON.stringify({ type: 'session', session: SESSION })]);
    assert.deepEqual(w.news(), [{ run: 1, session: SESSION }]);
    assert.ok(w.logs.length > 0);
    assert.doesNotMatch(w.logs.join('\n'), /One|data\.mjs/);
  });

  test('without a program its page is all there is', async (t) => {
    const w = world(t);
    w.put('p', { title: 'P' });
    w.on('p');
    assert.deepEqual(await w.panels.open('a', 'p', 4), { ok: true, html: PAGE, title: 'P' });
    assert.deepEqual(w.pipes.programs, []);
    assert.deepEqual(w.news(), [{ run: 4, session: null }]);
    w.panels.input('a', 4, '1');
  });

  test('new, off, changed, broken or gone: nothing starts, and the first three say `off`', async (t) => {
    const w = world(t);
    const off = { ok: false, error: 'this panel is not turned on', off: true };
    w.put('p', { title: 'P', program: ['a'] });
    assert.deepEqual(await w.panels.open('a', 'p', 1), off);
    w.on('p');
    w.put('p', { title: 'P', program: ['b'] });
    assert.deepEqual(await w.panels.open('a', 'p', 1), off);
    w.on('p');
    w.panels.turnOff('p');
    assert.deepEqual(await w.panels.open('a', 'p', 1), off);
    w.on('p');
    writeFileSync(join(w.dir, 'p', 'panel.html'), Uint8Array.of(0xff));
    const page = { ok: false, error: 'panel.html is not UTF-8', off: false };
    assert.deepEqual(await w.panels.open('a', 'p', 1), page);
    rmSync(join(w.dir, 'p', 'panel.html'));
    const missing = { ok: false, error: 'panel.html is missing', off: false };
    assert.deepEqual(await w.panels.open('a', 'p', 1), missing);
    w.put('p', { title: 'P', program: ['b'] });
    chmodSync(join(w.dir, 'p'), 0o777);
    const unsafe = { ok: false, error: 'the folder can be written by every user', off: false };
    assert.deepEqual(await w.panels.open('a', 'p', 1), unsafe);
    const gone = { ok: false, error: 'this panel is no longer there', off: false };
    assert.deepEqual(await w.panels.open('a', '../p', 1), gone);
    assert.deepEqual(w.pipes.programs, []);
    assert.deepEqual(w.sent, []);
  });

  test('a page has one at a time, two pages have a program each', async (t) => {
    const w = world(t);
    const first = await w.opened('p', 'a');
    const other = await w.opened('p', 'b');
    const second = await w.opened('q', 'a');
    await settle();
    assert.deepEqual([first.ended, other.ended, second.ended], [true, false, false]);
    w.news();
    first.options.onLine('1');
    assert.deepEqual(w.news(), [], 'nothing more of the first');
  });

  for (const [what, end] of [
    ['closed', (w: World) => w.panels.close('a', 1)],
    ['its page gone', (w: World) => w.panels.gone('a')],
    ['turned off', (w: World) => w.panels.turnOff('p')],
    ['the server stopping', (w: World) => w.panels.stop()],
    [
      'opened again',
      (w: World) => {
        void w.panels.open('a', 'none', 2);
      },
    ],
  ] as const) {
    test(`${what} while its program starts: it is killed as it starts`, async (t) => {
      let go = (): void => {};
      const w = world(t, () => new Promise<void>((resolve) => (go = resolve)));
      w.put('p', { title: 'P', program: ['a'] });
      w.on('p');
      const opening = w.panels.open('a', 'p', 1);
      end(w);
      assert.equal(w.program().kills, 0);
      go();
      assert.deepEqual(await opening, { ok: false, error: 'the panel was closed', off: false });
      assert.equal(w.program().kills, 1);
      assert.deepEqual(w.program().stdin, []);
    });
  }

  test('nothing opens once the server stops', async (t) => {
    const w = world(t);
    await w.opened();
    w.panels.stop();
    const answer = await w.panels.open('a', 'p', 2);
    assert.equal(answer.ok, false);
    assert.equal(w.pipes.programs.length, 1);
  });
});

describe('the end of a panel’s program', () => {
  test('by itself: its status or signal and its last words, with the lines that still waited', async (t) => {
    const w = world(t);
    const program = await w.opened();
    program.print('1', '2');
    w.news();
    const stderr = Array.from({ length: 12 }, (_, n) => `line ${n}\u001b[1m`);
    program.end({ code: 3, stderrTail: `${stderr.join('\n')}\n\n${'y'.repeat(300)}\n` });
    const lines = [...stderr.slice(3).map((line) => line.slice(0, -4)), 'y'.repeat(200)];
    assert.deepEqual(w.news(), [
      { run: 1, lines: ['1', '2'], ended: { text: 'the program ended (status 3)', lines } },
    ]);
    w.panels.input('a', 1, '1');
    // The page stays, and follows the session.
    w.panels.got('a', 1);
    w.panels.got('a', 1);
    w.clock.advanceMs(GAP_MS);
    w.panels.session('a', SESSION);
    assert.deepEqual(w.news(), [{ run: 1, session: SESSION }]);
  });

  test('by itself, with more waiting than one message takes: all of it goes with the end', async (t) => {
    const w = world(t);
    const program = await w.opened();
    program.print(lineOf(GATHER_BYTES), '1');
    w.news();
    program.end();
    assert.equal(w.news()[0]?.lines?.length, 2);
  });

  test('by a signal', async (t) => {
    const w = world(t);
    (await w.opened()).end({ code: null, signal: 'SIGSEGV' });
    const ended = { text: 'the program ended (SIGSEGV)', lines: [] };
    assert.deepEqual(w.news().at(-1), { run: 1, ended });
  });

  for (const [code, text] of [
    ['ENOENT', 'the program "node" was not found; the window has the PATH its server started with'],
    ['EACCES', 'the program "node" could not be started (EACCES)'],
  ] as const) {
    test(`it cannot start: ${code}; the page opens all the same`, async (t) => {
      const w = world(t, () => {
        throw Object.assign(new Error('x'), { code });
      });
      await w.opened();
      assert.deepEqual(w.news(), [{ run: 1, session: null, ended: { text, lines: [] } }]);
    });
  }

  test('closed: killed, and nothing more is said; another number closes nothing', async (t) => {
    const w = world(t);
    const program = await w.opened();
    w.news();
    w.panels.close('a', 2);
    w.panels.close('b', 1);
    assert.equal(program.kills, 0);
    w.panels.close('a', 1);
    assert.equal(program.kills, 1);
    await settle();
    assert.equal(program.ended, true);
    assert.deepEqual(w.news(), []);
  });

  test('the page’s end and the server’s stop kill', async (t) => {
    const w = world(t);
    const one = await w.opened('p', 'a');
    const two = await w.opened('p', 'b');
    w.panels.gone('a');
    assert.deepEqual([one.kills, two.kills], [1, 0]);
    w.panels.stop();
    assert.deepEqual([one.kills, two.kills], [1, 1]);
  });

  for (const [what, change, text] of [
    ['turned off', (w) => w.panels.turnOff('p'), 'it was turned off'],
    [
      'another program in panel.json',
      (w) => w.put('p', { title: 'P', program: ['b'] }),
      'it was changed or updated; turn it on again',
    ],
    ['a broken panel.json', (w) => w.put('p', '{'), 'panel.json is not JSON'],
    [
      'its folder gone',
      (w) => renameSync(join(w.dir, 'p'), join(w.dir, '.p')),
      'this panel is no longer there',
    ],
  ] as [string, (w: World) => void, string][]) {
    test(`${what}: killed in every page, which is told`, async (t) => {
      const w = world(t);
      await w.opened('p', 'a');
      await w.opened('p', 'b');
      const other = await w.opened('q', 'c');
      w.panels.scan();
      assert.deepEqual([w.program(0).kills, w.program(1).kills], [0, 0]);
      w.sent.length = 0;
      change(w);
      w.panels.scan();
      assert.deepEqual([w.program(0).kills, w.program(1).kills, other.kills], [1, 1, 0]);
      assert.deepEqual(
        w.sent.map(({ to, message }) => [to, message.ended]),
        [
          ['a', { text, lines: [] }],
          ['b', { text, lines: [] }],
        ],
      );
    });
  }

  test('a changed page and title leave it running', async (t) => {
    const w = world(t);
    const program = await w.opened();
    w.put('p', { title: 'Other', program: ['node', 'data.mjs'] }, '<p>new</p>');
    w.panels.scan();
    assert.equal(program.kills, 0);
  });
});

describe('from the program to the page', () => {
  test('one message at a time, and not more often than the gap', async (t) => {
    const w = world(t);
    const program = await w.opened();
    assert.deepEqual(w.news(), [{ run: 1, session: null }]);
    program.print('1', ' {"a": 2} ');
    w.clock.advanceMs(1000);
    assert.deepEqual(w.news(), [], 'the first is not answered');
    w.panels.got('a', 9);
    w.panels.got('b', 1);
    assert.deepEqual(w.news(), []);
    w.panels.got('a', 1);
    assert.deepEqual(w.news(), [{ run: 1, lines: ['1', ' {"a": 2} '] }]);
    w.panels.got('a', 1);
    program.print('3');
    w.clock.advanceMs(GAP_MS - 1);
    program.print('4');
    assert.deepEqual(w.news(), []);
    w.clock.advanceMs(1);
    assert.deepEqual(w.news(), [{ run: 1, lines: ['3', '4'] }]);
    assert.equal(w.clock.timers(), 0);
  });

  test('a program that prints faster than the page takes waits, and goes on', async (t) => {
    const w = world(t);
    const program = await w.opened();
    const half = lineOf(GATHER_BYTES / 2);
    program.print(half, half);
    assert.equal(program.paused, false, 'exactly the limit');
    program.print('"over"');
    assert.equal(program.paused, true);
    w.news();
    w.clock.advanceMs(GAP_MS);
    w.panels.got('a', 1);
    assert.equal(program.paused, false);
    assert.deepEqual(
      w.news().map((message) => message.lines?.length),
      [2],
      'no more than the limit in one message',
    );
    w.panels.got('a', 1);
    w.clock.advanceMs(GAP_MS);
    assert.deepEqual(w.news(), [{ run: 1, lines: ['"over"'] }]);
  });

  test('a line is counted as it goes out, and one longer than the limit goes alone', async (t) => {
    const w = world(t);
    const program = await w.opened();
    const quotes = JSON.stringify('"'.repeat(GATHER_BYTES / 4));
    program.print(quotes, '1');
    assert.equal(program.paused, true);
    w.news();
    w.clock.advanceMs(GAP_MS);
    w.panels.got('a', 1);
    assert.deepEqual(w.news(), [{ run: 1, lines: [quotes] }]);
  });

  test('what is left out is said, the first of each kind', async (t) => {
    const w = world(t);
    const program = await w.opened();
    w.news();
    program.print('', 'Traceback \u001b[31m(most recent'.padEnd(200, '.'), 'again');
    program.printTooLong();
    program.printTooLong();
    const start = 'Traceback (most recent'.padEnd(80, '.');
    assert.deepEqual(w.news(), [
      { run: 1, note: `a line that is not JSON was left out: ${start}` },
      { run: 1, note: 'a line longer than 256 KB was left out' },
    ]);
  });
});

describe('from the page to the program', () => {
  test('a message is one line, whatever its text; of the page’s opening only', async (t) => {
    const w = world(t);
    const program = await w.opened();
    program.stdin.length = 0;
    w.panels.input('a', 1, '{\n"a":\r\n"x\\ny"}');
    w.panels.input('a', 2, '1');
    w.panels.input('b', 1, '1');
    assert.equal(program.stdin.length, 1);
    assert.doesNotMatch(program.stdin[0] ?? '', /[\r\n]/);
    const said = { type: 'message', message: { a: 'x\ny' } };
    assert.deepEqual(JSON.parse(program.stdin[0] ?? ''), said);
  });

  test('a changed session reaches both once, the same one neither', async (t) => {
    const w = world(t);
    const program = await w.opened();
    w.panels.got('a', 1);
    w.clock.advanceMs(GAP_MS);
    w.news();
    program.stdin.length = 0;
    w.panels.session('a', SESSION);
    w.panels.session('a', { ...SESSION });
    w.panels.session('b', { ...SESSION, title: 'b' });
    assert.deepEqual(program.stdin, [JSON.stringify({ type: 'session', session: SESSION })]);
    assert.deepEqual(w.news(), [{ run: 1, session: SESSION }]);
  });

  test('a program that does not read: a message is dropped and said, the newest session is kept', async (t) => {
    const w = world(t);
    const program = await w.opened();
    w.news();
    program.stdin.length = 0;
    program.full = true;
    w.panels.input('a', 1, '1');
    w.panels.input('a', 1, '2');
    w.panels.session('a', SESSION);
    w.panels.session('a', { ...SESSION, title: 'Two' });
    const note = 'the program does not read its input; a message was left out';
    assert.deepEqual(w.news(), [{ run: 1, note }]);
    program.drain();
    const session = { ...SESSION, title: 'Two' };
    assert.deepEqual(program.stdin, [JSON.stringify({ type: 'session', session })]);
    program.full = true;
    w.panels.input('a', 1, '3');
    program.drain();
    assert.equal(program.stdin.length, 1, 'the session went once');
  });
});

test('a row as a panel is told of it: no times, a terminal that starts is `starting`', () => {
  const pr = { url: 'u', repo: 'o/r', number: 1, title: null, level: 'open', error: null };
  const row = {
    id: 's1',
    title: 'One',
    dir: '/work',
    group: 'G',
    state: 'not-running',
    starting: true,
    sinceNs: '5',
    prs: [{ ...pr, okAtNs: '7' }],
  };
  assert.deepEqual(panelSession(row as never), {
    id: 's1',
    title: 'One',
    folder: '/work',
    group: 'G',
    state: 'starting',
    prs: [{ url: 'u', number: 1, title: null, state: 'open' }],
  });
  assert.equal(panelSession({ ...row, starting: false } as never)?.state, 'not-running');
  assert.equal(panelSession(null), null);
});
