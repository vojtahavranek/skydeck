// The title bar's status buttons in config.json: `buttons` is a list of at most 4
// `{ "name": "…", "command": ["<program>", …], "every": <seconds> }`, `every` 30 unless set.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONFIG, parseConfig } from '../../src/platform/config.ts';
import { ConfigError } from '../../src/platform/errors.ts';

const parse = (buttons: unknown) => parseConfig(JSON.stringify({ buttons }), 'config.json');

test('buttons: none by default; a name, a command and how often, kept in order', () => {
  assert.deepEqual(DEFAULT_CONFIG.buttons, []);
  assert.deepEqual(
    parse([
      { name: 'Tunnels', command: ['/home/u/skydeck-tunnels'] },
      { name: 'VPN', command: ['/bin/vpn', '--short'], every: 5 },
    ]).buttons,
    [
      { name: 'Tunnels', command: ['/home/u/skydeck-tunnels'], every: 30 },
      { name: 'VPN', command: ['/bin/vpn', '--short'], every: 5 },
    ],
  );
});

test('buttons: a name of 24 characters and the ends of `every` are taken', () => {
  const longest = [5, 3600].map((every, at) => ({
    name: `${at}`.padEnd(24, 'x'),
    command: ['b'],
    every,
  }));
  assert.deepEqual(parse(longest).buttons, longest);
});

test('buttons: every wrong shape is refused with words that name the key', () => {
  const refused = (buttons: unknown, words: RegExp) =>
    assert.throws(
      () => parse(buttons),
      (error: unknown) => error instanceof ConfigError && words.test(error.message),
      JSON.stringify(buttons),
    );
  refused({}, /"buttons" must be a list of at most 4/);
  refused(
    Array.from({ length: 5 }, () => ({ name: 'a', command: ['b'] })),
    /at most 4/,
  );
  refused([{ name: '', command: ['b'] }], /"buttons\[0\]\.name"/);
  for (const name of ['x'.repeat(25), 'a\u0007b', 7]) {
    refused([{ name, command: ['b'] }], /"buttons\[0\]\.name" must be 1 to 24 characters/);
  }
  refused(['a'], /"buttons\[0\]" must be an object/);
  for (const command of [['b', ''], ['b\u0007']]) {
    refused([{ name: 'a', command }], /"buttons\[0\]\.command" must be a list/);
  }
  for (const every of [4, 3601, 5.5]) {
    refused([{ name: 'a', command: ['b'], every }], /"buttons\[0\]\.every" must be a whole number/);
  }
  refused([{ name: 'a', command: [] }], /"buttons\[0\]\.command"/);
  refused([{ name: 'a', command: ['b'], every: 1 }], /"buttons\[0\]\.every"/);
  refused([{ name: 'a', command: ['b'], what: 1 }], /unknown key "buttons\[0\]\.what"/);
  refused(
    [
      { name: 'VPN', command: ['/bin/vpn'] },
      { name: 'VPN', command: ['/bin/other'] },
    ],
    /^config\.json: "buttons\[1\]\.name" repeats the name of "buttons\[0\]"/,
  );
});
