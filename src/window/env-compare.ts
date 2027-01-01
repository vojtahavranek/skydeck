/**
 * Issue #235 (S2 5.2): what `skydeck doctor` and `skydeck window` compare between a shell's
 * environment and the window's server's copy. Pure: the environments and the key arrive as
 * parameters. No value leaves this module but as an HMAC under the caller's key.
 */

import { createHmac } from 'node:crypto';

import { CLAUDE_CHILD_VARIABLES } from '../claude/terminal.ts';
import type { Env } from '../platform/types.ts';
import { serverEnvironment, WINDOW_MARKER } from './env.ts';
import type { EnvDigestAnswer } from './protocol.ts';

/**
 * Different in every shell for no reason: no restart of the server makes them equal. Not from
 * env.ts, so the test that ties the list to env.ts does not look for them there; the last is, but
 * that test finds only names in capitals.
 */
export const NO_REASON_NAMES: readonly string[] = [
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
  '__CFBundleIdentifier',
];
/** A terminal program's own per-window variables, by family. Not from env.ts either. */
export const NO_REASON_PREFIXES: readonly string[] = [
  'GNOME_TERMINAL_',
  'ALACRITTY_',
  'KITTY_',
  'GHOSTTY_',
];

/**
 * The names no comparison looks at: what skydeck itself removes or sets (src/window/env.ts, S2 5.2
 * and 7.4) and what differs from one terminal to the next for no reason. THE list:
 * test/window/env.test.ts fails when env.ts names a variable that is not here, and when a name of
 * env.ts's here is no longer in env.ts.
 */
export const SKIPPED_NAMES: readonly string[] = [
  // serverEnvironment takes these out (5.2)
  'SKYDECK_HANDOFF',
  'SKYDECK_LAUNCHER_CACHE',
  'SKYDECK_CORE_SOFT',
  'SKYDECK_ENV_ORIGIN',
  'SKYDECK_ENV_AT',
  WINDOW_MARKER,
  // which terminal a process runs in (7.4)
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
  'TERM_SESSION_ID',
  'ITERM_PROFILE',
  'CLAUDE_CODE_SSE_PORT',
  'ENABLE_IDE_INTEGRATION',
  'GPG_TTY',
  'SSH_TTY',
  // what a program of the window is given (7.4)
  'TERM',
  'COLORTERM',
  'PWD',
  'FORCE_HYPERLINK',
  'WSL_INTEROP',
  // what Claude Code sets for its children (src/claude/terminal.ts)
  ...CLAUDE_CHILD_VARIABLES,
  ...NO_REASON_NAMES,
];
/** The families skipped by prefix: env.ts's three (7.4), then the ones for no reason. */
export const SKIPPED_PREFIXES: readonly string[] = [
  'WEZTERM_',
  'KONSOLE_',
  'VSCODE_',
  ...NO_REASON_PREFIXES,
];

/** Set beside GIT_ASKPASS by an editor's integrated terminal: GIT_ASKPASS is then the editor's. */
const EDITOR_ASKPASS_MARKER = 'VSCODE_GIT_ASKPASS_MAIN';
const ASKPASS = 'GIT_ASKPASS';

/** Whether no comparison looks at `name`: in SKIPPED_NAMES, or starting with a skipped prefix. */
export function isSkipped(name: string): boolean {
  return SKIPPED_NAMES.includes(name) || SKIPPED_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * What of `env` is compared: what a server started with it would copy (`serverEnvironment`: the
 * launcher's NODE_COMPILE_CACHE goes, the user's own stays), without the skipped names, and
 * without GIT_ASKPASS when VSCODE_GIT_ASKPASS_MAIN is set beside it (the editor's, 7.4). A new
 * object; `env` is not changed.
 */
export function comparableEnvironment(env: Env): Record<string, string> {
  const copied = serverEnvironment(env).env;
  const editorsAskpass = copied[EDITOR_ASKPASS_MARKER] !== undefined;
  // fromEntries defines own properties: a variable named __proto__ stays a variable.
  return Object.fromEntries(
    Object.entries(copied).filter(
      ([name]) => !isSkipped(name) && !(editorsAskpass && name === ASKPASS),
    ),
  );
}

/** base64url of HMAC-SHA-256 under `key` of the UTF-8 of `text`: 43 characters. */
function keyed(key: Uint8Array, text: string): string {
  return createHmac('sha256', key).update(text, 'utf8').digest('base64url');
}

/**
 * The names of `env` that are compared (`comparableEnvironment`), each with the keyed hash of
 * `"skydeck env 1\nvalue\n" + NAME + "\0" + VALUE`, in name order (UTF-16 code units), PATH not
 * among them; and the keyed hashes of `"skydeck env 1\nentry\n" + ENTRY` for PATH's distinct
 * entries (split at every `:`, an empty one too, nothing trimmed), sorted, or null without PATH.
 * The name is inside the hashed text, so two variables with one value do not show as equal.
 */
export function digestEnvironment(env: Env, key: Uint8Array): EnvDigestAnswer {
  const compared = comparableEnvironment(env);
  const variables: [string, string][] = Object.entries(compared)
    .filter(([name]) => name !== 'PATH')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => [name, keyed(key, `skydeck env 1\nvalue\n${name}\0${value}`)]);
  const pathValue = Object.hasOwn(compared, 'PATH') ? compared['PATH'] : undefined;
  const path =
    pathValue === undefined
      ? null
      : [...new Set(pathValue.split(':'))]
          .map((entry) => keyed(key, `skydeck env 1\nentry\n${entry}`))
          .sort();
  return { variables, path };
}

/**
 * The names `shell` has that `server` lacks or has with another hash, and `PATH` when
 * `shell.path` holds an entry hash that `server.path` lacks (or the server has no PATH); a shell
 * with no PATH entry never reports PATH. Names only the server has are not in it. Sorted by UTF-16
 * code unit, each once. Both digests must be made with the same key.
 */
export function environmentDifference(shell: EnvDigestAnswer, server: EnvDigestAnswer): string[] {
  const serverHashes = new Map(server.variables);
  const names = new Set<string>();
  for (const [name, hash] of shell.variables) {
    if (serverHashes.get(name) !== hash) names.add(name);
  }
  if (shell.path !== null && shell.path.length > 0) {
    const serverEntries = new Set(server.path ?? []);
    if (shell.path.some((entry) => !serverEntries.has(entry))) {
      names.add('PATH');
    }
  }
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
