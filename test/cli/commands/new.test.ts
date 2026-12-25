import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { procStartFromStat } from '../../../src/claude/procstat.ts';
import { main } from '../../../src/cli/main.ts';
import { fakeRunner, runResult } from '../../helpers/platform.ts';
import { shellQuote } from '../../../src/text/shell.ts';
import { testDeck } from '../../helpers/deck.ts';
import type { TestDeck } from '../../helpers/deck.ts';
import { runOn, startFakeServe, windowMachine } from '../../helpers/window-machine.ts';
import type { Lines, WindowMachine } from '../../helpers/window-machine.ts';
import { writeWindowConfig } from '../../helpers/window-config.ts';

const USAGE_FIRST_LINE =
  'skydeck new [--label <text>] [--group <text>] [--here | --tab | --window] [-- <claude flags>]\n';
const UUID1 = '00000000-0000-4000-8000-000000000001';

type Options = Parameters<typeof testDeck>[1];

function deck(t: Parameters<typeof testDeck>[0], options: Options = {}): TestDeck {
  return testDeck(t, {
    env: (s) => ({ SKYDECK_HANDOFF: join(s.root, 'handoff') }),
    ...options,
  });
}

const handoffPath = (d: TestDeck): string => join(d.sandbox.root, 'handoff');
const handoff = (d: TestDeck): string => readFileSync(handoffPath(d), 'utf8');

test('new --help prints the usage and exits 0', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--help'], d.ctx), 0);
  assert.ok(d.stdout().startsWith(USAGE_FIRST_LINE), d.stdout());
});

test('new with a label, a group and claude flags hands the command to the launcher', async (t) => {
  const d = deck(t);
  assert.equal(
    await main(['new', '--label', 'fix it', '--group', 'ABC-1', '--', '--model', 'opus'], d.ctx),
    0,
  );
  assert.equal(
    handoff(d),
    `cd -- ${shellQuote(d.platform.cwd)} || exit 1\nexec claude --session-id ${UUID1} -n 'fix it' --model opus\n`,
  );
  const stored = d.deck.store.meta(UUID1);
  assert.equal(stored?.label, 'fix it');
  assert.equal(stored?.group, 'ABC-1');
  assert.equal(d.stderr(), '');
});

test('new without options starts claude with only the new session id', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new'], d.ctx), 0);
  assert.equal(
    handoff(d),
    `cd -- ${shellQuote(d.platform.cwd)} || exit 1\nexec claude --session-id ${UUID1}\n`,
  );
  assert.deepEqual(d.deck.store.allMeta(), []);
});

test('new --label -x is a usage error', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--label', '-x'], d.ctx), 2);
  assert.ok(d.stderr().includes(USAGE_FIRST_LINE), d.stderr());
  assert.equal(existsSync(handoffPath(d)), false);
});

test('new --label=-x is refused and stores nothing', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--label=-x'], d.ctx), 2);
  assert.deepEqual(d.deck.store.allMeta(), []);
  assert.equal(existsSync(handoffPath(d)), false);
});

test('new --here --tab is a usage error', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--here', '--tab'], d.ctx), 2);
});

test('new with a positional argument is a usage error', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', 'prompt'], d.ctx), 2);
});

test('new --tab opens a WezTerm tab in the current directory', async (t) => {
  const d = deck(t, { config: { terminal: 'wezterm' } });
  assert.equal(await main(['new', '--tab', '--', '--model', 'opus'], d.ctx), 0);
  assert.deepEqual(
    d.runner.calls.map((call) => [call.command, ...call.args]),
    [
      [
        'wezterm',
        'cli',
        '--no-auto-start',
        'spawn',
        '--cwd',
        d.platform.cwd,
        '--',
        'claude',
        '--session-id',
        UUID1,
        '--model',
        'opus',
      ],
    ],
  );
});

test('new --tab without a tab adapter prints the command and exits 1', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--tab', '--label', 'fix it'], d.ctx), 1);
  assert.ok(d.stderr().includes('no terminal adapter that opens tabs'), d.stderr());
  assert.ok(
    d
      .stderr()
      .includes(
        `cd -- ${shellQuote(d.platform.cwd)} && claude --session-id ${UUID1} -n 'fix it'\n`,
      ),
    d.stderr(),
  );
});

