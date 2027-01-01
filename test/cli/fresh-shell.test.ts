// Issue #235 (S2 5.2, 15.5, 16.3): the fresh login shell `skydeck doctor` starts inside the window,
// as a module. The pure parts on their own; the run with the suite's stand-in only
// (loginShellStandin: a `#!/bin/sh` script in the test's sandbox named bash, zsh or fish, which
// reads no profile), on a real test platform. Never a real shell, never a real startup file.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BASE_PATH,
  baseEnvironment,
  commandText,
  FRESH_SHELL_MS,
  freshShellEnvironment,
  parseDump,
  shellKind,
  startupOnly,
} from '../../src/cli/fresh-shell.ts';
import type { FreshShell } from '../../src/cli/fresh-shell.ts';
import type { Platform } from '../../src/platform/types.ts';
import { comparableEnvironment } from '../../src/window/env-compare.ts';
import { procStartOf, stillRuns, until } from '../helpers/keeper.ts';
import { onMac } from '../helpers/mac.ts';
import { realTestPlatform } from '../helpers/platform.ts';
import { loginShellStandin, shellStandin } from '../helpers/shell-standin.ts';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

const B = 'b'.repeat(32);
const E = 'e'.repeat(32);

/** A dump as /bin/sh prints it: `<begin>\0`, each field and `\0`, `<end>\0`. */
const dump = (fields: string[], begin = B, end = E): string =>
  [begin, ...fields, end].map((field) => `${field}\0`).join('');

describe('the fresh shell: the pure parts', () => {
  test('the shell’s kind by its base name, exactly', () => {
    assert.equal(shellKind('/bin/bash'), 'bash');
    assert.equal(shellKind('/usr/local/bin/zsh'), 'zsh');
    assert.equal(shellKind('/usr/bin/fish'), 'fish');
    for (const other of ['/bin/sh', '/bin/dash', '/opt/bash-5/bin/bash5', '/bin/rbash', null]) {
      assert.equal(shellKind(other), null, String(other));
    }
  });

  test('the command text for given markers, exactly', () => {
    assert.equal(
      commandText(B, E),
      `/bin/sh -c 'printf "%s\\0" ${B}; /usr/bin/env -0; printf "%s\\0" ${E}'`,
    );
    assert.equal(FRESH_SHELL_MS, 10_000);
  });

  test('parseDump: the variables between the markers', () => {
    assert.deepEqual(parseDump(dump(['A=1', 'B=two']), B, E), { A: '1', B: 'two' });
    // Text a startup file printed stands before the begin in its field, and after the end.
    assert.deepEqual(parseDump(`hello\nworld ${dump(['A=1'])}bye\0more`, B, E), { A: '1' });
    assert.deepEqual(parseDump(dump(['A=line one\nline two', 'B=x=y=z']), B, E), {
      A: 'line one\nline two',
      B: 'x=y=z',
    });
    assert.deepEqual(parseDump(dump(['NOEQUALS', '=empty name', 'A=1']), B, E), { A: '1' });
    assert.deepEqual(parseDump(dump(['A=first', 'A=second']), B, E), { A: 'first' });
    assert.deepEqual(parseDump(dump(['__proto__=x']), B, E), JSON.parse('{"__proto__":"x"}'));
    // A name that is not an identifier is kept when it stands in the dump (dash does not hand
    // such a name on, so the fresh shell does not show it: a limit, S2 5.2).
    assert.deepEqual(parseDump(dump(['BASH_FUNC_f%%=() {  echo; }']), B, E), {
      'BASH_FUNC_f%%': '() {  echo; }',
    });
  });

  test('parseDump: no begin, no end, the end before the begin, nothing between, echoed markers', () => {
    assert.equal(parseDump(`A=1\0${E}\0`, B, E), null, 'no begin');
    assert.equal(parseDump(`${B}\0A=1\0`, B, E), null, 'no end');
    assert.equal(parseDump(`${E}\0A=1\0${B}\0`, B, E), null, 'the end before the begin');
    assert.equal(parseDump(dump([]), B, E), null, 'nothing between');
    // A trace of the command line holds the markers without NUL: it cannot be taken for them.
    const echoed = `+ /bin/sh -c 'printf "%s\\0" ${B}; /usr/bin/env -0; printf "%s\\0" ${E}'\n`;
    assert.deepEqual(parseDump(`${echoed}${dump(['A=1'])}`, B, E), { A: '1' });
    assert.equal(parseDump(echoed, B, E), null);
  });

  test('startupOnly: what the base gave is not the shell’s own', () => {
    const base = { HOME: '/h', SHELL: '/bin/bash', PATH: BASE_PATH };
    assert.deepEqual(
      startupOnly(
        { HOME: '/h', SHELL: '/bin/zsh', ADDED: '1', PATH: `/mine/bin:${BASE_PATH}:/also` },
        base,
      ),
      { SHELL: '/bin/zsh', ADDED: '1', PATH: '/mine/bin:/also' },
    );
    assert.deepEqual(startupOnly({ PATH: '/usr/bin:/bin' }, base), {}, 'only base entries');
    assert.deepEqual(startupOnly({ LANG: 'C' }, base), { LANG: 'C' }, 'not in the base: kept');
  });

  test('baseEnvironment: exactly the table’s names, and nothing else of the environment', () => {
    const platform = (env: Record<string, string>): Parameters<typeof baseEnvironment>[0] => ({
      env,
      homeDir: '/home/you',
      userName: 'you',
      loginShell: '/bin/bash',
    });
    const fixed = {
      HOME: '/home/you',
      USER: 'you',
      LOGNAME: 'you',
      SHELL: '/bin/bash',
      TERM: 'xterm-256color',
      PATH: BASE_PATH,
    };
    assert.deepEqual(baseEnvironment(platform({ MARKED: 'secret', PATH: '/copy' })), fixed);
    assert.deepEqual(
      baseEnvironment(
        platform({
          LANG: 'C.UTF-8',
          LC_ALL: 'C',
          LC_TIME: 'en_GB.UTF-8',
          XDG_RUNTIME_DIR: '/run/user/1000',
          MARKED: 'secret',
          TERM: 'screen',
          HOME: '/elsewhere',
        }),
      ),
      {
        ...fixed,
        LANG: 'C.UTF-8',
        LC_ALL: 'C',
        LC_TIME: 'en_GB.UTF-8',
        XDG_RUNTIME_DIR: '/run/user/1000',
      },
    );
    assert.deepEqual(baseEnvironment(platform({ XDG_RUNTIME_DIR: 'run/user/1000' })), fixed);
  });
});

