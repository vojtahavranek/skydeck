// `skydeck doctor`'s lines for the window (S2 16.3; A30): one case per line, in its ok, info and
// problem forms. The machine is real (A36) but its Windows side is a folder of the sandbox
// (SKYDECK_TEST_MNT_C); the server is the fake serve of task 22, started by the test; keepers are
// `.pid` lines naming processes the test started. doctor starts nothing but gh,
// `python3 --version` and, for its first lines (follow-up F20), git and `<claudeCommand>
// --version`; nothing on Windows; it signals nothing and never connects to a keeper. Issue #235's
// comparison of the environment asks the fake serve's `POST /env-digest` (FAKE_SERVE_ENV_DIGEST
// gives it a copy); in a terminal it starts no shell, and inside the window (the marker set) it
// starts the account's login shell once, which here is the suite's stand-in (loginShellStandin: a
// `#!/bin/sh` script in the sandbox that reads no profile), never a real shell.
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { baseEnvironment } from '../../../src/cli/fresh-shell.ts';
import { isoFromNs } from '../../../src/platform/time.ts';
import type { Files, Platform, RunResult } from '../../../src/platform/types.ts';
import { computeBuild } from '../../../src/window/build.ts';
import { writeCheck } from '../../../src/update/record.ts';
import type { CheckRecord } from '../../../src/update/record.ts';
import { edgeAppId } from '../../../src/window/edge-app.ts';
import { formatPidLine } from '../../../src/window/pidline.ts';
import { writeServerJson } from '../../../src/window/runtime.ts';
import {
  WINDOW_MARKER,
  WINDOW_MARKER_QUIET,
  WINDOW_MARKER_SPEAKING,
} from '../../../src/window/env.ts';
import { reportLines } from '../../helpers/doctor.ts';
import { claudeFolders, run, withStore } from '../../helpers/install.ts';
import { installMacApp } from '../../helpers/mac-app.ts';
import { onMac } from '../../helpers/mac.ts';
import { BOOT_A, fakeRunner, runResult, testPlatform } from '../../helpers/platform.ts';
import { loginShellStandin, shellStandin } from '../../helpers/shell-standin.ts';
import type { LoginShellStandin } from '../../helpers/shell-standin.ts';
import {
  WINDOWS_USER,
  countingSocket,
  endedLine,
  guardedProcesses,
  lineOf,
  liveProcess,
  noLine,
  runOn,
  startFakeServe,
  stillRuns,
  windowMachine,
  writeKeeperLine,
} from '../../helpers/window-machine.ts';
import type { Lines, MachineOptions, WindowMachine } from '../../helpers/window-machine.ts';

const ID_A = 'aaaaaaaaaaaa';
const ID_B = 'bbbbbbbbbbbb';
const ID_C = 'cccccccccccc';

/** doctor on the machine; processes that start and signal nothing (recorded). */
async function doctor(m: WindowMachine, override: Partial<Platform> = {}): Promise<Lines> {
  const processes = guardedProcesses(m.processes);
  const r = await runOn(m, ['doctor'], { processes, ...override });
  assert.deepEqual(processes.started, [], 'doctor starts nothing detached');
  assert.deepEqual(processes.signalled, [], 'doctor signals nothing');
  return r;
}

function machine(t: TestContext, options: MachineOptions = {}): WindowMachine {
  return windowMachine(t, options);
}

/** A python3 in the sandbox's bin that answers `--version` with `answer`. */
function pythonStub(m: WindowMachine, answer: string): void {
  const path = join(m.s.bin, 'python3');
  unlinkSync(path);
  writeFileSync(path, `#!/bin/sh\necho '${answer}'\n`, { mode: 0o755 });
}

// ---------------------------------------------------------------------------------------------
// python3

describe('doctor: python3', () => {
  test('python3 3.12 on PATH: ok, with its version', async (t) => {
    const m = machine(t);
    pythonStub(m, 'Python 3.12.3');

    const r = await doctor(m);

    lineOf(r, 'ok', /^ok {7}python3 3\.12\.3 for the window's terminals$/);
  });

  test('python3 missing: a problem naming the window and 3.9', async (t) => {
    const m = machine(t);
    unlinkSync(join(m.s.bin, 'python3'));

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      /^problem {2}python3 is not found: the window \(skydeck window\) needs python3 3\.9 or newer/,
    );
  });

  test('python3 3.8: a problem naming its version', async (t) => {
    const m = machine(t);
    pythonStub(m, 'Python 3.8.10');

    const r = await doctor(m);

    lineOf(r, 'problem', /^problem {2}python3 3\.8\.10 is older than 3\.9/);
  });

  test('python3 missing while the window was never used (no window_secret): info', async (t) => {
    const m = machine(t, { used: false });
    unlinkSync(join(m.s.bin, 'python3'));

    const r = await doctor(m);

    lineOf(r, 'info', /python3 is not found/);
    noLine(r, /^problem {2}python3/);
  });

  test('the core limit: /usr/bin/python3, or SKYDECK_TEST_PYTHON3 in a sandbox as the launcher reads it', async (t) => {
    const present = machine(t, {
      env: (s) => ({ SKYDECK_TEST_PYTHON3: join(s.bin, 'python3') }),
    });
    lineOf(
      await doctor(present),
      'ok',
      /python3 keeps the window's server from writing crash dumps/,
    );

    const missing = machine(t, {
      env: (s) => ({ SKYDECK_TEST_PYTHON3: join(s.root, 'no-python3') }),
    });
    lineOf(
      await doctor(missing),
      'problem',
      /no-python3 is missing or not executable: the window's server would run without the core limit/,
    );

    const notExecutable = machine(t, {
      env: (s) => ({ SKYDECK_TEST_PYTHON3: join(s.root, 'python3.txt') }),
    });
    writeFileSync(join(notExecutable.s.root, 'python3.txt'), '', { mode: 0o644 });
    lineOf(await doctor(notExecutable), 'problem', /python3\.txt is missing or not executable/);
  });
});

// ---------------------------------------------------------------------------------------------
// The server

