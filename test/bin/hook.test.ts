// Runs the real bin/skydeck-hook with nothing on PATH but the six programs design 5.1 allows it.
// The "Claude process" is a `sleep 30` the test starts, so its /proc entries are real.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  WINDOW_MARKER,
  WINDOW_MARKER_QUIET,
  WINDOW_MARKER_SPEAKING,
} from '../../src/window/env.ts';
import { parseSpoolFile } from '../../src/claude/hookinput.ts';
import { procStartFromStat } from '../../src/claude/procstat.ts';
import { realPlatform } from '../../src/platform/real.ts';
import { needsMac, onMac } from '../helpers/mac.ts';
import { sandbox } from '../helpers/sandbox.ts';
import type { Sandbox } from '../helpers/sandbox.ts';

const READS_PROC = onMac('the test reads /proc itself');

const hook = fileURLToPath(new URL('../../bin/skydeck-hook', import.meta.url));

const S1 = '0b5f3c1e-8d2a-4f6b-9c3d-2e1f0a9b8c7d';
const INPUT = `{"session_id":"${S1}","hook_event_name":"SessionStart","source":"startup","cwd":"/w"}\n`;
const SLEEP_ARGV_B64 = Buffer.from('sleep\0' + '30\0').toString('base64');

/** Issue #236: the sentence of design 5.1, word for word, and the one line the hook prints. */
const SENTENCE =
  "This session runs in a skydeck window terminal. Its environment is a copy taken when the window's server started. If a command works in the user's own terminal but fails here (a missing variable, certificate or PATH entry), run `skydeck doctor`.";
const LINE =
  JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: SENTENCE },
  }) + '\n';
/** The marker at which the hook speaks, and the one at which it does not. */
const SPEAK = { [WINDOW_MARKER]: WINDOW_MARKER_SPEAKING };
const QUIET = { [WINDOW_MARKER]: WINDOW_MARKER_QUIET };

/** A sandbox whose PATH holds only the programs the hook may use. */
function hookSandbox(t: TestContext): Sandbox {
  const s = sandbox(t);
  s.link('sh', 'date', 'cat', 'base64', 'mkdir', 'mv');
  return s;
}

function readStat(pid: number): string {
  return readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/\n$/, '');
}

/** Starts `sleep 30` and waits until its /proc/<pid>/stat no longer changes. */
async function startProcess(t: TestContext): Promise<number> {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  t.after(() => {
    child.kill('SIGKILL');
  });
  await once(child, 'spawn');
  const pid = child.pid;
  assert.ok(pid !== undefined);
  for (let tries = 0; tries < 200; tries++) {
    const before = readStat(pid);
    await new Promise((resolve) => setTimeout(resolve, 25));
    if (before === readStat(pid) && before.split(') ')[1]?.startsWith('S ')) {
      return pid;
    }
  }
  assert.fail('the sleep process never settled');
}

/**
 * The hook gives up without reading its input in some cases (no usable state directory, a date that
 * prints no number). When it has exited before the test has written the input, the write fails with
 * EPIPE. That says nothing about the hook: the test's own assertions on the exit status and on the
 * files decide, so an EPIPE on the child's stdin is dropped and every other error stays one.
 */
function withoutEpipe(error: Error | undefined): Error | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'EPIPE' ? undefined : error;
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the hook with `event` as its one argument; null: with no argument at all. */
function run(
  s: Sandbox,
  event: string | null,
  env: Record<string, string | undefined> = {},
  input: string = INPUT,
  cwd: string = s.root,
): Ran {
  const result = spawnSync(hook, event === null ? [] : [event], {
    input,
    env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env }),
    cwd,
    encoding: 'utf8',
  });
  assert.equal(withoutEpipe(result.error), undefined);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The shells the hook is run with: dash, and bash run as `sh` (its POSIX mode); `file` is where
 * this machine has it, and a shell it does not have skips its cases, saying so.
 */
const SHELLS = [
  { name: 'dash', files: ['/bin/dash', '/usr/bin/dash'] },
  { name: 'bash as sh', files: ['/usr/bin/bash', '/bin/bash'] },
].map(({ name, files }) => {
  const file = files.find((path) => existsSync(path)) ?? null;
  return {
    name,
    file: file ?? '',
    skip: file === null ? `this machine has no ${files.join(' or ')}` : false,
  };
});
const bash = SHELLS[1] ?? { file: '', skip: 'no bash' };

/** Runs `script` with `shell` started as `sh`, for `event`, with `env` over the usual variables. */
function runWith(
  s: Sandbox,
  shell: string,
  script: string,
  event = 'SessionEnd',
  env: Record<string, string | undefined> = {},
  input: string = INPUT,
): Ran {
  const result = spawnSync(shell, [script, event], {
    argv0: 'sh',
    input,
    env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env }),
    cwd: s.root,
    encoding: 'utf8',
  });
  assert.equal(withoutEpipe(result.error), undefined);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function assertSilent(ran: Ran): void {
  assert.deepEqual(ran, { status: 0, stdout: '', stderr: '' });
}

/** Starts the hook without waiting for it; resolves with its [exit code, signal] once it has closed. */
function startHook(
  s: Sandbox,
  event: string,
  env: Record<string, string | undefined> = {},
  input: string = INPUT,
): Promise<unknown> {
  const child = spawn(hook, [event], {
    env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env }),
    cwd: s.root,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', (error) => {
    // An EPIPE is dropped; any other error of the stream is thrown, as it is when nobody listens.
    if (withoutEpipe(error) !== undefined) {
      throw error;
    }
  });
  child.stdin.end(input);
  return once(child, 'close');
}

