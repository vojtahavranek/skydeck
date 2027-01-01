import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CLAUDE_CHILD_VARIABLES } from '../../src/claude/terminal.ts';
import {
  environmentTakenAt,
  programEnvironment,
  serverEnvironment,
  shellEnvironment,
  startedByWindow,
  updaterEnvironment,
  WINDOW_MARKER,
  WINDOW_MARKER_QUIET,
  WINDOW_MARKER_SPEAKING,
} from '../../src/window/env.ts';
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

const CWD = '/home/me/projects/app';
const LINK = '/run/user/1000/skydeck-0a1b2c3d/interop';

// ---------------------------------------------------------------------------------------------
// serverEnvironment (S2 5.2, A29)

test('serverEnvironment keeps the variables of the command that started the server', () => {
  const result = serverEnvironment({ HOME: '/home/me', PATH: '/usr/bin', AWS_PROFILE: 'dev' });
  assert.deepEqual(result.env, { HOME: '/home/me', PATH: '/usr/bin', AWS_PROFILE: 'dev' });
});

test('serverEnvironment drops entries whose value is undefined', () => {
  assert.deepEqual(serverEnvironment({ HOME: '/home/me', GONE: undefined }).env, {
    HOME: '/home/me',
  });
});

test('serverEnvironment keeps a variable whatever its name, __proto__ included', () => {
  const input: Record<string, string> = Object.fromEntries([
    ['__proto__', 'x'],
    ['A', 'b'],
  ]);
  const { env } = serverEnvironment(input);
  assert.deepEqual(Object.entries(env), [
    ['__proto__', 'x'],
    ['A', 'b'],
  ]);
  assert.deepEqual(
    Object.entries(
      programEnvironment(env, { cwd: CWD, interop: null, hyperlinks: true, sessionHint: true }),
    ),
    [
      ['__proto__', 'x'],
      ['A', 'b'],
      ['TERM', 'xterm-256color'],
      ['COLORTERM', 'truecolor'],
      ['PWD', CWD],
      ['SKYDECK_WINDOW', '1'],
      ['FORCE_HYPERLINK', '1'],
    ],
  );
});

test('serverEnvironment removes SKYDECK_HANDOFF', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_HANDOFF: '/tmp/skydeck-handoff.x' });
  assert.deepEqual(result.env, { HOME: '/h' });
});

test("serverEnvironment removes the launcher's NODE_COMPILE_CACHE (equal to the marker) and the marker", () => {
  const cache = '/home/me/.cache/skydeck/compile-cache';
  const result = serverEnvironment({
    HOME: '/h',
    NODE_COMPILE_CACHE: cache,
    SKYDECK_LAUNCHER_CACHE: cache,
  });
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment keeps a NODE_COMPILE_CACHE that differs from the marker, and removes the marker', () => {
  const result = serverEnvironment({
    HOME: '/h',
    NODE_COMPILE_CACHE: '/home/me/my-cache',
    SKYDECK_LAUNCHER_CACHE: '/home/me/.cache/skydeck/compile-cache',
  });
  assert.deepEqual(result.env, { HOME: '/h', NODE_COMPILE_CACHE: '/home/me/my-cache' });
});

test('serverEnvironment keeps a NODE_COMPILE_CACHE when there is no marker', () => {
  const result = serverEnvironment({ HOME: '/h', NODE_COMPILE_CACHE: '/home/me/my-cache' });
  assert.deepEqual(result.env, { HOME: '/h', NODE_COMPILE_CACHE: '/home/me/my-cache' });
});

test('serverEnvironment removes a marker that has no NODE_COMPILE_CACHE beside it', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_LAUNCHER_CACHE: '/c' });
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment takes SKYDECK_CORE_SOFT out and returns it: unlimited', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_CORE_SOFT: 'unlimited' });
  assert.equal(result.coreSoft, 'unlimited');
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment takes SKYDECK_CORE_SOFT out and returns it: 0', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_CORE_SOFT: '0' });
  assert.equal(result.coreSoft, '0');
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment takes SKYDECK_CORE_SOFT out and returns it: a number of bytes', () => {
  assert.equal(
    serverEnvironment({ SKYDECK_CORE_SOFT: '18446744073709551614' }).coreSoft,
    '18446744073709551614',
  );
});

