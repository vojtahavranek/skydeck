// `skydeck serve` as a process of its own (S2 5.2, 5.5; plan task 23, A19, A31, A32): through the
// launcher `bin/skydeck serve` as a child, with SKYDECK_TEST_PORT=0 and the first interop candidate
// in the sandbox. Its refusal under Claude Code, its core limit and the one its programs get back,
// what a page's data never leaves in its log, and its stop on SIGTERM.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

import { parentPidFromStat, procStartFromStat } from '../../../src/claude/procstat.ts';
import { sandboxLimits, startDelayOf, uncaughtLine } from '../../../src/cli/commands/serve.ts';
import { ensureSecret, pageProof } from '../../../src/window/auth.ts';
import { readServerJson } from '../../../src/window/runtime.ts';
import type { ServerJson } from '../../../src/window/runtime.ts';
import { procStartOf, sleep, stillRuns, until, within } from '../../helpers/keeper.ts';
import { killKeepersIn } from '../../helpers/kill.ts';
import { onMac } from '../../helpers/mac.ts';
import { freshNonce } from '../../helpers/pages.ts';
import { readRecords, waitForRecord } from '../../helpers/standin.ts';
import { connectTestPage, serverSandbox, startDone, WAIT_MS } from '../../helpers/window.ts';
import type { ServerSandbox } from '../../helpers/window.ts';

const READS_PROC = onMac('the test reads /proc itself');

const LAUNCHER = fileURLToPath(new URL('../../../bin/skydeck', import.meta.url));
const MARKER = 'marker-7f3a9c';

/** A line of /proc/<pid>/limits: "Max core file size" with its soft and hard value. */
function coreLimits(pid: number | 'self'): { soft: string; hard: string } {
  const line = readFileSync(`/proc/${pid}/limits`, 'utf8')
    .split('\n')
    .find((l) => l.startsWith('Max core file size'));
  assert.ok(line !== undefined);
  const [soft = '', hard = ''] = line.slice('Max core file size'.length).trim().split(/\s+/);
  return { soft, hard };
}

interface Serve {
  child: ChildProcess;
  exited: Promise<number | null>;
  stderr(): string;
  /** server.json once the server wrote it, checked to be the child's own process. */
  json: ServerJson;
}

/**
 * The sandbox for `bin/skydeck serve` children (serverSandbox's), and a starter. Call first: the
 * cleanup, registered before the sandbox's, ends every child's server (SIGTERM, only to a process
 * confirmed to be the child's), then the keepers it started and their programs.
 */
