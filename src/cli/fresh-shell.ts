/**
 * Issue #235 (S2 5.2, 15.5, 16.3): the environment a new terminal would have, read from a fresh
 * login shell of the account, for `skydeck doctor` inside the window, where the command's own
 * environment is the server's copy. The shell is started once, through the platform's runner, as
 * an interactive login shell (`-i -l -c`) of bash, zsh or fish only, from a small base environment
 * (never the copy), in a session of its own, with stdin /dev/null and stderr dropped, and its
 * whole process group is killed at the limit. It prints the environment NUL-separated between two
 * random markers through `/bin/sh` and `/usr/bin/env` by absolute path; only what stands between
 * the markers is read. Imported by src/cli/window-checks.ts only.
 */

import { basename } from 'node:path';

import type { Platform, RunResult } from '../platform/types.ts';

/** The shell's time limit, as doctor's other programs. */
export const FRESH_SHELL_MS = 10_000;

/** The base environment's PATH: none of its entries counts as the shell's own. */
export const BASE_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/** The base environment's TERM: what every program of the window has (S2 7.4). */
const BASE_TERM = 'xterm-256color';

/** At most this much of the shell's stdout is kept; a cut dump has no end marker. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** The random bytes of each marker (printed as hex: 32 characters). */
const MARKER_BYTES = 16;

/** The shells that are started: each takes `-i`, `-l` and `-c` and reads the command alike. */
export type ShellKind = 'bash' | 'zsh' | 'fish';

/** What reading a fresh shell's environment gave. */
export type FreshShell =
  /** What the startup files set or changed (`startupOnly`): the shell's side of the comparison. */
  | { kind: 'environment'; env: Record<string, string> }
  /** No login shell known, or one that is not bash, zsh or fish: nothing was started. */
  | { kind: 'not-tried'; shell: string | null }
  /** Started, or tried, and nothing to compare: `detail` the exit code or the start's failure. */
  | {
      kind: 'failed';
      shell: string;
      why: 'timed-out' | 'exited' | 'signal' | 'no-environment' | 'not-started';
      detail: string | null;
    };

/** Which of the three shells `loginShell` is, by its base name exactly; null for any other. */
export function shellKind(loginShell: string | null): ShellKind | null {
  if (loginShell === null) return null;
  const name = basename(loginShell);
  return name === 'bash' || name === 'zsh' || name === 'fish' ? name : null;
}

/**
 * The command the shell runs: one simple command with one single-quoted word, which bash, zsh and
 * fish read alike. `/bin/sh` prints `<begin>\0`, the environment it hands on NUL-separated, and
 * `<end>\0`. A limit: where /bin/sh is dash, a variable whose name is not an identifier is not
 * handed on, so it is not seen (a missed difference, never a false one).
 */
export function commandText(begin: string, end: string): string {
  return `/bin/sh -c 'printf "%s\\0" ${begin}; /usr/bin/env -0; printf "%s\\0" ${end}'`;
}

/**
 * The shell's complete environment: HOME, USER, LOGNAME, SHELL, TERM and the base PATH, with
 * LANG and every LC_* of `platform.env` when set, and its XDG_RUNTIME_DIR when set and absolute.
 * Nothing else of `platform.env` (inside the window: the server's copy).
 */
export function baseEnvironment(
  platform: Pick<Platform, 'env' | 'homeDir' | 'userName' | 'loginShell'>,
): Record<string, string> {
  const base: Record<string, string> = {
    HOME: platform.homeDir,
    USER: platform.userName,
    LOGNAME: platform.userName,
    TERM: BASE_TERM,
    PATH: BASE_PATH,
  };
  if (platform.loginShell !== null) base['SHELL'] = platform.loginShell;
  for (const [name, value] of Object.entries(platform.env)) {
    if (value === undefined) continue;
    if (name === 'LANG' || name.startsWith('LC_')) base[name] = value;
  }
  const runtime = platform.env['XDG_RUNTIME_DIR'];
  if (runtime !== undefined && runtime.startsWith('/')) base['XDG_RUNTIME_DIR'] = runtime;
  return base;
}

