// A session that starts other sessions (S2 11.4): who the caller is, the limits in their order, and
// what is stored of who leads whom. Real launches on a fake deck; the hub is a list, and a terminal's
// open() adds one to it, after a wait of its own as the server's has.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Deck } from '../../src/sessions/deck.ts';
import { setLabel } from '../../src/sessions/meta.ts';
import { refresh } from '../../src/sessions/refresh.ts';
import type { LinkRow } from '../../src/store/types.ts';
import type { OpenResult } from '../../src/terminals/types.ts';
import type { TerminalHub, TerminalInfo } from '../../src/window/hub.ts';
import { createLaunches } from '../../src/window/launches.ts';
import type { Launched } from '../../src/window/launches.ts';
import { createLead, LED_KEY, parseLed, rootOf, writeLed } from '../../src/window/lead.ts';
import type { Led } from '../../src/window/lead.ts';
import type { NewRequest } from '../../src/window/protocol.ts';
import { testDeck } from '../helpers/deck.ts';
import type { TestDeck } from '../helpers/deck.ts';
import { S1, S2, S3, SEC, statLine, T0 } from '../helpers/platform.ts';
import { startRunning } from '../helpers/session-files.ts';
import { hookInput, spoolName, spoolText } from '../helpers/spool.ts';

const SIZE = { cols: 80, rows: 24 };
/** The process start of every process here (`startRunning`'s). */
const START = 51234567;
/** The leader's session, its `claude` and its terminal. */
const L = S1;
const L_PID = 5000;
const L_TERM = 'aaaaaaaaaaaa';
/** The command `skydeck new`, run by the leader's shell. */
const COMMAND = 5002;

const CALLER =
  'skydeck cannot tell which session of the window this command belongs to, so it starts nothing';
const CHILD = 'this session was started by another session, so it cannot start sessions itself';
const TAKEN = 'a running session is already called that; choose another label';
const COUNT = (names: string): string =>
  `this session already leads 4 running sessions, the most a session may lead: ${names}. A finished one counts until it is ended: send one of them the work, or ask your user to end one in the window`;

/** A process whose parent is `parent`. */
function process(d: TestDeck, pid: number, parent: number, start = START): void {
  const stat = statLine(pid, start).replace(' S 1 ', ` S ${parent} `);
  d.proc.setProcess(pid, { stat, cmdline: ['x'] });
}

function terminal(id: string, over: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    id,
    slot: null,
    state: 'running',
    expectedSessionId: L,
    sessionId: null,
    kind: 'new',
    label: null,
    dir: '/w',
    program: null,
    openedNs: T0,
    cols: 80,
    rows: 24,
    exit: null,
    notReported: false,
    ...over,
  };
}

interface World {
  d: TestDeck;
  terminals: TerminalInfo[];
  logs: string[];
  opened: string[];
  /** `POST /new` from the command of the process `pid`. */
  start(over?: Partial<NewRequest>, pid?: number): Promise<Launched>;
  /** A child started and in its terminal; its session id, its program's pid and its terminal. */
  child(label: string): Promise<{ id: string; pid: number; term: TerminalInfo }>;
  led(): Led[];
  /** Another server over the same store. */
  restartServer(): void;
}