describe('doctor: the server', () => {
  test('no server: info', async (t) => {
    const m = machine(t);

    const r = await doctor(m);

    lineOf(r, 'info', /^info {5}no window server runs$/);
  });

  test('a server of this checkout and build: info with pid, checkout, build, uptime, pages, terminals and where its environment came from', async (t) => {
    const m = machine(t);
    const project = join(m.s.root, 'project');
    mkdirSync(project);
    const fake = await startFakeServe(t, m, {
      FAKE_SERVE_TERMINALS: '2',
      SKYDECK_ENV_ORIGIN: project,
    });

    const r = await doctor(m);

    const build = computeBuild(m.platform.files, m.platform.appRoot);
    const line = lineOf(r, 'info', /the window's server runs:/);
    assert.ok(line.includes(`pid ${fake.pid}`), line);
    assert.ok(line.includes(`from ${m.platform.appRoot}`), line);
    assert.ok(line.includes(`build ${build}`), line);
    assert.match(line, /up \d+s/);
    assert.ok(line.includes('0 pages, 2 terminals'), line);
    assert.match(
      line,
      new RegExp(`environment of skydeck window run in ${project} at \\d{4}-\\d\\d-\\d\\dT`),
    );
    noLine(r, /^problem {2}the window's server/);
    assert.ok(stillRuns(m, fake), 'doctor does not stop it');
  });

  test('a server whose environment was taken before its start: the environment line gives that time, not the start (S2 16.5)', async (t) => {
    const m = machine(t);
    const project = join(m.s.root, 'project');
    mkdirSync(project);
    const takenAt = 1_762_988_000_123_456_789n;
    await startFakeServe(t, m, { SKYDECK_ENV_ORIGIN: project, FAKE_SERVE_ENV_AT: String(takenAt) });

    const r = await doctor(m);

    const line = lineOf(r, 'info', /the window's server runs:/);
    assert.ok(
      line.endsWith(`environment of skydeck window run in ${project} at 2025-11-12T22:53:20.123Z`),
      line,
    );
  });

  test('a startup file newer than the environment: one info line right after the server’s, with the file, the time and the command (issue #234)', async (t) => {
    const m = machine(t);
    const changedAt = 1_762_988_000_123_456_789n;
    await startFakeServe(t, m, { FAKE_SERVE_ENV_CHANGED: `~/.bashrc|${changedAt}` });

    const r = await doctor(m);

    const at = r.lines.findIndex((line) => /the window's server runs:/.test(line));
    assert.ok(at >= 0, r.stdout);
    assert.equal(
      r.lines[at + 1],
      "info     ~/.bashrc changed at 2025-11-12T22:53:20.123Z, after the window's server took its environment: new sessions in the window do not have the change yet; open a new terminal and run skydeck window --restart, then restart the sessions that need it",
      r.stdout,
    );
  });

  test('no such line when the server sends none, or null (issue #234)', async (t) => {
    for (const envChanged of [undefined, 'null']) {
      const m = machine(t);
      await startFakeServe(
        t,
        m,
        envChanged === undefined ? {} : { FAKE_SERVE_ENV_CHANGED: envChanged },
      );

      const r = await doctor(m);

      lineOf(r, 'info', /the window's server runs:/);
      noLine(r, /changed at .*after the window's server took its environment/);
    }
  });

  test('a hostile file name from the server is shown sanitised (issue #234)', async (t) => {
    const m = machine(t);
    const hostile = '~/.x\u001b[31m\nproblem  forged\u202e\u001b]8;;http://e\u0007y';
    await startFakeServe(t, m, { FAKE_SERVE_ENV_CHANGED: `${hostile}|1762988000123456789` });

    const r = await doctor(m);

    assert.doesNotMatch(r.stdout, /[\u001b\u009b\u202a-\u202e\u2066-\u2069]/);
    assert.ok(!r.lines.some((line) => line.startsWith('problem  forged')), r.stdout);
    lineOf(r, 'info', /^info {5}~\/\.x problem {2}forged.*changed at 2025-11-12T22:53:20\.123Z/);
  });

  test('a server of another build of this checkout: a problem naming --restart', async (t) => {
    const m = machine(t);
    await startFakeServe(t, m, { FAKE_SERVE_BUILD: 'ffffffffffffffff' });

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      /runs another build of this checkout \(ffffffffffffffff, .*run skydeck window --restart$/,
    );
  });

  test('a server of another checkout: a problem naming that checkout', async (t) => {
    const m = machine(t);
    await startFakeServe(t, m, { FAKE_SERVE_CHECKOUT: '/elsewhere/skydeck' });

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      /the window's server runs from \/elsewhere\/skydeck, not from this checkout/,
    );
  });

  test('a server that is alive but does not answer: a problem naming --restart', async (t) => {
    const m = machine(t);
    const fake = await startFakeServe(t, m, { FAKE_SERVE_MODE: 'silent' });

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      new RegExp(
        `the window's server \\(pid ${fake.pid}\\) is alive but does not answer; skydeck window --restart stops it`,
      ),
    );
    assert.ok(stillRuns(m, fake));
  });

  test('a server that answers /ping but fails GET /status: a problem saying so', async (t) => {
    const m = machine(t);
    const fake = await startFakeServe(t, m);
    // The fake serve answers every route; the platform's net answers this one 500, as a server
    // whose status throws does (S2 8.3).
    const net = {
      ...m.platform.net,
      requestUnix: (...args: Parameters<Platform['net']['requestUnix']>) =>
        args[1].path === '/status'
          ? Promise.resolve({ status: 500, body: { error: 'failed' } })
          : m.platform.net.requestUnix(...args),
    };

    const r = await doctor(m, { net });

    lineOf(
      r,
      'problem',
      new RegExp(
        `^problem {2}the window's server \\(pid ${fake.pid}\\) answers, but GET /status failed \\(`,
      ),
    );
    noLine(r, /^info {5}the window's server runs:/);
  });

  test('a server.json whose process cannot be judged (no boot id): a problem saying so, nothing given up', async (t) => {
    const d = testPlatform(t);
    claudeFolders(d.places);
    assert.equal((await run(d.platform, ['install'], { lines: ['y'] })).code, 0);
    const runDir = join(d.sandbox.skydeckHome, 'run');
    mkdirSync(runDir, { mode: 0o700 });
    writeServerJson(d.platform.files, join(runDir, 'server.json'), {
      pid: 4242,
      procStart: 7,
      bootId: BOOT_A,
      port: 47613,
      serverId: '0011223344556677',
      build: 'b',
      checkout: d.platform.appRoot,
      startedAt: '1',
      envOrigin: { dir: '/', atNs: '1' },
    });
    withStore(d.places, (store) => store.setKv('window_secret', 'A'.repeat(43)));
    d.proc.setBootId(null);

    const r = await run(d.platform, ['doctor']);

    assert.match(
      r.stdout,
      /^problem {2}cannot tell whether the window's server \(pid 4242\) still runs/m,
    );
    assert.deepEqual(d.processes.signals, []);
  });
});

// ---------------------------------------------------------------------------------------------
// The port (A30)

describe('doctor: the port', () => {
  test('a foreign listener on window.port, seen in /proc/net/tcp: a problem; doctor binds nothing', async (t) => {
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => listener.close());
    const address = listener.address();
    assert.ok(typeof address === 'object' && address !== null);
    const m = machine(t, { window: { port: address.port } });
    let connections = 0;
    listener.on('connection', (socket) => {
      connections++;
      socket.destroy();
    });

    // Every listen doctor would make goes through the platform's net: record them all.
    const listens: unknown[] = [];
    const net = {
      ...m.platform.net,
      listenHttp: (...args: Parameters<Platform['net']['listenHttp']>) => {
        listens.push(args[0]);
        return m.platform.net.listenHttp(...args);
      },
    };

    const r = await doctor(m, { net });

    lineOf(
      r,
      'problem',
      new RegExp(
        `something that is not this installation's window server listens on 127\\.0\\.0\\.1:${address.port}`,
      ),
    );
    assert.deepEqual(listens, [], 'doctor binds nothing, not even for an instant (A30)');
    assert.equal(connections, 0, 'no request is sent to a foreign program');
  });

  test('nothing listens: ok', async (t) => {
    const m = machine(t);

    const r = await doctor(m, { proc: { ...m.platform.proc, tcpListening: () => false } });

    lineOf(r, 'ok', /^ok {7}port 47613 on 127\.0\.0\.1 is free/);
  });

  test('the listener is the window server of this installation: ok', async (t) => {
    const m = machine(t);
    await startFakeServe(t, m); // its ping says port 47613

    const r = await doctor(m, {
      proc: { ...m.platform.proc, tcpListening: (port) => port === 47613 },
    });

    lineOf(r, 'ok', /port 47613 on 127\.0\.0\.1: the window's server listens there/);
  });

  test("held while this installation's server is alive but does not answer: info; the server's own line is the problem", async (t) => {
    const m = machine(t);
    const fake = await startFakeServe(t, m, { FAKE_SERVE_MODE: 'silent' });

    const r = await doctor(m, {
      proc: { ...m.platform.proc, tcpListening: (port) => port === 47613 },
    });

    lineOf(
      r,
      'info',
      /^info {5}port 47613 on 127\.0\.0\.1 is held; the window's server does not answer, so whether it holds it is not known$/,
    );
    lineOf(
      r,
      'problem',
      new RegExp(`the window's server \\(pid ${fake.pid}\\) is alive but does not answer`),
    );
    noLine(r, /something that is not this installation's window server/);
  });

  test("held while server.json names a process that cannot be judged: info; the server's own line is the problem", async (t) => {
    const d = testPlatform(t);
    claudeFolders(d.places);
    assert.equal((await run(d.platform, ['install'], { lines: ['y'] })).code, 0);
    withStore(d.places, (store) => store.setKv('window_secret', 'A'.repeat(43)));
    const runDir = join(d.sandbox.skydeckHome, 'run');
    mkdirSync(runDir, { mode: 0o700 });
    writeServerJson(d.platform.files, join(runDir, 'server.json'), {
      pid: 4242,
      procStart: 7,
      bootId: BOOT_A,
      port: 47613,
      serverId: '0011223344556677',
      build: 'b',
      checkout: d.platform.appRoot,
      startedAt: '1',
      envOrigin: { dir: '/', atNs: '1' },
    });
    d.proc.setBootId(null);
    d.proc.setTcpListening([47613]);

    const r = await run(d.platform, ['doctor']);

    assert.match(
      r.stdout,
      /^info {5}port 47613 on 127\.0\.0\.1 is held; the window's server does not answer, so whether it holds it is not known$/m,
    );
    assert.match(
      r.stdout,
      /^problem {2}cannot tell whether the window's server \(pid 4242\) still runs/m,
    );
    assert.doesNotMatch(r.stdout, /something that is not this installation's window server/);
    assert.deepEqual(d.processes.signals, []);
  });

  test('/proc/net/tcp cannot be read: info', async (t) => {
    const m = machine(t);

    const r = await doctor(m, { proc: { ...m.platform.proc, tcpListening: () => null } });

    lineOf(r, 'info', /port 47613 on 127\.0\.0\.1: \/proc\/net\/tcp cannot be read/);
  });
});

// ---------------------------------------------------------------------------------------------
// The launch alarm

describe('doctor: the launch alarm', () => {
  test('window_alarm set: a problem with its time, naming --new-secret', async (t) => {
    const m = machine(t);
    const at = 1_794_474_000_000_000_000n;
    m.deck.store.setKv('window_alarm', String(at));

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      new RegExp(
        `a launch token was presented twice at ${isoFromNs(at).replaceAll('.', '\\.')}, so another program may have skydeck's key; run skydeck window --new-secret$`,
      ),
    );
  });

  test('no alarm: ok', async (t) => {
    const m = machine(t);

    lineOf(await doctor(m), 'ok', /^ok {7}no launch alarm$/);
  });
});

// ---------------------------------------------------------------------------------------------
// The update line (F38): the window's last check, from kv alone

describe("doctor: the window's last check for a newer skydeck (F38)", () => {
  const HEAD = '0123456789abcdef0123456789abcdef01234567';
  const OTHER_HEAD = '89abcdef0123456789abcdef0123456789abcdef';
  const TO = 'fedcba9876543210fedcba9876543210fedcba98';
  const HOUR = 3_600_000_000_000n;

  /**
   * doctor with its app root a folder of the sandbox and a runner that answers its git calls (HEAD
   * at `commit`, null: the commit is not known) and hands every other program to the machine's.
   */
  async function doctorAt(
    m: WindowMachine,
    commit: string | null = HEAD,
    over: Partial<Platform> = {},
  ): Promise<{ r: Lines; root: string; gitCalls: string[][] }> {
    const root = join(m.s.root, 'checkout');
    mkdirSync(root, { recursive: true });
    const gitCalls: string[][] = [];
    const runner = fakeRunner((call) => {
      if (call.command !== 'git')
        return m.platform.runner.run(call.command, call.args, call.options);
      gitCalls.push([...call.args]);
      if (call.args.includes('log')) {
        return runResult(commit === null ? { code: 128 } : { stdout: `${commit} 2026-11-20\n` });
      }
      return runResult({});
    });
    const r = await doctor(m, { ...over, runner, appRoot: root });
    return { r, root, gitCalls };
  }

  /** The entry the server would store for `root`, its times `hours` hours before now. */
  function entry(m: WindowMachine, root: string, over: Partial<CheckRecord> = {}): CheckRecord {
    const now = m.platform.clock.nowNs();
    return {
      v: 3,
      root,
      lookedAtNs: String(now - 2n * HOUR),
      checkedAtNs: String(now - 2n * HOUR),
      fetchedAtNs: String(now - 2n * HOUR),
      failure: null,
      head: HEAD,
      headVersion: null,
      outcome: {
        kind: 'available',
        upstream: 'origin/main',
        count: 3,
        from: HEAD,
        to: TO,
        fromVersion: null,
        toVersion: null,
        notes: [{ title: 'A note', paragraphs: ['Its text.'] }],
        moreNotes: 0,
        others: ['one', 'two'],
        otherCount: 2,
        upgradesDatabase: false,
        blocked: null,
      },
      ...over,
    };
  }

  const root = (m: WindowMachine): string => join(m.s.root, 'checkout');

  test("no record: never checked; no fetch and no git call beyond the version line's", async (t) => {
    const m = machine(t);

    const { r, gitCalls } = await doctorAt(m);

    lineOf(
      r,
      'info',
      /^info {5}update: never checked \(the window's server checks when it starts\)$/,
    );
    // log, status, the tags and the first-parent history (src/cli/version.ts): each one of the
    // line's, with no optional lock.
    assert.equal(gitCalls.length, 4, JSON.stringify(gitCalls));
    assert.ok(gitCalls.every((args) => !args.includes('fetch')));
    assert.ok(gitCalls.every((args) => args.includes('--no-optional-locks')));
  });

  test('a record of the shape before (version 1, before the notes of what is new): never checked, as for none', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    const { outcome } = entry(m, root(m));
    assert.ok(outcome.kind === 'available');
    m.deck.store.setKv(
      'window_update_check',
      JSON.stringify({
        ...entry(m, root(m)),
        v: 1,
        outcome: {
          kind: 'available',
          upstream: outcome.upstream,
          count: outcome.count,
          to: outcome.to,
          lines: ['3 new commits on origin/main (0123456..fedcba9):'],
          blocked: null,
        },
      }),
    );

    const { r } = await doctorAt(m);

    lineOf(
      r,
      'info',
      /^info {5}update: never checked \(the window's server checks when it starts\)$/,
    );
  });

  test('a record of version 2 (before the versions): never checked, as for none', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    const { headVersion: _version, outcome, ...rest } = entry(m, root(m));
    assert.ok(outcome.kind === 'available');
    const { fromVersion: _from, toVersion: _to, ...outcomeBefore } = outcome;
    m.deck.store.setKv(
      'window_update_check',
      JSON.stringify({ ...rest, v: 2, outcome: outcomeBefore }),
    );

    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: never checked \(the window's server checks when it starts\)$/,
    );
  });

  test('an update known: how many, on which branch, when fetched, and the command', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    writeCheck(m.deck.store, entry(m, root(m)));

    const { r, gitCalls } = await doctorAt(m);

    lineOf(
      r,
      'info',
      /^info {5}update: 3 new commits on origin\/main \(fetched 2h ago\); skydeck update applies them$/,
    );
    assert.ok(gitCalls.every((args) => !args.includes('fetch')));
  });

  test('on a Mac: the same line', async (t) => {
    const m = machine(t, { env: () => ({ SKYDECK_TEST_CONFIG_SYSTEM: undefined }) });
    writeFileSync(m.places.configPath, '{}');
    mkdirSync(root(m), { recursive: true });
    writeCheck(m.deck.store, entry(m, root(m)));
    lineOf(
      (await doctorAt(m, HEAD, { system: 'mac' })).r,
      'info',
      /^info {5}update: 3 new commits on origin\/main \(fetched 2h ago\); skydeck update applies them$/,
    );
  });

  test('up to date, and a look that cannot tell', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    writeCheck(
      m.deck.store,
      entry(m, root(m), {
        outcome: {
          kind: 'current',
          line: 'skydeck is up to date (main at 0123456, as origin/main)',
        },
      }),
    );
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: skydeck is up to date \(main at 0123456, as origin\/main\) \(fetched 2h ago\)$/,
    );
    writeCheck(
      m.deck.store,
      entry(m, root(m), {
        head: null,
        fetchedAtNs: null,
        outcome: {
          kind: 'cannot',
          line: 'the branch main follows no branch of a remote; update it with git yourself',
        },
      }),
    );
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: the branch main follows no branch of a remote; update it with git yourself$/,
    );
    // A look that could not tell, beside a failed last check: the failure goes on its line too.
    writeCheck(
      m.deck.store,
      entry(m, root(m), {
        head: null,
        fetchedAtNs: null,
        failure: {
          atNs: String(m.platform.clock.nowNs() - HOUR),
          line: 'git fetch from origin failed: x',
        },
        outcome: {
          kind: 'cannot',
          line: 'this checkout changed while git fetch ran (main at 0123456); run skydeck update again',
        },
      }),
    );
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: this checkout changed while git fetch ran \(main at 0123456\); run skydeck update again; the last check failed 1h ago: git fetch from origin failed: x$/,
    );
  });

  test('a failure beside a known update: both said; a fetch there never was is (never fetched)', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    const now = m.platform.clock.nowNs();
    writeCheck(
      m.deck.store,
      entry(m, root(m), {
        failure: { atNs: String(now - HOUR), line: 'git fetch from origin failed: fatal: gone' },
      }),
    );
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: 3 new commits on origin\/main \(fetched 2h ago\); skydeck update applies them; the last check failed 1h ago: git fetch from origin failed: fatal: gone$/,
    );
    writeCheck(
      m.deck.store,
      entry(m, root(m), {
        fetchedAtNs: null,
        failure: { atNs: String(now - HOUR), line: 'git fetch from origin failed: fatal: gone' },
        outcome: {
          kind: 'current',
          line: 'skydeck is up to date (main at 0123456, as origin/main)',
        },
      }),
    );
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: skydeck is up to date \(main at 0123456, as origin\/main\) \(never fetched\); the last check failed 1h ago: /,
    );
  });

  test('a check that failed is its own cannot: its line once, with the age of the failure', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    const now = String(m.platform.clock.nowNs());
    for (const line of [
      'skydeck could not check for an update (Error (EAGAIN))',
      'git symbolic-ref failed: no answer within 10 s; nothing was changed',
    ]) {
      writeCheck(
        m.deck.store,
        entry(m, root(m), {
          head: null,
          lookedAtNs: now,
          checkedAtNs: now,
          failure: { atNs: now, line },
          outcome: { kind: 'cannot', line },
        }),
      );
      const found = lineOf((await doctorAt(m)).r, 'info', /^info {5}update: /);
      assert.equal(found, `info     update: ${line} (the last check failed 0s ago)`);
    }
  });

  test("a failure line at the clip's length is shown whole", async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    const line = `git fetch from origin failed: ${'x'.repeat(5000)}`;
    writeCheck(
      m.deck.store,
      entry(m, root(m), { failure: { atNs: String(m.platform.clock.nowNs()), line } }),
    );

    const found = lineOf((await doctorAt(m)).r, 'info', /^info {5}update: /);

    const shown = found.slice(found.indexOf('git fetch from origin failed'));
    assert.equal(shown.length, 300);
    assert.ok(shown.endsWith('…'));
  });

  test('a record of another commit than the checkout is at now: its id, and its version when the record knows it', async (t) => {
    const m = machine(t);
    mkdirSync(root(m), { recursive: true });
    writeCheck(m.deck.store, entry(m, root(m), { head: OTHER_HEAD }));

    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: last looked 2h ago at 89abcde, which is not the commit this checkout is at now; the window's server checks again when it starts$/,
    );

    writeCheck(m.deck.store, entry(m, root(m), { head: OTHER_HEAD, headVersion: '0.9.16' }));
    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: last looked 2h ago at 0\.9\.16 \(89abcde\), which is not the commit this checkout is at now; the window's server checks again when it starts$/,
    );
  });

  test('a record of another checkout: its root named', async (t) => {
    const m = machine(t);
    writeCheck(m.deck.store, entry(m, '/another/checkout'));

    lineOf(
      (await doctorAt(m)).r,
      'info',
      /^info {5}update: the last check was of another checkout \(\/another\/checkout\); none of this one yet$/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The keep-alive (S2 6.1)

describe('doctor: the keep-alive', () => {
  const wslconfig = (m: WindowMachine): string => {
    assert.ok(m.drive !== null);
    return join(m.drive, 'Users', WINDOWS_USER, '.wslconfig');
  };

  test('.wslconfig with instanceIdleTimeout=-1 in the Windows profile folder: ok naming it', async (t) => {
    const m = machine(t);
    writeFileSync(wslconfig(m), '[general]\r\ninstanceIdleTimeout=-1\r\n');
    writeKeeperLine(m.makeRuntime(), ID_A, (await liveProcess(t, m)).line);

    const r = await doctor(m);

    lineOf(
      r,
      'ok',
      /^ok {7}\.wslconfig has instanceIdleTimeout=-1 \(WSL does not stop by itself\)$/,
    );
  });

  test('a .wslconfig in UTF-16 (as some Windows editors save it) is read too', async (t) => {
    const m = machine(t);
    const text = '[general]\r\ninstanceIdleTimeout=-1\r\n';
    writeFileSync(
      wslconfig(m),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]),
    );

    lineOf(await doctor(m), 'ok', /\.wslconfig has instanceIdleTimeout=-1/);
  });

  test('a keep-alive running: its pid and since when, and nothing that calls it unverified', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const script = await liveProcess(t, m);
    writeFileSync(files.keepalivePid, formatPidLine(script.line));

    const r = await doctor(m);

    lineOf(
      r,
      'info',
      new RegExp(
        `^info {5}keep-alive wsl\\.exe running \\(pid ${script.pid}, since \\d{4}-\\d\\d-\\d\\dT[^)]*\\)$`,
      ),
    );
    assert.doesNotMatch(r.stdout, /unverified|not verified|manual check/i);
    const keepAliveLines = r.lines.filter((line) => line.includes('keep-alive'));
    assert.ok(!keepAliveLines.some((line) => /\bW\d+\b/.test(line)), r.stdout);
  });

  test('neither protection while a keeper lives: a problem', async (t) => {
    const m = machine(t);
    writeKeeperLine(m.makeRuntime(), ID_A, (await liveProcess(t, m)).line);

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      /^problem {2}WSL is not kept running while the window has terminals .*instanceIdleTimeout=-1/,
    );
  });

  test('neither protection while a server runs, the keep-alive off: a problem that says so', async (t) => {
    const m = machine(t);
    writeFileSync(wslconfig(m), '[general]\ninstanceIdleTimeout=60000\n');
    await startFakeServe(t, m);

    const r = await doctor(m);

    const line = lineOf(r, 'problem', /WSL is not kept running while the window has a server/);
    assert.match(line, /window\.keepAlive is off/);
    assert.match(line, /\.wslconfig does not set instanceIdleTimeout=-1/);
  });

  test('a dead keep-alive line and nothing else running: info, nothing to keep', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    writeFileSync(files.keepalivePid, formatPidLine(await endedLine(t, m)));

    const r = await doctor(m);

    lineOf(r, 'info', /^info {5}keep-alive: nothing to keep running/);
  });
});