function serveSandbox(t: TestContext): {
  d: ServerSandbox;
  serve(options?: { foreground?: boolean; env?: Record<string, string | undefined> }): Serve;
  started(serve: Omit<Serve, 'json'>): Promise<Serve>;
} {
  const children: Omit<Serve, 'json'>[] = [];
  let sandboxed: ServerSandbox | null = null;
  t.after(async () => {
    // Every child's server is ended, also one whose start is not through (review 2): the node
    // process the launcher runs is found as the launcher's own child, identity-checked, and gets
    // SIGTERM (serve stops once its start is done); one that does not end gets SIGKILL, and so
    // does the launcher, the test's own child.
    for (const entry of children) {
      const { child } = entry;
      if (!alive(child)) continue;
      const deadline = performance.now() + WAIT_MS;
      let node = serveNode(child);
      while (node === null && alive(child) && performance.now() < deadline) {
        await sleep(50);
        node = serveNode(child);
      }
      if (node !== null) process.kill(node, 'SIGTERM');
      await Promise.race([entry.exited, sleep(15_000)]);
      if (alive(child)) {
        const left = serveNode(child);
        if (left !== null) process.kill(left, 'SIGKILL');
        child.kill('SIGKILL');
        await Promise.race([entry.exited, sleep(5_000)]);
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    if (sandboxed === null) return;
    killKeepersIn(sandboxed.s, sandboxed.box.runtimeDir);
    for (const record of readRecords(sandboxed.record)) {
      if (record.ev !== 'start') continue;
      const start = procStartOf(record.pid);
      if (start !== null)
        await until(() => !stillRuns(record.pid, start), 'a program ended', WAIT_MS);
    }
  });
  const d = serverSandbox(t);
  sandboxed = d;
  d.s.link('dirname', 'readlink', 'mktemp', 'cat', 'rm', 'date');
  const tmp = join(d.s.root, 'tmp');
  mkdirSync(tmp);
  const log = join(d.s.skydeckHome, 'state', 'server.log');
  const serve = (
    options: { foreground?: boolean; env?: Record<string, string | undefined> } = {},
  ) => {
    const foreground = options.foreground ?? true;
    const env = d.s.env({
      STANDIN_RECORD: d.record,
      SKYDECK_NODE: process.execPath,
      SKYDECK_TEST_PORT: '0',
      SKYDECK_TEST_LOGIN_SHELL: d.platform.env.SKYDECK_TEST_LOGIN_SHELL,
      SKYDECK_TEST_INTEROP_FIRST: d.interopFirst,
      TMPDIR: tmp,
      ...options.env,
    });
    mkdirSync(join(d.s.skydeckHome, 'state'), { recursive: true });
    // As skydeck window starts it (S2 5.2): without --foreground its output goes to server.log.
    const out = foreground ? 'pipe' : openSync(log, 'a', 0o600);
    const child = spawn(LAUNCHER, foreground ? ['serve', '--foreground'] : ['serve'], {
      cwd: '/',
      env,
      stdio: ['ignore', out, out],
    });
    if (typeof out === 'number') closeSync(out);
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    const entry = { child, exited, stderr: () => stderr };
    children.push(entry);
    return entry as Serve;
  };
  /**
   * The child's server once its start is done: its server.json, then the line it logs last in its
   * start (server.json is written before server.sock answers and the keepers are found, so that
   * a server that is starting can be found: ruled, server-findable; pages get 503 until then).
   */
  const started = async (entry: Omit<Serve, 'json'>): Promise<Serve> => {
    let json: ServerJson | null = null;
    await until(
      () => {
        if (entry.child.exitCode !== null) {
          assert.fail(`serve exited ${entry.child.exitCode}: ${entry.stderr()}`);
        }
        json = ownServer(d, entry.child);
        if (json === null) return false;
        return (
          startDone(entry.stderr(), json.serverId) ||
          (existsSync(log) && startDone(readFileSync(log, 'utf8'), json.serverId))
        );
      },
      'server.json of the child, and its start done',
      WAIT_MS,
    );
    return { ...entry, json: json as unknown as ServerJson };
  };
  return { d, serve, started };
}

function alive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/**
 * The node process of a `bin/skydeck serve` child: the launcher's own child (its parent pid is
 * the child's, read again from its stat line) whose command line runs bootstrap.mjs serve. null
 * while there is none (the launcher's python3 has not exec'd node yet) — never another process.
 */
function serveNode(child: ChildProcess): number | null {
  const pid = child.pid;
  if (pid === undefined) return null;
  let text: string;
  try {
    text = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8');
  } catch {
    return null;
  }
  for (const word of text.split(/\s+/)) {
    if (!/^[1-9][0-9]*$/.test(word)) continue;
    const sub = Number(word);
    try {
      const stat = readFileSync(`/proc/${sub}/stat`, 'utf8');
      const args = readFileSync(`/proc/${sub}/cmdline`, 'utf8').split('\0');
      if (
        parentPidFromStat(stat) === pid &&
        args.some((arg) => arg.endsWith('bootstrap.mjs')) &&
        args.includes('serve')
      ) {
        return sub;
      }
    } catch {
      // gone meanwhile
    }
  }
  return null;
}

/**
 * server.json when it names the child's server: alive with its process start, and a child of the
 * launcher the test started (node runs in the launcher's subshell). Never anything else.
 */
function ownServer(d: ServerSandbox, child: ChildProcess): ServerJson | null {
  const json = readServerJson(d.platform.files, d.files.serverJson);
  if (json === null || child.pid === undefined) return null;
  let stat: string;
  try {
    stat = readFileSync(`/proc/${json.pid}/stat`, 'utf8');
  } catch {
    return null;
  }
  const ok =
    json.pid > 1 &&
    json.pid !== process.pid &&
    procStartFromStat(stat) === json.procStart &&
    parentPidFromStat(stat) === child.pid;
  return ok ? json : null;
}

describe('skydeck serve (S2 5.2)', () => {
  test('CLAUDECODE set → exit 13 and the line, nothing started', (t) => {
    const { d } = serveSandbox(t);
    const tmp = join(d.s.root, 'tmp-13');
    mkdirSync(tmp);
    const result = spawnSync(LAUNCHER, ['serve', '--foreground'], {
      cwd: '/',
      encoding: 'utf8',
      env: d.s.env({
        CLAUDECODE: '1',
        SKYDECK_NODE: process.execPath,
        SKYDECK_TEST_PORT: '0',
        SKYDECK_TEST_LOGIN_SHELL: d.platform.env.SKYDECK_TEST_LOGIN_SHELL,
        SKYDECK_TEST_INTEROP_FIRST: d.interopFirst,
        TMPDIR: tmp,
      }),
    });
    assert.equal(result.status, 13, result.stderr);
    assert.deepEqual(
      result.stderr.split('\n').filter((line) => line !== ''),
      [
        "skydeck: the window's server is not started from inside a Claude Code session: every session in the window would inherit that session's environment; run skydeck window in a terminal of your own",
      ],
    );
    assert.equal(existsSync(d.files.serverJson), false);
    assert.equal(d.deck.store.getKv('window_server'), null);
  });

  test(
    "the server's soft core limit is 1 byte with the old hard limit; a keeper's program gets the soft limit back",
    { skip: READS_PROC },
    async (t) => {
      const { d, serve, started } = serveSandbox(t);
      const own = coreLimits('self');
      const server = await started(serve());
      assert.deepEqual(coreLimits(server.json.pid), { soft: '1', hard: own.hard });

      const dir = join(d.s.home, 'fresh');
      mkdirSync(dir);
      const page = await connectTestPage(t, d, server.json);
      const result = await page.act({
        kind: 'new',
        dir,
        label: '',
        group: '',
        flags: '',
        cols: 80,
        rows: 24,
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      const start = await waitForRecord(d.record, (record) => record.ev === 'start', WAIT_MS);
      assert.ok(start.ev === 'start');
      assert.equal(start.coreSoft, own.soft);
    },
  );

  test(
    'a malformed hello, start and input carrying a marker leave it in no line of server.log',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve, started } = serveSandbox(t);
      const server = await started(serve({ foreground: false }));
      const origin = `http://127.0.0.1:${server.json.port}`;
      const secret = ensureSecret(d.deck.store, d.platform.randomBytes);

      /** A connection that has the challenge; `hello` true: proven, too (start not sent). */
      const connect = async (hello: boolean) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.json.port}/ws`, { origin });
        t.after(() => {
          ws.terminate();
        });
        ws.on('error', () => {});
        const messages: string[] = [];
        ws.on('message', (data) => {
          messages.push((data as Buffer).toString('utf8'));
        });
        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        await until(() => messages.length > 0, 'the challenge', WAIT_MS);
        const sN = (JSON.parse(messages[0] ?? '{}') as { nonce: string }).nonce;
        if (hello) {
          const cN = freshNonce();
          ws.send(
            JSON.stringify({
              t: 'hello',
              protocol: 1,
              mode: 'key',
              nonce: cN,
              proof: pageProof(secret, 'key', sN, cN, origin),
            }),
          );
          await until(() => messages.length > 1, 'the welcome', WAIT_MS);
        }
        return { ws, closed };
      };

      const one = await connect(false);
      one.ws.send(`{"t":"hello","protocol":1,"mode":"key","nonce":"${MARKER}","proof":"${MARKER}`);
      await within(one.closed, 'the first connection closed', WAIT_MS);
      const two = await connect(true);
      two.ws.send(
        JSON.stringify({
          t: 'start',
          assetVersion: MARKER,
          windowId: MARKER,
          focused: true,
          theme: { fg: MARKER, bg: MARKER },
        }),
      );
      await within(two.closed, 'the second connection closed', WAIT_MS);
      const page = await connectTestPage(t, d, server.json);
      page.sendRaw(JSON.stringify({ t: 'input', term: MARKER, data: MARKER }));
      await within(page.closed, 'the page closed', WAIT_MS);

      const log = readFileSync(join(d.s.skydeckHome, 'state', 'server.log'), 'utf8');
      assert.ok(log.includes('hello refused'), log);
      assert.equal(log.includes(MARKER), false, log);
    },
  );

  test(
    'SIGTERM: every page gets bye, then exit 0 after S2 5.5',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve, started } = serveSandbox(t);
      const server = await started(serve());
      const page = await connectTestPage(t, d, server.json);
      assert.ok(ownServer(d, server.child) !== null, 'still the child’s own server');
      process.kill(server.json.pid, 'SIGTERM');
      const bye = await page.next('bye', 'the bye', WAIT_MS);
      assert.match(bye.reason, /stopped/);
      assert.equal(await within(server.exited, 'serve to exit', WAIT_MS), 0, server.stderr());
      for (const path of [d.files.serverJson, d.files.serverPid, d.files.serverSock]) {
        assert.equal(existsSync(path), false, `${path} is gone`);
      }
      assert.equal(d.deck.store.getKv('window_server'), null);
    },
  );
  test('an error nobody caught: one log line with its name and frames only, exit 1, its files left as a crash leaves them', async (t) => {
    const { d, serve } = serveSandbox(t);
    // A module loaded into the server's node (and only there) that throws once the server runs.
    const preload = join(d.s.root, 'preload-uncaught.mjs');
    writeFileSync(
      preload,
      [
        "import { existsSync } from 'node:fs';",
        "if (process.argv.includes('serve')) {",
        '  const timer = setInterval(() => {',
        `    if (!existsSync(${JSON.stringify(d.files.serverJson)})) return;`,
        '    clearInterval(timer);',
        `    throw new Error(${JSON.stringify(`typed ${MARKER}\n    at pasted ${MARKER} (trace.js:1:2)\nend`)});`,
        '  }, 50);',
        '}',
        '',
      ].join('\n'),
    );
    const entry = serve({ env: { NODE_OPTIONS: `--import=${preload}` } });
    assert.equal(await within(entry.exited, 'serve to exit', WAIT_MS), 1, entry.stderr());
    const lines = entry
      .stderr()
      .split('\n')
      .filter((line) => line.includes('uncaught error'));
    assert.equal(lines.length, 1, entry.stderr());
    assert.match(lines[0] ?? '', /server: uncaught error: Error at /);
    assert.equal(entry.stderr().includes(MARKER), false, entry.stderr());
    assert.equal(existsSync(d.files.serverJson), true, 'server.json is left');
    assert.notEqual(d.deck.store.getKv('window_server'), null, 'the lock is left');
  });

  test(
    'SIGTERM while the server starts: the start is finished, then the stop; exit 0, nothing left',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve } = serveSandbox(t);
      // The server's python3 check (on its PATH) takes 3 s: the signal comes in the middle, after
      // server.json is written (it comes before server.sock answers; ruled, server-findable).
      const python = join(d.s.bin, 'python3');
      unlinkSync(python);
      writeFileSync(python, '#!/bin/sh\nsleep 3\nexec /usr/bin/python3 "$@"\n', { mode: 0o755 });
      const entry = serve();
      await until(() => existsSync(d.files.serverJson), 'server.json written', WAIT_MS);
      assert.doesNotMatch(entry.stderr(), /listening on/, 'still starting');
      const node = serveNode(entry.child);
      assert.ok(node !== null, "the child's node process");
      process.kill(node, 'SIGTERM');
      assert.equal(await within(entry.exited, 'serve to exit', WAIT_MS), 0, entry.stderr());
      assert.match(entry.stderr(), /listening on/, 'the start was finished first');
      for (const path of [d.files.serverJson, d.files.serverPid, d.files.serverSock]) {
        assert.equal(existsSync(path), false, `${path} is gone`);
      }
      assert.equal(d.deck.store.getKv('window_server'), null);
    },
  );

  test(
    'SIGTERM while the server holds only its lock (the start seam, ruled, server-findable): the start is finished, then the stop; exit 0, nothing left',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve } = serveSandbox(t);
      const entry = serve({ env: { SKYDECK_TEST_SERVE_START_DELAY_MS: '3000' } });
      await until(() => d.deck.store.getKv('window_server') !== null, 'the lock taken', WAIT_MS);
      assert.equal(existsSync(d.files.serverJson), false, 'not recorded yet');
      const node = serveNode(entry.child);
      assert.ok(node !== null, "the child's node process");
      process.kill(node, 'SIGTERM');
      assert.equal(await within(entry.exited, 'serve to exit', WAIT_MS), 0, entry.stderr());
      assert.match(entry.stderr(), /listening on/, 'the start was finished first');
      for (const path of [d.files.serverJson, d.files.serverPid, d.files.serverSock]) {
        assert.equal(existsSync(path), false, `${path} is gone`);
      }
      assert.equal(d.deck.store.getKv('window_server'), null);
    },
  );

  test('SIGINT stops it as SIGTERM does', { skip: READS_PROC }, async (t) => {
    const { d, serve, started } = serveSandbox(t);
    const server = await started(serve());
    assert.ok(ownServer(d, server.child) !== null);
    process.kill(server.json.pid, 'SIGINT');
    assert.equal(await within(server.exited, 'serve to exit', WAIT_MS), 0, server.stderr());
    assert.equal(existsSync(d.files.serverJson), false);
    assert.equal(d.deck.store.getKv('window_server'), null);
  });
});

