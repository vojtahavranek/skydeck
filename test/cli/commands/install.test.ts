import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { command } from '../../../src/cli/commands/install.ts';
import { main } from '../../../src/cli/main.ts';
import { hookCommand, hookEntry } from '../../../src/claude/settings.ts';
import { NS_PER_DAY } from '../../../src/platform/time.ts';
import type { Files, RunResult } from '../../../src/platform/types.ts';
import { capture } from '../../helpers/capture.ts';
import {
  OLDER_START,
  backupAtT0,
  backups,
  installStdout,
  installedTail,
  olderInstallation,
  run,
  settingsFile,
  transcript,
  withStore,
} from '../../helpers/install.ts';
import {
  S1,
  S2,
  S3,
  SEC,
  T0,
  fakeRunner,
  runResult,
  statLine,
  testPlatform,
} from '../../helpers/platform.ts';
import type { FakeRunner, TestPlatform } from '../../helpers/platform.ts';
import { hookInput, spoolName, spoolText } from '../../helpers/spool.ts';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The two entries install adds, as `hooks` holds them in a file that had none. */
function ourHooks(d: TestPlatform): Record<string, unknown> {
  return {
    SessionStart: [hookEntry(d.places.hookPath, 'SessionStart')],
    SessionEnd: [hookEntry(d.places.hookPath, 'SessionEnd')],
  };
}

/** The lines install shows for the two entries: event, command and timeout, lined up. */
function entryLines(d: TestPlatform): string {
  const start = hookCommand(d.places.hookPath, 'SessionStart');
  const end = hookCommand(d.places.hookPath, 'SessionEnd');
  const width = Math.max(start.length, end.length);
  return (
    `    SessionStart  ${start.padEnd(width)}  timeout 5 s\n` +
    `    SessionEnd    ${end.padEnd(width)}  timeout 5 s\n`
  );
}

/** The entries an install's stderr shows on their lines, read back as the file would hold them. */
function entriesOf(stderr: string): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  for (const [, event, command, timeout] of stderr.matchAll(
    /^ {4}(\w+) +(.+?) +timeout (\d+) s$/gm,
  )) {
    entries[event ?? ''] = [
      { hooks: [{ type: 'command', command: command ?? '', timeout: Number(timeout) }] },
    ];
  }
  return entries;
}

const kv = (d: TestPlatform, key: 'settings_hash' | 'settings_backup' | 'first_run_offered') =>
  withStore(d.places, (store) => store.getKv(key));

const backupOf = (d: TestPlatform): string => backupAtT0(d.places);

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** A refusal left nothing behind: no skydeck directory, database or link of its own. */
function nothingCreated(d: TestPlatform): void {
  assert.deepEqual(readdirSync(d.sandbox.skydeckHome), []);
  assert.equal(exists(d.places.hookPath), false);
  assert.equal(exists(d.places.nodeLink), false);
}

