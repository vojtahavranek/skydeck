// server.sock (S2 8.3, 15.1): the server's control handler and the command line's client, over a
// real unix socket in a runtime directory of mode 0o700; the clock is the test platform's fake.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { linkSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { SkydeckError } from '../../src/platform/errors.ts';
import type { HttpListener, Net } from '../../src/platform/types.ts';
import { createTokens, isNonce, pageProof, raiseAlarm } from '../../src/window/auth.ts';
import type { Tokens } from '../../src/window/auth.ts';
import { controlClient, ServerAbsentError } from '../../src/window/client.ts';
import type { ControlClient } from '../../src/window/client.ts';
import { controlHandler } from '../../src/window/control.ts';
import type { ControlDeps, ControlLaunch } from '../../src/window/control.ts';
import { digestEnvironment } from '../../src/window/env-compare.ts';
import type {
  EnvDigestAnswer,
  LaunchAnswer,
  NewRequest,
  PingAnswer,
  RestoreRequest,
  RestoreStreamLine,
  StatusAnswer,
} from '../../src/window/protocol.ts';
import { prepareRuntimeDir, runtimeFiles } from '../../src/window/runtime.ts';
import type { RuntimeFiles } from '../../src/window/runtime.ts';
import { testDeck } from '../helpers/deck.ts';
import type { TestDeck } from '../helpers/deck.ts';
import { onMac } from '../helpers/mac.ts';
import { BOOT_A, S1, S2, SEC, T0 } from '../helpers/platform.ts';

const PING: PingAnswer = {
  serverId: '0011223344556677',
  bootId: BOOT_A,
  build: '0123456789abcdef',
  protocol: 1,
  pid: 4000,
  port: 47613,
  checkout: '/home/dev/skydeck',
};

const STATUS: StatusAnswer = {
  starting: false,
  pages: 1,
  terminals: [
    { id: '0123456789ab', slot: 1, state: 'running', sessionId: S1, pid: 5001 },
    { id: 'abcdef012345', slot: null, state: 'starting', sessionId: null, pid: null },
  ],
  keepAlive: { mode: 'wsl', state: 'running', since: '1794473990000000000', error: null },
  python: { found: true, version: '3.12.3' },
  build: '0123456789abcdef',
  checkout: '/home/dev/skydeck',
  startedAtNs: '1794474000000000000',
  envOrigin: { dir: '/home/dev/projects/api', atNs: '1794473990000000000' },
};

const SN = 'QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8';
const CN = 'YGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn8';
const ORIGIN = 'http://127.0.0.1:47613';
const UNKNOWN_ID = 'ffffffffffffffffffffffffffffffff';
const LIMIT = 64 * 1024;

// ---------------------------------------------------------------------------------------------
// Helpers

interface Control {
  d: TestDeck;
  files: RuntimeFiles;
  client: ControlClient;
  /** The tokens the handler mints with (not counted). */
  tokens: Tokens;
  /** How many times the handler called each dependency. */
  calls: { ping: number; status: number; mint: number; shutdown: number };
  logs: string[];
  listener: HttpListener;
}

/**
 * controlHandler on <SKYDECK_HOME>/run/server.sock, the directory made by prepareRuntimeDir; the
 * tokens on the fake clock, their alarm written to the deck's store. `change` replaces
 * dependencies; `control` is the harness itself, for a replacement that needs the listener.
 */
async function startControl(
  t: TestContext,
  change: (control: () => Control) => Partial<ControlDeps> = () => ({}),
): Promise<Control> {
  const d = testDeck(t);
  const files = runtimeFiles(join(d.sandbox.skydeckHome, 'run'));
  prepareRuntimeDir(d.platform, files);
  const tokens = createTokens(d.clock, d.platform.randomBytes, () => {
    raiseAlarm(d.deck.store, d.clock.nowNs());
  });
  const calls = { ping: 0, status: 0, mint: 0, shutdown: 0 };
  const logs: string[] = [];
  let control: Control | null = null;
  const own = (): Control => {
    assert.ok(control !== null);
    return control;
  };
  const deps: ControlDeps = {
    ping: () => (calls.ping++, PING),
    status: () => (calls.status++, STATUS),
    tokens: {
      ...tokens,
      mint: (seconds) => (calls.mint++, tokens.mint(seconds)),
    },
    shutdown: () => {
      calls.shutdown++;
    },
    log: (line) => {
      logs.push(line);
    },
    ...change(own),
  };
  const listener = await d.platform.net.listenHttp(
    { path: files.serverSock },
    { request: controlHandler(deps) },
  );
  t.after(() => listener.close());
  control = {
    d,
    files,
    client: controlClient(d.platform.net, files.serverSock),
    tokens,
    calls,
    logs,
    listener,
  };
  return control;
}

/** One request through the platform's own client (a JSON body, as the commands send them). */
function ask(
  c: Control,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  return c.d.platform.net.requestUnix(c.files.serverSock, { method, path, body, timeoutMs: 5000 });
}

/**
 * One request with exactly `body` (bytes or text, not JSON-encoded). `chunked`: without
 * Content-Length, the body sent in pieces of 16 KiB. The status and the answer's text.
 */
function raw(
  socketPath: string,
  method: string,
  path: string,
  body: string | Uint8Array = '',
  chunked = false,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
    const req = httpRequest({
      socketPath,
      method,
      path,
      agent: false,
      headers: chunked ? {} : { 'content-length': String(bytes.byteLength) },
    });
    let answered = false;
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.on('response', (res) => {
      answered = true;
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, text });
      });
    });
    if (chunked) {
      for (let at = 0; at < bytes.byteLength; at += 16 * 1024) {
        req.write(bytes.subarray(at, at + 16 * 1024));
      }
      req.end();
    } else {
      req.end(bytes);
    }
  });
}

/**
 * Every regular file under `root` with its bytes (sockets and directories left out). Symbolic
 * links are left out too: the sandbox links the machine's own programs, which skydeck does not
 * write.
 */
function filesUnder(root: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info?.isDirectory() === true) {
        walk(path);
      } else if (info?.isFile() === true) {
        found.set(path, readFileSync(path));
      }
    }
  };
  walk(root);
  return found;
}

/** A socket file whose connect is refused: a second name of a socket whose listener has gone. */
async function refusingSocket(c: Control, path: string): Promise<void> {
  const live = `${path}.live`;
  const listener = await c.d.platform.net.listenHttp(
    { path: live },
    { request: (_q, r) => r.end() },
  );
  linkSync(live, path);
  await listener.close();
}

/** The page's proof with `token` in mode launch, as a page that was given it would send. */
function useToken(c: Control, token: string): ReturnType<Tokens['check']> {
  const bytes = Buffer.from(token, 'base64url');
  return c.tokens.check(pageProof(bytes, 'launch', SN, CN, ORIGIN), SN, CN, ORIGIN);
}

interface Sent {
  /** The socket. */
  sock: string;
  method: string;
  path: string;
  body: unknown;
  timeoutMs: number;
}

/** A Net whose requestUnix records the request and answers with `answer`; nothing else works. */
function fakeNet(answer: (sent: Sent) => Promise<{ status: number; body: unknown }>): {
  net: Net;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const net: Net = {
    listenHttp: () => Promise.reject(new Error('not in this test')),
    connectUnix: () => Promise.reject(new Error('not in this test')),
    requestUnix: (sock, request) => {
      const one: Sent = {
        sock,
        method: request.method,
        path: request.path,
        body: request.body,
        timeoutMs: request.timeoutMs,
      };
      sent.push(one);
      return answer(one);
    },
  };
  return { net, sent };
}

function failing(code: string): () => Promise<never> {
  return () => Promise.reject(Object.assign(new Error(`failed: ${code}`), { code }));
}

function answering(
  status: number,
  body: unknown,
): () => Promise<{ status: number; body: unknown }> {
  return () => Promise.resolve({ status, body });
}

const SOCK = '/run/user/1000/skydeck-0a1b2c3d/server.sock';
const TOKEN_ID = '00112233445566778899aabbccddeeff';
const TOKEN_TEXT = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8';

// ---------------------------------------------------------------------------------------------
// Each route through controlClient

test('ping answers what deps.ping gives', async (t) => {
  const c = await startControl(t);
  assert.deepEqual(await c.client.ping(), PING);
  assert.equal(c.calls.ping, 1);
});

test('status answers what deps.status gives', async (t) => {
  const c = await startControl(t);
  assert.deepEqual(await c.client.status(), STATUS);
  assert.equal(c.calls.status, 1);
});

test('status: what a terminal was opened for; left out when absent — an older server — or of another form', async () => {
  const opened = {
    sessionId: S1,
    kind: 'new',
    label: 'fix it',
    dir: '/home/dev/projects/api',
    openedNs: '1794474000000000000',
    notReported: true,
  };
  const [terminal] = STATUS.terminals;
  const read = async (value: unknown) => {
    const { net } = fakeNet(
      answering(200, { ...STATUS, terminals: [{ ...terminal, opened: value }] }),
    );
    return (await controlClient(net, SOCK).status()).terminals;
  };
  assert.deepEqual(await read(opened), [{ ...terminal, opened }]);
  assert.deepEqual(await read({ ...opened, label: null, later: 1 }), [
    { ...terminal, opened: { ...opened, label: null } },
  ]);
  for (const bad of [
    undefined,
    null,
    'new',
    { ...opened, sessionId: 'x' },
    { ...opened, kind: 'other' },
    { ...opened, label: 1 },
    { ...opened, dir: '' },
    { ...opened, openedNs: 5 },
    { ...opened, notReported: 'no' },
  ]) {
    assert.deepEqual(await read(bad), [terminal], JSON.stringify(bad));
  }
});

