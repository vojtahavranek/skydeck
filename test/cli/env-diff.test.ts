// Issue #235 (S2 5.1, 5.2, 16.3): the words of the line that names the variables the window's
// server's copy of the environment lacks, or has with another value (pure), and what `skydeck
// window` remembers of the line it said last (on a test deck's store).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  differenceLine,
  NAMES_SHOWN,
  newKey,
  SAID_KEY,
  sayEnvironmentDifference,
  WINDOW_ASK_MS,
} from '../../src/cli/env-diff.ts';
import type { Store } from '../../src/store/store.ts';
import type { ControlClient } from '../../src/window/client.ts';
import { digestEnvironment } from '../../src/window/env-compare.ts';
import { testDeck } from '../helpers/deck.ts';

const names = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `V${String(i).padStart(2, '0')}`);

const TERMINAL_TAIL =
  'sessions started from the window do not get them; to apply: run skydeck window --restart here or in a new terminal, then restart the sessions that need it';
const SHELL_TAIL =
  'sessions started from the window do not get them; to apply: open a new terminal and run skydeck window --restart, then restart the sessions that need it';

test('one name: "1 variable", in both forms', () => {
  assert.equal(
    differenceLine('terminal', ['A']),
    `this terminal has 1 variable the window's server lacks or has with another value: A; ${TERMINAL_TAIL}`,
  );
  assert.equal(
    differenceLine('fresh-shell', ['A']),
    `a fresh shell has 1 variable the window's server lacks or has with another value: A; ${SHELL_TAIL}`,
  );
});

test('2 and 12 names: all of them, joined by ", "', () => {
  assert.equal(NAMES_SHOWN, 12);
  for (const n of [2, 12]) {
    for (const [side, start, tail] of [
      ['terminal', 'this terminal has', TERMINAL_TAIL],
      ['fresh-shell', 'a fresh shell has', SHELL_TAIL],
    ] as const) {
      assert.equal(
        differenceLine(side, names(n)),
        `${start} ${n} variables the window's server lacks or has with another value: ${names(n).join(', ')}; ${tail}`,
      );
    }
  }
});

test('13 and 30 names: the first twelve, then ", and <n> more"', () => {
  for (const [n, more] of [
    [13, 1],
    [30, 18],
  ] as const) {
    for (const side of ['terminal', 'fresh-shell'] as const) {
      const line = differenceLine(side, names(n));
      assert.ok(
        line.includes(
          `${n} variables the window's server lacks or has with another value: ${names(12).join(', ')}, and ${more} more; sessions`,
        ),
        line,
      );
      assert.equal(line.includes('V12'), false, line);
    }
  }
});

test('each name passes through sanitize: no escape, no line break, no bidi control', () => {
  const line = differenceLine('terminal', ['A\u001b[31m\nB', 'C‮D', 'E\u0007F']);
  assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
  assert.ok(line.includes(': A B, CD, EF;'), line);
});

test('newKey: 32 bytes from the platform, a fresh one each time', () => {
  let calls = 0;
  const key = newKey({
    randomBytes: (n) => {
      calls += 1;
      return new Uint8Array(n).fill(calls);
    },
  });
  assert.equal(key.length, 32);
  assert.equal(calls, 1);
  assert.notDeepEqual(newKey({ randomBytes: (n) => new Uint8Array(n).fill(9) }), key);
});

// ---------------------------------------------------------------------------------------------
// skydeck window's memory of the line it said last (S2 5.1, 10.2)

const SERVER = '0123456789abcdef';
const OTHER_SERVER = 'fedcba9876543210';

interface Said {
  stderr: string[];
  waits: (number | undefined)[];
}

/**
 * sayEnvironmentDifference with this terminal's `env` against a client whose copy is `copy`
 * (or whose answer is `answer`), on `store`.
 */
async function say(
  store: Pick<Store, 'getKv' | 'setKv'>,
  env: Record<string, string>,
  copy: Record<string, string> | (() => Promise<never>) | 'unknown-route',
  server = SERVER,
): Promise<Said> {
  const said: Said = { stderr: [], waits: [] };
  const client: Pick<ControlClient, 'envDigest'> = {
    envDigest: (key, timeoutMs) => {
      said.waits.push(timeoutMs);
      if (copy === 'unknown-route') return Promise.resolve('unknown-route');
      if (typeof copy === 'function') return copy();
      return Promise.resolve(digestEnvironment(copy, key));
    },
  };
  await sayEnvironmentDifference(
    { stderr: (text) => said.stderr.push(text) },
    { platform: { env, randomBytes: (n) => new Uint8Array(randomBytes(n)) }, store },
    server,
    () => client,
  );
  return said;
}