describe('a marked test sandbox ends its server by itself (ruled, task 25, review 2; A31)', () => {
  test(
    'after SKYDECK_TEST_SERVE_MAX_SECONDS: the orderly stop, exit 0, nothing left',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve, started } = serveSandbox(t);
      const startedAt = performance.now();
      const server = await started(serve({ env: { SKYDECK_TEST_SERVE_MAX_SECONDS: '3' } }));

      assert.equal(await within(server.exited, 'serve to exit', WAIT_MS), 0, server.stderr());
      assert.ok(performance.now() - startedAt >= 2500, 'not before its time');
      assert.match(server.stderr(), /server: stopping: the test sandbox's 3 s are over/);
      for (const path of [d.files.serverJson, d.files.serverPid, d.files.serverSock]) {
        assert.equal(existsSync(path), false, `${path} is gone`);
      }
      assert.equal(d.deck.store.getKv('window_server'), null);
    },
  );

  for (const slow of [false, true]) {
    test(
      `once its SKYDECK_HOME is gone: the orderly stop within a tick or two${slow ? ' — also when its start goes on for 3 s after server.json (the home moved only once the start is done)' : ''}`,
      { skip: READS_PROC },
      async (t) => {
        const { d, serve, started } = serveSandbox(t);
        if (slow) {
          // The python3 check comes after server.json (ruled, server-findable): a home moved as soon as
          // server.json is there would vanish under the rest of the start.
          const python = join(d.s.bin, 'python3');
          unlinkSync(python);
          writeFileSync(python, '#!/bin/sh\nsleep 3\nexec /usr/bin/python3 "$@"\n', {
            mode: 0o755,
          });
        }
        const server = await started(serve());
        const moved = `${d.s.skydeckHome}.moved`;
        renameSync(d.s.skydeckHome, moved);
        let code: number | null;
        try {
          code = await within(server.exited, 'serve to exit', WAIT_MS);
        } finally {
          renameSync(moved, d.s.skydeckHome); // the sandbox's own cleanup looks there
        }
        assert.match(server.stderr(), /server: stopping: the test sandbox is gone/);
        assert.match(server.stderr(), /server: stopped/, 'the orderly stop of S2 5.5, not an exit');
        assert.equal(code, 0, server.stderr());
      },
    );
  }

  test('sandboxLimits: only in a marked sandbox; 600 s by default; a value that is not whole seconds gives the default and says so', () => {
    assert.equal(sandboxLimits({ SKYDECK_HOME: '/s/home' }), null);
    assert.equal(
      sandboxLimits({ SKYDECK_TEST_NO_WINDOWS: '0', SKYDECK_TEST_SERVE_MAX_SECONDS: '2' }),
      null,
    );
    assert.deepEqual(sandboxLimits({ SKYDECK_TEST_NO_WINDOWS: '1', SKYDECK_HOME: '/s/home' }), {
      maxMs: 600_000,
      home: '/s/home',
      invalid: false,
    });
    assert.deepEqual(
      sandboxLimits({ SKYDECK_TEST_NO_WINDOWS: '1', SKYDECK_TEST_SERVE_MAX_SECONDS: '2' }),
      { maxMs: 2000, home: null, invalid: false },
    );
    for (const bad of ['', '0', '-1', '1.5', 'x', '2147484', '01']) {
      assert.deepEqual(
        sandboxLimits({
          SKYDECK_TEST_NO_WINDOWS: '1',
          SKYDECK_TEST_SERVE_MAX_SECONDS: bad,
          SKYDECK_HOME: 'relative',
        }),
        { maxMs: 600_000, home: null, invalid: true },
        bad,
      );
    }
  });
});

