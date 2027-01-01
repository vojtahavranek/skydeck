// The Mac's process facts (src/platform/mac.ts) and the guard on Apple's stubs (real.ts): with
// made-up answers on every system, and with the real ps and sysctl on a Mac. Then the pipes of a
// panel's program on a Mac: real.test.ts has more cases, which need /proc.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
import { macProc } from '../../src/platform/mac.ts';
import type { MacAnswer } from '../../src/platform/mac.ts';
import { isUnusableStub, realPlatform } from '../../src/platform/real.ts';
import type { Piped, PipedEnd, Proc } from '../../src/platform/types.ts';
import { until } from '../helpers/keeper.ts';
import { needsMac, psField } from '../helpers/mac.ts';
import { sandbox } from '../helpers/sandbox.ts';
import type { Sandbox } from '../helpers/sandbox.ts';

const ok = (stdout: string): MacAnswer => ({ code: 0, stdout, stderr: '' });
const SNAPSHOT = [
  '    1     0 Thu Nov  5 09:00:00 2026    ',
  ' 4242     1 Thu Nov  5 09:12:33 2026    ',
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
const ALL = '/bin/ps -A -o pid=,ppid=,lstart=';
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
    const other = fake({ [ALL]: ok(' 4242 1 Do Nov  5 09:12:33 2026\n') });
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

  test('uptimeCs is null and runs nothing, and so is what M1 leaves out', () => {
    const { proc, calls } = fake({});
    assert.equal(proc.uptimeCs(), null);
    assert.equal(proc.cmdline(4242), null);
    assert.equal(proc.memAvailableMb(), null);
    assert.equal(proc.fdTarget(4242, 0), null);
    assert.equal(proc.tcpListening(80), null);
    assert.deepEqual(calls, []);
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
    const platform = realPlatform({
      system: 'mac',
      developerTools: { xcodeSelect, stubs: names },
    });
    return { s, platform, asked, started, answer, script };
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
