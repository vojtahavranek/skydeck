// Runs the real bin/skydeck-shortcut the way the Start-menu shortcut runs it (S2 5.6:
// `/bin/sh "<checkout>/bin/skydeck-shortcut"`) in a terminal, a pty a python3 helper of this file
// makes; the test stands in for wsl.exe, which is never started. The login shells are the real
// bash, zsh and fish of the machine with the sandbox's home, so that they read the startup files
// the test wrote there, never the user's: one that is not installed is skipped, and fails on CI.
// `skydeck` beside the script is a fake that prints what it got, but in the last tests, where the
// repository's own `skydeck window` starts a real server of the sandbox and the fake Edge.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { controlClient } from '../../src/window/client.ts';
import { readServerJson } from '../../src/window/runtime.ts';
import { procStartOf, stillRuns, until } from '../helpers/keeper.ts';
import { onMac } from '../helpers/mac.ts';
import { sandbox } from '../helpers/sandbox.ts';
import type { Sandbox } from '../helpers/sandbox.ts';
import { tmuxTests as programTests } from '../helpers/tmux.ts';
import { serverSandbox, WAIT_MS } from '../helpers/window.ts';
import type { ServerSandbox } from '../helpers/window.ts';

const SCRIPT = fileURLToPath(new URL('../../bin/skydeck-shortcut', import.meta.url));
const FAKE_EDGE = fileURLToPath(new URL('../fixtures/fake-edge/msedge', import.meta.url));
const PROFILE = 'C:\\Users\\me\\AppData\\Local\\skydeck\\edge-profile';

const BY_HAND = 'Open a WSL terminal and run: skydeck window';
const ENTER = 'Press Enter to close this window.';
const FAILED = 'skydeck did not open its window. The lines above say why.';
/** What `skydeck window` prints when it opens no window, and what the script then says. */
const ALREADY_OPEN = 'skydeck window: a window is already open';
const LOOK = 'skydeck is already open. Look for it on the taskbar. This window closes by itself.';

type Shell = 'bash' | 'zsh' | 'fish';
/**
 * The file each login shell reads when it starts, how it exports a variable there, and what ends
 * the shell there with exit 3 (in fish `exit` leaves only the file).
 */
const STARTUP: Record<Shell, { file: string; exported: string; ended: string }> = {
  bash: { file: '.bash_profile', exported: 'export FROM_RC=yes', ended: 'exit 3' },
  zsh: { file: '.zshrc', exported: 'export FROM_RC=yes', ended: 'exit 3' },
  fish: {
    file: '.config/fish/config.fish',
    exported: 'set -gx FROM_RC yes',
    ended: "exec /bin/sh -c 'exit 3'",
  },
};

/** The real shell's path; null when the test is skipped for want of it. On CI that is an error. */
function realShell(t: TestContext, shell: Shell): string | null {
  const mac = onMac('the shortcut is for the Windows Start menu and needs setsid');
  if (mac !== false) {
    t.skip(mac);
    return null;
  }
  const path = ['/usr/bin', '/bin'].map((dir) => join(dir, shell)).find((p) => existsSync(p));
  const answer = programTests(path !== undefined, process.env['CI']);
  if (answer === 'fail') throw new Error(`${shell} is not installed on this CI machine`);
  if (answer === 'skip') t.skip(`${shell} is not installed`);
  return path ?? null;
}

