/**
 * The server's environment (S2 5.2) and the environment of a terminal's program (S2 7.4). Pure:
 * the environment arrives as a parameter, never from `process.env`.
 */

import { CLAUDE_CHILD_VARIABLES } from '../claude/terminal.ts';
import { isNsText } from '../platform/time.ts';
import type { Env, Ns } from '../platform/types.ts';

/** The launcher's handoff file (design 7.6): its own business, never a program's. */
const HANDOFF = 'SKYDECK_HANDOFF';
/** Set by the launcher beside the NODE_COMPILE_CACHE it gives Node.js (S2 5.2). */
const LAUNCHER_CACHE = 'SKYDECK_LAUNCHER_CACHE';
const COMPILE_CACHE = 'NODE_COMPILE_CACHE';
/** The soft core limit the launcher found before it set 1 byte for `serve` (S2 2). */
const CORE_SOFT = 'SKYDECK_CORE_SOFT';
/** The directory `skydeck window` ran in, passed to `serve` (A29). */
const ENV_ORIGIN = 'SKYDECK_ENV_ORIGIN';
/**
 * When the environment was taken, in decimal ns (S2 16.5): set by the window's server on the
 * environment it gives the updater of "Update now", which hands that same environment on to the
 * server it starts. Every other start of a server takes a fresh environment, without it.
 */
const ENV_AT = 'SKYDECK_ENV_AT';

/** Issue #236 (S2 7.4): set, and not empty, in a program or shell the window's server started. */
export const WINDOW_MARKER = 'SKYDECK_WINDOW';
/** The one value at which the hook speaks (design 5.1); bin/skydeck-hook holds the same text. */
export const WINDOW_MARKER_SPEAKING = '1';
/** In the window, and the hook says nothing (`window.sessionHint` "off"). */
export const WINDOW_MARKER_QUIET = 'quiet';

/** Whether `env` is that of a program or shell of the window: the marker set and not empty. */
export function startedByWindow(env: Env): boolean {
  const value = env[WINDOW_MARKER];
  return value !== undefined && value !== '';
}

/** S2 7.4: the variables that say which terminal or multiplexer a process runs in. */
const TERMINAL_VARIABLES: readonly string[] = [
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
  // A Mac's terminals: the tab or window, and the program.
  'TERM_SESSION_ID',
  'ITERM_PROFILE',
  '__CFBundleIdentifier',
  // The terminal of the shell that ran `skydeck window`, not the new one: a pinentry would draw
  // there, and an editor's Claude Code extension would be reached from every session.
  'CLAUDE_CODE_SSE_PORT',
  'ENABLE_IDE_INTEGRATION',
  'GPG_TTY',
  'SSH_TTY',
];
/**
 * S2 7.4 names these families by prefix: every `WEZTERM_*` and `KONSOLE_*`, and every `VSCODE_*`
 * (an editor's integrated terminal sets many, pointing at that editor's sockets, and their names
 * change between versions).
 */
const TERMINAL_PREFIXES: readonly string[] = ['WEZTERM_', 'KONSOLE_', 'VSCODE_'];
/** Set beside GIT_ASKPASS by an editor's integrated terminal: GIT_ASKPASS is then the editor's. */
const EDITOR_ASKPASS_MARKER = 'VSCODE_GIT_ASKPASS_MAIN';

/**
 * A core limit as the launcher writes it: decimal bytes, or `unlimited`. At most 20 digits, as the
 * keeper accepts in its spec (a longer value would make it refuse the spec as `bad-spec`).
 */
const CORE_LIMIT = /^(?:[0-9]{1,20}|unlimited)$/;

/**
 * Removes the launcher's variables in place: the handoff file, and the compile cache the launcher
 * set for Node.js alone (it equals the marker) together with the marker. A NODE_COMPILE_CACHE that
 * differs from the marker is the user's own and stays.
 */
function dropLauncherVariables(env: Record<string, string>): void {
  delete env[HANDOFF];
  const marker = env[LAUNCHER_CACHE];
  if (marker !== undefined && env[COMPILE_CACHE] === marker) {
    delete env[COMPILE_CACHE];
  }
  delete env[LAUNCHER_CACHE];
}

/**
 * `env`'s variables that are set, without the launcher's own (dropLauncherVariables): the
 * environment of a Claude Code program skydeck starts outside the window, as `skydeck doctor`'s
 * `<claudeCommand> --version` (follow-up F20).
 */
export function withoutLauncherVariables(env: Env): Record<string, string> {
  // fromEntries defines own properties: a variable named __proto__ stays a variable.
  const result: Record<string, string> = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  dropLauncherVariables(result);
  return result;
}

/** Removes `name` from `env` and returns its value, or undefined when it was absent. */
function takeOut(env: Record<string, string>, name: string): string | undefined {
  const value = env[name];
  delete env[name];
  return value;
}

/**
 * S2 5.2: the server's own environment without SKYDECK_HANDOFF, without NODE_COMPILE_CACHE when it
 * equals SKYDECK_LAUNCHER_CACHE, without the launcher's marker, without SKYDECK_WINDOW (a server
 * started from a shell of the window does not take it for the user's own, issue #236);
 * SKYDECK_CORE_SOFT, SKYDECK_ENV_ORIGIN (A29) and SKYDECK_ENV_AT (16.5) taken out and returned.
 * Each is null when absent or unusable: a core limit that is not decimal bytes or `unlimited`, an
 * origin that is not an absolute path, a time that is not decimal ns as `server.json` holds one
 * (`isNsText`).
 */