test('serverEnvironment refuses a SKYDECK_CORE_SOFT of more than 20 digits, as the keeper does', () => {
  assert.equal(serverEnvironment({ SKYDECK_CORE_SOFT: '9'.repeat(20) }).coreSoft, '9'.repeat(20));
  const result = serverEnvironment({ HOME: '/h', SKYDECK_CORE_SOFT: '1'.repeat(21) });
  assert.equal(result.coreSoft, null);
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment gives coreSoft null when SKYDECK_CORE_SOFT is absent', () => {
  assert.equal(serverEnvironment({ HOME: '/h' }).coreSoft, null);
});

test('serverEnvironment removes a SKYDECK_CORE_SOFT that is not a limit, and gives null', () => {
  for (const value of ['', 'abc', '-1', '1.5', ' 5', 'UNLIMITED', '5\n']) {
    const result = serverEnvironment({ HOME: '/h', SKYDECK_CORE_SOFT: value });
    assert.equal(result.coreSoft, null, JSON.stringify(value));
    assert.deepEqual(result.env, { HOME: '/h' }, JSON.stringify(value));
  }
});

test('serverEnvironment takes SKYDECK_ENV_ORIGIN out and returns it (A29)', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_ENV_ORIGIN: '/home/me/projects/app' });
  assert.equal(result.origin, '/home/me/projects/app');
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment gives origin null when SKYDECK_ENV_ORIGIN is absent', () => {
  assert.equal(serverEnvironment({ HOME: '/h' }).origin, null);
});

test('serverEnvironment removes a SKYDECK_ENV_ORIGIN that is not an absolute path, and gives null', () => {
  for (const value of ['', 'relative/dir', '.']) {
    const result = serverEnvironment({ HOME: '/h', SKYDECK_ENV_ORIGIN: value });
    assert.equal(result.origin, null, JSON.stringify(value));
    assert.deepEqual(result.env, { HOME: '/h' }, JSON.stringify(value));
  }
});

test('serverEnvironment takes SKYDECK_ENV_AT out and returns it (S2 16.5)', () => {
  const result = serverEnvironment({ HOME: '/h', SKYDECK_ENV_AT: '1762988000123456789' });
  assert.equal(result.takenAt, '1762988000123456789');
  assert.deepEqual(result.env, { HOME: '/h' });
});

test('serverEnvironment gives takenAt null when SKYDECK_ENV_AT is absent', () => {
  assert.equal(serverEnvironment({ HOME: '/h' }).takenAt, null);
});

test('serverEnvironment removes a SKYDECK_ENV_AT that is not decimal ns up to int64, and gives null', () => {
  for (const value of [
    '',
    'abc',
    '-1',
    '1.5',
    '01',
    ' 5',
    '5\n',
    '1'.repeat(20),
    '9223372036854775808',
  ]) {
    const result = serverEnvironment({ HOME: '/h', SKYDECK_ENV_AT: value });
    assert.equal(result.takenAt, null, JSON.stringify(value));
    assert.deepEqual(result.env, { HOME: '/h' }, JSON.stringify(value));
  }
});

test('environmentTakenAt: the carried time when it is a time not later than the start, else the start (no throw for a text that is no time)', () => {
  const start = 1_762_988_000_000_000_000n;
  assert.equal(
    environmentTakenAt(String(start - 7_200_000_000_000n), start),
    start - 7_200_000_000_000n,
  );
  assert.equal(environmentTakenAt(String(start), start), start);
  assert.equal(environmentTakenAt(String(start + 1n), start), start);
  assert.equal(environmentTakenAt(null, start), start);
  for (const text of ['soon', '', '-1', '01', '1'.repeat(20)]) {
    assert.equal(environmentTakenAt(text, start), start, JSON.stringify(text));
  }
});

