// `skydeck window` (S2 5.1, 5.3, 8.2.2, 14; plan task 25). The command runs in the test process
// on a real test platform (A36); the server it starts is a real `bin/skydeck serve` of the
// repository (SKYDECK_TEST_PORT=0, the first interop candidate in the sandbox, A31, A32), and
// `window.edge` is the fake Edge of test/fixtures/fake-edge, which records its arguments and, when
// told, plays the page Edge would open (the handshake in mode launch, once or twice). Hung servers
// and servers of another checkout are the fake `serve` of test/fixtures/fake-serve, started by the
// test itself. No Windows program is ever started: the platform's processes refuse them (A32), and
// every start goes through a recorder.
//
// Cleanup, registered before the sandbox's (t.after is first in, first out): every fake Edge is
// killed through the handle the command's platform got for it; every server is stopped as
// `--stop` stops it, with signals only to the node process of a launcher this test's platform
// started; then the keepers (killKeepersIn, A34) and every program they started.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parentPidFromStat } from '../../../src/claude/procstat.ts';
import { differenceLine } from '../../../src/cli/env-diff.ts';
import { realPlatform } from '../../../src/platform/real.ts';
import type {
  Detached,
  Files,
  Net,
  Platform,
  Proc,
  Processes,
} from '../../../src/platform/types.ts';
import { controlClient } from '../../../src/window/client.ts';
import type { ControlClient } from '../../../src/window/client.ts';
import { edgeAppId } from '../../../src/window/edge-app.ts';
import { stopServer } from '../../../src/window/lifecycle.ts';
import { pidLineState } from '../../../src/window/pidline.ts';
import { listKeeperLines, readServerJson } from '../../../src/window/runtime.ts';
import type { ServerJson } from '../../../src/window/runtime.ts';
import { launchAddress } from '../../fixtures/fake-edge/address.ts';
import { outcomeOf, present } from '../../fixtures/fake-edge/page.ts';
import type { Presented } from '../../fixtures/fake-edge/page.ts';
import { run as runSkydeck } from '../../helpers/install.ts';
import { procStartOf, sleep, stillRuns, until } from '../../helpers/keeper.ts';
import { killKeepersIn } from '../../helpers/kill.ts';
import { installMacApp } from '../../helpers/mac-app.ts';
import { onMac } from '../../helpers/mac.ts';
import { readRecords } from '../../helpers/standin.ts';
import { connectTestPage, serverSandbox, untilStartDone, WAIT_MS } from '../../helpers/window.ts';
import type { ServerSandbox } from '../../helpers/window.ts';

const READS_PROC = onMac('the test reads /proc itself');

const FAKE_EDGE = fileURLToPath(new URL('../../fixtures/fake-edge/msedge', import.meta.url));
const FAKE_SERVE = fileURLToPath(new URL('../../fixtures/fake-serve/bin/skydeck', import.meta.url));
/** The fixture app root whose bin/skydeck is the fake `serve` (task 22). */
const FAKE_ROOT = realpathSync(
  fileURLToPath(new URL('../../fixtures/fake-serve', import.meta.url)),
);
const REPOSITORY = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
/** window.profileDir of every test: nothing is derived from a Windows folder. */
const PROFILE = 'C:\\Users\\me\\AppData\\Local\\skydeck\\edge-profile';
/** The waits of `skydeck window` a test can set (A31): SKYDECK_TEST_WINDOW_TIMES. */
interface WindowTimes {
  pingMs?: number;
  startMs?: number;
  stopMs?: number;
  killMs?: number;
  pageMs?: number;
  reuseMs?: number;
  launchingMs?: number;
  reconnectMs?: number;
}
/**
 * The waits the tests give the command: a real server's start on a loaded machine; a page wait
 * that a passing case never waits out; a second-use wait shorter than the design's 2 s.
 */
const TIMES: WindowTimes = { startMs: 30_000, pageMs: 20_000, reuseMs: 1000, reconnectMs: 2000 };

/** `times` as SKYDECK_TEST_WINDOW_TIMES says it: `name=ms` pairs, separated by commas. */
function timesText(times: WindowTimes): string {
  return Object.entries(times)
    .map(([name, ms]) => `${name}=${String(ms)}`)
    .join(',');
}

// ---------------------------------------------------------------------------------------------
// The harness

interface StartedProgram {
  command: string;
  args: readonly string[];
  child: Detached;
  exited: boolean;
}

interface Request {
  method: string;
  path: string;
  body: unknown;
  answer: { status: number; body: unknown } | null;
  /** When it was sent (performance.now()). */
  atMs: number;
  /** The wait the command gave it (the harness's own recorder). */
  timeoutMs?: number;
  /** When it was answered or failed (performance.now(); the harness's own recorder). */
  settledMs?: number;
}

interface EdgeRun {
  run: string;
  argv: string[];
  cwd: string;
  wslInterop: string | null;
}

interface Presentation {
  run: string;
  presented: number;
  outcome: string;
}

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  /** The control requests of this run. */
  requests: Request[];
  /** How long it took, in ms, and when it started (performance.now()). */
  ms: number;
  startedAt: number;
}

interface RunOptions {
  /** Over the command's environment; an entry set to undefined removes one. */
  env?: Record<string, string | undefined>;
  times?: WindowTimes;
  /** The checkout the command runs from (default: this repository). */
  appRoot?: string;
  /** Changes the command's /proc (to make a process one that cannot be judged). */
  proc?: (proc: Proc) => Proc;
  /** Changes the command's net (on top of the recorder). */
  net?: (net: Net) => Net;
  /** The command's working directory (default: `project`). */
  cwd?: string;
  /** Which system the command runs on (the server started is a child on the real one). */
  system?: Platform['system'];
  /** Stands in for a Mac's `/usr/bin/open`, which a test never starts. */
  open?: (app: string) => void;
}

interface Harness {
  d: ServerSandbox;
  /** The working directory of every command: where the server's environment comes from. */
  project: string;
  /** What the commands' platforms started through processes.startDetached, in order. */
  started: StartedProgram[];
  /** Every control request the commands made, with its answer. */
  requests: Request[];
  /** Every signal the commands sent, and when (performance.now()). */
  signals: { pid: number; signal: string; atMs: number }[];
  /** Every path under /mnt/ the commands asked their files for (A32: there must be none). */
  mntAsked: string[];
  /** Every program the commands ran through their platform's runner (issue #235: no shell). */
  runs: { command: string; args: readonly string[] }[];
  run(args: string[], options?: RunOptions): Promise<Result>;
  /** Another skydeck command (`doctor`, `uninstall`) as run() runs `window`: argv in full. */
  exec(argv: string[], options?: RunOptions): Promise<Result>;
  edgeRuns(): EdgeRun[];
  presentations(): Presentation[];
  /** The server server.json names, and a client of server.sock. */
  server(): ServerJson | null;
  /**
   * server.json once the server answering on server.sock has written it and its start is done
   * (untilStartDone: server.json comes before server.sock answers and pages are served only once
   * the start is done; ruled, server-findable). For a REAL server only: it waits for the start's
   * "listening on" line in server.log, which the fake serve never writes — a test of a fake serve
   * waits for it with fakeServe() instead.
   */
  running(): Promise<ServerJson>;
  client(): ControlClient;
  /** A fake serve started by the test itself, with `env` over the sandbox's; once it is ready. */
  fakeServe(env: Record<string, string>): Promise<ChildProcess>;
  /** The control requests on `path` (`POST /token`, …). */
  asked(method: string, path: string): Request[];
  /** `sleep 60`, a process of the test's own: its pid and process start. */
  liveProcess(): Promise<{ pid: number; procStart: number; child: ChildProcess }>;
  /** A child the test started: killed when the test ends; its pid may be signalled. */
  own(child: ChildProcess): void;
}

function isServe(program: StartedProgram): boolean {
  return program.args.length === 1 && program.args[0] === 'serve';
}

/**
 * The node process a launcher this test started runs `serve` in (the launcher's own child whose
 * command line runs bootstrap.mjs serve); null while there is none. Never another process.
 */
function serveNodeOf(launcher: number): number | null {
  let text: string;
  try {
    text = readFileSync(`/proc/${launcher}/task/${launcher}/children`, 'utf8');
  } catch {
    return null;
  }
  for (const word of text.split(/\s+/)) {
    if (!/^[1-9][0-9]*$/.test(word)) continue;
    const pid = Number(word);
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (
        parentPidFromStat(stat) === launcher &&
        args.some((arg) => arg.endsWith('bootstrap.mjs')) &&
        args.includes('serve')
      ) {
        return pid;
      }
    } catch {
      // gone meanwhile
    }
  }
  return null;
}

/** What a harness answers beyond the real server. */
interface HarnessOptions {
  /**
   * Issue #235: the commands' `POST /env-digest` reaches the real server. Without it the harness's
   * net answers it itself with 404 `route: unknown`, as a server before the route does, so that a
   * run that meets a server another run started with other variables says nothing about them.
   */
  envDigest?: boolean;
}

/**
 * Call first in a test. A server sandbox (serverSandbox: keepers run the stand-in, keep-alive off)
 * whose config.json names the fake Edge and a fixed profile folder, and a runner of the command.
 */
function windowHarness(
  t: TestContext,
  window: Record<string, unknown> = {},
  harnessOptions: HarnessOptions = {},
): Harness {
  const started: StartedProgram[] = [];
  const owned: ChildProcess[] = [];
  let sandboxed: ServerSandbox | null = null;
  const real = realPlatform({ refuseWindows: true });

  /** A pid this test holds: a child it started, or what its commands' platforms started. */
  const allowed = (pid: number): boolean =>
    owned.some(
      (child) => child.pid === pid && child.exitCode === null && child.signalCode === null,
    ) ||
    started.some(
      (program) =>
        !program.exited && (program.child.pid === pid || serveNodeOf(program.child.pid) === pid),
    );

  t.after(async () => {
    for (const child of owned) child.kill('SIGKILL'); // nothing once it has exited
    for (const program of started) {
      if (!program.exited && !isServe(program)) real.processes.signal(program.child.pid, 'SIGKILL');
    }
    const d = sandboxed;
    if (d === null) return;
    const launchers = started.filter(isServe);
    if (launchers.some((program) => !program.exited)) {
      const processes: Processes = {
        startDetached: () => Promise.reject(new Error('the cleanup starts nothing')),
        signal: (pid, signal) => (allowed(pid) ? real.processes.signal(pid, signal) : false),
      };
      try {
        await stopServer(
          { ...d.deck, platform: { ...d.deck.platform, processes } },
          {
            stopMs: 15_000,
          },
        );
      } catch {
        // The fallback below ends what is left.
      }
    }
    for (const program of launchers) {
      if (program.exited) continue;
      await Promise.race([program.child.exited, sleep(15_000)]);
      if (program.exited) continue;
      const node = serveNodeOf(program.child.pid);
      if (node !== null) real.processes.signal(node, 'SIGKILL');
      real.processes.signal(program.child.pid, 'SIGKILL');
      await Promise.race([program.child.exited, sleep(5000)]);
    }
    killKeepersIn(d.s, d.box.runtimeDir);
    for (const record of readRecords(d.record)) {
      if (record.ev !== 'start') continue;
      const start = procStartOf(record.pid);
      if (start !== null) {
        await until(() => !stillRuns(record.pid, start), `program ${record.pid} ended`, WAIT_MS);
      }
    }
  });

  const d = serverSandbox(t, { window: { edge: FAKE_EDGE, profileDir: PROFILE, ...window } });
  sandboxed = d;
  d.s.link('mktemp'); // the launcher's handoff file
  const project = join(d.s.root, 'project');
  mkdirSync(project);
  const tmp = join(d.s.root, 'tmp');
  mkdirSync(tmp);
  const edgeRecord = join(d.s.root, 'records', 'edge.jsonl');
  const requests: Request[] = [];
  const signals: Harness['signals'] = [];
  const mntAsked: string[] = [];
  const runs: Harness['runs'] = [];
  const runner: Platform['runner'] = {
    run(command, args, runOptions) {
      runs.push({ command, args });
      return d.platform.runner.run(command, args, runOptions);
    },
    runInteractive(command, args, runOptions) {
      runs.push({ command, args });
      return d.platform.runner.runInteractive(command, args, runOptions);
    },
  };
  // The commands' files record every path under /mnt/ they are asked for (and read nothing there).
  const baseFiles = d.platform.files as unknown as Record<string, (...args: unknown[]) => unknown>;
  const files = Object.fromEntries(
    Object.entries(baseFiles).map(([name, method]) => [
      name,
      (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'string' && (arg === '/mnt' || arg.startsWith('/mnt/'))) {
            mntAsked.push(`${name} ${arg}`);
            throw Object.assign(new Error(`the test reached ${arg}`), { code: 'EACCES' });
          }
        }
        return method(...args);
      },
    ]),
  ) as unknown as Files;

  const processes: Processes = {
    async startDetached(command, args, options) {
      const child = await d.platform.processes.startDetached(command, args, options);
      const program: StartedProgram = { command, args, child, exited: false };
      started.push(program);
      void child.exited.then(() => {
        program.exited = true;
      });
      return child;
    },
    signal(pid, signal) {
      signals.push({ pid, signal, atMs: performance.now() });
      if (!allowed(pid)) {
        throw new Error(`this test signals only its own processes, not ${pid}`);
      }
      return real.processes.signal(pid, signal);
    },
  };
  const net: Net = {
    ...d.platform.net,
    async requestUnix(path, request) {
      const entry: Request = {
        method: request.method,
        path: request.path,
        body: request.body,
        answer: null,
        atMs: performance.now(),
        timeoutMs: request.timeoutMs,
      };
      requests.push(entry);
      try {
        const answer =
          request.path === '/env-digest' && harnessOptions.envDigest !== true
            ? { status: 404, body: { error: 'route: unknown' } }
            : await d.platform.net.requestUnix(path, request);
        entry.answer = answer;
        return answer;
      } finally {
        entry.settledMs = performance.now();
      }
    },
  };
  const baseEnv: Record<string, string | undefined> = {
    ...d.platform.env,
    SKYDECK_NODE: process.execPath,
    SKYDECK_TEST_PORT: '0',
    SKYDECK_TEST_INTEROP_FIRST: d.interopFirst,
    TMPDIR: tmp,
    FAKE_EDGE_RECORD: edgeRecord,
  };

  const readJsonLines = <T>(): T[] => {
    try {
      return readFileSync(edgeRecord, 'utf8')
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line) as T);
    } catch {
      return [];
    }
  };

  const h: Harness = {
    d,
    project,
    started,
    requests,
    signals,
    mntAsked,
    runs,
    run: (args, options) => h.exec(['window', ...args], options),
    async exec(argv, options = {}) {
      const times = timesText({ ...TIMES, ...options.times });
      const env = Object.fromEntries(
        Object.entries({ ...baseEnv, SKYDECK_TEST_WINDOW_TIMES: times, ...options.env }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      const platform: Platform = {
        ...d.platform,
        env,
        cwd: options.cwd ?? project,
        files,
        processes: {
          ...processes,
          async startDetached(command, args, given) {
            if (command !== '/usr/bin/open' || options.open === undefined) {
              return processes.startDetached(command, args, given);
            }
            options.open(args.join(' '));
            return { pid: process.pid, exited: Promise.resolve({ code: 0, signal: null }) };
          },
        },
        runner,
        net: options.net?.(net) ?? net,
        appRoot: options.appRoot ?? d.platform.appRoot,
        proc: options.proc?.(d.platform.proc) ?? d.platform.proc,
        ...(options.system === undefined ? {} : { system: options.system }),
      };
      const before = requests.length;
      const startedAt = performance.now();
      const r = await runSkydeck(platform, argv);
      return {
        code: r.code,
        stdout: r.stdout,
        stderr: r.stderr,
        requests: requests.slice(before),
        ms: performance.now() - startedAt,
        startedAt,
      };
    },
    edgeRuns: () =>
      readJsonLines<EdgeRun & { presented?: number }>().filter((e) => e.argv !== undefined),
    presentations: () =>
      readJsonLines<Presentation>().filter((entry) => entry.presented !== undefined),
    server() {
      return readServerJson(d.platform.files, d.files.serverJson);
    },
    client: () => controlClient(d.platform.net, d.files.serverSock),
    async running() {
      const deadline = performance.now() + WAIT_MS;
      for (;;) {
        const json = h.server();
        const ping = await h
          .client()
          .ping(1000)
          .catch(() => null);
        if (json !== null && typeof ping === 'object' && ping?.pid === json.pid) {
          await untilStartDone(() => d.serverLog().join('\n'), json.serverId);
          return json;
        }
        if (performance.now() > deadline) assert.fail('no server answering with its server.json');
        await sleep(50);
      }
    },
    async fakeServe(env) {
      const child = spawn(FAKE_SERVE, ['serve'], {
        env: d.s.env({ SKYDECK_NODE: process.execPath, ...env }),
        cwd: '/',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      owned.push(child);
      let out = '';
      let err = '';
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
      const exited = once(child, 'exit');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`fake serve not ready: ${err}`)), 30_000);
        child.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString();
          if (out.split('\n').includes('ready')) {
            clearTimeout(timer);
            resolve();
          }
        });
        void exited.then(() => {
          clearTimeout(timer);
          reject(new Error(`fake serve ended before it was ready: ${err}`));
        });
      });
      return child;
    },
    asked: (method, path) => requests.filter((r) => r.method === method && r.path === path),
    own(child) {
      owned.push(child);
    },
    async liveProcess() {
      const child = spawn(join(d.s.bin, 'sleep'), ['60'], { env: d.s.env(), stdio: 'ignore' });
      owned.push(child);
      await once(child, 'spawn');
      const pid = child.pid;
      assert.ok(pid !== undefined);
      const procStart = procStartOf(pid);
      assert.ok(procStart !== null);
      return { pid, procStart, child };
    },
  };
  return h;
}