describe('the start seam SKYDECK_TEST_SERVE_START_DELAY_MS (A31; ruled, server-findable)', () => {
  test(
    'in a marked sandbox: the lock held, server.json and server.sock not there for the delay; then the server as always',
    { skip: READS_PROC },
    async (t) => {
      const { d, serve, started } = serveSandbox(t);
      const begun = performance.now();
      const entry = serve({ env: { SKYDECK_TEST_SERVE_START_DELAY_MS: '2000' } });
      await until(() => d.deck.store.getKv('window_server') !== null, 'the lock taken', WAIT_MS);
      assert.equal(existsSync(d.files.serverJson), false);
      assert.equal(existsSync(d.files.serverPid), false);
      assert.equal(existsSync(d.files.serverSock), false);
      const server = await started(entry);
      assert.ok(performance.now() - begun >= 2000, `${performance.now() - begun} ms`);
      assert.ok(ownServer(d, server.child) !== null);
    },
  );

  test(
    'a value that is not a whole number of ms: no delay, and one line says so',
    { skip: READS_PROC },
    async (t) => {
      const { serve, started } = serveSandbox(t);
      const server = await started(serve({ env: { SKYDECK_TEST_SERVE_START_DELAY_MS: '2s' } }));
      assert.match(
        server.stderr(),
        /server: SKYDECK_TEST_SERVE_START_DELAY_MS is not a whole number of milliseconds up to 60000; the start is not delayed/,
      );
    },
  );

  test('startDelayOf: only in a marked sandbox; 0 when unset; a value that is not whole ms is 0 and invalid', () => {
    assert.deepEqual(startDelayOf({ SKYDECK_TEST_SERVE_START_DELAY_MS: '500' }), {
      ms: 0,
      invalid: false,
    });
    assert.deepEqual(
      startDelayOf({ SKYDECK_TEST_NO_WINDOWS: '0', SKYDECK_TEST_SERVE_START_DELAY_MS: '500' }),
      { ms: 0, invalid: false },
    );
    assert.deepEqual(startDelayOf({ SKYDECK_TEST_NO_WINDOWS: '1' }), { ms: 0, invalid: false });
    for (const [text, ms] of [
      ['0', 0],
      ['2500', 2500],
      ['60000', 60_000],
    ] as const) {
      assert.deepEqual(
        startDelayOf({ SKYDECK_TEST_NO_WINDOWS: '1', SKYDECK_TEST_SERVE_START_DELAY_MS: text }),
        { ms, invalid: false },
        text,
      );
    }
    for (const bad of ['', '-1', '1.5', 'x', '60001', '2147483647', '01', ' 5']) {
      assert.deepEqual(
        startDelayOf({ SKYDECK_TEST_NO_WINDOWS: '1', SKYDECK_TEST_SERVE_START_DELAY_MS: bad }),
        { ms: 0, invalid: true },
        JSON.stringify(bad),
      );
    }
  });
});