test('status: waits the time it is given, 5 s by default; no server is a ServerAbsentError, any other failure is not', async () => {
  const { net, sent } = fakeNet(answering(200, STATUS));
  await controlClient(net, SOCK).status();
  await controlClient(net, SOCK).status(1000);
  assert.deepEqual(
    sent.map((one) => one.timeoutMs),
    [5000, 1000],
  );
  for (const [code, absent] of [
    ['ECONNREFUSED', true],
    ['ENOENT', true],
    ['ETIMEDOUT', false],
    ['ECONNRESET', false],
  ] as const) {
    await assert.rejects(controlClient(fakeNet(failing(code)).net, SOCK).status(), (error) => {
      assert.ok(error instanceof SkydeckError);
      assert.equal(error instanceof ServerAbsentError, absent, code);
      return true;
    });
  }
});

test('status: `starting` as the server says it (ruled, server-findable); absent — an older server — is false; another type is an answer that cannot be read', async () => {
  const older: Record<string, unknown> = { ...STATUS };
  delete older.starting;
  for (const [body, starting] of [
    [{ ...STATUS, starting: true }, true],
    [{ ...STATUS, starting: false }, false],
    [older, false],
  ] as const) {
    const { net } = fakeNet(answering(200, body));
    assert.deepEqual(await controlClient(net, SOCK).status(), { ...STATUS, starting });
  }
  for (const starting of ['yes', 1, null]) {
    const { net } = fakeNet(answering(200, { ...STATUS, starting }));
    await assert.rejects(controlClient(net, SOCK).status(), /cannot be read/, String(starting));
  }
});

test('token(30) mints a token: 32 bytes in base64url, an id of 32 hex, expiring in 30 s', async (t) => {
  const c = await startControl(t);
  const answer = await c.client.token(30);
  assert.match(answer.id, /^[0-9a-f]{32}$/);
  assert.ok(isNonce(answer.token), answer.token);
  assert.equal(Buffer.from(answer.token, 'base64url').byteLength, 32);
  assert.equal(answer.expiresAtNs, (T0 + 30n * SEC).toString());
  assert.equal(c.calls.mint, 1);
  // It is the token the server holds: a page's proof with it matches.
  assert.equal(useToken(c, answer.token).kind, 'match');
  assert.equal(c.tokens.state(answer.id), 'used');
});

test('token(600) mints a token expiring in 600 s', async (t) => {
  const c = await startControl(t);
  const answer = await c.client.token(600);
  assert.equal(answer.expiresAtNs, (T0 + 600n * SEC).toString());
  assert.equal(c.tokens.state(answer.id), 'waiting');
});

test('tokenState follows a token through waiting, used and reused', async (t) => {
  const c = await startControl(t);
  const { id, token } = await c.client.token(30);
  assert.equal(await c.client.tokenState(id), 'waiting');
  assert.equal(useToken(c, token).kind, 'match');
  assert.equal(await c.client.tokenState(id), 'used');
  assert.equal(useToken(c, token).kind, 'reused');
  assert.equal(await c.client.tokenState(id), 'reused');
});

test('tokenState says expired once the token has outlived its seconds', async (t) => {
  const c = await startControl(t);
  const { id } = await c.client.token(30);
  c.d.clock.advanceMs(30_000);
  assert.equal(await c.client.tokenState(id), 'expired');
});

test('dropToken gives the token up: dropped, and a proof with it matches nothing', async (t) => {
  const c = await startControl(t);
  const { id, token } = await c.client.token(30);
  await c.client.dropToken(id);
  assert.equal(await c.client.tokenState(id), 'dropped');
  assert.deepEqual(useToken(c, token), { kind: 'none' });
});

test('POST /token/drop answers { ok } — false for an id the server does not know', async (t) => {
  const c = await startControl(t);
  const { id } = await c.client.token(30);
  assert.deepEqual(await ask(c, 'POST', '/token/drop', { id }), {
    status: 200,
    body: { ok: true },
  });
  assert.deepEqual(await ask(c, 'POST', '/token/drop', { id: UNKNOWN_ID }), {
    status: 200,
    body: { ok: false },
  });
  await c.client.dropToken(UNKNOWN_ID); // nothing to give up: not an error
});

test('shutdown answers { ok: true } and only then calls deps.shutdown, once', async (t) => {
  // The dependency does what the server does: it closes the listener and every connection. The
  // answer still arrives, so it was sent before.
  const c = await startControl(t, (control) => ({
    shutdown: () => {
      control().calls.shutdown++;
      void control().listener.close();
    },
  }));
  assert.deepEqual(await ask(c, 'POST', '/shutdown'), { status: 200, body: { ok: true } });
  await waitFor(() => c.calls.shutdown === 1);
  assert.equal(c.calls.shutdown, 1);
  assert.equal(await c.client.ping(1000), 'refused');
});

