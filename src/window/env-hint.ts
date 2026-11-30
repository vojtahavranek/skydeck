/**
 * Issue #234 (S2 5.2): the hint that a startup file of the account's login shell was modified after
 * the window's server took its environment, so that new sessions in the window do not have the
 * change yet. A check of file dates only: the module gets the file system's `stat` alone, and no
 * runner, so it reads no file's content, watches nothing and runs no shell; the clock and the
 * environment come through its deps. One per server: what is shown now, the time of the last check
 * on the clock that cannot step, and the dismissal stored in `kv window_env_hint_dismissed` (the
 * newest modification time the user closed the bar for, decimal ns).
 *
 * The rule: shown ⇔ the setting is on AND a startup file has `takenAtNs < mtimeNs <= now` (the
 * wall clock at the check: a file dated later than now is skipped until its date has passed) AND
 * no dismissal is stored or that `mtimeNs` is later than the dismissed one.
 */
import { basename, isAbsolute, join, resolve } from 'node:path';

import { isNsText } from '../platform/time.ts';
import type { Clock, Files, Ns } from '../platform/types.ts';
import type { Store } from '../store/store.ts';
import { sanitize } from '../text/sanitize.ts';
import { failureKind } from './auth.ts';
import type { EnvHintPayload, NsText } from './protocol.ts';

/** The wait between two checks of the tick (on the clock that cannot step). */
export const EVERY_MS = 60_000;
/** Where the dismissal is kept (S2 10.2). */
export const DISMISSED_KEY = 'window_env_hint_dismissed';

const NS_PER_MS = 1_000_000n;

/** A variable of the server's environment that names a directory: set, not empty and absolute. */
function absoluteDir(env: Readonly<Record<string, string>>, name: string): string | null {
  const value = env[name];
  return value !== undefined && value !== '' && isAbsolute(value) ? value : null;
}

/**
 * The startup files of a login shell, by its base name (exact names only): bash's four in the home;
 * zsh's four in `$ZDOTDIR` (set, absolute, and not the home), then `~/.zshenv`, where `ZDOTDIR` is
 * usually set — else the four in the home; fish's `config.fish` in `$XDG_CONFIG_HOME/fish` (set and
 * absolute) or `~/.config/fish`; any other shell, and none known, `~/.profile`.
 */
export function startupFiles(
  loginShell: string | null,
  homeDir: string,
  env: Readonly<Record<string, string>>,
): string[] {
  switch (basename(loginShell ?? '')) {
    case 'bash':
      return ['.bashrc', '.bash_profile', '.bash_login', '.profile'].map((name) =>
        join(homeDir, name),
      );
    case 'zsh': {
      const names = ['.zshenv', '.zprofile', '.zshrc', '.zlogin'];
      const zdotdir = absoluteDir(env, 'ZDOTDIR');
      if (zdotdir === null || resolve(zdotdir) === resolve(homeDir)) {
        return names.map((name) => join(homeDir, name));
      }
      return [...names.map((name) => join(zdotdir, name)), join(homeDir, '.zshenv')];
    }
    case 'fish': {
      const config = absoluteDir(env, 'XDG_CONFIG_HOME') ?? join(homeDir, '.config');
      return [join(config, 'fish', 'config.fish')];
    }
    default:
      return [join(homeDir, '.profile')];
  }
}

/**
 * The file of `paths` modified most recently among those modified after `afterNs` and not after
 * `nowNs`; null when there is none. Each path is `stat`ed once (a link is seen through its
 * target); one that is missing, is not a file, or whose `stat` throws is skipped. On a tie the
 * first of the list wins.
 */
export function newestChange(
  files: Pick<Files, 'stat'>,
  paths: readonly string[],
  afterNs: Ns,
  nowNs: Ns,
): { path: string; mtimeNs: Ns } | null {
  let newest: { path: string; mtimeNs: Ns } | null = null;
  for (const path of paths) {
    let info;
    try {
      info = files.stat(path);
    } catch {
      continue;
    }
    if (info === null || info.kind !== 'file') continue;
    const mtimeNs = info.mtimeNs;
    if (mtimeNs <= afterNs || mtimeNs > nowNs) continue;
    if (newest === null || mtimeNs > newest.mtimeNs) newest = { path, mtimeNs };
  }
  return newest;
}

/** A path as the user reads it: `~/…` under the home, else as it is; sanitised. */
export function shownPath(path: string, homeDir: string): string {
  const home = homeDir.endsWith('/') ? homeDir : `${homeDir}/`;
  return sanitize(path.startsWith(home) ? `~/${path.slice(home.length)}` : path);
}