/** Runs argv[1:] in a new pty: stdin to it, its output to stdout; exits with the program's code. */
const TERMINAL = `
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
inputs = [fd, 0]
while True:
    ready, _, _ = select.select(inputs, [], [])
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if data:
            os.write(fd, data)
        else:
            inputs = [fd]
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

interface Click {
  /** What the terminal shows so far, its lines ended by \n. */
  screen(): string;
  /** The exit code, once the program in the terminal has ended (its window closes then). */
  ended: Promise<number | null>;
  open(): boolean;
  /** Waits for `text` on the screen. */
  shows(text: string): Promise<void>;
  /** The user presses keys; Enter is `\n`, Ctrl+D `\x04`. */
  types(keys: string): void;
  /** The user closes the terminal window. */
  close(): void;
}

/** A click on the shortcut whose checkout has `script`, in the environment `env`. */
function click(t: TestContext, script: string, env: Record<string, string>): Click {
  const child: ChildProcess = spawn('/usr/bin/python3', ['-I', '-c', TERMINAL, '/bin/sh', script], {
    cwd: '/',
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => {
    child.kill('SIGKILL'); // its terminal goes with it
  });
  let out = '';
  child.stdout?.setEncoding('utf8').on('data', (text: string) => (out += text));
  let open = true;
  const ended = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      open = false;
      resolve(code);
    });
  });
  const screen = (): string => out.replaceAll('\r\n', '\n');
  return {
    screen,
    ended,
    open: () => open,
    shows: (text) => until(() => screen().includes(text), `"${text}" on: ${screen()}`, WAIT_MS),
    types: (keys) => void child.stdin?.write(keys),
    close: () => void child.kill('SIGKILL'), // the pty goes with it, which hangs its session up
  };
}

/** The terminal stays with `words` as its last line but the one about Enter, until Enter. */
async function staysWith(c: Click, words: string): Promise<void> {
  await c.shows(ENTER);
  assert.ok(c.screen().endsWith(`\n${words}\n\n${ENTER}\n`), c.screen());
  await delay(300);
  assert.ok(c.open(), 'the terminal stays');
  c.types('\n');
  assert.equal(await c.ended, 0);
}

/** The terminal goes by itself; one that stays instead fails with what it shows. */
async function goesByItself(...clicks: Click[]): Promise<void> {
  await until(
    () => clicks.every((c) => !c.open() || c.screen().includes(ENTER)),
    'every terminal went or stays',
    WAIT_MS,
  );
  const screens = clicks.map((c) => c.screen()).join('\n---\n');
  assert.ok(!screens.includes(ENTER), screens);
  for (const c of clicks) assert.equal(await c.ended, 0, screens);
}

/** Keeps the machine's own startup files (/etc) from changing what a test sees. */
function quietHome(home: string): void {
  // They may print a hint or the message of the day.
  writeFileSync(join(home, '.hushlogin'), '');
  // Ubuntu's /etc/zsh/zshrc runs compinit, which asks a question and waits for its answer where a
  // folder of the system's fpath can be written by others, as on a CI runner.
  writeFileSync(join(home, '.zshenv'), 'skip_global_compinit=1\n');
}

interface Checkout {
  s: Sandbox;
  script: string;
  env: Record<string, string>;
}

/**
 * A sandbox with a checkout's bin/ in a folder that needs quoting: the real script, and beside it a
 * `skydeck` that says how it was started and ends as FAKE_CODE says. PATH is the system's: the
 * shells are the real ones.
 */
function checkout(t: TestContext, login: string, env: Record<string, string> = {}): Checkout {
  const s = sandbox(t);
  const bin = join(s.root, "it's $HOME `x` checkout", 'bin');
  mkdirSync(bin, { recursive: true });
  const script = join(bin, 'skydeck-shortcut');
  copyFileSync(SCRIPT, script);
  writeFileSync(
    join(bin, 'skydeck'),
    [
      '#!/bin/sh',
      ': >"$HOME/ran"',
      'if [ -n "${FAKE_SAYS-}" ]; then echo "$FAKE_SAYS"; exit "${FAKE_CODE:-0}"; fi',
      'echo "got: $*"',
      'echo "from the startup file: ${FROM_RC-nothing}"',
      'echo "left: ${SKYDECK_SHORTCUT-nothing}"',
      'echo "in: $PWD"',
      'echo "input: $(readlink /proc/self/fd/0)"',
      '[ "${FAKE_CODE:-0}" = 0 ] || echo "skydeck: the reason" >&2',
      'exit "${FAKE_CODE:-0}"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  quietHome(s.home);
  return {
    s,
    script,
    env: s.env({
      PATH: '/usr/bin:/bin',
      TERM: 'xterm-256color',
      SKYDECK_TEST_LOGIN_SHELL: login,
      ...env,
    }),
  };
}

interface Pause {
  /** The script's PATH, with a `sleep` in front that takes until `end`, not the time it is given. */
  path: string;
  /** What each `sleep` so far was asked for. */
  asked(): string[];
  end(): void;
}

function heldPause(s: Sandbox): Pause {
  const dir = join(s.root, 'pause');
  mkdirSync(dir);
  const asked = join(dir, 'asked');
  const over = join(dir, 'over');
  writeFileSync(
    join(dir, 'sleep'),
    `#!/bin/sh\necho "$*" >>'${asked}'\nwhile [ ! -e '${over}' ]; do /bin/sleep 0.05; done\n`,
    { mode: 0o755 },
  );
  return {
    path: `${dir}:/usr/bin:/bin`,
    asked: () => (existsSync(asked) ? readFileSync(asked, 'utf8').split('\n').slice(0, -1) : []),
    end: () => {
      writeFileSync(over, '');
    },
  };
}