test('shutdown through the client resolves, and a second request does not call deps.shutdown again', async (t) => {
  const c = await startControl(t);
  await c.client.shutdown();
  await waitFor(() => c.calls.shutdown === 1);
  assert.deepEqual(await ask(c, 'POST', '/shutdown', {}), { status: 200, body: { ok: true } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(c.calls.shutdown, 1);
  assert.ok(
    c.logs.some((line) => line.includes('shutdown')),
    c.logs.join('\n'),
  );
});

test('a connection that does not read its answers does not keep POST /shutdown from the next asker', async (t) => {
  // Answers big enough that 80 of them fill the socket: the stalled connection's /shutdown is
  // parsed, but its answer waits behind them for as long as nobody reads. 80 answers are about
  // 1.7 MB, eight times a unix socket's buffer by Linux's default (net.core.wmem_default, 212,992
  // bytes); on a host whose buffer holds them all, the first assertion of 0 calls fails falsely.
  const big: StatusAnswer = {
    ...STATUS,
    terminals: Array.from({ length: 200 }, (_, n) => ({
      id: n.toString(16).padStart(12, '0'),
      slot: null,
      state: 'running',
      sessionId: S1,
      pid: 5001 + n,
    })),
  };
  const c = await startControl(t, () => ({ status: () => big }));
  const stalled = createConnection({ path: c.files.serverSock });
  t.after(() => {
    stalled.destroy();
  });
  await once(stalled, 'connect');
  stalled.pause();
  const status = 'GET /status HTTP/1.1\r\nHost: skydeck\r\n\r\n';
  stalled.write(
    status.repeat(80) + 'POST /shutdown HTTP/1.1\r\nHost: skydeck\r\nContent-Length: 0\r\n\r\n',
  );
  await waitFor(() => c.logs.includes('server.sock: shutdown asked for'));
  assert.equal(c.calls.shutdown, 0);
  await c.client.shutdown();
  await waitFor(() => c.calls.shutdown === 1);
  await c.client.shutdown();
  stalled.destroy(); // its answer is given up now: still no second call
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(c.calls.shutdown, 1);
});

async function waitFor(condition: () => boolean): Promise<void> {
  const start = performance.now();
  while (!condition()) {
    assert.ok(performance.now() - start < 5000, 'waited 5 s');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ---------------------------------------------------------------------------------------------
// Refusals

test('POST /token with an unknown field, seconds 60 or invalid JSON is 400, and nothing is minted', async (t) => {
  const c = await startControl(t);
  const bodies = ['{"seconds":30,"for":"edge"}', '{"seconds":60}', '{"seconds":30', '', '[30]'];
  for (const body of bodies) {
    const answer = await raw(c.files.serverSock, 'POST', '/token', body);
    assert.equal(answer.status, 400, body);
  }
  assert.equal(c.calls.mint, 0);
});

test('a refused body is logged by its kind, never by its text', async (t) => {
  const c = await startControl(t);
  await raw(c.files.serverSock, 'POST', '/token', '{"seconds": 30, "proof": "MARKER-a1b2"');
  await raw(c.files.serverSock, 'POST', '/token', '{"MARKER-c3d4": 30}');
  assert.equal(c.logs.length, 2, c.logs.join('\n'));
  assert.ok(c.logs[0]?.includes('body: not JSON'), c.logs[0]);
  assert.ok(c.logs[1]?.includes('body: unknown field'), c.logs[1]);
  assert.ok(!c.logs.join('\n').includes('MARKER'), c.logs.join('\n'));
});

test('the answer of a refusal names the kind, as JSON', async (t) => {
  const c = await startControl(t);
  assert.deepEqual(await ask(c, 'POST', '/token', { seconds: 60 }), {
    status: 400,
    body: { error: 'body.seconds: wrong value' },
  });
});

test(
  'a body over 64 KiB is 413 and nothing is minted; one of exactly 64 KiB is read',
  { skip: onMac("a Mac's small socket buffers give the test's client EPIPE before the answer") },
  async (t) => {
    const c = await startControl(t);
    const exact = `{"seconds":30${' '.repeat(LIMIT - '{"seconds":30}'.length)}}`;
    assert.equal(Buffer.byteLength(exact), LIMIT);
    const over = `{"seconds":30${' '.repeat(LIMIT + 1 - '{"seconds":30}'.length)}}`;
    assert.equal((await raw(c.files.serverSock, 'POST', '/token', over)).status, 413);
    assert.equal((await raw(c.files.serverSock, 'POST', '/token', over, true)).status, 413);
    assert.equal(c.calls.mint, 0);
    assert.equal((await raw(c.files.serverSock, 'POST', '/token', exact)).status, 200);
    assert.equal((await raw(c.files.serverSock, 'POST', '/token', exact, true)).status, 200);
    assert.equal(c.calls.mint, 2);
    // A much bigger one, as the commands' client sends it, and the server still answers after.
    const huge = await ask(c, 'POST', '/token', { seconds: 30, pad: 'x'.repeat(1024 * 1024) });
    assert.deepEqual(huge, { status: 413, body: { error: 'body: too large' } });
    assert.deepEqual(await c.client.ping(), PING);
    assert.equal(c.calls.mint, 2);
  },
);

test('a body that is not UTF-8 is 400', async (t) => {
  const c = await startControl(t);
  const bytes = Buffer.concat([
    Buffer.from('{"seconds":30,"x":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  const answer = await raw(c.files.serverSock, 'POST', '/token', bytes);
  assert.equal(answer.status, 400);
  assert.deepEqual(JSON.parse(answer.text), { error: 'body: not UTF-8' });
  assert.equal(c.calls.mint, 0);
});

test('GET /token/<an id never minted> is 404', async (t) => {
  const c = await startControl(t);
  assert.deepEqual(await ask(c, 'GET', `/token/${UNKNOWN_ID}`), {
    status: 404,
    body: { error: 'token: unknown' },
  });
  await assert.rejects(c.client.tokenState(UNKNOWN_ID), (error: unknown) => {
    assert.ok(error instanceof SkydeckError);
    assert.match(error.message, /404/);
    return true;
  });
});

test('an unknown route, a wrong method or a malformed token id is 404', async (t) => {
  const c = await startControl(t);
  const requests: ['GET' | 'POST', string][] = [
    ['GET', '/'],
    ['GET', '/pong'],
    ['GET', '/ping/'],
    ['GET', '/ping?x=1'],
    ['POST', '/ping'],
    ['GET', '/shutdown'],
    ['GET', '/token'],
    ['GET', '/token/0123'],
    ['GET', '/token/0123456789ABCDEF0123456789ABCDEF'],
    ['GET', '/token/drop'],
  ];
  for (const [method, path] of requests) {
    const answer = await ask(c, method, path);
    assert.equal(answer.status, 404, `${method} ${path}`);
  }
  assert.deepEqual(c.calls, { ping: 0, status: 0, mint: 0, shutdown: 0 });
});

test('without `launch`, POST /resume, /new and /restore (stage C) are 404, and nothing is started', async (t) => {
  const c = await startControl(t);
  const requests: [string, unknown][] = [
    ['/resume', { sessionId: S1 }],
    ['/new', { dir: '/home/dev', label: 'x', group: '', flags: [] }],
    ['/restore', { sessionIds: [S1], all: false }],
  ];
  for (const [path, body] of requests) {
    assert.deepEqual(await ask(c, 'POST', path, body), {
      status: 404,
      body: { error: 'route: unknown' },
    });
  }
  assert.deepEqual(c.d.processes.calls, []);
  assert.deepEqual(c.d.runner.calls, []);
  assert.deepEqual(c.calls, { ping: 0, status: 0, mint: 0, shutdown: 0 });
});

test('a GET with a body, or POST /shutdown with a field, is 400 and does nothing', async (t) => {
  const c = await startControl(t);
  assert.equal((await raw(c.files.serverSock, 'GET', '/ping', '{}')).status, 400);
  assert.equal((await raw(c.files.serverSock, 'POST', '/shutdown', '{"now":true}')).status, 400);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(c.calls, { ping: 0, status: 0, mint: 0, shutdown: 0 });
});

test('a dependency that throws is 500, logged by its name without its message; the next request is answered', async (t) => {
  const c = await startControl(t, () => ({
    status: () => {
      throw new TypeError('MARKER-e5f6 cannot be read');
    },
  }));
  assert.deepEqual(await ask(c, 'GET', '/status'), { status: 500, body: { error: 'failed' } });
  assert.equal(c.logs.length, 1);
  assert.ok(c.logs[0]?.includes('status') && c.logs[0].includes('TypeError'), c.logs[0]);
  assert.ok(!c.logs[0]?.includes('MARKER'), c.logs[0]);
  await assert.rejects(c.client.status(), SkydeckError);
  assert.deepEqual(await c.client.ping(), PING);
});

test("a failure's log line carries the error's code too, never its message", async (t) => {
  // The store's errors are plain Errors with a code: the code is what tells them apart.
  const locked = Object.assign(new Error('MARKER-a7b8 database is locked'), {
    code: 'ERR_SQLITE_ERROR',
  });
  const c = await startControl(t, () => ({
    ping: () => {
      throw locked;
    },
  }));
  assert.deepEqual(await ask(c, 'GET', '/ping'), { status: 500, body: { error: 'failed' } });
  assert.deepEqual(c.logs, ['server.sock: ping failed (Error (ERR_SQLITE_ERROR))']);
});

// ---------------------------------------------------------------------------------------------
// Tokens in memory only; the socket's place

test('tokens are never written to a file, the store or the log', async (t) => {
  const c = await startControl(t);
  const kvBefore = c.d.deck.store.kvEntries('');
  const filesBefore = filesUnder(c.d.sandbox.root);
  const minted = [await c.client.token(30), await c.client.token(600)];
  for (const { id } of minted) {
    await c.client.tokenState(id);
  }
  await c.client.dropToken(minted[0]?.id ?? '');
  const filesAfter = filesUnder(c.d.sandbox.root);
  assert.deepEqual(filesAfter, filesBefore);
  assert.deepEqual(c.d.deck.store.kvEntries(''), kvBefore);
  // deps.log is the handler's one way to write (server.log, in the server): these requests log
  // nothing at all, so no encoding of a token can be in it.
  assert.deepEqual(c.logs, []);
  const logged = Buffer.from(c.logs.join('\n'), 'utf8');
  for (const { id, token } of minted) {
    const needles = [Buffer.from(token), Buffer.from(token, 'base64url'), Buffer.from(id)];
    for (const [path, bytes] of [...filesAfter, ['the log', logged] as const]) {
      for (const needle of needles) {
        assert.equal(bytes.indexOf(needle), -1, `${path} holds a token`);
      }
    }
  }
});

test('server.sock has mode 0o600, in the runtime directory of mode 0o700', async (t) => {
  const c = await startControl(t);
  const sock = statSync(c.files.serverSock);
  assert.ok(sock.isSocket());
  assert.equal(sock.mode & 0o777, 0o600);
  assert.equal(statSync(c.files.dir).mode & 0o777, 0o700);
});

// ---------------------------------------------------------------------------------------------
// ping without a server

test("ping against a socket file nobody listens on is 'refused'", async (t) => {
  const c = await startControl(t);
  const dead = join(c.files.dir, 'dead.sock');
  await refusingSocket(c, dead);
  assert.equal(await controlClient(c.d.platform.net, dead).ping(), 'refused');
});

test("ping against a missing socket is 'refused'", async (t) => {
  const c = await startControl(t);
  assert.equal(
    await controlClient(c.d.platform.net, join(c.files.dir, 'none.sock')).ping(),
    'refused',
  );
});

test("ping against a server that never answers is 'timeout' after the given time", async (t) => {
  const c = await startControl(t);
  const hung = join(c.files.dir, 'hung.sock');
  const listener = await c.d.platform.net.listenHttp({ path: hung }, { request: () => {} });
  t.after(() => listener.close());
  const start = performance.now();
  assert.equal(await controlClient(c.d.platform.net, hung).ping(300), 'timeout');
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 250 && elapsed < 4000, `${elapsed} ms`);
});

test("ping with a signal that fires is 'timeout' at once, and its connection is ended", async (t) => {
  const c = await startControl(t);
  const hung = join(c.files.dir, 'hung.sock');
  const sockets: import('node:net').Socket[] = [];
  const listener = await c.d.platform.net.listenHttp(
    { path: hung },
    { request: (req) => void sockets.push(req.socket) },
  );
  t.after(() => listener.close());
  const controller = new AbortController();
  const start = performance.now();
  const pinged = controlClient(c.d.platform.net, hung).ping(10_000, controller.signal);
  while (sockets.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  const closed = once(sockets[0] as import('node:net').Socket, 'close');
  controller.abort();
  assert.equal(await pinged, 'timeout');
  let guard: NodeJS.Timeout | undefined;
  await Promise.race([
    closed,
    new Promise((_resolve, reject) => {
      guard = setTimeout(() => reject(new Error('the connection was not closed')), 5000);
    }),
  ]);
  clearTimeout(guard);
  assert.ok(performance.now() - start < 9000, `${performance.now() - start} ms`);

  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await controlClient(c.d.platform.net, hung).ping(5000, aborted.signal), 'timeout');
  assert.equal(sockets.length, 1); // nothing was sent for the signal that had fired already
});

// ---------------------------------------------------------------------------------------------
// The client alone (a fake Net)

test('the client sends each request as S2 8.3 says, ping with 5 s by default', async () => {
  const answers: Record<string, unknown> = {
    'GET /ping': PING,
    'GET /status': STATUS,
    'POST /token': { id: TOKEN_ID, token: TOKEN_TEXT, expiresAtNs: '1794474030000000000' },
    [`GET /token/${TOKEN_ID}`]: { state: 'waiting' },
    'POST /token/drop': { ok: true },
    'POST /shutdown': { ok: true },
  };
  const { net, sent } = fakeNet((one) =>
    Promise.resolve({ status: 200, body: answers[`${one.method} ${one.path}`] }),
  );
  const client = controlClient(net, SOCK);
  assert.deepEqual(await client.ping(), PING);
  await client.ping(250);
  await client.status();
  assert.deepEqual(await client.token(600), answers['POST /token']);
  assert.equal(await client.tokenState(TOKEN_ID), 'waiting');
  await client.dropToken(TOKEN_ID);
  await client.shutdown();
  assert.deepEqual(
    sent.map(({ sock, method, path, body }) => ({ sock, method, path, body })),
    [
      { sock: SOCK, method: 'GET', path: '/ping', body: undefined },
      { sock: SOCK, method: 'GET', path: '/ping', body: undefined },
      { sock: SOCK, method: 'GET', path: '/status', body: undefined },
      { sock: SOCK, method: 'POST', path: '/token', body: { seconds: 600 } },
      { sock: SOCK, method: 'GET', path: `/token/${TOKEN_ID}`, body: undefined },
      { sock: SOCK, method: 'POST', path: '/token/drop', body: { id: TOKEN_ID } },
      { sock: SOCK, method: 'POST', path: '/shutdown', body: undefined },
    ],
  );
  assert.equal(sent[0]?.timeoutMs, 5000);
  assert.equal(sent[1]?.timeoutMs, 250);
});

test("ping: ECONNREFUSED and ENOENT are 'refused', ETIMEDOUT and EAGAIN (a full queue) 'timeout'", async () => {
  for (const [code, expected] of [
    ['ECONNREFUSED', 'refused'],
    ['ENOENT', 'refused'],
    ['ETIMEDOUT', 'timeout'],
    ['EAGAIN', 'timeout'],
  ] as const) {
    const { net } = fakeNet(failing(code));
    assert.equal(await controlClient(net, SOCK).ping(), expected, code);
  }
});

test('ping rejects with a SkydeckError for another failure, another status or an answer it cannot read', async () => {
  const cases: [string, () => Promise<{ status: number; body: unknown }>, RegExp][] = [
    ['EACCES', failing('EACCES'), /EACCES/],
    ['ECONNRESET', failing('ECONNRESET'), /ECONNRESET/],
    ['not HTTP', failing('HPE_INVALID_CONSTANT'), /answer to GET \/ping that cannot be read/],
    ['500', answering(500, { error: 'failed' }), /500/],
    ['text', answering(200, 'pong'), /cannot be read/],
    ['no build', answering(200, { ...PING, build: undefined }), /cannot be read/],
    ['protocol 2', answering(200, { ...PING, protocol: 2 }), /cannot be read/],
    ['port 0', answering(200, { ...PING, port: 0 }), /cannot be read/],
    ['pid as text', answering(200, { ...PING, pid: '4000' }), /cannot be read/],
  ];
  for (const [name, answer, message] of cases) {
    const { net } = fakeNet(answer);
    await assert.rejects(controlClient(net, SOCK).ping(), (error: unknown) => {
      assert.ok(error instanceof SkydeckError, name);
      assert.match(error.message, message, name);
      return true;
    });
  }
});

test('a peer that does not speak HTTP gives an answer that cannot be read', async (t) => {
  const c = await startControl(t);
  const path = join(c.files.dir, 'garbage.sock');
  const garbage = createServer((socket) => {
    socket.end('garbage that is not HTTP\r\n\r\n');
  });
  garbage.listen(path);
  await once(garbage, 'listening');
  t.after(() => {
    garbage.close();
  });
  const client = controlClient(c.d.platform.net, path);
  for (const call of [() => client.ping(), () => client.status()]) {
    await assert.rejects(call(), (error: unknown) => {
      assert.ok(error instanceof SkydeckError, String(error));
      assert.match(error.message, /that cannot be read/);
      return true;
    });
  }
});

test('ping ignores a field a newer server adds', async () => {
  const { net } = fakeNet(answering(200, { ...PING, uptime: 12 }));
  assert.deepEqual(await controlClient(net, SOCK).ping(), PING);
});

test('the other requests reject with a SkydeckError that says what went wrong, never a token', async () => {
  const ask: [string, (client: ControlClient) => Promise<unknown>][] = [
    ['status', (client) => client.status()],
    ['token', (client) => client.token(30)],
    ['tokenState', (client) => client.tokenState(TOKEN_ID)],
    ['dropToken', (client) => client.dropToken(TOKEN_ID)],
    ['shutdown', (client) => client.shutdown()],
  ];
  const failures: [() => Promise<{ status: number; body: unknown }>, RegExp][] = [
    [failing('ECONNREFUSED'), /does not run.*server\.sock/],
    [failing('ENOENT'), /does not run.*server\.sock/],
    [failing('ETIMEDOUT'), /did not answer .* within 5 s/],
    [failing('EACCES'), /EACCES/],
    [failing('HPE_INVALID_CONSTANT'), /cannot be read/],
    [answering(400, { error: 'body: unknown field' }), /refused .*\(400: body: unknown field\)/],
    [answering(404, 'not found'), /refused .*\(404\)/],
    [answering(200, { surprise: TOKEN_TEXT }), /cannot be read/],
    [answering(200, null), /cannot be read/],
  ];
  for (const [name, call] of ask) {
    for (const [answer, message] of failures) {
      const { net } = fakeNet(answer);
      await assert.rejects(call(controlClient(net, SOCK)), (error: unknown) => {
        assert.ok(error instanceof SkydeckError, name);
        assert.match(error.message, message, `${name}: ${error.message}`);
        assert.ok(!error.message.includes(TOKEN_TEXT), error.message);
        return true;
      });
    }
  }
});

test("a refusal's kind reaches the message only as printable text", async () => {
  const { net } = fakeNet(answering(400, { error: 'body\x1b[31m:  wrong' }));
  await assert.rejects(controlClient(net, SOCK).status(), (error: unknown) => {
    assert.ok(error instanceof SkydeckError);
    assert.ok(!/[\x00-\x1f\x7f-￿]/.test(error.message), JSON.stringify(error.message));
    return true;
  });
});

test('token rejects an answer whose token is not 32 bytes of base64url, or whose id is not a token id', async () => {
  const good = { id: TOKEN_ID, token: TOKEN_TEXT, expiresAtNs: '1794474030000000000' };
  for (const body of [
    { ...good, token: `${TOKEN_TEXT}=` },
    { ...good, token: TOKEN_TEXT.slice(1) },
    { ...good, id: TOKEN_ID.toUpperCase() },
    { ...good, expiresAtNs: 1794474030000000000 },
    { ...good, expiresAtNs: '-1' },
  ]) {
    const { net } = fakeNet(answering(200, body));
    await assert.rejects(controlClient(net, SOCK).token(30), /cannot be read/);
  }
});

test('tokenState rejects a state it does not know; status an answer of the wrong shape', async () => {
  const { net } = fakeNet(answering(200, { state: 'lost' }));
  await assert.rejects(controlClient(net, SOCK).tokenState(TOKEN_ID), /cannot be read/);
  for (const body of [
    { ...STATUS, pages: -1 },
    { ...STATUS, terminals: [{ ...STATUS.terminals[0], pid: '5001' }] },
    { ...STATUS, keepAlive: { ...STATUS.keepAlive, mode: 'always' } },
    { ...STATUS, python: { found: 'yes', version: null } },
    { ...STATUS, envOrigin: { dir: '/home/dev' } },
  ]) {
    const status = fakeNet(answering(200, body));
    await assert.rejects(controlClient(status.net, SOCK).status(), /cannot be read/);
  }
});

test('status refuses an answer whose time is more than int64, by the rule server.json is read by', async () => {
  const good = fakeNet(
    answering(200, { ...STATUS, envOrigin: { ...STATUS.envOrigin, atNs: '9223372036854775807' } }),
  );
  assert.equal(
    (await controlClient(good.net, SOCK).status()).envOrigin.atNs,
    '9223372036854775807',
  );
  for (const body of [
    { ...STATUS, envOrigin: { ...STATUS.envOrigin, atNs: '9223372036854775808' } },
    { ...STATUS, startedAtNs: '9223372036854775808' },
  ]) {
    const status = fakeNet(answering(200, body));
    await assert.rejects(controlClient(status.net, SOCK).status(), /cannot be read/);
  }
});

test('status: envChanged (issue #234) — absent leaves no key, null stays null, an object comes back as it is; another form refuses the answer', async () => {
  const without = fakeNet(answering(200, STATUS));
  assert.equal('envChanged' in (await controlClient(without.net, SOCK).status()), false);
  const none = fakeNet(answering(200, { ...STATUS, envChanged: null }));
  assert.equal((await controlClient(none.net, SOCK).status()).envChanged, null);
  const changed = { file: '~/.bashrc', changedAtNs: '1794474000000000000' };
  const some = fakeNet(answering(200, { ...STATUS, envChanged: changed }));
  assert.deepEqual((await controlClient(some.net, SOCK).status()).envChanged, changed);
  for (const envChanged of [
    5,
    '~/.bashrc',
    [],
    { changedAtNs: '1794474000000000000' },
    { file: 5, changedAtNs: '1794474000000000000' },
    { file: '~/.bashrc' },
    { file: '~/.bashrc', changedAtNs: 1794474000000000000 },
    { file: '~/.bashrc', changedAtNs: 'soon' },
    { file: '~/.bashrc', changedAtNs: '9223372036854775808' },
  ]) {
    const status = fakeNet(answering(200, { ...STATUS, envChanged }));
    await assert.rejects(
      controlClient(status.net, SOCK).status(),
      /cannot be read/,
      JSON.stringify(envChanged),
    );
  }
});

test('the client refuses an argument the server would refuse, and sends nothing', async () => {
  const { net, sent } = fakeNet(answering(200, { ok: true }));
  const client = controlClient(net, SOCK);
  await assert.rejects(client.token(60 as 30), RangeError);
  await assert.rejects(client.tokenState('../shutdown'), RangeError);
  await assert.rejects(client.dropToken(TOKEN_ID.toUpperCase()), RangeError);
  assert.deepEqual(sent, []);
});

test('ping passes on the RangeError of a time no timer can wait, as an error of the caller', async (t) => {
  const c = await startControl(t);
  await assert.rejects(c.client.ping(-1), RangeError);
  await assert.rejects(c.client.ping(1.5), RangeError);
  assert.equal(c.calls.ping, 0);
});

// ---------------------------------------------------------------------------------------------
// Stage C: POST /resume, /new and /restore with a launch (plan C 2.3, C2–C5, C22)

const RESUME_BODY = { sessionId: S1 };
const NEW_BODY: NewRequest = {
  dir: '/home/dev/projects/api',
  label: 'ORB-2107 fix',
  group: null,
  flags: ['--model', 'opus', '--append-system-prompt', 'be brief'],
};
const RESTORE_BODY: RestoreRequest = { sessionIds: [S1, S2], all: false };
const STAGE_C: ['/resume' | '/new' | '/restore', unknown][] = [
  ['/resume', RESUME_BODY],
  ['/new', NEW_BODY],
  ['/restore', RESTORE_BODY],
];
const ANSWER: LaunchAnswer = {
  code: 0,
  lines: ['skydeck: claude started in the window'],
  sessionId: S1,
};
const OUTCOME: RestoreStreamLine = {
  outcome: { code: 0, started: 2, timedOut: 0, failed: 0, notStarted: 0 },
};

interface LaunchCalls {
  /** What each call was given, in order. */
  calls: { route: 'resume' | 'new' | 'restore'; request: unknown }[];
  /** The `closed` signal each restore was given. */
  closed: AbortSignal[];
}

/**
 * A ControlLaunch that records its calls: resume and new answer ANSWER, restore writes one line
 * and the outcome; `over` replaces any of them (still recorded).
 */
function fakeLaunch(over: Partial<ControlLaunch> = {}): { launch: ControlLaunch } & LaunchCalls {
  const record: LaunchCalls = { calls: [], closed: [] };
  const launch: ControlLaunch = {
    resume: (sessionId, flags) => {
      // A plain resume as before (its id); with #188's flags, both.
      record.calls.push({
        route: 'resume',
        request: flags === null ? sessionId : { sessionId, flags },
      });
      return over.resume?.(sessionId, flags) ?? Promise.resolve(ANSWER);
    },
    newSession: (request) => {
      record.calls.push({ route: 'new', request });
      return over.newSession?.(request) ?? Promise.resolve({ ...ANSWER, sessionId: S2 });
    },
    restore: (request, write, closed) => {
      record.calls.push({ route: 'restore', request });
      record.closed.push(closed);
      if (over.restore !== undefined) return over.restore(request, write, closed);
      write({ line: 'restore: 2 sessions' });
      write(OUTCOME);
      return Promise.resolve();
    },
  };
  return { launch, ...record };
}

/** POST /restore through the platform's client: the status and every line, parsed. */
async function restoreLines(
  c: Control,
  body: unknown = RESTORE_BODY,
): Promise<{ status: number; lines: unknown[] }> {
  const lines: unknown[] = [];
  const answer = await c.d.platform.net.requestUnix(c.files.serverSock, {
    method: 'POST',
    path: '/restore',
    body,
    timeoutMs: 5000,
    onLine: (line) => lines.push(JSON.parse(line)),
  });
  return { status: answer.status, lines };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `signal`'s abort, or a rejection after `ms`. */
function aborted(signal: AbortSignal, ms: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error(`no abort within ${ms} ms`)), ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(guard);
        resolve();
      },
      { once: true },
    );
  });
}

test('with a launch, each stage C route calls it once with the parsed body and answers its value', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  assert.deepEqual(await ask(c, 'POST', '/resume', RESUME_BODY), { status: 200, body: ANSWER });
  assert.deepEqual(await ask(c, 'POST', '/new', NEW_BODY), {
    status: 200,
    body: { ...ANSWER, sessionId: S2 },
  });
  assert.deepEqual(await restoreLines(c), {
    status: 200,
    lines: [{ line: 'restore: 2 sessions' }, OUTCOME],
  });
  // Exactly the request's fields: no `route`, nothing added.
  assert.deepEqual(fake.calls, [
    { route: 'resume', request: S1 },
    { route: 'new', request: NEW_BODY },
    { route: 'restore', request: RESTORE_BODY },
  ]);
  // The answer ended before its asker closed: `closed` never fires for it.
  await delay(50);
  assert.equal(fake.closed[0]?.aborted, false);
  assert.deepEqual(c.calls, { ping: 0, status: 0, mint: 0, shutdown: 0 });
  assert.deepEqual(c.logs, []);
});

test('POST /new with a caller (S2 11.4): the launch is given it', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const body = { ...NEW_BODY, caller: { pid: 4242, procStart: 51234567 } };
  assert.equal((await ask(c, 'POST', '/new', body)).status, 200);
  assert.deepEqual(fake.calls, [{ route: 'new', request: body }]);
});

