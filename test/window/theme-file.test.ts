// Issue #205 (S2 7.2, 4.2): the window's light or dark in `<stateDir>/theme`: the word of a
// background colour, and the file written whole, only when its word changes.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Files } from '../../src/platform/types.ts';
import { createThemeFile, themeWordOf } from '../../src/window/theme-file.ts';
import { testPlatform } from '../helpers/platform.ts';

type Call =
  | { kind: 'createTempBeside'; path: string; text: string; mode: number }
  | {
      kind: 'rename';
      from: string;
      to: string;
    }
  | { kind: 'remove'; path: string };

interface Place {
  dir: string;
  path: string;
  files: Files;
  /** Every write-side call made through `files`, in order. */
  calls: Call[];
  lines: string[];
  /** While set, `createTempBeside` (or `rename`) throws an EROFS error. */
  fail: { at: 'temp' | 'rename' | null };
}

/** A state folder in the sandbox, its real files recorded. */
function place(t: TestContext): Place {
  const tp = testPlatform(t);
  const dir = tp.places.stateDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const real = tp.platform.files;
  const calls: Call[] = [];
  const fail: Place['fail'] = { at: null };
  const erofs = (): Error => Object.assign(new Error('read-only file system'), { code: 'EROFS' });
  const files: Files = {
    ...real,
    createTempBeside(path, text, mode) {
      calls.push({ kind: 'createTempBeside', path, text, mode });
      if (fail.at === 'temp') throw erofs();
      return real.createTempBeside(path, text, mode);
    },
    rename(from, to) {
      calls.push({ kind: 'rename', from, to });
      if (fail.at === 'rename') throw erofs();
      real.rename(from, to);
    },
    remove(path) {
      calls.push({ kind: 'remove', path });
      real.remove(path);
    },
  };
  return { dir, path: join(dir, 'theme'), files, calls, lines: [], fail };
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

  test('a report with the word written last writes nothing; a new word is written', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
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

  test('a colour that is not #rrggbb leaves the file as it is', (t) => {
    const p = place(t);
    const file = themeFileOf(p);
    file.report({ fg: '#ffffff', bg: 'rgb(0, 0, 0)' });
    assert.deepEqual(p.calls, []);
    assert.deepEqual(readdirSync(p.dir), [], 'no file before a usable colour');

    file.report(LIGHT);
    file.report({ fg: '#ffffff', bg: '#000' });
    assert.equal(p.calls.length, 2);
    assert.equal(readFileSync(p.path, 'utf8'), 'light\n');
  });

  for (const word of ['light', 'dark'] as const) {
    test(`a file that holds ${word}\\n when it is made is the word written last: the same word writes nothing, and making it reads only`, (t) => {
      const p = place(t);
      writeFileSync(p.path, `${word}\n`);
      const file = themeFileOf(p);
      assert.deepEqual(p.calls, [], 'making it writes nothing');
      file.report(word === 'light' ? LIGHT : DARK);
      assert.deepEqual(p.calls, []);
      file.report(word === 'light' ? DARK : LIGHT);
      assert.equal(p.calls.length, 2);
      assert.equal(readFileSync(p.path, 'utf8'), word === 'light' ? 'dark\n' : 'light\n');
    });
  }

  for (const text of ['dark', 'light \n', 'Dark\n', 'dark\nlight\n', '']) {
    test(`a file that holds ${JSON.stringify(text)} has no word: the first report writes`, (t) => {
      const p = place(t);
      writeFileSync(p.path, text);
      themeFileOf(p).report(DARK);
      assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');
    });
  }

  test('a file that cannot be read has no word, and making it does not throw', (t) => {
    const p = place(t);
    mkdirSync(p.path); // a folder where the file would be: reading it fails (EISDIR)
    const file = themeFileOf(p);
    file.report(DARK); // the rename over a folder fails too
    assert.equal(p.lines.length, 1);
    assert.deepEqual(readdirSync(p.dir), ['theme'], 'the temporary is removed');
  });

  for (const at of ['temp', 'rename'] as const) {
    test(`a write that fails (${at === 'temp' ? 'the temporary' : 'the rename'}) throws nothing, leaves the file, logs one line for the run of failures, and the next new word tries again`, (t) => {
      const p = place(t);
      const file = themeFileOf(p);
      file.report(LIGHT);
      p.fail.at = at;

      file.report(DARK);
      file.report(LIGHT); // the word written last: nothing to try
      file.report(DARK);
      file.report({ fg: '#ffffff', bg: '#1d1929' });

      assert.equal(readFileSync(p.path, 'utf8'), 'light\n');
      assert.deepEqual(readdirSync(p.dir), ['theme'], 'no temporary is left');
      assert.deepEqual(p.lines, [`theme: ${p.path} was not written (Error (EROFS))`]);
      const tries = p.calls.filter((call) => call.kind === 'createTempBeside').length;
      assert.equal(tries, 1 + 3, 'each report of a new word tried');

      p.fail.at = null;
      file.report(DARK);
      assert.equal(readFileSync(p.path, 'utf8'), 'dark\n');

      p.fail.at = at;
      file.report(LIGHT);
      assert.equal(p.lines.length, 2, 'a failure after a write that worked is logged again');
    });
  }

  test('a read-only folder: nothing thrown, one line, the next word after it is writable is written', (t) => {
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
