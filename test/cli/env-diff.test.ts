// Issue #235 (S2 5.2, 16.3): the words of the line that names the variables the window's server's
// copy of the environment lacks, or has with another value. Pure.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { differenceLine, NAMES_SHOWN, newKey } from '../../src/cli/env-diff.ts';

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