test('updaterEnvironment adds SKYDECK_ENV_AT and nothing else, and does not change its argument', () => {
  const input = Object.freeze({ HOME: '/h', PATH: '/usr/bin' });
  assert.deepEqual(updaterEnvironment(input, '1762988000123456789'), {
    HOME: '/h',
    PATH: '/usr/bin',
    SKYDECK_ENV_AT: '1762988000123456789',
  });
  assert.deepEqual(input, { HOME: '/h', PATH: '/usr/bin' });
});

test('serverEnvironment leaves CLAUDECODE in place (serve refuses on it; S2 5.2)', () => {
  assert.deepEqual(serverEnvironment({ CLAUDECODE: '1' }).env, { CLAUDECODE: '1' });
});

test('serverEnvironment does not change its argument', () => {
  const input = Object.freeze({
    HOME: '/h',
    SKYDECK_HANDOFF: '/tmp/x',
    SKYDECK_CORE_SOFT: '0',
    SKYDECK_ENV_ORIGIN: '/d',
    SKYDECK_ENV_AT: '1',
    SKYDECK_WINDOW: '1',
  });
  serverEnvironment(input);
  assert.deepEqual(input, {
    HOME: '/h',
    SKYDECK_HANDOFF: '/tmp/x',
    SKYDECK_CORE_SOFT: '0',
    SKYDECK_ENV_ORIGIN: '/d',
    SKYDECK_ENV_AT: '1',
    SKYDECK_WINDOW: '1',
  });
});

// Issue #236: a server started from a shell of the window does not hand the marker on as the
// user's own.
test('serverEnvironment removes SKYDECK_WINDOW, whatever its value', () => {
  for (const value of ['1', 'quiet', 'x', '']) {
    const result = serverEnvironment({ HOME: '/h', SKYDECK_WINDOW: value });
    assert.deepEqual(result.env, { HOME: '/h' }, JSON.stringify(value));
  }
});

test('the marker: SKYDECK_WINDOW, 1 to speak, quiet to say nothing', () => {
  assert.equal(WINDOW_MARKER, 'SKYDECK_WINDOW');
  assert.equal(WINDOW_MARKER_SPEAKING, '1');
  assert.equal(WINDOW_MARKER_QUIET, 'quiet');
});

test('startedByWindow: the marker set and not empty', () => {
  assert.equal(startedByWindow({}), false);
  assert.equal(startedByWindow({ SKYDECK_WINDOW: undefined }), false);
  assert.equal(startedByWindow({ SKYDECK_WINDOW: '' }), false);
  assert.equal(startedByWindow({ HOME: '/h' }), false);
  for (const value of ['1', 'quiet', 'x']) {
    assert.equal(startedByWindow({ SKYDECK_WINDOW: value }), true, value);
  }
});

// ---------------------------------------------------------------------------------------------
// programEnvironment (S2 7.4)

const TERMINAL_NAMES = [
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'WT_SESSION',
  'WT_PROFILE_ID',
  'TMUX',
  'TMUX_PANE',
  'STY',
  'VTE_VERSION',
  'KITTY_WINDOW_ID',
  'ITERM_SESSION_ID',
  // The terminal of the shell that ran `skydeck window`, and an editor's Claude Code connection.
  'CLAUDE_CODE_SSE_PORT',
  'ENABLE_IDE_INTEGRATION',
  'GPG_TTY',
  'SSH_TTY',
];
// S2 7.4 names these families by prefix: every WEZTERM_*, KONSOLE_* and VSCODE_*.
const TERMINAL_FAMILIES = [
  'WEZTERM_PANE',
  'WEZTERM_EXECUTABLE',
  'WEZTERM_UNIX_SOCKET',
  'KONSOLE_DBUS_SESSION',
  'KONSOLE_DBUS_SERVICE',
  'KONSOLE_VERSION',
  'VSCODE_IPC_HOOK_CLI',
  'VSCODE_GIT_IPC_HANDLE',
  'VSCODE_GIT_ASKPASS_NODE',
  'VSCODE_INJECTION',
];
const SKYDECK_NAMES = [
  'SKYDECK_HANDOFF',
  'SKYDECK_LAUNCHER_CACHE',
  'SKYDECK_CORE_SOFT',
  'SKYDECK_ENV_ORIGIN',
  'SKYDECK_ENV_AT',
];