/** The address the fake Edge was given, split: port and launch token. */
function appOf(run: EdgeRun): { port: number; token: string } {
  const app = launchAddress(run.argv);
  assert.ok(app !== null, `a launch address: ${JSON.stringify(run.argv)}`);
  const match = /^http:\/\/127\.0\.0\.1:([0-9]+)\/#t=([A-Za-z0-9_-]{43})$/.exec(app);
  assert.ok(match !== null, app);
  return { port: Number(match[1]), token: match[2] ?? '' };
}

/** The id of the launch token the command was given (its one `POST /token`). */
function mintedId(h: Harness): string {
  const minted = h.asked('POST', '/token');
  assert.equal(minted.length, 1, 'one launch token minted');
  const body = minted[0]?.answer?.body as { id?: unknown } | undefined;
  assert.ok(typeof body?.id === 'string');
  return body.id;
}

/** The decoded bytes of a base64url key. */
function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64url'));
}

/** The `POST /token` requests of a run. */
function tokensAsked(r: Result): Request[] {
  return r.requests.filter((q) => q.method === 'POST' && q.path === '/token');
}

/**
 * A page that comes back as a window does after its server restarted (S2 6.3): once a server
 * other than `oldPid` has written server.json, it connects to that server's port (the tests' port
 * is chosen anew by each server) in mode key with the stored secret, retrying the 503 of a start
 * that is not done. Closed when the test ends.
 */
function reconnectingPage(t: TestContext, h: Harness, oldPid: number): Promise<Presented> {
  const done = (async (): Promise<Presented> => {
    const deadline = performance.now() + WAIT_MS;
    for (;;) {
      const json = h.server();
      const secret = h.d.deck.store.getKv('window_secret');
      if (json !== null && json.pid !== oldPid && secret !== null) {
        return present(json.port, bytesOf(secret), 'key');
      }
      if (performance.now() > deadline) assert.fail('no new server to reconnect to');
      await sleep(50);
    }
  })();
  t.after(async () => {
    const presented = await done.catch(() => null);
    if (presented?.outcome === 'welcome') presented.ws.terminate();
  });
  return done;
}

/** A page of the running server in mode key with the stored secret; closed when the test ends. */
async function keyPage(t: TestContext, h: Harness): Promise<void> {
  const json = await h.running();
  const secret = h.d.deck.store.getKv('window_secret');
  assert.ok(secret !== null);
  const presented = await present(json.port, bytesOf(secret), 'key');
  assert.equal(presented.outcome, 'welcome');
  if (presented.outcome === 'welcome') {
    const { ws } = presented;
    t.after(() => {
      ws.terminate();
    });
  }
}

/** S2 5.1's restart line, on standard error (ruled, task 25: standard output has the result only). */
function restartLine(h: Harness): string {
  return `skydeck: restarting the window's server for the new build; new sessions in the window get the environment of this shell (${h.project})\n`;
}

/**
 * Plan C20 (task 74; ruled 13:22Z): the running server has recorded that it has a page — its
 * refresh (one every 2 s) wrote `window_pages_open` — so that the server a restart starts expects
 * the window back. A restart case waits for this fact instead of racing that refresh.
 */
async function pageRecorded(h: Harness): Promise<void> {
  await until(
    () => h.d.deck.store.getKv('window_pages_open') === '1',
    'the running server recorded its page (window_pages_open)',
    WAIT_MS,
  );
}

/**
 * A known absent pages mark for a restart case that is not about C20 (ruled 13:22Z): once the
 * running server has recorded its page, the key is taken out of the store behind it. Its mark
 * writes only when its page count turns from none to some or back (contract 2.3, `update`), and
 * the fake page stays until the restart, so it writes none again: the new server expects no
 * window, and the command waits only as stage A's rules say.
 */
async function noPageRecorded(h: Harness): Promise<void> {
  await pageRecorded(h);
  h.d.deck.store.deleteKv('window_pages_open');
}

const SUCCESS = /^skydeck window: http:\/\/127\.0\.0\.1:([0-9]+)\/ \(server pid ([0-9]+)\)\n$/;
const ALREADY_OPEN = 'skydeck window: a window is already open\n';

/**
 * What a command was answered on its own requests (a net over the harness's recorder): the pids
 * that answered its GET /ping, and the `pages` of its GET /status answers, in order.
 */
interface OwnAnswers {
  net: (net: Net) => Net;
  pids: number[];
  pages: number[];
}

function ownAnswers(): OwnAnswers {
  const pids: number[] = [];
  const pages: number[] = [];
  return {
    pids,
    pages,
    net: (net) => ({
      ...net,
      async requestUnix(path, request) {
        const answer = await net.requestUnix(path, request);
        const body = answer.body as { pid?: unknown; pages?: unknown } | null;
        if (request.path === '/ping' && typeof body?.pid === 'number') pids.push(body.pid);
        if (request.path === '/status' && typeof body?.pages === 'number') pages.push(body.pages);
        return answer;
      },
    }),
  };
}

/**
 * Two `skydeck window` started together end on the one server `pid` (S2 5.1): both exit 0, every
 * ping of each answered by that server, and each says its address naming it — the one that
 * started Edge, and one that waited at window_launching for that one's page — or "a window is
 * already open", only when its own last GET /status showed a page: the other's page had
 * connected before it looked (step 2), which a fake Edge's page, quicker than a real one, can do
 * within a ping's retry. One of them says its address.
 */
function assertOneServer(commands: [Result, OwnAnswers][], pid: number): void {
  const said = commands
    .map(([r], i) => `command ${i + 1}: code ${r.code}, stdout ${r.stdout}, stderr ${r.stderr}`)
    .join('; ');
  for (const [r, own] of commands) {
    assert.equal(r.code, 0, said);
    assert.ok(
      SUCCESS.exec(r.stdout)?.[2] === String(pid) || r.stdout === ALREADY_OPEN,
      `each its address naming server ${pid}, or "already open": ${said}`,
    );
    if (r.stdout === ALREADY_OPEN) {
      assert.ok(
        (own.pages.at(-1) ?? 0) > 0,
        `"already open" only after it saw a page (pages ${own.pages.join(', ')}): ${said}`,
      );
    }
    assert.ok(
      own.pids.length > 0 && own.pids.every((answered) => answered === pid),
      `each answered by server ${pid} only (${own.pids.join(', ')}): ${said}`,
    );
  }
  assert.ok(
    commands.some(([r]) => SUCCESS.test(r.stdout)),
    `one says its address: ${said}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Without options (S2 5.1)

describe('skydeck window: no server running (S2 5.1, 5.2, 5.3)', () => {
  test('a server is started, Edge gets the four arguments, the page uses the token: the line, exit 0; the token dropped; no key or token printed', async (t) => {
    const h = windowHarness(t);

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    const json = h.server();
    assert.ok(json !== null, 'server.json written');
    const match = SUCCESS.exec(r.stdout);
    assert.ok(match !== null, r.stdout);
    assert.equal(Number(match[1]), json.port);
    assert.equal(Number(match[2]), json.pid);
    assert.equal(r.stderr, '');
    assert.equal(json.checkout, REPOSITORY);
    assert.equal(json.envOrigin.dir, h.project, 'the environment comes from the command (A29)');

    const runs = h.edgeRuns();
    assert.equal(runs.length, 1, 'Edge started once');
    const run = runs[0];
    assert.ok(run !== undefined);
    const { port, token } = appOf(run);
    assert.equal(port, json.port);
    assert.deepEqual(run.argv, [
      `--app=http://127.0.0.1:${json.port}/#t=${token}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
    ]);
    assert.equal(run.cwd, h.d.cDrive, 'Edge runs in the C: drive (its stand-in)');
    assert.deepEqual(
      h.presentations().map((p) => p.outcome),
      ['welcome'],
    );

    const id = mintedId(h);
    assert.deepEqual(h.asked('POST', '/token')[0]?.body, { seconds: 30 });
    const drops = h.asked('POST', '/token/drop');
    assert.equal(drops.length, 1, 'the token is given up');
    assert.deepEqual(drops[0]?.body, { id });
    assert.equal(drops[0]?.answer?.status, 200);
    assert.equal(await h.client().tokenState(id), 'used');

    const secret = h.d.deck.store.getKv('window_secret');
    assert.ok(secret !== null);
    for (const text of [r.stdout, r.stderr]) {
      assert.ok(!text.includes(token), 'no launch token printed');
      assert.ok(!text.includes(secret), 'no key printed');
    }
    assert.equal(h.d.deck.store.getKv('window_launching'), null, 'window_launching released');
    assert.deepEqual(h.mntAsked, [], 'nothing under /mnt asked for');
  });

  test('without window.profileDir the profile folder is derived from the C: drive (its stand-in): nothing under /mnt is read', async (t) => {
    const h = windowHarness(t, { profileDir: null });
    mkdirSync(join(h.d.cDrive, 'Users', 'me', 'AppData', 'Local', 'Microsoft', 'Edge'), {
      recursive: true,
    });

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(
      h
        .edgeRuns()[0]
        ?.argv.includes('--user-data-dir=C:\\Users\\me\\AppData\\Local\\skydeck\\edge-profile'),
      JSON.stringify(h.edgeRuns()),
    );
    assert.deepEqual(h.mntAsked, []);
  });

  test('the fake Edge does not connect: exit 1 naming --print-url, the token dropped, the server still running', async (t) => {
    const h = windowHarness(t);

    const r = await h.run([], { times: { pageMs: 1500 } });

    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^skydeck: .*--print-url.*\n$/);
    assert.equal(h.edgeRuns().length, 1);
    const id = mintedId(h);
    assert.equal(h.asked('POST', '/token/drop').length, 1, 'the token is given up');
    assert.equal(await h.client().tokenState(id), 'dropped');
    const run = h.edgeRuns()[0];
    assert.ok(run !== undefined);
    const { port, token } = appOf(run);
    const late = await present(port, bytesOf(token), 'launch');
    assert.deepEqual(
      late.outcome === 'closed' ? late.code : late.outcome,
      4003,
      'a dropped token opens nothing',
    );
    const ping = await h.client().ping();
    assert.ok(typeof ping === 'object', 'the server still runs');
  });

  test('the token presented twice: the alarm line naming --new-secret, exit 1, window_alarm set', async (t) => {
    const h = windowHarness(t);

    const r = await h.run([], {
      env: { FAKE_EDGE_PAGE: 'twice', FAKE_EDGE_SECOND_DELAY_MS: '300' },
      times: { reuseMs: 4000 },
    });

    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      "skydeck: this window's launch address was used by another program, which may now have skydeck's key; run skydeck window --new-secret\n",
    );
    assert.deepEqual(
      h.presentations().map((p) => p.outcome),
      ['welcome', 'closed 4004'],
    );
    assert.notEqual(h.d.deck.store.getKv('window_alarm'), null, 'window_alarm set');
    assert.equal(h.asked('POST', '/token/drop').length, 1, 'the token is given up');
  });

  test('success only after the second-use wait: the command waits reuseMs after the use', async (t) => {
    const h = windowHarness(t);
    const startedAt = performance.now();

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, times: { reuseMs: 2500 } });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(performance.now() - startedAt >= 2500, 'waited for a second use');
  });

  test('window_alarm set earlier: the extra line naming --new-secret, and it goes on', async (t) => {
    const h = windowHarness(t);
    h.d.deck.store.setKv('window_alarm', '1794474000000000000');

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(
      r.stderr,
      "skydeck: skydeck's key may be known to another program since 2026-11-12T09:00:00.000Z; run skydeck window --new-secret\n",
    );
    assert.equal(h.edgeRuns().length, 1);
  });

  test('Edge missing: S2 5.3 line (sanitised), exit 1, the token dropped, the server keeps running', async (t) => {
    const missing = '/nowhere/edge\x1b[31m/msedge';
    const h = windowHarness(t, { edge: missing });

    const r = await h.run([]);

    assert.equal(r.code, 1);
    assert.equal(
      r.stderr,
      `skydeck: Edge was not found at /nowhere/edge/msedge; set window.edge in ${h.d.s.skydeckHome}/config/config.json, or open the window in any browser with skydeck window --print-url\n`,
    );
    assert.equal(h.asked('POST', '/token/drop').length, 1, 'the token is given up');
    const ping = await h.client().ping();
    assert.ok(typeof ping === 'object', 'the server keeps running');
  });

  test('the server stops before a window used the token: the line saying so, exit 1', async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);

    const pending = h.run([]); // the fake Edge only records: no page comes
    await until(() => h.edgeRuns().length === 1, 'Edge started', WAIT_MS);
    await h.client().shutdown();
    const r = await pending;

    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      "skydeck: the window's server stopped or restarted before a window used its launch address; run skydeck window again\n",
    );
  });

  test("a serve that exits: S2 5.2's line for its code, exit 1, Edge not started", async (t) => {
    const h = windowHarness(t);
    const config = `${h.d.s.skydeckHome}/config/config.json`;
    const cases: [string, string][] = [
      ['10', `port 47613 on 127.0.0.1 is used by another program; set window.port in ${config}`],
      ['13', "the window's server is not started from inside a Claude Code session"],
      [
        '7',
        `the window's server did not start (exit 7); see ${h.d.s.skydeckHome}/state/server.log`,
      ],
    ];
    for (const [code, line] of cases) {
      const r = await h.run([], {
        env: { FAKE_SERVE_MODE: 'exit', FAKE_SERVE_EXIT: code },
        appRoot: FAKE_ROOT,
      });
      assert.equal(r.code, 1, code);
      assert.equal(r.stderr, `skydeck: ${line}\n`, code);
    }
    assert.equal(h.edgeRuns().length, 0);
    assert.deepEqual(
      h.requests.filter((r) => r.path !== '/ping'),
      [],
      'no token asked for',
    );
  });

  test('CLAUDECODE set: the refusal, exit 1, nothing started — with every option, --stop included', async (t) => {
    const h = windowHarness(t);

    for (const args of [[], ['--stop'], ['--print-url'], ['--restart'], ['--new-secret']]) {
      const r = await h.run(args, { env: { CLAUDECODE: '1' } });

      assert.equal(r.code, 1, args.join(' '));
      assert.equal(
        r.stderr,
        "skydeck: the window's server is not started from inside a Claude Code session: every session in the window would inherit that session's environment; run skydeck window in a terminal of your own\n",
      );
    }
    assert.deepEqual(h.started, []);
    assert.deepEqual(h.requests, []);
    assert.equal(h.server(), null);
  });
});