test('new --tab without a tab adapter keeps the label and group: the printed command may be run', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--tab', '--label', 'fix it', '--group', 'ABC-1'], d.ctx), 1);
  assert.equal(d.deck.store.meta(UUID1)?.label, 'fix it');
  assert.equal(d.deck.store.meta(UUID1)?.group, 'ABC-1');
});

test('new whose tab definitely did not open, with no command printed, removes the label and group it stored', async (t) => {
  const answers = [
    runResult({ code: 1, stderr: 'no window\n' }), // refused
    runResult({ code: null, notFound: true }), // not installed
  ];
  for (const answer of answers) {
    const d = deck(t, { config: { terminal: 'wezterm' } });
    d.platform.runner = fakeRunner(() => answer);
    const args = ['new', '--tab', '--label', 'fix it', '--group', 'ABC-1'];
    assert.equal(await main([...args, '--', '--model', 'op\x1b[31mus'], d.ctx), 1);
    assert.ok(d.stderr().includes('cannot be printed safely'), d.stderr());
    assert.equal(d.deck.store.meta(UUID1), null, d.stderr()); // a session that never existed
    assert.deepEqual(d.deck.store.allMeta(), []);
  }
});

test('new whose tab timed out keeps the label and group even when no command can be printed', async (t) => {
  const d = deck(t, { config: { terminal: 'wezterm' } });
  d.platform.runner = fakeRunner(() => runResult({ code: null, timedOut: true }));
  const args = ['new', '--tab', '--label', 'fix it', '--', '--model', 'op\x1b[31mus'];
  assert.equal(await main(args, d.ctx), 1);
  assert.equal(d.deck.store.meta(UUID1)?.label, 'fix it'); // the tab may have opened
});

test('new -- -r <id> is refused: it would resume a session past the guard', async (t) => {
  const d = deck(t);
  const id = '0b5f3c1e-8d2a-4f6b-9c3d-2e1f0a9b8c7d';
  assert.equal(await main(['new', '--label', 'x', '--', '-r', id], d.ctx), 2);
  assert.ok(d.stderr().startsWith('skydeck: cannot pass -r to claude:'), d.stderr());
  assert.deepEqual(d.deck.store.allMeta(), []);
  assert.equal(existsSync(handoffPath(d)), false);
});

test('new -- -c, a cluster with -c, and --session-id=<uuid> are refused', async (t) => {
  const d = deck(t);
  for (const extra of [['-c'], ['-pc'], [`--session-id=${UUID1}`]]) {
    assert.equal(await main(['new', '--', ...extra], d.ctx), 2, extra.join(' '));
  }
  assert.equal(existsSync(handoffPath(d)), false);
});

test('new -- --from-pr, --fork-session, --prefill-b64=<text> and --teleport are refused too', async (t) => {
  const d = deck(t);
  for (const extra of [
    ['--from-pr', '12'],
    ['--fork-session'],
    ['--prefill-b64=Zml4'],
    ['--teleport'],
  ]) {
    assert.equal(await main(['new', '--', ...extra], d.ctx), 2, extra.join(' '));
    assert.ok(d.stderr().includes('it picks an existing session'), d.stderr());
  }
  assert.equal(existsSync(handoffPath(d)), false);
  assert.deepEqual(d.deck.store.allMeta(), []);
});

test('new -- -n <name> is refused and points to --label', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--', '-n', 'x'], d.ctx), 2);
  assert.ok(d.stderr().startsWith('skydeck: cannot pass -n to claude:'), d.stderr());
  assert.ok(d.stderr().includes('--label'), d.stderr());
  assert.equal(await main(['new', '--label', 'x', '--', '--name=other'], d.ctx), 2);
  assert.deepEqual(d.deck.store.allMeta(), []);
  assert.equal(existsSync(handoffPath(d)), false);
});