test('POST /resume with flags (#188): the launch is given the words as they are; without them, null', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const flags = ['--model', 'example', '', ' a b ', '--worktree', '-c'];
  for (const body of [{ sessionId: S1, flags }, { sessionId: S1, flags: [] }, RESUME_BODY]) {
    assert.deepEqual(await ask(c, 'POST', '/resume', body), { status: 200, body: ANSWER });
  }
  // The server's launch checks them (prepareResumeById), not the route.
  assert.deepEqual(fake.calls, [
    { route: 'resume', request: { sessionId: S1, flags } },
    { route: 'resume', request: { sessionId: S1, flags: [] } },
    { route: 'resume', request: S1 },
  ]);
});

test("POST /resume's flags are held to /new's rules: a list of at most 1,000 well-formed words without NUL; else 400, nothing called", async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const refused: [unknown, string][] = [
    ['--model x', 'body.flags: wrong type'],
    [null, 'body.flags: wrong type'],
    [[1], 'body.flags: wrong type'],
    [['a\0b'], 'body.flags: wrong value'],
    [['\ud800'], 'body.flags: wrong value'],
    [Array.from({ length: 1001 }, () => 'x'), 'body.flags: too long'],
  ];
  for (const [flags, kind] of refused) {
    assert.deepEqual(
      await ask(c, 'POST', '/resume', { sessionId: S1, flags }),
      { status: 400, body: { error: kind } },
      JSON.stringify(flags).slice(0, 40),
    );
  }
  assert.deepEqual(
    await ask(c, 'POST', '/resume', {
      sessionId: S1,
      flags: Array.from({ length: 1000 }, () => 'x'),
    }),
    { status: 200, body: ANSWER },
    '1,000 words pass',
  );
  assert.equal(fake.calls.length, 1);
});