/** The leader runs L in a terminal of the window; its shell runs the command. */
function world(
  t: TestContext,
  options: {
    answer?: OpenResult;
    memAvailableMb?: number;
    deck?: (deck: Deck) => Deck;
    watches?: TerminalHub['watches'];
  } = {},
): World {
  const d = testDeck(t, {
    config: { claudeCommand: '/opt/claude' },
    memAvailableMb: options.memAvailableMb ?? 8000,
  });
  const deck = options.deck?.(d.deck) ?? d.deck;
  startRunning(d, L, L_PID, { name: 'boss' });
  process(d, L_PID + 1, L_PID); // its shell
  process(d, COMMAND, L_PID + 1);
  const terminals = [terminal(L_TERM, { sessionId: L, program: { pid: L_PID, procStart: START } })];
  const logs: string[] = [];
  const opened: string[] = [];
  const hub = {
    list: () => terminals,
    ...(options.watches === undefined ? {} : { watches: options.watches }),
  };
  const log = (line: string): void => void logs.push(line);
  const launches = createLaunches({
    deck,
    hub: hub as unknown as TerminalHub,
    terminalFor: () => ({
      name: 'window',
      opensTabs: true,
      async open(spec) {
        await new Promise((resolve) => setImmediate(resolve)); // the interop link
        opened.push(spec.sessionId);
        if (options.answer !== undefined) return options.answer;
        const n = opened.length;
        const program = { pid: 6000 + 10 * n, procStart: START };
        process(d, program.pid, 1);
        terminals.push(
          terminal(`bbbbbbbbbb${10 + n}`, {
            expectedSessionId: spec.sessionId,
            label: spec.label,
            program,
          }),
        );
        return { ok: true };
      },
    }),
    log,
  });
  let lead = createLead({ deck, hub, launches, log });
  const w: World = {
    d,
    terminals,
    logs,
    opened,
    start: (over = {}, pid = COMMAND) =>
      lead.start(
        {
          dir: d.sandbox.home,
          label: 'x',
          group: null,
          flags: [],
          caller: { pid, procStart: START },
          ...over,
        },
        SIZE,
      ),
    async child(label) {
      const started = await w.start({ label });
      assert.equal(started.code, 0, started.lines.join('\n'));
      const term = terminals.at(-1);
      assert.ok(started.sessionId !== null && term?.program != null);
      return { id: started.sessionId, pid: term.program.pid, term };
    },
    led: () => parseLed(d.deck.store.getKv(LED_KEY)),
    restartServer() {
      lead = createLead({ deck, hub, launches, log });
    },
  };
  return w;
}

/** The process `pid` moved on to the session `to` (`/clear`): the event waits in the spool. */
function moved(d: TestDeck, pid: number, to: string, source = 'clear', step = 0n): void {
  const fields = {
    event: 'SessionStart' as const,
    timeNs: T0 - 10n * SEC + step * SEC,
    pid,
    input: hookInput('SessionStart', to, { source }),
  };
  writeFileSync(join(d.deck.places.spoolDir, spoolName(fields, 1)), spoolText(fields));
  const live = join(d.deck.places.claudeHome, 'sessions', `${pid}.json`);
  const file = JSON.parse(readFileSync(live, 'utf8')) as Record<string, unknown>;
  writeFileSync(live, JSON.stringify({ ...file, sessionId: to }));
}

/** The session of `term` restarted, or restored: a new terminal and program for the id `id` alone. */
function reopened(w: World, term: TerminalInfo, id: string, pid: number): void {
  const old = term.program?.pid as number;
  w.d.proc.setProcess(old, null);
  rmSync(join(w.d.deck.places.claudeHome, 'sessions', `${old}.json`), { force: true });
  w.terminals.splice(w.terminals.indexOf(term), 1);
  process(w.d, pid, 1);
  w.terminals.push(
    terminal('cccccccccccc', {
      kind: 'resume',
      expectedSessionId: id,
      program: { pid, procStart: START },
    }),
  );
}

/** Refused with `code` and `line`, kind `kind` in the log, and nothing prepared, stored or opened. */
async function refused(
  w: World,
  asked: Promise<Launched>,
  code: number,
  line: string,
  kind: string,
): Promise<void> {
  const before = [w.d.deck.store.allMeta().length, w.led().length, w.opened.length];
  assert.deepEqual(await asked, { code, lines: [line], refused: true, sessionId: null });
  assert.equal(w.logs.at(-1), `new: refused (${kind})`);
  assert.deepEqual(
    [w.d.deck.store.allMeta().length, w.led().length, w.opened.length],
    before,
    'nothing stored or opened',
  );
}

const link = (over: Partial<LinkRow>): LinkRow => ({
  eventId: 1,
  fromSession: S1,
  toSession: S2,
  kind: 'clear',
  timeNs: T0,
  ...over,
});