describe('uncaughtLine (S2 5.2)', () => {
  test("an error's name and stack frames, never its message, also one of several lines", () => {
    const error = new SyntaxError(
      `Unexpected token in JSON\n  "${MARKER}"\n    at ${MARKER} (pasted.js:1:2)\nat position 3`,
    );
    const line = uncaughtLine(error);
    assert.match(line, /^SyntaxError/);
    assert.match(line, / at /, 'the frames');
    assert.equal(line.includes(MARKER), false, line);
    assert.equal(line.includes('position 3'), false, line);
  });

  test("Node.js's own JSON.parse message, which quotes its input, leaves none of it in the line", () => {
    let line = '';
    try {
      JSON.parse(`\n    at ${MARKER} (pasted.js:1:2)\n{`);
    } catch (error) {
      line = uncaughtLine(error);
    }
    assert.match(line, /^SyntaxError at JSON\.parse/, line);
    assert.equal(line.includes(MARKER), false, line);
  });

  test("a stack that does not begin with the error's header gives no frame", () => {
    const error = new Error('m');
    error.stack = `something else\n    at ${MARKER} (x.js:1:1)`;
    assert.equal(uncaughtLine(error), 'Error');
  });

  test('a Node.js error with its code in the header keeps its frames', () => {
    const error = Object.assign(new TypeError('bad'), { code: 'ERR_X' });
    error.stack = 'TypeError [ERR_X]: bad\n    at f (a.js:1:1)';
    assert.equal(uncaughtLine(error), 'TypeError (ERR_X) at f (a.js:1:1)');
  });

  test('something thrown that is not an Error', () => {
    assert.equal(uncaughtLine(`${MARKER}`), 'a value that is not an Error (string)');
  });
});
