/**
 * The one way a test runs a real tmux. The server is the test's own: the `tmux` on the sandbox's
 * PATH, which the test and what skydeck starts both run, is a script that names the server's
 * socket (`-S`, inside the sandbox) whatever the environment says, and refuses once the socket's
 * folder is gone, so that no command can fall back to the user's own server. Every command has a
 * time limit. At the test's end the server is killed before the sandbox is removed, and the test
 * fails when one is left; when the test's process is killed, a guard beside it kills the server.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { procStartOf, stillRuns, until } from './keeper.ts';
import { FIRST_RUN, firstRun, IS_MAC } from './mac.ts';
import type { Sandbox } from './sandbox.ts';

const COMMAND_MS = 5000;
const END_MS = 5000;

export const TMUX_MISSING =
  'tmux is not installed, and the tests of watching a tmux session need it: install tmux on this CI machine';

/** Whether the tests on a real tmux run, are skipped, or fail: on CI a missing tmux is an error. */
export function tmuxTests(found: boolean, ci: string | undefined): 'run' | 'skip' | 'fail' {
  if (found) return 'run';
  return ci === undefined || ci === '' || ci === 'false' ? 'skip' : 'fail';
}

/** The last two: where Homebrew puts it on a Mac. */
const realTmux = (): string | undefined =>
  ['/usr/bin/tmux', '/bin/tmux', '/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].find((path) =>
    existsSync(path),
  );

/** `text` as one word of a shell script. */
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Kills the server on `socket` once this process is gone, however it went: a process in a session
 * of its own that waits for the end of a pipe only this process holds. No hook runs when a test's
 * process is killed, and a tmux server detaches itself from whoever started it.
 */