export interface EnvHintDeps {
  files: Pick<Files, 'stat'>;
  /** The platform's clock: `monotonicNs` counts the wait, `nowNs` is what a file's date is held to. */
  clock: Pick<Clock, 'monotonicNs' | 'nowNs'>;
  store: Pick<Store, 'getKv' | 'setKv'>;
  homeDir: string;
  loginShell: string | null;
  /** The server's environment (for `ZDOTDIR` and `XDG_CONFIG_HOME`). */
  serverEnv: Readonly<Record<string, string>>;
  /** When the server's environment was taken (envOrigin.atNs). */
  takenAtNs: Ns;
  /** Whether `window.envHint` is `on`. */
  enabled(): boolean;
  /** What is shown changed: every page is told. */
  changed(payload: EnvHintPayload | null): void;
  log(line: string): void;
  /** Whether the server's stop has begun. */
  stopping(): boolean;
  /** The wait between two checks of the tick; default EVERY_MS. */
  everyMs?: number;
}

export interface EnvHint {
  /** What every page shows: the file and the time the environment was taken; null: no bar. */
  payload(): EnvHintPayload | null;
  /** Called every second: checks when none was made yet or the wait passed since the last. */
  tick(): void;
  /** Checks now. Never throws. */
  check(): void;
  /**
   * The user closed the bar: the shown file's time is stored first (a throw goes to the caller and
   * the bar stays), then nothing is shown. Nothing shown: nothing happens.
   */
  dismiss(): void;
  /**
   * A fresh look for `doctor`: the newest startup file modified after the environment was taken
   * and not after now, whatever the setting and the dismissal; null when none (and on a failure).
   * Changes nothing and tells no page.
   */
  newest(): { file: string; changedAtNs: NsText } | null;
}

export function createEnvHint(deps: EnvHintDeps): EnvHint {
  const everyNs = BigInt(deps.everyMs ?? EVERY_MS) * NS_PER_MS;
  const paths = startupFiles(deps.loginShell, deps.homeDir, deps.serverEnv);
  let shown: { path: string; mtimeNs: Ns } | null = null;
  let lastCheckNs: Ns | null = null;
  let failing = false;

  const payload = (): EnvHintPayload | null =>
    shown === null
      ? null
      : { file: shownPath(shown.path, deps.homeDir), takenAtNs: String(deps.takenAtNs) };

  const failed = (error: unknown): void => {
    if (failing) return;
    failing = true;
    try {
      deps.log(`env hint: the check failed (${failureKind(error)})`);
    } catch {
      // a log that throws has nobody to tell
    }
  };

  const dismissedNs = (): Ns | null => {
    const stored = deps.store.getKv(DISMISSED_KEY);
    return isNsText(stored) ? BigInt(stored) : null;
  };

  const check = (): void => {
    try {
      if (deps.stopping()) return;
      // Noted first: a check that fails is tried again after the wait, not at every tick.
      lastCheckNs = deps.clock.monotonicNs();
      let next: { path: string; mtimeNs: Ns } | null = null;
      if (deps.enabled()) {
        const found = newestChange(deps.files, paths, deps.takenAtNs, deps.clock.nowNs());
        if (found !== null) {
          const dismissed = dismissedNs();
          if (dismissed === null || found.mtimeNs > dismissed) next = found;
        }
      }
      failing = false;
      const same =
        next === null
          ? shown === null
          : shown !== null && shown.path === next.path && shown.mtimeNs === next.mtimeNs;
      if (same) return;
      shown = next;
      deps.changed(payload());
    } catch (error) {
      failed(error);
    }
  };

  return {
    payload,
    tick: () => {
      try {
        if (lastCheckNs !== null && deps.clock.monotonicNs() - lastCheckNs < everyNs) return;
      } catch (error) {
        failed(error);
        return;
      }
      check();
    },
    check,
    dismiss: () => {
      if (shown === null) return;
      deps.store.setKv(DISMISSED_KEY, String(shown.mtimeNs));
      shown = null;
      try {
        deps.changed(null);
      } catch (error) {
        failed(error);
      }
    },
    newest: () => {
      try {
        const found = newestChange(deps.files, paths, deps.takenAtNs, deps.clock.nowNs());
        return found === null
          ? null
          : { file: shownPath(found.path, deps.homeDir), changedAtNs: String(found.mtimeNs) };
      } catch {
        return null;
      }
    },
  };
}