export function serverEnvironment(env: Env): {
  env: Record<string, string>;
  coreSoft: string | null;
  origin: string | null;
  takenAt: string | null;
} {
  // fromEntries defines own properties: a variable named __proto__ stays a variable.
  const result: Record<string, string> = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  dropLauncherVariables(result);
  delete result[WINDOW_MARKER];
  const coreSoft = takeOut(result, CORE_SOFT);
  const origin = takeOut(result, ENV_ORIGIN);
  const takenAt = takeOut(result, ENV_AT);
  return {
    env: result,
    coreSoft: coreSoft !== undefined && CORE_LIMIT.test(coreSoft) ? coreSoft : null,
    origin: origin !== undefined && origin.startsWith('/') ? origin : null,
    takenAt: isNsText(takenAt) ? takenAt : null,
  };
}

/**
 * S2 16.5: the time the server's environment was taken: the carried time (serverEnvironment's
 * `takenAt`) when there is one, it is a time (`isNsText`) and it is not later than the server's
 * start, else the start. Never throws.
 */
export function environmentTakenAt(carried: string | null, startedNs: Ns): Ns {
  if (carried === null || !isNsText(carried)) return startedNs;
  const carriedNs = BigInt(carried);
  return carriedNs <= startedNs ? carriedNs : startedNs;
}

/**
 * S2 16.5: the environment the server gives the updater of "Update now": its own, plus the time
 * it was taken, which the server the updater starts records as its own (`environmentTakenAt`).
 */
export function updaterEnvironment(
  serverEnv: Readonly<Record<string, string>>,
  takenAtNs: string,
): Record<string, string> {
  return { ...serverEnv, [ENV_AT]: takenAtNs };
}

function isTerminalVariable(name: string): boolean {
  return (
    TERMINAL_VARIABLES.includes(name) || TERMINAL_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/**
 * S2 7.4: the program's environment from the server's (as serverEnvironment returned it): without
 * the terminal and multiplexer variables, skydeck's own variables (removed again, so that an
 * environment that did not pass through serverEnvironment is safe too) and the variables Claude
 * Code sets for its children; with TERM=xterm-256color, COLORTERM=truecolor, PWD = `cwd`,
 * FORCE_HYPERLINK=1 when `hyperlinks` (`window.webAddresses` "links", S2 16.4) unless the server
 * had one (the window's terminal draws OSC 8 links, and Claude Code, which cannot tell, would
 * otherwise print a URL as plain text; without `hyperlinks` FORCE_HYPERLINK is left as it is), and
 * WSL_INTEROP = `interop` when a live link is given (otherwise WSL_INTEROP is left as it is), and
 * SKYDECK_WINDOW = `1` with `sessionHint` (`window.sessionHint` "on", issue #236), else `quiet`,
 * whatever the server's environment held. TERM_PROGRAM is never set (Claude Code would take the
 * terminal for an editor's).
 */
export function programEnvironment(
  serverEnv: Readonly<Record<string, string>>,
  options: { cwd: string; interop: string | null; hyperlinks: boolean; sessionHint: boolean },
): Record<string, string> {
  const env = cleanedEnvironment(serverEnv, options);
  if (options.hyperlinks) {
    env.FORCE_HYPERLINK ??= '1';
  }
  return env;
}

/**
 * Issue #199 (S2 7.4, 7.10): a session's shell's environment: what a terminal's program gets
 * (`programEnvironment`'s cleaning, `TERM`, `COLORTERM`, `PWD`, `WSL_INTEROP`, `SKYDECK_WINDOW`),
 * and nothing that is set for Claude Code alone. `SHELL` and every other variable are the server's.
 */
export function shellEnvironment(
  serverEnv: Readonly<Record<string, string>>,
  options: { cwd: string; interop: string | null; sessionHint: boolean },
): Record<string, string> {
  return cleanedEnvironment(serverEnv, options);
}

/** The part both kinds of terminal share: the cleaning and the five variables every one gets. */
function cleanedEnvironment(
  serverEnv: Readonly<Record<string, string>>,
  options: { cwd: string; interop: string | null; sessionHint: boolean },
): Record<string, string> {
  const env: Record<string, string> = { ...serverEnv };
  dropLauncherVariables(env);
  delete env[CORE_SOFT];
  delete env[ENV_ORIGIN];
  delete env[ENV_AT];
  if (env[EDITOR_ASKPASS_MARKER] !== undefined) {
    // The editor's askpass script runs "$VSCODE_GIT_ASKPASS_NODE" "$VSCODE_GIT_ASKPASS_MAIN",
    // which go below; left alone it would answer git with empty credentials.
    delete env.GIT_ASKPASS;
  }
  for (const name of Object.keys(env)) {
    if (isTerminalVariable(name) || CLAUDE_CHILD_VARIABLES.includes(name)) {
      delete env[name];
    }
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.PWD = options.cwd;
  if (options.interop !== null) {
    env.WSL_INTEROP = options.interop;
  }
  env[WINDOW_MARKER] = options.sessionHint ? WINDOW_MARKER_SPEAKING : WINDOW_MARKER_QUIET;
  return env;
}
