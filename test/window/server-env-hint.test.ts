// Issue #234 (S2 5.2): the environment hint on the window's server. A page gets `env-hint` after
// its start (null for no bar); every page is told when it changes — by the tick, at once at the
// acts that start programs with the server's environment (new, resume, restart, shell, restore)
// and at a change of `window.envHint`; × (`env-hint-seen`) closes it on every page and is stored,
// so that a second server with the same environment (what "Update now" leaves) shows nothing, and
// a later change shows it again; a server with a fresh environment shows nothing; a file dated
// later than now raises nothing until its date has passed. `GET /status` (what `doctor` reads)
// looks afresh at each request, whatever the setting and the ×. The sandbox's login shell is the
// stand-in, so its one startup file is `<home>/.profile`; one case names zsh, with a ZDOTDIR in the
// sandbox, to prove that the server hands the hint its login shell and its environment. Real
// clock: every time is many minutes away from now and, but in the case of a file dated later than
// now, before now. In the test process (A19) on the sandbox's platform; never a real home or a
// real startup file. Issue #235's `POST /env-digest` on a running server is at the end: it answers
// for the server's own copy, and logs nothing.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Ns } from '../../src/platform/types.ts';
import { controlClient } from '../../src/window/client.ts';
import { digestEnvironment } from '../../src/window/env-compare.ts';
import { DISMISSED_KEY } from '../../src/window/env-hint.ts';
import type { EnvHintPayload } from '../../src/window/protocol.ts';
import { sleep } from '../helpers/keeper.ts';
import { S3 } from '../helpers/platform.ts';
import { connectTestPage, serverSandbox, WAIT_MS } from '../helpers/window.ts';
import type { ServerSandbox, StartOptions, TestPage } from '../helpers/window.ts';

const MIN: Ns = 60_000_000_000n;
const HOUR: Ns = 60n * MIN;
/** A wait in which a tick of `envHintEveryMs: 50` has looked several times. */
const SEVERAL_TICKS_MS = 2500;

interface Hinted {
  d: ServerSandbox;
  /** When the servers' environment was taken: two hours before the test began. */
  taken: Ns;
  now(): Ns;
  /** Writes `<home>/.profile` with its modification time at `ns`. */
  profileAt(ns: Ns): void;
  /** The bar as a page gets it for `.profile`. */
  shown: EnvHintPayload;
}

function hinted(t: TestContext, window: Record<string, unknown> = {}): Hinted {
  const taken = BigInt(Date.now()) * 1_000_000n - 2n * HOUR;
  const d = serverSandbox(t, { env: { SKYDECK_ENV_AT: String(taken) }, window });
  const profile = join(d.s.home, '.profile');
  return {
    d,
    taken,
    now: () => d.platform.clock.nowNs(),
    profileAt: (ns) => {
      writeFileSync(profile, 'export SOMETHING=1\n');
      const seconds = Number(ns / 1_000_000_000n);
      utimesSync(profile, seconds, seconds);
    },
    shown: { file: '~/.profile', takenAtNs: String(taken) },
  };
}

/** The `env-hint` messages `page` received so far. */
function hints(page: TestPage): (EnvHintPayload | null)[] {
  return page.all.flatMap((item) =>
    'text' in item && item.text.t === 'env-hint' ? [item.text.hint] : [],
  );
}

async function nextHint(
  page: TestPage,
  what: string,
  timeoutMs?: number,
): Promise<EnvHintPayload | null> {
  return (await page.next('env-hint', what, timeoutMs)).hint;
}

async function start(
  t: TestContext,
  h: Hinted,
  options: StartOptions = {},
): Promise<{ stop(): Promise<void>; page(): Promise<TestPage> }> {
  const running = await h.d.start(options);
  return {
    stop: () => running.server.stop('the test restarts the server'),
    page: () => connectTestPage(t, h.d, running.server),
  };
}