// ---------------------------------------------------------------------------------------------
// The interop link (S2 6.4)

describe('doctor: interop', () => {
  test('the link points at a socket that accepts: ok', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const socket = join(m.s.root, 'interop.sock');
    await countingSocket(t, socket);
    symlinkSync(socket, files.interop);

    lineOf(await doctor(m), 'ok', /interop -> .*interop\.sock answers$/);
  });

  test('a dangling link: a problem', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    symlinkSync(join(m.s.root, 'gone.sock'), files.interop);

    const r = await doctor(m);

    lineOf(r, 'problem', /interop -> .*gone\.sock points at nothing that answers/);
  });

  test('WSL_INTEROP not set: a problem', async (t) => {
    const m = machine(t, { env: () => ({ WSL_INTEROP: undefined }) });

    lineOf(await doctor(m), 'problem', /^problem {2}WSL_INTEROP is not set/);
  });

  test('no link while no server runs: info', async (t) => {
    const m = machine(t);

    lineOf(await doctor(m), 'info', /interop does not exist yet: the window's server makes it/);
  });

  test('a link into the runtime directory (a keeper socket) is never connected to', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const keeper = await countingSocket(t, files.termSock(ID_A));
    symlinkSync(files.termSock(ID_A), files.interop);

    const r = await doctor(m);

    lineOf(r, 'problem', /interop points at .* inside the runtime directory/);
    assert.equal(keeper.connections(), 0);
  });
});

// ---------------------------------------------------------------------------------------------
// The Windows side: the C: drive, Edge, the profile folder

