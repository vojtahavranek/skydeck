// The Mac's process facts (src/platform/mac.ts) and the guard on Apple's stubs (real.ts): with
// made-up answers on every system, and with the real ps and sysctl on a Mac. Then the pipes of a
// panel's program on a Mac: real.test.ts has more cases, which need /proc.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  parentPidFromStat,
  procStartFromLstart,
  procStartFromStat,
} from '../../src/claude/procstat.ts';
import { ARGUMENTS_OF_RAW_PY, macProc } from '../../src/platform/mac.ts';
import type { MacAnswer } from '../../src/platform/mac.ts';
import { isUnusableStub, realPlatform } from '../../src/platform/real.ts';
import type { Piped, PipedEnd, Proc } from '../../src/platform/types.ts';
import { until } from '../helpers/keeper.ts';
import { needsMac, psField } from '../helpers/mac.ts';
import { sandbox } from '../helpers/sandbox.ts';
import type { Sandbox } from '../helpers/sandbox.ts';

const ok = (stdout: string): MacAnswer => ({ code: 0, stdout, stderr: '' });
const SNAPSHOT = [
  '    1     0 ??       Thu Nov  5 09:00:00 2026    ',
  ' 4242     1 ttys003  Thu Nov  5 09:12:33 2026    ',
  '',
].join('\n');
const START = Date.UTC(2026, 10, 5, 9, 12, 33) / 1000;

/** macProc on answers by command line; an unknown one fails the test. Its clock is `at.ms`. */
function fake(answers: Record<string, MacAnswer>): {
  proc: Proc;
  calls: string[];
  at: { ms: number };
  gone: Set<number>;
} {
  const calls: string[] = [];
  const at = { ms: 1000 };
  const gone = new Set<number>();
  const proc = macProc(
    (command, args) => {
      const line = [command, ...args].join(' ');
      calls.push(line);
      const answer = answers[line];
      assert.ok(answer, `not expected: ${line}`);
      return answer;
    },
    () => at.ms,
    (pid) => !gone.has(pid),
  );
  return { proc, calls, at, gone };
}
const ALL = '/bin/ps -A -o pid=,ppid=,tty=,lstart=';
const one = (pid: number): string => `/bin/ps -o ppid=,lstart= -p ${pid}`;
const BOOT = '/usr/sbin/sysctl -n kern.bootsessionuuid';

