// Issue #234 (S2 5.2): the environment hint's checker and state. The startup files of each login
// shell; the newest of them modified after the environment was taken and not after now, by `stat`
// alone (the module is handed `{ stat }` and nothing else: it can read no content, watch nothing
// and run nothing); the bar's state on the fake clock — the minute on the clock that cannot step,
// the setting, the dismissal in `kv`, a file dated later than now. Real files in the sandbox's
// home, their times set with utimesSync in whole seconds.
import assert from 'node:assert/strict';
import { lutimesSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { FileInfo, Ns } from '../../src/platform/types.ts';
import {
  DISMISSED_KEY,
  EVERY_MS,
  createEnvHint,
  newestChange,
  shownPath,
  startupFiles,
} from '../../src/window/env-hint.ts';
import type { EnvHint } from '../../src/window/env-hint.ts';
import type { EnvHintPayload } from '../../src/window/protocol.ts';
import { SEC, T0, testPlatform } from '../helpers/platform.ts';
import type { TestPlatform } from '../helpers/platform.ts';

const MIN: Ns = 60n * SEC;
const HOUR: Ns = 60n * MIN;
/** The copy of the environment was taken an hour before the fake clock's start. */
const TAKEN: Ns = T0 - HOUR;

/** Writes `path` (and its directory) with its modification time at `ns`, whole seconds. */
function fileAt(path: string, ns: Ns): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '# a startup file\n');
  touch(path, ns);
  return path;
}

function touch(path: string, ns: Ns): void {
  const seconds = Number(ns / SEC);
  utimesSync(path, seconds, seconds);
}

/** `{ stat }` alone, counting its calls: all the module is given of the file system. */
function countingStat(p: TestPlatform): {
  files: { stat(path: string): FileInfo | null };
  count(): number;
} {
  let calls = 0;
  return {
    files: {
      stat: (path) => {
        calls += 1;
        return p.platform.files.stat(path);
      },
    },
    count: () => calls,
  };
}

/** A store's kv as a map; `failGet` / `failSet` make it throw the busy error. */
function kvStore(): {
  store: { getKv(key: string): string | null; setKv(key: string, value: string): void };
  kv: Map<string, string>;
  failGet: boolean;
  failSet: boolean;
} {
  const kv = new Map<string, string>();
  const box = {
    kv,
    failGet: false,
    failSet: false,
    store: {
      getKv: (key: string): string | null => {
        if (box.failGet) throw Object.assign(new Error('database is locked'), { code: 'BUSY' });
        return kv.get(key) ?? null;
      },
      setKv: (key: string, value: string): void => {
        if (box.failSet) throw Object.assign(new Error('database is locked'), { code: 'BUSY' });
        kv.set(key, value);
      },
    },
  };
  return box;
}

interface World {
  p: TestPlatform;
  home: string;
  hint: EnvHint;
  stats(): number;
  changes: (EnvHintPayload | null)[];
  logs: string[];
  box: ReturnType<typeof kvStore>;
  enabled: { on: boolean };
  stopping: { on: boolean };
  throwOnChange: { on: boolean };
  /** Another instance on the same platform and store (a second server). */
  again(takenAtNs?: Ns): { hint: EnvHint; changes: (EnvHintPayload | null)[] };
}

function world(
  t: TestContext,
  options: {
    loginShell?: string | null;
    serverEnv?: Record<string, string>;
    takenAtNs?: Ns;
    p?: TestPlatform;
    box?: ReturnType<typeof kvStore>;
  } = {},
): World {
  const p = options.p ?? testPlatform(t);
  const box = options.box ?? kvStore();
  const counting = countingStat(p);
  const changes: (EnvHintPayload | null)[] = [];
  const logs: string[] = [];
  const enabled = { on: true };
  const stopping = { on: false };
  const throwOnChange = { on: false };
  const make = (takenAtNs: Ns, into: (EnvHintPayload | null)[]): EnvHint =>
    createEnvHint({
      files: counting.files,
      clock: p.clock,
      store: box.store,
      homeDir: p.sandbox.home,
      loginShell: options.loginShell === undefined ? p.platform.loginShell : options.loginShell,
      serverEnv: options.serverEnv ?? {},
      takenAtNs,
      enabled: () => enabled.on,
      changed: (payload) => {
        into.push(payload);
        if (throwOnChange.on) throw new TypeError('a page went away');
      },
      log: (line) => logs.push(line),
      stopping: () => stopping.on,
    });
  return {
    p,
    home: p.sandbox.home,
    hint: make(options.takenAtNs ?? TAKEN, changes),
    stats: counting.count,
    changes,
    logs,
    box,
    enabled,
    stopping,
    throwOnChange,
    again: (takenAtNs = options.takenAtNs ?? TAKEN) => {
      const more: (EnvHintPayload | null)[] = [];
      return { hint: make(takenAtNs, more), changes: more };
    },
  };
}