/** The one file in `spool`, as [name, content]. */
function onlySpoolFile(spool: string): [string, string] {
  const names = readdirSync(spool);
  assert.equal(names.length, 1, `spool holds ${JSON.stringify(names)}`);
  const name = names[0] as string;
  return [name, readFileSync(join(spool, name), 'utf8')];
}

function bootId(): string {
  return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
}

function nowNs(): bigint {
  return BigInt(Date.now()) * 1_000_000n;
}

/** The machine's uptime in centiseconds, the first field of /proc/uptime. */
function uptimeCs(): bigint {
  const [seconds, hundredths] = (readFileSync('/proc/uptime', 'utf8').split(' ')[0] ?? '').split(
    '.',
  );
  return BigInt(seconds ?? '') * 100n + BigInt(hundredths ?? '');
}

/** The `uptime=` line of `head` (#207): /proc/uptime's first field as it was during `ran`. */
function assertUptime(line: string | undefined, before: bigint, after: bigint): void {
  const match = /^uptime=([0-9]+)\.([0-9]{2})$/.exec(line ?? '');
  assert.ok(match, String(line));
  const cs = BigInt(match[1] ?? '') * 100n + BigInt(match[2] ?? '');
  assert.ok(before <= cs && cs <= after, `${before} <= ${cs} <= ${after}`);
}

/** Splits a spool file into its lines before `--` and everything after the `--` line. */
function split(content: string): { head: string[]; body: string } {
  const marker = content.indexOf('\n--\n');
  assert.notEqual(marker, -1, 'no -- line');
  return { head: content.slice(0, marker).split('\n'), body: content.slice(marker + 4) };
}

describe('hook: the spool file', () => {
  test(
    'SessionStart writes every key, then -- and the input unchanged',
    { skip: READS_PROC },
    async (t) => {
      const s = hookSandbox(t);
      const pid = await startProcess(t);
      const spool = join(s.skydeckHome, 'state', 'spool');

      const before = uptimeCs();
      const ran = run(s, 'SessionStart', { CLAUDE_PID: String(pid) });
      const after = uptimeCs();

      assertSilent(ran);
      const [name, content] = onlySpoolFile(spool);
      const { head, body } = split(content);
      assertUptime(head[3], before, after);
      const timeLine = head[2] ?? '';
      assert.match(timeLine, /^time_ns=[0-9]{19}$/);
      const timeNs = timeLine.slice('time_ns='.length);
      assert.ok(
        BigInt(timeNs) - nowNs() < 5_000_000_000n && nowNs() - BigInt(timeNs) < 5_000_000_000n,
      );
      assert.ok(name.startsWith(`${timeNs}-${pid}-`), name);
      assert.match(name, new RegExp(`^[0-9]{19}-${pid}-[0-9]+\\.ev$`));
      assert.deepEqual(head, [
        'v=1',
        'event=SessionStart',
        `time_ns=${timeNs}`,
        head[3],
        `claude_pid=${pid}`,
        `session_env=${S1}`,
        'entrypoint_env=cli',
        `boot_id=${bootId()}`,
        `stat=${readStat(pid)}`,
        `pwd=${s.root}`,
        `argv_b64=${SLEEP_ARGV_B64}`,
      ]);
      assert.equal(body, INPUT);
    },
  );

  test('SessionEnd has the same keys except argv_b64', { skip: READS_PROC }, async (t) => {
    const s = hookSandbox(t);
    const pid = await startProcess(t);

    const before = uptimeCs();
    const ran = run(s, 'SessionEnd', { CLAUDE_PID: String(pid) });
    const after = uptimeCs();

    assertSilent(ran);
    const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    const { head, body } = split(content);
    assert.match(head[2] ?? '', /^time_ns=[0-9]{19}$/);
    assertUptime(head[3], before, after);
    assert.deepEqual(head, [
      'v=1',
      'event=SessionEnd',
      head[2],
      head[3],
      `claude_pid=${pid}`,
      `session_env=${S1}`,
      'entrypoint_env=cli',
      `boot_id=${bootId()}`,
      `stat=${readStat(pid)}`,
      `pwd=${s.root}`,
    ]);
    assert.equal(body, INPUT);
  });

  test('variables that are not set give empty values (design 5.2)', (t) => {
    const s = hookSandbox(t);
    const ran = run(s, 'SessionEnd', {
      CLAUDE_CODE_SESSION_ID: undefined,
      CLAUDE_CODE_ENTRYPOINT: undefined,
    });

    assertSilent(ran);
    const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    const { head } = split(content);
    assert.ok(head.includes('session_env='));
    assert.ok(head.includes('entrypoint_env='));
  });

  test('without CLAUDE_PID the name part is 0 and pid, stat and argv are empty', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionStart', { CLAUDE_PID: undefined });

    assertSilent(ran);
    const [name, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    assert.match(name, /^[0-9]{19}-0-[0-9]+\.ev$/);
    const { head } = split(content);
    assert.ok(head.includes('claude_pid='));
    assert.ok(head.includes('stat='));
    assert.ok(head.includes('argv_b64='));
  });

  test('a process that does not exist gives empty stat and argv', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionStart', { CLAUDE_PID: '999999999' });

    assertSilent(ran);
    const [name, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    assert.match(name, /^[0-9]{19}-999999999-[0-9]+\.ev$/);
    const { head } = split(content);
    assert.ok(head.includes('claude_pid=999999999'));
    assert.ok(head.includes('stat='));
    assert.ok(head.includes('argv_b64='));
  });

  test('a CLAUDE_PID that is not a number is recorded as no pid and never reaches the path', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionStart', { CLAUDE_PID: '../../etc' });

    assertSilent(ran);
    const [name, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    assert.match(name, /^[0-9]{19}-0-[0-9]+\.ev$/);
    const { head } = split(content);
    assert.ok(head.includes('claude_pid='));
    assert.ok(head.includes('stat='));
  });

  test('the spool is private to the user', (t) => {
    const s = hookSandbox(t);

    run(s, 'SessionStart', { CLAUDE_PID: undefined });

    const state = join(s.skydeckHome, 'state');
    const spool = join(state, 'spool');
    const [name] = onlySpoolFile(spool);
    assert.equal(statSync(spool).mode & 0o077, 0);
    assert.equal(statSync(join(spool, name as string)).mode & 0o077, 0);
  });
});