test('new -- --worktree starts a session in a new worktree', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--', '--worktree'], d.ctx), 0);
  assert.equal(
    handoff(d),
    `cd -- ${shellQuote(d.platform.cwd)} || exit 1\nexec claude --session-id ${UUID1} --worktree\n`,
  );
  assert.equal(d.stderr(), '');
});

test('new -- -w feat --model x "prompt" passes the flags and the prompt on', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--', '-w', 'feat', '--model', 'x', 'fix the bug'], d.ctx), 0);
  assert.equal(
    handoff(d),
    `cd -- ${shellQuote(d.platform.cwd)} || exit 1\nexec claude --session-id ${UUID1} -w feat --model x 'fix the bug'\n`,
  );
});

test('new -- --model x "prompt" passes the flags and the prompt on', async (t) => {
  const d = deck(t);
  assert.equal(await main(['new', '--', '--model', 'x', 'fix the bug'], d.ctx), 0);
  assert.equal(
    handoff(d),
    `cd -- ${shellQuote(d.platform.cwd)} || exit 1\nexec claude --session-id ${UUID1} --model x 'fix the bug'\n`,
  );
});

test('new --tab that timed out names the new session and prints no command', async (t) => {
  const d = deck(t, { config: { terminal: 'wezterm' } });
  d.platform.runner = fakeRunner(() => runResult({ code: null, timedOut: true }));
  assert.equal(await main(['new', '--tab', '--label', 'fix it'], d.ctx), 1);
  assert.equal(
    d.stderr(),
    'skydeck: wezterm timed out; a tab may have opened\n' +
      `skydeck: the new session's id is ${UUID1}; running skydeck shows whether it started\n`,
  );
  assert.equal(d.deck.store.meta(UUID1)?.label, 'fix it');
});

// ---------------------------------------------------------------------------------------------
// new --window (S2 11.4; plan C3, C11; task 76): the command sends its current directory,
// --label, --group and the words after -- to the window's server (the fake serve of
// test/fixtures/fake-serve, whose parser is the server's) and prepares nothing itself.

const ANSWER = { code: 0, lines: ['skydeck: started a new session'], sessionId: UUID1 };

interface WindowNew {
  m: WindowMachine;
  project: string;
  /** What reached the fake serve's launch (FAKE_SERVE_REQUESTS). */
  requests(): unknown[];
  edgeCalls(): string[][];
  /** `skydeck <argv>` in `project`; the control requests' paths. */
  run(argv: string[], env?: Record<string, string>): Promise<Lines & { asked: string[] }>;
}

/** A window machine, the Edge stub, and the fake serve with `env` answering ANSWER. */
async function windowNew(
  t: TestContext,
  env: Record<string, string> = {},
  readyMs = 20_000,
): Promise<WindowNew> {
  const m = windowMachine(t, {
    env: (s) => ({
      SKYDECK_HANDOFF: join(s.root, 'handoff'),
      SKYDECK_TEST_WINDOW_TIMES: `pingMs=5000,pageMs=300,reuseMs=100,answerMs=20000,readyMs=${readyMs}`,
    }),
  });
  const stub = writeWindowConfig(m.s, {});
  const project = join(m.s.root, 'project');
  mkdirSync(project);
  const requests = join(m.s.root, 'requests.jsonl');
  await startFakeServe(t, m, {
    FAKE_SERVE_REQUESTS: requests,
    FAKE_SERVE_LAUNCH: `answer:${JSON.stringify(ANSWER)}`,
    FAKE_SERVE_PAGES: '1',
    ...env,
  });
  return {
    m,
    project,
    edgeCalls: () => stub.edgeCalls(),
    requests: () =>
      existsSync(requests)
        ? readFileSync(requests, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as unknown)
        : [],
    async run(argv, runEnv = {}) {
      const asked: string[] = [];
      const r = await runOn(m, argv, {
        cwd: project,
        env: { ...m.platform.env, ...runEnv },
        net: {
          ...m.platform.net,
          requestUnix(path, request) {
            asked.push(`${request.method} ${request.path}`);
            return m.platform.net.requestUnix(path, request);
          },
        },
      });
      return { ...r, asked };
    },
  };
}