/**
 * What of the shell's environment the startup files set or changed: a variable whose value is
 * still exactly the base's goes, and so do the base PATH's entries (PATH goes when none is left).
 */
export function startupOnly(
  env: Readonly<Record<string, string>>,
  base: Readonly<Record<string, string>>,
): Record<string, string> {
  const baseEntries = new Set(BASE_PATH.split(':'));
  const kept: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    if (name === 'PATH') {
      const own = value.split(':').filter((entry) => !baseEntries.has(entry));
      if (own.length > 0) kept.push([name, own.join(':')]);
    } else if (!(Object.hasOwn(base, name) && base[name] === value)) {
      kept.push([name, value]);
    }
  }
  // fromEntries defines own properties: a variable named __proto__ stays a variable.
  return Object.fromEntries(kept);
}

/**
 * The variables between the markers of `stdout`: split at NUL, the begin is the first field that
 * ENDS with `begin` (what a startup file printed stands before it in that field), the end the
 * first later field that IS `end`. Each field between is split at its first `=` (the value may
 * hold `=` and line breaks); one with no `=` or an empty name is skipped; of a name that comes
 * twice the first counts. Null when there is no begin, no end, or no variable between them.
 */
export function parseDump(
  stdout: string,
  begin: string,
  end: string,
): Record<string, string> | null {
  const fields = stdout.split('\0');
  const from = fields.findIndex((field) => field.endsWith(begin));
  if (from < 0) return null;
  const to = fields.findIndex((field, i) => i > from && field === end);
  if (to < 0) return null;
  const variables = new Map<string, string>();
  for (const field of fields.slice(from + 1, to)) {
    const at = field.indexOf('=');
    if (at <= 0) continue;
    const name = field.slice(0, at);
    if (!variables.has(name)) variables.set(name, field.slice(at + 1));
  }
  return variables.size === 0 ? null : Object.fromEntries(variables);
}

/**
 * Starts the account's login shell once (bash, zsh or fish; else nothing is started) and reads
 * the environment its startup files give, as `startupOnly` of the base. The dump counts only from
 * a shell that ended by itself, in time, with exit 0. Never throws.
 */
export async function freshShellEnvironment(
  platform: Pick<
    Platform,
    'runner' | 'env' | 'homeDir' | 'userName' | 'loginShell' | 'randomBytes'
  >,
  timeoutMs: number = FRESH_SHELL_MS,
): Promise<FreshShell> {
  const shell = platform.loginShell;
  if (shell === null || shellKind(shell) === null) return { kind: 'not-tried', shell };
  const begin = hexOf(platform.randomBytes(MARKER_BYTES));
  const end = hexOf(platform.randomBytes(MARKER_BYTES));
  const base = baseEnvironment(platform);
  let result: RunResult;
  try {
    result = await platform.runner.run(shell, ['-i', '-l', '-c', commandText(begin, end)], {
      cwd: platform.homeDir,
      env: base,
      timeoutMs,
      newSession: true,
      killGroup: true,
      discardStderr: true,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    });
  } catch (error) {
    return { kind: 'failed', shell, why: 'not-started', detail: codeOf(error) };
  }
  const failed = (
    why: Extract<FreshShell, { kind: 'failed' }>['why'],
    detail: string | null,
  ): FreshShell => ({ kind: 'failed', shell, why, detail });
  if (result.notFound) return failed('not-started', 'not found');
  if (result.timedOut) return failed('timed-out', null);
  if (result.code === null) return failed('signal', null);
  if (result.code !== 0) return failed('exited', String(result.code));
  const parsed = parseDump(result.stdout, begin, end);
  if (parsed === null) return failed('no-environment', null);
  return { kind: 'environment', env: startupOnly(parsed, base) };
}

/** Lower-case hex of `bytes`. */
function hexOf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

/** The code of a start that failed (`EACCES`), never its message; `unknown` without one. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'unknown';
}