function program(
  serverEnv: Record<string, string>,
  interop: string | null = null,
  hyperlinks = true,
  sessionHint = true,
): Record<string, string> {
  return programEnvironment(serverEnv, { cwd: CWD, interop, hyperlinks, sessionHint });
}

test('programEnvironment removes every terminal and multiplexer variable of S2 7.4', () => {
  for (const name of [...TERMINAL_NAMES, ...TERMINAL_FAMILIES]) {
    const result = program({ HOME: '/h', [name]: 'x' });
    assert.equal(name in result, false, name);
  }
});

test("programEnvironment removes skydeck's own variables", () => {
  for (const name of SKYDECK_NAMES) {
    const result = program({ HOME: '/h', [name]: '/x' });
    assert.equal(name in result, false, name);
  }
});

test("programEnvironment passes the SKYDECK_* variables the hook needs: only skydeck's own internal ones go", () => {
  const { env } = serverEnvironment({
    SKYDECK_HOME: '/home/me/trial',
    SKYDECK_NODE: '/opt/node/bin/node',
    SKYDECK_HANDOFF: '/tmp/h',
    SKYDECK_CORE_SOFT: '0',
  });
  assert.deepEqual(program(env), {
    SKYDECK_HOME: '/home/me/trial',
    SKYDECK_NODE: '/opt/node/bin/node',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_HYPERLINK: '1',
    PWD: CWD,
    SKYDECK_WINDOW: '1',
  });
});

test("programEnvironment removes the launcher's NODE_COMPILE_CACHE when the marker is still there", () => {
  const result = program({ HOME: '/h', NODE_COMPILE_CACHE: '/c', SKYDECK_LAUNCHER_CACHE: '/c' });
  assert.equal('NODE_COMPILE_CACHE' in result, false);
  assert.equal('SKYDECK_LAUNCHER_CACHE' in result, false);
});

test("programEnvironment removes the editor's GIT_ASKPASS (VSCODE_GIT_ASKPASS_MAIN beside it)", () => {
  const result = program({
    GIT_ASKPASS: '/home/me/.vscode-server/bin/x/extensions/git/dist/askpass.sh',
    VSCODE_GIT_ASKPASS_MAIN: '/home/me/.vscode-server/bin/x/extensions/git/dist/askpass-main.js',
    VSCODE_GIT_ASKPASS_NODE: '/home/me/.vscode-server/bin/x/node',
  });
  assert.equal('GIT_ASKPASS' in result, false);
  assert.equal('VSCODE_GIT_ASKPASS_MAIN' in result, false);
});

test('programEnvironment keeps a GIT_ASKPASS the user set (no VSCODE_GIT_ASKPASS_MAIN)', () => {
  assert.equal(
    program({ GIT_ASKPASS: '/usr/bin/ksshaskpass' }).GIT_ASKPASS,
    '/usr/bin/ksshaskpass',
  );
});

test('programEnvironment keeps a NODE_COMPILE_CACHE the user set', () => {
  assert.equal(program({ NODE_COMPILE_CACHE: '/mine' }).NODE_COMPILE_CACHE, '/mine');
  assert.equal(
    program({ NODE_COMPILE_CACHE: '/mine', SKYDECK_LAUNCHER_CACHE: '/launcher' })
      .NODE_COMPILE_CACHE,
    '/mine',
  );
});

test('programEnvironment removes every variable Claude Code sets for its children', () => {
  for (const name of CLAUDE_CHILD_VARIABLES) {
    const result = program({ HOME: '/h', [name]: '1' });
    assert.equal(name in result, false, name);
  }
});