describe('install: links and hook entries', () => {
  test('with no settings file and the answer y: the three links, the two entries, backup "none" and the hash', async (t) => {
    const d = testPlatform(t);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readlinkSync(d.places.hookPath), join(d.platform.appRoot, 'bin', 'skydeck-hook'));
    assert.equal(readlinkSync(d.places.binLink), join(d.platform.appRoot, 'bin', 'skydeck'));
    assert.equal(readlinkSync(d.places.nodeLink), process.execPath);
    const text = readFileSync(settingsFile(d.places), 'utf8');
    assert.deepEqual(JSON.parse(text), { hooks: ourHooks(d) });
    assert.equal(kv(d, 'settings_backup'), 'none');
    assert.equal(kv(d, 'settings_hash'), sha256(text));
    assert.deepEqual(backups(d.places), []);
    assert.deepEqual(r.prompts, ['> Add them? [y/N] ']);
    // The section: its heading, the explanation indented, a blank line, one line per entry, a
    // blank line and the question; the line closed after it, since no answer was echoed.
    assert.ok(
      r.stderr.startsWith(
        'Hooks\n' +
          `  skydeck adds these hook entries to ${settingsFile(d.places)}\n` +
          '  (a new file):\n' +
          '\n' +
          entryLines(d) +
          '\n' +
          '> Add them? [y/N] \n',
      ),
      r.stderr,
    );
    assert.deepEqual(entriesOf(r.stderr), ourHooks(d));
    assert.ok(!r.stderr.includes('{'), 'no JSON');
  });

  test('over a file: the explanation says it is backed up first; added and backup under the question', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), `${JSON.stringify({ model: 'opus' }, null, 2)}\n`);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(
      r.stderr.startsWith(
        'Hooks\n' +
          `  skydeck adds these hook entries to ${settingsFile(d.places)}\n` +
          '  (the file is backed up first):\n\n' +
          entryLines(d) +
          '\n> Add them? [y/N] \n',
      ),
      r.stderr,
    );
    assert.ok(!r.stderr.includes('{'), 'no JSON');
    const root = join(d.platform.appRoot, 'bin');
    assert.ok(
      r.stdout.startsWith(
        `  linked  ${d.places.hookPath} -> ${join(root, 'skydeck-hook')}\n` +
          `  linked  ${d.places.binLink} -> ${join(root, 'skydeck')}\n` +
          `  linked  ${d.places.nodeLink} -> ${process.execPath}\n` +
          `  added   the hook entries to ${settingsFile(d.places)}\n` +
          `  backup  ${backupOf(d)}\n`,
      ),
      r.stdout,
    );
  });

  test('an entry the line cannot show whole (a control character in its command) is shown as JSON', async (t) => {
    const d = testPlatform(t, { env: (s) => ({ SKYDECK_HOME: join(s.root, 'deck\u0085') }) });

    const r = await run(d.platform, ['install'], { lines: ['n'] });

    assert.equal(r.code, 1);
    const json = r.stderr.slice(r.stderr.indexOf('    SessionStart\n'), r.stderr.indexOf('\n> '));
    const entries: Record<string, unknown> = {};
    for (const [, event, body] of json.matchAll(/^ {4}(\w+)\n((?: {6}.*\n?)+)/gm)) {
      entries[event ?? ''] = (JSON.parse(body ?? '') as unknown[])[0];
    }
    assert.deepEqual(entries, {
      SessionStart: hookEntry(d.places.hookPath, 'SessionStart'),
      SessionEnd: hookEntry(d.places.hookPath, 'SessionEnd'),
    });
    assert.ok(r.stderr.includes('deck\\u0085'), r.stderr);
    assert.ok(!r.stderr.includes('\u0085'), 'no raw C1 control reaches the terminal');
  });

  test('a hook path with a character a terminal acts on is shown escaped, not changed', async (t) => {
    const d = testPlatform(t, { env: (s) => ({ SKYDECK_HOME: join(s.root, 'deck\u009b') }) });

    const r = await run(d.platform, ['install'], { lines: ['n'] });

    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes('deck\\u009b'), r.stderr);
    assert.ok(!r.stderr.includes('\u009b'), 'no raw C1 control reaches the terminal');
  });

  test('over an existing file: a backup of it, the old keys kept and both entries added', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(backupOf(d), 'utf8'), '{"model":"opus"}');
    const text = readFileSync(settingsFile(d.places), 'utf8');
    assert.deepEqual(JSON.parse(text), { model: 'opus', hooks: ourHooks(d) });
    assert.equal(kv(d, 'settings_backup'), backupOf(d));
    assert.equal(kv(d, 'settings_hash'), sha256(text));
  });

  test('the backup is readable by the user only, whatever the mode of the settings file', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"env":{"TOKEN":"x"}}');
    chmodSync(settingsFile(d.places), 0o644); // the usual mode, whatever the umask
    // With no umask, a backup made without its own mode would come out 0666 on any machine.
    const umask = process.umask(0);
    try {
      await run(d.platform, ['install'], { lines: ['y'] });
    } finally {
      process.umask(umask);
    }

    assert.equal(statSync(backupOf(d)).mode & 0o777, 0o600);
  });

  for (const [why, lines] of [
    ['the answer n', ['n']],
    ['no answer (no terminal)', []],
  ] as const) {
    test(`${why}: exit 1, settings not changed, nothing created`, async (t) => {
      const d = testPlatform(t);
      writeFileSync(settingsFile(d.places), '{"model":"opus"}');

      const r = await run(d.platform, ['install'], { lines });

      assert.equal(r.code, 1);
      assert.ok(r.stderr.endsWith('\n\n> Add them? [y/N] \nsettings not changed\n'), r.stderr);
      assert.equal(r.stdout, '');
      assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":"opus"}');
      assert.deepEqual(backups(d.places), []);
      nothingCreated(d);
      assert.equal(exists(d.places.binLink), false);
    });
  }

  test('on a terminal: the answer typed ends the line itself; end of input closes it', async (t) => {
    for (const [lines, end] of [
      [['n'], '> Add them? [y/N] settings not changed\n'],
      [[], '> Add them? [y/N] \nsettings not changed\n'],
    ] as const) {
      const d = testPlatform(t);
      const r = await run(d.platform, ['install'], { lines, stdinTTY: true });
      assert.equal(r.code, 1);
      assert.ok(r.stderr.endsWith(end), r.stderr);
    }
  });

  test('"yes" and " Y " count as yes', async (t) => {
    for (const answer of ['yes', ' Y ']) {
      const d = testPlatform(t);
      const r = await run(d.platform, ['install'], { lines: [answer] });
      assert.equal(r.code, 0, `${answer}: ${r.stderr}`);
      assert.ok(existsSync(settingsFile(d.places)));
    }
  });

  test('installing twice changes nothing the second time and asks nothing about hooks', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    await run(d.platform, ['install'], { lines: ['y'] });
    const settingsBefore = statSync(settingsFile(d.places));
    const textBefore = readFileSync(settingsFile(d.places), 'utf8');
    const hashBefore = kv(d, 'settings_hash');
    const links = [d.places.hookPath, d.places.binLink, d.places.nodeLink];
    const linksBefore = links.map((link) => lstatSync(link).ino);

    const r = await run(d.platform, ['install']);

    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.prompts.some((prompt) => prompt.startsWith('> Add them?')));
    assert.ok(
      r.stdout.startsWith(`Hooks\n  hook entries already present in ${settingsFile(d.places)}\n`),
      r.stdout,
    );
    assert.deepEqual(installStdout(r.stdout).summary, ['nothing was changed']);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), textBefore);
    assert.equal(statSync(settingsFile(d.places)).ino, settingsBefore.ino);
    assert.equal(statSync(settingsFile(d.places)).mtimeMs, settingsBefore.mtimeMs);
    assert.equal(readFileSync(backupOf(d), 'utf8'), '{"model":"opus"}');
    assert.deepEqual(backups(d.places), [backupOf(d)], 'no second backup');
    assert.equal(kv(d, 'settings_hash'), hashBefore);
    assert.equal(kv(d, 'settings_backup'), backupOf(d));
    assert.deepEqual(
      links.map((link) => lstatSync(link).ino),
      linksBefore,
    );
  });

  test('hook entries that belong to something else survive install', async (t) => {
    const d = testPlatform(t);
    const foreignStart = { hooks: [{ type: 'command', command: '/opt/other/hook start' }] };
    const foreignTool = {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: 'echo checked', timeout: 3 }],
    };
    writeFileSync(
      settingsFile(d.places),
      JSON.stringify({ hooks: { SessionStart: [foreignStart], PreToolUse: [foreignTool] } }),
    );

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    const settings = JSON.parse(readFileSync(settingsFile(d.places), 'utf8')) as {
      hooks: Record<string, unknown>;
    };
    assert.deepEqual(settings.hooks, {
      SessionStart: [foreignStart, hookEntry(d.places.hookPath, 'SessionStart')],
      PreToolUse: [foreignTool],
      SessionEnd: [hookEntry(d.places.hookPath, 'SessionEnd')],
    });
  });

  test('a settings file that is a symbolic link stays one; the file it points to gets the entries', async (t) => {
    const d = testPlatform(t);
    const dotfiles = join(d.sandbox.root, 'dotfiles');
    mkdirSync(dotfiles);
    const real = join(dotfiles, 'claude-settings.json');
    writeFileSync(real, '{"model":"opus"}');
    symlinkSync(real, settingsFile(d.places));

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readlinkSync(settingsFile(d.places)), real);
    assert.deepEqual(JSON.parse(readFileSync(real, 'utf8')), {
      model: 'opus',
      hooks: ourHooks(d),
    });
  });

  test('a settings file that is not JSON: exit 1, nothing written to it, nothing created', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.match(r.stderr, /settings\.json is not valid JSON/);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":');
    assert.deepEqual(backups(d.places), []);
    nothingCreated(d);
  });

  test('a Claude Code directory that does not exist is not created: exit 1 naming it, nothing created', async (t) => {
    const d = testPlatform(t, { env: (s) => ({ CLAUDE_CONFIG_DIR: join(s.root, 'no-claude') }) });

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.match(r.stderr, /no-claude/);
    assert.equal(existsSync(join(d.sandbox.root, 'no-claude')), false);
    nothingCreated(d);
    assert.equal(exists(d.places.binLink), false);
  });

  test('a file that is not a symbolic link where a link goes is left alone: exit 1, nothing created', async (t) => {
    const d = testPlatform(t);
    mkdirSync(join(d.sandbox.home, '.local', 'bin'), { recursive: true });
    writeFileSync(d.places.binLink, '#!/bin/sh\necho mine\n');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.match(r.stderr, /not a symbolic link/);
    assert.equal(readFileSync(d.places.binLink, 'utf8'), '#!/bin/sh\necho mine\n');
    assert.equal(existsSync(settingsFile(d.places)), false);
    nothingCreated(d);
  });

  test('a settings path that is a symbolic link to nothing is refused, naming the link and its target', async (t) => {
    const d = testPlatform(t);
    const target = join(d.sandbox.root, 'dotfiles', 'claude-settings.json');
    symlinkSync(target, settingsFile(d.places));

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes(settingsFile(d.places)), r.stderr);
    assert.ok(r.stderr.includes(target), r.stderr);
    assert.equal(readlinkSync(settingsFile(d.places)), target);
    assert.deepEqual(r.prompts, []);
    nothingCreated(d);
  });

  test('a settings file changed while the question was open: exit 1, the change kept, nothing written or created', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    const captured = capture({ lines: ['y'] });
    const io = {
      ...captured.io,
      readLine: (prompt: string) => {
        // The user saves the file (or another session's /model does) before answering.
        writeFileSync(settingsFile(d.places), '{"model":"sonnet","theme":"dark"}');
        return captured.io.readLine(prompt);
      },
    };

    const code = await main(['install'], { io, platform: d.platform });

    assert.equal(code, 1);
    assert.match(captured.stderr(), /settings\.json changed while the question was open/);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":"sonnet","theme":"dark"}');
    assert.deepEqual(backups(d.places), []);
    nothingCreated(d);
  });

  test('a settings file changed after the answer, before the write: still never written over', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    const real = d.platform.files;
    const files: Files = {
      ...real,
      symlink(target: string, path: string): void {
        // Saved by someone else while install makes its links, after the user said yes.
        writeFileSync(settingsFile(d.places), '{"model":"sonnet"}');
        real.symlink(target, path);
      },
    };

    const r = await run({ ...d.platform, files }, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.match(r.stderr, /changed while the question was open/);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":"sonnet"}');
    assert.deepEqual(backups(d.places), []);
  });

  test('a file that appears at a link path while the question is open is not replaced', async (t) => {
    const d = testPlatform(t);
    const captured = capture({ lines: ['y'] });
    const io = {
      ...captured.io,
      readLine: (prompt: string) => {
        mkdirSync(join(d.sandbox.home, '.local', 'bin'), { recursive: true });
        writeFileSync(d.places.binLink, 'mine');
        return captured.io.readLine(prompt);
      },
    };

    const code = await main(['install'], { io, platform: d.platform });

    assert.equal(code, 1);
    assert.match(captured.stderr(), /not a symbolic link/);
    assert.equal(readFileSync(d.places.binLink, 'utf8'), 'mine');
    assert.equal(existsSync(settingsFile(d.places)), false);
  });

  test('a settings file that cannot be written: a plain error naming it, and no backup left behind', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    const real = d.platform.files;
    const files: Files = {
      ...real,
      writeText(path: string, text: string, mode?: number): void {
        if (path === settingsFile(d.places)) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        real.writeText(path, text, mode);
      },
    };

    for (const attempt of [1, 2]) {
      const r = await run({ ...d.platform, files }, ['install'], { lines: ['y'] });
      assert.equal(r.code, 1, `attempt ${attempt}`);
      assert.match(r.stderr, /cannot write .*settings\.json \(EACCES\); it was not changed/);
      assert.doesNotMatch(r.stderr, /internal error/);
    }
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":"opus"}');
    assert.deepEqual(backups(d.places), []);
    withStore(d.places, (store) => assert.equal(store.getKv('settings_hash'), null));
  });

  test('a link that cannot be made: a plain error naming it', async (t) => {
    const d = testPlatform(t);
    const real = d.platform.files;
    const files: Files = {
      ...real,
      symlink(target: string, path: string): void {
        if (path === d.places.binLink) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        real.symlink(target, path);
      },
    };

    const r = await run({ ...d.platform, files }, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.match(r.stderr, /cannot create the link .*\.local\/bin\/skydeck \(EACCES\)/);
    assert.doesNotMatch(r.stderr, /internal error/);
    assert.equal(existsSync(settingsFile(d.places)), false);
  });

  test('a symbolic link from an earlier checkout is pointed at this one', async (t) => {
    const d = testPlatform(t);
    mkdirSync(join(d.sandbox.home, '.local', 'bin'), { recursive: true });
    symlinkSync('/old/checkout/bin/skydeck', d.places.binLink);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readlinkSync(d.places.binLink), join(d.platform.appRoot, 'bin', 'skydeck'));
  });

  test('older backups are left byte-identical; a new one, named for now, holds the current file', async (t) => {
    const d = testPlatform(t);
    const older = `${settingsFile(d.places)}.skydeck-backup-20250101T000000Z`;
    writeFileSync(older, '{"model":"haiku"}');
    writeFileSync(settingsFile(d.places), '{"model":"opus","theme":"dark"}');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(older, 'utf8'), '{"model":"haiku"}');
    assert.equal(readFileSync(backupOf(d), 'utf8'), '{"model":"opus","theme":"dark"}');
    assert.deepEqual(backups(d.places), [older, backupOf(d)]);
    assert.equal(kv(d, 'settings_backup'), backupOf(d));
    assert.equal(kv(d, 'settings_hash'), sha256(readFileSync(settingsFile(d.places), 'utf8')));
  });

  test('a backup name that is taken gets -2, then -3; the files there are not touched', async (t) => {
    const d = testPlatform(t);
    writeFileSync(backupOf(d), 'first');
    writeFileSync(`${backupOf(d)}-2`, 'second');
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(backupOf(d), 'utf8'), 'first');
    assert.equal(readFileSync(`${backupOf(d)}-2`, 'utf8'), 'second');
    assert.equal(readFileSync(`${backupOf(d)}-3`, 'utf8'), '{"model":"opus"}');
    assert.equal(kv(d, 'settings_backup'), `${backupOf(d)}-3`);
  });

  test('an install that changes the file again writes another backup and records it', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    await run(d.platform, ['install'], { lines: ['y'] });
    // The user takes skydeck's entries out by hand and changes a setting; an hour later, install.
    writeFileSync(settingsFile(d.places), '{"model":"sonnet"}');
    d.clock.setNs(T0 + 3600n * SEC);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    const later = `${settingsFile(d.places)}.skydeck-backup-20261112T100000Z`;
    assert.deepEqual(backups(d.places), [backupOf(d), later]);
    assert.equal(readFileSync(backupOf(d), 'utf8'), '{"model":"opus"}');
    assert.equal(readFileSync(later, 'utf8'), '{"model":"sonnet"}');
    assert.equal(kv(d, 'settings_backup'), later);
    assert.equal(kv(d, 'settings_hash'), sha256(readFileSync(settingsFile(d.places), 'utf8')));
  });

  test('a spool file written before install is ingested by it', async (t) => {
    const d = testPlatform(t);
    mkdirSync(d.places.spoolDir, { recursive: true });
    const fields = {
      event: 'SessionStart' as const,
      timeNs: T0 - 20n * SEC,
      pid: 4242,
      input: hookInput('SessionStart', S1, { source: 'startup' }),
    };
    writeFileSync(join(d.places.spoolDir, spoolName(fields, 1)), spoolText(fields));

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(
      withStore(d.places, (store) => store.events().map((event) => event.sessionId)),
      [S1],
    );
  });
});