/** The terminal says that skydeck is already open, stays for its 3 seconds, and goes by itself. */
async function saysAlreadyOpen(c: Click, pause: Pause): Promise<void> {
  await until(
    () =>
      (pause.asked().length > 0 && c.screen().includes(`${LOOK}\n`)) ||
      !c.open() ||
      c.screen().includes(ENTER),
    'the pause began',
    WAIT_MS,
  );
  assert.ok(c.screen().endsWith(`\n${ALREADY_OPEN}\n\n${LOOK}\n`), c.screen());
  assert.deepEqual(pause.asked(), ['3']);
  assert.ok(c.open(), 'the terminal stays for the pause');
  pause.end();
  await goesByItself(c);
}

/**
 * A line of bash's startup file that waits until the test writes `go` in the home. `began` holds
 * the process that later runs `skydeck window` and ends after it.
 */
const WAITS = 'echo $$ >"$HOME/began"; while [ ! -e "$HOME/go" ]; do sleep 0.05; done';

function startupFile(s: Sandbox, shell: Shell, line: string): void {
  const path = join(s.home, STARTUP[shell].file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${line}\n`);
}

for (const shell of ['bash', 'zsh', 'fish'] as const) {
  describe(`the shortcut with ${shell} as the login shell`, () => {
    test("a success: skydeck window ran with the startup files' environment, and the terminal goes by itself", async (t) => {
      const login = realShell(t, shell);
      if (login === null) return;
      const { s, script, env } = checkout(t, login);
      startupFile(s, shell, STARTUP[shell].exported);

      const c = click(t, script, env);

      await goesByItself(c);
      assert.ok(!c.screen().includes(LOOK), c.screen());
      const lines = c.screen().split('\n');
      assert.equal(
        lines[0],
        `skydeck is starting. It first reads the startup files of your login shell (${login}).`,
      );
      for (const line of [
        'got: window',
        'from the startup file: yes',
        'left: nothing',
        `in: ${s.home}`,
        'input: /dev/null',
      ]) {
        assert.ok(lines.includes(line), `${line} in: ${c.screen()}`);
      }
    });

    test("a failure: skydeck's own error is on the screen, and the terminal stays until Enter", async (t) => {
      const login = realShell(t, shell);
      if (login === null) return;
      const { s, script, env } = checkout(t, login, { FAKE_CODE: '1' });
      startupFile(s, shell, STARTUP[shell].exported);

      const c = click(t, script, env);

      await staysWith(c, FAILED);
      assert.ok(c.screen().includes('\nskydeck: the reason\n'), c.screen());
    });

    for (const [what, line, code] of [
      ['a startup file that hands over to another shell', 'exec /bin/sh', 0],
      ['a startup file that ends the shell', STARTUP[shell].ended, 3],
    ] as const) {
      test(`${what}: the words for it, and skydeck was not started`, async (t) => {
        const login = realShell(t, shell);
        if (login === null) return;
        const { s, script, env } = checkout(t, login);
        startupFile(s, shell, line);

        const c = click(t, script, env);

        await staysWith(
          c,
          `Your login shell (${login}) ended (exit ${code}) before it could start skydeck: a startup file stops, or hands over to another shell. ${BY_HAND}`,
        );
        assert.ok(!c.screen().includes('got:'), c.screen());
      });
    }
  });
}

test('with bash the screen of a failure is these lines and no others', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { s, script, env } = checkout(t, login, { FAKE_CODE: '1' });
  startupFile(s, 'bash', STARTUP.bash.exported);

  const c = click(t, script, env);

  await c.shows(ENTER);
  assert.deepEqual(c.screen().split('\n'), [
    `skydeck is starting. It first reads the startup files of your login shell (${login}).`,
    'skydeck: the reason', // at once; the result, on standard output, once the command ended
    'got: window',
    'from the startup file: yes',
    'left: nothing',
    `in: ${s.home}`,
    'input: /dev/null',
    '',
    FAILED,
    '',
    ENTER,
    '',
  ]);
});

test('a window is already open: the terminal says where to look, for 3 seconds, then goes by itself', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { s, script, env } = checkout(t, login, { FAKE_SAYS: ALREADY_OPEN });
  const pause = heldPause(s);

  await saysAlreadyOpen(click(t, script, { ...env, PATH: pause.path }), pause);
});

test('the same words from a skydeck window that failed: the terminal stays as for any failure', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { script, env } = checkout(t, login, { FAKE_SAYS: ALREADY_OPEN, FAKE_CODE: '1' });

  const c = click(t, script, env);

  await staysWith(c, FAILED);
  assert.ok(c.screen().includes(`\n${ALREADY_OPEN}\n`), c.screen());
});

test("a question of zsh's startup file is on the screen, and its answer lets the start go on", async (t) => {
  const login = realShell(t, 'zsh');
  if (login === null) return;
  const { s, script, env } = checkout(t, login);
  startupFile(s, 'zsh', 'read -q "?Go on [y/n]? " && export FROM_RC=yes');

  const c = click(t, script, env);
  await c.shows('Go on [y/n]? ');
  await delay(300);
  assert.ok(c.open() && !c.screen().includes('got:'), c.screen());
  c.types('y');

  await goesByItself(c);
  assert.ok(c.screen().includes('from the startup file: yes\n'), c.screen());
});

for (const [key, typed] of [
  ['Enter', '\n'],
  ['Ctrl+D', '\x04'],
] as const) {
  test(`${key} pressed while skydeck starts does not close the terminal of a failure`, async (t) => {
    const login = realShell(t, 'bash');
    if (login === null) return;
    const { s, script, env } = checkout(t, login, { FAKE_CODE: '1' });
    startupFile(s, 'bash', WAITS);

    const c = click(t, script, env);
    await until(() => existsSync(join(s.home, 'began')), 'the startup file runs', WAIT_MS);
    c.types(`${typed}#`);
    await c.shows('#'); // echoed after the key, so the key waits in the terminal by now
    writeFileSync(join(s.home, 'go'), '');

    await staysWith(c, FAILED);
  });
}