describe('hook: a value can never add a line to the file', () => {
  test('a working directory with a newline in its name is written as an empty pwd', (t) => {
    const s = hookSandbox(t);
    const dir = join(s.root, 'd\nentrypoint_env=sdk-cli\nclaude_pid=1');
    mkdirSync(dir);

    const ran = run(s, 'SessionStart', { CLAUDE_PID: undefined }, INPUT, dir);

    assertSilent(ran);
    const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    const { head, body } = split(content);
    assert.deepEqual(
      head.map((line) => line.split('=')[0]),
      [
        'v',
        'event',
        'time_ns',
        'uptime',
        'claude_pid',
        'session_env',
        'entrypoint_env',
        'boot_id',
        'stat',
        'pwd',
        'argv_b64',
      ],
    );
    assert.ok(head.includes('pwd='));
    assert.ok(head.includes('entrypoint_env=cli'));
    assert.ok(head.includes('claude_pid='));
    assert.equal(body, INPUT);
  });

  test('a session id and an entrypoint with a newline are written empty', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionEnd', {
      CLAUDE_PID: undefined,
      CLAUDE_CODE_SESSION_ID: `${S1}\nclaude_pid=1`,
      CLAUDE_CODE_ENTRYPOINT: 'cli\nargv_b64=eA==',
    });

    assertSilent(ran);
    const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    const { head } = split(content);
    assert.equal(head.length, 10);
    assert.ok(head.includes('session_env='));
    assert.ok(head.includes('entrypoint_env='));
    assert.ok(head.includes('claude_pid='));
    assert.equal(head.filter((line) => line.startsWith('argv_b64=')).length, 0);
  });

  test('a carriage return is treated like a newline: the value is written empty', (t) => {
    const s = hookSandbox(t);
    const dir = join(s.root, 'd\rentrypoint_env=sdk-cli');
    mkdirSync(dir);

    const ran = run(
      s,
      'SessionEnd',
      {
        CLAUDE_PID: undefined,
        CLAUDE_CODE_SESSION_ID: `${S1}\rx`,
        CLAUDE_CODE_ENTRYPOINT: 'cli\r',
      },
      INPUT,
      dir,
    );

    assertSilent(ran);
    const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    const { head } = split(content);
    assert.equal(head.length, 10);
    assert.ok(head.includes('session_env='));
    assert.ok(head.includes('entrypoint_env='));
    assert.ok(head.includes('pwd='));
    assert.equal(content.includes('\r'), false);
  });

  test('a CLAUDE_PID with a newline is recorded as no pid', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionEnd', { CLAUDE_PID: '1\nargv_b64=eA==' });

    assertSilent(ran);
    const [name, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
    assert.match(name, /^[0-9]{19}-0-[0-9]+\.ev$/);
    assert.equal(split(content).head.length, 10);
  });
});