test('with a launch and launchState null, the routes act; while it says starting or stopping they are 503 and launch is never called', async (t) => {
  let state: 'starting' | 'stopping' | null = 'starting';
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch, launchState: () => state }));
  for (const now of ['starting', 'stopping'] as const) {
    state = now;
    for (const [path, body] of STAGE_C) {
      assert.deepEqual(
        await ask(c, 'POST', path, body),
        { status: 503, body: { error: now } },
        path,
      );
    }
  }
  assert.deepEqual(fake.calls, []);
  // Not a refusal of the request: the command asks again every 500 ms, so nothing is logged.
  assert.deepEqual(c.logs, []);
  // The others answer meanwhile.
  assert.deepEqual(await c.client.ping(), PING);
  state = null;
  assert.deepEqual(await ask(c, 'POST', '/resume', RESUME_BODY), { status: 200, body: ANSWER });
  assert.equal(fake.calls.length, 1);
});

test('a body the parser refuses is 400 before any 503, and launch is never called', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch, launchState: () => 'starting' }));
  const bad: [string, unknown][] = [
    ['/resume', { sessionId: S1.toUpperCase() }],
    ['/new', { ...NEW_BODY, flags: '--model opus' }],
    ['/new', { ...NEW_BODY, argv: ['claude'] }],
    ['/restore', { sessionIds: [], all: false }],
    ['/restore', { sessionIds: [S1, S1], all: true }],
  ];
  for (const [path, body] of bad) {
    const answer = await ask(c, 'POST', path, body);
    assert.equal(answer.status, 400, `${path} ${JSON.stringify(body)}`);
    assert.match((answer.body as { error: string }).error, /^body\b/);
  }
  assert.equal((await raw(c.files.serverSock, 'POST', '/resume', '{"sessionId":')).status, 400);
  assert.deepEqual(fake.calls, []);
});