function startGuard(tmux: string, socket: string, env: Record<string, string>): ChildProcess {
  const script = 'read -r _; exec "$0" -N -S "$1" kill-server';
  const guard = spawn('/bin/sh', ['-c', script, tmux, socket], {
    env,
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  guard.unref();
  (guard.stdin as unknown as { unref(): void }).unref();
  return guard;
}

/** Whether `tmux` refuses send-keys beside a read-only client (tmux 3.7 to 3.8b, tmux issue 5940). */
const refusesKeys = (tmux: string | undefined): boolean =>
  tmux !== undefined &&
  /^tmux 3\.[78]/.test(spawnSync(tmux, ['-V'], { encoding: 'utf8', timeout: COMMAND_MS }).stdout);

/** False when the test is skipped (no tmux on this machine); throws TMUX_MISSING on CI. */
export function hasTmux(t: TestContext): boolean {
  if (IS_MAC && refusesKeys(realTmux())) {
    t.skip('this tmux refuses send-keys beside a read-only client (tmux issue 5940)');
    return false;
  }
  const answer = tmuxTests(realTmux() !== undefined, process.env['CI']);
  if (answer === 'fail') throw new Error(TMUX_MISSING);
  if (answer === 'skip') t.skip('tmux is not installed');
  return answer === 'run';
}

export interface TestTmux {
  /** Puts tmux on the sandbox's PATH and makes the socket's folder; no server is started yet. */
  use(s: Sandbox): void;
  /** What a program needs in its environment to reach this server as its default one. */
  env(): { TMUX_TMPDIR: string; SHELL: string };
  /** Runs one tmux command on this server; its trimmed output. Throws when it fails or hangs. */
  run(...args: string[]): string;
  /** The server's pid, or null when none runs on the socket. Starts none. */
  serverPid(): number | null;
  /** The names of the server's sessions; [] when no server runs. */
  sessions(): string[];
  /** Kills the server and waits until its process is gone. */
  kill(): Promise<void>;
}

/**
 * Call BEFORE the test's sandbox is made: hooks run first in, first out, and this one must find
 * the sandbox still there (it fails the test when it does not).
 */
export function testTmux(t: TestContext): TestTmux {
  let used: { s: Sandbox; dir: string; socket: string; env: Record<string, string> } | null = null;
  /** Every server seen on the socket: pid → process start. */
  const servers = new Map<number, number>();
  let guard: ChildProcess | null = null;

  const inUse = (): NonNullable<typeof used> => {
    assert.ok(used !== null, 'testTmux: use() comes first');
    return used;
  };
  const call = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const { s, socket, env } = inUse();
    assert.ok(socket.startsWith(`${s.root}/`), 'the socket is inside the sandbox');
    const done = spawnSync(join(s.bin, 'tmux'), ['-f', '/dev/null', '-S', socket, ...args], {
      env,
      encoding: 'utf8',
      timeout: COMMAND_MS,
      killSignal: 'SIGKILL',
    });
    if (done.error !== undefined) throw done.error;
    return done;
  };
  const serverPid = (): number | null => {
    const { status, stdout, stderr } = call(['-N', 'display-message', '-p', '#{pid}']);
    if (status !== 0) {
      assert.match(stderr, /no server running|error connecting|server exited|lost server/);
      return null;
    }
    const pid = Number(stdout.trim());
    assert.ok(Number.isSafeInteger(pid) && pid > 1, `not a pid: ${stdout}`);
    const start = procStartOf(pid);
    if (start !== null) servers.set(pid, start);
    return pid;
  };
  const allGone = (): boolean => [...servers].every(([pid, start]) => !stillRuns(pid, start));
  const kill = async (): Promise<void> => {
    if (serverPid() !== null) call(['kill-server']);
    await until(allGone, "the test's tmux server ended", END_MS);
  };

  t.after(async () => {
    if (used === null) return;
    assert.ok(existsSync(used.s.root), 'testTmux(t) must be called before the sandbox is made');
    try {
      await kill();
      assert.equal(serverPid(), null, 'no tmux server is left on the socket');
    } finally {
      // Only what this socket's own server said its pid is, and still that process.
      for (const [pid, start] of servers) {
        if (stillRuns(pid, start)) process.kill(pid, 'SIGKILL');
      }
      guard?.stdin?.end();
      await until(
        () => guard === null || guard.exitCode !== null || guard.signalCode !== null,
        'the guard ended',
        END_MS,
      );
    }
  });

  const reach = (s: Sandbox, dir: string): { TMUX_TMPDIR: string; SHELL: string } => ({
    TMUX_TMPDIR: dir,
    SHELL: join(s.bin, 'sh'),
  });

  return {
    use(s) {
      s.link('sh', 'cat');
      const tmux = realTmux();
      assert.ok(tmux !== undefined, TMUX_MISSING);
      const dir = join(s.root, 'tmux');
      const own = join(dir, `tmux-${process.getuid?.() ?? 0}`);
      mkdirSync(own, { recursive: true, mode: 0o700 });
      const env = s.env({ ...reach(s, dir), TERM: 'xterm-256color' });
      const socket = join(own, 'default');
      writeFileSync(
        join(s.bin, 'tmux'),
        `#!/bin/sh\n${FIRST_RUN}[ -d ${quoted(own)} ] || exit 1\nexec ${quoted(tmux)} -S ${quoted(socket)} "$@"\n`,
        { mode: 0o755, flag: 'wx' },
      );
      firstRun(join(s.bin, 'tmux'));
      used = { s, dir, socket, env };
      guard = startGuard(tmux, socket, env);
    },
    env: () => reach(inUse().s, inUse().dir),
    run(...args) {
      const { status, stdout, stderr } = call(args);
      assert.equal(status, 0, `tmux ${args.join(' ')}: ${stderr.trim()}`);
      if (servers.size === 0) serverPid();
      return stdout.trim();
    },
    serverPid,
    sessions: () =>
      serverPid() === null
        ? []
        : call(['-N', 'ls', '-F', '#{session_name}'])
            .stdout.split('\n')
            .filter((name) => name !== ''),
    kill,
  };
}