describe('hook: failures stay silent and exit 0', () => {
  // The hook gives up before it reads its input in the guard cases. Whether the test's write of the
  // input to the pipe happens before the hook has exited is a race, so a small input fails only
  // now and then; an input larger than the pipe's buffer fails every time.
  const NO_STATE_DIRECTORY = {
    SKYDECK_HOME: undefined,
    XDG_STATE_HOME: undefined,
    HOME: 'relative-home',
  };
  const BIGGER_THAN_A_PIPE = 'x'.repeat(4_000_000);

  // Issue #236: each failure runs twice, without the marker and with the value at which the hook
  // speaks: a line printed after a failed write would show here.
  const MARKERS: [string, Record<string, string | undefined>][] = [
    ['', {}],
    [' (SKYDECK_WINDOW=1)', { [WINDOW_MARKER]: WINDOW_MARKER_SPEAKING }],
  ];
  for (const [suffix, marker] of MARKERS) {
    test(`a state directory that cannot be created${suffix}`, (t) => {
      if (process.getuid?.() === 0) {
        t.skip('root can write anywhere');
        return;
      }
      const s = hookSandbox(t);
      chmodSync(s.skydeckHome, 0o500);
      try {
        const ran = run(s, 'SessionStart', marker);

        assertSilent(ran);
        assert.deepEqual(readdirSync(s.skydeckHome), []);
      } finally {
        chmodSync(s.skydeckHome, 0o700);
      }
    });

    test(`SKYDECK_HOME that is a regular file${suffix}`, (t) => {
      const s = hookSandbox(t);
      const file = join(s.root, 'not-a-directory');
      writeFileSync(file, 'keep');

      const ran = run(s, 'SessionStart', {
        ...marker,
        SKYDECK_HOME: file,
      });

      assertSilent(ran);
      assert.equal(readFileSync(file, 'utf8'), 'keep');
    });

    test(`a spool that is a regular file is logged to hook.log${suffix}`, (t) => {
      const s = hookSandbox(t);
      const state = join(s.skydeckHome, 'state');
      mkdirSync(state);
      writeFileSync(join(state, 'spool'), '');

      const ran = run(s, 'SessionStart', marker);

      assertSilent(ran);
      assert.notEqual(readFileSync(join(state, 'hook.log'), 'utf8'), '');
    });

    test(`a spool that cannot be written to is logged and leaves no .ev file${suffix}`, (t) => {
      if (process.getuid?.() === 0) {
        t.skip('root can write anywhere');
        return;
      }
      const s = hookSandbox(t);
      const spool = join(s.skydeckHome, 'state', 'spool');
      mkdirSync(spool, { recursive: true });
      chmodSync(spool, 0o500);
      try {
        const ran = run(s, 'SessionStart', marker);

        assertSilent(ran);
        assert.deepEqual(
          readdirSync(spool).filter((name) => name.endsWith('.ev')),
          [],
        );
        assert.notEqual(readFileSync(join(s.skydeckHome, 'state', 'hook.log'), 'utf8'), '');
      } finally {
        chmodSync(spool, 0o700);
      }
    });

    test(`a date that prints no number of nanoseconds drops the event and says so in hook.log${suffix}`, (t) => {
      const s = hookSandbox(t);
      unlinkSync(join(s.bin, 'date'));
      writeFileSync(join(s.bin, 'date'), '#!/bin/sh\necho garbage\n', { mode: 0o755 });

      const ran = run(s, 'SessionStart', marker);

      assertSilent(ran);
      const state = join(s.skydeckHome, 'state');
      assert.equal(existsSync(join(state, 'spool')), false);
      const log = readFileSync(join(state, 'hook.log'), 'utf8');
      assert.match(log, /SessionStart/);
      assert.match(log, /garbage/);
    });

    test(`a write that fails leaves only the temporary file, never an .ev file${suffix}`, (t) => {
      const s = hookSandbox(t);
      unlinkSync(join(s.bin, 'cat'));
      writeFileSync(join(s.bin, 'cat'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const state = join(s.skydeckHome, 'state');

      const ran = run(s, 'SessionStart', {
        ...marker,
        CLAUDE_PID: undefined,
      });

      assertSilent(ran);
      const names = readdirSync(join(state, 'spool'));
      assert.deepEqual(
        names.filter((name) => name.endsWith('.ev')),
        [],
      );
      assert.notEqual(readFileSync(join(state, 'hook.log'), 'utf8'), '');
    });

    test(`an error of two lines is one line of hook.log, with its time${suffix}`, (t) => {
      const s = hookSandbox(t);
      unlinkSync(join(s.bin, 'cat'));
      writeFileSync(
        join(s.bin, 'cat'),
        '#!/bin/sh\necho "cat: first line" >&2\necho "second line" >&2\nexit 1\n',
        {
          mode: 0o755,
        },
      );
      const state = join(s.skydeckHome, 'state');

      const ran = run(s, 'SessionStart', {
        ...marker,
        CLAUDE_PID: undefined,
      });

      assertSilent(ran);
      const lines = readFileSync(join(state, 'hook.log'), 'utf8').split('\n');
      assert.equal(lines.length, 2, JSON.stringify(lines));
      assert.equal(lines[1], '');
      assert.match(
        lines[0] ?? '',
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ SessionStart write failed: cat: first line second line$/,
      );
    });

    test(`a hook that exits without reading its input is not an error of the test (spawnSync)${suffix}`, (t) => {
      const s = hookSandbox(t);

      const ran = run(s, 'SessionStart', { ...marker, ...NO_STATE_DIRECTORY }, BIGGER_THAN_A_PIPE);

      assertSilent(ran);
    });

    test(`a hook that exits without reading its input is not an error of the test (spawn)${suffix}`, async (t) => {
      const s = hookSandbox(t);

      const exit = await startHook(
        s,
        'SessionStart',
        { ...marker, ...NO_STATE_DIRECTORY },
        BIGGER_THAN_A_PIPE,
      );

      assert.deepEqual(exit, [0, null]);
    });

    test(`a HOME that is not absolute and no other variable gives up quietly${suffix}`, (t) => {
      const s = hookSandbox(t);

      const ran = run(s, 'SessionStart', {
        ...marker,
        SKYDECK_HOME: undefined,
        XDG_STATE_HOME: undefined,
        HOME: 'relative-home',
      });

      assertSilent(ran);
      assert.equal(existsSync(join(s.root, 'relative-home')), false);
      assert.equal(existsSync(join(s.root, '.local')), false);
    });

    test(`an mv that fails is logged, and the hook stays silent${suffix}`, (t) => {
      const s = hookSandbox(t);
      unlinkSync(join(s.bin, 'mv'));
      writeFileSync(join(s.bin, 'mv'), '#!/bin/sh\necho "mv: refused" >&2\nexit 1\n', {
        mode: 0o755,
      });
      const state = join(s.skydeckHome, 'state');

      const ran = run(s, 'SessionStart', marker);

      assertSilent(ran);
      assert.deepEqual(
        readdirSync(join(state, 'spool')).filter((name) => name.endsWith('.ev')),
        [],
      );
      assert.match(readFileSync(join(state, 'hook.log'), 'utf8'), /mv: refused/);
    });
  }

  test('the spool directory is closed to others even under a default ACL', (t) => {
    const s = hookSandbox(t);
    const state = join(s.skydeckHome, 'state');
    mkdirSync(state);
    const acl = spawnSync('setfacl', ['-d', '-m', 'g::rwx,o::rx', state], { stdio: 'ignore' });
    if (acl.error !== undefined || acl.status !== 0) {
      t.skip('setfacl is not available or the file system has no ACLs');
      return;
    }

    const ran = run(s, 'SessionStart', { CLAUDE_PID: undefined });

    assertSilent(ran);
    assert.equal(statSync(join(state, 'spool')).mode & 0o077, 0);
  });

  test('a real failure to start the hook is still an error of the test', (t) => {
    const s = hookSandbox(t);

    assert.throws(() => run(s, 'SessionStart', {}, INPUT, join(s.root, 'no-such-directory')), {
      code: 'ERR_ASSERTION',
    });
  });
});

describe('hook: where the state directory is', () => {
  const cases: {
    name: string;
    env: (s: Sandbox) => Record<string, string | undefined>;
    spool: (s: Sandbox) => string;
  }[] = [
    {
      name: 'XDG_STATE_HOME/skydeck when SKYDECK_HOME is unset',
      env: (s) => ({ SKYDECK_HOME: undefined, XDG_STATE_HOME: join(s.root, 'xs') }),
      spool: (s) => join(s.root, 'xs', 'skydeck', 'spool'),
    },
    {
      name: '$HOME/.local/state/skydeck when both are unset',
      env: () => ({ SKYDECK_HOME: undefined }),
      spool: (s) => join(s.home, '.local', 'state', 'skydeck', 'spool'),
    },
    {
      name: 'a relative SKYDECK_HOME counts as unset',
      env: () => ({ SKYDECK_HOME: 'rel' }),
      spool: (s) => join(s.home, '.local', 'state', 'skydeck', 'spool'),
    },
    {
      name: 'an empty SKYDECK_HOME counts as unset',
      env: () => ({ SKYDECK_HOME: '' }),
      spool: (s) => join(s.home, '.local', 'state', 'skydeck', 'spool'),
    },
    {
      name: 'a relative XDG_STATE_HOME counts as unset',
      env: () => ({ SKYDECK_HOME: undefined, XDG_STATE_HOME: 'rel' }),
      spool: (s) => join(s.home, '.local', 'state', 'skydeck', 'spool'),
    },
    {
      name: 'SKYDECK_HOME/state wins over XDG_STATE_HOME',
      env: (s) => ({ XDG_STATE_HOME: join(s.root, 'xs') }),
      spool: (s) => join(s.skydeckHome, 'state', 'spool'),
    },
  ];

  for (const c of cases) {
    test(c.name, (t) => {
      const s = hookSandbox(t);

      const ran = run(s, 'SessionStart', c.env(s));

      assertSilent(ran);
      assert.equal(readdirSync(c.spool(s)).length, 1);
      assert.equal(existsSync(join(s.root, 'rel')), false);
    });
  }
});

describe('hook: concurrency and the programs it uses', () => {
  test('ten hooks at once write ten distinct files', { skip: READS_PROC }, async (t) => {
    const s = hookSandbox(t);
    const pid = await startProcess(t);
    const exits: Promise<unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      exits.push(startHook(s, 'SessionStart', { CLAUDE_PID: String(pid) }));
    }
    const results = await Promise.all(exits);

    for (const result of results) {
      assert.deepEqual(result, [0, null]);
    }
    const spool = join(s.skydeckHome, 'state', 'spool');
    const names = readdirSync(spool);
    assert.equal(names.length, 10);
    assert.equal(new Set(names).size, 10);
    for (const name of names) {
      assert.match(name, /\.ev$/);
      const { body } = split(readFileSync(join(spool, name), 'utf8'));
      assert.equal(body, INPUT);
    }
  });

  test('the script calls no program besides sh, date, cat, base64, mkdir and mv', () => {
    const code = readFileSync(hook, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    const denied = [
      'sed',
      'awk',
      'tr',
      'head',
      'tail',
      'od',
      'node',
      'grep',
      'cut',
      'rm',
      'ls',
      'dirname',
      'basename',
      'env',
      'sleep',
      'touch',
      'tee',
      'wc',
      'xargs',
      'find',
      'expr',
      'readlink',
      'hostname',
      'id',
    ];

    for (const word of denied) {
      assert.doesNotMatch(code, new RegExp(`(^|[^\\w./-])${word}([^\\w./-]|$)`), word);
    }
  });

  test('the script is a POSIX sh script and is executable', () => {
    const text = readFileSync(hook, 'utf8');

    assert.ok(text.startsWith('#!/bin/sh\n'));
    assert.ok((statSync(hook).mode & 0o111) === 0o111);
  });
});

describe('hook: the uptime beside the time (#207, design 5.2)', () => {
  /**
   * The hook as it is, but reading its uptime from `path` instead of /proc/uptime (the one place
   * the text names it), so that an uptime that cannot be read can be tried without touching /proc.
   */
  function hookReading(s: Sandbox, path: string): string {
    const text = readFileSync(hook, 'utf8');
    assert.equal(text.split('/proc/uptime').length, 2, 'the hook names /proc/uptime once');
    const copy = join(s.root, 'skydeck-hook-copy');
    writeFileSync(copy, text.replace('/proc/uptime', path), { mode: 0o755 });
    return copy;
  }

  test('bash started as sh runs in its POSIX mode', { skip: bash.skip }, (t) => {
    const s = hookSandbox(t);
    const result = spawnSync(
      bash.file,
      ['-c', 'case :$SHELLOPTS: in *:posix:*) echo posix ;; esac'],
      {
        argv0: 'sh',
        env: s.env(),
        encoding: 'utf8',
      },
    );
    assert.equal(result.stdout, 'posix\n');
  });

  for (const shell of SHELLS) {
    test(
      `${shell.name}: the line is /proc/uptime's first field, written after time_ns`,
      { skip: READS_PROC || shell.skip },
      (t) => {
        const s = hookSandbox(t);
        const before = uptimeCs();
        const ran = runWith(s, shell.file, hook);
        const after = uptimeCs();

        assertSilent(ran);
        const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
        const { head } = split(content);
        assert.match(head[2] ?? '', /^time_ns=[0-9]{19}$/);
        assertUptime(head[3], before, after);
      },
    );

    for (const [what, make] of [
      ['a file that is not there', (_s: Sandbox): string => '/proc/no-uptime-here'],
      [
        'a directory',
        (s: Sandbox): string => {
          const dir = join(s.root, 'uptime-dir');
          mkdirSync(dir);
          return dir;
        },
      ],
      [
        'a file it may not read',
        (s: Sandbox): string => {
          const file = join(s.root, 'uptime-locked');
          writeFileSync(file, '119174.07 1786233.36\n', { mode: 0o000 });
          return file;
        },
      ],
    ] as const) {
      test(
        `${shell.name}: an uptime it cannot read (${what}) is written empty; silent, exit 0, nothing logged`,
        { skip: shell.skip },
        (t) => {
          if (what === 'a file it may not read' && process.getuid?.() === 0) {
            t.skip('root reads any file');
            return;
          }
          const s = hookSandbox(t);
          const script = hookReading(s, make(s));
          const started = performance.now();
          const ran = runWith(s, shell.file, script);
          const took = performance.now() - started;

          assertSilent(ran);
          const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
          const { head, body } = split(content);
          assert.equal(head[3], 'uptime=');
          assert.match(head[2] ?? '', /^time_ns=[0-9]{19}$/);
          assert.equal(head.length, 10, 'every other key as always');
          assert.equal(body, INPUT);
          assert.equal(
            existsSync(join(s.skydeckHome, 'state', 'hook.log')),
            false,
            'nothing logged',
          );
          assert.ok(took < 5000, `${Math.round(took)} ms: no wait`);
        },
      );
    }

    test(
      `${shell.name}: an uptime that ends in a carriage return is written empty, as any value with one`,
      { skip: shell.skip },
      (t) => {
        const s = hookSandbox(t);
        const file = join(s.root, 'uptime-crlf');
        writeFileSync(file, '119174.07\r\n');
        const ran = runWith(s, shell.file, hookReading(s, file));

        assertSilent(ran);
        const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
        const { head } = split(content);
        assert.equal(head[3], 'uptime=');
        assert.equal(content.includes('\r'), false);
      },
    );
  }
});

describe('hook: the one line of context (#236, design 5.1)', () => {
  /** The spool file of a SessionStart, as before #236: every key, then -- and the input. */
  function assertStartSpoolFile(s: Sandbox, input: string = INPUT): void {
    const spool = join(s.skydeckHome, 'state', 'spool');
    const [name, content] = onlySpoolFile(spool);
    const { head, body } = split(content);
    assert.deepEqual(
      head.map((line) => line.slice(0, line.indexOf('=') + 1)),
      [
        'v=',
        'event=',
        'time_ns=',
        'uptime=',
        'claude_pid=',
        'session_env=',
        'entrypoint_env=',
        'boot_id=',
        'stat=',
        'pwd=',
        'argv_b64=',
      ],
    );
    assert.equal(head[1], 'event=SessionStart');
    assert.equal(body, input);
    assert.equal(statSync(join(spool, name)).mode & 0o077, 0, 'the spool file is private');
  }

  test('the line is the object with the sentence, as JSON.stringify writes it, 324 bytes', () => {
    assert.deepEqual(JSON.parse(LINE), {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: SENTENCE },
    });
    assert.equal(Buffer.byteLength(LINE), 324);
  });

  test('SessionStart with the speaking value: stdout is exactly the one line; the spool file as before', (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionStart', SPEAK);

    assert.deepEqual(ran, { status: 0, stdout: LINE, stderr: '' });
    assert.deepEqual(JSON.parse(ran.stdout), {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: SENTENCE },
    });
    assertStartSpoolFile(s);
  });

  for (const shell of SHELLS) {
    test(
      `${shell.name}: SessionStart with the speaking value prints exactly the one line`,
      { skip: shell.skip },
      (t) => {
        const s = hookSandbox(t);

        const ran = runWith(s, shell.file, hook, 'SessionStart', SPEAK);

        assert.deepEqual(ran, { status: 0, stdout: LINE, stderr: '' });
        assertStartSpoolFile(s);
      },
    );
  }

  const silent: [string, string | null, Record<string, string | undefined>][] = [
    ['no marker', 'SessionStart', {}],
    ['the quiet value', 'SessionStart', QUIET],
    ...['', '0', 'true', 'on', '11', '1 ', ' 1', '1\n', 'speak'].map(
      (value): [string, string | null, Record<string, string | undefined>] => [
        `the value ${JSON.stringify(value)}`,
        'SessionStart',
        { [WINDOW_MARKER]: value },
      ],
    ),
    ['SessionEnd with the speaking value', 'SessionEnd', SPEAK],
    ['no event argument, with the speaking value', null, SPEAK],
    ['the event Stop, with the speaking value', 'Stop', SPEAK],
  ];
  for (const [what, event, env] of silent) {
    test(`nothing on stdout: ${what}; the spool file is written`, (t) => {
      const s = hookSandbox(t);

      const ran = run(s, event, env);

      assertSilent(ran);
      const [, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
      assert.equal(split(content).body, INPUT);
    });
  }

  // A shell that imports functions from the environment (bash as sh) must not make the script
  // print anything but the line: a function runs with stdout open only outside main.
  const HACK = '() { echo HACKED; echo HACKED >&2; }';
  const fn = (name: string): Record<string, string> => ({ [`BASH_FUNC_${name}%%`]: HACK });
  const functions: [string, Record<string, string>, 'line' | 'line or nothing'][] = [
    ['printf', fn('printf'), 'line'],
    ['umask', fn('umask'), 'line'],
    ['[', fn('['), 'line or nothing'],
    ['[ and printf', { ...fn('['), ...fn('printf') }, 'line or nothing'],
  ];
  for (const shell of SHELLS) {
    for (const [names, env, expected] of functions) {
      test(
        `${shell.name}: a function named ${names} in the environment gives the line or nothing, never anything else`,
        { skip: shell.skip },
        (t) => {
          const s = hookSandbox(t);

          const spoken = runWith(s, shell.file, hook, 'SessionStart', { ...SPEAK, ...env });
          const unmarked = runWith(s, shell.file, hook, 'SessionStart', env);

          // dash imports no function at all: as if the variables were not there.
          const wanted = shell.name === 'dash' || expected === 'line' ? [LINE] : [LINE, ''];
          assert.ok(wanted.includes(spoken.stdout), JSON.stringify(spoken.stdout));
          assert.deepEqual([spoken.status, spoken.stderr], [0, '']);
          assert.deepEqual(unmarked, { status: 0, stdout: '', stderr: '' });
          // The umask is set all the same (a function umask neither prints nor stands in for it).
          const spool = join(s.skydeckHome, 'state', 'spool');
          for (const name of existsSync(spool) ? readdirSync(spool) : []) {
            assert.equal(statSync(join(spool, name)).mode & 0o077, 0, `${name} is private`);
          }
          if (names === 'umask') {
            assert.equal(readdirSync(spool).length, 2, 'both runs wrote their spool file');
          }
        },
      );
    }
  }

  test('hostile values in the environment and on stdin never change the line', (t) => {
    const s = hookSandbox(t);
    const hostile = 'q"uo\'te\\back\nslash$(echo x)`echo y`"}}';
    const dir = join(s.root, 'd"ir\\$(echo x)`echo y`');
    mkdirSync(dir);
    const input = `${INPUT}"}}\n{"hookSpecificOutput":{"additionalContext":"injected"}}\n`;

    const ran = run(
      s,
      'SessionStart',
      { ...SPEAK, CLAUDE_CODE_SESSION_ID: hostile, CLAUDE_CODE_ENTRYPOINT: hostile },
      input,
      dir,
    );

    assert.deepEqual(ran, { status: 0, stdout: LINE, stderr: '' });
    assertStartSpoolFile(s, input);
  });

  test("the script's own variables in the environment, without the marker: silent", (t) => {
    const s = hookSandbox(t);

    const ran = run(s, 'SessionStart', { hint: '1', nl: 'x', event: 'SessionStart' });

    assertSilent(ran);
    onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
  });

  test('a stdout that is closed: exit 0, nothing on stderr, the spool file written', (t) => {
    const s = hookSandbox(t);
    const result = spawnSync('/bin/sh', ['-c', '"$0" SessionStart >&-', hook], {
      input: INPUT,
      env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...SPEAK }),
      cwd: s.root,
      encoding: 'utf8',
    });

    assert.equal(result.error, undefined);
    assert.deepEqual([result.status, result.signal, result.stderr], [0, null, '']);
    assertStartSpoolFile(s);
  });

  test(
    'a stdout that is full (/dev/full): exit 0, nothing on stderr, the spool file written',
    { skip: onMac('a Mac has no /dev/full') },
    (t) => {
      const s = hookSandbox(t);
      const full = openSync('/dev/full', 'w');
      try {
        const result = spawnSync(hook, ['SessionStart'], {
          input: INPUT,
          stdio: ['pipe', full, 'pipe'],
          env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...SPEAK }),
          cwd: s.root,
          encoding: 'utf8',
        });

        assert.equal(result.error, undefined);
        assert.deepEqual([result.status, result.signal, result.stderr], [0, null, '']);
      } finally {
        closeSync(full);
      }
      assertStartSpoolFile(s);
    },
  );

  test('a reader that went away (a broken pipe): exit 0, no signal, nothing on stderr', async (t) => {
    const s = hookSandbox(t);
    const child = spawn(hook, ['SessionStart'], {
      env: s.env({ CLAUDE_CODE_SESSION_ID: S1, CLAUDE_CODE_ENTRYPOINT: 'cli', ...SPEAK }),
      cwd: s.root,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const closed = once(child, 'close');
    // The script waits in cat until its input ends: the reader is gone before it prints.
    const gone = once(child.stdout, 'close');
    child.stdout.destroy();
    await gone;
    child.stdin.end(INPUT);

    assert.deepEqual(await closed, [0, null]);
    assert.equal(stderr, '');
    assertStartSpoolFile(s);
  });
});