describe('new --window (S2 11.4; plan C3)', () => {
  test('--label, --group and the flags after -- as the request; the answer’s lines and code; nothing prepared here', async (t) => {
    const w = await windowNew(t);

    const r = await w.run([
      'new',
      '--window',
      '--label',
      'x',
      '--group',
      'y',
      '--',
      '--model',
      'opus',
    ]);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `started ${UUID1} x\n`);
    assert.equal(r.stderr, 'skydeck: started a new session\n');
    assert.deepEqual(
      r.asked.filter((one) => one === 'GET /status'),
      ['GET /status'],
      'one look for a page, none for the session',
    );
    assert.deepEqual(w.requests(), [
      { route: 'new', dir: w.project, label: 'x', group: 'y', flags: ['--model', 'opus'] },
    ]);
    assert.equal(existsSync(join(w.m.s.root, 'handoff')), false, 'no handoff file');
    assert.deepEqual(w.m.deck.store.allMeta(), [], 'no label or group stored here');
    assert.deepEqual(w.edgeCalls(), [], 'a page is connected');
  });

  test('without --label and --group: null; the flags as given, a prompt with spaces one word', async (t) => {
    const w = await windowNew(t);

    const r = await w.run(['new', '--window', '--', '-p', 'two words', '--model=x']);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `started ${UUID1}\n`);
    assert.deepEqual(w.requests(), [
      {
        route: 'new',
        dir: w.project,
        label: null,
        group: null,
        flags: ['-p', 'two words', '--model=x'],
      },
    ]);
  });

  test('a label of 1,025 bytes is refused by the server’s parser (400): the refused-request line, exit 1, no window', async (t) => {
    const w = await windowNew(t, { FAKE_SERVE_PAGES: '0' });

    const r = await w.run(['new', '--window', '--label', 'x'.repeat(1025)]);

    assert.equal(r.code, 1, r.stderr);
    assert.equal(
      r.stderr,
      "skydeck: the window's server refused the request (body.label: too long); use --here\n",
    );
    assert.deepEqual(w.requests(), []);
    assert.ok(!r.asked.includes('POST /token'), JSON.stringify(r.asked));
    assert.deepEqual(w.edgeCalls(), []);
  });

  test('a prompt after -- over the server’s 64 KiB: the 413 row’s line, exit 1, and nothing is sent (ruled, task 76)', async (t) => {
    const w = await windowNew(t);

    const r = await w.run(['new', '--window', '--', '-p', 'p'.repeat(70 * 1024)]);

    assert.equal(r.code, 1, r.stderr);
    assert.equal(
      r.stderr,
      "skydeck: the window's server refused the request (body: too large); use --here\n",
    );
    assert.ok(!r.asked.includes('POST /new'), `not sent: ${JSON.stringify(r.asked)}`);
    assert.ok(!r.stderr.includes('may have started'), r.stderr);
    assert.deepEqual(w.requests(), []);
  });

  test('the printed label is trimmed and sanitised; a blank one is none', async (t) => {
    const w = await windowNew(t);
    for (const [label, printed] of [
      [' a\x1b[31mred\x07 ', ' ared'],
      ['\x1b[0m ', ''],
    ]) {
      const r = await w.run(['new', '--window', `--label=${label}`]);
      assert.equal(r.stdout, `started ${UUID1}${printed}\n`);
    }
  });

  test('a refusal, and a start without a session id, print nothing on stdout', async (t) => {
    for (const [answer, code] of [
      [{ code: 4, lines: ['skydeck: no'], sessionId: null }, 4],
      [{ code: 1, lines: ['skydeck: failed'], sessionId: UUID1 }, 1],
      [{ code: 0, lines: [], sessionId: null }, 0],
    ] as const) {
      const w = await windowNew(t, { FAKE_SERVE_LAUNCH: `answer:${JSON.stringify(answer)}` });
      const r = await w.run(['new', '--window'], { CLAUDECODE: '1' });
      assert.equal(r.code, code);
      assert.equal(r.stdout, '');
    }
  });

  test('--here --window and --tab --window are usage errors: exit 2, nothing sent', async (t) => {
    const w = await windowNew(t);
    for (const other of ['--here', '--tab']) {
      const r = await w.run(['new', other, '--window']);
      assert.equal(r.code, 2, other);
      assert.ok(
        r.stderr.startsWith(`skydeck: ${other} and --window cannot be used together\n`),
        r.stderr,
      );
      assert.ok(r.stderr.includes(USAGE_FIRST_LINE), r.stderr);
      assert.deepEqual(r.asked, [], other);
    }
    assert.deepEqual(w.requests(), []);
  });
});

