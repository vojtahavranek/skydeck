/**
 * Issue #235 (S2 5.2): the skip list, the keyed hashes and the comparison of
 * src/window/env-compare.ts.
 * Pure: no program, no file, no environment of this process.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { CLAUDE_CHILD_VARIABLES } from '../../src/claude/terminal.ts';
import {
  comparableEnvironment,
  digestEnvironment,
  environmentDifference,
  isSkipped,
  NO_REASON_NAMES,
  NO_REASON_PREFIXES,
  SKIPPED_NAMES,
  SKIPPED_PREFIXES,
} from '../../src/window/env-compare.ts';
import type { EnvDigestAnswer } from '../../src/window/protocol.ts';

const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(9);

const hmac = (key: Uint8Array, text: string): string =>
  createHmac('sha256', key).update(text, 'utf8').digest('base64url');
const valueHash = (key: Uint8Array, name: string, value: string): string =>
  hmac(key, `skydeck env 1\nvalue\n${name}\0${value}`);
const entryHash = (key: Uint8Array, entry: string): string =>
  hmac(key, `skydeck env 1\nentry\n${entry}`);

/** Every hash an answer holds. */
const hashesOf = (answer: EnvDigestAnswer): string[] => [
  ...answer.variables.map(([, hash]) => hash),
  ...(answer.path ?? []),
];

/** The difference of two environments under one key. */
const difference = (shell: Record<string, string>, server: Record<string, string>): string[] =>
  environmentDifference(digestEnvironment(shell, KEY), digestEnvironment(server, KEY));

// ---------------------------------------------------------------------------------------------
// isSkipped

test('isSkipped: every exact name of the list, the ones for no reason among them', () => {
  for (const name of [
    ...SKIPPED_NAMES,
    'SHLVL',
    'OLDPWD',
    '_',
    'WINDOWID',
    'COLUMNS',
    'LINES',
    'STARSHIP_SESSION_KEY',
    'ATUIN_SESSION',
    'ATUIN_HISTORY_ID',
    'SSH_CONNECTION',
    'SSH_CLIENT',
    'TERM',
    'COLORTERM',
    'PWD',
    'FORCE_HYPERLINK',
    'WSL_INTEROP',
    'SKYDECK_WINDOW',
    ...CLAUDE_CHILD_VARIABLES,
  ]) {
    assert.equal(isSkipped(name), true, name);
  }
});

test('isSkipped: each of the seven prefixes with a suffix', () => {
  assert.equal(SKIPPED_PREFIXES.length, 7);
  for (const name of [
    'WEZTERM_PANE',
    'KONSOLE_VERSION',
    'VSCODE_IPC_HOOK_CLI',
    'GNOME_TERMINAL_SCREEN',
    'ALACRITTY_SOCKET',
    'KITTY_PID',
    'GHOSTTY_RESOURCES_DIR',
  ]) {
    assert.equal(isSkipped(name), true, name);
  }
  for (const prefix of NO_REASON_PREFIXES) assert.ok(SKIPPED_PREFIXES.includes(prefix), prefix);
  for (const name of NO_REASON_NAMES) assert.ok(SKIPPED_NAMES.includes(name), name);
});

test('isSkipped: near misses are compared', () => {
  for (const name of [
    'TERMINAL',
    'MY_TERM',
    'WEZTERM',
    'KITTY',
    'PATH',
    'HOME',
    'SSH_AUTH_SOCK',
    'SSH_AGENT_PID',
    'STARSHIP_CONFIG',
    'GIT_ASKPASS',
    'NODE_COMPILE_CACHE',
    'term',
    // a skipped prefix inside a name, not at its start
    'MY_VSCODE_X',
    'NOT_KITTY_ID',
  ]) {
    assert.equal(isSkipped(name), false, name);
  }
});

// ---------------------------------------------------------------------------------------------
// comparableEnvironment