describe('rootOf', () => {
  test('back through clear and fork, over several links; copy and switch are not followed', () => {
    const root = rootOf([
      link({}),
      link({ eventId: 2, fromSession: S2, toSession: S3, kind: 'fork' }),
    ]);
    assert.deepEqual([S1, S2, S3].map(root), [S1, S1, S1]);
    for (const kind of ['copy', 'switch'] as const) {
      assert.equal(rootOf([link({ kind })])(S2), S2, kind);
    }
  });

  test('of several links to one id the latest counts: by time, then by event', () => {
    const early = link({ eventId: 9 });
    const late = link({ eventId: 2, fromSession: S3, timeNs: T0 + 1n });
    assert.equal(rootOf([late, early])(S2), S3);
    assert.equal(rootOf([early, late])(S2), S3);
    const same = link({ eventId: 10, fromSession: S3 });
    assert.equal(rootOf([same, early])(S2), S3);
    assert.equal(rootOf([early, same])(S2), S3);
  });

  test('a loop of links ends', () => {
    const root = rootOf([link({}), link({ eventId: 2, fromSession: S2, toSession: S1 })]);
    assert.ok([S1, S2].includes(root(S1)));
    assert.equal(rootOf([link({ fromSession: S2 })])(S2), S2);
    // Asked for an id that leads into the loop and is not in it.
    const into = rootOf([
      link({ fromSession: S2, toSession: S1 }),
      link({ eventId: 2 }),
      link({ eventId: 3, toSession: S3 }),
    ]);
    assert.ok([S1, S2].includes(into(S3)));
  });
});

describe('the stored entry', () => {
  const one: Led = { child: S2, leader: S1, term: L_TERM };

  test('what is not well formed is left out', () => {
    for (const text of [null, '', 'x', '{}', '7', 'null']) assert.deepEqual(parseLed(text), []);
    const broken = [
      null,
      7,
      [],
      { ...one, child: 'x' },
      { ...one, leader: 7 },
      { ...one, term: 'x' },
      { child: S2, leader: S1 },
    ];
    assert.deepEqual(parseLed(JSON.stringify([...broken, { ...one, more: 'text' }])), [one]);
  });

  test('keeps the newest 200', (t) => {
    const { store } = testDeck(t).deck;
    const terms = Array.from({ length: 201 }, (_, n) => String(n).padStart(12, '0'));
    writeLed(
      store,
      terms.map((term) => ({ ...one, term })),
    );
    assert.deepEqual(
      parseLed(store.getKv(LED_KEY)).map((led) => led.term),
      terms.slice(1),
    );
  });
});

describe('who the caller is', () => {
  test('a command under the program of a terminal starts a child: label and group stored, the tie written, the flags passed', async (t) => {
    const w = world(t);
    const started = await w.start({ label: 'api', group: 'G', flags: ['--model', 'opus'] });
    assert.equal(started.code, 0);
    const id = started.sessionId as string;
    assert.deepEqual(w.led(), [{ child: id, leader: L, term: L_TERM }]);
    assert.equal(w.d.deck.store.meta(id)?.label, 'api');
    assert.equal(w.d.deck.store.meta(id)?.group, 'G');
    assert.deepEqual(w.logs, []);
  });

  test('the leader is what its terminal shows, else what it was opened for', async (t) => {
    const w = world(t);
    (w.terminals[0] as TerminalInfo).sessionId = null;
    await w.child('a');
    (w.terminals[0] as TerminalInfo).sessionId = S2;
    await w.child('b');
    assert.deepEqual(
      w.led().map((one) => one.leader),
      [L, S2],
    );
  });

  test('outside every terminal, gone, not readable, more than 8 parents up, no caller at all, a terminal that is over: refused', async (t) => {
    const w = world(t);
    process(w.d, 7000, 1); // under init
    process(w.d, 7100, L_PID, START - 1); // started before the program: not its child
    w.d.proc.setProcess(7200, { stat: 'no stat line', cmdline: [] });
    for (let n = 0; n < 9; n++) process(w.d, 7300 + n, n === 0 ? L_PID : 7299 + n);
    for (const pid of [7000, 7100, 7200, 7999]) {
      await refused(w, w.start({ label: 'x' }, pid), 4, CALLER, 'caller');
    }
    await refused(w, w.start({ caller: undefined }), 4, CALLER, 'caller');
    await refused(w, w.start({}, 7308), 4, CALLER, 'caller');
    assert.equal((await w.start({}, 7307)).code, 0, '8 parents up is found');
    const own = w.terminals[0] as TerminalInfo;
    own.exit = { code: 0, signal: null, atNs: String(T0), notStarted: null };
    await refused(w, w.start(), 4, CALLER, 'caller');
  });

  test('a watch of another terminal is no terminal of a session: what runs under its program is refused (S2 7.11)', async (t) => {
    const w = world(t, {
      watches: () => [
        {
          id: 'dddddddddddd',
          sessionId: S3,
          target: 'dev:0.0',
          state: 'running',
          program: { pid: 7400, procStart: START },
          cols: 80,
          rows: 24,
        },
      ],
    });
    process(w.d, 7400, 1);
    process(w.d, 7401, 7400);
    await refused(w, w.start({}, 7401), 4, CALLER, 'caller');
  });
});