test('a terminal closed while the startup files still run does not cut the start off', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { s, script, env } = checkout(t, login);
  startupFile(s, 'bash', WAITS);

  const c = click(t, script, env);
  await until(() => existsSync(join(s.home, 'began')), 'the startup file runs', WAIT_MS);
  c.close();
  await c.ended;
  await delay(200);
  assert.ok(!existsSync(join(s.home, 'ran')));
  writeFileSync(join(s.home, 'go'), '');

  await until(() => existsSync(join(s.home, 'ran')), 'skydeck window ran', WAIT_MS);
});

describe('what the shortcut does not start', () => {
  for (const [what, login, shown] of [
    ['of another kind', '/bin/dash', '/bin/dash'],
    ['whose name only begins like one', '/opt/bash-5', '/opt/bash-5'],
    ['whose name only ends like one', '/bin/rbash', '/bin/rbash'],
    ['that is not known', '', 'not known'],
  ] as const) {
    test(`a login shell ${what}: it is named, nothing runs`, async (t) => {
      const { script, env } = checkout(t, login);
      const c = click(t, script, env);
      await staysWith(
        c,
        `Your login shell is ${shown}; the shortcut works with bash, zsh and fish. ${BY_HAND}`,
      );
      assert.ok(!c.screen().includes('starting'), c.screen());
    });
  }

  // The account's own shell, as outside a test sandbox. None of these is one the script starts, and
  // nothing on this PATH could start one.
  const uid = String(process.getuid?.());
  for (const [what, getent, shown] of [
    [
      "the last field of the account's line",
      `[ "$*" = 'passwd ${uid}' ] || exit 2\necho 'me:x:${uid}:${uid}:,,,:/home/me:/opt/x/dash'`,
      '/opt/x/dash',
    ],
    ['$SHELL when the account has no line', 'exit 2', '/opt/other/ksh'],
  ] as const) {
    test(`the login shell is ${what}`, async (t) => {
      const { s, script } = checkout(t, '');
      s.link('id', 'cut');
      writeFileSync(join(s.bin, 'getent'), `#!/bin/sh\n${getent}\n`, { mode: 0o755 });
      const env = s.env({
        PATH: s.bin,
        TERM: 'xterm-256color',
        SHELL: '/opt/other/ksh',
        SKYDECK_TEST_NO_WINDOWS: undefined,
      });
      assert.equal(env['SKYDECK_TEST_LOGIN_SHELL'], undefined);
      await staysWith(
        click(t, script, env),
        `Your login shell is ${shown}; the shortcut works with bash, zsh and fish. ${BY_HAND}`,
      );
    });
  }

  for (const [what, setsid] of [
    ['no setsid', null],
    ['a setsid that does not know -w', '#!/bin/sh\n[ "$1" != -w ] || exit 1\nexec "$@"\n'],
  ] as const) {
    test(`${what}: the words for it, nothing runs`, async (t) => {
      const { s, script, env } = checkout(t, '/bin/bash');
      s.link('sh', 'true');
      if (setsid !== null) writeFileSync(join(s.bin, 'setsid'), setsid, { mode: 0o755 });
      const c = click(t, script, { ...env, PATH: s.bin });
      await staysWith(
        c,
        `The program setsid with its option --wait (package util-linux) is missing, and the shortcut needs it. ${BY_HAND}`,
      );
      assert.ok(!c.screen().includes('starting'), c.screen());
    });
  }
});