describe('skydeck window with skydeck installed as an Edge app (S2 5.3): the app at the same address', () => {
  const APP_ID = 'abcdefghijklmnopabcdefghijklmnop';

  /** Installs the app `id` in the window's profile, as Edge leaves it; its folder. */
  const installApp = (h: Harness, id: string): string => {
    const profile = ['Users', 'me', 'AppData', 'Local', 'skydeck', 'edge-profile'];
    const apps = ['Default', 'Web Applications', 'Manifest Resources'];
    const folder = join(h.d.cDrive, ...profile, ...apps, id);
    mkdirSync(join(folder, 'Icons'), { recursive: true });
    return folder;
  };

  /** A port of 127.0.0.1 nothing listens on, for the servers of a test that must keep theirs. */
  const freePort = async (): Promise<number> => {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const address = probe.address();
    assert.ok(address !== null && typeof address === 'object');
    probe.close();
    await once(probe, 'close');
    return address.port;
  };

  /** What Edge gets for the app: the id and the address, no `--app`, the other three as always. */
  const assertAppRun = (h: Harness, at: number, id = APP_ID): string => {
    const run = h.edgeRuns()[at];
    assert.ok(run !== undefined);
    const { port, token } = appOf(run);
    assert.equal(port, h.server()?.port);
    assert.deepEqual(run.argv, [
      `--app-id=${id}`,
      `--app-launch-url-for-shortcuts-menu-item=http://127.0.0.1:${port}/#t=${token}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
    ]);
    return token;
  };

  /** What Edge gets for the plain window: exactly the arguments without an app. */
  const assertPlainRun = (h: Harness, at: number): void => {
    const run = h.edgeRuns()[at];
    assert.ok(run !== undefined);
    const { port, token } = appOf(run);
    assert.deepEqual(run.argv, [
      `--app=http://127.0.0.1:${port}/#t=${token}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
    ]);
  };

  test('the start: the page uses the token, the line, exit 0, the token dropped and printed nowhere; a second run while it is open starts nothing', async (t) => {
    const h = windowHarness(t, { appId: APP_ID });
    installApp(h, APP_ID);

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(r.stderr, '');
    assert.equal(h.edgeRuns().length, 1);
    const token = assertAppRun(h, 0);
    assert.deepEqual(
      h.presentations().map((p) => p.outcome),
      ['welcome'],
    );
    assert.equal(await h.client().tokenState(mintedId(h)), 'used');
    assert.equal(h.asked('POST', '/token/drop').length, 1, 'the token is given up');
    for (const text of [r.stdout, r.stderr, h.d.serverLog().join('\n')]) {
      assert.ok(!text.includes(token), 'the launch token is in no output and no log');
    }

    const again = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.stdout, ALREADY_OPEN);
    assert.deepEqual(tokensAsked(again), [], 'no token minted');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
  });

  test('--restart: the open app comes back by itself, Edge not started; when it does not, the app is started again with a new token', async (t) => {
    const h = windowHarness(t, { appId: APP_ID });
    installApp(h, APP_ID);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    const back = reconnectingPage(t, h, old.pid);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 15_000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, ALREADY_OPEN);
    const presented = await back;
    assert.equal(presented.outcome, 'welcome');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');

    await noPageRecorded(h);
    const gone = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 1000 },
    });

    assert.equal(gone.code, 0, gone.stderr);
    assert.match(gone.stdout, SUCCESS);
    assert.equal(h.edgeRuns().length, 2);
    const runs = h.edgeRuns();
    assert.ok(runs[0] !== undefined);
    assert.notEqual(assertAppRun(h, 1), appOf(runs[0]).token, 'a token of its own');
  });

  test('no window connects: the line names the app that was started, and for the plain window it is as it always was', async (t) => {
    const line = (more: string): string =>
      `skydeck: Edge was started, but no window connected within 0.3 seconds${more}; open the window in any browser with skydeck window --print-url\n`;
    const h = windowHarness(t);
    const env = { SKYDECK_TEST_PORT: String(await freePort()) };
    const plain = await h.run([], { env, times: { pageMs: 300 } });
    assert.equal(plain.code, 1);
    assert.equal(plain.stderr, line(''));

    installApp(h, edgeAppId(Number(env.SKYDECK_TEST_PORT)));
    const app = await h.run([], { env, times: { pageMs: 300 } });
    assert.equal(app.code, 1);
    assert.equal(
      app.stderr,
      line(
        ' (skydeck\'s installed app was started; if you removed it from Edge, set window.appId to "off" for the plain window)',
      ),
    );
  });

  test('an id whose app is not in the profile: the plain window at once, exit 0, and a line that says so', async (t) => {
    const h = windowHarness(t, { appId: APP_ID });

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(
      r.stderr,
      "skydeck: window.appId names an app that is not installed in the window's profile: opening the plain window\n",
    );
    assertPlainRun(h, 0);
  });

  test('nothing configured: the app is found by the port, by --new-window and --restart too; once it is removed the plain window opens at once', async (t) => {
    const h = windowHarness(t);
    const port = await freePort();
    const env = { FAKE_EDGE_PAGE: 'once', SKYDECK_TEST_PORT: String(port) };
    const id = edgeAppId(port);
    const folder = installApp(h, id);

    const first = await h.run([], { env });
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.stderr, '');
    const token = assertAppRun(h, 0, id);
    for (const text of [first.stdout, h.d.serverLog().join('\n')]) {
      assert.ok(!text.includes(token), 'the launch token is in no output and no log');
    }

    const another = await h.run(['--new-window'], { env });
    assert.equal(another.code, 0, another.stderr);
    assert.notEqual(assertAppRun(h, 1, id), token, 'a token of its own');

    await noPageRecorded(h);
    const restarted = await h.run(['--restart'], { env, times: { reconnectMs: 1000 } });
    assert.equal(restarted.code, 0, restarted.stderr);
    assertAppRun(h, 2, id);

    rmSync(folder, { recursive: true });
    const removed = await h.run(['--new-window'], { env });
    assert.equal(removed.code, 0, removed.stderr);
    assert.equal(removed.stderr, '');
    assertPlainRun(h, 3);
    assert.equal(h.edgeRuns().length, 4);
  });
});

describe('skydeck window: a server running (S2 5.1, 14)', () => {
  test('a page connected: "a window is already open", Edge not started; --new-window starts Edge', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const pid = h.server()?.pid;

    const again = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.stdout, 'skydeck window: a window is already open\n');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
    assert.equal(h.server()?.pid, pid, 'the same server');
    assert.equal(h.started.filter(isServe).length, 1, 'no second serve');

    const another = await h.run(['--new-window'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(another.code, 0, another.stderr);
    assert.match(another.stdout, SUCCESS);
    assert.equal(h.edgeRuns().length, 2, '--new-window starts Edge');
  });

  test('--print-url: the address with a token valid 10 minutes, Edge not started, the token still waiting', async (t) => {
    const h = windowHarness(t);

    const r = await h.run(['--print-url']);

    assert.equal(r.code, 0, r.stderr);
    const json = await h.running();
    const match = /^http:\/\/127\.0\.0\.1:([0-9]+)\/#t=([A-Za-z0-9_-]{43})\n$/.exec(r.stdout);
    assert.ok(match !== null, r.stdout);
    assert.equal(Number(match[1]), json.port);
    assert.equal(h.edgeRuns().length, 0, 'Edge not started');
    assert.deepEqual(h.asked('POST', '/token')[0]?.body, { seconds: 600 });
    const id = mintedId(h);
    assert.equal(h.asked('POST', '/token/drop').length, 0, 'the token is not given up');
    assert.equal(await h.client().tokenState(id), 'waiting');
    const answer = h.asked('POST', '/token')[0]?.answer?.body as { token?: string };
    assert.equal(answer.token, match[2]);
  });

  test('two skydeck window at once: one server, one Edge start, both exit 0', async (t) => {
    const h = windowHarness(t);
    const [ownA, ownB] = [ownAnswers(), ownAnswers()];

    const [a, b] = await Promise.all([
      h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, net: ownA.net }),
      h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, net: ownB.net }),
    ]);

    const json = h.server();
    assert.ok(json !== null);
    assertOneServer(
      [
        [a, ownA],
        [b, ownB],
      ],
      json.pid,
    );
    assert.equal(h.edgeRuns().length, 1, 'one Edge start');
    assert.equal(h.d.deck.store.getKv('window_launching'), null);
  });

  test('a hung server: its line naming --restart, exit 1, nothing started', async (t) => {
    const h = windowHarness(t);
    const fake = await h.fakeServe({ FAKE_SERVE_MODE: 'silent', FAKE_SERVE_CHECKOUT: REPOSITORY });

    const r = await h.run([], { times: { pingMs: 1000 } });

    assert.equal(r.code, 1);
    assert.equal(
      r.stderr,
      `skydeck: the window's server (pid ${fake.pid}) does not answer; skydeck window --restart stops it\n`,
    );
    assert.deepEqual(h.started, []);
    assert.deepEqual(h.signals, []);
  });

  test('a server of another checkout: its line (sanitised), exit 1, nothing started', async (t) => {
    const h = windowHarness(t);
    await h.fakeServe({ FAKE_SERVE_CHECKOUT: '/elsewhere/\x1b[31mskydeck' });

    const r = await h.run([]);

    assert.equal(r.code, 1);
    assert.equal(
      r.stderr,
      "skydeck: the window's server runs from /elsewhere/skydeck; run skydeck window there, or skydeck window --restart here to replace it\n",
    );
    assert.deepEqual(h.started, []);
  });

  test('a server of this checkout with another build: restarted with the line', async (t) => {
    const h = windowHarness(t);
    const checkout = join(h.d.s.root, 'checkout');
    for (const name of ['bin', 'src', 'web', 'vendor', 'package.json']) {
      cpSync(join(REPOSITORY, name), join(checkout, name), { recursive: true });
    }
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, appRoot: checkout });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    assert.equal(old.checkout, checkout);
    writeFileSync(join(checkout, 'src', 'added.ts'), 'export {};\n');
    const back = reconnectingPage(t, h, old.pid);
    await noPageRecorded(h);

    const r = await h.run([], {
      env: { FAKE_EDGE_PAGE: 'once' },
      appRoot: checkout,
      times: { reconnectMs: 15_000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, restartLine(h));
    assert.equal(
      r.stdout,
      'skydeck window: a window is already open\n',
      'the window that was open came back: no second one (ruled, task 25)',
    );
    assert.equal((await back).outcome, 'welcome');
    const now = h.server();
    assert.ok(now !== null);
    assert.notEqual(now.pid, old.pid, 'a new server');
    assert.notEqual(now.build, old.build);
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
  });
});

// ---------------------------------------------------------------------------------------------
// Issue #235 (S2 5.1): the variables this terminal has that the running server's copy lacks.
// Every run of a test gets the same times and the same environment but for the variables the test
// itself sets, so that the server's copy differs from a run only by those.

const URL_LINE = /^http:\/\/127\.0\.0\.1:[0-9]+\/#t=[A-Za-z0-9_-]{43}\n$/;

/** The line `skydeck window` says for `names`. */
function envLine(names: string[]): string {
  return `skydeck: ${differenceLine('terminal', names)}\n`;
}

/** The `POST /env-digest` requests of a run. */
function envAsked(r: Result): Request[] {
  return r.requests.filter((q) => q.method === 'POST' && q.path === '/env-digest');
}

/** No run of the commands, through their runner, started the account's login shell. */
function noShellStarted(h: Harness): void {
  const shell = h.d.platform.loginShell;
  assert.ok(shell !== null, 'the sandbox names a login shell');
  assert.deepEqual(
    h.runs.filter((run) => run.command === shell),
    [],
    'skydeck window starts no shell',
  );
}

/** A harness whose commands reach the real `POST /env-digest`, and its server, started by a run. */
async function digestHarness(
  t: TestContext,
  env: Record<string, string> = {},
): Promise<{ h: Harness; started: Result }> {
  const h = windowHarness(t, {}, { envDigest: true });
  const started = await h.run(['--print-url'], { env });
  assert.equal(started.code, 0, started.stderr);
  assert.equal(started.stderr, '');
  await h.running();
  return { h, started };
}