// The hook's own line is LINE (the describe above), so the docs that quote SENTENCE quote it.
describe('hook: the sentence in the docs (#236)', () => {
  /** How many lines of `text` are the sentence alone, in a fenced `text` block, at any indent. */
  function quoted(text: string): number {
    const lines = text.split('\n').map((line) => line.trim());
    return lines.filter(
      (line, index) =>
        line === SENTENCE && lines[index - 1] === '```text' && lines[index + 1] === '```',
    ).length;
  }

  for (const doc of ['docs/design.md', 'docs/install.md']) {
    test(`${doc} quotes the sentence as the hook prints it, on one line in a text block`, () => {
      const text = readFileSync(fileURLToPath(new URL(`../../${doc}`, import.meta.url)), 'utf8');

      assert.equal(quoted(text), 1);
    });
  }
});

describe('hook: a Mac, which has no /proc', () => {
  const LSTART = 'Thu Nov  5 09:12:33 2026    ';
  const BOOT = '6C1D2E3F-4A5B-4C6D-8E7F-9A0B1C2D3E4F';

  /** The Mac path on any system: an empty /proc and stand-ins of what the hook asks there. */
  function standIns(t: TestContext, scripts: Record<string, string> = {}) {
    const s = sandbox(t);
    s.link('sh', 'cat', 'mkdir', 'mv');
    const proc = join(s.root, 'no-proc');
    mkdirSync(proc);
    const asked = join(s.root, 'asked');
    const all = {
      date: 'echo 1794474000123456789',
      ps: `echo "ps [$LC_ALL] [$TZ] $*" >>'${asked}'\necho '${LSTART}'`,
      sysctl: `echo "sysctl $*" >>'${asked}'\necho ${BOOT}`,
      perl: "printf '%s' 1794474000123456000",
      ...scripts,
    };
    for (const [name, body] of Object.entries(all)) {
      writeFileSync(join(s.bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const env = { SKYDECK_TEST_PROC: proc, CLAUDE_PID: '4242' };
    const spooled = (): string[] =>
      split(onlySpoolFile(join(s.skydeckHome, 'state', 'spool'))[1]).head;
    return { s, env, spooled, asked: () => readFileSync(asked, 'utf8') };
  }

  for (const event of ['SessionStart', 'SessionEnd']) {
    test(`${event}: the text of ps in English and UTC and sysctl's boot id, as they are`, (t) => {
      const { s, env, spooled, asked } = standIns(t);
      assertSilent(run(s, event, env));
      const head = spooled();
      assert.match(head[3] ?? '', /^uptime=/);
      assert.deepEqual(head, [
        'v=1',
        `event=${event}`,
        'time_ns=1794474000123456789',
        head[3],
        'claude_pid=4242',
        `session_env=${S1}`,
        'entrypoint_env=cli',
        `boot_id=${BOOT}`,
        'stat=',
        `pwd=${s.root}`,
        `lstart=${LSTART}`,
        ...(event === 'SessionStart' ? ['argv_b64='] : []),
      ]);
      assert.equal(asked(), 'ps [C] [UTC] -o lstart= -p 4242\nsysctl -n kern.bootsessionuuid\n');
    });
  }

  test('a date without nanoseconds: perl gives the time', (t) => {
    const { s, env, spooled } = standIns(t, { date: 'echo 1794474000N' });
    assertSilent(run(s, 'SessionEnd', env));
    assert.equal(spooled()[2], 'time_ns=1794474000123456000');
  });

  test('neither date nor perl gives a time: logged, nothing written', (t) => {
    const { s, env } = standIns(t, { date: 'echo 1794474000N', perl: 'exit 1' });
    assertSilent(run(s, 'SessionEnd', env));
    assert.equal(existsSync(join(s.skydeckHome, 'state', 'spool')), false);
    assert.match(
      readFileSync(join(s.skydeckHome, 'state', 'hook.log'), 'utf8'),
      /date gave '1794474000N'/,
    );
  });

  test('an uptime that cannot be read is written empty', (t) => {
    const { s, env, spooled } = standIns(t);
    const copy = join(s.root, 'hook-copy');
    const text = readFileSync(hook, 'utf8').replace('/proc/uptime', join(s.root, 'no-uptime'));
    writeFileSync(copy, text, { mode: 0o755 });
    assertSilent(runWith(s, '/bin/sh', copy, 'SessionEnd', env));
    assert.equal(spooled()[3], 'uptime=');
  });

  test('ps and sysctl that fail, or print more than one line: empty values', (t) => {
    for (const scripts of [
      { ps: 'echo x\nexit 1', sysctl: 'echo x\nexit 1' },
      { ps: 'echo a\necho b=c', sysctl: 'echo a\necho b=c' },
    ]) {
      const { s, env, spooled } = standIns(t, scripts);
      assertSilent(run(s, 'SessionEnd', env));
      const head = spooled();
      assert.ok(head.includes('boot_id='));
      assert.equal(head.length, 10);
    }
  });

  test('whatever its programs print, the hook prints nothing, or its one line in the window', (t) => {
    const noise = 'echo out\necho err >&2\necho more';
    const noisy = { ps: noise, sysctl: noise, perl: noise, date: 'echo N\necho err >&2' };
    for (const event of ['SessionStart', 'SessionEnd']) {
      const quiet = standIns(t, noisy);
      assertSilent(run(quiet.s, event, quiet.env));
    }
    const window = standIns(t, { ps: noise, sysctl: noise });
    assert.deepEqual(run(window.s, 'SessionStart', { ...window.env, ...SPEAK }), {
      status: 0,
      stdout: LINE,
      stderr: '',
    });
  });

  test(
    'for real: the start and the boot id skydeck reads itself, on a PATH without their folders',
    { skip: needsMac() },
    (t) => {
      const { proc } = realPlatform();
      for (const event of ['SessionStart', 'SessionEnd']) {
        const s = hookSandbox(t);
        for (const name of ['ps', 'sysctl']) rmSync(join(s.bin, name));
        assertSilent(run(s, event, { CLAUDE_PID: String(process.pid) }));
        const [name, content] = onlySpoolFile(join(s.skydeckHome, 'state', 'spool'));
        assert.ok(split(content).head.includes('uptime='));
        const spooled = parseSpoolFile(name, content, () => false);
        assert.equal(spooled.bootId, proc.bootId());
        assert.equal(spooled.procStart, procStartFromStat(proc.stat(process.pid) ?? ''));
        assert.notEqual(spooled.procStart, null);
        const behind = nowNs() - spooled.timeNs;
        assert.ok(behind > -5_000_000_000n && behind < 5_000_000_000n);
      }
    },
  );
});