function storeOf(t: TestContext): Store {
  return testDeck(t).deck.store;
}

test('skydeck window: a difference is said once per server and list, then remembered', async (t) => {
  const store = storeOf(t);
  const terminal = { A: '1', B: '2', SAME: 'x' };

  const first = await say(store, terminal, { SAME: 'x' });
  assert.deepEqual(first.stderr, [`skydeck: ${differenceLine('terminal', ['A', 'B'])}\n`]);
  assert.deepEqual(first.waits, [WINDOW_ASK_MS]);
  assert.equal(WINDOW_ASK_MS, 1000);
  assert.deepEqual(JSON.parse(store.getKv(SAID_KEY) ?? ''), { server: SERVER, names: ['A', 'B'] });

  assert.deepEqual((await say(store, terminal, { SAME: 'x' })).stderr, [], 'the same: silent');
  assert.equal(
    (await say(store, { ...terminal, C: '3' }, { SAME: 'x' })).stderr.length,
    1,
    'another list speaks',
  );
  assert.equal((await say(store, terminal, { SAME: 'x' })).stderr.length, 1, 'back: speaks again');
  assert.equal(
    (await say(store, terminal, { SAME: 'x' }, OTHER_SERVER)).stderr.length,
    1,
    'another server speaks',
  );
  assert.deepEqual(JSON.parse(store.getKv(SAID_KEY) ?? ''), {
    server: OTHER_SERVER,
    names: ['A', 'B'],
  });
});

test('skydeck window: an absent, damaged or foreign memory speaks and is replaced', async (t) => {
  const store = storeOf(t);
  for (const value of [
    '{not json',
    'null',
    '[]',
    '"A"',
    JSON.stringify({ server: SERVER }),
    JSON.stringify({ server: SERVER, names: 'A' }),
    JSON.stringify({ server: SERVER, names: ['A', 'B'] }),
    JSON.stringify({ server: 1, names: ['A'] }),
  ]) {
    store.setKv(SAID_KEY, value);
    const r = await say(store, { A: '1' }, {});
    assert.equal(r.stderr.length, 1, value);
    assert.deepEqual(JSON.parse(store.getKv(SAID_KEY) ?? ''), { server: SERVER, names: ['A'] });
  }
});

test('skydeck window: no difference, a server before the route or a failed request: silent, nothing stored', async (t) => {
  const store = storeOf(t);
  const failures = [
    'unknown-route' as const,
    () => Promise.reject(new Error('boom')),
    () => Promise.reject(new TypeError('boom')),
  ];
  for (const copy of [{ A: '1' }, ...failures]) {
    const r = await say(store, { A: '1' }, copy);
    assert.deepEqual(r.stderr, []);
    assert.equal(store.getKv(SAID_KEY), null);
  }
});

test('skydeck window: a store that cannot be read or written still lets the line through, and nothing throws', async (t) => {
  const store = storeOf(t);
  const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
  const broken: Pick<Store, 'getKv' | 'setKv'> = {
    getKv: () => {
      throw busy;
    },
    setKv: () => {
      throw busy;
    },
  };
  assert.equal((await say(broken, { A: '1' }, {})).stderr.length, 1);
  const writeFails: Pick<Store, 'getKv' | 'setKv'> = {
    getKv: (key) => store.getKv(key),
    setKv: () => {
      throw busy;
    },
  };
  assert.equal((await say(writeFails, { A: '1' }, {})).stderr.length, 1);
  assert.equal((await say(writeFails, { A: '1' }, {})).stderr.length, 1, 'not remembered');
});

test('skydeck window: no value is said or stored', async (t) => {
  const store = storeOf(t);
  const mark = `terminal-${randomBytes(8).toString('hex')}`;
  const r = await say(store, { MARKED: mark }, { MARKED: 'server-x' });
  assert.equal(r.stderr.length, 1);
  assert.equal(r.stderr.join('').includes(mark), false);
  assert.equal((store.getKv(SAID_KEY) ?? '').includes(mark), false);
});