describe("skydeck window: the variables the running server's copy lacks (#235)", () => {
  test('its own server running, a variable this run has and the copy lacks: the line on stderr, stdout still the one result line, exit 0', async (t) => {
    const { h, started } = await digestHarness(t);
    assert.deepEqual(envAsked(started), [], 'the run that starts the server asks nothing');

    const r = await h.run(['--print-url'], { env: { ONLY_HERE: 'x' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, URL_LINE);
    assert.equal(r.stderr, envLine(['ONLY_HERE']));
    assert.equal(envAsked(r).length, 1);
    assert.deepEqual(JSON.parse(h.d.deck.store.getKv('window_env_diff_said') ?? ''), {
      server: h.server()?.serverId,
      names: ['ONLY_HERE'],
    });
    noShellStarted(h);
  });

  test('a second run with the same list is silent; one more name speaks again; back to the first list speaks again', async (t) => {
    const { h } = await digestHarness(t);
    const one = { ONLY_HERE: 'x' };
    const two = { ONLY_HERE: 'x', ALSO_HERE: 'y' };

    assert.equal((await h.run(['--print-url'], { env: one })).stderr, envLine(['ONLY_HERE']));
    const again = await h.run(['--print-url'], { env: one });
    assert.equal(again.stderr, '', 'the same list: silent');
    assert.match(again.stdout, URL_LINE);
    assert.equal(envAsked(again).length, 1, 'asked, and silent');
    assert.equal(
      (await h.run(['--print-url'], { env: two })).stderr,
      envLine(['ALSO_HERE', 'ONLY_HERE']),
    );
    assert.equal((await h.run(['--print-url'], { env: two })).stderr, '');
    assert.equal((await h.run(['--print-url'], { env: one })).stderr, envLine(['ONLY_HERE']));
    noShellStarted(h);
  });

  test('after a restart of the server (a new server id) the same list speaks once more; --restart, --stop and --new-secret ask nothing', async (t) => {
    const { h } = await digestHarness(t);
    const one = { ONLY_HERE: 'x' };
    assert.equal((await h.run(['--print-url'], { env: one })).stderr, envLine(['ONLY_HERE']));
    const before = h.server()?.serverId;

    const restarted = await h.run(['--restart', '--print-url']);
    assert.equal(restarted.code, 0, restarted.stderr);
    assert.deepEqual(envAsked(restarted), []);
    await h.running();
    assert.notEqual(h.server()?.serverId, before, 'a new server');

    const r = await h.run(['--print-url'], { env: one });
    assert.equal(r.stderr, envLine(['ONLY_HERE']));
    assert.equal((await h.run(['--print-url'], { env: one })).stderr, '');

    const secret = await h.run(['--new-secret', '--print-url'], { env: one });
    assert.equal(secret.code, 0, secret.stderr);
    assert.deepEqual(envAsked(secret), []);
    await h.running();
    const stopped = await h.run(['--stop'], { env: one });
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.deepEqual(envAsked(stopped), []);
    assert.equal(stopped.stderr, '');
    noShellStarted(h);
  });

  test('no difference: nothing on stderr, nothing stored', async (t) => {
    const { h } = await digestHarness(t, { SAME: 'x' });

    const r = await h.run(['--print-url'], { env: { SAME: 'x' } });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, URL_LINE);
    assert.equal(envAsked(r).length, 1);
    assert.equal(h.d.deck.store.getKv('window_env_diff_said'), null);
  });

  test('inside the window (SKYDECK_WINDOW=1, and quiet): no POST /env-digest, nothing on stderr, nothing started', async (t) => {
    const { h } = await digestHarness(t);
    for (const marker of ['1', 'quiet']) {
      const r = await h.run(['--print-url'], { env: { SKYDECK_WINDOW: marker, ONLY_HERE: 'x' } });

      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, '', marker);
      assert.match(r.stdout, URL_LINE);
      assert.deepEqual(envAsked(r), [], marker);
    }
    assert.equal(h.started.filter(isServe).length, 1, 'no second serve');
    assert.equal(h.d.deck.store.getKv('window_env_diff_said'), null);
    noShellStarted(h);
  });

  test('a server that does not know the route, or fails it: silent, exit code and result line as without', async (t) => {
    // The harness's default: POST /env-digest is 404 route: unknown, as a server before it.
    const before = windowHarness(t);
    assert.equal((await before.run(['--print-url'])).code, 0);
    await before.running();
    const old = await before.run(['--print-url'], { env: { ONLY_HERE: 'x' } });
    assert.equal(old.code, 0, old.stderr);
    assert.equal(old.stderr, '');
    assert.match(old.stdout, URL_LINE);
    assert.equal(envAsked(old)[0]?.answer?.status, 404);
    assert.equal(before.d.deck.store.getKv('window_env_diff_said'), null);

    const { h } = await digestHarness(t);
    const answers: { status: number; body: unknown }[] = [
      { status: 500, body: { error: 'failed' } },
      { status: 200, body: { variables: 1 } },
    ];
    for (const answer of answers) {
      const r = await h.run(['--print-url'], {
        env: { ONLY_HERE: 'x' },
        net: (net) => ({
          ...net,
          requestUnix: (path, request) =>
            request.path === '/env-digest'
              ? Promise.resolve(answer)
              : net.requestUnix(path, request),
        }),
      });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, '', JSON.stringify(answer));
      assert.match(r.stdout, URL_LINE);
    }
    assert.equal(h.d.deck.store.getKv('window_env_diff_said'), null);
  });

  test('the request waits one second, not five: a server that never answers it holds the command one second, silent', async (t) => {
    const { h } = await digestHarness(t);
    const ok = await h.run(['--print-url'], { env: { ONLY_HERE: 'x' } });
    assert.equal(envAsked(ok)[0]?.timeoutMs, 1000);

    // A socket of the test's own that takes the request and never answers it.
    const silentSock = join(h.d.s.root, 'silent.sock');
    const silent = createServer(() => {
      // takes the connection and says nothing
    });
    silent.listen(silentSock);
    await once(silent, 'listening');
    t.after(() => {
      silent.close();
    });

    const r = await h.run(['--print-url'], {
      env: { ONLY_HERE: 'y' },
      net: (net) => ({
        ...net,
        requestUnix: (path, request) =>
          net.requestUnix(request.path === '/env-digest' ? silentSock : path, request),
      }),
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, URL_LINE);
    const [asked] = envAsked(r);
    assert.ok(asked !== undefined);
    assert.equal(asked.timeoutMs, 1000);
    const waited = (asked.settledMs ?? Infinity) - asked.atMs;
    assert.ok(waited >= 900 && waited < 2500, `waited ${waited} ms`);
    assert.ok(r.ms < 3000 + 2000, `the command took ${r.ms} ms`);
  });

  test('no value anywhere: not in stdout, stderr, server.log, the store or the database files; doctor neither', async (t) => {
    const serverValue = `server-${randomBytes(12).toString('hex')}`;
    const terminalValue = `terminal-${randomBytes(12).toString('hex')}`;
    const onlyHere = randomBytes(12).toString('hex');
    const { h } = await digestHarness(t, { MARKED: serverValue });
    const env = { MARKED: terminalValue, ONLY_HERE: onlyHere };

    const r = await h.run(['--print-url'], { env });
    const doctor = await h.exec(['doctor'], { env });

    assert.equal(r.stderr, envLine(['MARKED', 'ONLY_HERE']));
    assert.ok(
      doctor.stdout.includes(
        "this terminal has 2 variables the window's server lacks or has with another value: MARKED, ONLY_HERE;",
      ),
      doctor.stdout,
    );
    const dbPath = h.d.deck.places.dbPath;
    const texts: [string, string][] = [
      ['stdout', r.stdout],
      ['stderr', r.stderr],
      ['doctor stdout', doctor.stdout],
      ['doctor stderr', doctor.stderr],
      ['server.log', h.d.serverLog().join('\n')],
      ['kv', JSON.stringify(h.d.deck.store.kvEntries(''))],
      ['database', readFileSync(dbPath).toString('latin1')],
      ['wal', readIfThere(`${dbPath}-wal`)],
    ];
    for (const [where, text] of texts) {
      for (const value of [serverValue, terminalValue, onlyHere]) {
        assert.equal(text.includes(value), false, `${where} holds a value`);
      }
    }
    noShellStarted(h);
  });
});

/** A file's bytes as latin1 text; '' when it is not there. */
function readIfThere(path: string): string {
  try {
    return readFileSync(path).toString('latin1');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------------------------
// Options that stop the server (S2 5.1)

/** A terminal opened on the running server through a page: its keeper's id and pid line. */
async function openTerminal(
  t: TestContext,
  h: Harness,
): Promise<{ id: string; pid: number; procStart: number }> {
  const json = h.server();
  assert.ok(json !== null);
  const dir = join(h.d.s.home, 'work');
  mkdirSync(dir);
  const page = await connectTestPage(t, h.d, { port: json.port });
  await page.next('list', 'the first list');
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
  let keeper: { id: string; pid: number; procStart: number } | null = null;
  await until(
    () => {
      const line = listKeeperLines(h.d.platform, h.d.files).find((k) => k.line !== null);
      if (line?.line === null || line === undefined) return false;
      keeper = { id: line.id, pid: line.line.pid, procStart: line.line.procStart };
      return true;
    },
    'a keeper',
    WAIT_MS,
  );
  await page.close();
  assert.ok(keeper !== null);
  return keeper;
}

describe('skydeck window --restart, --stop, --new-secret (S2 5.1, 5.5)', () => {
  test("--restart: the restart line, then C20's wait for the window the old server had (it does not come back), Edge; a new server pid; the keeper alive and rediscovered", async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    const keeper = await openTerminal(t, h);
    await pageRecorded(h);

    const r = await h.run(['--restart'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    // Plan C20 (task 74 wires the pages mark): the old server had a page, so the new one expects
    // the window back; the fake page does not return, and after the wait Edge is started.
    assert.equal(r.stderr, `${restartLine(h)}${WAITING}`);
    assert.match(r.stdout, SUCCESS);
    await until(() => h.edgeRuns().length === 2, 'Edge started for the restart', WAIT_MS);
    const now = h.server();
    assert.ok(now !== null);
    assert.notEqual(now.pid, old.pid, 'a new server');
    assert.ok(stillRuns(keeper.pid, keeper.procStart), 'the keeper keeps running');
    let ids: string[] = [];
    const client = h.client();
    const deadline = performance.now() + WAIT_MS;
    while (!ids.includes(keeper.id) && performance.now() < deadline) {
      ids = (await client.status()).terminals.map((term) => term.id);
      if (!ids.includes(keeper.id)) await sleep(100);
    }
    assert.ok(ids.includes(keeper.id), 'the new server found the keeper');
    assert.ok(
      h.signals.every((s) => s.pid !== keeper.pid),
      'no keeper signalled',
    );
  });

  test('--stop: no server any more, the keeper alive, the line counts it', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const keeper = await openTerminal(t, h);

    const r = await h.run(['--stop']);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      "stopped skydeck's window server; 1 terminal in the window keeps running\n",
    );
    assert.equal(h.server(), null);
    assert.equal(await h.client().ping(), 'refused');
    assert.ok(stillRuns(keeper.pid, keeper.procStart), 'the keeper keeps running');
    assert.equal(h.edgeRuns().length, 1, 'nothing started');
    assert.equal(h.started.filter(isServe).length, 1, 'no server started');
  });

  test('S2 7.11: --stop sends POST /end-watches right before POST /shutdown; --restart and --new-secret never', async (t) => {
    const h = windowHarness(t);
    const env = { FAKE_EDGE_PAGE: 'once' };
    assert.equal((await h.run([], { env })).code, 0);
    for (const args of [['--restart'], ['--new-secret']]) {
      const r = await h.run(args, { env });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(h.asked('POST', '/end-watches').length, 0, args[0]);
    }
    assert.equal(h.asked('POST', '/shutdown').length, 2, 'both stopped a server');

    const r = await h.run(['--stop']);

    assert.equal(r.code, 0, r.stderr);
    const posts = r.requests.filter((q) => q.method === 'POST');
    assert.deepEqual(
      posts.map((q) => q.path),
      ['/end-watches', '/shutdown'],
    );
    assert.deepEqual(posts[0]?.answer, { status: 200, body: { ok: true, ended: 0 } });
  });

  test('S2 7.11: --stop of a server that never answers POST /end-watches, and of one that does not know it: stopped all the same, no signal', async (t) => {
    const servers: Record<string, string>[] = [{ FAKE_SERVE_END_WATCHES: 'silent' }, {}];
    for (const env of servers) {
      const h = windowHarness(t);
      const exited = once(await h.fakeServe(env), 'exit');

      const r = await h.run(['--stop']);

      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /^stopped skydeck's window server; /);
      assert.equal(r.stderr, '');
      await exited;
      assert.equal(h.asked('POST', '/shutdown').length, 1);
      assert.deepEqual(h.signals, []);
    }
  });

  test('--stop with no server: says so, exit 0, starts nothing', async (t) => {
    const h = windowHarness(t);

    const r = await h.run(['--stop']);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "the window's server is not running\n");
    assert.deepEqual(h.started, []);
  });

  test('--new-secret: a page holding the old key is refused (4003), the alarm cleared, a window opened', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const oldSecret = h.d.deck.store.getKv('window_secret');
    assert.ok(oldSecret !== null);
    const old = h.server();
    assert.ok(old !== null);
    h.d.deck.store.setKv('window_alarm', '1794474000000000000');

    const r = await h.run(['--new-secret'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(r.stderr, '', 'the alarm is cleared before it would be named');
    assert.equal(h.d.deck.store.getKv('window_alarm'), null, 'the alarm cleared');
    const newSecret = h.d.deck.store.getKv('window_secret');
    assert.ok(newSecret !== null);
    assert.notEqual(newSecret, oldSecret);
    const now = h.server();
    assert.ok(now !== null);
    assert.notEqual(now.pid, old.pid, 'the server was restarted');
    const refused = await present(now.port, bytesOf(oldSecret), 'key');
    assert.deepEqual(refused.outcome === 'closed' ? refused.code : refused.outcome, 4003);
    const accepted = await present(now.port, bytesOf(newSecret), 'key');
    assert.equal(accepted.outcome, 'welcome');
    if (accepted.outcome === 'welcome') accepted.ws.terminate();
    assert.equal(h.edgeRuns().length, 2);
  });
});

describe('--restart replaces any server (S2 5.1)', () => {
  test('--restart with no server running: no restart line, a server and a window', async (t) => {
    const h = windowHarness(t);

    const r = await h.run(['--restart'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(r.stderr, '', 'no restart line');
    assert.equal(h.edgeRuns().length, 1);
  });

  test('--restart replaces a server that does not answer: SIGTERM to it only, no wait for its pages', async (t) => {
    const h = windowHarness(t);
    const fake = await h.fakeServe({ FAKE_SERVE_MODE: 'silent', FAKE_SERVE_CHECKOUT: REPOSITORY });
    const exited = once(fake, 'exit');

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { pingMs: 1000, reconnectMs: 60_000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, restartLine(h));
    assert.match(r.stdout, SUCCESS);
    await exited;
    assert.deepEqual(
      h.signals.map(({ pid, signal }) => ({ pid, signal })),
      [{ pid: fake.pid, signal: 'SIGTERM' }],
    );
    assert.notEqual(h.server()?.pid, fake.pid);
    assert.ok(r.ms < 30_000, 'no wait for a page of a server that did not answer');
    assert.equal(h.edgeRuns().length, 1);
  });

  test('--restart: a server found not answering is not pinged again — SIGTERM within one ping wait (ruled, task 25)', async (t) => {
    const h = windowHarness(t);
    const fake = await h.fakeServe({ FAKE_SERVE_MODE: 'silent', FAKE_SERVE_CHECKOUT: REPOSITORY });

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { pingMs: 4000 },
    });

    assert.equal(r.code, 0, r.stderr);
    const [term] = h.signals;
    assert.ok(term !== undefined && term.pid === fake.pid && term.signal === 'SIGTERM');
    const pings = r.requests.filter((q) => q.path === '/ping' && q.atMs < term.atMs);
    assert.equal(pings.length, 1, "findServer's ping only: the stop sends none (S2 5.1: at once)");
    assert.ok(
      term.atMs - r.startedAt < 7000,
      `SIGTERM within one ping wait (${term.atMs - r.startedAt} ms; two would be 8000)`,
    );
  });

  test('--restart replaces a server of another checkout', async (t) => {
    const h = windowHarness(t);
    const fake = await h.fakeServe({ FAKE_SERVE_CHECKOUT: '/elsewhere/skydeck' });
    const exited = once(fake, 'exit');

    const r = await h.run(['--restart'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, restartLine(h));
    assert.match(r.stdout, SUCCESS);
    await exited;
    assert.deepEqual(h.signals, [], 'it stopped on POST /shutdown');
    assert.equal(h.server()?.checkout, REPOSITORY);
  });
});

describe('after a restart, the window that was open comes back (ruled, task 25)', () => {
  test('--restart with a window open: its page reconnects within the wait — "already open", no token, no Edge', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    const back = reconnectingPage(t, h, old.pid);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 15_000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, restartLine(h));
    assert.equal(r.stdout, 'skydeck window: a window is already open\n');
    assert.equal((await back).outcome, 'welcome');
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
  });

  test('--restart with a window open whose page does not come back: Edge only after the wait', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 3000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.ok(r.ms >= 3000, `waited for the page to come back (${r.ms} ms)`);
    assert.equal(tokensAsked(r).length, 1);
    assert.equal(h.edgeRuns().length, 2);
  });

  test('the old server answered /status with a page count that is not a whole number ("3", 2.5, beyond the safe integers): 0 pages, no wait', async (t) => {
    const h = windowHarness(t);
    // Each would count as pages > 0 if it were taken as it is: refused, it must mean no wait.
    for (const [pages, answered] of [
      ['json:"3"', '3'],
      ['json:2.5', 2.5],
      ['json:9007199254740993', 9007199254740992],
    ] as const) {
      await h.fakeServe({ FAKE_SERVE_CHECKOUT: REPOSITORY, FAKE_SERVE_PAGES: pages });

      const r = await h.run(['--restart'], {
        env: { FAKE_EDGE_PAGE: 'once' },
        times: { reconnectMs: 60_000 },
      });

      assert.equal(r.code, 0, `${pages}: ${r.stderr}`);
      assert.ok(r.ms < 30_000, `${pages}: no wait (${r.ms} ms)`);
      const status = r.requests.find((q) => q.path === '/status');
      assert.equal(
        (status?.answer?.body as { pages?: unknown } | undefined)?.pages,
        answered,
        `${pages}: the fake answered a count that is not a whole number`,
      );
      const stop = await h.run(['--stop']);
      assert.equal(stop.code, 0, stop.stderr);
    }
    assert.equal(h.edgeRuns().length, 3);
  });

  test('a fake old server with pages (the control for the case above): the command waits for them', async (t) => {
    const h = windowHarness(t);
    await h.fakeServe({ FAKE_SERVE_CHECKOUT: REPOSITORY, FAKE_SERVE_PAGES: '2' });

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 2500 },
    });

    assert.equal(r.code, 0, r.stderr);
    // Counted, not timed: without the wait a run looks at /status twice (the old server's pages,
    // one look at the new one's), with it every 100 ms for 2.5 s.
    const looks = r.requests.filter((q) => q.path === '/status').length;
    assert.ok(looks >= 10, `waited for the pages to come back: ${looks} looks at /status`);
    assert.equal(h.edgeRuns().length, 1);
  });

  test('no wait: an old server with no page, --new-window, --print-url, --new-secret', async (t) => {
    const h = windowHarness(t);
    const times = { reconnectMs: 60_000 };
    const url = await h.run(['--print-url']); // a server with no page
    assert.equal(url.code, 0, url.stderr);
    await h.running();

    const none = await h.run(['--restart'], { env: { FAKE_EDGE_PAGE: 'once' }, times });
    assert.equal(none.code, 0, none.stderr);
    assert.equal(none.stderr, restartLine(h), 'the server of --print-url was restarted');
    assert.ok(none.ms < 30_000, `no page before: no wait (${none.ms} ms)`);
    assert.equal(h.edgeRuns().length, 1);

    // From here a window is open (the fake Edge's page of the run above).
    const another = await h.run(['--restart', '--new-window'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times,
    });
    assert.equal(another.code, 0, another.stderr);
    assert.ok(another.ms < 30_000, `--new-window: no wait (${another.ms} ms)`);
    assert.equal(h.edgeRuns().length, 2);

    const printed = await h.run(['--restart', '--print-url'], { times });
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /^http:\/\/127\.0\.0\.1:[0-9]+\/#t=[A-Za-z0-9_-]{43}\n$/);
    assert.ok(printed.ms < 30_000, `--print-url: no wait (${printed.ms} ms)`);

    await keyPage(t, h);
    const secret = await h.run(['--new-secret'], { env: { FAKE_EDGE_PAGE: 'once' }, times });
    assert.equal(secret.code, 0, secret.stderr);
    assert.match(secret.stdout, SUCCESS);
    assert.ok(secret.ms < 30_000, `--new-secret: no wait (${secret.ms} ms)`);
    assert.equal(h.edgeRuns().length, 3);
  });
});