describe('a child cannot lead', () => {
  /** The child `a`, its session reported, and the command under its program. */
  async function reported(t: TestContext) {
    const w = world(t);
    const a = await w.child('a');
    startRunning(w.d, a.id, a.pid);
    a.term.sessionId = a.id;
    process(w.d, 8000, a.pid);
    return { w, a };
  }

  test('also before it reported, and with a new server over the same store', async (t) => {
    const { w, a } = await reported(t);
    await refused(w, w.start({}, 8000), 4, CHILD, 'child');
    a.term.sessionId = null;
    await refused(w, w.start({}, 8000), 4, CHILD, 'child');
    w.restartServer();
    await refused(w, w.start({}, 8000), 4, CHILD, 'child');
  });

  for (const source of ['clear', 'fork']) {
    test(`after ${source}, still in the spool: in its terminal, and in a new one opened for the new id alone; counted once`, async (t) => {
      const { w, a } = await reported(t);
      refresh(w.d.deck);
      moved(w.d, a.pid, S2, source);
      a.term.sessionId = S2;
      a.term.expectedSessionId = S2; // no help from the id it was opened for
      await refused(w, w.start({}, 8000), 4, CHILD, 'child');

      reopened(w, a.term, S2, 8100);
      process(w.d, 8101, 8100);
      await refused(w, w.start({}, 8101), 4, CHILD, 'child');
      for (const label of ['b', 'c', 'd']) await w.child(label);
      await refused(w, w.start({ label: 'e' }), 4, COUNT(`${S2.slice(0, 8)}, b, c, d`), 'count');
    });
  }

  test('the child of a stored tie is compared by its root too', async (t) => {
    const w = world(t);
    refresh(w.d.deck);
    moved(w.d, L_PID, S2);
    writeLed(w.d.deck.store, [{ child: S2, leader: S3, term: 'eeeeeeeeeeee' }]);
    await refused(w, w.start(), 4, CHILD, 'child'); // its terminal still shows L
  });

  test('after two /clear', async (t) => {
    const { w, a } = await reported(t);
    moved(w.d, a.pid, S2);
    moved(w.d, a.pid, S3, 'clear', 1n);
    refresh(w.d.deck);
    reopened(w, a.term, S3, 8100);
    process(w.d, 8101, 8100);
    await refused(w, w.start({}, 8101), 4, CHILD, 'child');
  });
});

describe('flags, label and group', () => {
  test('a task and a flag that is not listed: code 2', async (t) => {
    const w = world(t);
    await refused(
      w,
      w.start({ flags: ['do it'] }),
      2,
      'a task cannot be given on the command line: start the session, then send it the task as a message',
      'flags',
    );
    // Judged before the label.
    const both = await w.start({ flags: ['do it'], label: null });
    assert.match(both.lines[0] ?? '', /^a task cannot be given/);
    const other = await w.start({ flags: ['--dangerously-skip-permissions'] });
    assert.match(other.lines[0] ?? '', /^only these flags can be given/);
    assert.equal(other.code, 2);
  });

  test('no label, a bad one, a long one; a bad and a long group', async (t) => {
    const w = world(t);
    for (const [over, line] of [
      [{ label: null }, 'a session started by another session needs a label: --label <text>'],
      [{ label: ' ' }, 'a label cannot be empty'],
      [{ label: 'x'.repeat(81) }, 'a label here has at most 80 characters'],
      [{ group: 'a\nb' }, 'a group must be one line'],
      [{ group: 'x'.repeat(81) }, 'a group here has at most 80 characters'],
    ] as const) {
      await refused(w, w.start(over), 2, line, 'label');
    }
    assert.equal((await w.start({ label: '😀'.repeat(80), group: 'x'.repeat(80) })).code, 0);
  });

  test('a label is taken by a running session, by the name others send to, and by a terminal that has not reported; without regard to case', async (t) => {
    const w = world(t);
    startRunning(w.d, S3, 9000);
    refresh(w.d.deck);
    setLabel(w.d.deck, S3, 'Docs');
    w.terminals.push(terminal('eeeeeeeeeeee', { expectedSessionId: S2, label: 'Tests' }));
    for (const label of ['docs', ' DOCS ', 'Boss', 'tests']) {
      await refused(w, w.start({ label }), 2, TAKEN, 'label');
    }
    // Neither runs any more.
    w.d.proc.setProcess(9000, null);
    (w.terminals.at(-1) as TerminalInfo).state = 'ended';
    assert.equal((await w.start({ label: 'docs' })).code, 0);
    assert.equal((await w.start({ label: 'tests' })).code, 0);
  });

  test('an accent composed or not is the same label', async (t) => {
    const w = world(t);
    await w.child('caf\u00e9');
    await refused(w, w.start({ label: 'Cafe\u0301' }), 2, TAKEN, 'label');
  });

  test('two starts at once with one label: one passes', async (t) => {
    const w = world(t);
    const answers = await Promise.all([w.start({ label: 'a' }), w.start({ label: 'A' })]);
    assert.deepEqual(
      answers.map((one) => one.code),
      [0, 2],
    );
    assert.deepEqual(answers[1]?.lines, [TAKEN]);
    assert.equal(w.opened.length, 1);
  });
});