interface RealWindow {
  d: ServerSandbox;
  env: Record<string, string>;
  /** The processes of the fake Edge, one for each start. */
  edges(): number[];
}

/** The repository's own `skydeck window` behind the script: a real server and the fake Edge. */
function realWindow(t: TestContext, login: string): RealWindow {
  // Before the sandbox's own: what these clicks started ends while its files are there (a node that
  // ends later would make the sandbox's folder again, for its compile cache).
  t.after(async () => {
    for (const pid of edges()) {
      const start = procStartOf(pid);
      if (start === null || !readFileSync(`/proc/${pid}/environ`, 'utf8').includes(record))
        continue;
      process.kill(pid, 'SIGKILL');
      await until(() => !stillRuns(pid, start), 'the fake Edge ended', WAIT_MS);
    }
    const json = readServerJson(d.platform.files, d.files.serverJson);
    const start = json === null ? null : procStartOf(json.pid);
    if (json === null || start === null) return;
    await controlClient(d.platform.net, d.files.serverSock)
      .shutdown()
      .catch(() => undefined);
    await until(() => !stillRuns(json.pid, start), 'the server ended', WAIT_MS);
  });
  const d = serverSandbox(t, { window: { edge: FAKE_EDGE, profileDir: PROFILE } });
  const record = join(d.s.root, 'records', 'edge.jsonl');
  const edges = (): number[] =>
    !existsSync(record)
      ? []
      : readFileSync(record, 'utf8')
          .split('\n')
          .slice(0, -1)
          .map((line) => JSON.parse(line) as { run: string; argv?: string[] })
          .filter((entry) => entry.argv !== undefined)
          .map((entry) => Number(entry.run));
  quietHome(d.s.home);
  return {
    d,
    edges,
    env: {
      ...(d.platform.env as Record<string, string>),
      PATH: '/usr/bin:/bin',
      TERM: 'xterm-256color',
      SKYDECK_NODE: process.execPath,
      SKYDECK_TEST_PORT: '0',
      SKYDECK_TEST_INTEROP_FIRST: d.interopFirst,
      SKYDECK_TEST_LOGIN_SHELL: login,
      SKYDECK_TEST_WINDOW_TIMES: 'startMs=30000,pageMs=20000,reuseMs=1000,reconnectMs=2000',
      FAKE_EDGE_RECORD: record,
      FAKE_EDGE_PAGE: 'once',
    },
  };
}