describe('doctor: the C: drive, Edge and the profile folder', () => {
  test('the C: drive stand-in mounted: ok; missing: a problem (info before first use)', async (t) => {
    lineOf(await doctor(machine(t)), 'ok', /^ok {7}the C: drive is mounted at /);
    lineOf(
      await doctor(machine(t, { drive: false })),
      'problem',
      /^problem {2}the C: drive is not mounted at \/mnt\/c: the window needs it/,
    );
    lineOf(
      await doctor(machine(t, { drive: false, used: false })),
      'info',
      /^info {5}the C: drive is not mounted/,
    );
  });

  test('window.edge that exists but is not a file: a problem; before the window was used: info', async (t) => {
    const used = machine(t);
    const dir = join(used.s.root, 'edge-dir');
    mkdirSync(dir);
    writeFileSync(
      used.places.configPath,
      JSON.stringify({ window: { edge: dir, keepAlive: 'off' } }),
    );
    lineOf(
      await doctor(used),
      'problem',
      new RegExp(`^problem {2}window\\.edge ${dir} is not a file; set window\\.edge in `),
    );

    const never = machine(t, { used: false });
    const other = join(never.s.root, 'edge-dir');
    mkdirSync(other);
    writeFileSync(
      never.places.configPath,
      JSON.stringify({ window: { edge: other, keepAlive: 'off' } }),
    );
    lineOf(
      await doctor(never),
      'info',
      new RegExp(`^info {5}window\\.edge ${other} is not a file`),
    );
  });

  test('Edge present: ok; missing: a problem; missing before the window was used: info', async (t) => {
    lineOf(await doctor(machine(t)), 'ok', /^ok {7}Edge: .*msedge$/);

    const missing = { window: { edge: '/nowhere/msedge.exe' } };
    lineOf(
      await doctor(machine(t, missing)),
      'problem',
      /^problem {2}Edge was not found at \/nowhere\/msedge\.exe; set window\.edge in /,
    );
    lineOf(await doctor(machine(t, { ...missing, used: false })), 'info', /Edge was not found/);
  });

  test('window.browser set: the program checked is that one; a problem names both keys', async (t) => {
    const m = machine(t);
    const browser = join(m.s.root, 'chrome.exe');
    writeFileSync(m.places.configPath, JSON.stringify({ window: { browser, keepAlive: 'off' } }));
    const advice = `set window.browser (which names it now, in place of window.edge) in ${m.places.configPath}`;
    assert.ok(
      (await doctor(m)).lines.includes(`problem  Edge was not found at ${browser}; ${advice}`),
    );
    mkdirSync(browser);
    assert.ok(
      (await doctor(m)).lines.includes(
        `problem  window.browser ${browser} is not a file; ${advice}`,
      ),
    );
    rmSync(browser, { recursive: true });
    writeFileSync(browser, '');
    assert.ok((await doctor(m)).lines.includes(`ok       Edge: ${browser}`));
  });

  test('the default window.edge is read on the stand-in drive', async (t) => {
    const m = machine(t);
    assert.ok(m.drive !== null);
    const dir = join(m.drive, 'Program Files (x86)', 'Microsoft', 'Edge', 'Application');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'msedge.exe'), 'MZ');

    // The configuration names /mnt/c/…; doctor finds the file under the stand-in.
    writeFileSync(m.places.configPath, JSON.stringify({ window: { keepAlive: 'off' } }));
    const r = await doctor(m);

    lineOf(
      r,
      'ok',
      /^ok {7}Edge: \/mnt\/c\/Program Files \(x86\)\/Microsoft\/Edge\/Application\/msedge\.exe$/,
    );
  });

  test('the profile folder derived; configured; underivable (a problem naming window.profileDir)', async (t) => {
    lineOf(
      await doctor(machine(t)),
      'ok',
      /the window's Edge profile folder: C:\\Users\\me\\AppData\\Local\\skydeck\\edge-profile \(derived\)$/,
    );
    lineOf(
      await doctor(machine(t, { window: { profileDir: 'C:\\Users\\x\\p' } })),
      'ok',
      /profile folder: C:\\Users\\x\\p \(window\.profileDir\)$/,
    );
    const none = machine(t);
    assert.ok(none.drive !== null);
    rmSync(join(none.drive, 'Users'), { recursive: true });
    mkdirSync(join(none.drive, 'Users'));
    lineOf(
      await doctor(none),
      'problem',
      /no readable Edge folder found .*window\.profileDir .* in /,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// skydeck as an app (S2 5.3) and the shortcut in the Start menu (S2 5.6)

describe('doctor: the app', () => {
  /** The folder Edge keeps an installed app's files in, in the derived profile folder. */
  function install(m: WindowMachine, id: string): void {
    assert.ok(m.drive !== null);
    const profile = join(m.drive, 'Users', WINDOWS_USER, 'AppData/Local/skydeck/edge-profile');
    mkdirSync(join(profile, 'Default/Web Applications/Manifest Resources', id, 'Icons'), {
      recursive: true,
    });
  }
  const ID = 'c'.repeat(32);

  test('installed: ok, found by the port, or the one window.appId names', async (t) => {
    const LINE = /^ok {7}skydeck is installed as an app in Edge: skydeck window opens it$/;
    const byPort = machine(t, { window: { port: 45678 } });
    install(byPort, edgeAppId(45678));
    lineOf(await doctor(byPort), 'ok', LINE);
    const named = machine(t, { window: { appId: ID } });
    install(named, ID);
    lineOf(await doctor(named), 'ok', LINE);
  });

  test('not installed, "off", an id that is not there, and one that cannot be told: info, never a problem', async (t) => {
    const off = machine(t, { window: { appId: 'off', port: 45678 } });
    install(off, edgeAppId(45678));
    for (const [m, line] of [
      [
        machine(t),
        /^info {5}skydeck is not installed as an app in Edge: skydeck window opens the plain window$/,
      ],
      [
        off,
        /^info {5}skydeck as an app: window\.appId is "off": skydeck window opens the plain window$/,
      ],
      [
        machine(t, { window: { appId: ID } }),
        /^info {5}window\.appId names an app that is not installed in the window's profile: skydeck window opens the plain window$/,
      ],
      [
        machine(t, { window: { profileDir: 'E:\\prof' } }),
        /^info {5}skydeck as an app: whether it is installed in Edge cannot be told$/,
      ],
    ] as const) {
      lineOf(await doctor(m), 'info', line);
    }
  });
});

describe('doctor: the shortcut', () => {
  const PROGRAMS = 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs';
  const LINK =
    'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\skydeck.lnk';
  const ICON = 'C:\\Users\\me\\AppData\\Local\\skydeck\\skydeck-shortcut.ico';

  /** A machine with the shortcut `skydeck window --shortcut` writes when run with `writer`. */
  async function withShortcut(
    t: TestContext,
    writer: (m: WindowMachine) => Partial<Platform> = () => ({}),
    options: MachineOptions = {},
  ): Promise<{ m: WindowMachine; user: string; args: string }> {
    const m = machine(t, options);
    assert.ok(m.drive !== null);
    const user = join(m.drive, 'Users', WINDOWS_USER);
    mkdirSync(join(user, PROGRAMS), { recursive: true });
    const r = await runOn(m, ['window', '--shortcut'], writer(m));
    assert.equal(r.code, 0, r.stderr);
    const args = /wsl\.exe (.*)$/.exec(r.lines.find((l) => l.startsWith('A click')) ?? '')?.[1];
    assert.ok(args !== undefined, r.stdout);
    return { m, user, args };
  }
  /** The one line about the shortcut, whole. */
  function shortcutLineOf(r: Lines): string | undefined {
    const found = r.lines.filter((line) => /Start menu/.test(line));
    assert.equal(found.length, 1, r.stdout);
    return found[0];
  }
  /** A checkout elsewhere with the two files the shortcut needs, whose folder can go. */
  function elsewhere(m: WindowMachine): string {
    const root = join(m.s.root, 'elsewhere');
    for (const file of ['web/icons/favicon.ico', 'bin/skydeck-shortcut']) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), 'x');
    }
    return root;
  }

  test("this skydeck's: ok with its path", async (t) => {
    const { m } = await withShortcut(t);
    assert.equal(
      shortcutLineOf(await doctor(m)),
      `ok       the shortcut in the Start menu: ${LINK}`,
    );
  });

  test('its icon missing: info', async (t) => {
    const { m, user } = await withShortcut(t);
    rmSync(join(user, 'AppData/Local/skydeck/skydeck-shortcut.ico'));
    assert.equal(
      shortcutLineOf(await doctor(m)),
      `info     the shortcut in the Start menu, ${LINK}: its icon ${ICON} is missing`,
    );
  });

  test('none, one skydeck did not write, and no Windows user to look at: info', async (t) => {
    assert.equal(
      shortcutLineOf(await doctor(machine(t))),
      "info     no shortcut of skydeck's in the Start menu",
    );
    const { m, user } = await withShortcut(t);
    writeFileSync(join(user, PROGRAMS, 'skydeck.lnk'), 'theirs');
    assert.equal(
      shortcutLineOf(await doctor(m)),
      `info     the shortcut in the Start menu, ${LINK}: skydeck did not write it`,
    );
    assert.equal(
      shortcutLineOf(await doctor(machine(t, { drive: false }))),
      'info     the shortcut in the Start menu: cannot be told: the C: drive is not mounted at /mnt/c',
    );
  });

  test('one that cannot be read: info with the reason', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads anything');
    const { m, user } = await withShortcut(t);
    chmodSync(join(user, PROGRAMS, 'skydeck.lnk'), 0o000);
    assert.equal(
      shortcutLineOf(await doctor(m)),
      `info     the shortcut in the Start menu: cannot be told: cannot read ${LINK} (EACCES)`,
    );
  });

  test('another skydeck that is there, of this distribution or of another: info, no problem', async (t) => {
    const mine = await withShortcut(t, (m) => ({ appRoot: elsewhere(m) }));
    const other = await withShortcut(t, (m) => ({
      env: { ...m.platform.env, WSL_DISTRO_NAME: 'Other' },
      appRoot: elsewhere(m),
    }));
    // Its checkout is not in this distribution, so nothing can be said of it.
    rmSync(join(other.m.s.root, 'elsewhere'), { recursive: true });
    for (const { m, args } of [mine, other]) {
      const r = await doctor(m);
      assert.equal(
        shortcutLineOf(r),
        `info     the shortcut in the Start menu, ${LINK}, starts another skydeck: ${args}`,
      );
    }
  });

  test('another skydeck whose folder this user cannot look into: info, no problem', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root looks into anything');
    const { m, args } = await withShortcut(t, (machine) => ({ appRoot: elsewhere(machine) }));
    const root = join(m.s.root, 'elsewhere');
    chmodSync(root, 0o000);
    const r = await doctor(m).finally(() => {
      chmodSync(root, 0o700); // for the sandbox's own clean-up
    });
    assert.equal(
      shortcutLineOf(r),
      `info     the shortcut in the Start menu, ${LINK}, starts another skydeck: ${args}`,
    );
  });

  test("this distribution's checkout that is gone: the one problem, with what renews it", async (t) => {
    const { m } = await withShortcut(t, (machine) => ({ appRoot: elsewhere(machine) }));
    const root = join(m.s.root, 'elsewhere');
    rmSync(root, { recursive: true });
    const r = await doctor(m);
    assert.equal(
      shortcutLineOf(r),
      `problem  the shortcut in the Start menu, ${LINK}, starts skydeck in ${root}, which is not there any more; run skydeck window --shortcut to renew it`,
    );
  });

  test('without WSL_DISTRO_NAME: info, whose it is cannot be told', async (t) => {
    const { m, args } = await withShortcut(t);
    const env = { ...m.platform.env, WSL_DISTRO_NAME: undefined };
    assert.equal(
      shortcutLineOf(await doctor(m, { env })),
      `info     the shortcut in the Start menu, ${LINK}, starts ${args}; whether that is this skydeck cannot be told: WSL_DISTRO_NAME is not set`,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The runtime directory (S2 4.2)

describe('doctor: the runtime directory', () => {
  test('not there yet: ok, naming the rule that chose it', async (t) => {
    const m = machine(t);

    lineOf(
      await doctor(m),
      'ok',
      /runtime directory .*\/run \(\$SKYDECK_HOME\/run\): the window's server creates it$/,
    );
  });

  test('the one the store records is named as recorded', async (t) => {
    const m = machine(t);
    const recorded = join(m.s.root, 'recorded-run');
    m.deck.store.setKv('window_runtime_dir', recorded);
    m.makeRuntime();

    lineOf(
      await doctor(m),
      'ok',
      new RegExp(`runtime directory ${recorded} \\(recorded in the store\\)$`),
    );
  });

  test('a mode other than 700: a problem', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    chmodSync(files.dir, 0o755);

    lineOf(
      await doctor(m),
      'problem',
      /runtime directory .* cannot be used: it has mode 755; it must be 700$/,
    );
  });

  test('a socket path of 108 bytes or more: a problem', async (t) => {
    const m = machine(t, { env: (s) => ({ SKYDECK_HOME: join(s.root, 'h'.repeat(80)) }) });

    lineOf(await doctor(m), 'problem', /cannot be used: a socket path in it would be \d+ bytes/);
  });

  test('on a Mac the limit is 104 bytes', async (t) => {
    const lengthOf = (m: WindowMachine): number =>
      Buffer.byteLength(m.runtime().termSock('0'.repeat(12)));
    const short = lengthOf(machine(t, { env: (s) => ({ SKYDECK_HOME: join(s.root, 'h') }) }));
    for (const [bytes, kind] of [
      [104, 'problem'],
      [103, 'ok'],
    ] as const) {
      const m = machine(t, {
        env: (s) => ({ SKYDECK_HOME: join(s.root, 'h'.repeat(1 + bytes - short)) }),
      });
      assert.equal(lengthOf(m), bytes);
      lineOf(await doctor(m, { system: 'mac' }), kind, /^\w+ +runtime directory /);
    }
  });

  test('XDG_RUNTIME_DIR passed over because the user does not linger: info', async (t) => {
    const m = machine(t, {
      env: (s) => ({ SKYDECK_HOME: undefined, XDG_RUNTIME_DIR: join(s.root, 'xdg') }),
    });
    mkdirSync(join(m.s.root, 'xdg'), { mode: 0o700 });

    const r = await doctor(m, { userName: 'skydeck-test-no-linger' });

    lineOf(r, 'ok', /runtime directory .*\/run-[0-9a-f]{8} \(in the state directory\)/);
    lineOf(
      r,
      'info',
      /XDG_RUNTIME_DIR \(.*\/xdg\) is passed over: skydeck-test-no-linger does not linger, so systemd would remove it when the last terminal closes/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The vendored files (S2 16.6)

describe('doctor: the vendored files', () => {
  test('the checkout as it is: ok', async (t) => {
    lineOf(await doctor(machine(t)), 'ok', /^ok {7}vendored files match vendor\/MANIFEST\.json$/);
  });

  test('a vendored file altered: a problem naming it', async (t) => {
    const m = machine(t);
    const root = join(m.s.root, 'checkout');
    mkdirSync(join(root, 'vendor', 'xterm', 'xterm'), { recursive: true });
    const original = join(m.platform.appRoot, 'vendor', 'MANIFEST.json');
    copyFileSync(original, join(root, 'vendor', 'MANIFEST.json'));
    const manifest = JSON.parse(readFileSync(original, 'utf8')) as { files: { path: string }[] };
    for (const { path } of manifest.files) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      copyFileSync(join(m.platform.appRoot, path), join(root, path));
    }
    writeFileSync(join(root, 'vendor', 'xterm', 'xterm', 'LICENSE'), 'changed');

    const r = await doctor(m, { appRoot: root });

    lineOf(
      r,
      'problem',
      /^problem {2}vendored files: vendor\/xterm\/xterm\/LICENSE differs from vendor\/MANIFEST\.json/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Keepers (S2 4.2, 7.1)

describe('doctor: keepers', () => {
  test('counted from their .pid lines with versions and started; a dead one is info', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line, true);
    writeKeeperLine(files, ID_B, (await liveProcess(t, m)).line, false);
    writeKeeperLine(files, ID_C, await endedLine(t, m));

    const r = await doctor(m);

    lineOf(r, 'info', /^info {5}keepers: 2 running, 1 ended$/);
    lineOf(
      r,
      'info',
      new RegExp(
        `^info {5}keeper ${ID_A}: running \\(pid \\d+, keeper version 2, its program started\\)$`,
      ),
    );
    lineOf(
      r,
      'info',
      new RegExp(
        `^info {5}keeper ${ID_B}: running \\(pid \\d+, keeper version 2, its program not started yet\\)$`,
      ),
    );
    lineOf(
      r,
      'info',
      new RegExp(
        `^info {5}keeper ${ID_C}: not running; its \\.pid line is removed at the next server start$`,
      ),
    );
    noLine(r, /^problem {2}keeper/);
  });

  for (const [version, word] of [
    ['4', "a session's shell"],
    ['5', "a session's shell or a watch"],
  ]) {
    test(`a keeper of version ${version} whose line ends with shell is counted, and named as ${word}`, async (t) => {
      const m = machine(t);
      const files = m.makeRuntime();
      writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line, true);
      const path = writeKeeperLine(files, ID_B, (await liveProcess(t, m)).line);
      const line = readFileSync(path, 'utf8').replace(/ 2 1\n$/, ` ${version} 1 shell\n`);
      assert.ok(line.endsWith(` ${version} 1 shell\n`));
      writeFileSync(path, line);

      const r = await doctor(m);

      lineOf(r, 'info', /^info {5}keepers: 2 running$/);
      lineOf(
        r,
        'info',
        new RegExp(
          `^info {5}keeper ${ID_B}: running \\(pid \\d+, keeper version ${version}, ${word}, its program started\\)$`,
        ),
      );
      lineOf(
        r,
        'info',
        new RegExp(
          `^info {5}keeper ${ID_A}: running \\(pid \\d+, keeper version 2, its program started\\)$`,
        ),
      );
    });
  }

  test('a .pid file that cannot be read is reported on its own, not as not running', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads anything');
    const m = machine(t);
    const files = m.makeRuntime();
    const path = writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
    chmodSync(path, 0o000);

    const r = await doctor(m);

    lineOf(
      r,
      'info',
      new RegExp(
        `keeper ${ID_A}: .*${ID_A}\\.pid cannot be read, so whether it runs cannot be told`,
      ),
    );
    noLine(r, new RegExp(`keeper ${ID_A}: not running`));
  });

  test('with a server: what GET /status knows is added', async (t) => {
    const m = machine(t);
    await startFakeServe(t, m, { FAKE_SERVE_TERMINALS: '1' }); // terminal 000000000000, slot 1
    writeKeeperLine(m.runtime(), '000000000000', (await liveProcess(t, m)).line);

    const r = await doctor(m);

    lineOf(
      r,
      'info',
      /keeper 000000000000: running \(.*\); the server shows it in slot 1, running$/,
    );
  });

  test('none: info', async (t) => {
    lineOf(await doctor(machine(t)), 'info', /^info {5}keepers: no terminals in the window$/);
  });

  test('doctor never connects to a keeper, and one not started stays not started (S2 17.3)', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const path = writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line, false);
    const before = readFileSync(path, 'utf8');
    const socket = await countingSocket(t, files.termSock(ID_A));
    const dead = await countingSocket(t, files.termSock(ID_B));
    writeKeeperLine(files, ID_B, await endedLine(t, m));
    await startFakeServe(t, m);

    await doctor(m);

    assert.equal(socket.connections(), 0);
    assert.equal(dead.connections(), 0);
    assert.equal(readFileSync(path, 'utf8'), before);
  });
});

// ---------------------------------------------------------------------------------------------
// What doctor starts

describe('doctor: what it starts', () => {
  test("nothing on Windows: only gh, python3 --version and the version lines' git and claude --version run, nothing is started detached", async (t) => {
    const m = machine(t, { window: { keepAlive: 'wsl' } });
    writeKeeperLine(m.makeRuntime(), ID_A, (await liveProcess(t, m)).line);
    const commands: string[] = [];
    const runner = {
      ...m.platform.runner,
      run: (
        command: string,
        args: readonly string[],
        options?: Parameters<Platform['runner']['run']>[2],
      ) => {
        commands.push([command, ...args].join(' '));
        return m.platform.runner.run(command, args, options);
      },
    };

    await doctor(m, { runner });

    // The machine's PATH has no git and no claude: both are asked, neither starts (F20).
    assert.deepEqual(
      commands.filter((command) => !command.startsWith('git ')),
      ['claude --version', 'gh --version', 'python3 --version'],
    );
    // The version line's four, side by side: log, status, the tags and the first-parent history.
    assert.equal(commands.filter((command) => command.startsWith('git ')).length, 4);
  });
});

// ---------------------------------------------------------------------------------------------
// Never used, then used (ruled by the plan owner, task 24)

describe('doctor: before and after the window was first used', () => {
  /**
   * Step 1's machine (fake runner, fake /proc), with everything wrong for the window that can be:
   * no python3, no C: drive, no WSL_INTEROP, Edge and the profile folder not found, a foreign
   * listener on the port, a runtime directory of the wrong mode with a dangling interop link.
   */
  async function brokenForTheWindow(t: TestContext) {
    const d = testPlatform(t, { env: { WSL_INTEROP: undefined } });
    claudeFolders(d.places);
    assert.equal((await run(d.platform, ['install'], { lines: ['y'] })).code, 0);
    const runDir = join(d.sandbox.skydeckHome, 'run');
    mkdirSync(runDir, { mode: 0o700 });
    chmodSync(runDir, 0o755);
    symlinkSync(join(d.sandbox.root, 'gone.sock'), join(runDir, 'interop'));
    d.proc.setTcpListening([47613]);
    const runner = fakeRunner((call) =>
      runResult(
        (call.command === 'python3'
          ? { code: null, notFound: true }
          : {}) satisfies Partial<RunResult>,
      ),
    );
    return { d, platform: { ...d.platform, runner } };
  }

  const texts = (lines: string[]): string[] => lines.map((line) => line.slice(9));

  test('never used: doctor exits 0 as step 1 did; each finding is info. Used: the same findings are problems', async (t) => {
    const { d, platform } = await brokenForTheWindow(t);

    const before = await run(platform, ['doctor']);
    const beforeLines = reportLines(before.stdout);

    assert.equal(before.code, 0, before.stdout);
    assert.ok(!beforeLines.some((line) => line.startsWith('problem')), before.stdout);

    withStore(d.places, (store) => store.setKv('window_secret', 'A'.repeat(43)));
    const after = await run(platform, ['doctor']);
    const afterLines = reportLines(after.stdout);
    const problems = afterLines.filter((line) => line.startsWith('problem'));

    assert.equal(after.code, 1);
    for (const pattern of [
      /^python3 is not found/,
      /^the C: drive is not mounted/,
      /^WSL_INTEROP is not set/,
      /^Edge at .* cannot be checked/,
      /^the window's Edge profile folder cannot be derived/,
      /^something that is not this installation's window server listens/,
      /^runtime directory .* it has mode 755/,
      /interop -> .*gone\.sock points at nothing that answers/,
    ]) {
      assert.ok(
        texts(problems).some((text) => pattern.test(text)),
        `${pattern}\n${after.stdout}`,
      );
      assert.ok(
        texts(beforeLines.filter((line) => line.startsWith('info'))).some((text) =>
          pattern.test(text),
        ),
        `${pattern} as info before\n${before.stdout}`,
      );
    }
    // Every problem after first use was an info line before: the rule changes kinds, not findings.
    const infoBefore = new Set(texts(beforeLines.filter((line) => line.startsWith('info'))));
    for (const text of texts(problems)) {
      assert.ok(infoBefore.has(text), text);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Nothing under /mnt/ in a test sandbox (ruled by the plan owner, task 24)

describe('doctor and uninstall read nothing under /mnt/ in a test sandbox', () => {
  /** The platform's Files with every path under /mnt refused and recorded. */
  function noMnt(files: Files): { files: Files; touched: string[] } {
    const touched: string[] = [];
    const guard = (...paths: string[]): void => {
      for (const path of paths) {
        if (path === '/mnt' || path.startsWith('/mnt/')) {
          touched.push(path);
          throw new Error(`a test touched ${path}`);
        }
      }
    };
    const wrapped = Object.fromEntries(
      Object.entries(files).map(([name, fn]) => [
        name,
        (...args: unknown[]) => {
          guard(...args.filter((arg): arg is string => typeof arg === 'string'));
          return (fn as (...a: unknown[]) => unknown)(...args);
        },
      ]),
    ) as unknown as Files;
    return { files: wrapped, touched };
  }

  for (const window of [
    {},
    { profileDir: 'C:\\Users\\me\\AppData\\Local\\skydeck\\edge-profile' },
  ]) {
    test(`with the default window.edge and ${JSON.stringify(window)}: nothing touched`, async (t) => {
      const d = testPlatform(t);
      claudeFolders(d.places);
      mkdirSync(d.places.configDir, { recursive: true });
      writeFileSync(d.places.configPath, JSON.stringify({ window }));
      const guard = noMnt(d.platform.files);
      const platform = { ...d.platform, files: guard.files };
      assert.equal((await run(platform, ['install'], { lines: ['y'] })).code, 0);
      withStore(d.places, (store) => store.setKv('window_secret', 'A'.repeat(43)));

      await run(platform, ['doctor']);
      await run(platform, ['uninstall']);
      await run(platform, ['uninstall', '--purge']);

      assert.deepEqual(guard.touched, []);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// From review 2

describe('doctor: from review 2', () => {
  test('a python3 that cannot be started (EACCES): python3 --version failed, and the checks go on', async (t) => {
    const m = machine(t);
    const runner = {
      ...m.platform.runner,
      run: (
        command: string,
        args: readonly string[],
        options?: Parameters<Platform['runner']['run']>[2],
      ) =>
        command === 'python3'
          ? Promise.reject(Object.assign(new Error('spawn python3 EACCES'), { code: 'EACCES' }))
          : m.platform.runner.run(command, args, options),
    };

    const r = await doctor(m, { runner });

    lineOf(
      r,
      'problem',
      /^problem {2}python3 --version failed \(EACCES\): the window \(skydeck window\) needs python3 3\.9 or newer/,
    );
    noLine(r, /python3: could not be checked/);
  });

  test('a keepalive.pid that cannot be read is "cannot be told", never "no keep-alive"', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads anything');
    const m = machine(t);
    const files = m.makeRuntime();
    writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
    writeFileSync(files.keepalivePid, formatPidLine((await liveProcess(t, m)).line));
    chmodSync(files.keepalivePid, 0o000);

    const r = await doctor(m);

    lineOf(
      r,
      'info',
      /^info {5}keep-alive: keepalive\.pid cannot be read, so whether it runs cannot be told$/,
    );
    noLine(r, /WSL is not kept running/);
  });

  test('lines that cannot be judged (no boot id) are never counted dead: keepers and the keep-alive', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const keeper = await liveProcess(t, m);
    writeKeeperLine(files, ID_A, keeper.line);
    const script = await liveProcess(t, m);
    writeFileSync(files.keepalivePid, formatPidLine(script.line));

    const r = await doctor(m, { proc: { ...m.platform.proc, bootId: () => null } });

    lineOf(r, 'info', /^info {5}keepers: 0 running, 1 cannot be told$/);
    lineOf(
      r,
      'info',
      new RegExp(`^info {5}keeper ${ID_A}: whether it runs cannot be told \\(pid ${keeper.pid};`),
    );
    lineOf(
      r,
      'info',
      new RegExp(`^info {5}keep-alive: whether it runs cannot be told \\(pid ${script.pid};`),
    );
    noLine(r, /not running; its \.pid line is removed/);
    noLine(r, /WSL is not kept running/);
  });

  test('a keep-alive whose wsl.exe is gone (keepalive.interop refused) is not running: the problem while a keeper lives', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
    writeFileSync(files.keepalivePid, formatPidLine((await liveProcess(t, m)).line));
    writeFileSync(files.keepaliveInterop, join(m.s.root, 'gone-interop.sock'));

    const r = await doctor(m);

    const line = lineOf(
      r,
      'problem',
      /^problem {2}WSL is not kept running while the window has terminals/,
    );
    assert.match(line, /the keep-alive's wsl\.exe is gone/);
    noLine(r, /keep-alive wsl\.exe running/);
  });

  test(
    'a keep-alive whose keepalive.interop names a path that is there and refuses: not running',
    { skip: onMac("the keep-alive is WSL's: a Mac runs none") },
    async (t) => {
      const m = machine(t);
      const files = m.makeRuntime();
      writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
      writeFileSync(files.keepalivePid, formatPidLine((await liveProcess(t, m)).line));
      const stale = join(m.s.root, 'stale.sock'); // there, but nothing listens: a refusal
      writeFileSync(stale, '');
      writeFileSync(files.keepaliveInterop, stale);

      const r = await doctor(m);

      const line = lineOf(
        r,
        'problem',
        /^problem {2}WSL is not kept running while the window has terminals/,
      );
      assert.match(
        line,
        /the keep-alive's wsl\.exe is gone \(its keepalive\.interop socket refuses\)/,
      );
    },
  );

  test('a keep-alive whose keepalive.interop socket accepts, or gives no judgement, is running', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
    writeFileSync(files.keepalivePid, formatPidLine((await liveProcess(t, m)).line));
    const socket = join(m.s.root, 'live-interop.sock');
    const listening = await countingSocket(t, socket);
    writeFileSync(files.keepaliveInterop, socket);

    lineOf(await doctor(m), 'info', /keep-alive wsl\.exe running/);
    assert.equal(listening.connections(), 1, 'one connection, nothing sent');

    writeFileSync(files.keepaliveInterop, '');
    lineOf(await doctor(m), 'info', /keep-alive wsl\.exe running/);
  });

  test('keepalive.interop naming a socket in the runtime directory is never connected to', async (t) => {
    const m = machine(t);
    const files = m.makeRuntime();
    const keeper = await countingSocket(t, files.termSock(ID_A));
    writeKeeperLine(files, ID_A, (await liveProcess(t, m)).line);
    writeFileSync(files.keepalivePid, formatPidLine((await liveProcess(t, m)).line));
    writeFileSync(files.keepaliveInterop, files.termSock(ID_A));

    await doctor(m);

    assert.equal(keeper.connections(), 0);
  });

  test('the keep-alive problem line never advises wsl --shutdown bare (ruled by the plan owner, task 24)', async (t) => {
    const m = machine(t);
    writeKeeperLine(m.makeRuntime(), ID_A, (await liveProcess(t, m)).line);

    const line = lineOf(await doctor(m), 'problem', /WSL is not kept running/);

    assert.match(
      line,
      /set instanceIdleTimeout=-1 under \[general\] in C:\\Users\\me\\\.wslconfig; it takes effect at the next WSL restart by itself — wsl --shutdown restarts WSL at once but ends EVERY session and terminal in WSL, so run it only when nothing is running that you want to keep$/,
    );
  });

  test('a server that answers on another port than window.port, which a foreign listener holds: a problem', async (t) => {
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => listener.close());
    const address = listener.address();
    assert.ok(typeof address === 'object' && address !== null);
    const m = machine(t, { window: { port: address.port } });
    await startFakeServe(t, m); // its ping says port 47613

    const r = await doctor(m);

    lineOf(
      r,
      'problem',
      new RegExp(
        `something that is not this installation's window server listens on 127\\.0\\.0\\.1:${address.port}`,
      ),
    );
  });

  test('text from the server is shown sanitised: no escape, no bidi control, no forged line', async (t) => {
    const m = machine(t);
    const hostile = '/x\u001b[31m\nproblem  forged‮\u001b]8;;http://e\u0007y';
    await startFakeServe(t, m, {
      FAKE_SERVE_CHECKOUT: hostile,
      FAKE_SERVE_TERMINALS: '1',
      SKYDECK_ENV_ORIGIN: hostile,
    });

    const r = await doctor(m);

    assert.doesNotMatch(r.stdout, /[\u001b\u009b‪-‮⁦-⁩]/);
    assert.ok(!r.lines.some((line) => line.startsWith('problem  forged')), r.stdout);
    lineOf(r, 'problem', /the window's server runs from \/x problem {2}forged/);
  });
});

// ---------------------------------------------------------------------------------------------
// Issue #235 (S2 5.2, 16.3): the environment against the server's copy, in a terminal

/** The machine's command environment as a server's copy, with `change` over it (undefined: out). */
function copyOf(m: WindowMachine, change: Record<string, string | undefined> = {}): string {
  const copy: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...m.platform.env, ...change })) {
    if (value !== undefined) copy[name] = value;
  }
  return `copy:${JSON.stringify(copy)}`;
}

/** The platform's net, with every request's method and path recorded. */
function recordingNet(
  m: WindowMachine,
  answer?: (path: string) => Promise<{ status: number; body: unknown }> | null,
): { net: Platform['net']; asked: string[] } {
  const asked: string[] = [];
  const net: Platform['net'] = {
    ...m.platform.net,
    requestUnix: (...args: Parameters<Platform['net']['requestUnix']>) => {
      asked.push(`${args[1].method} ${args[1].path}`);
      return answer?.(args[1].path) ?? m.platform.net.requestUnix(...args);
    },
  };
  return { net, asked };
}

/** A login shell in the sandbox that only records that it was started. */
function recordingShell(m: WindowMachine): { path: string; started: () => boolean } {
  const path = join(m.s.root, 'login-shell');
  const mark = join(m.s.root, 'login-shell-started');
  writeFileSync(path, `#!/bin/sh\necho started > '${mark}'\n`, { mode: 0o755 });
  return {
    path,
    started: () => {
      try {
        readFileSync(mark);
        return true;
      } catch {
        return false;
      }
    },
  };
}

const DIFFERENCE = /the window's server lacks or has with another value/;
const NOT_COMPARED = /the environment (was not compared|is not compared)/;
const IN_CLAUDE_CODE =
  "info     the environment is not compared from inside Claude Code: its commands have variables of Claude Code's own; run skydeck doctor in a terminal of your own to compare that terminal";

/** The line right after the server's lines (its own, and #234's when it is there). */
function afterServer(r: Lines): string | undefined {
  let at = r.lines.findIndex((line) => /the window's server runs:/.test(line));
  assert.ok(at >= 0, r.stdout);
  if (/after the window's server took its environment/.test(r.lines[at + 1] ?? '')) at += 1;
  return r.lines[at + 1];
}

/** No line about the environment's comparison, and no problem line of it. */
function noComparison(r: Lines): void {
  noLine(r, DIFFERENCE);
  noLine(r, NOT_COMPARED);
}

describe("doctor: the environment against the server's copy (#235)", () => {
  test('a variable the copy lacks: one info line right after the server’s lines, with its exact words', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }) });

    const r = await doctor(m);

    assert.equal(
      afterServer(r),
      "info     this terminal has 1 variable the window's server lacks or has with another value: ONLY_HERE; sessions started from the window do not get them; to apply: run skydeck window --restart here or in a new terminal, then restart the sessions that need it",
      r.stdout,
    );
    assert.equal(r.problems.filter((line) => DIFFERENCE.test(line)).length, 0);
  });

  test('after #234’s line when both are there', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }),
      FAKE_SERVE_ENV_CHANGED: '~/.bashrc|1762988000123456789',
    });

    const r = await doctor(m);

    const at = r.lines.findIndex((line) => /the window's server runs:/.test(line));
    assert.match(r.lines[at + 1] ?? '', /~\/\.bashrc changed at/);
    assert.match(r.lines[at + 2] ?? '', /^info {5}this terminal has 1 variable .*: ONLY_HERE;/);
  });

  test('a variable with another value: named; equal environments, or a variable only the server has: no such line', async (t) => {
    const m = machine(t, { env: () => ({ MINE: 'here' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { MINE: 'there' }) });
    lineOf(await doctor(m), 'info', /this terminal has 1 variable .*: MINE;/);

    for (const change of [{}, { ONLY_SERVER: 'x' }]) {
      const same = machine(t, { env: () => ({ MINE: 'here' }) });
      await startFakeServe(t, same, { FAKE_SERVE_ENV_DIGEST: copyOf(same, change) });
      const r = await doctor(same);
      lineOf(r, 'info', /the window's server runs:/);
      noComparison(r);
    }
  });

  test('PATH: an entry the copy lacks names PATH; another order and repeats alone do not', async (t) => {
    const m = machine(t);
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { PATH: '/only/the/copy' }) });
    lineOf(await doctor(m), 'info', /this terminal has 1 variable .*: PATH;/);

    const reordered = machine(t, { env: () => ({ PATH: '/b:/a:/b' }) });
    await startFakeServe(t, reordered, {
      FAKE_SERVE_ENV_DIGEST: copyOf(reordered, { PATH: '/a:/b:/a:/a' }),
    });
    noComparison(await doctor(reordered));
  });

  test('13 names: twelve in order, then "and 1 more"', async (t) => {
    const names = Array.from({ length: 13 }, (_, i) => `VAR_${String(i).padStart(2, '0')}`);
    const m = machine(t, { env: () => Object.fromEntries(names.map((name) => [name, 'x'])) });
    await startFakeServe(t, m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(m, Object.fromEntries(names.map((name) => [name, undefined]))),
    });

    const line = lineOf(await doctor(m), 'info', DIFFERENCE);

    assert.ok(
      line.includes(
        `this terminal has 13 variables the window's server lacks or has with another value: ${names.slice(0, 12).join(', ')}, and 1 more; sessions`,
      ),
      line,
    );
    assert.equal(line.includes('VAR_12'), false);
  });

  test('skipped names never show; SSH_AUTH_SOCK with another value is named', async (t) => {
    const here = {
      TERM: 'screen',
      PWD: '/here',
      TMUX: '/tmp/tmux-1/default,1,0',
      VSCODE_X: '1',
      SHLVL: '2',
      STARSHIP_SESSION_KEY: '123',
      SSH_CONNECTION: '1 2 3 4',
      KITTY_PID: '7',
      GNOME_TERMINAL_SCREEN: '/x',
    };
    const m = machine(t, { env: () => here });
    const there = Object.fromEntries(Object.keys(here).map((name) => [name, 'other']));
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, there) });
    noComparison(await doctor(m));

    const agent = machine(t, { env: () => ({ SSH_AUTH_SOCK: '/run/agent-new' }) });
    await startFakeServe(t, agent, {
      FAKE_SERVE_ENV_DIGEST: copyOf(agent, { SSH_AUTH_SOCK: '/run/agent-gone' }),
    });
    lineOf(await doctor(agent), 'info', /this terminal has 1 variable .*: SSH_AUTH_SOCK;/);
  });

  test('CLAUDECODE set and no marker: the one "not compared from inside Claude Code" line, right after the server’s lines; a variable only the command has is named nowhere; no shell started', async (t) => {
    const m = machine(t, { env: () => ({ CLAUDECODE: '1', ONLY_THE_COMMAND: 'x' }) });
    await startFakeServe(t, m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_THE_COMMAND: undefined, CLAUDECODE: undefined }),
    });
    const shell = recordingShell(m);

    const r = await doctor(m, { loginShell: shell.path });

    assert.equal(afterServer(r), IN_CLAUDE_CODE, r.stdout);
    assert.equal(r.stdout.includes('ONLY_THE_COMMAND'), false, r.stdout);
    noLine(r, DIFFERENCE);
    assert.equal(r.problems.filter((line) => NOT_COMPARED.test(line)).length, 0);
    assert.equal(shell.started(), false);
  });

  test('no line and no request: no server, a hung one, another checkout, another build, a starting one, a failing GET /status; in a terminal and with CLAUDECODE set', async (t) => {
    const cases: [string, Record<string, string> | null][] = [
      ['no server', null],
      ['hung', { FAKE_SERVE_MODE: 'silent' }],
      ['another checkout', { FAKE_SERVE_CHECKOUT: '/elsewhere/skydeck' }],
      ['another build', { FAKE_SERVE_BUILD: 'ffffffffffffffff' }],
      ['starting', { FAKE_SERVE_STARTING_MS: '600000' }],
      ['GET /status failing', { FAKE_SERVE_STATUS: 'pages-only' }],
    ];
    for (const [name, env] of cases) {
      const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
      if (env !== null) {
        await startFakeServe(t, m, {
          ...env,
          FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }),
        });
      }
      for (const claudeCode of [false, true]) {
        const { net, asked } = recordingNet(m);
        const r = await doctor(m, {
          net,
          ...(claudeCode ? { env: { ...m.platform.env, CLAUDECODE: '1' } } : {}),
        });
        noComparison(r);
        assert.equal(asked.includes('POST /env-digest'), false, `${name}, ${String(claudeCode)}`);
      }
    }
  });

  test('a server that does not know the route (the fake’s default): no line, in a terminal and with CLAUDECODE set', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m);
    for (const claudeCode of [false, true]) {
      const { net, asked } = recordingNet(m);
      const r = await doctor(m, {
        net,
        ...(claudeCode ? { env: { ...m.platform.env, CLAUDECODE: '1' } } : {}),
      });
      lineOf(r, 'info', /the window's server runs:/);
      noComparison(r);
      assert.equal(asked.filter((one) => one === 'POST /env-digest').length, 1);
    }
  });

  test('the request fails (the dependency throws; an answer of another shape): one info line with the client’s words, no problem', async (t) => {
    const cases: [string, string][] = [
      ['throws', "the window's server refused POST /env-digest (500: failed)"],
      [
        'answer:{"variables":1}',
        "the window's server gave an answer to POST /env-digest that cannot be read",
      ],
    ];
    for (const [digest, words] of cases) {
      const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
      await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: digest });

      const r = await doctor(m);

      assert.equal(afterServer(r), `info     the environment was not compared: ${words}`, digest);
      noLine(r, DIFFERENCE);
      assert.equal(r.problems.filter((line) => /environment/.test(line)).length, 0);
    }
  });

  test('the check never throws: a request that rejects with a plain error gives its kind, never its text', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }) });
    for (const error of [new Error('boom MARKED'), new TypeError('boom MARKED')]) {
      const { net } = recordingNet(m, (path) =>
        path === '/env-digest' ? Promise.reject(error) : null,
      );

      const r = await doctor(m, { net });

      assert.equal(afterServer(r), `info     the environment was not compared: ${error.name}`);
      assert.equal(r.stdout.includes('boom'), false, r.stdout);
      assert.equal(r.stdout.includes('MARKED'), false, r.stdout);
      noLine(r, /environment: could not be checked/);
    }
  });

  test('the key is fresh from the platform at every run, and printed nowhere', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }) });
    const keys: string[] = [];
    for (let run = 0; run < 2; run += 1) {
      const given: string[] = [];
      const sent: unknown[] = [];
      const net: Platform['net'] = {
        ...m.platform.net,
        requestUnix: (...args: Parameters<Platform['net']['requestUnix']>) => {
          if (args[1].path === '/env-digest') sent.push(args[1].body);
          return m.platform.net.requestUnix(...args);
        },
      };
      const randomBytes = (n: number): Uint8Array => {
        const bytes = m.platform.randomBytes(n);
        given.push(Buffer.from(bytes).toString('base64url'));
        return bytes;
      };

      const r = await doctor(m, { net, randomBytes });

      lineOf(r, 'info', /this terminal has 1 variable .*: ONLY_HERE;/);
      assert.equal(sent.length, 1);
      const key = (sent[0] as { key?: unknown }).key;
      assert.equal(typeof key, 'string');
      assert.equal(Buffer.from(key as string, 'base64url').length, 32);
      assert.ok(given.includes(key as string), 'the key is the bytes randomBytes gave');
      assert.equal(r.stdout.includes(key as string), false);
      assert.equal(r.stderr.includes(key as string), false);
      keys.push(key as string);
    }
    assert.notEqual(keys[0], keys[1]);
  });

  test('a server lookup that rejects with a plain error: the environment line gives the kind only, and no problem line of its own', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }) });
    const { net } = recordingNet(m, (path) =>
      path === '/ping' ? Promise.reject(new Error('boom MARKED')) : null,
    );

    const r = await doctor(m, { net });

    // The server's own check, and the others that share its lookup (port, keep-alive, interop),
    // each say so with doctor's wrapper; the environment's check adds no problem of its own.
    lineOf(r, 'problem', /^problem {2}the window's server: could not be checked/);
    lineOf(r, 'info', /^info {5}the environment was not compared: Error$/);
    noLine(r, /environment: could not be checked/);
    assert.equal(r.problems.filter((line) => /environment/.test(line)).length, 0, r.stdout);
    for (const line of r.lines.filter((one) => one.includes('MARKED'))) {
      assert.match(
        line,
        /^problem {2}(the window's server|port|keep-alive|interop): could not be checked/,
      );
    }
    assert.equal(r.stderr.includes('MARKED'), false);
  });

  test('a hostile name is shown sanitised', async (t) => {
    const hostile = 'X\u001b[31m\nproblem  forged\u202e';
    const m = machine(t, { env: () => ({ [hostile]: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { [hostile]: undefined }) });

    const r = await doctor(m);

    assert.doesNotMatch(r.stdout, /[\u001b\u009b\u202a-\u202e\u2066-\u2069]/);
    assert.ok(!r.lines.some((line) => line.startsWith('problem  forged')), r.stdout);
    lineOf(r, 'info', /this terminal has 1 variable .*: X problem {2}forged;/);
  });

  test('in a terminal doctor starts no shell: the line is there, and the login shell never ran', async (t) => {
    const m = machine(t, { env: () => ({ ONLY_HERE: 'x' }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { ONLY_HERE: undefined }) });
    const shell = recordingShell(m);

    const r = await doctor(m, { loginShell: shell.path });

    lineOf(r, 'info', /this terminal has 1 variable .*: ONLY_HERE;/);
    assert.equal(shell.started(), false);
  });
});