// ---------------------------------------------------------------------------------------------
// Inside Claude Code: whether the new session is ready, and what to do next (S2 11.4).

const READY = `ready
Send it its task with SendMessage, to the label above, and ask for a notice when it is idle. Ask it to report to you as its last step. Then end your turn; do not poll.
`;
const NOT_READY = `started, not ready: it may be asking its user something, for example to trust the folder
Look again with skydeck ls. If it still needs its user, ask your user to answer it there and to tell you when it is done.
`;
const ENDED = 'skydeck: it ended before it was ready; the window shows why\n';

describe('new --window inside Claude Code: is it ready (S2 11.4)', () => {
  /** The command against a server whose /status answers `looks`, one after another. */
  async function ready(t: TestContext, looks: unknown[], readyMs?: number) {
    const w = await windowNew(t, { FAKE_SERVE_OPENED: JSON.stringify(looks) }, readyMs);
    const r = await w.run(['new', '--window', '--label', 'x'], { CLAUDECODE: '1' });
    assert.ok(r.stdout.startsWith(`started ${UUID1} x\n`), r.stdout);
    return {
      code: r.code,
      stdout: r.stdout.slice(`started ${UUID1} x\n`.length),
      stderr: r.stderr.replace(/^skydeck: started a new session\n/, ''),
      looks: r.asked.filter((one) => one === 'GET /status').length - 1, // the last: for a page
    };
  }
  const own = (over: object = {}) => ({ sessionId: UUID1, ...over });
  const other = { sessionId: '00000000-0000-4000-8000-000000000002', shown: UUID1 };

  test('its terminal shows a session: ready, with the hint; an earlier look only waits', async (t) => {
    const got = await ready(t, [
      [other, own()],
      [other, own({ shown: UUID1 })],
    ]);
    assert.deepEqual(got, { code: 0, stdout: READY, stderr: '', looks: 2 });
  });

  test('past its time without a report: started, not ready, with its hint, exit 0', async (t) => {
    const got = await ready(t, [[own()], [own({ notReported: true })]]);
    assert.deepEqual(got, { code: 0, stdout: NOT_READY, stderr: '', looks: 2 });
  });

  test('its program is over: exit 1 and no hint, also when the ended terminal names its session', async (t) => {
    for (const over of [
      { state: 'ended' },
      { state: 'ended', shown: UUID1 },
      { state: 'not-started', notReported: true },
    ]) {
      const got = await ready(t, [[own(over)]]);
      assert.deepEqual(got, { code: 1, stdout: '', stderr: ENDED, looks: 1 });
    }
  });

  test('a look that fails, a server that is starting, a terminal not listed yet: looked at again', async (t) => {
    const got = await ready(t, ['fail', 'starting', [other], [own({ shown: UUID1 })]]);
    assert.deepEqual(got, { code: 0, stdout: READY, stderr: '', looks: 4 });
  });

  test('the time is over: not ready when the last look saw it start, else not known; exit 0', async (t) => {
    const waiting = await ready(t, [own()], 700);
    assert.deepEqual([waiting.code, waiting.stdout, waiting.stderr], [0, NOT_READY, '']);
    for (const [looks, why] of [
      [[[own()], 'starting'], "the window's server is starting"],
      [[[own()], [other]], "the window's server does not list its terminal"],
      [[[own()], 'fail'], "the window's server refused GET /status (500: failed)"],
    ] as const) {
      const got = await ready(t, [...looks], 700);
      assert.equal(got.code, 0);
      assert.equal(got.stdout, '', 'no hint');
      assert.ok(
        got.stderr.startsWith(`skydeck: whether it is ready is not known: ${why}\n`),
        got.stderr,
      );
    }
  });

  test('a look that breaks, not one that is refused, ends the command', async (t) => {
    const w = await windowNew(t, { FAKE_SERVE_OPENED: JSON.stringify([own({ shown: UUID1 })]) });
    const { net } = w.m.platform;
    const r = await runOn(w.m, ['new', '--window', '--label', 'x'], {
      cwd: w.project,
      env: { ...w.m.platform.env, CLAUDECODE: '1' },
      net: {
        ...net,
        requestUnix(path, request) {
          if (request.path === '/status') throw new TypeError('a bug');
          return net.requestUnix(path, request);
        },
      },
    });
    assert.equal(r.code, 1);
    assert.equal(r.stderr, 'skydeck: started a new session\nskydeck: internal error: a bug\n');
    assert.equal(r.stdout, `started ${UUID1} x\n`);
  });

  test('a label with an escape sequence is printed without it, and is in no hint', async (t) => {
    const w = await windowNew(t, {
      FAKE_SERVE_OPENED: JSON.stringify([own({ shown: UUID1 })]),
    });
    const r = await w.run(['new', '--window', '--label', 'a\x1b[31mred'], { CLAUDECODE: '' });
    assert.equal(r.stdout, `started ${UUID1} ared\n${READY}`);
  });

  test('in a terminal of the user: no wait and no hint, whatever its terminal shows', async (t) => {
    const w = await windowNew(t, { FAKE_SERVE_OPENED: JSON.stringify([own({ state: 'ended' })]) });
    const r = await w.run(['new', '--window']);
    assert.deepEqual([r.code, r.stdout], [0, `started ${UUID1}\n`]);
    assert.equal(r.asked.filter((one) => one === 'GET /status').length, 1);
  });

  test('with no page connected: that line comes after the readiness, and no window is opened', async (t) => {
    const w = await windowNew(t, {
      FAKE_SERVE_PAGES: '0',
      FAKE_SERVE_OPENED: JSON.stringify([own({ shown: UUID1 })]),
    });
    const r = await w.run(['new', '--window'], { CLAUDECODE: '1' });
    assert.equal(r.stdout, `started ${UUID1}\n${READY}`);
    assert.ok(
      r.stderr.endsWith(
        'skydeck: no window is open; run skydeck window in a terminal of your own\n',
      ),
      r.stderr,
    );
    assert.deepEqual(w.edgeCalls(), []);
  });
});

