// Issue #205 (S2 7.2, 4.2): the window's light or dark in `<stateDir>/theme`: the word of a
// background colour, and the file written whole when it does not hold that word, looked at with
// each report.
import assert from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Files } from '../../src/platform/types.ts';
import { createThemeFile, themeWordOf } from '../../src/window/theme-file.ts';
import { testPlatform } from '../helpers/platform.ts';

type Call =
  | { kind: 'createTempBeside'; path: string; text: string; mode: number }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'remove'; path: string };

interface Place {
  dir: string;
  path: string;
  files: Files;
  /** Every write-side call made through `files`, in order. */
  calls: Call[];
  /** Every look at the theme file: `lstat` and `readText`, in order. */
  looks: string[];
  lines: string[];
  /** `at`: while set, `createTempBeside` (or `rename`) throws an EROFS error; `remove`: while
   *  true, removing throws too. */
  fail: { at: 'temp' | 'rename' | null; remove: boolean; look: 'lstat' | 'read' | null };
  /** While true, the path looks like a named pipe (`lstat` says `other`, of `light\n`'s size). */
  pipe: { on: boolean };
}

/**
 * A state folder in the sandbox, its real files recorded. `readText` of anything that is not a
 * regular file throws, as a stand-in for a named pipe's read that never returns: a test fails
 * where the code would hang.
 */
function place(t: TestContext): Place {
  const tp = testPlatform(t);
  const dir = tp.places.stateDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const real = tp.platform.files;
  const path = join(dir, 'theme');
  const calls: Call[] = [];
  const looks: string[] = [];
  const fail: Place['fail'] = { at: null, remove: false, look: null };
  const pipe = { on: false };
  const erofs = (): Error => Object.assign(new Error('read-only file system'), { code: 'EROFS' });
  const eacces = (): Error => Object.assign(new Error('permission denied'), { code: 'EACCES' });
  const files: Files = {
    ...real,
    lstat(at) {
      if (at === path) looks.push('lstat');
      if (at === path && fail.look === 'lstat') throw eacces();
      if (at === path && pipe.on) {
        // The size of the word it is tested with, so that only the kind tells it from the file.
        return { size: 'light\n'.length, mtimeNs: 0n, kind: 'other', mode: 0o600, uid: 0, ino: 1n };
      }
      return real.lstat(at);
    },
    readText(at) {
      if (at === path) looks.push('readText');
      if (at === path && fail.look === 'read') throw eacces();
      if (at === path && (pipe.on || real.lstat(at)?.kind !== 'file')) {
        throw new Error(`readText of ${at}, which is no regular file: it could block`);
      }
      return real.readText(at);
    },
    createTempBeside(at, text, mode) {
      calls.push({ kind: 'createTempBeside', path: at, text, mode });
      if (fail.at === 'temp') throw erofs();
      return real.createTempBeside(at, text, mode);
    },
    rename(from, to) {
      calls.push({ kind: 'rename', from, to });
      if (fail.at === 'rename') throw erofs();
      real.rename(from, to);
      if (to === path) pipe.on = false; // the pipe was replaced
    },
    remove(at) {
      calls.push({ kind: 'remove', path: at });
      if (fail.remove) throw erofs();
      real.remove(at);
    },
  };
  return { dir, path, files, calls, looks, lines: [], fail, pipe };
}

function themeFileOf(p: Place): ReturnType<typeof createThemeFile> {
  return createThemeFile({ files: p.files, path: p.path, log: (line) => p.lines.push(line) });
}

const LIGHT = { fg: '#24292f', bg: '#fbfbf9' };
const DARK = { fg: '#d6d9de', bg: '#121417' };

describe('the word of a background colour', () => {
  test('dark below a perceived brightness of 128, light from 128 on', () => {
    // 299 R + 587 G + 114 B: 127 999, 128 000 and 128 001 thousandths.
    assert.equal(themeWordOf('#00ade8'), 'dark');
    assert.equal(themeWordOf('#808080'), 'light');
    assert.equal(themeWordOf('#02cd3e'), 'light');
    assert.equal(themeWordOf('#7f7f7f'), 'dark');
    assert.equal(themeWordOf('#000000'), 'dark');
    assert.equal(themeWordOf('#ffffff'), 'light');
  });

  test('upper case is the same colour', () => {
    assert.equal(themeWordOf('#FBFBF9'), 'light');
    assert.equal(themeWordOf('#1D1929'), 'dark');
  });

  // The terminals' backgrounds of the built-in colour themes as this is written (web/style.css;
  // the server cannot name them without reading the page's files).
  for (const bg of ['#fbfbf9', '#f6f2fd', '#faf7f1']) {
    test(`a light theme's background ${bg} is light`, () => {
      assert.equal(themeWordOf(bg), 'light');
    });
  }
  for (const bg of ['#121417', '#1d1929', '#23262e', '#24211c']) {
    test(`a dark theme's background ${bg} is dark`, () => {
      assert.equal(themeWordOf(bg), 'dark');
    });
  }

  test('a colour that is not exactly #rrggbb has no word', () => {
    for (const bg of [
      '',
      '#fff',
      '#ffffffff',
      'ffffff',
      ' #ffffff',
      '#ffffff ',
      '#fffffg',
      'rgb(255, 255, 255)',
      'white',
      '#ffffff\n',
    ]) {
      assert.equal(themeWordOf(bg), null, JSON.stringify(bg));
    }
  });
});