describe('startupFiles: by the base name of the login shell', () => {
  const HOME = '/home/me';

  test('bash: its four in the home, in order', () => {
    assert.deepEqual(startupFiles('/bin/bash', HOME, {}), [
      '/home/me/.bashrc',
      '/home/me/.bash_profile',
      '/home/me/.bash_login',
      '/home/me/.profile',
    ]);
  });

  test('zsh in the home: its four; only the base name counts', () => {
    const four = ['/home/me/.zshenv', '/home/me/.zprofile', '/home/me/.zshrc', '/home/me/.zlogin'];
    assert.deepEqual(startupFiles('/usr/bin/zsh', HOME, {}), four);
    assert.deepEqual(startupFiles('/usr/local/bin/zsh', HOME, { PATH: '/bin' }), four);
  });

  test('zsh with a ZDOTDIR elsewhere: its four there, then ~/.zshenv (five, in that order)', () => {
    assert.deepEqual(startupFiles('/bin/zsh', HOME, { ZDOTDIR: '/home/me/.config/zsh' }), [
      '/home/me/.config/zsh/.zshenv',
      '/home/me/.config/zsh/.zprofile',
      '/home/me/.config/zsh/.zshrc',
      '/home/me/.config/zsh/.zlogin',
      '/home/me/.zshenv',
    ]);
  });

  test('zsh with a ZDOTDIR that is the home (with a trailing slash too), empty or relative: the four of the home, none twice', () => {
    const four = ['/home/me/.zshenv', '/home/me/.zprofile', '/home/me/.zshrc', '/home/me/.zlogin'];
    for (const ZDOTDIR of ['/home/me', '/home/me/', '/home/me/.', '', 'zdot', './zdot']) {
      assert.deepEqual(startupFiles('/bin/zsh', HOME, { ZDOTDIR }), four, ZDOTDIR);
    }
    assert.deepEqual(startupFiles('/bin/zsh', '/home/me/', { ZDOTDIR: '/home/me' }), [
      '/home/me/.zshenv',
      '/home/me/.zprofile',
      '/home/me/.zshrc',
      '/home/me/.zlogin',
    ]);
  });

  test('fish: config.fish in ~/.config/fish, or in $XDG_CONFIG_HOME/fish when that is set and absolute', () => {
    assert.deepEqual(startupFiles('/usr/bin/fish', HOME, {}), [
      '/home/me/.config/fish/config.fish',
    ]);
    assert.deepEqual(startupFiles('/usr/bin/fish', HOME, { XDG_CONFIG_HOME: '/srv/conf' }), [
      '/srv/conf/fish/config.fish',
    ]);
    for (const XDG_CONFIG_HOME of ['', 'conf', './conf']) {
      assert.deepEqual(
        startupFiles('/usr/bin/fish', HOME, { XDG_CONFIG_HOME }),
        ['/home/me/.config/fish/config.fish'],
        XDG_CONFIG_HOME,
      );
    }
  });

  test('any other shell, the stand-in and none known: ~/.profile; exact names only', (t) => {
    const p = testPlatform(t);
    for (const shell of [
      '/bin/dash',
      '/bin/sh',
      '/bin/ksh',
      '/bin/rbash',
      '/bin/zsh5',
      '/bin/bash-5',
      'bash.exe',
      p.platform.loginShell,
      null,
    ]) {
      assert.deepEqual(startupFiles(shell, HOME, {}), ['/home/me/.profile'], String(shell));
    }
  });
});