describe('the environment hint through the server (S2 5.2)', () => {
  test('no startup file, and one older than the copy: a page gets env-hint null after its start', async (t) => {
    const h = hinted(t);
    const first = await start(t, h);
    assert.equal(await nextHint(await first.page(), 'no file'), null);
    await first.stop();
    h.profileAt(h.taken - HOUR);
    const second = await start(t, h);
    assert.equal(await nextHint(await second.page(), 'an older file'), null);
  });

  test('a file modified after the copy: every page gets the bar on connect, with the carried time', async (t) => {
    const h = hinted(t);
    h.profileAt(h.now() - HOUR);
    const server = await start(t, h);
    const a = await server.page();
    const b = await server.page();
    assert.deepEqual(await nextHint(a, 'the bar on a'), h.shown);
    assert.deepEqual(await nextHint(b, 'the bar on b'), h.shown);
  });

  test('the tick: a file changed while the server runs reaches every page', async (t) => {
    const h = hinted(t);
    const server = await start(t, h, { envHintEveryMs: 50 });
    const a = await server.page();
    const b = await server.page();
    assert.equal(await nextHint(a, 'none yet on a'), null);
    assert.equal(await nextHint(b, 'none yet on b'), null);
    h.profileAt(h.now() - HOUR);
    assert.deepEqual(await nextHint(a, 'the tick on a'), h.shown);
    assert.deepEqual(await nextHint(b, 'the tick on b'), h.shown);
  });

  test('the five acts that start programs look at once, whatever they answer; another act does not', async (t) => {
    const h = hinted(t);
    // An hour between two looks of the tick: only an act can bring the bar.
    const server = await start(t, h, { envHintEveryMs: 3_600_000 });
    const page = await server.page();
    assert.equal(await nextHint(page, 'none at the start'), null);
    const missing = join(h.d.s.root, 'not-there');

    const rounds: { at: Ns; act: Parameters<TestPage['act']>[0] }[] = [
      {
        at: h.now() - 70n * MIN,
        act: { kind: 'new', dir: missing, label: '', group: '', flags: '', cols: 80, rows: 24 },
      },
      { at: h.now() - 60n * MIN, act: { kind: 'resume', sessionId: S3, cols: 80, rows: 24 } },
      {
        at: h.now() - 50n * MIN,
        act: { kind: 'restart', term: '0123456789ab', sessionId: S3 },
      },
      { at: h.now() - 40n * MIN, act: { kind: 'shell', term: '0123456789ab', cols: 80, rows: 24 } },
      { at: h.now() - 30n * MIN, act: { kind: 'restore', sessionIds: [S3] } },
    ];
    for (const [index, round] of rounds.entries()) {
      if (index > 0) {
        const seen = await page.act({ kind: 'env-hint-seen' });
        assert.equal(seen.ok, true, JSON.stringify(seen));
        assert.equal(await nextHint(page, `dismissed before ${round.act.kind}`), null);
      }
      h.profileAt(round.at);
      const answer = await page.act(round.act);
      // Whatever it answers (each but the restore is refused: nothing there to start), it
      // looked first.
      if (round.act.kind !== 'restore') assert.equal(answer.ok, false, JSON.stringify(answer));
      assert.deepEqual(await nextHint(page, `the bar at ${round.act.kind}`), h.shown);
    }

    // Another kind does not look.
    const seen = await page.act({ kind: 'env-hint-seen' });
    assert.equal(seen.ok, true, JSON.stringify(seen));
    assert.equal(await nextHint(page, 'dismissed before close-terminal'), null);
    h.profileAt(h.now() - 20n * MIN);
    const count = hints(page).length;
    await page.act({ kind: 'close-terminal', term: '0123456789ab' });
    await sleep(1000);
    assert.equal(hints(page).length, count, 'close-terminal brought no look');
    // The file would have counted: only no look was made.
    await page.act({
      kind: 'new',
      dir: missing,
      label: '',
      group: '',
      flags: '',
      cols: 80,
      rows: 24,
    });
    assert.deepEqual(await nextHint(page, 'the bar at the last new'), h.shown);
  });

  test('×: every page gets null and the file’s time is stored; a second server with the same environment shows nothing; a later change shows it again', async (t) => {
    const h = hinted(t);
    const at = h.now() - HOUR;
    h.profileAt(at);
    const first = await start(t, h, { envHintEveryMs: 50 });
    const a = await first.page();
    const b = await first.page();
    assert.deepEqual(await nextHint(a, 'the bar on a'), h.shown);
    assert.deepEqual(await nextHint(b, 'the bar on b'), h.shown);
    const seen = await a.act({ kind: 'env-hint-seen' });
    assert.equal(seen.ok, true, JSON.stringify(seen));
    assert.equal(await nextHint(a, 'gone on a'), null);
    assert.equal(await nextHint(b, 'gone on b'), null);
    assert.equal(
      h.d.deck.store.getKv(DISMISSED_KEY),
      String((at / 1_000_000_000n) * 1_000_000_000n),
    );
    await first.stop();

    // What "Update now" leaves: the same environment, so the same SKYDECK_ENV_AT.
    const second = await start(t, h, { envHintEveryMs: 50 });
    const c = await second.page();
    assert.equal(await nextHint(c, 'still dismissed'), null);
    await sleep(500);
    assert.deepEqual(hints(c), [null]);
    h.profileAt(h.now() - 30n * MIN);
    assert.deepEqual(await nextHint(c, 'a later change'), h.shown);
  });

  test('a server with a fresh environment (as skydeck window --restart in a terminal starts one): no bar, with no click', async (t) => {
    const h = hinted(t);
    h.profileAt(h.now() - HOUR);
    const first = await start(t, h);
    assert.deepEqual(await nextHint(await first.page(), 'the bar'), h.shown);
    await first.stop();
    const second = await start(t, h, {
      platform: (p) => {
        const { SKYDECK_ENV_AT: carried, ...env } = p.env;
        assert.equal(carried, String(h.taken));
        return { ...p, env };
      },
    });
    assert.equal(await nextHint(await second.page(), 'a fresh environment'), null);
    assert.equal(h.d.deck.store.getKv(DISMISSED_KEY), null, 'nothing was dismissed');
  });

  test('the setting: off takes the bar away from every page at once; back to the default shows it at once', async (t) => {
    const h = hinted(t);
    h.profileAt(h.now() - HOUR);
    // An hour between two looks of the tick: only the change of the setting can bring a look.
    const server = await start(t, h, { envHintEveryMs: 3_600_000 });
    const a = await server.page();
    const b = await server.page();
    assert.deepEqual(await nextHint(a, 'the bar on a'), h.shown);
    assert.deepEqual(await nextHint(b, 'the bar on b'), h.shown);
    const off = await a.act({ kind: 'setting-set', key: 'window.envHint', value: 'off' });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.equal(await nextHint(a, 'off on a'), null);
    assert.equal(await nextHint(b, 'off on b'), null);
    const back = await b.act({ kind: 'setting-default', key: 'window.envHint' });
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.deepEqual(await nextHint(a, 'on again on a'), h.shown);
    assert.deepEqual(await nextHint(b, 'on again on b'), h.shown);
  });

  test('the setting off in the file: no bar on connect, nor after several looks of the tick', async (t) => {
    const h = hinted(t, { envHint: 'off' });
    h.profileAt(h.now() - HOUR);
    const server = await start(t, h, { envHintEveryMs: 50 });
    const page = await server.page();
    assert.equal(await nextHint(page, 'off: nothing on connect'), null);
    h.profileAt(h.now() - 30n * MIN);
    await sleep(SEVERAL_TICKS_MS);
    assert.deepEqual(hints(page), [null]);
  });

  test('a file dated later than now raises nothing, also after several looks; once dated before now it does', async (t) => {
    const h = hinted(t);
    h.profileAt(h.now() + HOUR);
    const server = await start(t, h, { envHintEveryMs: 50 });
    const page = await server.page();
    assert.equal(await nextHint(page, 'nothing on connect'), null);
    await sleep(SEVERAL_TICKS_MS);
    assert.deepEqual(hints(page), [null]);
    h.profileAt(h.now() - 10n * MIN);
    assert.deepEqual(await nextHint(page, 'the bar', WAIT_MS), h.shown);
  });

  test('GET /status names the newest startup file after the copy, afresh at each request, whatever the setting and the ×', async (t) => {
    const h = hinted(t);
    const status = (): ReturnType<ReturnType<typeof controlClient>['status']> =>
      controlClient(h.d.platform.net, h.d.files.serverSock).status();
    h.profileAt(h.taken - HOUR);
    const server = await start(t, h, { envHintEveryMs: 3_600_000 });
    assert.equal((await status()).envChanged, null, 'older than the copy');
    h.profileAt(h.now() + HOUR);
    assert.equal((await status()).envChanged, null, 'dated later than now');
    const at = h.now() - HOUR;
    h.profileAt(at);
    const changed = {
      file: '~/.profile',
      changedAtNs: String((at / 1_000_000_000n) * 1_000_000_000n),
    };
    assert.deepEqual((await status()).envChanged, changed, 'a fresh look, with no tick');
    const page = await server.page();
    assert.equal(await nextHint(page, 'the first tick’s look: none yet'), null);
    // An act that looks, so that the bar shows and its × has something to dismiss.
    const missing = join(h.d.s.root, 'not-there');
    await page.act({
      kind: 'new',
      dir: missing,
      label: '',
      group: '',
      flags: '',
      cols: 80,
      rows: 24,
    });
    assert.deepEqual(await nextHint(page, 'the bar'), h.shown);
    const seen = await page.act({ kind: 'env-hint-seen' });
    assert.equal(seen.ok, true, JSON.stringify(seen));
    assert.deepEqual((await status()).envChanged, changed, 'after the ×');
    const off = await page.act({ kind: 'setting-set', key: 'window.envHint', value: 'off' });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.deepEqual((await status()).envChanged, changed, 'with the setting off');
  });

  test('the server hands the hint its login shell and its environment: zsh with a ZDOTDIR in the sandbox, a newer .zshrc there', async (t) => {
    const h = hinted(t);
    const zdotdir = join(h.d.s.home, '.config', 'zsh');
    mkdirSync(zdotdir, { recursive: true });
    const zshrc = join(zdotdir, '.zshrc');
    writeFileSync(zshrc, 'export SOMETHING=1\n');
    const seconds = Number((h.now() - HOUR) / 1_000_000_000n);
    utimesSync(zshrc, seconds, seconds);
    const server = await start(t, h, {
      platform: (p) => ({ ...p, loginShell: '/bin/zsh', env: { ...p.env, ZDOTDIR: zdotdir } }),
    });
    assert.deepEqual(await nextHint(await server.page(), 'the bar for .zshrc'), {
      file: '~/.config/zsh/.zshrc',
      takenAtNs: String(h.taken),
    });
  });
});