/** A real test platform whose login shell is `shell`, and nothing else changed. */
function platformWith(t: TestContext, shell?: (root: string) => string | null): Platform {
  const { platform, sandbox } = realTestPlatform(t);
  return shell === undefined ? platform : { ...platform, loginShell: shell(sandbox.root) };
}

describe('the fresh shell: the run (the stand-in only)', () => {
  test(
    'it is started once, as -i -l -c <the command>, in the home, a session leader, stdin and stderr /dev/null, with exactly the base environment',
    { skip: onMac('a Mac cannot tell the stand-in what its input is') },
    async (t) => {
      const { platform, sandbox } = realTestPlatform(t);
      const standin = loginShellStandin(sandbox, 'bash', { before: 'export ADDED=1' });
      const on = {
        ...platform,
        loginShell: standin.path,
        env: { ...platform.env, LANG: 'C.UTF-8', MARKED: 'not-in-the-base' },
      };

      const result = await freshShellEnvironment(on, 5000);

      assert.deepEqual(compared(result), { ADDED: '1' });
      const starts = standin.starts();
      assert.equal(starts.length, 1);
      const [start] = starts;
      assert.ok(start !== undefined);
      assert.equal(start.args.length, 4);
      assert.deepEqual(start.args.slice(0, 3), ['-i', '-l', '-c']);
      const markers =
        /^\/bin\/sh -c 'printf "%s\\0" ([0-9a-f]{32}); \/usr\/bin\/env -0; printf "%s\\0" ([0-9a-f]{32})'$/.exec(
          start.args[3] ?? '',
        );
      assert.ok(markers !== null, start.args[3]);
      assert.notEqual(markers[1], markers[2], 'two markers, each of its own');
      assert.equal(start.stdin, '/dev/null');
      assert.equal(start.stderr, '/dev/null');
      assert.equal(start.sessionLeader, true);
      assert.deepEqual(start.env, baseEnvironment(on));
      assert.equal(start.env['HOME'], sandbox.home);
      assert.equal(start.cwd, realpathSync(sandbox.home), 'started in the home');
    },
  );

  test('it runs in the platform’s home folder, not where the runner would start it', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const home = join(sandbox.root, 'another-home');
    mkdirSync(home);
    const standin = loginShellStandin(sandbox, 'bash');

    await freshShellEnvironment({ ...platform, homeDir: home, loginShell: standin.path }, 5000);

    const [start] = standin.starts();
    assert.equal(start?.cwd, realpathSync(home));
    assert.equal(start?.env['HOME'], home);
  });

  test('the markers are fresh at every run', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const standin = loginShellStandin(sandbox, 'zsh');
    const on = { ...platform, loginShell: standin.path };
    await freshShellEnvironment(on, 5000);
    await freshShellEnvironment(on, 5000);
    const markers = standin
      .starts()
      .map((start) => [...(start.args[3] ?? '').matchAll(/[0-9a-f]{32}/g)].map((m) => m[0]));
    assert.equal(markers.length, 2);
    const [one, two] = markers;
    assert.equal(one?.length, 2);
    assert.equal(two?.length, 2);
    assert.notEqual(one?.[0], two?.[0], 'the begin marker differs between runs');
    assert.notEqual(one?.[1], two?.[1], 'the end marker differs between runs');
  });

  test('a shell that printed its environment and then fails, or then hangs past the limit: not used', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const failing = loginShellStandin(sandbox, 'bash', {
      before: 'export FROM_STARTUP=1',
      after: 'exit 3',
    });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: failing.path }, 5000), {
      kind: 'failed',
      shell: failing.path,
      why: 'exited',
      detail: '3',
    });
    const hanging = loginShellStandin(sandbox, 'zsh', {
      before: 'export FROM_STARTUP=1',
      after: 'sleep 30',
    });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: hanging.path }, 400), {
      kind: 'failed',
      shell: hanging.path,
      why: 'timed-out',
      detail: null,
    });
  });

  test('the output cap: megabytes before the markers leave no dump; megabytes after the end still compare', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    // 6 MiB of text, more than the 4 MiB of stdout kept.
    const lots = "head -c 6291456 /dev/zero | tr '\\0' x";
    const before = loginShellStandin(sandbox, 'bash', { before: `${lots}; export FROM_STARTUP=1` });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: before.path }, 5000), {
      kind: 'failed',
      shell: before.path,
      why: 'no-environment',
      detail: null,
    });
    const after = loginShellStandin(sandbox, 'zsh', {
      before: 'export FROM_STARTUP=1',
      after: lots,
    });
    assert.deepEqual(
      compared(await freshShellEnvironment({ ...platform, loginShell: after.path }, 5000)),
      { FROM_STARTUP: '1' },
    );
  });

  test('a shell that cannot be executed: not-started with the error’s code, never its message', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const standin = loginShellStandin(sandbox, 'bash');
    chmodSync(standin.path, 0o644);
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: standin.path }, 5000), {
      kind: 'failed',
      shell: standin.path,
      why: 'not-started',
      detail: 'EACCES',
    });
    assert.deepEqual(standin.starts(), []);
  });

  test('a startup that exports: the variable is in the result, HOME and the base PATH’s entries are not', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const standin = loginShellStandin(sandbox, 'fish', {
      before: 'export FROM_STARTUP=yes; export PATH="/mine/bin:$PATH"; export HOME="$HOME"',
    });

    const result = await freshShellEnvironment({ ...platform, loginShell: standin.path }, 5000);

    assert.equal(result.kind, 'environment');
    assert.ok(result.kind === 'environment');
    assert.equal(result.env['FROM_STARTUP'], 'yes');
    assert.equal(result.env['PATH'], '/mine/bin');
    assert.equal(Object.hasOwn(result.env, 'HOME'), false);
    assert.equal(Object.hasOwn(result.env, 'TERM'), false);
  });

  test('lines before and after the markers are not variables; a value with a line break comes back whole', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const standin = loginShellStandin(sandbox, 'bash', {
      before: `echo 'NOT_A=variable'; printf 'PARTIAL=1'; export TWO_LINES='one
two=2'`,
      after: "echo 'AFTER=1'; printf 'x\\0Y=1\\0'",
    });

    const result = await freshShellEnvironment({ ...platform, loginShell: standin.path }, 5000);

    assert.deepEqual(compared(result), { TWO_LINES: 'one\ntwo=2' });
  });

  test('a startup that never ends: killed at the limit with the sleep it waits on, timed-out, within the limit and a second', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const pidFile = join(sandbox.root, 'sleep.pid');
    const standin = loginShellStandin(sandbox, 'bash', {
      before: `sleep 30 & echo $! > '${pidFile}'; wait`,
    });
    let sleepPid: number | null = null;
    let sleepStart: number | null = null;
    t.after(() => {
      // The sleep the test's own child started, by the pid it read: only if the kill missed it.
      if (sleepPid !== null && sleepStart !== null && stillRuns(sleepPid, sleepStart)) {
        process.kill(sleepPid, 'SIGKILL');
      }
    });

    const startedAt = performance.now();
    const result = await freshShellEnvironment({ ...platform, loginShell: standin.path }, 400);
    const took = performance.now() - startedAt;

    assert.deepEqual(result, {
      kind: 'failed',
      shell: standin.path,
      why: 'timed-out',
      detail: null,
    });
    assert.ok(took < 1400, `took ${took} ms`);
    sleepPid = Number(readFileSync(pidFile, 'utf8').trim());
    sleepStart = procStartOf(sleepPid);
    const pid = sleepPid;
    const start = sleepStart;
    await until(
      () => start === null || !stillRuns(pid, start) || zombie(pid),
      'the sleep the startup waited on ended with the shell',
      3000,
    );
  });

  test('one that exits 3: exited, detail 3; one that prints no markers: no-environment', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const failing = loginShellStandin(sandbox, 'bash', { before: 'exit 3' });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: failing.path }, 5000), {
      kind: 'failed',
      shell: failing.path,
      why: 'exited',
      detail: '3',
    });
    const silent = loginShellStandin(sandbox, 'zsh', { before: 'echo hello; exit 0' });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: silent.path }, 5000), {
      kind: 'failed',
      shell: silent.path,
      why: 'no-environment',
      detail: null,
    });
    const killed = loginShellStandin(sandbox, 'fish', { before: 'kill -9 $$' });
    assert.deepEqual(await freshShellEnvironment({ ...platform, loginShell: killed.path }, 5000), {
      kind: 'failed',
      shell: killed.path,
      why: 'signal',
      detail: null,
    });
  });

  test('a shell that is no file: not-started', async (t) => {
    const platform = platformWith(t, (root) => join(root, 'login-shells', 'bash'));
    assert.deepEqual(await freshShellEnvironment(platform, 5000), {
      kind: 'failed',
      shell: platform.loginShell,
      why: 'not-started',
      detail: 'not found',
    });
  });

  test('a shell named otherwise, or none: not-tried, and nothing started', async (t) => {
    const { platform, sandbox } = realTestPlatform(t);
    const other = shellStandin(sandbox); // `shell-standin`: not bash, zsh or fish
    const asked: string[] = [];
    const runner: Platform['runner'] = {
      ...platform.runner,
      run: (command, args, options) => {
        asked.push(command);
        return platform.runner.run(command, args, options);
      },
    };
    assert.deepEqual(await freshShellEnvironment({ ...platform, runner, loginShell: other }), {
      kind: 'not-tried',
      shell: other,
    });
    assert.deepEqual(await freshShellEnvironment({ ...platform, runner, loginShell: null }), {
      kind: 'not-tried',
      shell: null,
    });
    assert.deepEqual(asked, []);
  });
});

/**
 * What of an `environment` result is compared (the inner /bin/sh adds PWD, which every comparison
 * skips, S2 7.4); fails for another kind.
 */
function compared(result: FreshShell): Record<string, string> {
  assert.equal(result.kind, 'environment', JSON.stringify(result));
  return result.kind === 'environment' ? comparableEnvironment(result.env) : {};
}

/** Whether `pid` is a zombie: ended, not yet reaped by whoever adopted it. */
function zombie(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
  } catch {
    return true;
  }
}

/** Every .ts file under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => join(entry.parentPath, entry.name));
}

test('fresh-shell.ts is imported by src/cli/window-checks.ts only, and freshShellEnvironment called once', () => {
  const files = sources(SRC);
  const importers = files.filter((file) =>
    /from '[^']*\/fresh-shell\.ts'/.test(readFileSync(file, 'utf8')),
  );
  assert.deepEqual(importers, [join(SRC, 'cli', 'window-checks.ts')]);
  const uses = files.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/\bfreshShellEnvironment\(/g)].map(() => file),
  );
  assert.deepEqual(uses.sort(), [
    join(SRC, 'cli', 'fresh-shell.ts'), // its definition
    join(SRC, 'cli', 'window-checks.ts'), // its one call
  ]);
});