/**
 * The sandbox's python3 made slow (3 s) for the server's version check (`python3 -I -c …`), which
 * it makes after answering its first ping: before the follow-up "server-findable" that was the gap
 * before server.json; since then server.json comes before the first answer, and these tests pin
 * that a command that returns leaves a findable server. Everything else (the keepers: `python3 -I
 * <keeper>`) runs the real python3 at once.
 */
function slowServerStart(h: Harness, seconds = 3): void {
  const link = join(h.d.s.bin, 'python3');
  const real = realpathSync(link);
  unlinkSync(link);
  writeFileSync(
    link,
    `#!/bin/sh\nif [ "$1" = -I ] && [ "$2" = -c ]; then sleep ${seconds}; fi\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
}

describe('a started server is findable when the command returns (ruled, task 25, review 2)', () => {
  test('with the gap between the ping and server.json widened: --stop right after --print-url finds the server', async (t) => {
    const h = windowHarness(t);
    slowServerStart(h);

    const url = await h.run(['--print-url']);
    assert.equal(url.code, 0, url.stderr);
    assert.ok(h.server() !== null, 'server.json is written when the command returns');
    const stop = await h.run(['--stop']);

    assert.equal(stop.code, 0, stop.stderr);
    assert.equal(
      stop.stdout,
      "stopped skydeck's window server; 0 terminals in the window keep running\n",
    );
  });

  test('with the gap widened: --restart right after a start restarts, and --new-secret stops the server, so a token minted before opens nothing', async (t) => {
    const h = windowHarness(t);
    slowServerStart(h);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);

    const restarted = await h.run(['--restart', '--print-url']);
    assert.equal(restarted.code, 0, restarted.stderr);
    assert.equal(restarted.stderr, restartLine(h));
    assert.notEqual(h.server()?.pid, old.pid);
    const token = /#t=([A-Za-z0-9_-]{43})/.exec(restarted.stdout)?.[1];
    assert.ok(token !== undefined);

    const renewed = await h.run(['--new-secret', '--print-url']);
    assert.equal(renewed.code, 0, renewed.stderr);
    const now = h.server();
    assert.ok(now !== null);
    const late = await present(now.port, bytesOf(token), 'launch');
    assert.equal(
      late.outcome === 'closed' ? late.code : late.outcome,
      4003,
      'the old token is gone',
    );
  });
});

describe('foreign text, test seams and fixtures (review 2 of task 25)', () => {
  test('the restart line names the working directory sanitised (an ESC sequence and a newline in its name)', async (t) => {
    const h = windowHarness(t);
    const odd = join(h.d.s.root, 'proj\x1b[31m\nx');
    mkdirSync(odd);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    await h.running();

    const r = await h.run(['--restart', '--print-url'], { cwd: odd });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stderr,
      `skydeck: restarting the window's server for the new build; new sessions in the window get the environment of this shell (${h.d.s.root}/proj x)\n`,
    );
  });

  test('outside a test sandbox SKYDECK_TEST_WINDOW_TIMES changes nothing (not even a malformed value)', async (t) => {
    const h = windowHarness(t);

    const r = await h.run(['--stop'], {
      env: { SKYDECK_TEST_NO_WINDOWS: undefined, SKYDECK_TEST_WINDOW_TIMES: 'garbage' },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "the window's server is not running\n");
    assert.deepEqual(h.started, []);
  });

  test("the old server's page count is read on its own: a /status without its other fields still counts its pages", async (t) => {
    const h = windowHarness(t);
    await h.fakeServe({
      FAKE_SERVE_CHECKOUT: REPOSITORY,
      FAKE_SERVE_PAGES: '2',
      FAKE_SERVE_STATUS: 'pages-only',
    });

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 2500 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.requests.find((q) => q.path === '/status')?.answer?.body, { pages: 2 });
    // Counted, not timed: without the wait a run looks at /status twice (the old server's pages,
    // one look at the new one's), with it every 100 ms for 2.5 s.
    const looks = r.requests.filter((q) => q.path === '/status').length;
    assert.ok(looks >= 10, `waited for the 2 pages: ${looks} looks at /status`);
  });

  test("the fake Edge never knocks at the default port 47613 (the user's real server may listen there)", async (t) => {
    const h = windowHarness(t);
    const record = join(h.d.s.root, 'records', 'edge-direct.jsonl');
    const token = Buffer.alloc(32, 7).toString('base64url');
    const child = spawn(FAKE_EDGE, [`--app=http://127.0.0.1:47613/#t=${token}`], {
      env: h.d.s.env({
        SKYDECK_NODE: process.execPath,
        FAKE_EDGE_PAGE: 'once',
        FAKE_EDGE_RECORD: record,
      }),
      stdio: 'ignore',
    });
    h.own(child);
    const [code] = (await once(child, 'exit')) as [number | null];

    assert.equal(code, 0);
    const lines = readFileSync(record, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { outcome?: string });
    assert.deepEqual(
      lines.map((line) => line.outcome).filter((o) => o !== undefined),
      ['not connected: 47613 is the default port of a real server'],
    );
  });
});