test("programEnvironment passes the user's own CLAUDE_* settings (names, never prefixes)", () => {
  const own = {
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CONFIG_DIR: '/home/me/.claude-work',
    CLAUDE_CODE_SESSION_ID_X: 'kept',
    CLAUDECODE_EXTRA: 'kept',
    CLAUDE_PIDFILE: 'kept',
  };
  const result = program(own);
  for (const [name, value] of Object.entries(own)) {
    assert.equal(result[name], value, name);
  }
});

test('programEnvironment keeps variables that only resemble a terminal family', () => {
  const result = program({
    WEZTERM: 'a',
    KONSOLE: 'b',
    MY_TMUX: 'c',
    TERMINAL: 'd',
    VSCODE: 'e',
    MY_VSCODE_X: 'f',
    SSH_AUTH_SOCK: 'g',
    GPG_AGENT_INFO: 'h',
  });
  assert.equal(result.WEZTERM, 'a');
  assert.equal(result.KONSOLE, 'b');
  assert.equal(result.MY_TMUX, 'c');
  assert.equal(result.TERMINAL, 'd');
  assert.equal(result.VSCODE, 'e');
  assert.equal(result.MY_VSCODE_X, 'f');
  assert.equal(result.SSH_AUTH_SOCK, 'g');
  assert.equal(result.GPG_AGENT_INFO, 'h');
});

test('programEnvironment sets TERM, COLORTERM and PWD, over what the server had', () => {
  const result = program({ TERM: 'screen', COLORTERM: '24bit', PWD: '/' });
  assert.equal(result.TERM, 'xterm-256color');
  assert.equal(result.COLORTERM, 'truecolor');
  assert.equal(result.PWD, CWD);
});

test('programEnvironment sets TERM, COLORTERM, FORCE_HYPERLINK and PWD when the server had none', () => {
  const result = program({});
  assert.deepEqual(result, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_HYPERLINK: '1',
    PWD: CWD,
    SKYDECK_WINDOW: '1',
  });
});

test('programEnvironment with hyperlinks (window.webAddresses "links") sets FORCE_HYPERLINK=1 and keeps a value the server had', () => {
  assert.equal(program({}).FORCE_HYPERLINK, '1');
  assert.equal(program({ FORCE_HYPERLINK: '0' }).FORCE_HYPERLINK, '0');
  assert.equal(program({ FORCE_HYPERLINK: '1' }).FORCE_HYPERLINK, '1');
  assert.equal(program({ FORCE_HYPERLINK: '' }).FORCE_HYPERLINK, '');
});

test('programEnvironment without hyperlinks (window.webAddresses "text") leaves FORCE_HYPERLINK as the server had it', () => {
  assert.deepEqual(program({}, null, false), {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    PWD: CWD,
    SKYDECK_WINDOW: '1',
  });
  assert.equal(program({ FORCE_HYPERLINK: '0' }, null, false).FORCE_HYPERLINK, '0');
  assert.equal(program({ FORCE_HYPERLINK: '1' }, null, false).FORCE_HYPERLINK, '1');
  assert.equal(program({ FORCE_HYPERLINK: '' }, null, false).FORCE_HYPERLINK, '');
});

test('programEnvironment points WSL_INTEROP at the link when one is given', () => {
  assert.equal(program({ WSL_INTEROP: '/run/WSL/1_interop' }, LINK).WSL_INTEROP, LINK);
  assert.equal(program({}, LINK).WSL_INTEROP, LINK);
});

test('programEnvironment leaves WSL_INTEROP as it is without a link', () => {
  assert.equal(program({ WSL_INTEROP: '/run/WSL/1_interop' }).WSL_INTEROP, '/run/WSL/1_interop');
  assert.equal('WSL_INTEROP' in program({}), false);
});

test('programEnvironment never sets TERM_PROGRAM', () => {
  assert.equal('TERM_PROGRAM' in program({ TERM_PROGRAM: 'vscode' }, LINK), false);
  assert.equal('TERM_PROGRAM' in program({}), false);
});