test('without launch, a stage C route is 404 whatever its body (a server before stage C), and a GET of one is 404 too', async (t) => {
  const c = await startControl(t);
  for (const [path] of STAGE_C) {
    for (const body of ['', '{}', `{"argv":["/bin/sh"]}`, '{"sessionId":']) {
      const answer = await raw(c.files.serverSock, 'POST', path, body);
      assert.equal(answer.status, 404, `${path} ${body}`);
      assert.deepEqual(JSON.parse(answer.text), { error: 'route: unknown' });
    }
    assert.equal((await ask(c, 'GET', path)).status, 404);
  }
  assert.deepEqual(c.d.processes.calls, []);
});

test('POST /restore answers each line as it is written, in order, while the run goes on (chunked)', async (t) => {
  const firstRead = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let over = false;
  const fake = fakeLaunch({
    restore: async (_request, write) => {
      write({ line: 'restore: 2 sessions' });
      // The second line is written only once the first was read: a server that held the
      // answer back until the end would never get here.
      await Promise.race([firstRead.promise, delay(5000)]);
      await delay(200);
      write({ line: 'started 0b5f3c1e ORB-2107 fix' });
      await Promise.race([finish.promise, delay(5000)]);
      write(OUTCOME);
      over = true;
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const lines: unknown[] = [];
  const answer = c.d.platform.net.requestUnix(c.files.serverSock, {
    method: 'POST',
    path: '/restore',
    body: RESTORE_BODY,
    timeoutMs: 10_000,
    onLine: (line) => {
      lines.push(JSON.parse(line));
      if (lines.length === 1) firstRead.resolve();
    },
  });
  await waitFor(() => lines.length === 2);
  assert.equal(over, false, 'both lines arrived while the run went on');
  finish.resolve();
  assert.deepEqual(await answer, { status: 200, body: null });
  assert.deepEqual(lines, [
    { line: 'restore: 2 sessions' },
    { line: 'started 0b5f3c1e ORB-2107 fix' },
    OUTCOME,
  ]);

  // The answer's form: 200, chunked (no length known in advance), one JSON object per line.
  const head = await new Promise<{
    status: number;
    headers: Record<string, unknown>;
    text: string;
  }>((resolve, reject) => {
    const req = httpRequest({
      socketPath: c.files.serverSock,
      method: 'POST',
      path: '/restore',
      agent: false,
    });
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.end(JSON.stringify(RESTORE_BODY));
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers['transfer-encoding'], 'chunked');
  assert.equal(head.headers['content-type'], 'application/x-ndjson; charset=utf-8');
  assert.equal(head.headers['content-length'], undefined);
  assert.equal(
    head.text,
    `${JSON.stringify({ line: 'restore: 2 sessions' })}\n${JSON.stringify({ line: 'started 0b5f3c1e ORB-2107 fix' })}\n${JSON.stringify(OUTCOME)}\n`,
  );
});

test('the asker closing its connection after the first line fires `closed` within a second; the server goes on', async (t) => {
  let closedAfterMs: number | null = null;
  let abortedAt = 0;
  const fake = fakeLaunch({
    restore: async (_request, write, closed) => {
      write({ line: 'restore: 2 sessions' });
      await aborted(closed, 5000);
      closedAfterMs = performance.now() - abortedAt;
      // What the run writes from then on goes nowhere, and throws nothing.
      write({ line: 'stopped: the command that asked for it stopped' });
      write(OUTCOME);
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const controller = new AbortController();
  const lines: string[] = [];
  const answer = c.d.platform.net.requestUnix(c.files.serverSock, {
    method: 'POST',
    path: '/restore',
    body: RESTORE_BODY,
    timeoutMs: 10_000,
    signal: controller.signal,
    onLine: (line) => {
      lines.push(line);
      abortedAt = performance.now();
      controller.abort();
    },
  });
  await assert.rejects(answer, { name: 'AbortError' });
  await waitFor(() => closedAfterMs !== null);
  assert.ok((closedAfterMs ?? Infinity) < 1000, `closed after ${closedAfterMs} ms`);
  assert.deepEqual(lines, [JSON.stringify({ line: 'restore: 2 sessions' })]);
  assert.equal(fake.closed[0]?.aborted, true);
  await delay(50);
  assert.deepEqual(await c.client.ping(), PING);
  assert.deepEqual(c.logs, []);
});

test('a resume or new whose launch rejects is 500, logged by kind without its message; the next request is answered', async (t) => {
  const failure = (): Promise<never> =>
    Promise.reject(Object.assign(new Error('MARKER-c9d0 /home/dev/secret'), { code: 'EACCES' }));
  const fake = fakeLaunch({ resume: failure, newSession: failure });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  assert.deepEqual(await ask(c, 'POST', '/resume', RESUME_BODY), {
    status: 500,
    body: { error: 'failed' },
  });
  assert.deepEqual(await ask(c, 'POST', '/new', NEW_BODY), {
    status: 500,
    body: { error: 'failed' },
  });
  assert.deepEqual(c.logs, [
    'server.sock: resume failed (Error (EACCES))',
    'server.sock: new failed (Error (EACCES))',
  ]);
  assert.deepEqual(await c.client.ping(), PING);
});

test('a launch that throws at once, or a launchState that throws, is answered as one that rejects', async (t) => {
  const fake = fakeLaunch({
    resume: () => {
      throw new TypeError('MARKER-e1f2');
    },
  });
  let throwing = false;
  const c = await startControl(t, () => ({
    launch: fake.launch,
    launchState: () => {
      if (throwing) throw new RangeError('MARKER-a3b4');
      return null;
    },
  }));
  assert.deepEqual(await ask(c, 'POST', '/resume', RESUME_BODY), {
    status: 500,
    body: { error: 'failed' },
  });
  throwing = true;
  assert.deepEqual(await ask(c, 'POST', '/new', NEW_BODY), {
    status: 500,
    body: { error: 'failed' },
  });
  assert.deepEqual(c.logs, [
    'server.sock: resume failed (TypeError)',
    'server.sock: new failed (RangeError)',
  ]);
  assert.equal(fake.calls.length, 1); // the resume; the new was never handed on
});

test('a restore that rejects after its first line ends the answer without an outcome; one that rejects before any line is 500; both logged by kind', async (t) => {
  let early = false;
  const fake = fakeLaunch({
    restore: async (_request, write) => {
      if (!early) write({ line: 'restore: 2 sessions' });
      await delay(10);
      throw Object.assign(new Error('MARKER-5a6b'), { code: 'ERR_SQLITE_ERROR' });
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  assert.deepEqual(await restoreLines(c), {
    status: 200,
    lines: [{ line: 'restore: 2 sessions' }],
  });
  early = true;
  assert.deepEqual(await ask(c, 'POST', '/restore', RESTORE_BODY), {
    status: 500,
    body: { error: 'failed' },
  });
  assert.deepEqual(c.logs, [
    'server.sock: restore failed (Error (ERR_SQLITE_ERROR))',
    'server.sock: restore failed (Error (ERR_SQLITE_ERROR))',
  ]);
  assert.deepEqual(await c.client.ping(), PING);
});

test('a launch that answers after its asker went away writes into nothing; the server goes on', async (t) => {
  const answered = Promise.withResolvers<void>();
  const fake = fakeLaunch({
    resume: async () => {
      await delay(100);
      answered.resolve();
      return ANSWER;
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const controller = new AbortController();
  const asked = c.d.platform.net.requestUnix(c.files.serverSock, {
    method: 'POST',
    path: '/resume',
    body: RESUME_BODY,
    timeoutMs: 5000,
    signal: controller.signal,
  });
  await waitFor(() => fake.calls.length === 1);
  controller.abort();
  await assert.rejects(asked, { name: 'AbortError' });
  await answered.promise;
  await delay(20);
  assert.deepEqual(await c.client.ping(), PING);
  assert.deepEqual(c.logs, []);
});

test('a hostile label or field in a refused body is not in the log, nor in the answer', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const hostile: [string, unknown][] = [
    ['/new', { ...NEW_BODY, label: `MARKER-7c8d${'x'.repeat(1100)}` }],
    ['/new', { ...NEW_BODY, dir: 'MARKER-7c8d'.repeat(500) }],
    ['/new', { ...NEW_BODY, dir: '/home/MARKER-7c8d\u0000' }],
    ['/new', { ...NEW_BODY, flags: ['--model', 'MARKER-7c8d\u0000'] }],
    ['/new', { ...NEW_BODY, flags: [['MARKER-7c8d']] }],
    ['/new', { ...NEW_BODY, argv: ['MARKER-7c8d'] }],
    ['/new', { ...NEW_BODY, 'MARKER-7c8d': 1 }],
    ['/resume', { sessionId: 'MARKER-7c8d' }],
    ['/restore', { sessionIds: ['MARKER-7c8d'], all: false }],
  ];
  for (const [path, body] of hostile) {
    const answer = await ask(c, 'POST', path, body);
    assert.equal(answer.status, 400, path);
    // The whole answer is the kind: fixed text, nothing of the body.
    assert.deepEqual(Object.keys(answer.body as object), ['error'], path);
    assert.match((answer.body as { error: string }).error, /^body[\w.]*: [a-z ]+$/, path);
    assert.ok(!JSON.stringify(answer.body).includes('MARKER'), JSON.stringify(answer.body));
  }
  assert.equal(c.logs.length, hostile.length, c.logs.join('\n'));
  for (const line of c.logs) {
    assert.match(line, /^server\.sock: refused a request \(body[\w.]*: [a-z ]+\)$/);
  }
  assert.ok(!c.logs.join('\n').includes('MARKER'), c.logs.join('\n'));
  assert.deepEqual(fake.calls, []);
});

test('every field of a body reaches launch as it was sent: a group, a null label, all true, a blank label, a repeated flag', async (t) => {
  const fake = fakeLaunch();
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const news: NewRequest[] = [
    { dir: '/home/dev/projects/web', label: null, group: 'ORB-2107', flags: [] },
    { dir: '/home/dev', label: 'a label', group: 'a group', flags: ['--model', 'sonnet'] },
    // C3: `--label ' '` reaches prepareNew as typed, whose refusal is the answer (exit 2).
    { dir: '/home/dev', label: ' ', group: '', flags: ['-v', '-v'] },
    { dir: '/home/dev', label: '  ORB-2107 fix  ', group: ' g ', flags: ['--add-dir', '/a'] },
  ];
  const restores: RestoreRequest[] = [
    { sessionIds: [S2], all: true },
    { sessionIds: [S2, S1], all: false },
  ];
  for (const body of news) {
    assert.equal((await ask(c, 'POST', '/new', body)).status, 200);
  }
  for (const body of restores) {
    assert.equal((await restoreLines(c, body)).status, 200);
  }
  assert.deepEqual(fake.calls, [
    ...news.map((request) => ({ route: 'new', request })),
    ...restores.map((request) => ({ route: 'restore', request })),
  ]);
});

test('a resume whose launch resolves with what JSON cannot write is 500, logged by kind; the server goes on', async (t) => {
  const cycle: Record<string, unknown> = { code: 0, lines: [], sessionId: null };
  cycle['self'] = cycle;
  const answers: unknown[] = [undefined, { ...ANSWER, code: 0n }, cycle];
  let next = 0;
  const fake = fakeLaunch({
    resume: () => Promise.resolve(answers[next++] as LaunchAnswer),
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  for (let n = 0; n < answers.length; n++) {
    assert.deepEqual(await ask(c, 'POST', '/resume', RESUME_BODY), {
      status: 500,
      body: { error: 'failed' },
    });
  }
  assert.equal(c.logs.length, answers.length, c.logs.join('\n'));
  for (const line of c.logs) {
    assert.match(line, /^server\.sock: resume failed \(TypeError( \([A-Z_]+\))?\)$/);
  }
  assert.deepEqual(await c.client.ping(), PING);
});

test('what a restore writes after its promise settled goes nowhere, also while its answer is not yet flushed', async (t) => {
  let late: ((line: RestoreStreamLine) => void) | null = null;
  const settled = Promise.withResolvers<void>();
  const fake = fakeLaunch({
    restore: async (_request, write) => {
      // More than the socket holds, to an asker that does not read: the answer stays unflushed.
      const filler = 'x'.repeat(1024);
      for (let at = 0; at < 3000; at++) write({ line: filler });
      write(OUTCOME);
      late = write;
      settled.resolve();
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const stalled = createConnection({ path: c.files.serverSock });
  t.after(() => {
    stalled.destroy();
  });
  await once(stalled, 'connect');
  stalled.pause();
  const body = JSON.stringify(RESTORE_BODY);
  stalled.write(
    `POST /restore HTTP/1.1\r\nHost: skydeck\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
  await settled.promise;
  await delay(20); // the run's end is handled: the answer ended, not yet flushed
  assert.ok(late !== null);
  (late as (line: RestoreStreamLine) => void)({ line: 'after the outcome' });
  (late as (line: RestoreStreamLine) => void)(OUTCOME);
  await delay(50);
  assert.deepEqual(await c.client.ping(), PING);
  assert.deepEqual(c.logs, []);
  stalled.destroy();
  await delay(20);
  (late as (line: RestoreStreamLine) => void)({ line: 'after the asker went' });
  assert.deepEqual(await c.client.ping(), PING);
});

test('the restore answer ends when the run settles, not at its outcome line', async (t) => {
  const release = Promise.withResolvers<void>();
  const fake = fakeLaunch({
    restore: async (_request, write) => {
      write({ line: 'restore: 2 sessions' });
      write(OUTCOME);
      await Promise.race([release.promise, delay(5000)]);
    },
  });
  const c = await startControl(t, () => ({ launch: fake.launch }));
  const lines: unknown[] = [];
  let ended = false;
  const answer = c.d.platform.net
    .requestUnix(c.files.serverSock, {
      method: 'POST',
      path: '/restore',
      body: RESTORE_BODY,
      timeoutMs: 10_000,
      onLine: (line) => lines.push(JSON.parse(line)),
    })
    .finally(() => {
      ended = true;
    });
  await waitFor(() => lines.length === 2);
  await delay(100);
  assert.equal(
    ended,
    false,
    'the answer goes on after the outcome line while the run has not settled',
  );
  release.resolve();
  assert.deepEqual(await answer, { status: 200, body: null });
  assert.deepEqual(lines, [{ line: 'restore: 2 sessions' }, OUTCOME]);
});

// ---------------------------------------------------------------------------------------------
// Issue #235 (S2 8.3): POST /env-digest, the names and keyed hashes of the server's copy

const MARKED_VALUE = 'MARKED-0123456789-secret';
const COPY: Record<string, string> = {
  HOME: '/home/dev',
  TOKEN: MARKED_VALUE,
  EMPTY: '',
  TERM: 'xterm-256color',
  PATH: '/usr/local/bin:/usr/bin:/opt/MARKEDdir/bin',
};
const KEY_A = new Uint8Array(32).fill(0x11);
const KEY_B = new Uint8Array(32).fill(0x22);
const keyText = (key: Uint8Array): string => Buffer.from(key).toString('base64url');

/** A handler whose envDigest is that of COPY, counting its calls. */
async function digestControl(t: TestContext): Promise<{ c: Control; digests: () => number }> {
  let digests = 0;
  const c = await startControl(t, () => ({
    envDigest: (key) => (digests++, digestEnvironment(COPY, key)),
  }));
  return { c, digests: () => digests };
}

test('POST /env-digest answers the names and keyed hashes of the copy: the shape', async (t) => {
  const { c, digests } = await digestControl(t);

  const answer = await c.client.envDigest(KEY_A);
  assert.notEqual(answer, 'unknown-route');
  assert.deepEqual(answer, digestEnvironment(COPY, KEY_A));
  assert.deepEqual(
    (answer as EnvDigestAnswer).variables.map(([name]) => name),
    ['EMPTY', 'HOME', 'TOKEN'],
  );
  assert.equal((answer as EnvDigestAnswer).path?.length, 3);

  const rawAnswer = await raw(
    c.files.serverSock,
    'POST',
    '/env-digest',
    JSON.stringify({ key: keyText(KEY_A) }),
  );
  assert.equal(rawAnswer.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(rawAnswer.text) as object), ['variables', 'path']);
  assert.equal(digests(), 2);
});

test('two keys give different hashes for every name and entry', async (t) => {
  const { c } = await digestControl(t);
  const a = (await c.client.envDigest(KEY_A)) as EnvDigestAnswer;
  const b = (await c.client.envDigest(KEY_B)) as EnvDigestAnswer;

  const hashes = (answer: EnvDigestAnswer): string[] => [
    ...answer.variables.map(([, hash]) => hash),
    ...(answer.path ?? []),
  ];
  const first = new Set(hashes(a));
  assert.equal(first.size, 6);
  for (const hash of hashes(b)) assert.equal(first.has(hash), false);
});

test('no value and no part of one is in the answer', async (t) => {
  const { c } = await digestControl(t);
  const { text } = await raw(
    c.files.serverSock,
    'POST',
    '/env-digest',
    JSON.stringify({ key: keyText(KEY_A) }),
  );

  const half = MARKED_VALUE.length / 2;
  for (const part of [
    MARKED_VALUE,
    MARKED_VALUE.slice(0, half),
    MARKED_VALUE.slice(half),
    '/home/dev',
    '/usr/local/bin',
    '/opt/MARKEDdir/bin',
    'MARKED',
  ]) {
    assert.equal(text.includes(part), false, part);
  }
});

test('a bad or missing key is refused with its kind and the dependency is not called; the log holds the kind, never the text', async (t) => {
  const { c, digests } = await digestControl(t);
  const good = keyText(KEY_A);
  const cases: [string, string][] = [
    ['', 'body: not JSON'],
    ['[1]', 'body: not an object'],
    ['{}', 'body.key: missing'],
    [JSON.stringify({ key: 42 }), 'body.key: wrong type'],
    [JSON.stringify({ key: good.slice(1) }), 'body.key: wrong value'],
    [JSON.stringify({ key: `${good}A` }), 'body.key: wrong value'],
    [JSON.stringify({ key: `${good}=` }), 'body.key: wrong value'],
    [JSON.stringify({ key: `${good.slice(0, 42)}B` }), 'body.key: wrong value'],
    [JSON.stringify({ key: good, MARKED: MARKED_VALUE }), 'body: unknown field'],
  ];
  for (const [body, kind] of cases) {
    const answer = await raw(c.files.serverSock, 'POST', '/env-digest', body);
    assert.equal(answer.status, 400, body);
    assert.deepEqual(JSON.parse(answer.text), { error: kind }, body);
  }
  const method = await raw(c.files.serverSock, 'GET', '/env-digest');
  assert.equal(method.status, 404);
  assert.deepEqual(JSON.parse(method.text), { error: 'route: method' });

  assert.equal(digests(), 0);
  assert.deepEqual(c.logs, [
    ...cases.map(([, kind]) => `server.sock: refused a request (${kind})`),
    'server.sock: refused a request (route: method)',
  ]);
  for (const line of c.logs) {
    assert.equal(line.includes(MARKED_VALUE), false, line);
    assert.equal(line.includes(good.slice(0, 20)), false, line);
  }
});

test('nothing is logged for a request that succeeds', async (t) => {
  const { c } = await digestControl(t);
  await c.client.envDigest(KEY_A);
  await c.client.envDigest(KEY_B);
  assert.deepEqual(c.logs, []);
});

test("without envDigest the route is 404 route: unknown whatever its body, and the client says 'unknown-route'", async (t) => {
  const c = await startControl(t);
  for (const body of [
    '',
    '{}',
    JSON.stringify({ key: keyText(KEY_A) }),
    JSON.stringify({ x: 1 }),
  ]) {
    const answer = await raw(c.files.serverSock, 'POST', '/env-digest', body);
    assert.equal(answer.status, 404, body);
    assert.deepEqual(JSON.parse(answer.text), { error: 'route: unknown' }, body);
  }
  assert.equal(await c.client.envDigest(KEY_A), 'unknown-route');
});

test('an envDigest that throws is 500, logged by kind, and the next request is answered', async (t) => {
  let fail = true;
  const c = await startControl(t, () => ({
    envDigest: (key) => {
      if (fail) throw new TypeError(`MARKED ${MARKED_VALUE}`);
      return digestEnvironment(COPY, key);
    },
  }));

  await assert.rejects(c.client.envDigest(KEY_A), (error: unknown) => {
    assert.ok(error instanceof SkydeckError);
    assert.equal(error.message, "the window's server refused POST /env-digest (500: failed)");
    return true;
  });
  assert.deepEqual(c.logs, ['server.sock: env-digest failed (TypeError)']);
  fail = false;
  assert.deepEqual(await c.client.envDigest(KEY_A), digestEnvironment(COPY, KEY_A));
});

test('the client: a 500 and an answer of another shape are SkydeckErrors that name the route and hold no name or hash; a key that is not 32 bytes is a RangeError and nothing is sent; a newer field is left out', async () => {
  const good = digestEnvironment(COPY, KEY_A);
  const hash = good.variables[0]?.[1] ?? '';
  const bad: unknown[] = [
    null,
    'text',
    [],
    { variables: 1, path: null },
    { variables: [['A', hash.slice(1)]], path: null },
    { variables: [['A', `${hash}x`]], path: null },
    {
      variables: [
        ['A', hash],
        ['A', hash],
      ],
      path: null,
    },
    { variables: [['A', hash, hash]], path: null },
    { variables: [['', hash]], path: null },
    { variables: [[1, hash]], path: null },
    { variables: [], path: hash },
    { variables: [], path: [hash.slice(2)] },
    { variables: [] },
    { path: null },
  ];
  for (const body of bad) {
    const { net } = fakeNet(answering(200, body));
    await assert.rejects(controlClient(net, SOCK).envDigest(KEY_A), (error: unknown) => {
      assert.ok(error instanceof SkydeckError, JSON.stringify(body));
      assert.equal(
        error.message,
        "the window's server gave an answer to POST /env-digest that cannot be read",
      );
      return true;
    });
  }
  const failures: [() => Promise<{ status: number; body: unknown }>, string][] = [
    [
      answering(500, { error: 'failed' }),
      "the window's server refused POST /env-digest (500: failed)",
    ],
    [
      answering(404, { error: 'token: unknown' }),
      "the window's server refused POST /env-digest (404: token: unknown)",
    ],
    [failing('ETIMEDOUT'), "the window's server did not answer POST /env-digest within 5 s"],
    [failing('ECONNREFUSED'), `the window's server does not run (nothing answers on ${SOCK})`],
  ];
  for (const [answer, message] of failures) {
    const { net } = fakeNet(answer);
    await assert.rejects(controlClient(net, SOCK).envDigest(KEY_A), (error: unknown) => {
      assert.ok(error instanceof SkydeckError);
      assert.equal(error.message, message);
      assert.equal(error.message.includes(keyText(KEY_A).slice(0, 10)), false);
      return true;
    });
  }

  const { net, sent } = fakeNet(answering(200, { ...good, newer: 1 }));
  for (const key of [new Uint8Array(31), new Uint8Array(33), new Uint8Array(0)]) {
    await assert.rejects(controlClient(net, SOCK).envDigest(key), RangeError);
  }
  assert.equal(sent.length, 0);
  assert.deepEqual(await controlClient(net, SOCK).envDigest(KEY_A), good);
  assert.deepEqual(await controlClient(net, SOCK).envDigest(KEY_A, 1000), good);
  assert.deepEqual(
    sent.map(({ method, path, body, timeoutMs }) => ({ method, path, body, timeoutMs })),
    [
      { method: 'POST', path: '/env-digest', body: { key: keyText(KEY_A) }, timeoutMs: 5000 },
      { method: 'POST', path: '/env-digest', body: { key: keyText(KEY_A) }, timeoutMs: 1000 },
    ],
  );
  const { net: none } = fakeNet(answering(200, { variables: [], path: null }));
  assert.deepEqual(await controlClient(none, SOCK).envDigest(KEY_A), { variables: [], path: null });
  const { net: slow } = fakeNet(failing('ETIMEDOUT'));
  await assert.rejects(controlClient(slow, SOCK).envDigest(KEY_A, 1000), {
    message: "the window's server did not answer POST /env-digest within 1 s",
  });
});

// ---------------------------------------------------------------------------------------------
// S2 7.11 (S2 8.3): POST /end-watches

test('POST /end-watches answers how many watches were ended, once the dependency has run; it is logged', async (t) => {
  let calls = 0;
  const c = await startControl(t, () => ({ endWatches: () => (calls++, 2) }));
  assert.equal(await c.client.endWatches(1000), 2);
  assert.deepEqual(await ask(c, 'POST', '/end-watches', {}), {
    status: 200,
    body: { ok: true, ended: 2 },
  });
  assert.equal(calls, 2);
  assert.equal(c.calls.shutdown, 0, 'the server goes on');
  assert.deepEqual(c.logs, Array(2).fill('server.sock: the watches are ended (2)'));

  const field = await raw(c.files.serverSock, 'POST', '/end-watches', '{"now":true}');
  const get = await raw(c.files.serverSock, 'GET', '/end-watches');
  assert.deepEqual([field.status, get.status, calls], [400, 404, 2]);
});

test('without endWatches (a server before the route) it is 404 route: unknown, one that throws 500; the client rejects for both and for an answer it cannot read', async (t) => {
  const none = await startControl(t);
  for (const body of ['', '{}', '{"x":1}']) {
    const answer = await raw(none.files.serverSock, 'POST', '/end-watches', body);
    assert.equal(answer.status, 404, body);
    assert.deepEqual(JSON.parse(answer.text), { error: 'route: unknown' }, body);
  }
  await assert.rejects(none.client.endWatches(1000), SkydeckError);

  const throws = await startControl(t, () => ({
    endWatches: () => {
      throw new TypeError('not said');
    },
  }));
  await assert.rejects(throws.client.endWatches(1000), SkydeckError);
  assert.deepEqual(throws.logs, ['server.sock: end-watches failed (TypeError)']);

  for (const ended of [-1, 1.5, '2', undefined]) {
    const { net } = fakeNet(() => Promise.resolve({ status: 200, body: { ok: true, ended } }));
    await assert.rejects(controlClient(net, SOCK).endWatches(1000), SkydeckError, String(ended));
  }
});