describe('skydeck window on a Mac (S2 5.3, 5.4)', () => {
  /** A harness whose config.json is a Mac's: the fake Edge as window.browser, no key of WSL's. */
  function macHarness(t: TestContext, browser = FAKE_EDGE): Harness {
    const h = windowHarness(t);
    writeFileSync(
      h.d.deck.places.configPath,
      JSON.stringify({ window: { browser, updateCheck: 'off' } }),
    );
    return h;
  }
  const MAC = { system: 'mac', env: { SKYDECK_TEST_CONFIG_SYSTEM: undefined } } as const;

  test('the browser gets the four arguments, with skydeck’s own profile folder, in the home folder; the line, exit 0', async (t) => {
    const h = macHarness(t);

    const r = await h.run([], { ...MAC, env: { ...MAC.env, FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    const [run, ...more] = h.edgeRuns();
    assert.ok(run !== undefined && more.length === 0, 'the browser started once');
    const { port, token } = appOf(run);
    const profile = join(h.d.deck.places.stateDir, 'browser-profile');
    assert.deepEqual(run.argv, [
      `--app=http://127.0.0.1:${port}/#t=${token}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
    ]);
    assert.equal(realpathSync(run.cwd), realpathSync(h.d.platform.homeDir));
    assert.equal(statSync(profile).mode & 0o777, 0o700);
    assert.deepEqual(h.mntAsked, []);
  });

  /** A harness whose server runs, with skydeck installed as an app in the window's profile. */
  async function withApp(t: TestContext): Promise<{ h: Harness; app: string; port: number }> {
    const h = macHarness(t);
    const r = await h.run(['--print-url'], MAC);
    assert.equal(r.code, 0, r.stderr);
    const { port } = await h.running();
    const profile = join(h.d.deck.places.stateDir, 'browser-profile');
    return { h, app: installMacApp(h.d.platform.homeDir, profile, port), port };
  }

  test('installed as an app: the app is opened, no browser and no launch token', async (t) => {
    const { h, app, port } = await withApp(t);
    const opened: string[] = [];
    const open = (path: string): void => {
      opened.push(path);
      void connectTestPage(t, h.d, { port });
    };

    const r = await h.run([], { ...MAC, open });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(r.stderr, '');
    assert.deepEqual(opened, [app]);
    assert.deepEqual(h.edgeRuns(), []);
    assert.ok(!r.requests.some((one) => one.path === '/token'));
    assert.equal(h.d.deck.store.getKv('window_launching'), null);
  });

  test('installed as an app, while another command opens it: that one’s page is enough, whenever it connects', async (t) => {
    const { h, port } = await withApp(t);
    const { store } = h.d.deck;
    const opened: string[] = [];
    // Held by a command that lets go between this one's look at the pages and its next try.
    store.setKv('window_launching', `${'0'.repeat(16)} ${h.d.platform.clock.nowNs()}`);
    let looks = 0;
    const net = (own: Net): Net => ({
      ...own,
      async requestUnix(path, request) {
        const answer = await own.requestUnix(path, request);
        if (request.path === '/status' && store.getKv('window_launching') !== null) {
          looks += 1;
          // The command's own look, launchWindow's, then the one while the lock is held.
          if (looks === 3) {
            await connectTestPage(t, h.d, { port });
            store.deleteKv('window_launching');
          }
        }
        return answer;
      },
    });

    const r = await h.run([], { ...MAC, net, open: (path) => opened.push(path) });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(looks > 3, 'it looks again once it has the lock');
    assert.deepEqual(opened, []);
    assert.deepEqual(h.edgeRuns(), []);
  });

  test('installed as an app whose page does not connect: said, and the browser opens a window', async (t) => {
    const { h, app } = await withApp(t);
    const opened: string[] = [];

    const r = await h.run([], {
      ...MAC,
      env: { ...MAC.env, FAKE_EDGE_PAGE: 'once' },
      times: { pageMs: 15_000 },
      open: (path) => opened.push(path),
    });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(opened, [app]);
    assert.equal(
      r.stderr,
      "skydeck: skydeck's app was opened, but its window did not connect: opening another one; if the app shows an error, quit it (Cmd+Q)\n",
    );
    assert.equal(h.edgeRuns().length, 1);
  });

  for (const option of ['--new-secret', '--new-window']) {
    test(`installed as an app, ${option}: a window of the browser, with a launch token`, async (t) => {
      const { h } = await withApp(t);
      const env = { ...MAC.env, FAKE_EDGE_PAGE: 'once' };
      const opened: string[] = [];
      const open = (path: string): void => void opened.push(path);
      const r = await h.run([option], { ...MAC, env, open });
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(opened, []);
      assert.equal(h.edgeRuns().length, 1);
    });
  }

  test('a browser that is not there: named, with window.browser; exit 1, the server keeps running', async (t) => {
    const h = macHarness(t, '/nowhere/Chromium');

    const r = await h.run([], MAC);

    assert.equal(r.code, 1);
    assert.equal(
      r.stderr,
      `skydeck: Chromium was not found at /nowhere/Chromium; set window.browser to a Chromium-family browser in ${h.d.deck.places.configPath}, or open the window in any browser with skydeck window --print-url\n`,
    );
    assert.ok(typeof (await h.client().ping()) === 'object', 'the server keeps running');
  });

  test('a browser whose page does not connect: the line names the browser, not Edge', async (t) => {
    const h = macHarness(t);

    const r = await h.run([], { ...MAC, times: { pageMs: 1500 } });

    assert.equal(r.code, 1);
    assert.equal(
      r.stderr,
      'skydeck: msedge was started, but no window connected within 1.5 seconds; open the window in any browser with skydeck window --print-url\n',
    );
  });

  test('--help and usage errors name Google Chrome, not Edge, Windows or WSL', async (t) => {
    const h = macHarness(t);
    for (const [args, code] of [
      [['--help'], 0],
      [['--bogus'], 2],
      [['--stop', '--restart'], 2],
      [['--print-url', '--new-window'], 2],
      [['--shortcut'], 2],
      [['--remove-shortcut'], 2],
    ] as const) {
      const r = await h.run([...args], MAC);
      assert.equal(r.code, code);
      assert.match(r.stdout + r.stderr, /and a window of Google\nChrome when none is open/);
      assert.doesNotMatch(r.stdout + r.stderr, /Edge|Windows|WSL/);
    }
  });
});

describe('skydeck window: usage', () => {
  test('--help prints the usage; an unknown option or argument and the contradicting options are usage errors (exit 2)', async (t) => {
    const h = windowHarness(t);

    const help = await h.run(['--help']);
    assert.equal(help.code, 0);
    assert.match(
      help.stdout,
      /^skydeck window \[--print-url\] \[--new-window\] \[--restart\] \[--stop\] \[--new-secret\]\n/,
    );

    for (const args of [
      ['--bogus'],
      ['extra'],
      ['--stop', '--restart'],
      ['--stop', '--print-url'],
      ['--stop', '--new-secret'],
      ['--stop', '--new-window'],
      ['--print-url', '--new-window'],
    ]) {
      const r = await h.run(args);
      assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /^skydeck: /);
    }
    assert.deepEqual(h.started, []);
    assert.deepEqual(h.requests, []);
  });
});

// ---------------------------------------------------------------------------------------------
// The one command that starts Edge: kv window_launching (S2 5.1)

/** window_launching as a command writes it: `<16 hex> <taken ns> <pid> <process start> <boot id>`. */
function launchingValue(
  h: Harness,
  holder: { pid: number; procStart: number },
  takenNs: bigint,
): string {
  const bootId = h.d.platform.proc.bootId();
  assert.ok(bootId !== null);
  return `0123456789abcdef ${takenNs} ${holder.pid} ${holder.procStart} ${bootId}`;
}

describe('window_launching (S2 5.1: one command starts Edge at a time)', () => {
  test('held by a command that has ended: taken over at once, Edge started', async (t) => {
    const h = windowHarness(t);
    const ended = await h.liveProcess();
    ended.child.kill('SIGKILL');
    await once(ended.child, 'exit');
    assert.equal(
      pidLineState(
        { ...ended, bootId: h.d.platform.proc.bootId() ?? '' },
        h.d.platform.proc,
        h.d.platform.proc.bootId(),
      ),
      'dead',
    );
    const value = launchingValue(h, ended, h.d.platform.clock.nowNs());
    h.d.deck.store.setKv('window_launching', value);

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, times: { launchingMs: 60_000 } });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.ms < 30_000, `taken over at once, not after the 60 s (${r.ms} ms)`);
    assert.equal(h.edgeRuns().length, 1);
    assert.equal(h.d.deck.store.getKv('window_launching'), null, 'released at the end');
  });

  test('held longer than a launch can take (stale): taken over, Edge started', async (t) => {
    const h = windowHarness(t);
    const live = await h.liveProcess();
    const value = launchingValue(h, live, h.d.platform.clock.nowNs() - 60_000_000_000n);
    h.d.deck.store.setKv('window_launching', value);

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, times: { launchingMs: 45_000 } });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(h.edgeRuns().length, 1);
  });

  test('held by a live command whose page does not come: waits until the lock is stale, then starts Edge itself', async (t) => {
    const h = windowHarness(t);
    const live = await h.liveProcess();
    const first = await h.run(['--print-url']); // the server, so that the wait below is the lock's
    assert.equal(first.code, 0, first.stderr);
    h.d.deck.store.setKv('window_launching', launchingValue(h, live, h.d.platform.clock.nowNs()));
    const startedAt = performance.now();

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, times: { launchingMs: 2500 } });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(performance.now() - startedAt >= 2000, 'it waited for the other command');
    assert.equal(h.edgeRuns().length, 1, 'then started Edge itself');
  });

  test("held by a live command: done when that command's page connects — no token, no Edge", async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    const live = await h.liveProcess();
    const held = launchingValue(h, live, h.d.platform.clock.nowNs());
    h.d.deck.store.setKv('window_launching', held);
    const statuses = h.asked('GET', '/status').length;

    const pending = h.run([], { times: { launchingMs: 60_000 } });
    // The second look at the pages is the wait's own: the command waits for the other's page.
    await until(() => h.asked('GET', '/status').length >= statuses + 2, 'waiting', WAIT_MS);
    await keyPage(t, h);
    const r = await pending;

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
    assert.equal(h.edgeRuns().length, 0, 'Edge not started');
    assert.equal(
      h.d.deck.store.getKv('window_launching'),
      held,
      "the other command's lock is left as it is",
    );
  });

  test("--new-window is not done by another command's page: it waits for the lock, then starts Edge", async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    await keyPage(t, h);
    const live = await h.liveProcess();
    h.d.deck.store.setKv('window_launching', launchingValue(h, live, h.d.platform.clock.nowNs()));

    const r = await h.run(['--new-window'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { launchingMs: 2500 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.ok(r.ms >= 2000, `it waited for the lock (${r.ms} ms)`);
    assert.equal(h.edgeRuns().length, 1);
  });

  test('held by a command that cannot be judged (its /proc entry unreadable): it holds the lock until stale, nothing taken over on it', async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    const live = await h.liveProcess();
    h.d.deck.store.setKv('window_launching', launchingValue(h, live, h.d.platform.clock.nowNs()));
    const unreadable = (proc: Proc): Proc => ({
      ...proc,
      stat: (pid) => {
        if (pid === live.pid) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return proc.stat(pid);
      },
    });
    assert.equal(
      pidLineState(
        { pid: live.pid, procStart: live.procStart, bootId: h.d.platform.proc.bootId() ?? '' },
        unreadable(h.d.platform.proc),
        h.d.platform.proc.bootId(),
      ),
      'unknown',
    );
    live.child.kill('SIGKILL'); // dead in fact: only the unreadable entry keeps it "unknown"
    await once(live.child, 'exit');

    const r = await h.run([], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { launchingMs: 2500 },
      proc: unreadable,
    });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.ms >= 2000, `held until stale (${r.ms} ms)`);
    assert.equal(h.edgeRuns().length, 1);
  });

  test('a command releases only its own value: one taken over meanwhile is left as it is', async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']);
    assert.equal(first.code, 0, first.stderr);
    const live = await h.liveProcess();

    // The fake Edge only records: the command holds the lock for its whole page wait.
    const pending = h.run([], { times: { launchingMs: 1000, pageMs: 4000 } });
    await until(() => h.edgeRuns().length === 1, 'Edge started', WAIT_MS);
    const own = h.d.deck.store.getKv('window_launching');
    assert.ok(own !== null, 'the command holds the lock');
    await sleep(1200); // stale now: another command may take it over
    const other = launchingValue(h, live, h.d.platform.clock.nowNs());
    h.d.deck.store.setKv('window_launching', other);
    const r = await pending;

    assert.equal(r.code, 1, 'no page came');
    assert.equal(h.d.deck.store.getKv('window_launching'), other, 'the other one is left');
  });

  test('a value that does not parse holds nothing', async (t) => {
    const h = windowHarness(t);
    h.d.deck.store.setKv('window_launching', 'garbage');

    const r = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' }, times: { launchingMs: 60_000 } });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(h.edgeRuns().length, 1);
  });
});

describe('the test seam SKYDECK_TEST_WINDOW_TIMES (A31)', () => {
  test('a value that is not name=ms pairs of known names is refused in a sandbox, nothing started', async (t) => {
    const h = windowHarness(t);
    for (const bad of [
      'pageMs',
      'pageMs=x',
      'nope=10',
      'pageMs=10;reuseMs=1',
      'pageMs=99999999999',
    ]) {
      const r = await h.run([], { env: { SKYDECK_TEST_WINDOW_TIMES: bad } });
      assert.equal(r.code, 1, bad);
      assert.match(r.stderr, /^skydeck: SKYDECK_TEST_WINDOW_TIMES /, bad);
    }
    assert.deepEqual(h.started, []);
  });
});

// ---------------------------------------------------------------------------------------------
// A server that is starting can be found (ruled, server-findable): from its first step it holds
// the window_server lock; its server.json comes once its port is bound, before server.sock
// answers. The start seam SKYDECK_TEST_SERVE_START_DELAY_MS (A31) widens the time in which only
// the lock names it.

/** The start wait of the command that starts a server in these tests: short, so that a starter
 *  waiting for a server that is gone shows (review 2), and long enough for a start with the seam. */
const STARTER_MS = 12_000;

interface Starting {
  /** The command that started the server, not waited for. */
  done: Promise<Result>;
  /** The identity the lock names: the node process of `serve`. */
  pid: number;
  procStart: number;
}

/**
 * `skydeck window <args>` with the start seam set to `delayMs` for the server it starts; resolves
 * once that server holds the lock and has not written server.json: a server that is starting.
 */
async function startingServer(
  h: Harness,
  delayMs: number,
  args: string[] = ['--print-url'],
  env: Record<string, string> = {},
  more: Omit<RunOptions, 'env'> = {},
): Promise<Starting> {
  const done = h.run(args, {
    ...more,
    times: { startMs: STARTER_MS, ...more.times },
    env: { SKYDECK_TEST_SERVE_START_DELAY_MS: String(delayMs), ...env },
  });
  done.catch(() => {}); // awaited by the test; never an unhandled rejection meanwhile
  const deadline = performance.now() + WAIT_MS;
  for (;;) {
    const match = /^([0-9]+):([0-9]+):/.exec(h.d.deck.store.getKv('window_server') ?? '');
    if (match !== null) {
      assert.equal(h.server(), null, 'server.json is not written yet: the server is starting');
      return { done, pid: Number(match[1]), procStart: Number(match[2]) };
    }
    if (performance.now() > deadline) assert.fail('no server took the window_server lock');
    await sleep(20);
  }
}

/** The settled line (ruled, server-findable, review 2), on standard error. */
function stoppedLine(h: Harness): string {
  return `skydeck: the window's server stopped before this command could use it; run skydeck window again (its log: ${join(h.d.s.skydeckHome, 'state', 'server.log')})\n`;
}

/**
 * What the command that started a server may truthfully say when another command stopped that
 * server while it started (ruled, server-findable, review 2): its address (it was in time), that
 * the server stopped before it could use it, or that the server could not be asked any more — and
 * it says it before its start wait (startingServer's 12 s) is over: never "did not start".
 */
function assertTruthfulStarter(h: Harness, r: Result): void {
  const ok =
    r.code === 0 && /^http:\/\/127\.0\.0\.1:[0-9]+\/#t=[A-Za-z0-9_-]{43}\n$/.test(r.stdout);
  const stopped = r.code === 1 && r.stderr === stoppedLine(h);
  const gone =
    r.code === 1 &&
    /^skydeck: the window's server cannot be asked on \S+ \(E[A-Z]+\)\n$/.test(r.stderr);
  assert.ok(ok || stopped || gone, `code ${r.code}: ${r.stdout}${r.stderr}`);
  assert.ok(r.ms < STARTER_MS, `not after the start wait: ${r.ms} ms`);
}

/** A net whose GET /ping is refused: the command never gets to use the server it started. */
function pingsRefused(net: Net): Net {
  return {
    ...net,
    requestUnix: (path, request) =>
      request.path === '/ping'
        ? Promise.reject(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))
        : net.requestUnix(path, request),
  };
}

/** The lock's value naming `line`, as a server of this checkout writes it. */
function lockOf(
  h: Harness,
  line: { pid: number; procStart: number },
  checkout = REPOSITORY,
): string {
  return `${line.pid}:${line.procStart}:${h.d.platform.proc.bootId() ?? ''}:${checkout}`;
}

/** Whether no process with the identity `line` runs any more. */
function ended(line: { pid: number; procStart: number }): boolean {
  return !stillRuns(line.pid, line.procStart);
}

describe('a server that is starting is found by every command (ruled, server-findable)', () => {
  test('skydeck window while a server starts: it waits for that server and uses it — no second serve, one Edge, both exit 0', async (t) => {
    const h = windowHarness(t);
    const [ownFirst, ownSecond] = [ownAnswers(), ownAnswers()];
    const first = await startingServer(
      h,
      2000,
      [],
      { FAKE_EDGE_PAGE: 'once' },
      { net: ownFirst.net },
    );

    const second = await h.run([], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { pingMs: 20_000 },
      net: ownSecond.net,
    });
    const a = await first.done;

    assertOneServer(
      [
        [a, ownFirst],
        [second, ownSecond],
      ],
      first.pid,
    );
    assert.equal(h.started.filter(isServe).length, 1, 'one serve started, by the first');
    assert.equal(h.edgeRuns().length, 1, 'one Edge start');
  });

  test('skydeck window while a server starts and has not recorded itself within pingMs: the line saying so, exit 1, nothing started or signalled', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 4000);
    const serves = h.started.filter(isServe).length;

    const r = await h.run([], { times: { pingMs: 1000 } });

    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      `skydeck: the window's server (pid ${first.pid}) is starting and did not finish within 1 s; run skydeck window again, or skydeck window --restart to replace it\n`,
    );
    assert.equal(h.started.filter(isServe).length, serves, 'no serve started');
    assert.equal(h.edgeRuns().length, 0);
    assert.deepEqual(h.signals, []);
    assert.equal((await first.done).code, 0, 'the starting server finishes its start');
  });

  test('--stop while a server starts: waits for it to record itself, POST /shutdown, the orderly stop once its start is done — no signal', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 2000);

    const r = await h.run(['--stop'], { times: { pingMs: 20_000 } });
    assertTruthfulStarter(h, await first.done);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      "stopped skydeck's window server; 0 terminals in the window keep running\n",
    );
    assert.deepEqual(h.signals, []);
    assert.equal(h.asked('POST', '/shutdown').length, 1);
    assert.ok(ended(first), 'the server is gone');
    assert.equal(h.server(), null);
    assert.equal(h.d.deck.store.getKv('window_server'), null, 'its lock released: an orderly stop');
  });

  test(
    '--stop while a server starts and has not recorded itself within pingMs: SIGTERM to the identity its lock names, the orderly stop once its start is done',
    { skip: READS_PROC },
    async (t) => {
      const h = windowHarness(t);
      const first = await startingServer(h, 5000);

      const r = await h.run(['--stop'], { times: { pingMs: 1000, killMs: 30_000 } });
      assertTruthfulStarter(h, await first.done);

      assert.equal(r.code, 0, r.stderr);
      assert.equal(
        r.stdout,
        "stopped skydeck's window server; 0 terminals in the window keep running\n",
      );
      assert.deepEqual(
        h.signals.map(({ pid, signal }) => ({ pid, signal })),
        [{ pid: first.pid, signal: 'SIGTERM' }],
      );
      assert.ok(ended(first));
      assert.equal(
        h.d.deck.store.getKv('window_server'),
        null,
        'its lock released: an orderly stop',
      );
    },
  );

  test('--restart while a server starts: that server is stopped and a new one started, with the restart line', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 2000);

    const r = await h.run(['--restart', '--print-url'], { times: { pingMs: 20_000 } });
    assertTruthfulStarter(h, await first.done);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, restartLine(h));
    const now = h.server();
    assert.ok(now !== null);
    assert.notEqual(now.pid, first.pid, 'a new server');
    assert.ok(ended(first), 'the starting one is gone');
  });

  test('--new-secret while a server starts: that server is gone before the key changes; then a new key and server', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 2000);
    // What the store and /proc say, every 20 ms, until the command is done.
    const samples: { secret: string | null; alive: boolean }[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        samples.push({ secret: h.d.deck.store.getKv('window_secret'), alive: !ended(first) });
        await sleep(20);
      }
    })();

    const r = await h.run(['--new-secret', '--print-url'], { times: { pingMs: 20_000 } });
    sampling = false;
    await sampler;
    assertTruthfulStarter(h, await first.done);

    assert.equal(r.code, 0, r.stderr);
    const old = samples.find((sample) => sample.alive && sample.secret !== null)?.secret;
    assert.ok(old !== undefined, 'the starting server made a key');
    for (const sample of samples) {
      if (sample.alive && sample.secret !== null) {
        assert.equal(sample.secret, old, 'no new key while that server lives');
      }
    }
    const secret = h.d.deck.store.getKv('window_secret');
    assert.ok(secret !== null && secret !== old, 'a new key');
    assert.ok(ended(first));
    assert.notEqual(h.server()?.pid, first.pid);
  });

  for (const how of ['alive', 'unknown'] as const) {
    test(`--new-secret with a server ${how === 'alive' ? 'started' : 'that cannot be judged appearing'} between the stop and the replace: the key and the alarm stay, exit 1, nothing started or signalled`, async (t) => {
      const h = windowHarness(t);
      const live = await h.liveProcess();
      const store = h.d.deck.store;
      store.setKv('window_secret', 'A'.repeat(43));
      store.setKv('window_alarm', '1794474000000000000');
      // The lock names `live` with another process start (dead) until the command's stop has
      // judged it; at that moment a server takes the lock: `live`, as it is.
      store.setKv('window_server', lockOf(h, { pid: live.pid, procStart: live.procStart + 1 }));
      let taken = false;
      const proc = (base: Proc): Proc => ({
        ...base,
        stat: (pid) => {
          if (pid === live.pid && taken && how === 'unknown') {
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          }
          const stat = base.stat(pid);
          if (pid === live.pid && !taken) {
            taken = true;
            store.setKv('window_server', lockOf(h, live));
          }
          return stat;
        },
      });

      const r = await h.run(['--new-secret'], { proc });

      assert.equal(r.code, 1);
      assert.equal(
        r.stderr,
        how === 'alive'
          ? `skydeck: skydeck's key was not replaced: a window server (pid ${live.pid}) started meanwhile; run skydeck window --new-secret again\n`
          : `skydeck: skydeck's key was not replaced: cannot tell whether the window's server (pid ${live.pid}) still runs: the boot id or its /proc entry cannot be read\n`,
      );
      assert.ok(taken, 'the server came between the stop and the replace');
      assert.equal(store.getKv('window_secret'), 'A'.repeat(43), 'the key stays');
      assert.equal(store.getKv('window_alarm'), '1794474000000000000', 'the alarm stays');
      assert.deepEqual(h.started, []);
      assert.deepEqual(h.signals, []);
    });
  }

  test('doctor while a server starts: it waits for it to record itself and reports it — running, or still starting once it answers', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 2000);

    const r = await h.exec(['doctor']);
    assert.equal((await first.done).code, 0, 'nothing stopped it');

    assert.match(
      r.stdout,
      new RegExp(
        `^info +the window's server (runs: pid ${first.pid}, from |\\(pid ${first.pid}\\) is starting, from )`,
        'm',
      ),
    );
    assert.doesNotMatch(r.stdout, /no window server runs/);
  });

  test('doctor with a live holder of the lock that never records itself: the line saying it is starting, after the ping wait', async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']); // a database, a key: the window has been used
    assert.equal(first.code, 0, first.stderr);
    const stop = await h.run(['--stop']);
    assert.equal(stop.code, 0, stop.stderr);
    const live = await h.liveProcess();
    h.d.deck.store.setKv('window_server', lockOf(h, live));

    const r = await h.exec(['doctor']);

    const log = join(h.d.s.skydeckHome, 'state', 'server.log');
    assert.ok(
      r.stdout.includes(
        `the window's server (pid ${live.pid}) is starting and did not finish within 5 s (it holds the window_server lock and has not answered yet); see ${log}; skydeck window --restart stops it\n`,
      ),
      r.stdout,
    );
    assert.doesNotMatch(r.stdout, /no window server runs/);
    assert.deepEqual(h.signals, []);
  });

  test('uninstall while a server starts: the server is stopped', async (t) => {
    const h = windowHarness(t);
    const first = await startingServer(h, 2000);

    const r = await h.exec(['uninstall']);
    assertTruthfulStarter(h, await first.done);

    assert.ok(
      r.stdout.includes(
        "stopped skydeck's window server; 0 terminals in the window keep running\n",
      ),
      `${r.stdout}${r.stderr}`,
    );
    assert.ok(ended(first));
    assert.deepEqual(h.signals, []);
  });

  for (const stopper of [['window', '--stop'], ['uninstall']]) {
    test(`${stopper.join(' ')} during another command's start, which never got to use that server: the starter ends at once with the line that the server stopped before it could use it`, async (t) => {
      const h = windowHarness(t);
      const first = await startingServer(h, 2000, ['--print-url'], {}, { net: pingsRefused });

      const stop = await h.exec(stopper, { times: { pingMs: 20_000 } });
      const a = await first.done;

      assert.ok(
        stop.stdout.includes(
          "stopped skydeck's window server; 0 terminals in the window keep running\n",
        ),
        `${stop.stdout}${stop.stderr}`,
      );
      assert.equal(a.code, 1);
      assert.equal(a.stdout, '');
      assert.equal(a.stderr, stoppedLine(h));
      const lag = a.startedAt + a.ms - (stop.startedAt + stop.ms);
      assert.ok(lag < 5000, `at once after the stop, not after the start wait: ${lag} ms`);
      assert.ok(ended(first));
    });
  }

  test('a dead holder of the lock without server.json is no server: --stop says so; skydeck window starts one, which takes the lock over', async (t) => {
    const h = windowHarness(t);
    const live = await h.liveProcess();
    live.child.kill('SIGKILL');
    await once(live.child, 'exit');
    h.d.deck.store.setKv('window_server', lockOf(h, live));

    const stop = await h.run(['--stop']);
    assert.equal(stop.code, 0, stop.stderr);
    assert.equal(stop.stdout, "the window's server is not running\n");
    const r = await h.run(['--print-url']);

    assert.equal(r.code, 0, r.stderr);
    const json = h.server();
    assert.ok(json !== null);
    assert.equal(h.d.deck.store.getKv('window_server'), lockOf(h, json, json.checkout));
    assert.deepEqual(h.signals, []);
  });

  test('a holder of the lock that cannot be judged, without server.json: --stop and skydeck window cannot tell — exit 1, nothing signalled or started', async (t) => {
    const h = windowHarness(t);
    const live = await h.liveProcess();
    h.d.deck.store.setKv('window_server', lockOf(h, live));
    const unreadable = (proc: Proc): Proc => ({
      ...proc,
      stat: (pid) => {
        if (pid === live.pid) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return proc.stat(pid);
      },
    });

    for (const args of [['--stop'], [], ['--new-secret']]) {
      const r = await h.run(args, { proc: unreadable });
      assert.equal(r.code, 1, args.join(' '));
      assert.equal(
        r.stderr,
        `skydeck: cannot tell whether the window's server (pid ${live.pid}) still runs: the boot id or its /proc entry cannot be read\n`,
      );
    }
    assert.deepEqual(h.started, []);
    assert.deepEqual(h.signals, []);
    assert.equal(h.d.deck.store.getKv('window_server'), lockOf(h, live), 'nothing taken over');
  });
});