describe('newestChange: the newest startup file after the copy and not after now', () => {
  test('a missing file is skipped; older and equal are not newer; newer is found', (t) => {
    const p = testPlatform(t);
    const at = (name: string): string => join(p.sandbox.home, name);
    const stat = p.platform.files;
    const older = fileAt(at('older'), TAKEN - SEC);
    const equal = fileAt(at('equal'), TAKEN);
    assert.equal(newestChange(stat, [at('missing'), older, equal], TAKEN, T0), null);
    const newer = fileAt(at('newer'), TAKEN + SEC);
    assert.deepEqual(newestChange(stat, [at('missing'), older, equal, newer], TAKEN, T0), {
      path: newer,
      mtimeNs: TAKEN + SEC,
    });
  });

  test('the most recent of several is named; on a tie the first of the list', (t) => {
    const p = testPlatform(t);
    const at = (name: string): string => join(p.sandbox.home, name);
    const a = fileAt(at('a'), T0 - 30n * MIN);
    const b = fileAt(at('b'), T0 - 10n * MIN);
    const c = fileAt(at('c'), T0 - 20n * MIN);
    assert.deepEqual(newestChange(p.platform.files, [a, b, c], TAKEN, T0), {
      path: b,
      mtimeNs: T0 - 10n * MIN,
    });
    touch(c, T0 - 10n * MIN);
    assert.equal(newestChange(p.platform.files, [a, b, c], TAKEN, T0)?.path, b);
    assert.equal(newestChange(p.platform.files, [a, c, b], TAKEN, T0)?.path, c);
  });

  test('a link is seen through its target: the target newer is found with its time; the link newer alone is not', (t) => {
    const p = testPlatform(t);
    const target = fileAt(join(p.sandbox.root, 'dotfiles', 'profile'), T0 - 5n * MIN);
    const link = join(p.sandbox.home, '.profile');
    symlinkSync(target, link);
    lutimesSync(link, Number((TAKEN - HOUR) / SEC), Number((TAKEN - HOUR) / SEC));
    assert.deepEqual(newestChange(p.platform.files, [link], TAKEN, T0), {
      path: link,
      mtimeNs: T0 - 5n * MIN,
    });
    // The target older than the copy, the link's own time newer: nothing changed.
    touch(target, TAKEN - MIN);
    lutimesSync(link, Number((T0 - MIN) / SEC), Number((T0 - MIN) / SEC));
    assert.equal(newestChange(p.platform.files, [link], TAKEN, T0), null);
  });

  test('a dangling link and a directory are skipped; a stat that throws is skipped', (t) => {
    const p = testPlatform(t);
    const dangling = join(p.sandbox.home, '.bashrc');
    symlinkSync(join(p.sandbox.root, 'nowhere'), dangling);
    const dir = join(p.sandbox.home, '.profile');
    mkdirSync(dir);
    touch(dir, T0 - MIN);
    assert.equal(newestChange(p.platform.files, [dangling, dir], TAKEN, T0), null);
    const file = fileAt(join(p.sandbox.home, '.zshrc'), T0 - MIN);
    const throwing = {
      stat: (path: string): FileInfo | null => {
        if (path === dangling) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return p.platform.files.stat(path);
      },
    };
    assert.deepEqual(newestChange(throwing, [dangling, dir, file], TAKEN, T0), {
      path: file,
      mtimeNs: T0 - MIN,
    });
  });

  test('a file dated later than now is skipped; one dated exactly now counts', (t) => {
    const p = testPlatform(t);
    const at = (name: string): string => join(p.sandbox.home, name);
    const future = fileAt(at('future'), T0 + HOUR);
    assert.equal(newestChange(p.platform.files, [future], TAKEN, T0), null, 'the only newer one');
    const recent = fileAt(at('recent'), T0 - MIN);
    assert.deepEqual(newestChange(p.platform.files, [future, recent], TAKEN, T0), {
      path: recent,
      mtimeNs: T0 - MIN,
    });
    const now = fileAt(at('now'), T0);
    assert.deepEqual(newestChange(p.platform.files, [future, recent, now], TAKEN, T0), {
      path: now,
      mtimeNs: T0,
    });
  });
});

test('shownPath: ~/… under the home, else as it is; sanitised', () => {
  assert.equal(shownPath('/home/me/.bashrc', '/home/me'), '~/.bashrc');
  assert.equal(shownPath('/home/me/.bashrc', '/home/me/'), '~/.bashrc');
  assert.equal(
    shownPath('/home/me/.config/fish/config.fish', '/home/me'),
    '~/.config/fish/config.fish',
  );
  assert.equal(shownPath('/srv/conf/fish/config.fish', '/home/me'), '/srv/conf/fish/config.fish');
  assert.equal(shownPath('/home/me2/.zshrc', '/home/me'), '/home/me2/.zshrc');
  assert.equal(shownPath('/home/me/\u001b[31m.zshrc\n', '/home/me'), '~/.zshrc ');
});