describe('install: the rewrite of the whole file is announced', () => {
  const inSkydeckFormat = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  const announced = (backup: string, lost = ''): string =>
    `the rest of the file will be rewritten in skydeck's formatting${lost}; ` +
    `the file as it is now is kept in ${backup}`;

  test('a file in other formatting: one extra line, between the entries and the question, names the backup', async (t) => {
    const d = testPlatform(t);
    const text = `${JSON.stringify({ model: 'opus' }, null, 4)}\n`;
    writeFileSync(settingsFile(d.places), text);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    // Inside the section, after the entries: a blank line, the line, a blank line, the question.
    assert.ok(
      r.stderr.includes(`${entryLines(d)}\n  ${announced(backupOf(d))}\n\n> Add them? [y/N] \n`),
      r.stderr,
    );
    // What the line promised is what happened.
    assert.equal(readFileSync(backupOf(d), 'utf8'), text);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(d.places), 'utf8')), {
      model: 'opus',
      hooks: ourHooks(d),
    });
  });

  test("a file already in skydeck's formatting: no extra line", async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), inSkydeckFormat({ model: 'opus' }));

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /rewritten/);
  });

  test('no settings file: no extra line and no backup to name', async (t) => {
    const d = testPlatform(t);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /rewritten/);
  });

  test('an integer a double cannot hold is named; install still goes ahead and the answer decides', async (t) => {
    const d = testPlatform(t);
    const text = '{\n  "env": { "BIG_ID": 12345678901234567890 }\n}\n';
    writeFileSync(settingsFile(d.places), text);

    const no = await run(d.platform, ['install'], { lines: ['n'] });

    assert.equal(no.code, 1);
    assert.ok(
      no.stderr.includes(`${announced(backupOf(d), ' and env.BIG_ID would lose digits')}\n`),
      no.stderr,
    );
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), text);
    nothingCreated(d);

    const yes = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(yes.code, 0, yes.stderr);
    assert.equal(readFileSync(backupOf(d), 'utf8'), text, 'the digits are in the backup');
    assert.match(readFileSync(settingsFile(d.places), 'utf8'), /"BIG_ID": 12345678901234567000/);
  });

  test('a key with a character a terminal acts on is shown escaped', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"a\\u001b[2Jb": 12345678901234567890}');

    const r = await run(d.platform, ['install'], { lines: ['n'] });

    assert.ok(r.stderr.includes('would lose digits'), r.stderr);
    assert.ok(!r.stderr.includes('\u001b'), 'no raw escape character reaches the terminal');
  });

  test('a backup name that is taken: the line names the one that will be used', async (t) => {
    const d = testPlatform(t);
    writeFileSync(backupOf(d), 'first');
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stderr.includes(announced(`${backupOf(d)}-2`)), r.stderr);
    assert.equal(readFileSync(`${backupOf(d)}-2`, 'utf8'), '{"model":"opus"}');
  });

  test('the backup is named for the moment of the question, even when the answer takes a minute', async (t) => {
    const d = testPlatform(t);
    writeFileSync(settingsFile(d.places), '{"model":"opus"}');
    // Every look at the clock is a minute later than the one before.
    let now = T0;
    const clock = { ...d.clock, nowNs: () => (now += 60n * SEC) };

    const r = await run({ ...d.platform, clock }, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    const [made] = backups(d.places);
    assert.ok(made !== undefined && backups(d.places).length === 1, String(backups(d.places)));
    assert.ok(r.stderr.includes(announced(made)), r.stderr);
  });
});