// ---------------------------------------------------------------------------------------------
// Issue #235 (S2 5.2, 16.3): inside the window the side compared is a fresh login shell, the
// suite's stand-in only (loginShellStandin: a `#!/bin/sh` script in the sandbox, no profile read).

const SHELL_TAIL =
  'sessions started from the window do not get them; to apply: open a new terminal and run skydeck window --restart, then restart the sessions that need it';
const COMPARE_A_TERMINAL = 'run skydeck doctor in a terminal of your own to compare that terminal';

/** The machine's runner, with every program it runs recorded. */
function recordingRunner(m: WindowMachine): { runner: Platform['runner']; ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    runner: {
      ...m.platform.runner,
      run: (command, args, options) => {
        ran.push(command);
        return m.platform.runner.run(command, args, options);
      },
    },
  };
}

/** A machine inside the window (the marker `marker`, and `env`), its login shell a stand-in. */
function insideWindow(
  t: TestContext,
  script: { before?: string; after?: string } = {},
  options: { marker?: string; env?: Record<string, string>; name?: 'bash' | 'zsh' | 'fish' } = {},
): { m: WindowMachine; shell: LoginShellStandin } {
  const m = machine(t, {
    env: () => ({ [WINDOW_MARKER]: options.marker ?? WINDOW_MARKER_SPEAKING, ...options.env }),
  });
  return { m, shell: loginShellStandin(m.s, options.name ?? 'bash', script) };
}