describe('POST /env-digest on a running server (issue #235, S2 8.3)', () => {
  test("it answers for the server's own copy: a variable of its environment under the hash of its value, a skipped one not, and server.log holds no line for it", async (t) => {
    const marked = `MARKED-${randomBytes(9).toString('hex')}`;
    const d = serverSandbox(t, {
      env: { MARKED_VAR: marked, TERM: 'screen', SKYDECK_ENV_ORIGIN: '/an/origin' },
    });
    const test = await d.start();
    const key = new Uint8Array(randomBytes(32));
    const client = controlClient(d.platform.net, d.files.serverSock);

    const answer = await client.envDigest(key);
    const again = await client.envDigest(key);

    assert.ok(answer !== 'unknown-route');
    assert.deepEqual(again, answer);
    const hashes = new Map(answer.variables);
    const expected = new Map(digestEnvironment({ MARKED_VAR: marked }, key).variables);
    assert.equal(hashes.get('MARKED_VAR'), expected.get('MARKED_VAR'));
    assert.equal(hashes.has('TERM'), false);
    assert.equal(hashes.has('SKYDECK_ENV_ORIGIN'), false);
    assert.equal(hashes.has('PATH'), false);
    assert.ok(answer.path !== null && answer.path.length > 0);
    const logged = [...test.logs(), ...d.serverLog()].join('\n');
    assert.equal(logged.includes('env-digest'), false);
    assert.equal(logged.includes('MARKED'), false);
    for (const hash of [...hashes.values(), ...answer.path]) {
      assert.equal(logged.includes(hash), false);
    }
  });
});