describe('install: the first-run offer', () => {
  const OLD = T0 - 10n * NS_PER_DAY;
  const RECENT = T0 - 2n * NS_PER_DAY;

  const doneOf = (d: TestPlatform): Record<string, bigint | null> =>
    withStore(d.places, (store) =>
      Object.fromEntries(store.allMeta().map((meta) => [meta.sessionId, meta.doneAtNs])),
    );

  test('two sessions older than seven days, one younger, answer y: the two are done', async (t) => {
    const d = testPlatform(t);
    transcript(d.places, S1, OLD);
    transcript(d.places, S2, OLD);
    transcript(d.places, S3, RECENT);

    const r = await run(d.platform, ['install'], { lines: ['y', 'y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.prompts, [
      '> Add them? [y/N] ',
      '> Mark 2 sessions older than 7 days as done? [y/N] ',
    ]);
    assert.deepEqual(doneOf(d), { [S1]: T0, [S2]: T0 });
    assert.equal(kv(d, 'first_run_offered'), '1');

    const again = await run(d.platform, ['install']);
    assert.equal(again.code, 0, again.stderr);
    assert.deepEqual(again.prompts, []);
  });

  test('answer n: nothing is done, and the offer is not made again', async (t) => {
    const d = testPlatform(t);
    transcript(d.places, S1, OLD);

    const r = await run(d.platform, ['install'], { lines: ['y', 'n'] });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.prompts, [
      '> Add them? [y/N] ',
      '> Mark 1 session older than 7 days as done? [y/N] ',
    ]);
    assert.deepEqual(doneOf(d), {});
    assert.equal(kv(d, 'first_run_offered'), '1');
    assert.deepEqual((await run(d.platform, ['install'])).prompts, []);
  });

  test('no old sessions: no question, and the flag is still set', async (t) => {
    const d = testPlatform(t);
    transcript(d.places, S1, RECENT);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.prompts, ['> Add them? [y/N] ']);
    assert.equal(kv(d, 'first_run_offered'), '1');
  });

  test('a running session and one that is not listed are not offered', async (t) => {
    const d = testPlatform(t);
    // S1: an old start by a process that is still alive (running), its transcript old too.
    mkdirSync(d.places.spoolDir, { recursive: true });
    const fields = {
      event: 'SessionStart' as const,
      timeNs: OLD,
      pid: 4242,
      input: hookInput('SessionStart', S1, { source: 'startup' }),
    };
    writeFileSync(join(d.places.spoolDir, spoolName(fields, 1)), spoolText(fields));
    d.proc.setProcess(4242, { stat: statLine(4242, 51234567), cmdline: ['claude'] });
    transcript(d.places, S1, OLD);
    // S2: an old transcript of another entry point (never listed).
    transcript(d.places, S2, OLD, 'sdk-cli');
    // S3: the one that counts.
    transcript(d.places, S3, OLD);

    const r = await run(d.platform, ['install'], { lines: ['y', 'y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.prompts.includes('> Mark 1 session older than 7 days as done? [y/N] '));
    assert.deepEqual(doneOf(d), { [S3]: T0 });
  });

  test('a parked session (F44) is neither counted nor marked, and stays parked', async (t) => {
    const d = testPlatform(t);
    transcript(d.places, S1, OLD);
    transcript(d.places, S2, OLD);
    // A database used before: S1 parked after its last input.
    mkdirSync(d.places.dataDir, { recursive: true, mode: 0o700 });
    withStore(d.places, (store) => store.updateMeta(S1, { parkedAtNs: OLD + SEC }, OLD + SEC));

    const r = await run(d.platform, ['install'], { lines: ['y', 'y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.prompts.includes('> Mark 1 session older than 7 days as done? [y/N] '), r.stderr);
    assert.deepEqual(doneOf(d), { [S1]: null, [S2]: T0 });
    assert.equal(
      withStore(d.places, (store) => store.meta(S1)?.parkedAtNs),
      OLD + SEC,
    );
  });

  test('a session whose parking (F44) an earlier prompt ended is counted and marked done', async (t) => {
    const d = testPlatform(t);
    transcript(d.places, S1, OLD); // its last input, after the parking
    transcript(d.places, S2, OLD);
    mkdirSync(d.places.dataDir, { recursive: true, mode: 0o700 });
    withStore(d.places, (store) => store.updateMeta(S1, { parkedAtNs: OLD - SEC }, OLD - SEC));

    const r = await run(d.platform, ['install'], { lines: ['y', 'y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.prompts.includes('> Mark 2 sessions older than 7 days as done? [y/N] '), r.stderr);
    assert.deepEqual(doneOf(d), { [S1]: T0, [S2]: T0 });
    assert.equal(
      withStore(d.places, (store) => store.meta(S1)?.parkedAtNs),
      null,
      'marking done clears the stored time',
    );
  });

  test('the age comes from firstRunDoneAfterDays', async (t) => {
    const d = testPlatform(t);
    mkdirSync(d.places.configDir, { recursive: true });
    writeFileSync(d.places.configPath, '{"firstRunDoneAfterDays":1}');
    transcript(d.places, S1, RECENT);

    const r = await run(d.platform, ['install'], { lines: ['y', 'y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.prompts.includes('> Mark 1 session older than 1 day as done? [y/N] '));
  });
});

describe('install: python3 for the window (S2 16.1)', () => {
  const LINE = 'the window (skydeck window) needs python3 3.9 or newer; the commands do not';

  /** install with `python3 --version` answered by `answer`; every other program as testPlatform's runner. */
  async function installWith(
    t: Parameters<typeof testPlatform>[0],
    answer: Partial<RunResult>,
  ): Promise<{ d: TestPlatform; r: Awaited<ReturnType<typeof run>>; runner: FakeRunner }> {
    const d = testPlatform(t);
    const runner = fakeRunner((call) => runResult(call.command === 'python3' ? answer : {}));
    const r = await run({ ...d.platform, runner }, ['install'], { lines: ['y'] });
    return { d, r, runner };
  }

  const linesOf = (text: string): string[] => text.split('\n').filter((line) => line !== '');

  test('python3 not found: the info line, and install succeeds', async (t) => {
    const { r } = await installWith(t, { code: null, notFound: true });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(linesOf(r.stdout).includes(`  ${LINE}`), r.stdout);
  });

  test('python3 3.12: no line', async (t) => {
    const { r } = await installWith(t, { stdout: 'Python 3.12.3\n' });

    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /python3/);
  });

  test('python3 3.9 is new enough', async (t) => {
    const { r } = await installWith(t, { stdout: 'Python 3.9.0\n' });

    assert.doesNotMatch(r.stdout + r.stderr, /python3/);
  });

  test('python3 older than 3.9 (3.8, or a python 2 that answers on stderr): the info line', async (t) => {
    for (const answer of [{ stdout: 'Python 3.8.10\n' }, { stderr: 'Python 2.7.18\n' }]) {
      const { r } = await installWith(t, answer);

      assert.equal(r.code, 0, r.stderr);
      assert.ok(linesOf(r.stdout).includes(`  ${LINE}`), JSON.stringify(answer) + r.stdout);
    }
  });

  test('python3 --version that fails, times out or says no version: the info line', async (t) => {
    for (const answer of [
      { code: 1, stderr: 'boom\n' },
      { code: null, timedOut: true },
      { stdout: 'something else\n' },
    ]) {
      const { r } = await installWith(t, answer);

      assert.equal(r.code, 0, r.stderr);
      assert.ok(linesOf(r.stdout).includes(`  ${LINE}`), JSON.stringify(answer) + r.stdout);
    }
  });

  test('it runs python3 --version once, in the platform environment, and starts nothing else on its account', async (t) => {
    const { d, runner } = await installWith(t, { stdout: 'Python 3.12.3\n' });

    const python = runner.calls.filter((call) => call.command === 'python3');
    assert.deepEqual(
      python.map((call) => call.args),
      [['--version']],
    );
    assert.equal(python[0]?.options?.env?.['PATH'], d.platform.env['PATH']);
    assert.ok(
      runner.calls.every((call) => call.command === 'python3'),
      JSON.stringify(runner.calls),
    );
    assert.deepEqual(d.processes.calls, []);
  });

  test('nothing else changes: the same lines, links, settings and database as with python3', async (t) => {
    const withPython = await installWith(t, { stdout: 'Python 3.12.3\n' });
    const without = await installWith(t, { code: null, notFound: true });
    const normalise = (r: { stdout: string; stderr: string }, d: TestPlatform): string[] =>
      linesOf((r.stdout + r.stderr).replaceAll(d.sandbox.root, '<root>'));

    assert.deepEqual(
      normalise(without.r, without.d).filter((line) => line !== `  ${LINE}` && line !== 'Window'),
      normalise(withPython.r, withPython.d),
    );
    for (const { d } of [withPython, without]) {
      assert.equal(readlinkSync(d.places.binLink), join(d.platform.appRoot, 'bin', 'skydeck'));
      assert.deepEqual(JSON.parse(readFileSync(settingsFile(d.places), 'utf8')), {
        hooks: ourHooks(d),
      });
    }
    const kvOf = (d: TestPlatform): unknown =>
      withStore(d.places, (store) =>
        (['settings_backup', 'first_run_offered'] as const).map((key) => store.getKv(key)),
      );
    assert.deepEqual(kvOf(without.d), kvOf(withPython.d));
    assert.equal(
      withStore(without.d.places, (store) => store.getKv('window_secret')),
      null,
    );
  });
});

describe('install: arguments', () => {
  test('--help prints the usage and exits 0', async (t) => {
    const d = testPlatform(t);
    const r = await run(d.platform, ['install', '--help']);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^skydeck install\n/);
    assert.equal(existsSync(d.places.dbPath), false);
  });

  test('an argument is a usage error: exit 2, nothing created', async (t) => {
    const d = testPlatform(t);
    const r = await run(d.platform, ['install', 'now']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /skydeck install/);
    assert.equal(existsSync(d.places.dbPath), false);
  });

  test('name and summary are those of the plan', () => {
    assert.equal(command.name, 'install');
    assert.equal(command.summary, 'Install the hooks and links');
  });
});

describe('install: python3 that cannot be started (review 2)', () => {
  test('a python3 the system refuses to start (EACCES): install succeeds with the info line', async (t) => {
    const d = testPlatform(t);
    const runner = fakeRunner((call) => {
      if (call.command === 'python3') {
        throw Object.assign(new Error('spawn python3 EACCES'), { code: 'EACCES' });
      }
      return runResult({});
    });

    const r = await run({ ...d.platform, runner }, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.match(
      r.stdout,
      /^Window\n {2}the window \(skydeck window\) needs python3 3\.9 or newer; the commands do not$/m,
    );
    assert.ok(r.stdout.endsWith(installedTail(d.platform)), r.stdout);
  });
});

describe('install: an entry of the older form (#236)', () => {
  /** The backup the replacing run, an hour after T0, writes. */
  const laterBackup = (d: TestPlatform): string =>
    `${settingsFile(d.places)}.skydeck-backup-20261112T100000Z`;

  /** An installation from before #236, and the clock an hour on. Returns the file's text. */
  async function older(d: TestPlatform, before: string | null): Promise<string> {
    const text = await olderInstallation(d, before);
    d.clock.setNs(T0 + 3600n * SEC);
    return text;
  }

  /** The two lines of the hook as it is and as it will be, the commands lined up. */
  function replacedLines(d: TestPlatform): string {
    const was = OLDER_START(d.places.hookPath);
    const will = hookCommand(d.places.hookPath, 'SessionStart');
    const width = Math.max(was.length, will.length);
    return (
      `    as it is       ${was.padEnd(width)}  timeout 5 s\n` +
      `    as it will be  ${will.padEnd(width)}  timeout 5 s\n`
    );
  }

  const WHY =
    '  With the new entry the hook can tell a session that starts in a skydeck window terminal,\n' +
    '  in one line of context, that skydeck doctor says why a command fails only there.\n';

  const KEPT =
    '  kept    the SessionStart hook entry as it is: a session in the window is not told about ' +
    'skydeck doctor (skydeck install asks again)\n';

  /** The file with the entry of `text` replaced: the same text but for the one command. */
  const withNewCommand = (d: TestPlatform, text: string): string =>
    text.replace(
      JSON.stringify(OLDER_START(d.places.hookPath)),
      JSON.stringify(hookCommand(d.places.hookPath, 'SessionStart')),
    );

  test('Replace it? and what it shows; y over a file with the recorded hash: replaced in place, the first backup stays recorded', async (t) => {
    const d = testPlatform(t);
    const text = await older(d, '{"model":"opus"}');

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.prompts[0], '> Replace it? [y/N] ');
    assert.ok(!r.prompts.some((prompt) => prompt.startsWith('> Add them?')), 'no second question');
    assert.ok(
      r.stderr.startsWith(
        'Hooks\n' +
          `  skydeck replaces its SessionStart hook entry in ${settingsFile(d.places)}\n` +
          '  (the file is backed up first):\n' +
          '\n' +
          replacedLines(d) +
          '\n' +
          WHY +
          '\n' +
          '> Replace it? [y/N] \n',
      ),
      r.stderr,
    );
    // Only the command changed, where it was: the file is the old text with the new command.
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), withNewCommand(d, text));
    assert.deepEqual(backups(d.places), [backupOf(d), laterBackup(d)]);
    assert.equal(
      readFileSync(laterBackup(d), 'utf8'),
      text,
      'the new backup holds the older entry',
    );
    assert.ok(
      r.stdout.startsWith(
        `  set     the new command of the SessionStart hook entry in ${settingsFile(d.places)}\n` +
          `  backup  ${laterBackup(d)}\n`,
      ),
      r.stdout,
    );
    assert.deepEqual(installStdout(r.stdout).summary, [
      'Changed',
      `  hook entries  ${settingsFile(d.places)}`,
      `  backup        ${laterBackup(d)}`,
    ]);
    assert.equal(kv(d, 'settings_backup'), backupOf(d), "the first install's backup");
    assert.equal(kv(d, 'settings_hash'), sha256(withNewCommand(d, text)));

    const again = await run(d.platform, ['install']);

    assert.equal(again.code, 0, again.stderr);
    assert.ok(
      again.stdout.startsWith(
        `Hooks\n  hook entries already present in ${settingsFile(d.places)}\n`,
      ),
      again.stdout,
    );
  });

  test('y over a file install created: the record stays "none"', async (t) => {
    const d = testPlatform(t);
    const text = await older(d, null);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(backups(d.places), [laterBackup(d)]);
    assert.equal(readFileSync(laterBackup(d), 'utf8'), text);
    assert.equal(kv(d, 'settings_backup'), 'none');
    assert.equal(kv(d, 'settings_hash'), sha256(withNewCommand(d, text)));
  });

  test('y over a file changed since the record: both kv keys go', async (t) => {
    const d = testPlatform(t);
    const text = await older(d, '{"model":"opus"}');
    const changed = text.replace('"opus"', '"sonnet"');
    writeFileSync(settingsFile(d.places), changed);

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), withNewCommand(d, changed));
    assert.equal(readFileSync(laterBackup(d), 'utf8'), changed);
    assert.equal(kv(d, 'settings_backup'), null);
    assert.equal(kv(d, 'settings_hash'), null);
  });

  test('y with no record at all: no key is written', async (t) => {
    const d = testPlatform(t);
    await older(d, '{"model":"opus"}');
    withStore(d.places, (store) => {
      store.deleteKv('settings_backup');
      store.deleteKv('settings_hash');
    });

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(kv(d, 'settings_backup'), null);
    assert.equal(kv(d, 'settings_hash'), null);
  });

  for (const [why, lines] of [
    ['n', ['n']],
    ['no input', []],
  ] as const) {
    test(`${why}: the file byte for byte, no backup, the kept line, and install goes on with exit 0`, async (t) => {
      const d = testPlatform(t);
      const text = await older(d, '{"model":"opus"}');
      const recorded = [kv(d, 'settings_backup'), kv(d, 'settings_hash')];

      const r = await run(d.platform, ['install'], { lines });

      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.prompts[0], '> Replace it? [y/N] ');
      assert.equal(readFileSync(settingsFile(d.places), 'utf8'), text);
      assert.deepEqual(backups(d.places), [backupOf(d)]);
      assert.ok(r.stdout.startsWith(KEPT), r.stdout);
      assert.doesNotMatch(r.stderr, /settings not changed/);
      assert.deepEqual(installStdout(r.stdout).summary, ['nothing was changed']);
      assert.ok(r.stdout.endsWith(installedTail(d.platform)), r.stdout);
      assert.deepEqual([kv(d, 'settings_backup'), kv(d, 'settings_hash')], recorded);
    });
  }

  test('a missing SessionEnd beside it: one question, Add them?, over both parts', async (t) => {
    const d = testPlatform(t);
    // An older installation whose SessionEnd entry the user took out.
    const installed = JSON.parse(await older(d, '{"model":"opus"}')) as {
      hooks: Record<string, unknown>;
    };
    delete installed.hooks['SessionEnd'];
    const text = `${JSON.stringify(installed, null, 2)}\n`;
    writeFileSync(settingsFile(d.places), text);
    const end = hookCommand(d.places.hookPath, 'SessionEnd');

    const no = await run(d.platform, ['install'], { lines: ['n'] });

    assert.equal(no.code, 1);
    assert.deepEqual(no.prompts, ['> Add them? [y/N] ']);
    assert.ok(
      no.stderr.startsWith(
        'Hooks\n' +
          `  skydeck adds these hook entries to ${settingsFile(d.places)}\n` +
          '  (the file is backed up first):\n' +
          '\n' +
          `    SessionEnd  ${end}  timeout 5 s\n` +
          '\n' +
          '  and replaces its SessionStart hook entry there:\n' +
          '\n' +
          replacedLines(d) +
          '\n' +
          WHY +
          '\n' +
          '> Add them? [y/N] \n' +
          'settings not changed\n',
      ),
      no.stderr,
    );
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), text);
    assert.deepEqual(backups(d.places), [backupOf(d)]);

    const yes = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(yes.code, 0, yes.stderr);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(d.places), 'utf8')), {
      model: 'opus',
      hooks: ourHooks(d),
    });
    assert.ok(
      yes.stdout.includes(
        `  added   the hook entries to ${settingsFile(d.places)}\n` +
          `  set     the new command of the SessionStart hook entry in ${settingsFile(d.places)}\n` +
          `  backup  ${laterBackup(d)}\n`,
      ),
      yes.stdout,
    );
    // The hash cannot fit (an entry was taken out since the record): the record goes.
    assert.equal(kv(d, 'settings_backup'), null);
    assert.equal(kv(d, 'settings_hash'), null);
  });

  test('the file changed while Replace it? was open: exit 1, the change kept, nothing written or re-pointed', async (t) => {
    const d = testPlatform(t);
    await older(d, '{"model":"opus"}');
    // A link install would point anew, so that a run that got past the question would show.
    const elsewhere = join(d.sandbox.root, 'other-checkout', 'bin', 'skydeck');
    unlinkSync(d.places.binLink);
    symlinkSync(elsewhere, d.places.binLink);
    const recorded = [kv(d, 'settings_backup'), kv(d, 'settings_hash')];
    const captured = capture({ lines: ['y'] });
    const io = {
      ...captured.io,
      readLine: (prompt: string) => {
        writeFileSync(settingsFile(d.places), '{"model":"sonnet"}');
        return captured.io.readLine(prompt);
      },
    };

    const code = await main(['install'], { io, platform: d.platform });

    assert.equal(code, 1);
    assert.match(captured.stderr(), /settings\.json changed while the question was open/);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), '{"model":"sonnet"}');
    assert.deepEqual(backups(d.places), [backupOf(d)]);
    assert.equal(readlinkSync(d.places.binLink), elsewhere);
    assert.equal(captured.stdout(), '');
    assert.deepEqual([kv(d, 'settings_backup'), kv(d, 'settings_hash')], recorded);
  });

  test('a write that fails after the yes to Replace it?: a plain error, the new backup removed, file and record as before', async (t) => {
    const d = testPlatform(t);
    const text = await older(d, '{"model":"opus"}');
    const recorded = [kv(d, 'settings_backup'), kv(d, 'settings_hash')];
    const real = d.platform.files;
    const files: Files = {
      ...real,
      writeText(path: string, content: string, mode?: number): void {
        if (path === settingsFile(d.places)) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        real.writeText(path, content, mode);
      },
    };

    const r = await run({ ...d.platform, files }, ['install'], { lines: ['y'] });

    assert.equal(r.code, 1);
    assert.equal(r.prompts[0], '> Replace it? [y/N] ');
    assert.match(r.stderr, /cannot write .*settings\.json \(EACCES\); it was not changed/);
    assert.doesNotMatch(r.stderr, /internal error/);
    assert.equal(readFileSync(settingsFile(d.places), 'utf8'), text);
    assert.deepEqual(backups(d.places), [backupOf(d)], 'the backup of this run is gone');
    assert.deepEqual([kv(d, 'settings_backup'), kv(d, 'settings_hash')], recorded);
  });

  test('an older entry in a file in other formatting: the rewrite line after the reason', async (t) => {
    const d = testPlatform(t);
    const text = `${JSON.stringify(JSON.parse(await older(d, '{"model":"opus"}')), null, 4)}\n`;
    writeFileSync(settingsFile(d.places), text);

    const r = await run(d.platform, ['install'], { lines: ['n'] });

    assert.equal(r.code, 0, r.stderr);
    assert.ok(
      r.stderr.includes(
        `${replacedLines(d)}\n${WHY}\n` +
          "  the rest of the file will be rewritten in skydeck's formatting; " +
          `the file as it is now is kept in ${laterBackup(d)}\n\n> Replace it? [y/N] \n`,
      ),
      r.stderr,
    );
  });

  test('an older hook with a key of its own: shown as JSON, as it is and as it will be, the key kept', async (t) => {
    const d = testPlatform(t);
    const hook = {
      type: 'command',
      command: OLDER_START(d.places.hookPath),
      timeout: 5,
      async: true,
    };
    const end = hookEntry(d.places.hookPath, 'SessionEnd');
    writeFileSync(
      settingsFile(d.places),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }], SessionEnd: [end] } }),
    );

    const r = await run(d.platform, ['install'], { lines: ['y'] });

    assert.equal(r.code, 0, r.stderr);
    const after = { ...hook, command: hookCommand(d.places.hookPath, 'SessionStart') };
    const json = (value: unknown): string =>
      JSON.stringify(value, null, 2).replaceAll('\n', '\n      ');
    assert.ok(
      r.stderr.includes(
        `    as it is\n      ${json(hook)}\n    as it will be\n      ${json(after)}\n`,
      ),
      r.stderr,
    );
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(d.places), 'utf8')), {
      hooks: { SessionStart: [{ hooks: [after] }], SessionEnd: [end] },
    });
  });
});