describe('doctor inside the window: a fresh shell (#235)', () => {
  test(
    'a startup that exports what the copy lacks: "a fresh shell has 1 variable", named, the shell started once with its argv and the base environment',
    { skip: onMac('a Mac cannot tell the stand-in what its input is') },
    async (t) => {
      for (const marker of [WINDOW_MARKER_SPEAKING, WINDOW_MARKER_QUIET]) {
        const { m, shell } = insideWindow(t, { before: 'export FROM_STARTUP=1' }, { marker });
        await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m) });

        const r = await doctor(m, { loginShell: shell.path });

        assert.equal(
          afterServer(r),
          `info     a fresh shell has 1 variable the window's server lacks or has with another value: FROM_STARTUP; ${SHELL_TAIL}`,
          r.stdout,
        );
        const starts = shell.starts();
        assert.equal(starts.length, 1, 'started exactly once');
        assert.deepEqual(starts[0]?.args.slice(0, 3), ['-i', '-l', '-c']);
        assert.equal(starts[0]?.args.length, 4);
        assert.equal(starts[0]?.stdin, '/dev/null');
        assert.equal(starts[0]?.stderr, '/dev/null');
        assert.equal(starts[0]?.sessionLeader, true);
        assert.deepEqual(
          starts[0]?.env,
          baseEnvironment({ ...m.platform, loginShell: shell.path }),
        );
      }
    },
  );

  test('lines before and after the markers change nothing; a value with a line break is compared whole', async (t) => {
    const noisy = insideWindow(t, {
      before: "echo 'NOISE=1'; printf 'X=1'; export FROM_STARTUP=1",
      after: "echo 'AFTER=1'",
    });
    await startFakeServe(t, noisy.m, { FAKE_SERVE_ENV_DIGEST: copyOf(noisy.m) });
    lineOf(
      await doctor(noisy.m, { loginShell: noisy.shell.path }),
      'info',
      /a fresh shell has 1 variable .*: FROM_STARTUP;/,
    );

    const export2 = "export TWO_LINES='one\ntwo'";
    const same = insideWindow(t, { before: export2 });
    await startFakeServe(t, same.m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(same.m, { TWO_LINES: 'one\ntwo' }),
    });
    const r = await doctor(same.m, { loginShell: same.shell.path });
    lineOf(r, 'info', /the window's server runs:/);
    noComparison(r);

    const other = insideWindow(t, { before: export2 });
    await startFakeServe(t, other.m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(other.m, { TWO_LINES: 'one' }),
    });
    lineOf(
      await doctor(other.m, { loginShell: other.shell.path }),
      'info',
      /a fresh shell has 1 variable .*: TWO_LINES;/,
    );
  });

  test('one that prints its environment and then never ends: the "did not finish within 10 s" line, the sleep it waited on gone, no comparison, doctor ends in time', async (t) => {
    const { m, shell } = insideWindow(t);
    const pidFile = join(m.s.root, 'sleep.pid');
    // The dump is printed before the hang: a shell stopped at its limit is not compared anyway.
    const hanging = loginShellStandin(m.s, 'zsh', {
      before: `sleep 60 & echo $! > '${pidFile}'; export FROM_STARTUP=1`,
      after: 'wait',
    });
    assert.notEqual(hanging.path, shell.path);
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m) });
    let sleeper: { pid: number; start: number } | null = null;
    t.after(() => {
      // The sleep the test's own child started, by the pid it read: only if the kill missed it.
      if (sleeper !== null && procStartOfPid(sleeper.pid) === sleeper.start) {
        process.kill(sleeper.pid, 'SIGKILL');
      }
    });

    const started = performance.now();
    const r = await doctor(m, { loginShell: hanging.path });
    const took = performance.now() - started;

    assert.equal(
      afterServer(r),
      `info     a fresh login shell (${hanging.path}) did not finish within 10 s and was stopped, so the environment was not compared: a shell startup file may stop halfway; ${COMPARE_A_TERMINAL}`,
    );
    noLine(r, DIFFERENCE);
    assert.ok(took >= 9950, `doctor took ${took} ms`);
    assert.ok(took < 16_000, `doctor took ${took} ms`);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    const start = procStartOfPid(pid);
    if (start !== null) sleeper = { pid, start };
    await untilGone(pid, start);
  });

  test('one that fails (exit 3, before or after printing), one a signal ends, and one that prints nothing: their lines, no comparison', async (t) => {
    const halfway = 'so the environment was not compared: a shell startup file may stop halfway;';
    const cases: [{ before: string; after?: string }, string][] = [
      [{ before: 'export FROM_STARTUP=1; exit 3' }, `ended with a failure (exit 3), ${halfway}`],
      [
        { before: 'export FROM_STARTUP=1', after: 'exit 3' },
        `ended with a failure (exit 3), ${halfway}`,
      ],
      [
        { before: 'export FROM_STARTUP=1; kill -9 $$' },
        `ended with a failure (ended by a signal), ${halfway}`,
      ],
      [
        { before: 'export FROM_STARTUP=1; exit 0' },
        'printed no environment, so the environment was not compared: a shell startup file may stop halfway or hand over to another shell;',
      ],
    ];
    for (const [script, words] of cases) {
      const { m, shell } = insideWindow(t, script);
      await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m) });

      const r = await doctor(m, { loginShell: shell.path });

      assert.equal(
        afterServer(r),
        `info     a fresh login shell (${shell.path}) ${words} ${COMPARE_A_TERMINAL}`,
      );
      noLine(r, DIFFERENCE);
      assert.equal(r.problems.filter((line) => /environment|login shell/.test(line)).length, 0);
    }
  });

  test('a shell that is no file, and one without the execute bit: "could not be started", with the code', async (t) => {
    const missing = insideWindow(t);
    await startFakeServe(t, missing.m, { FAKE_SERVE_ENV_DIGEST: copyOf(missing.m) });
    const gone = join(missing.m.s.root, 'login-shells', 'fish');
    assert.equal(
      afterServer(await doctor(missing.m, { loginShell: gone })),
      `info     a fresh login shell (${gone}) could not be started (not found), so the environment was not compared: a shell startup file may stop halfway; ${COMPARE_A_TERMINAL}`,
    );

    const locked = insideWindow(t);
    chmodSync(locked.shell.path, 0o644);
    await startFakeServe(t, locked.m, { FAKE_SERVE_ENV_DIGEST: copyOf(locked.m) });
    const r = await doctor(locked.m, { loginShell: locked.shell.path });
    assert.equal(
      afterServer(r),
      `info     a fresh login shell (${locked.shell.path}) could not be started (EACCES), so the environment was not compared: a shell startup file may stop halfway; ${COMPARE_A_TERMINAL}`,
    );
    assert.deepEqual(locked.shell.starts(), []);
  });

  test('the marker AND CLAUDECODE: the fresh shell is started and its line is the comparison’s; no "from inside Claude Code" line', async (t) => {
    const { m, shell } = insideWindow(
      t,
      { before: 'export FROM_STARTUP=1' },
      { env: { CLAUDECODE: '1' } },
    );
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m) });

    const r = await doctor(m, { loginShell: shell.path });

    lineOf(r, 'info', /^info {5}a fresh shell has 1 variable .*: FROM_STARTUP;/);
    noLine(r, /from inside Claude Code/);
    assert.equal(shell.starts().length, 1);
  });

  test('a login shell that is not bash, zsh or fish, and none: the one line, nothing started', async (t) => {
    const m = machine(t, { env: () => ({ [WINDOW_MARKER]: WINDOW_MARKER_SPEAKING }) });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m) });
    const other = shellStandin(m.s);

    const { runner, ran } = recordingRunner(m);
    const r = await doctor(m, { loginShell: other, runner });
    assert.equal(
      afterServer(r),
      `info     the login shell is ${other}, not bash, zsh or fish: skydeck doctor does not start it, so the environment was not compared; ${COMPARE_A_TERMINAL}`,
    );
    const none = await doctor(m, { loginShell: null, runner });
    assert.equal(
      afterServer(none),
      `info     the account's login shell is not known, so the environment was not compared; ${COMPARE_A_TERMINAL}`,
    );
    assert.equal(ran.includes(other), false, 'the other shell is not started');
  });

  test('no server, a hung one, another build or checkout, a starting one, one that does not know the route, one whose route fails: the shell is NOT started', async (t) => {
    const cases: [string, Record<string, string> | null][] = [
      ['no server', null],
      ['hung', { FAKE_SERVE_MODE: 'silent' }],
      ['another checkout', { FAKE_SERVE_CHECKOUT: '/elsewhere/skydeck' }],
      ['another build', { FAKE_SERVE_BUILD: 'ffffffffffffffff' }],
      ['starting', { FAKE_SERVE_STARTING_MS: '600000' }],
      ['the route unknown', {}],
      ['the route fails', { FAKE_SERVE_ENV_DIGEST: 'throws' }],
    ];
    for (const [name, env] of cases) {
      const { m, shell } = insideWindow(t, { before: 'export FROM_STARTUP=1' });
      if (env !== null) {
        // The fake's default (no FAKE_SERVE_ENV_DIGEST) is a server before the route.
        const digest: Record<string, string> =
          name === 'the route unknown' ? {} : { FAKE_SERVE_ENV_DIGEST: copyOf(m) };
        await startFakeServe(t, m, { ...digest, ...env });
      }

      const r = await doctor(m, { loginShell: shell.path });

      noLine(r, DIFFERENCE);
      noLine(r, /fresh login shell/);
      assert.deepEqual(shell.starts(), [], name);
    }
  });

  test('no value anywhere: the line names MARKED, neither value is in the output, and the store holds none', async (t) => {
    const shellValue = `shell-${randomBytes(12).toString('hex')}`;
    const serverValue = `server-${randomBytes(12).toString('hex')}`;
    const { m, shell } = insideWindow(t, { before: `export MARKED='${shellValue}'` });
    await startFakeServe(t, m, { FAKE_SERVE_ENV_DIGEST: copyOf(m, { MARKED: serverValue }) });
    const kvBefore = m.deck.store.kvEntries('').filter((entry) => entry.key !== 'doctor_probe');

    const r = await doctor(m, { loginShell: shell.path });

    lineOf(r, 'info', /^info {5}a fresh shell has 1 variable .*: MARKED;/);
    for (const value of [shellValue, serverValue]) {
      assert.equal(r.stdout.includes(value), false);
      assert.equal(r.stderr.includes(value), false);
    }
    assert.deepEqual(
      m.deck.store.kvEntries('').filter((entry) => entry.key !== 'doctor_probe'),
      kvBefore,
    );
  });

  test('a difference only in what the base gave (SHELL, LOGNAME, a base PATH entry the copy lacks): no line', async (t) => {
    const { m, shell } = insideWindow(t);
    await startFakeServe(t, m, {
      FAKE_SERVE_ENV_DIGEST: copyOf(m, {
        SHELL: '/bin/other',
        LOGNAME: 'someone-else',
        PATH: '/only/the/copy',
      }),
    });

    const r = await doctor(m, { loginShell: shell.path });

    lineOf(r, 'info', /the window's server runs:/);
    noComparison(r);
    assert.equal(shell.starts().length, 1);
  });
});