describe('macProc with made-up answers', () => {
  test('stat is shaped like /proc/<pid>/stat: the parent and the start', () => {
    const { proc } = fake({ [ALL]: ok(SNAPSHOT) });
    const line = proc.stat(4242) ?? '';
    assert.match(line, /^4242 \(/);
    assert.equal(parentPidFromStat(line), 1);
    assert.equal(procStartFromStat(line), START);
  });

  test('one snapshot answers for a second; then, or once dropped, it is taken again', () => {
    const { proc, calls, at } = fake({ [ALL]: ok(SNAPSHOT) });
    proc.stat(4242);
    at.ms += 999;
    proc.stat(1);
    assert.deepEqual(calls, [ALL]);
    at.ms += 1;
    proc.stat(1);
    assert.deepEqual(calls, [ALL, ALL]);
    proc.dropSnapshot?.();
    proc.stat(1);
    assert.deepEqual(calls, [ALL, ALL, ALL]);
  });

  test('a process that ended is gone at once, whatever the snapshot still holds', () => {
    const { proc, calls, gone } = fake({ [ALL]: ok(SNAPSHOT) });
    assert.notEqual(proc.stat(4242), null);
    gone.add(4242);
    assert.equal(proc.stat(4242), null);
    assert.deepEqual(calls, [ALL]);
  });

  test('a pid the snapshot does not hold is asked alone before it counts as gone', () => {
    const { proc, calls } = fake({
      [ALL]: ok(SNAPSHOT),
      [one(5000)]: ok(' 4242 Thu Nov  5 09:12:33 2026    \n'),
      [one(5001)]: { code: 1, stdout: '', stderr: '' },
    });
    const line = proc.stat(5000) ?? '';
    assert.equal(parentPidFromStat(line), 4242);
    assert.equal(procStartFromStat(line), START);
    assert.equal(proc.stat(5001), null);
    assert.deepEqual(calls, [ALL, one(5000), one(5001)]);
  });

  test('a number no process of a Mac can have is no process, and nothing is run for it', () => {
    const { proc, calls } = fake({});
    for (const pid of [0, -1, 1.5, Number.NaN, 100_000, 999_999_999]) {
      assert.equal(proc.stat(pid), null, String(pid));
    }
    assert.deepEqual(calls, []);
  });

  test('a ps that fails throws: a process that could not be read is not one that is gone', () => {
    for (const answer of [
      { code: null, stdout: '', stderr: '', error: 'ENOENT' },
      { code: null, stdout: '', stderr: '', error: 'ETIMEDOUT' },
      { code: null, stdout: '', stderr: '' },
      { code: 1, stdout: '', stderr: 'ps: something\n' },
      { code: 2, stdout: '', stderr: '' },
      ok('another form\n'),
    ] satisfies MacAnswer[]) {
      const { proc } = fake({ [ALL]: ok(SNAPSHOT), [one(5000)]: answer });
      assert.throws(() => proc.stat(5000), /cannot read process 5000/, JSON.stringify(answer));
    }
    const { proc } = fake({ [ALL]: { code: 1, stdout: '', stderr: '' } });
    assert.throws(() => proc.stat(4242), /cannot read the processes \(exit 1\)/);
    const other = fake({ [ALL]: ok(' 4242 1 ?? Do Nov  5 09:12:33 2026\n') });
    assert.throws(() => other.proc.stat(4242), /the start of process 4242/);
  });

  test('bootId is lower case and asked once; without the value null; a sysctl that cannot run throws', () => {
    const upper = '6C1D2E3F-4A5B-4C6D-8E7F-9A0B1C2D3E4F';
    const { proc, calls } = fake({ [BOOT]: ok(`${upper}\n`) });
    assert.equal(proc.bootId(), upper.toLowerCase());
    assert.equal(proc.bootId(), upper.toLowerCase());
    assert.deepEqual(calls, [BOOT]);
    const unknown = fake({ [BOOT]: { code: 1, stdout: '', stderr: 'sysctl: unknown oid\n' } });
    assert.equal(unknown.proc.bootId(), null);
    const missing = fake({ [BOOT]: { code: null, stdout: '', stderr: '', error: 'ENOENT' } });
    assert.throws(() => missing.proc.bootId(), /cannot read kern.bootsessionuuid \(ENOENT\)/);
  });

  test('kernelRelease is kern.osrelease, null when it cannot be read', () => {
    const release = '/usr/sbin/sysctl -n kern.osrelease';
    assert.equal(fake({ [release]: ok('25.6.0\n') }).proc.kernelRelease(), '25.6.0');
    const missing = fake({ [release]: { code: null, stdout: '', stderr: '', error: 'ENOENT' } });
    assert.equal(missing.proc.kernelRelease(), null);
  });

  test('uptimeCs is null and runs nothing', () => {
    const { proc, calls } = fake({});
    assert.equal(proc.uptimeCs(), null);
    assert.deepEqual(calls, []);
  });

  test('cmdline is what python3 prints, asked once for a process and again for another with its pid', () => {
    const asked: string[] = [];
    let snapshot = SNAPSHOT;
    let answer: MacAnswer | null = ok(Buffer.from('claude\0--model\0\0').toString('hex'));
    const at = { ms: 0 };
    const proc = macProc(
      () => ok(snapshot),
      () => at.ms,
      () => true,
      (args) => {
        asked.push(args.at(-1) ?? '');
        return answer;
      },
    );
    const text = (pid: number): string | null => {
      const bytes = proc.cmdline(pid);
      return bytes === null ? null : Buffer.from(bytes).toString();
    };
    assert.equal(text(4242), 'claude\0--model\0\0');
    at.ms += 5000;
    assert.equal(text(4242), 'claude\0--model\0\0');
    assert.deepEqual(asked, ['4242']);
    at.ms += 5000;
    snapshot = SNAPSHOT.replace('09:12:33', '10:00:00');
    answer = ok('');
    assert.equal(text(4242), null, 'the answer of no form');
    assert.deepEqual(asked, ['4242', '4242']);
    assert.equal(text(999), null, 'no process');
  });

  test('cmdline: the program’s own no stays; a python3 that failed is asked again after a minute', () => {
    for (const [answer, stays] of [
      [{ code: 1, stdout: '', stderr: '' }, true],
      [{ code: 0, stdout: 'xyz', stderr: '' }, true],
      [null, false],
      [{ code: null, stdout: '', stderr: '', error: 'ETIMEDOUT' }, false],
      [{ code: null, stdout: '', stderr: '' }, false],
      [{ code: 127, stdout: '', stderr: '' }, false],
    ] as const) {
      const at = { ms: 0 };
      let asked = 0;
      let next: MacAnswer | null = answer;
      const proc = macProc(
        () => ok(SNAPSHOT),
        () => at.ms,
        () => true,
        () => {
          asked++;
          return next;
        },
      );
      const name = JSON.stringify(answer);
      assert.equal(proc.cmdline(1), null, name);
      next = ok('6100');
      at.ms = 59_999;
      assert.equal(proc.cmdline(1), null, name);
      assert.equal(asked, 1, name);
      at.ms = 60_000;
      assert.equal(proc.cmdline(1) === null, stays, name);
      assert.equal(asked, stays ? 1 : 2, name);
    }
  });

  test('the arguments of the kernel’s answer, whatever the path’s length; nothing for any other form', () => {
    const answer = (count: number, path: string, rest: string): Buffer => {
      const head = Buffer.alloc(4);
      head.writeInt32LE(count);
      const text = `${path}\0`;
      return Buffer.concat([
        head,
        Buffer.from(text.padEnd(Math.ceil(text.length / 8) * 8, '\0') + rest),
      ]);
    };
    const read = (raw: Buffer): string | null => {
      const ran = spawnSync(
        'python3',
        [
          '-I',
          '-c',
          `import sys\nraw = bytes.fromhex(sys.argv[1])\n${ARGUMENTS_OF_RAW_PY}`,
          raw.toString('hex'),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(ran.stderr, '');
      assert.ok(ran.status === 0 || (ran.status === 1 && ran.stdout === ''));
      return ran.status === 0 ? Buffer.from(ran.stdout, 'hex').toString() : null;
    };
    const ENV = 'SECRET=1\0PATH=/bin\0';
    for (const path of ['/a', '/bin/ab', '/bin/abc', '/bin/abcd']) {
      assert.equal(read(answer(2, path, `claude\0-v\0${ENV}`)), 'claude\0-v\0', path);
      assert.equal(read(answer(3, path, `\0\0-v\0${ENV}`)), '\0\0-v\0', path);
    }
    const shifted = answer(1, '/a', `claude\0${ENV}`);
    shifted[7] = 120; // a byte of text in the filling
    for (const [name, raw] of [
      ['nothing', Buffer.alloc(0)],
      ['the count alone', answer(1, '/a', '').subarray(0, 4)],
      ['no argument', answer(0, '/a', ENV)],
      ['a count below zero', answer(-1, '/a', ENV)],
      ['a path that does not end', answer(1, '/a', '').subarray(0, 6)],
      ['no path', answer(1, '', `claude\0${ENV}`)],
      ['text in the filling', shifted],
      ['cut off within an argument', answer(2, '/a', 'claude\0-v')],
      ['all zeros', Buffer.alloc(64)],
    ] as const) {
      assert.equal(read(raw), null, name);
    }
  });

  test('memAvailableMb: the free, inactive, speculative and purgeable pages of vm_stat', () => {
    const lines = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                                    40304.',
      'Pages active:                                 224782.',
      'Pages inactive:                               221428.',
      'Pages speculative:                              3245.',
      'Pages purgeable:                                 220.',
      'Pages purged:                               86909170.',
      '',
    ];
    const read = (answer: MacAnswer): number | null =>
      fake({ '/usr/bin/vm_stat': answer }).proc.memAvailableMb();
    const text = lines.join('\n');
    assert.equal(read(ok(text)), Math.floor(((40304 + 221428 + 3245 + 220) * 16384) / 1024 / 1024));
    assert.equal(read({ code: 1, stdout: text, stderr: '' }), null);
    assert.equal(read(ok(text.replace('Pages inactive', 'Pages other'))), null);
    assert.equal(read(ok('')), null);
  });

  test('fdTarget is the terminal of standard input, null for none and for another descriptor', () => {
    const { proc } = fake({ [ALL]: ok(SNAPSHOT) });
    assert.equal(proc.fdTarget(4242, 0), '/dev/ttys003');
    assert.equal(proc.fdTarget(1, 0), null);
    assert.equal(proc.fdTarget(4242, 1), null);
    assert.equal(proc.fdTarget(777, 0), null);
    assert.equal(fake({ [ALL]: { code: 1, stdout: '', stderr: '' } }).proc.fdTarget(1, 0), null);
  });

  test('tcpListening: a listener on any address, IPv4 or IPv6; null when netstat fails', () => {
    const netstat = '/usr/sbin/netstat -an -p tcp';
    const text = [
      'Active Internet connections (including servers)',
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)    ',
      'tcp4       0      0  127.0.0.1.47613        *.*                    LISTEN     ',
      'tcp6       0      0  *.8080                 *.*                    LISTEN     ',
      'tcp4       0      0  127.0.0.1.50000        127.0.0.1.7613         ESTABLISHED',
      '',
    ].join('\n');
    const { proc } = fake({ [netstat]: ok(text) });
    for (const [port, listening] of [
      [47613, true],
      [8080, true],
      [7613, false],
      [50000, false],
      [80, false],
      [0, false],
      [70_000, false],
    ] as const) {
      assert.equal(proc.tcpListening(port), listening, String(port));
    }
    for (const failed of [{ code: 1, stdout: '', stderr: '' }, ok('')]) {
      assert.equal(fake({ [netstat]: failed }).proc.tcpListening(80), null);
    }
  });
});

describe('macProc on a Mac', { skip: needsMac() }, () => {
  test('this process: its parent, a start within the last day, the same in two calls', () => {
    const { proc } = realPlatform();
    const line = proc.stat(process.pid) ?? '';
    assert.equal(parentPidFromStat(line), process.ppid);
    const start = procStartFromStat(line) ?? 0;
    const now = Date.now() / 1000;
    assert.ok(now - 86_400 < start && start <= now, `${start}`);
    proc.dropSnapshot?.();
    assert.equal(proc.stat(process.pid), line);
    assert.equal(start, procStartFromLstart(psField(process.pid, 'lstart') ?? '', 'utc'));
  });

  test('a process started after the snapshot is seen, and one that ended is null', async () => {
    const { proc } = realPlatform();
    proc.stat(process.pid); // the snapshot
    const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
    await once(child, 'spawn');
    const pid = child.pid ?? 0;
    assert.equal(parentPidFromStat(proc.stat(pid) ?? ''), process.pid);
    child.kill('SIGKILL');
    await once(child, 'exit');
    assert.equal(proc.stat(pid), null, 'at once');
  });

  test('the arguments of a running program, byte for byte, whatever its path is and never a variable', async (t) => {
    const s = sandbox(t);
    const awkward = ['a b', '', '"\'\\', 'line\nbreak', 'žluť 🙂', '--flag=x=y', '$HOME', ''];
    const holds = async (program: string, argv0: string, args: string[]): Promise<void> => {
      const env = { NOT_AN_ARGUMENT: 'secret' };
      const child = spawn(program, args, { argv0, env, stdio: ['pipe', 'pipe', 'ignore'] });
      try {
        await once(child.stdout, 'data'); // it runs, past every exec of its own
        const bytes = realPlatform().proc.cmdline(child.pid ?? 0);
        const expected = [argv0, ...args].map((arg) => `${arg}\0`).join('');
        assert.equal(Buffer.from(bytes ?? []).toString(), expected, program);
      } finally {
        child.kill('SIGKILL');
      }
    };
    for (let length = 1; length <= 9; length++) {
      const program = join(s.root, 'n'.repeat(length));
      symlinkSync(process.execPath, program);
      const code = 'console.log(1); process.stdin.resume()';
      await holds(program, 'the program', ['-e', code, '--', ...awkward]);
    }
    // An empty first argument: the kernel's filling before it is zeros too.
    await holds('/bin/sh', '', ['-c', 'echo 1; read line; :', ...awkward]);
    assert.equal(realPlatform().proc.cmdline(1), null, 'another user’s');
  });

  test('without a python3 to run the arguments are null', (t) => {
    const s = sandbox(t);
    const before = process.env['PATH'];
    process.env['PATH'] = s.bin;
    try {
      assert.equal(realPlatform().proc.cmdline(process.pid), null);
    } finally {
      process.env['PATH'] = before;
    }
  });

  test('the terminal of standard input: none for a program started without one', async () => {
    const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore', detached: true });
    await once(child, 'spawn');
    assert.equal(realPlatform().proc.fdTarget(child.pid ?? 0, 0), null);
    child.kill('SIGKILL');
  });

  test('the terminal of standard input is the one the program itself names', async () => {
    // `script` gives the program a terminal; its own input must be no socket, as Node's pipes are.
    const inside = `/bin/sh -c 'echo "$$ $(tty) ."; sleep 30'`;
    const child = spawn('/bin/sh', ['-c', `sleep 30 | /usr/bin/script -q /dev/null ${inside}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });
    try {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      await until(() => out.includes(' .'), 'the terminal named');
      const [, pid, tty] = /([0-9]+) (\/dev\/\S+) \./.exec(out) ?? [];
      assert.equal(realPlatform().proc.fdTarget(Number(pid), 0), tty);
    } finally {
      process.kill(-(child.pid ?? 0), 'SIGKILL');
    }
  });

  test('the boot id is a lower-case UUID, the release Darwin’s', () => {
    const { proc, system } = realPlatform();
    assert.equal(system, 'mac');
    assert.match(proc.bootId() ?? '', /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.match(proc.kernelRelease() ?? '', /^[0-9]+\.[0-9.]+$/);
  });
});

describe("Apple's stubs of git and python3 are not started without the developer tools", () => {
  test('the rule', () => {
    const never = (): boolean => assert.fail('asked');
    for (const program of ['/usr/bin/git', '/usr/bin/python3']) {
      assert.equal(
        isUnusableStub(program, 'mac', () => false),
        true,
      );
      assert.equal(
        isUnusableStub(program, 'mac', () => true),
        false,
      );
      assert.equal(isUnusableStub(program, 'linux', never), false);
    }
    assert.equal(isUnusableStub('/opt/homebrew/bin/git', 'mac', never), false);
  });

  /** A Mac whose xcode-select and stubs are scripts that leave marks. */
  function machine(t: TestContext): {
    s: Sandbox;
    platform: ReturnType<typeof realPlatform>;
    developerTools: { xcodeSelect: string; stubs: string[] };
    asked: string;
    started: string;
    answer: string;
    script: (path: string, body: string) => void;
  } {
    const s = sandbox(t);
    s.link('sh', 'cat');
    const asked = join(s.root, 'asked');
    const started = join(s.root, 'started');
    const answer = join(s.root, 'answer');
    const script = (path: string, body: string): void => {
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    };
    const stubs = join(s.root, 'stubs');
    mkdirSync(stubs);
    const names = ['git', 'python3'].map((name) => join(stubs, name));
    for (const stub of names) script(stub, `echo x >> '${started}'`);
    symlinkSync(names[0] ?? '', join(s.bin, 'git')); // reached through a link, as in a sandbox
    const xcodeSelect = join(s.root, 'xcode-select');
    script(xcodeSelect, `echo x >> '${asked}'\n[ -e '${answer}' ] || exit 2\n/bin/cat '${answer}'`);
    const developerTools = { xcodeSelect, stubs: names };
    const platform = realPlatform({ system: 'mac', developerTools });
    return { s, platform, developerTools, asked, started, answer, script };
  }

  test('missing: the start fails as for a program that is not there; installed since: it is started, and not asked again', async (t) => {
    const { s, platform, asked, started, answer, script } = machine(t);
    const env = s.env({ PATH: `${s.bin}:${join(s.root, 'stubs')}` });
    assert.equal(existsSync(asked), false, 'nothing is asked before a start');
    for (const command of ['git', 'python3', join(s.root, 'stubs', 'git')]) {
      const ran = await platform.runner.run(command, [], { env });
      assert.deepEqual([ran.notFound, ran.code], [true, null], command);
      assert.equal(await platform.runner.runInteractive(command, [], { env }), null);
      await assert.rejects(platform.processes.startDetached(command, [], { cwd: s.root, env }), {
        code: 'ENOENT',
      });
    }
    assert.equal(platform.developerTools?.(), false);
    assert.equal(existsSync(started), false);

    // A folder without a git is no answer yet.
    const tools = join(s.root, 'tools');
    writeFileSync(answer, `${tools}\n`);
    assert.equal((await platform.runner.run('git', [], { env })).notFound, true);
    mkdirSync(join(tools, 'usr', 'bin'), { recursive: true });
    script(join(tools, 'usr', 'bin', 'git'), ':');
    assert.equal((await platform.runner.run('git', [], { env })).code, 0);
    assert.equal(existsSync(started), true);

    script(join(s.root, 'xcode-select'), 'exit 2');
    assert.equal((await platform.runner.run('git', [], { env })).code, 0, 'the yes is kept');
  });

  test(
    'a process’s arguments: the stub of python3 is not started for them',
    { skip: needsMac() },
    (t) => {
      const { s, started, developerTools } = machine(t);
      const before = process.env['PATH'];
      process.env['PATH'] = join(s.root, 'stubs');
      try {
        const { proc } = realPlatform({ system: 'mac', developerTools });
        assert.equal(proc.cmdline(process.pid), null);
        assert.equal(existsSync(started), false);
      } finally {
        process.env['PATH'] = before;
      }
    },
  );

  test('another program, and another git first on PATH, are started and nothing is asked', async (t) => {
    const { s, platform, asked, started, script } = machine(t);
    const own = join(s.root, 'own');
    mkdirSync(own);
    script(join(own, 'git'), 'exit 7');
    const env = s.env({ PATH: `${own}:${s.bin}` });
    assert.equal((await platform.runner.run('git', [], { env })).code, 7);
    assert.equal((await platform.runner.run('sh', ['-c', 'exit 3'], { env })).code, 3);
    assert.equal(existsSync(asked), false);
    assert.equal(existsSync(started), false);
  });

  test('on Linux nothing is asked and no member is there', async (t) => {
    const s = sandbox(t);
    s.link('sh');
    const platform = realPlatform({
      system: 'linux',
      developerTools: { xcodeSelect: '/nowhere', stubs: [join(s.bin, 'sh')] },
    });
    assert.equal(platform.developerTools, undefined);
    assert.equal((await platform.runner.run('sh', ['-c', 'exit 4'], { env: s.env() })).code, 4);
  });
});

describe('real pipes on a Mac', { skip: needsMac() }, () => {
  /** `script` in a shell under pipes, its group killed when the test ends. */
  async function piped(
    t: TestContext,
    script: string,
    onLine?: (line: string, program: Piped) => void,
  ): Promise<{ program: Piped; lines: string[]; ended: Promise<PipedEnd>; s: Sandbox }> {
    const s = sandbox(t);
    s.link('sh', 'cat', 'sleep');
    const lines: string[] = [];
    let settle = (_end: PipedEnd): void => {};
    const ended = new Promise<PipedEnd>((resolve) => {
      settle = resolve;
    });
    const program: Piped = await realPlatform().pipes.start('sh', ['-c', script], {
      cwd: s.root,
      env: s.env(),
      maxLineBytes: 1000,
      onLine: (line) => {
        lines.push(line);
        onLine?.(line, program);
      },
      onLongLine: () => {},
      onEnd: settle,
    });
    t.after(() => program.kill());
    return { program, lines, ended, s };
  }

  test('lines go both ways, then the end comes with its status and stderr', async (t) => {
    const { program, lines, ended } = await piped(
      t,
      'read a; read b; echo "$b $a"; echo oops >&2; printf last; exit 3',
    );

    assert.equal(program.write('one'), 'ok');
    assert.equal(program.write('two ✓'), 'ok');

    assert.deepEqual(await ended, { code: 3, signal: null, stderrTail: 'oops\n' });
    assert.deepEqual(lines, ['two ✓ one', 'last']);
    assert.equal(program.write('late'), 'ended');
  });

  test('it leads a group of its own, in its folder, and a child that holds its pipes ends with it', async (t) => {
    const { program, lines, ended, s } = await piped(
      t,
      'sleep 60 & echo "$! $(pwd) $HOME"; read go; exit 0',
    );
    await until(() => lines.length === 1, 'the first line');
    const [child = '', ...rest] = (lines[0] ?? '').split(' ');
    assert.deepEqual(rest, [s.root, s.home]);
    assert.equal(psField(program.pid, 'pgid'), String(program.pid));
    assert.equal(psField(Number(child), 'pgid'), String(program.pid));

    program.write('go');

    assert.equal((await ended).code, 0);
    await until(() => psField(Number(child), 'pid') === null, 'the child is gone');
  });

  test('kill ends it and its children at once, also when they ignore SIGTERM', async (t) => {
    const { program, lines, ended } = await piped(
      t,
      'trap "" TERM HUP; sleep 60 & echo "$!"; wait; sleep 60',
    );
    await until(() => lines.length === 1, 'the first line');

    program.kill();

    const { code, signal } = await ended;
    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGKILL' });
    await until(() => psField(Number(lines[0]), 'pid') === null, 'the child is gone');
  });

  test('pause holds the lines it already sent, resume goes on where it was', async (t) => {
    const { program, lines } = await piped(
      t,
      'n=0; while [ $n -lt 5000 ]; do n=$((n+1)); echo "$n"; done; read go',
      (line, running) => {
        if (line === '10') running.pause();
      },
    );
    await until(() => lines.length >= 10, 'ten lines');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(lines.length, 10);

    program.resume();

    await until(() => lines.length === 5000, 'every line');
    assert.deepEqual(
      lines,
      Array.from({ length: 5000 }, (_, n) => String(n + 1)),
    );
  });

  test('a program or a folder that does not exist rejects with ENOENT', async (t) => {
    const s = sandbox(t);
    s.link('sh');
    const rest = {
      env: s.env(),
      maxLineBytes: 10,
      onLine: () => {},
      onLongLine: () => {},
      onEnd: () => assert.fail('nothing ran'),
    };
    const { pipes } = realPlatform();

    await assert.rejects(pipes.start('no-such-program', [], { ...rest, cwd: s.root }), {
      code: 'ENOENT',
    });
    await assert.rejects(pipes.start('sh', [], { ...rest, cwd: join(s.root, 'missing') }), {
      code: 'ENOENT',
    });
  });
});