test("comparableEnvironment: the launcher's NODE_COMPILE_CACHE goes, the user's stays", () => {
  assert.deepEqual(
    comparableEnvironment({
      HOME: '/h',
      NODE_COMPILE_CACHE: '/c',
      SKYDECK_LAUNCHER_CACHE: '/c',
    }),
    { HOME: '/h' },
  );
  assert.deepEqual(
    comparableEnvironment({
      HOME: '/h',
      NODE_COMPILE_CACHE: '/mine',
      SKYDECK_LAUNCHER_CACHE: '/c',
    }),
    { HOME: '/h', NODE_COMPILE_CACHE: '/mine' },
  );
  assert.deepEqual(comparableEnvironment({ NODE_COMPILE_CACHE: '/mine' }), {
    NODE_COMPILE_CACHE: '/mine',
  });
});

test('comparableEnvironment: GIT_ASKPASS goes only beside VSCODE_GIT_ASKPASS_MAIN', () => {
  assert.deepEqual(comparableEnvironment({ GIT_ASKPASS: '/a', VSCODE_GIT_ASKPASS_MAIN: '/m' }), {});
  assert.deepEqual(comparableEnvironment({ GIT_ASKPASS: '/a' }), { GIT_ASKPASS: '/a' });
});

test('comparableEnvironment: skipped names go, a __proto__ variable stays a variable, undefined is no variable, the argument is not changed', () => {
  const env: Record<string, string | undefined> = JSON.parse(
    '{"__proto__":"p","TERM":"screen","SHLVL":"2","KITTY_PID":"1","A":"a","GONE":null}',
  ) as Record<string, string | undefined>;
  env['GONE'] = undefined;
  const before = JSON.stringify(env);

  const result = comparableEnvironment(env);

  assert.deepEqual(Object.keys(result).sort(), ['A', '__proto__']);
  assert.equal(Object.hasOwn(result, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  assert.equal(JSON.stringify(env), before);
});

// ---------------------------------------------------------------------------------------------
// digestEnvironment

test('digestEnvironment: pairs in name order, PATH not among them, path sorted and distinct; null without PATH', () => {
  const answer = digestEnvironment(
    { PATH: '/b:/a:/b::/a', ZED: 'z', ALPHA: 'a', TERM: 'screen' },
    KEY,
  );

  assert.deepEqual(
    answer.variables.map(([name]) => name),
    ['ALPHA', 'ZED'],
  );
  assert.deepEqual(
    answer.path,
    [entryHash(KEY, '/a'), entryHash(KEY, '/b'), entryHash(KEY, '')].sort(),
  );
  assert.equal(digestEnvironment({ A: 'x' }, KEY).path, null);
  for (const hash of hashesOf(answer)) assert.match(hash, /^[A-Za-z0-9_-]{43}$/);
});

test("digestEnvironment: each hash is the HMAC-SHA-256 of the design's exact text", () => {
  const answer = digestEnvironment({ NAME: 'VALUE=1\nx', PATH: '/usr/bin' }, KEY);

  assert.deepEqual(answer.variables, [['NAME', valueHash(KEY, 'NAME', 'VALUE=1\nx')]]);
  assert.deepEqual(answer.path, [entryHash(KEY, '/usr/bin')]);
});

test('digestEnvironment: two keys give no hash in common', () => {
  const env = { A: 'one', B: 'two', C: '', PATH: '/usr/bin:/bin' };
  const first = new Set(hashesOf(digestEnvironment(env, KEY)));
  for (const hash of hashesOf(digestEnvironment(env, OTHER_KEY))) {
    assert.equal(first.has(hash), false);
  }
});

test('digestEnvironment: no value, and no part of a value of 6 or more characters, is in the answer', () => {
  const secret = 'MARKED-s3cr3t-value-0123456789';
  const entry = '/opt/MARKEDpath/bin';
  const text = JSON.stringify(digestEnvironment({ TOKEN: secret, PATH: `/usr/bin:${entry}` }, KEY));

  for (const value of [secret, entry]) {
    for (let start = 0; start + 6 <= value.length; start += 1) {
      assert.equal(
        text.includes(value.slice(start, start + 6)),
        false,
        value.slice(start, start + 6),
      );
    }
  }
});

test('digestEnvironment: two variables with one value have different hashes; a value equal to a PATH entry has another hash than that entry', () => {
  const answer = digestEnvironment({ A: 'x', B: 'x', C: '/usr/bin', PATH: '/usr/bin' }, KEY);
  const hashes = new Map(answer.variables);

  assert.notEqual(hashes.get('A'), hashes.get('B'));
  assert.notEqual(hashes.get('C'), answer.path?.[0]);
});

test('digestEnvironment: A=B=C differs from a variable A=B with =C; an empty value and an empty PATH entry are hashed', () => {
  const one = new Map(digestEnvironment({ A: 'B=C' }, KEY).variables);
  const other = new Map(digestEnvironment({ 'A=B': 'C' }, KEY).variables);
  assert.notEqual(one.get('A'), other.get('A=B'));

  const empty = digestEnvironment({ E: '', PATH: '' }, KEY);
  assert.deepEqual(empty.variables, [['E', valueHash(KEY, 'E', '')]]);
  assert.deepEqual(empty.path, [entryHash(KEY, '')]);
});

test('a value cannot hold NUL, so NAME "\\0" VALUE splits one way only: Node.js refuses such an environment before anything starts', () => {
  // The hashed text of A=`B\0C` would be that of a variable named `A\0B` with the value C; no
  // environment can hold either (the kernel's strings end at NUL, and Node.js refuses them).
  for (const env of [{ A: 'B\0C' }, { 'A\0B': 'C' }]) {
    assert.throws(() => spawnSync(process.execPath, ['-e', ''], { env }), {
      code: 'ERR_INVALID_ARG_VALUE',
    });
  }
});

// ---------------------------------------------------------------------------------------------
// environmentDifference

test('environmentDifference: a variable the server lacks, and one with another value, are named', () => {
  assert.deepEqual(difference({ A: '1', B: '2' }, { B: '2' }), ['A']);
  assert.deepEqual(difference({ A: '1', B: '2' }, { A: '1', B: '3' }), ['B']);
});

test('environmentDifference: equal environments, and a variable only the server has, give nothing', () => {
  assert.deepEqual(difference({ A: '1', PATH: '/a:/b' }, { A: '1', PATH: '/a:/b' }), []);
  assert.deepEqual(difference({ A: '1' }, { A: '1', ONLY_SERVER: 'x' }), []);
  assert.deepEqual(difference({}, {}), []);
});

test('environmentDifference: PATH with an entry the server lacks is named; another order and repeats alone are not', () => {
  assert.deepEqual(difference({ PATH: '/a:/b:/c' }, { PATH: '/a:/b' }), ['PATH']);
  assert.deepEqual(difference({ PATH: '/b:/a:/b:/a' }, { PATH: '/a:/b' }), []);
  assert.deepEqual(
    difference({ PATH: '/a' }, { PATH: '/a:/b' }),
    [],
    'an entry only the server has',
  );
});

test('environmentDifference: the server without PATH names it; the shell without PATH, or an empty digest path, never does', () => {
  assert.deepEqual(difference({ PATH: '/a' }, {}), ['PATH']);
  assert.deepEqual(difference({}, { PATH: '/a' }), []);
  assert.deepEqual(
    environmentDifference({ variables: [], path: [] }, { variables: [], path: null }),
    [],
  );
});

test('environmentDifference: the names sorted by UTF-16 code unit and each once', () => {
  const shell: EnvDigestAnswer = {
    variables: [
      ['b', 'h1'],
      ['B', 'h2'],
      ['a', 'h3'],
      ['b', 'h4'],
    ],
    path: ['p'],
  };
  assert.deepEqual(environmentDifference(shell, { variables: [], path: [] }), [
    'B',
    'PATH',
    'a',
    'b',
  ]);
});