test('programEnvironment passes every other variable unchanged', () => {
  const result = program({ HOME: '/h', PATH: '/usr/bin', AWS_PROFILE: 'dev', LANG: 'C.UTF-8' });
  assert.deepEqual(result, {
    HOME: '/h',
    PATH: '/usr/bin',
    AWS_PROFILE: 'dev',
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_HYPERLINK: '1',
    PWD: CWD,
    SKYDECK_WINDOW: '1',
  });
});

test('programEnvironment does not change its argument', () => {
  const input = Object.freeze({ HOME: '/h', TMUX: 't', CLAUDECODE: '1', TERM: 'screen' });
  program(input, LINK);
  assert.deepEqual(input, { HOME: '/h', TMUX: 't', CLAUDECODE: '1', TERM: 'screen' });
});

test("programEnvironment over serverEnvironment gives a program none of the launcher's or Claude Code's variables", () => {
  const { env } = serverEnvironment({
    HOME: '/h',
    PATH: '/usr/bin',
    SKYDECK_HANDOFF: '/tmp/h',
    NODE_COMPILE_CACHE: '/c',
    SKYDECK_LAUNCHER_CACHE: '/c',
    SKYDECK_CORE_SOFT: 'unlimited',
    SKYDECK_ENV_ORIGIN: '/home/me',
    SKYDECK_ENV_AT: '1762988000123456789',
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    WEZTERM_PANE: '3',
    TERM_PROGRAM: 'WezTerm',
  });
  assert.deepEqual(program(env, LINK), {
    HOME: '/h',
    PATH: '/usr/bin',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_HYPERLINK: '1',
    PWD: CWD,
    WSL_INTEROP: LINK,
    SKYDECK_WINDOW: '1',
  });
});

/** The server values of the marker the tests below try: none, empty, either value, another. */
const SERVER_MARKERS: (string | undefined)[] = [undefined, '', '1', 'quiet', 'x'];

test('programEnvironment sets SKYDECK_WINDOW to 1 with sessionHint, to quiet without, over any value the server environment held', () => {
  for (const held of SERVER_MARKERS) {
    const raw: Record<string, string> =
      held === undefined ? { HOME: '/h' } : { HOME: '/h', SKYDECK_WINDOW: held };
    // Through serverEnvironment, and also an environment that did not pass through it.
    for (const server of [serverEnvironment(raw).env, raw]) {
      assert.equal(program(server, null, true, true)['SKYDECK_WINDOW'], '1', String(held));
      assert.equal(program(server, null, true, false)['SKYDECK_WINDOW'], 'quiet', String(held));
      assert.equal(program(server, LINK, false, false)['SKYDECK_WINDOW'], 'quiet', String(held));
    }
  }
});

// ---------------------------------------------------------------------------------------------
// shellEnvironment (issue #199, S2 7.4, 7.10)

/** A server environment with every variable this file uses. */
function everyVariable(): Record<string, string> {
  const env: Record<string, string> = {
    HOME: '/h',
    PATH: '/usr/bin',
    SHELL: '/bin/zsh',
    LANG: 'C.UTF-8',
    GIT_ASKPASS: '/a',
    VSCODE_GIT_ASKPASS_MAIN: '/m',
    NODE_COMPILE_CACHE: '/c',
    CLAUDECODE: '1',
    CLAUDE_CONFIG_DIR: '/cc',
    TERM: 'screen',
    COLORTERM: '24bit',
    PWD: '/elsewhere',
    WSL_INTEROP: '/run/WSL/1_interop',
  };
  for (const name of [...TERMINAL_NAMES, ...TERMINAL_FAMILIES, ...SKYDECK_NAMES]) env[name] = 'x';
  for (const name of CLAUDE_CHILD_VARIABLES) env[name] = 'x';
  return env;
}