describe('the hint: the bar the server keeps', () => {
  test('constructing it does nothing; check() at once names the file with ~ and the copy’s time', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    assert.equal(w.stats(), 0);
    assert.deepEqual(w.changes, []);
    assert.equal(w.hint.payload(), null);
    w.hint.check();
    const shown = { file: '~/.profile', takenAtNs: String(TAKEN) };
    assert.deepEqual(w.hint.payload(), shown);
    assert.deepEqual(w.changes, [shown]);
    // Nothing changed: no page is told again.
    w.hint.check();
    assert.deepEqual(w.changes, [shown]);
    assert.equal(w.stats(), 2, 'one stat per check (the stand-in shell has one file)');
  });

  test('nothing newer than the copy: null, and no page is told', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), TAKEN - MIN);
    w.hint.check();
    w.hint.tick();
    assert.equal(w.hint.payload(), null);
    assert.deepEqual(w.changes, []);
  });

  test('zsh with a ZDOTDIR elsewhere: a change of ~/.zshenv alone names it', (t) => {
    const p = testPlatform(t);
    const zdotdir = join(p.sandbox.root, 'zdot');
    for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) {
      fileAt(join(zdotdir, name), TAKEN - MIN);
    }
    fileAt(join(p.sandbox.home, '.zshenv'), T0 - MIN);
    const w = world(t, { p, loginShell: '/usr/bin/zsh', serverEnv: { ZDOTDIR: zdotdir } });
    w.hint.check();
    assert.deepEqual(w.hint.payload(), { file: '~/.zshenv', takenAtNs: String(TAKEN) });
  });

  test('the tick: the first checks; no further stat before the minute, one at the minute', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    assert.equal(EVERY_MS, 60_000);
    w.hint.tick();
    assert.equal(w.stats(), 1);
    assert.notEqual(w.hint.payload(), null);
    for (let second = 1; second < 60; second++) {
      w.p.clock.advanceMs(1000);
      w.hint.tick();
    }
    assert.equal(w.stats(), 1, 'no stat before the minute');
    w.p.clock.advanceMs(1000);
    w.hint.tick();
    assert.equal(w.stats(), 2, 'one check at the minute');
    w.hint.tick();
    assert.equal(w.stats(), 2);
  });

  test('a step of the wall clock neither brings a check early nor delays it: the minute is counted on monotonicNs', (t) => {
    const w = world(t);
    // The file at T0 − 1 min and the wall clock never below T0 − 2 s: a step back never puts
    // the clock before the file's date (the next test's subject).
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.tick();
    assert.equal(w.stats(), 1);
    w.p.clock.advanceMs(30_000);
    w.p.clock.setNs(T0 - 2n * SEC); // back 32 s
    w.hint.tick();
    w.p.clock.advanceMs(20_000);
    w.p.clock.setNs(T0 + 90n * SEC); // forward: the wall clock says a minute and a half passed
    w.hint.tick();
    assert.equal(w.stats(), 1, 'not early: 50 s passed');
    w.p.clock.advanceMs(9_000);
    w.hint.tick();
    assert.equal(w.stats(), 1, 'not early: 59 s passed');
    w.p.clock.advanceMs(1_000);
    w.hint.tick();
    assert.equal(w.stats(), 2, 'not delayed: one at 60 s');
    assert.deepEqual(w.changes, [{ file: '~/.profile', takenAtNs: String(TAKEN) }]);
  });

  test('the accepted limit: a wall clock stepped back to before a shown file’s date takes the bar away for one check, storing nothing; past the date again, it is back', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    const shown = { file: '~/.profile', takenAtNs: String(TAKEN) };
    assert.deepEqual(w.hint.payload(), shown);
    w.p.clock.setNs(T0 - 2n * MIN);
    w.hint.check();
    assert.equal(w.hint.payload(), null);
    assert.equal(w.box.kv.size, 0, 'nothing stored');
    w.p.clock.setNs(T0);
    w.hint.check();
    assert.deepEqual(w.hint.payload(), shown);
    assert.deepEqual(w.changes, [shown, null, shown]);
  });

  test('a file dated later than now raises nothing and is never what a × stores; once its date has passed it counts', (t) => {
    const w = world(t, { loginShell: '/bin/bash' });
    const future = fileAt(join(w.home, '.bashrc'), T0 + HOUR);
    w.hint.check();
    assert.equal(w.hint.payload(), null);
    assert.deepEqual(w.changes, []);
    assert.equal(w.hint.newest(), null);
    w.hint.dismiss();
    assert.equal(w.box.kv.size, 0, 'nothing stored');

    // A second file, changed a minute ago: that one is shown, and × stores ITS time.
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    assert.deepEqual(w.hint.payload(), { file: '~/.profile', takenAtNs: String(TAKEN) });
    w.hint.dismiss();
    assert.equal(w.box.kv.get(DISMISSED_KEY), String(T0 - MIN));
    assert.equal(w.hint.payload(), null);

    // Two hours on: the first file's date has passed; it is newer than what was dismissed.
    w.p.clock.advanceMs(2 * 3_600_000);
    w.hint.check();
    assert.deepEqual(w.hint.payload(), { file: '~/.bashrc', takenAtNs: String(TAKEN) });
    assert.deepEqual(w.hint.newest(), { file: '~/.bashrc', changedAtNs: String(T0 + HOUR) });
    assert.ok(future.endsWith('.bashrc'));
  });

  test('the setting: off → no stat at all and a shown hint goes; on again → shown at the next check', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    const shown = { file: '~/.profile', takenAtNs: String(TAKEN) };
    const stats = w.stats();
    w.enabled.on = false;
    w.hint.check();
    w.p.clock.advanceMs(EVERY_MS);
    w.hint.tick();
    assert.equal(w.stats(), stats, 'no stat with the setting off');
    assert.equal(w.hint.payload(), null);
    assert.deepEqual(w.changes, [shown, null]);
    w.enabled.on = true;
    w.hint.check();
    assert.deepEqual(w.hint.payload(), shown);
    assert.deepEqual(w.changes, [shown, null, shown]);
  });

  test('×: the file’s time is stored, every page told null; a second instance with the same copy time stays null; a later change shows it again, in both', (t) => {
    const w = world(t);
    const profile = fileAt(join(w.home, '.profile'), T0 - 10n * MIN);
    w.hint.check();
    w.hint.dismiss();
    assert.equal(w.box.kv.get(DISMISSED_KEY), String(T0 - 10n * MIN));
    assert.equal(w.hint.payload(), null);
    assert.deepEqual(w.changes, [{ file: '~/.profile', takenAtNs: String(TAKEN) }, null]);
    w.hint.dismiss(); // nothing shown: nothing happens
    assert.equal(w.changes.length, 2);
    w.hint.check();
    assert.equal(w.hint.payload(), null, 'dismissed: not shown again');

    // What "Update now" leaves: a server with the same copy time on the same store.
    const second = w.again();
    second.hint.check();
    assert.equal(second.hint.payload(), null);
    assert.deepEqual(second.changes, []);

    touch(profile, T0 - 5n * MIN);
    w.hint.check();
    second.hint.check();
    const later = { file: '~/.profile', takenAtNs: String(TAKEN) };
    assert.deepEqual(w.hint.payload(), later);
    assert.deepEqual(second.hint.payload(), later);
    const third = w.again();
    third.hint.check();
    assert.deepEqual(third.hint.payload(), later, 'a new instance too');
  });

  test('a shown file modified again: the next check takes its later time, and × stores that one, so the next check shows nothing', (t) => {
    const w = world(t);
    const profile = fileAt(join(w.home, '.profile'), T0 - 10n * MIN);
    w.hint.check();
    const shown = { file: '~/.profile', takenAtNs: String(TAKEN) };
    assert.deepEqual(w.hint.payload(), shown);
    touch(profile, T0 - 5n * MIN);
    w.hint.check();
    assert.deepEqual(w.changes, [shown, shown], 'told again: the same words, a later time');
    w.hint.dismiss();
    assert.equal(w.box.kv.get(DISMISSED_KEY), String(T0 - 5n * MIN), 'the later time is stored');
    w.hint.check();
    assert.equal(w.hint.payload(), null, 'nothing shows after the ×');
    assert.deepEqual(w.changes, [shown, shown, null]);
  });

  test('a changed that throws in dismiss() is logged, not thrown: the time is stored and nothing is shown', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    w.throwOnChange.on = true;
    assert.doesNotThrow(() => w.hint.dismiss());
    assert.equal(w.box.kv.get(DISMISSED_KEY), String(T0 - MIN));
    assert.equal(w.hint.payload(), null);
    assert.deepEqual(w.logs, ['env hint: the check failed (TypeError)']);
  });

  test('newest() answers null when the clock throws', (t) => {
    const p = testPlatform(t);
    fileAt(join(p.sandbox.home, '.profile'), T0 - MIN);
    const hint = createEnvHint({
      files: p.platform.files,
      clock: {
        monotonicNs: () => p.clock.monotonicNs(),
        nowNs: () => {
          throw new RangeError('no clock');
        },
      },
      store: kvStore().store,
      homeDir: p.sandbox.home,
      loginShell: p.platform.loginShell,
      serverEnv: {},
      takenAtNs: TAKEN,
      enabled: () => true,
      changed: () => undefined,
      log: () => undefined,
      stopping: () => false,
    });
    assert.equal(hint.newest(), null);
  });

  test('a fresh copy (a copy time after the files): null, with no dismissal', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - 10n * MIN);
    const fresh = w.again(T0 - MIN);
    fresh.hint.check();
    assert.equal(fresh.hint.payload(), null);
    assert.equal(w.box.kv.size, 0);
  });

  test('a damaged kv value reads as none', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    for (const damaged of ['abc', '', '-1', '01', String(T0) + '0000']) {
      w.box.kv.set(DISMISSED_KEY, damaged);
      const fresh = w.again();
      fresh.hint.check();
      assert.notEqual(fresh.hint.payload(), null, damaged);
    }
  });

  test('a getKv that throws: the state is kept, one log line for two failed checks; the next success, and a new failure, log again', (t) => {
    const w = world(t, { loginShell: '/bin/bash' });
    fileAt(join(w.home, '.profile'), T0 - 10n * MIN);
    w.hint.check();
    const shown = { file: '~/.profile', takenAtNs: String(TAKEN) };
    assert.deepEqual(w.hint.payload(), shown);
    fileAt(join(w.home, '.bashrc'), T0 - MIN);
    w.box.failGet = true;
    w.hint.check();
    w.hint.check();
    assert.deepEqual(w.hint.payload(), shown, 'kept');
    assert.deepEqual(w.changes, [shown]);
    assert.deepEqual(w.logs, ['env hint: the check failed (Error (BUSY))']);
    w.box.failGet = false;
    w.hint.check();
    assert.deepEqual(w.hint.payload(), { file: '~/.bashrc', takenAtNs: String(TAKEN) });
    w.box.failGet = true;
    touch(join(w.home, '.profile'), T0 - 30n * SEC);
    w.hint.check();
    assert.equal(w.logs.length, 2);
  });

  test('a failed check waits for the minute too (noted before it failed)', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.box.failGet = true;
    w.hint.tick();
    w.p.clock.advanceMs(1000);
    w.hint.tick();
    assert.equal(w.stats(), 1);
  });

  test('a setKv that throws: dismiss() throws and the bar stays', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    w.box.failSet = true;
    assert.throws(() => w.hint.dismiss(), /database is locked/);
    assert.deepEqual(w.hint.payload(), { file: '~/.profile', takenAtNs: String(TAKEN) });
    assert.equal(w.changes.length, 1);
  });

  test('stopping: no check, no stat, no page told', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.stopping.on = true;
    w.hint.check();
    w.hint.tick();
    assert.equal(w.stats(), 0);
    assert.deepEqual(w.changes, []);
  });

  test('a changed that throws is logged, not thrown', (t) => {
    const w = world(t);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.throwOnChange.on = true;
    assert.doesNotThrow(() => w.hint.check());
    assert.deepEqual(w.logs, ['env hint: the check failed (TypeError)']);
    w.throwOnChange.on = false;
  });

  test('newest(): answers with the setting off and after a dismissal, and tells no page', (t) => {
    const w = world(t);
    assert.equal(w.hint.newest(), null);
    fileAt(join(w.home, '.profile'), T0 - MIN);
    w.hint.check();
    w.hint.dismiss();
    w.enabled.on = false;
    const changes = w.changes.length;
    assert.deepEqual(w.hint.newest(), { file: '~/.profile', changedAtNs: String(T0 - MIN) });
    assert.equal(w.changes.length, changes);
    assert.equal(w.hint.payload(), null);
  });
});