describe('at most 4 running children', () => {
  test('a fifth is refused with the four, in the order they were started; one ends, it starts', async (t) => {
    const w = world(t);
    const [a] = [await w.child('a'), await w.child('b'), await w.child('c'), await w.child('d')];
    await refused(w, w.start({ label: 'e' }), 4, COUNT('a, b, c, d'), 'count');
    w.restartServer();
    await refused(w, w.start({ label: 'e' }), 4, COUNT('a, b, c, d'), 'count');
    a.term.state = 'ended';
    assert.equal((await w.start({ label: 'e' })).code, 0);
    await refused(w, w.start({ label: 'f' }), 4, COUNT('b, c, d, e'), 'count');
  });

  test('a child that runs outside the window counts, by its present label; without one, by the name others send to', async (t) => {
    const w = world(t);
    const [a, b] = [await w.child('a'), await w.child('b')];
    await w.child('c');
    await w.child('d');
    for (const one of [a, b]) {
      startRunning(w.d, one.id, one.pid);
      one.term.state = 'ended';
    }
    refresh(w.d.deck);
    setLabel(w.d.deck, a.id, 'renamed');
    setLabel(w.d.deck, b.id, null);
    await refused(w, w.start({ label: 'e' }), 4, COUNT('renamed, demo name, c, d'), 'count');
  });

  test('a child after its own /clear: by the label its terminal was opened with, then by the name others send to, then by its short id', async (t) => {
    const w = world(t);
    const a = await w.child('a');
    for (const label of ['b', 'c', 'd']) await w.child(label);
    startRunning(w.d, a.id, a.pid, { name: 'sent\x1b[31m-to' });
    refresh(w.d.deck);
    moved(w.d, a.pid, S2);
    a.term.sessionId = S2;
    const fifth = async (name: string): Promise<void> =>
      refused(w, w.start({ label: 'e' }), 4, COUNT(`${name}, b, c, d`), 'count');
    await fifth('a');
    a.term.label = null;
    await fifth('sent-to');
    const live = join(w.d.deck.places.claudeHome, 'sessions', `${a.pid}.json`);
    const file = JSON.parse(readFileSync(live, 'utf8')) as Record<string, unknown>;
    writeFileSync(live, JSON.stringify({ ...file, name: undefined }));
    await fifth(S2.slice(0, 8));
  });

  test('a terminal without a label, and one with an escape sequence, are named safely', async (t) => {
    const w = world(t);
    const [a, b] = [await w.child('a'), await w.child('b')];
    await w.child('c');
    await w.child('d');
    a.term.label = null;
    b.term.label = 'b\x1b[31mred\x07';
    await refused(w, w.start({ label: 'e' }), 4, COUNT(`${a.id.slice(0, 8)}, bred, c, d`), 'count');
  });

  test('two starts at once with three children: one passes, and the other names it', async (t) => {
    const w = world(t);
    for (const label of ['a', 'b', 'c']) await w.child(label);
    const answers = await Promise.all([w.start({ label: 'd' }), w.start({ label: 'e' })]);
    assert.deepEqual(
      answers.map((one) => one.code),
      [0, 4],
    );
    assert.deepEqual(answers[1]?.lines, [COUNT('a, b, c, d')]);
    assert.equal(w.opened.length, 4);
  });

  test('more than 4, brought back by a resume, is said as it is', async (t) => {
    const w = world(t);
    const a = await w.child('a');
    for (const label of ['b', 'c', 'd']) await w.child(label);
    a.term.state = 'ended';
    await w.child('e');
    a.term.state = 'running';
    const answer = await w.start({ label: 'f' });
    assert.match(
      answer.lines[0] ?? '',
      /leads 5 running sessions, more than the 4 a session may lead: a, b, c, d, e\./,
    );
  });

  test('the leader after /clear: its children count in its terminal and in one opened for the new id alone', async (t) => {
    const w = world(t);
    for (const label of ['a', 'b', 'c', 'd']) await w.child(label);
    refresh(w.d.deck);
    moved(w.d, L_PID, S2);
    const own = w.terminals[0] as TerminalInfo;
    own.sessionId = S2;
    own.expectedSessionId = S2;
    await refused(w, w.start({ label: 'e' }), 4, COUNT('a, b, c, d'), 'count');
    reopened(w, own, S2, 8100);
    process(w.d, 8101, 8100);
    await refused(w, w.start({ label: 'e' }, 8101), 4, COUNT('a, b, c, d'), 'count');
  });

  test('the terminal that shows another session now still leads those it started', async (t) => {
    const w = world(t);
    const own = w.terminals[0] as TerminalInfo;
    own.sessionId = S2;
    for (const label of ['a', 'b', 'c', 'd']) await w.child(label);
    own.sessionId = S3;
    await refused(w, w.start({ label: 'e' }), 4, COUNT('a, b, c, d'), 'count');
  });

  test('the children of another leader do not count', async (t) => {
    const w = world(t);
    for (const label of ['a', 'b', 'c', 'd']) await w.child(label);
    startRunning(w.d, S3, 9000);
    process(w.d, 9001, 9000);
    w.terminals.push(
      terminal('eeeeeeeeeeee', {
        expectedSessionId: S3,
        sessionId: S3,
        program: { pid: 9000, procStart: START },
      }),
    );
    assert.equal((await w.start({ label: 'e' }, 9001)).code, 0);
  });

  test('a broken entry counts nobody and is written anew', async (t) => {
    const w = world(t);
    w.d.deck.store.setKv(LED_KEY, 'not json');
    await w.child('a');
    assert.equal(w.led().length, 1);
  });
});