test('a terminal closed early, down to the server: skydeck window starts the server and Edge all the same', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { d, env, edges } = realWindow(t, login);
  startupFile(d.s, 'bash', WAITS);

  const c = click(t, SCRIPT, env);
  await until(() => existsSync(join(d.s.home, 'began')), 'the startup file runs', WAIT_MS);
  c.close();
  await c.ended;
  await delay(200);
  writeFileSync(join(d.s.home, 'go'), '');

  await until(() => edges().length === 1, 'Edge is started', WAIT_MS);
  const shell = Number(readFileSync(join(d.s.home, 'began'), 'utf8'));
  await until(() => procStartOf(shell) === null, 'skydeck window is done', WAIT_MS);
  assert.ok(readServerJson(d.platform.files, d.files.serverJson) !== null, 'a server runs');
});

test('two clicks at once, down to the server: one server with the startup files in its environment, one Edge, both terminals go', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { d, env, edges } = realWindow(t, login);
  startupFile(d.s, 'bash', STARTUP.bash.exported);

  // One of them may find the other's window open already: no need to wait for its pause here.
  const pause = heldPause(d.s);
  pause.end();
  const clicked = { ...env, PATH: pause.path };

  await goesByItself(click(t, SCRIPT, clicked), click(t, SCRIPT, clicked));
  const json = readServerJson(d.platform.files, d.files.serverJson);
  assert.ok(json !== null, 'a server runs');
  const environment = readFileSync(`/proc/${json.pid}/environ`, 'utf8').split('\0');
  assert.ok(environment.includes('FROM_RC=yes'), 'what a startup file set reaches the server');
  assert.ok(!environment.some((entry) => entry.startsWith('SKYDECK_SHORTCUT=')));
  const starts = d.serverLog().filter((line) => line.includes('listening on'));
  assert.equal(starts.length, 1, 'one server');
  assert.equal(edges().length, 1, 'one Edge start');
});

// The first click hangs when the server or Edge, which go on running, hold the output the script
// reads; the second one finds no words it knows when those of src/cli/commands/window.ts change.
test('a click that opens the window goes at once while the server and Edge run on; the next one says that skydeck is already open', async (t) => {
  const login = realShell(t, 'bash');
  if (login === null) return;
  const { d, env, edges } = realWindow(t, login);
  const pause = heldPause(d.s);
  const clicked = { ...env, PATH: pause.path };

  const first = click(t, SCRIPT, clicked);
  await goesByItself(first);
  assert.match(
    first.screen(),
    /\nskydeck window: http:\/\/127\.0\.0\.1:\d+\/ \(server pid \d+\)\n$/,
  );
  assert.deepEqual(pause.asked(), []);
  const json = readServerJson(d.platform.files, d.files.serverJson);
  assert.ok(json !== null && procStartOf(json.pid) !== null, 'the server runs on');
  const [edge] = edges();
  assert.ok(edge !== undefined && procStartOf(edge) !== null, 'Edge runs on');

  await saysAlreadyOpen(click(t, SCRIPT, clicked), pause);
  assert.equal(edges().length, 1, 'no second Edge start');
});