describe('the theme file', () => {
  test('the first word is written whole: a temporary beside it with mode 600, then a rename over it', (t) => {
    const p = place(t);
    themeFileOf(p).report(DARK);

    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    assert.equal(statSync(p.path).mode & 0o777, 0o600);
    assert.equal(p.calls.length, 2);
    const [temp, rename] = p.calls;
    assert.deepEqual(temp, { kind: 'createTempBeside', path: p.path, text: 'dark\n', mode: 0o600 });
    assert.ok(rename?.kind === 'rename');
    assert.equal(rename.to, p.path);
    assert.equal(join(rename.from, '..'), p.dir, 'the temporary is in the same folder');
    assert.deepEqual(readdirSync(p.dir), ['theme'], 'nothing else is left');
    assert.deepEqual(p.lines, []);
  });

  test('making it looks at nothing; a report of the word the file holds writes nothing; another word is written', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    assert.deepEqual(p.looks, [], 'nothing read at the start');
    file.report(LIGHT);
    file.report(LIGHT);
    file.report({ fg: '#000000', bg: '#f6f2fd' }); // other colours, the same word
    assert.equal(p.calls.length, 2);
    assert.equal(readFileSync(p.path, 'utf8'), 'light\n');

    file.report(DARK);
    assert.equal(p.calls.length, 4);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    file.report(DARK);
    assert.equal(p.calls.length, 4);
  });

  test('a colour that is not #rrggbb leaves the file as it is, and is not looked at', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    file.report({ fg: '#ffffff', bg: 'rgb(0, 0, 0)' });
    assert.deepEqual(p.calls, []);
    assert.deepEqual(p.looks, []);
    assert.deepEqual(readdirSync(p.dir), [], 'no file before a usable colour');

    file.report(LIGHT);
    const looks = p.looks.length;
    file.report({ fg: '#ffffff', bg: '#000' });
    assert.equal(p.calls.length, 2);
    assert.equal(p.looks.length, looks);
    assert.equal(readFileSync(p.path, 'utf8'), 'light\n');
  });

  for (const word of ['light', 'dark'] as const) {
    test(`a file that holds ${word}\\n before: the same word writes nothing, the other is written`, (t) => {
      const p = place(t);
      writeFileSync(p.path, `${word}\n`);
      const file = themeFileOf(p);
      file.report(word === 'light' ? LIGHT : DARK);
      assert.deepEqual(p.calls, []);
      file.report(word === 'light' ? DARK : LIGHT);
      assert.equal(p.calls.length, 2);
      assert.equal(readFileSync(p.path, 'utf8'), word === 'light' ? 'dark\n' : 'light\n');
    });
  }

  for (const text of ['dark', 'dark \n', 'Dark\n', 'dark\ndark\n', '']) {
    test(`a file that holds ${JSON.stringify(text)} has no word: a report of dark writes`, (t) => {
      const p = place(t);
      writeFileSync(p.path, text);
      themeFileOf(p).report(DARK);
      assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
      // Only a file of the word's size is read; the others are told by `lstat` alone.
      assert.deepEqual(
        p.looks,
        text.length === 'dark\n'.length ? ['lstat', 'readText'] : ['lstat'],
      );
    });
  }

  for (const look of ['lstat', 'read'] as const) {
    test(`a look that fails (${look === 'lstat' ? '`lstat`' : 'the read of a regular file of the right size'}, EACCES) throws nothing: the write is tried`, (t) => {
      const p = place(t);
      writeFileSync(p.path, look === 'read' ? 'dark\n' : 'light\n');
      p.fail.look = look;
      const file = themeFileOf(p);
      assert.doesNotThrow(() => {
        file.report(DARK);
      });
      assert.deepEqual(
        p.looks,
        look === 'lstat' ? ['lstat'] : ['lstat', 'readText'],
        'the look that failed',
      );
      assert.deepEqual(
        p.calls.map((call) => call.kind),
        ['createTempBeside', 'rename'],
      );
      assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
      assert.deepEqual(p.lines, []);
    });
  }

  test('the file is looked at with each report: another writer, a removal and a hand edit are each put right by the next report', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    file.report(DARK);
    assert.equal(p.calls.length, 2);

    // Another server on the same state folder wrote the word of its own window.
    writeFileSync(p.path, 'light\n');
    file.report(DARK);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    assert.equal(p.calls.length, 4);

    rmSync(p.path);
    file.report(DARK);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    assert.equal(p.calls.length, 6);

    writeFileSync(p.path, 'dark # mine\n');
    file.report(DARK);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    assert.equal(p.calls.length, 8);

    file.report(DARK);
    assert.equal(p.calls.length, 8, 'then the same word writes nothing again');
    assert.deepEqual(p.lines, []);
  });

  test('a symbolic link at the path is not followed: replaced by the regular file, its target as it was', (t) => {
    const p = place(t);
    const target = join(p.dir, '..', 'elsewhere');
    writeFileSync(target, 'dark\n');
    symlinkSync(target, p.path);
    themeFileOf(p).report(DARK);
    assert.deepEqual(p.looks, ['lstat'], 'no read through the link');
    assert.equal(lstatSync(p.path).isFile(), true);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    assert.equal(readFileSync(target, 'utf8'), 'dark\n');

    symlinkSync(target, `${p.path}.new`);
    renameSync(`${p.path}.new`, p.path);
    writeFileSync(target, 'light\n');
    themeFileOf(p).report(DARK);
    assert.equal(lstatSync(p.path).isFile(), true);
    assert.equal(readFileSync(target, 'utf8'), 'light\n', 'the target is not written');
  });

  test('a named pipe at the path is never read (the server would wait for ever): replaced by the regular file', (t) => {
    const p = place(t);
    p.pipe.on = true;
    themeFileOf(p).report(LIGHT);
    assert.deepEqual(p.looks, ['lstat']);
    assert.equal(readFileSync(p.path, 'utf8'), 'light\n');
    assert.deepEqual(p.lines, []);
  });

  test('a folder at the path: never read, the rename fails, one line, the temporary removed', (t) => {
    const p = place(t);
    mkdirSync(p.path);
    const file = themeFileOf(p);
    file.report(DARK);
    file.report(DARK);
    assert.deepEqual(p.looks, ['lstat', 'lstat']);
    assert.equal(p.lines.length, 1);
    assert.match(p.lines[0] ?? '', /^theme: .* was not written \(Error \(EISDIR\)\)$/);
    assert.deepEqual(readdirSync(p.dir), ['theme'], 'the temporary is removed');
  });

  for (const at of ['temp', 'rename'] as const) {
    test(`a write that fails (${at === 'temp' ? 'the temporary' : 'the rename'}) throws nothing, leaves the file, logs one line for the run of failures, and the next report tries again`, (t) => {
      const p = place(t);
      const file = themeFileOf(p);
      file.report(LIGHT);
      p.fail.at = at;

      file.report(DARK);
      file.report(LIGHT); // the word the file holds: nothing to try
      file.report(DARK);
      file.report({ fg: '#ffffff', bg: '#1d1929' });

      assert.equal(readFileSync(p.path, 'utf8'), 'light\n');
      assert.deepEqual(readdirSync(p.dir), ['theme'], 'no temporary is left');
      assert.deepEqual(p.lines, [`theme: ${p.path} was not written (Error (EROFS))`]);
      const tries = p.calls.filter((call) => call.kind === 'createTempBeside').length;
      assert.equal(tries, 1 + 3, 'each report of a word the file does not hold tried');

      p.fail.at = null;
      file.report(DARK);
      assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');

      p.fail.at = at;
      file.report(LIGHT);
      assert.equal(p.lines.length, 2, 'a failure after a write that worked is logged again');
    });
  }

  test('the rename fails and the removal of the temporary fails too: nothing thrown, one line, the next report tries again', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    p.fail.at = 'rename';
    p.fail.remove = true;
    assert.doesNotThrow(() => {
      file.report(DARK);
    });
    assert.doesNotThrow(() => {
      file.report(DARK);
    });
    assert.deepEqual(p.lines, [`theme: ${p.path} was not written (Error (EROFS))`]);
    assert.deepEqual(
      p.calls.map((call) => call.kind),
      ['createTempBeside', 'rename', 'remove', 'createTempBeside', 'rename', 'remove'],
    );

    p.fail.at = null;
    p.fail.remove = false;
    file.report(DARK);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
  });

  test('a read-only folder: nothing thrown, one line, the next report after it is writable writes', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    chmodSync(p.dir, 0o500);
    try {
      file.report(DARK);
      file.report(LIGHT);
    } finally {
      chmodSync(p.dir, 0o700);
    }
    assert.equal(p.lines.length, 1);
    assert.match(p.lines[0] ?? '', /^theme: .* was not written \(Error \(EACCES\)\)$/);

    file.report(DARK);
    assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
  });
});