/**
 * A page that comes back as a window does after its server restarted, on its own schedule: once a
 * server other than `oldPid` has written server.json, ONE upgrade in mode key with the stored
 * secret every `everyMs` — the page's longest retry interval is 5 s (S2 6.3) — until one is not
 * refused with 503. `tries` records the outcome of each. Closed when the test ends.
 */
function pageOnItsSchedule(
  t: TestContext,
  h: Harness,
  oldPid: number,
  everyMs: number,
): { done: Promise<Presented>; tries: string[] } {
  const tries: string[] = [];
  const done = (async (): Promise<Presented> => {
    const deadline = performance.now() + 4 * WAIT_MS;
    let json = h.server();
    while (json === null || json.pid === oldPid) {
      if (performance.now() > deadline) assert.fail('no new server to reconnect to');
      await sleep(50);
      json = h.server();
    }
    const secret = h.d.deck.store.getKv('window_secret');
    assert.ok(secret !== null);
    for (;;) {
      const presented = await present(json.port, bytesOf(secret), 'key', 0);
      tries.push(outcomeOf(presented));
      if (presented.outcome !== 'refused' || presented.status !== 503) return presented;
      if (performance.now() > deadline) assert.fail(`never welcomed: ${tries.join(', ')}`);
      await sleep(everyMs);
    }
  })();
  t.after(async () => {
    const presented = await done.catch(() => null);
    if (presented?.outcome === 'welcome') presented.ws.terminate();
  });
  return { done, tries };
}