test("shellEnvironment: TERM, COLORTERM, PWD the folder, WSL_INTEROP the link; none of Claude Code's children's, the terminal's or the launcher's", () => {
  const shell = shellEnvironment(everyVariable(), { cwd: CWD, interop: LINK, sessionHint: true });

  assert.equal(shell['TERM'], 'xterm-256color');
  assert.equal(shell['COLORTERM'], 'truecolor');
  assert.equal(shell['PWD'], CWD);
  assert.equal(shell['WSL_INTEROP'], LINK);
  for (const name of [
    ...CLAUDE_CHILD_VARIABLES,
    ...TERMINAL_NAMES,
    ...TERMINAL_FAMILIES,
    ...SKYDECK_NAMES,
  ]) {
    assert.equal(name in shell, false, name);
  }
  assert.equal('GIT_ASKPASS' in shell, false, "the editor's askpass");
  assert.equal(shell['SHELL'], '/bin/zsh', "SHELL is the server's");
});

test("shellEnvironment: a name the server's environment lacks is only one of TERM, COLORTERM, PWD, WSL_INTEROP, SKYDECK_WINDOW; the server's values pass", () => {
  const added = new Set(['TERM', 'COLORTERM', 'PWD', 'WSL_INTEROP', 'SKYDECK_WINDOW']);
  for (const server of [everyVariable(), { HOME: '/h' }, {}, { PATH: '/p', CLAUDECODE: '1' }]) {
    for (const interop of [LINK, null]) {
      const shell = shellEnvironment(server, { cwd: CWD, interop, sessionHint: true });
      for (const name of Object.keys(shell)) {
        assert.ok(Object.hasOwn(server, name) || added.has(name), `${name} came from nowhere`);
        if (!added.has(name)) assert.equal(shell[name], server[name as keyof typeof server], name);
      }
    }
  }
  assert.equal(
    shellEnvironment({ LANG: 'C', HOME: '/h' }, { cwd: CWD, interop: null, sessionHint: true })[
      'LANG'
    ],
    'C',
  );
});