describe('new inside Claude Code: who asks (S2 11.4)', () => {
  const ONLY_WINDOW =
    'skydeck: inside Claude Code a new session is started only in the window: skydeck new --window --label <text>\n';

  test('the request names the command’s own process, also with CLAUDECODE empty; without CLAUDECODE it does not', async (t) => {
    const w = await windowNew(t, {
      FAKE_SERVE_OPENED: JSON.stringify([{ sessionId: UUID1, shown: UUID1 }]),
    });
    const { platform } = w.m;
    const procStart = procStartFromStat(platform.proc.stat(platform.pid) ?? '');
    assert.ok(procStart !== null);
    const args = ['new', '--window', '--label', 'x'];
    for (const env of [{ CLAUDECODE: '1' }, { CLAUDECODE: '' }]) {
      assert.equal((await w.run(args, env)).code, 0);
    }
    assert.equal((await w.run(args)).code, 0);
    const plain = { route: 'new', dir: w.project, label: 'x', group: null, flags: [] };
    const named = { ...plain, caller: { pid: platform.pid, procStart } };
    assert.deepEqual(w.requests(), [named, named, plain]);
  });

  test('--here, --tab and a configured "here" are refused: exit 2, nothing started, sent or stored', async (t) => {
    const w = await windowNew(t);
    for (const option of [[], ['--here'], ['--tab']]) {
      const r = await w.run(['new', ...option, '--label', 'x'], { CLAUDECODE: '1' });
      assert.deepEqual([r.code, r.stdout, r.stderr, r.asked], [2, '', ONLY_WINDOW, []]);
    }
    withTerminal(w.m, 'window');
    const here = await w.run(['new', '--here', '--label', 'x'], { CLAUDECODE: '1' });
    assert.deepEqual([here.code, here.stderr], [2, ONLY_WINDOW]);
    assert.equal(existsSync(join(w.m.s.root, 'handoff')), false);
    assert.deepEqual(w.m.deck.store.allMeta(), []);
    assert.deepEqual(w.requests(), []);
  });

  test('its own process cannot be read: refused, exit 4, nothing sent', async (t) => {
    const w = await windowNew(t);
    const { proc, env } = w.m.platform;
    for (const stat of [
      () => null,
      () => 'no stat line',
      (): never => {
        throw new Error('EIO');
      },
    ]) {
      const r = await runOn(w.m, ['new', '--window', '--label', 'x'], {
        env: { ...env, CLAUDECODE: '1' },
        pid: 4_000_000,
        proc: { ...proc, stat: (pid) => (pid === 4_000_000 ? stat() : proc.stat(pid)) },
      });
      assert.equal(r.code, 4);
      assert.equal(
        r.stderr,
        'skydeck: skydeck cannot tell which session of the window this command belongs to, so it starts nothing\n',
      );
    }
    assert.deepEqual(w.requests(), []);
  });

  test('no line advises --here: a server that does not run, an older one', async (t) => {
    const m = windowMachine(t);
    const none = await runOn(m, ['new', '--window', '--label', 'x'], {
      env: { ...m.platform.env, CLAUDECODE: '1' },
    });
    assert.equal(none.stderr, 'skydeck: the window is not running; run skydeck window first\n');

    const w = await windowNew(t);
    const { net } = w.m.platform;
    const older = await runOn(w.m, ['new', '--window', '--label', 'x'], {
      cwd: w.project,
      env: { ...w.m.platform.env, CLAUDECODE: '1' },
      net: {
        ...net,
        requestUnix: (path, request) =>
          request.path === '/new'
            ? Promise.resolve({ status: 400, body: { error: 'body: unknown field' } })
            : net.requestUnix(path, request),
      },
    });
    assert.equal(older.code, 1);
    assert.equal(
      older.stderr,
      "skydeck: the window's server is older than this command and cannot start sessions for it; run skydeck window to restart it\n",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// "terminal": "window" (S2 11.4, 16.4; plan C13; task 77): no option and --tab go to the window's
// server, --here stays here.

/** config.json of `m` with `"terminal": terminal`, its other keys kept. */
function withTerminal(m: WindowMachine, terminal: string): void {
  const path = m.deck.places.configPath;
  const config = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...config, terminal }, null, 2)}\n`);
}

describe('new with "terminal": "window" (S2 11.4; plan C13)', () => {
  for (const option of [[], ['--tab']]) {
    test(`${option.length === 0 ? 'no option' : option.join(' ')}: the request to the window's server, its lines and code; nothing prepared here`, async (t) => {
      const w = await windowNew(t);
      withTerminal(w.m, 'window');

      const r = await w.run(['new', ...option, '--label', 'x', '--', '--model', 'opus']);

      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, 'skydeck: started a new session\n');
      assert.deepEqual(w.requests(), [
        { route: 'new', dir: w.project, label: 'x', group: null, flags: ['--model', 'opus'] },
      ]);
      assert.equal(existsSync(join(w.m.s.root, 'handoff')), false, 'no handoff file');
      assert.deepEqual(w.m.deck.store.allMeta(), [], 'no label stored here');
    });
  }

  test('--here: the handoff file as in step 1; the server is not asked', async (t) => {
    const w = await windowNew(t);
    withTerminal(w.m, 'window');

    const r = await w.run(['new', '--here', '--', '--model', 'opus']);

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.asked, []);
    assert.deepEqual(w.requests(), []);
    assert.match(
      readFileSync(join(w.m.s.root, 'handoff'), 'utf8'),
      new RegExp(
        `^cd -- ${shellQuote(w.project)} \\|\\| exit 1\nexec claude --session-id [0-9a-f-]{36} --model opus\n$`,
      ),
    );
  });
});