describe('a server that answers but has not finished its start (ruled, server-findable, 10:16Z)', () => {
  test('--restart with a window open whose page tries again only every 5 s, while the new server still starts: with the design’s 7 s the page comes back — "already open", no token, no Edge', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    // The server gives its python3 check 5 s: its start ends at least 5 s after server.json, so
    // the page's first try meets the start and its next one comes 5 s later.
    slowServerStart(h, 12);
    const page = pageOnItsSchedule(t, h, old.pid, 5000);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 7000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'skydeck window: a window is already open\n');
    assert.equal((await page.done).outcome, 'welcome');
    assert.equal(
      page.tries[0],
      'refused 503',
      `its first try met the start: ${page.tries.join(', ')}`,
    );
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
  });

  test('--restart --new-window with a window open while the new server still starts: no wait for the start (it waits for no page either) — a token and Edge at once', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    slowServerStart(h, 12); // the start goes on at least 5 s after server.json
    await noPageRecorded(h);

    const r = await h.run(['--restart', '--new-window'], { env: { FAKE_EDGE_PAGE: 'once' } });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(h.edgeRuns().length, 2);
    const stop = r.requests.findIndex((q) => q.method === 'POST' && q.path === '/shutdown');
    const token = r.requests.findIndex((q) => q.method === 'POST' && q.path === '/token');
    assert.ok(stop >= 0 && token > stop);
    assert.deepEqual(
      r.requests.slice(stop + 1, token).filter((q) => q.path === '/status'),
      [],
      'the new server was not asked whether its start is done',
    );
  });

  test('--restart onto a server of an older build, whose /status says nothing of `starting`: done when it answers — no wait for its start', async (t) => {
    const h = windowHarness(t);
    // The fake serve answers /status without `starting`, as a server before this field does.
    await h.fakeServe({ FAKE_SERVE_CHECKOUT: FAKE_ROOT, FAKE_SERVE_PAGES: '2' });

    const r = await h.run(['--restart'], {
      appRoot: FAKE_ROOT,
      times: { startMs: 30_000, reconnectMs: 500, pageMs: 500 },
    });

    // The new (fake) server's pages do not come back and its Edge page never connects: what must
    // not happen is a wait of the 30 s start wait for a server that cannot say it is starting.
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /Edge was started, but no window connected within/);
    assert.ok(r.ms < 15_000, `no wait for a start: ${r.ms} ms`);
    const statuses = r.requests.filter((q) => q.method === 'GET' && q.path === '/status');
    for (const look of statuses) {
      assert.equal((look.answer?.body as { starting?: unknown }).starting, undefined);
    }
  });

  test('doctor while a server finishes its start and the link of an earlier server points at a socket that is gone (as after a WSL restart): info, not the problem', async (t) => {
    const h = windowHarness(t);
    mkdirSync(h.d.files.dir, { recursive: true, mode: 0o700 });
    const gone = join(h.d.s.root, 'an-earlier-boot', '1_interop');
    symlinkSync(gone, h.d.files.interop);
    slowServerStart(h, 8);
    const url = await h.run(['--print-url']); // done once the server answers; its start goes on
    assert.equal(url.code, 0, url.stderr);

    const r = await h.exec(['doctor']);

    assert.ok(
      r.stdout.includes(
        `info     ${h.d.files.interop} -> ${gone} points at nothing that answers yet: the window's server is starting and points it again\n`,
      ),
      r.stdout,
    );
    assert.doesNotMatch(r.stdout, /points at nothing that answers: Windows programs/);
  });

  test('doctor with a server of an older build, whose /status says nothing of `starting`: it runs, and its missing interop link is a problem as before', async (t) => {
    const h = windowHarness(t);
    const first = await h.run(['--print-url']); // a database and a key: the window has been used
    assert.equal(first.code, 0, first.stderr);
    const stop = await h.run(['--stop']);
    assert.equal(stop.code, 0, stop.stderr);
    const fake = await h.fakeServe({ FAKE_SERVE_CHECKOUT: REPOSITORY });

    const r = await h.exec(['doctor']);

    assert.match(
      r.stdout,
      new RegExp(`^info +the window's server runs: pid ${fake.pid}, from `, 'm'),
    );
    assert.doesNotMatch(r.stdout, /is starting/);
    assert.match(
      r.stdout,
      /^problem +\S+\/interop does not exist although the window's server runs/m,
    );
  });

  test('--restart with a window open while the new server still starts after writing server.json: the wait for the page counts from the end of the start — "already open", no token, no Edge', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    const old = h.server();
    assert.ok(old !== null);
    slowServerStart(h); // the new server's start goes on for 3 s after it answers
    const back = reconnectingPage(t, h, old.pid);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { reconnectMs: 1000 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'skydeck window: a window is already open\n');
    assert.equal((await back).outcome, 'welcome');
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
    assert.equal(h.edgeRuns().length, 1, 'Edge not started again');
  });

  test('--restart with a window open while the new server is still starting when the start wait is over: it goes on — a token, Edge, whose page waits out the 503', async (t) => {
    const h = windowHarness(t);
    const first = await h.run([], { env: { FAKE_EDGE_PAGE: 'once' } });
    assert.equal(first.code, 0, first.stderr);
    // The server gives its python3 check 5 s: its start ends at least 5 s after it answers, which
    // is after the 4 s start wait begun before it was started.
    slowServerStart(h, 12);
    await noPageRecorded(h);

    const r = await h.run(['--restart'], {
      env: { FAKE_EDGE_PAGE: 'once' },
      times: { startMs: 4000, reconnectMs: 500 },
    });

    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, SUCCESS);
    assert.equal(tokensAsked(r).length, 1);
    assert.equal(h.edgeRuns().length, 2);
    // Every /status of the new server before the token said it was starting: the command went on.
    const stop = r.requests.findIndex((q) => q.method === 'POST' && q.path === '/shutdown');
    const token = r.requests.findIndex((q) => q.method === 'POST' && q.path === '/token');
    assert.ok(stop >= 0 && token > stop);
    const looks = r.requests
      .slice(stop + 1, token)
      .filter((q) => q.method === 'GET' && q.path === '/status');
    assert.ok(looks.length > 0, 'it looked whether the start was done');
    for (const look of looks) {
      assert.equal((look.answer?.body as { starting?: unknown }).starting, true);
    }
  });

  test('doctor while a server finishes its start after writing server.json: "is starting" (info); the interop link it has not made yet is no problem', async (t) => {
    const h = windowHarness(t);
    slowServerStart(h, 8);
    const url = await h.run(['--print-url']); // done once the server answers; its start goes on
    assert.equal(url.code, 0, url.stderr);
    const json = h.server();
    assert.ok(json !== null);

    const r = await h.exec(['doctor']);

    assert.match(
      r.stdout,
      new RegExp(`^info +the window's server \\(pid ${json.pid}\\) is starting, from `, 'm'),
    );
    assert.doesNotMatch(r.stdout, /does not exist although the window's server runs/);
    assert.match(r.stdout, /interop does not exist yet: the window's server makes it/);
    // window.keepAlive is off in this sandbox: no keep-alive will run, starting or not.
    assert.match(r.stdout, /^problem +WSL is not kept running while the window has a server/m);
  });

  for (const distro of [true, false]) {
    test(
      `doctor while a server finishes its start, with window.keepAlive "wsl" and ${distro ? 'WSL_DISTRO_NAME set: its keep-alive is starting — info' : 'no WSL_DISTRO_NAME: its keep-alive failed — the problem, also while it starts'} (by the server's own word)`,
      { skip: onMac('a server on a Mac runs no keep-alive') },
      async (t) => {
        const h = windowHarness(t, { keepAlive: 'wsl' });
        slowServerStart(h, 8);
        const url = await h.run(['--print-url'], {
          env: distro ? { WSL_DISTRO_NAME: 'skydeck-test' } : { WSL_DISTRO_NAME: undefined },
        }); // done once the server answers; its start goes on
        assert.equal(url.code, 0, url.stderr);
        const state = (await h.client().status()).keepAlive.state;
        assert.equal(state, distro ? 'starting' : 'failed');

        const r = await h.exec(['doctor']);

        const info =
          /^info +keep-alive: not confirmed yet: the window's server is starting, and its first check starts the keep-alive or takes over one that still runs$/m;
        if (distro) {
          assert.match(r.stdout, info);
          assert.doesNotMatch(r.stdout, /WSL is not kept running while the window has/);
        } else {
          assert.doesNotMatch(r.stdout, info);
          assert.match(
            r.stdout,
            /^problem +WSL is not kept running while the window has a server \(.*the keep-alive failed: WSL_DISTRO_NAME is not set/m,
          );
        }
      },
    );
  }
});

// ---------------------------------------------------------------------------------------------
// The second window after a cold start (plan C20, task 81): the server that found the pages mark
// at its start expects the old window back and says so in GET /status (`windowExpectedMs`); every
// command that would open a window waits for that deadline. The server is the fake serve of the
// fixture checkout, which the command runs from (so it is "ours"); its fake Edge opens no page
// (the fake serve listens on no port), so a command that opens a window ends after `pageMs`.

const WAITING =
  'skydeck: waiting up to 7 s for the open window to come back; --new-window opens one now\n';
const NOT_CONNECTED = /^skydeck: Edge was started, but no window connected within /m;
/** The command runs from the fake serve's checkout: the server it finds is of its checkout and build. */
const OURS: RunOptions = { appRoot: FAKE_ROOT, times: { pageMs: 300 } };

type StatusBody = { pages?: unknown; starting?: unknown; windowExpectedMs?: unknown };

/**
 * How many times the commands started Edge, counted where they start it (the platform's
 * processes): the fake Edge's own record may come after a command that does not wait for its page
 * has ended.
 */
function edgeStarts(h: Harness): number {
  return h.started.filter((program) => !isServe(program)).length;
}

/** A fake serve of the fixture checkout with `env`, once it is ready. */
function expecting(h: Harness, env: Record<string, string>): Promise<ChildProcess> {
  return h.fakeServe({ FAKE_SERVE_CHECKOUT: FAKE_ROOT, ...env });
}

/** The answers to the GET /status of `requests` before the first POST /token (all without one). */
function statusesBeforeToken(requests: readonly Request[]): StatusBody[] {
  const token = requests.findIndex((q) => q.method === 'POST' && q.path === '/token');
  return requests
    .slice(0, token < 0 ? requests.length : token)
    .filter((q) => q.method === 'GET' && q.path === '/status')
    .map((q) => (q.answer?.body ?? {}) as StatusBody);
}

function expects(status: StatusBody | undefined): boolean {
  return typeof status?.windowExpectedMs === 'number' && status.windowExpectedMs > 0;
}

/**
 * The command waited while the server expected a window and went on at the server's word: looks
 * that said so (the one look of stage A and at least one of the wait), then one that said null,
 * and no token before it. `alone`: no other command holds `window_launching`, so nothing asks
 * between that look and the token — the command went on AT it (with another command it may wait
 * for that one's page meanwhile).
 */
function assertWaitedForTheServer(
  requests: readonly Request[],
  { what = '', alone = true }: { what?: string; alone?: boolean } = {},
): void {
  const looks = statusesBeforeToken(requests);
  const end = looks.findIndex((status) => !expects(status));
  assert.ok(
    end >= 2,
    `${what} looked again while the server expected a window: ${JSON.stringify(looks)}`,
  );
  assert.equal(looks[end]?.windowExpectedMs, null, `${what} went on at the server's word`);
  if (alone) {
    assert.equal(end, looks.length - 1, `${what} went on at once: ${JSON.stringify(looks)}`);
  }
}

/** A request of ownRequests, with when its answer came (performance.now()). */
interface TimedRequest extends Request {
  answeredMs: number | null;
}

/** A net that records the control requests of one run only: `r.requests` of two runs at once mix. */
function ownRequests(): { net: (net: Net) => Net; requests: TimedRequest[] } {
  const requests: TimedRequest[] = [];
  return {
    requests,
    net: (base) => ({
      ...base,
      async requestUnix(path, request) {
        const entry: TimedRequest = {
          method: request.method,
          path: request.path,
          body: request.body,
          answer: null,
          atMs: performance.now(),
          answeredMs: null,
        };
        requests.push(entry);
        const answer = await base.requestUnix(path, request);
        entry.answer = answer;
        entry.answeredMs = performance.now();
        return answer;
      },
    }),
  };
}

describe('the second window after a cold start: the server expects the old window back (plan C20)', () => {
  // With its two parameters swapped (newWindow, oldMayReturn) the plain command would not wait:
  // this case fails then.
  test('the old window comes back while the server expects it: C20’s line once, "a window is already open" — no token, Edge not run', async (t) => {
    const h = windowHarness(t);
    await expecting(h, {
      FAKE_SERVE_WINDOW_EXPECTED_MS: '20000',
      FAKE_SERVE_PAGES_AFTER: '1000:1',
    });

    const r = await h.run([], OURS);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, ALREADY_OPEN);
    assert.equal(r.stderr, WAITING);
    assert.deepEqual(tokensAsked(r), [], 'no token minted');
    assert.equal(edgeStarts(h), 0, 'Edge not run');
    const looks = statusesBeforeToken(r.requests);
    assert.ok(looks.filter(expects).length >= 2, `it looked again: ${JSON.stringify(looks)}`);
    assert.equal(looks.at(-1)?.pages, 1, 'done at the page');
  });

  test('the old window does not come back: Edge once, only after the server’s deadline', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: '3000' });

    const r = await h.run([], OURS);

    assert.equal(r.code, 1, r.stderr);
    assert.ok(r.stderr.startsWith(WAITING), r.stderr);
    assert.equal(r.stderr.split(WAITING).length, 2, 'the line once');
    assert.match(r.stderr, NOT_CONNECTED);
    assert.equal(edgeStarts(h), 1, 'Edge once');
    assert.equal(tokensAsked(r).length, 1);
    assertWaitedForTheServer(r.requests);
  });

  test('a server still starting: the wait goes through its start (7,000 ms left while it lasts) and then its count-down', async (t) => {
    const h = windowHarness(t);
    await expecting(h, {
      FAKE_SERVE_STARTING_MS: '3000',
      FAKE_SERVE_WINDOW_EXPECTED_MS: '1000',
    });

    const r = await h.run([], OURS);

    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stderr.split(WAITING).length, 2, `the line once: ${r.stderr}`);
    assert.equal(edgeStarts(h), 1);
    const looks = statusesBeforeToken(r.requests);
    const starting = looks.findIndex((s) => s.starting === true && s.windowExpectedMs === 1000);
    const counting = looks.findIndex(
      (s) => s.starting === false && expects(s) && Number(s.windowExpectedMs) < 1000,
    );
    assert.ok(
      starting >= 0 && counting > starting,
      `the start, then the count-down: ${JSON.stringify(looks)}`,
    );
    assertWaitedForTheServer(r.requests);
  });

  test('a server still starting with windowExpectedMs set, though at 0: it waits until the start is done, then goes on', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_STARTING_MS: '2500', FAKE_SERVE_WINDOW_EXPECTED_MS: 'json:0' });

    const r = await h.run([], OURS);

    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stderr.split(WAITING).length, 2, `the line once: ${r.stderr}`);
    const looks = statusesBeforeToken(r.requests);
    assert.ok(looks.filter((s) => s.starting === true).length >= 2, JSON.stringify(looks));
    assert.equal(looks.at(-1)?.starting, false, 'it went on once the start was done');
    assert.equal(
      looks.filter((s) => s.starting === false).length,
      1,
      `at the first look that said so: ${JSON.stringify(looks)}`,
    );
  });

  test('a server whose start never ends, with the mark: the command’s own bound still ends the wait', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_STARTING_MS: '600000', FAKE_SERVE_WINDOW_EXPECTED_MS: '7000' });

    const r = await h.run([], { ...OURS, times: { pageMs: 300, startMs: 800, reconnectMs: 700 } });

    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stderr.split(WAITING).length, 2, `the line once: ${r.stderr}`);
    assert.match(r.stderr, NOT_CONNECTED);
    assert.equal(edgeStarts(h), 1, 'a window is opened: the user is never left without one');
    assert.ok(r.ms < 60_000, `no longer than its bound (${r.ms} ms)`);
    assert.equal(statusesBeforeToken(r.requests).at(-1)?.starting, true, 'still starting');
  });

  test('a server that never stops expecting a window: the command waits at most the start wait and the 7 s, then opens one', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: '120000' });

    const r = await h.run([], {
      ...OURS,
      times: { pageMs: 300, startMs: 1200, reconnectMs: 800 },
    });

    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stderr.split(WAITING).length, 2, `the line once: ${r.stderr}`);
    assert.match(r.stderr, NOT_CONNECTED);
    assert.equal(edgeStarts(h), 1, 'a window is opened: the user is never left without one');
    // From stage A's look (the first GET /status, sent before the wait arms its timer: no stall
    // in between can make the time shorter) to the token: the bound is startMs AND reconnectMs
    // (two different values, so neither alone passes); 2 ms for the timers' rounding to a ms.
    const looks = r.requests.filter((q) => q.method === 'GET' && q.path === '/status');
    const token = r.requests.find((q) => q.method === 'POST' && q.path === '/token');
    assert.ok(looks.length >= 2 && looks[0] !== undefined && token !== undefined);
    const waited = token.atMs - looks[0].atMs;
    assert.ok(waited >= 2000 - 2, `it waited its bound of 2,000 ms (${waited} ms)`);
    assert.ok(r.ms < 60_000, `and no longer (${r.ms} ms)`);
    assert.ok(expects(statusesBeforeToken(r.requests).at(-1)), 'the server still expected one');
  });

  test('--new-window: no wait for the expected window — no line, Edge at once', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: '120000' });

    const r = await h.run(['--new-window'], OURS);

    assert.equal(r.code, 1, r.stderr);
    assert.ok(!r.stderr.includes(WAITING), r.stderr);
    assert.match(r.stderr, NOT_CONNECTED);
    assert.equal(edgeStarts(h), 1);
    assert.ok(r.ms < 60_000, `no wait (${r.ms} ms)`);
    const status = await h.client().status();
    assert.ok(
      typeof status.windowExpectedMs === 'number' && status.windowExpectedMs > 60_000,
      `the server still expects the window: ${String(status.windowExpectedMs)}`,
    );
  });

  test('--new-secret: no wait, even though the new server’s mark says a window is expected (the old pages cannot come back with the old key)', async (t) => {
    const h = windowHarness(t);

    // No server runs: the command starts the fake serve of its checkout, with its environment.
    const r = await h.run(['--new-secret'], {
      ...OURS,
      env: { FAKE_SERVE_WINDOW_EXPECTED_MS: '120000' },
    });

    assert.equal(r.code, 1, r.stderr);
    assert.ok(!r.stderr.includes(WAITING), r.stderr);
    assert.match(r.stderr, NOT_CONNECTED);
    assert.equal(edgeStarts(h), 1);
    assert.equal(tokensAsked(r).length, 1);
    assert.ok(r.ms < 60_000, `no wait (${r.ms} ms)`);
    assert.ok(
      statusesBeforeToken(r.requests).some(expects),
      'the server expected a window when the command looked',
    );
  });

  test('the wait is the server’s fact: a second skydeck window started while the first waits takes the time the server has left, and neither opens a window before its deadline', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: '4000' });
    const a = ownRequests();
    const b = ownRequests();

    const first = h.run([], { ...OURS, net: a.net });
    // Once the server has answered the first command's first look, so that the second's comes
    // at least 1.2 s after the server counted the first one's.
    await until(
      () => a.requests.some((q) => q.path === '/status' && q.answer !== null),
      'the first command looked',
      WAIT_MS,
    );
    await sleep(1200);
    const second = h.run([], { ...OURS, net: b.net });
    const [ra, rb] = await Promise.all([first, second]);

    for (const [r, requests, name] of [
      [ra, a.requests, 'the first'],
      [rb, b.requests, 'the second'],
    ] as const) {
      assert.equal(r.code, 1, `${name}: ${r.stderr}`);
      assert.ok(r.stderr.startsWith(WAITING), `${name}: ${r.stderr}`);
      assert.equal(r.stderr.split(WAITING).length, 2, `${name}: the line once`);
      assertWaitedForTheServer(requests, { what: name, alone: false });
    }
    // The server counted each first look between its request and its answer: the time between the
    // two counts lies between the gap of those windows and their span, whatever the load (and the
    // rounding up to a whole ms moves each answer by less than 1).
    const firstLook = (requests: readonly TimedRequest[]) => {
      const look = requests.find((q) => q.method === 'GET' && q.path === '/status');
      assert.ok(look?.answer != null && look.answeredMs !== null, 'a first look, answered');
      const left = (look.answer.body as StatusBody).windowExpectedMs;
      assert.ok(typeof left === 'number', JSON.stringify(look.answer.body));
      return { left, sentMs: look.atMs, answeredMs: look.answeredMs };
    };
    const fa = firstLook(a.requests);
    const fb = firstLook(b.requests);
    const least = fb.sentMs - fa.answeredMs;
    const most = fb.answeredMs - fa.sentMs;
    assert.ok(least >= 1200, `the second looked 1.2 s after the first was answered (${least} ms)`);
    assert.ok(
      fb.left <= fa.left - least + 1 && fb.left >= fa.left - most - 1,
      `the second took what the server had left: ${fa.left} ms, then ${fb.left} ms, ${least} to ${most} ms later`,
    );
  });

  test('no window expected — none reported (a server before stage C), null or 0: no line, no wait, Edge at once', async (t) => {
    const h = windowHarness(t);
    for (const expected of [undefined, 'json:null', 'json:0']) {
      await expecting(h, expected === undefined ? {} : { FAKE_SERVE_WINDOW_EXPECTED_MS: expected });

      const r = await h.run([], OURS);

      const what = String(expected);
      assert.equal(r.code, 1, `${what}: ${r.stderr}`);
      assert.ok(!r.stderr.includes(WAITING), `${what}: ${r.stderr}`);
      assert.match(r.stderr, NOT_CONNECTED, what);
      const looks = statusesBeforeToken(r.requests).length;
      assert.ok(looks <= 2, `${what}: stage A's look and at most one more (${looks})`);
      const stop = await h.run(['--stop']);
      assert.equal(stop.code, 0, stop.stderr);
    }
    assert.equal(edgeStarts(h), 3);
  });

  test('a windowExpectedMs the client cannot read (a text, a fraction, below 0, true): an answer that cannot be read — exit 1, no token, Edge not run', async (t) => {
    const h = windowHarness(t);
    for (const expected of ['json:"3000"', 'json:2.5', 'json:-1', 'json:true', 'json:{}']) {
      await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: expected });

      const r = await h.run([], OURS);

      assert.equal(r.code, 1, expected);
      assert.equal(
        r.stderr,
        "skydeck: the window's server gave an answer to GET /status that cannot be read\n",
        expected,
      );
      const stop = await h.run(['--stop']);
      assert.equal(stop.code, 0, stop.stderr);
    }
    assert.equal(edgeStarts(h), 0);
    assert.deepEqual(h.asked('POST', '/token'), []);
  });

  test('the fake serve refuses a timing option of another form, so that a typo cannot pass as "no wait"', async (t) => {
    const h = windowHarness(t);
    for (const [name, value] of [
      ['FAKE_SERVE_WINDOW_EXPECTED_MS', '3s'],
      ['FAKE_SERVE_WINDOW_EXPECTED_MS', 'json:{'],
      ['FAKE_SERVE_STARTING_MS', '-1'],
      ['FAKE_SERVE_PAGES_AFTER', '1000'],
    ] as const) {
      const child = spawn(FAKE_SERVE, ['serve'], {
        env: h.d.s.env({
          SKYDECK_NODE: process.execPath,
          FAKE_SERVE_CHECKOUT: FAKE_ROOT,
          [name]: value,
        }),
        cwd: '/',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      h.own(child);
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
      const [code] = (await once(child, 'close')) as [number | null];

      assert.equal(code, 2, `${name}=${value}: ${err}`);
      assert.match(err, new RegExp(`fake-serve: ${name} is not `), `${name}=${value}`);
      assert.ok(!out.split('\n').includes('ready'), `${name}=${value}: never ready`);
    }
  });

  test('the client reads windowExpectedMs as the server sends it, and leaves out what an older server does not send', async (t) => {
    const h = windowHarness(t);
    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: '120000' });
    const expected = (await h.client().status()).windowExpectedMs;
    assert.ok(
      typeof expected === 'number' && expected > 60_000 && expected <= 120_000,
      String(expected),
    );
    const stop = await h.run(['--stop']);
    assert.equal(stop.code, 0, stop.stderr);

    await expecting(h, { FAKE_SERVE_WINDOW_EXPECTED_MS: 'json:null' });
    assert.equal((await h.client().status()).windowExpectedMs, null);
    assert.equal((await h.run(['--stop'])).code, 0);

    await expecting(h, {});
    assert.ok(!Object.hasOwn(await h.client().status(), 'windowExpectedMs'), 'absent stays absent');
  });
});