test('shellEnvironment sets SKYDECK_WINDOW to 1 with sessionHint, to quiet without, over any value the server environment held', () => {
  for (const held of SERVER_MARKERS) {
    const raw: Record<string, string> =
      held === undefined ? { HOME: '/h' } : { HOME: '/h', SKYDECK_WINDOW: held };
    for (const server of [serverEnvironment(raw).env, raw]) {
      for (const interop of [LINK, null]) {
        const on = shellEnvironment(server, { cwd: CWD, interop, sessionHint: true });
        const off = shellEnvironment(server, { cwd: CWD, interop, sessionHint: false });
        assert.equal(on['SKYDECK_WINDOW'], '1', String(held));
        assert.equal(off['SKYDECK_WINDOW'], 'quiet', String(held));
      }
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Issue #235 (S2 5.2): the skip list of src/window/env-compare.ts holds what env.ts changes

/**
 * The names env.ts mentions, from its text without comments: every string literal of the form of
 * an upper-case variable name (a name, or a prefix ending in `_`), and every upper-case member
 * on any identifier (`env.TERM`, `result.X`). What it cannot see: a name that is not upper-case,
 * one built in a template literal or by concatenation, and one from a list imported from another
 * file (CLAUDE_CHILD_VARIABLES, which the skip list spreads itself); the test by behaviour below
 * catches such a name whenever a probe holds it.
 */
function namesInEnvSource(): Set<string> {
  const source = readFileSync(new URL('../../src/window/env.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const names = new Set<string>();
  for (const match of source.matchAll(/'([A-Z_][A-Z0-9_]*)'/g)) names.add(match[1] ?? '');
  for (const match of source.matchAll(/[A-Za-z_$][\w$]*\.([A-Z_][A-Z0-9_]*)\b/g)) {
    names.add(match[1] ?? '');
  }
  return names;
}

test('the skip list holds every name env.ts names, and names none it dropped', () => {
  const inSource = namesInEnvSource();
  // Conditional in env.ts, so not skipped by name: comparableEnvironment applies the same
  // conditions (the test by behaviour below proves it).
  const conditional = ['NODE_COMPILE_CACHE', 'GIT_ASKPASS'];
  // Covered by the VSCODE_ prefix.
  assert.equal(isSkipped('VSCODE_GIT_ASKPASS_MAIN'), true);
  const exceptions = new Set([...conditional, 'VSCODE_GIT_ASKPASS_MAIN']);
  for (const name of conditional) assert.equal(isSkipped(name), false, name);
  assert.ok(inSource.size >= 25, `the scan found only ${inSource.size} names`);

  for (const name of inSource) {
    if (exceptions.has(name)) continue;
    if (name.endsWith('_')) {
      assert.ok(SKIPPED_PREFIXES.includes(name), `env.ts's prefix ${name} is not skipped`);
    } else {
      assert.ok(isSkipped(name), `env.ts names ${name}, which the skip list does not hold`);
    }
  }
  for (const name of SKIPPED_NAMES) {
    if (NO_REASON_NAMES.includes(name) || CLAUDE_CHILD_VARIABLES.includes(name)) continue;
    assert.ok(inSource.has(name), `${name} is skipped as env.ts's, and env.ts no longer names it`);
  }
  for (const prefix of SKIPPED_PREFIXES) {
    if (NO_REASON_PREFIXES.includes(prefix)) continue;
    assert.ok(
      inSource.has(prefix),
      `${prefix} is skipped as env.ts's, and env.ts no longer names it`,
    );
  }
});

test('what serverEnvironment, programEnvironment and shellEnvironment remove or set never shows in comparableEnvironment', () => {
  const probes: Record<string, string>[] = [];
  for (const askpassMain of [true, false]) {
    for (const cache of ['same', 'different'] as const) {
      for (const marker of [undefined, '', '1', 'quiet', 'x']) {
        const env = everyVariable();
        if (!askpassMain) delete env['VSCODE_GIT_ASKPASS_MAIN'];
        env['SKYDECK_LAUNCHER_CACHE'] = '/launcher-cache';
        env['NODE_COMPILE_CACHE'] = cache === 'same' ? '/launcher-cache' : '/mine';
        if (marker === undefined) delete env[WINDOW_MARKER];
        else env[WINDOW_MARKER] = marker;
        probes.push(env);
      }
    }
  }
  for (const probe of probes) {
    const expected = comparableEnvironment(probe);
    const where = JSON.stringify({
      askpass: probe['VSCODE_GIT_ASKPASS_MAIN'],
      cache: probe['NODE_COMPILE_CACHE'],
      marker: probe[WINDOW_MARKER],
    });
    assert.deepEqual(comparableEnvironment(serverEnvironment(probe).env), expected, where);
    for (const base of [serverEnvironment(probe).env, probe]) {
      for (const sessionHint of [true, false]) {
        for (const interop of [LINK, null]) {
          for (const hyperlinks of [true, false]) {
            const made = programEnvironment(base, { cwd: CWD, interop, hyperlinks, sessionHint });
            assert.deepEqual(comparableEnvironment(made), expected, `program ${where}`);
          }
          const shell = shellEnvironment(base, { cwd: CWD, interop, sessionHint });
          assert.deepEqual(comparableEnvironment(shell), expected, `shell ${where}`);
        }
      }
    }
  }
});

test("a Mac terminal's own variables reach no program or shell of the window, and are no difference", () => {
  const names = ['TERM_SESSION_ID', 'ITERM_PROFILE', '__CFBundleIdentifier'];
  const tab = (value: string): Record<string, string> => ({
    HOME: '/Users/me',
    ...Object.fromEntries(names.map((name) => [name, value])),
  });
  const options = { cwd: CWD, interop: null, hyperlinks: true, sessionHint: true };
  for (const given of [
    programEnvironment(tab('one'), options),
    shellEnvironment(tab('one'), options),
  ]) {
    assert.equal(given['HOME'], '/Users/me');
    for (const name of names) assert.equal(Object.hasOwn(given, name), false, name);
  }
  for (const name of names) assert.equal(isSkipped(name), true, name);
  const key = new Uint8Array(32);
  const [one, two] = [digestEnvironment(tab('one'), key), digestEnvironment(tab('two'), key)];
  assert.deepEqual(environmentDifference(one, two), []);
  assert.deepEqual(environmentDifference(one, digestEnvironment({ HOME: '/Users/me' }, key)), []);
});