test('memory exactly at restoreMinFreeMb is enough', async (t) => {
  const w = world(t, { memAvailableMb: 4096 });
  assert.equal(w.d.deck.config.restoreMinFreeMb, 4096);
  assert.equal((await w.start()).code, 0);
});

test('not enough memory: refused, with the numbers', async (t) => {
  const w = world(t, { memAvailableMb: 100 });
  const { restoreMinFreeMb } = w.d.deck.config;
  await refused(
    w,
    w.start(),
    4,
    `only 100 MiB of memory available, less than restoreMinFreeMb (${restoreMinFreeMb} MiB); nothing was started`,
    'memory',
  );
});

describe('a start that fails', () => {
  test('gives its reason and no command; no label is left, and the label is free again', async (t) => {
    const w = world(t, { answer: { ok: false, error: 'no keeper', timedOut: false } });
    for (let n = 0; n < 2; n++) {
      assert.deepEqual(await w.start({ label: 'a' }), {
        code: 1,
        lines: ['skydeck: no keeper'],
        refused: false,
        sessionId: null,
      });
    }
    assert.deepEqual(w.d.deck.store.allMeta(), []);
  });

  test('the tie cannot be written: thrown on, nothing opened, no label left, and the label is free again', async (t) => {
    let broken = true;
    const w = world(t, {
      deck: (deck) => ({
        ...deck,
        store: new Proxy(deck.store, {
          get(store, name) {
            const value: unknown = Reflect.get(store, name, store);
            if (typeof value !== 'function') return value;
            return (...args: unknown[]): unknown => {
              if (broken && name === 'setKv' && args[0] === LED_KEY) throw new TypeError('full');
              return (value as (...args: unknown[]) => unknown).apply(store, args);
            };
          },
        }),
      }),
    });
    await assert.rejects(w.start({ label: 'a' }), TypeError);
    assert.deepEqual(w.opened, []);
    assert.deepEqual(w.d.deck.store.allMeta(), []);
    broken = false;
    assert.equal((await w.start({ label: 'a' })).code, 0);
  });
});