/** Field 22 of /proc/<pid>/stat; null when there is no such process. */
function procStartOfPid(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
  } catch {
    return null;
  }
}

/** Waits until `pid` (started at `start`) is gone or a zombie, within 3 s. */
async function untilGone(pid: number, start: number | null): Promise<void> {
  const deadline = performance.now() + 3000;
  for (;;) {
    let state: string | null = null;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      state = Number(fields[19]) === start ? (fields[0] ?? null) : null;
    } catch {
      state = null;
    }
    if (state === null || state === 'Z') return;
    if (performance.now() > deadline) assert.fail(`the sleep ${pid} still runs`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('doctor: the window on a Mac', () => {
  /** A machine with a Mac's config.json: `window` alone. */
  function macMachine(t: TestContext, window: Record<string, unknown> = {}): WindowMachine {
    const m = machine(t, {
      drive: false,
      env: (s) => ({
        WSL_INTEROP: undefined,
        WSL_DISTRO_NAME: undefined,
        SKYDECK_TEST_CONFIG_SYSTEM: undefined,
        SKYDECK_TEST_PYTHON3: join(s.root, 'no-python3'),
      }),
    });
    writeFileSync(m.places.configPath, JSON.stringify({ window }));
    return m;
  }

  test('no line about WSL or Windows, and none counted; no python3 is needed for a core limit', async (t) => {
    const m = macMachine(t, { keepAlive: 'wsl' });
    await startFakeServe(t, m, {});

    const r = await doctor(m, { system: 'mac' });

    noLine(r, /C: drive|Edge|WSL|wsl|interop|\/proc|as an app|Start menu/);
    lineOf(
      r,
      'ok',
      /^ok {7}keep-alive: a Mac needs none; while it sleeps, every session stands still until it wakes$/,
    );
    lineOf(
      r,
      'ok',
      /^ok {7}core dumps: a Mac writes none by default; the window's server needs no limit$/,
    );
  });

  test('the browser: there, not there, not a file; a problem names window.browser and the file', async (t) => {
    const m = macMachine(t);
    const browser = join(m.s.root, 'Chromium');
    const set = `set window.browser to a Chromium-family browser in ${m.places.configPath}`;
    const lineWith = async (path: string): Promise<string | undefined> => {
      writeFileSync(m.places.configPath, JSON.stringify({ window: { browser: path } }));
      const r = await doctor(m, { system: 'mac' });
      return r.lines.find((line) => /browser(:| )/.test(line) && !line.includes('profile'));
    };
    assert.equal(await lineWith(browser), `problem  Chromium was not found at ${browser}; ${set}`);
    writeFileSync(browser, '');
    assert.equal(await lineWith(browser), `ok       the window's browser: ${browser}`);
    assert.equal(
      await lineWith(m.s.root),
      `problem  window.browser ${m.s.root} is not a file; ${set}`,
    );
  });

  test('installed as an app: a line with the app’s path', async (t) => {
    const m = macMachine(t);
    const profile = join(m.places.stateDir, 'browser-profile');
    const app = installMacApp(m.platform.homeDir, profile, 47613);
    const r = await doctor(m, { system: 'mac' });
    assert.ok(
      r.lines.includes(`ok       skydeck is installed as an app: skydeck window opens it (${app})`),
      r.stdout,
    );
  });

  test('the browser’s profile folder: skydeck’s own, or window.profileDir', async (t) => {
    const own = macMachine(t);
    const line = (folder: string, whose: string): string =>
      `ok       the window's browser profile folder: ${folder} (${whose})`;
    assert.ok(
      (await doctor(own, { system: 'mac' })).lines.includes(
        line(join(own.places.stateDir, 'browser-profile'), "skydeck's own"),
      ),
    );
    const set = macMachine(t, { profileDir: '/some/folder' });
    assert.ok(
      (await doctor(set, { system: 'mac' })).lines.includes(
        line('/some/folder', 'window.profileDir'),
      ),
    );
  });

  test('the port: free, held by another program; when netstat fails info, without a Linux file', async (t) => {
    const m = macMachine(t);
    for (const [listening, kind, line] of [
      [false, 'ok', /^ok {7}port \d+ on 127\.0\.0\.1 is free for the window's server$/],
      [
        true,
        'problem',
        /^problem {2}something that is not this installation's window server listens on 127\.0\.0\.1:/,
      ],
      [
        null,
        'info',
        /^info {5}port \d+ on 127\.0\.0\.1: \/usr\/sbin\/netstat gave no answer, so what holds it is not known$/,
      ],
    ] as const) {
      const proc = { ...m.platform.proc, tcpListening: () => listening };
      lineOf(await doctor(m, { system: 'mac', proc }), kind, line);
    }
  });
});
