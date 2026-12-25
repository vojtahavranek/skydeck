// Panels on disk (design 9.1): what is a panel, every problem of one in its words, and how little a
// look reads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  MAX_MANIFEST_BYTES,
  MAX_PAGE_BYTES,
  readPage,
  readPanel,
  readPanels,
} from '../../src/panels/folder.ts';
import type { Panel } from '../../src/panels/folder.ts';
import type { Files } from '../../src/platform/types.ts';
import { testPlatform } from '../helpers/platform.ts';

interface World {
  files: Files;
  uid: number;
  dir: string;
  root: string;
  /** Makes a panel's folder; null leaves a file out. */
  put(name: string, json?: unknown, html?: string | Uint8Array | null): string;
  look(last?: readonly Panel[]): Panel[];
}

function world(t: TestContext): World {
  const { platform, places, sandbox } = testPlatform(t);
  const { files, uid } = platform;
  const dir = places.panelsDir;
  mkdirSync(dir, { recursive: true });
  return {
    files,
    uid,
    dir,
    root: sandbox.root,
    put(name, json = { title: 'T' }, html = '<p>x</p>') {
      const path = join(dir, name);
      mkdirSync(path);
      if (json !== null) {
        const text = json instanceof Uint8Array || typeof json === 'string';
        writeFileSync(join(path, 'panel.json'), text ? json : JSON.stringify(json));
      }
      if (html !== null) writeFileSync(join(path, 'panel.html'), html);
      return path;
    },
    look: (last) => readPanels(files, dir, uid, last),
  };
}

/** What a look says, without what it keeps for the next one. */
const shown = (panels: readonly Panel[]): object[] =>
  panels.map(({ name, title, program, problem }) => ({ name, title, program, problem }));

test('no panels folder is no panel; a file or a hidden folder in it is none either', (t) => {
  const w = world(t);
  writeFileSync(join(w.dir, 'readme'), 'x');
  w.put('.previous');
  symlinkSync('nowhere', join(w.dir, 'dangling'));
  symlinkSync('loop', join(w.dir, 'loop'));

  assert.deepEqual(w.look(), []);
  rmSync(w.dir, { recursive: true });
  assert.deepEqual(w.look(), []);
});

test('the panels by name, with title, program and inode; keys of a later version are left alone', (t) => {
  const w = world(t);
  w.put('tests', { title: ' Tests ', program: ['node', 'data.mjs', '--n=1'], width: 3 });
  const page = w.put('a-page', { title: 'Page' });

  const panels = w.look();

  assert.deepEqual(shown(panels), [
    { name: 'a-page', title: 'Page', program: null, problem: null },
    { name: 'tests', title: 'Tests', program: ['node', 'data.mjs', '--n=1'], problem: null },
  ]);
  assert.equal(panels[0]?.ino, statSync(page, { bigint: true }).ino);
});

test('a title comes sanitised, and is counted so', (t) => {
  const w = world(t);
  const title = `\u001b[31mred\u001b[0m\n\u202e${'✓'.repeat(56)}`;
  w.put('esc', { title });

  assert.equal(w.look()[0]?.title, `red ${'✓'.repeat(56)}`);
  assert.equal(w.look()[0]?.problem, null);
});

test('each problem of panel.json and panel.html is one sentence that names the file', (t) => {
  const w = world(t);
  const list = 'the "program" in panel.json must be a list of 1 to 32 words';
  const word =
    'each word of the "program" in panel.json must be a text of 1 to 1024 characters without NUL';
  const title = 'the "title" in panel.json must have 1 to 60 characters';
  const cases: [unknown, string | Uint8Array | null, string | null][] = [
    [null, 'x', 'panel.json is missing'],
    ['{', 'x', 'panel.json is not JSON'],
    ['[]', 'x', 'panel.json is not a JSON object'],
    ['null', 'x', 'panel.json is not a JSON object'],
    [Uint8Array.from([0x22, 0xff, 0x22]), 'x', 'panel.json is not UTF-8'],
    [' '.repeat(MAX_MANIFEST_BYTES + 1), 'x', 'panel.json is larger than 16 KB'],
    [`{"title":"T"}${' '.repeat(MAX_MANIFEST_BYTES - 13)}`, 'x', null],
    [{}, 'x', 'panel.json has no "title" that is a text'],
    [{ title: 7 }, 'x', 'panel.json has no "title" that is a text'],
    [{ title: ' \u001b[1m ' }, 'x', title],
    [{ title: 'x'.repeat(61) }, 'x', title],
    [{ title: 'x'.repeat(60) }, 'x', null],
    [{ title: 'T', program: 'node' }, 'x', list],
    [{ title: 'T', program: null }, 'x', list],
    [{ title: 'T', program: [] }, 'x', list],
    [{ title: 'T', program: Array(33).fill('a') }, 'x', list],
    [{ title: 'T', program: Array(32).fill('a') }, 'x', null],
    [{ title: 'T', program: ['a', 1] }, 'x', word],
    [{ title: 'T', program: ['a', ''] }, 'x', word],
    [{ title: 'T', program: ['a\0b'] }, 'x', word],
    [{ title: 'T', program: ['a'.repeat(1025)] }, 'x', word],
    [{ title: 'T', program: ['a'.repeat(1024)] }, 'x', null],
    [{ title: 'T' }, null, 'panel.html is missing'],
    [{ title: 'T' }, Buffer.alloc(MAX_PAGE_BYTES + 1, 'x'), 'panel.html is larger than 2 MB'],
    [{ title: 'T' }, Buffer.alloc(MAX_PAGE_BYTES, 'x'), null],
  ];
  for (const [n, [json, html, problem]] of cases.entries()) {
    const path = w.put(`p${n}`, json, html);

    const [panel] = w.look();

    assert.equal(panel?.problem, problem, `case ${n}: ${JSON.stringify(json)?.slice(0, 60)}`);
    if (problem !== null) assert.equal(panel?.program ?? null, null);
    rmSync(path, { recursive: true });
  }
});

test('a link or a FIFO in place of a file is a problem, and a FIFO is never opened', (t) => {
  const w = world(t);
  const html = w.put('html', { title: 'T' }, null);
  writeFileSync(join(w.root, 'secret'), 'x');
  symlinkSync(join(w.root, 'secret'), join(html, 'panel.html'));
  const json = w.put('json', null);
  symlinkSync(join(html, 'panel.json'), join(json, 'panel.json'));
  const fifo = w.put('pipe', null);
  execFileSync('mkfifo', [join(fifo, 'panel.json')]);

  assert.deepEqual(
    w.look().map(({ name, problem }) => [name, problem]),
    [
      ['html', 'panel.html is not a plain file'],
      ['json', 'panel.json is not a plain file'],
      ['pipe', 'panel.json is not a plain file'],
    ],
  );
  assert.deepEqual(readPage(w.files, w.dir, 'html'), { problem: 'panel.html is not a plain file' });
});

test("a folder's name", (t) => {
  const w = world(t);
  const long = 'a'.repeat(41);
  for (const name of ['-a', 'A', 'a b', 'a_b', 'a.b', long, 'ok-1', '1', 'a'.repeat(40)]) {
    w.put(name);
  }

  const problem =
    "the folder's name may hold small letters, digits and - only, at most 40, and not start with -";
  assert.deepEqual(Object.fromEntries(w.look().map((panel) => [panel.name, panel.problem])), {
    '-a': problem,
    A: problem,
    'a b': problem,
    a_b: problem,
    'a.b': problem,
    [long]: problem,
    'ok-1': null,
    1: null,
    ['a'.repeat(40)]: null,
  });
});

test('a folder may be a link, and has the inode of what it leads to', (t) => {
  const w = world(t);
  const real = w.put('.real', { title: 'Linked' });
  renameSync(real, join(w.root, 'elsewhere'));
  symlinkSync(join(w.root, 'elsewhere'), join(w.dir, 'link'));

  const [panel] = w.look();

  assert.deepEqual([panel?.title, panel?.problem], ['Linked', null]);
  assert.equal(panel?.ino, statSync(join(w.root, 'elsewhere'), { bigint: true }).ino);
  assert.deepEqual(readPage(w.files, w.dir, 'link'), { html: '<p>x</p>' });
});

test('a folder, or the panels folder, that others can write to or own is a problem', (t) => {
  const w = world(t);
  const path = w.put('p');
  chmodSync(path, 0o777);
  assert.equal(w.look()[0]?.problem, 'the folder can be written by every user');
  chmodSync(path, 0o775);
  assert.equal(w.look()[0]?.problem, null);

  chmodSync(w.dir, 0o777);
  assert.equal(w.look()[0]?.problem, 'the panels folder can be written by every user');
  chmodSync(w.dir, 0o755);

  const owned = (path: string): Files => ({
    ...w.files,
    stat: (asked) => {
      const info = w.files.stat(asked);
      return info !== null && asked === path ? { ...info, uid: w.uid + 1 } : info;
    },
  });
  assert.equal(
    readPanels(owned(path), w.dir, w.uid)[0]?.problem,
    'the folder belongs to another user',
  );
  assert.equal(
    readPanels(owned(w.dir), w.dir, w.uid)[0]?.problem,
    'the panels folder belongs to another user',
  );
});

test('a folder that cannot be read is a problem of its own; the others are listed', (t) => {
  const w = world(t);
  w.put('bad');
  w.put('good');
  const files: Files = {
    ...w.files,
    lstat: (path) => {
      if (path.includes('/bad/')) throw Object.assign(new Error('no'), { code: 'EACCES' });
      return w.files.lstat(path);
    },
  };

  assert.deepEqual(
    readPanels(files, w.dir, w.uid).map(({ problem }) => problem),
    ['the folder cannot be read (EACCES)', null],
  );
});

test('at most 50 panels, the first by name', (t) => {
  const w = world(t);
  for (let n = 0; n < 52; n++) w.put(`p${String(n).padStart(2, '0')}`);
  writeFileSync(join(w.dir, 'a-file'), 'not counted');

  const names = w.look().map(({ name }) => name);

  assert.equal(names.length, 50);
  assert.equal(names.at(-1), 'p49');
});

test('the second look reads panel.json only when its time, size or inode changed; none reads a page', (t) => {
  const w = world(t);
  const path = w.put('p', { title: 'One' });
  w.put('broken', '{');
  const json = join(path, 'panel.json');
  utimesSync(json, 1_000_000, 1_000_000);
  const read: string[] = [];
  const files: Files = {
    ...w.files,
    readBytes: (path, start, end) => {
      read.push(path.slice(w.dir.length + 1));
      return w.files.readBytes(path, start, end);
    },
    readText: (path) => assert.fail(path),
  };
  let panels: Panel[] = [];
  const look = (): string[] => {
    read.length = 0;
    panels = readPanels(files, w.dir, w.uid, panels);
    return [...read];
  };

  assert.deepEqual(look(), ['broken/panel.json', 'p/panel.json']);
  const first = shown(panels);
  assert.deepEqual(look(), []);
  assert.deepEqual(shown(panels), first);

  writeFileSync(json, '{"title":"Two"}'); // the same size, another time
  assert.deepEqual(look(), ['p/panel.json']);
  utimesSync(json, 2_000_000, 2_000_000);
  look();
  writeFileSync(json, '{"title":"Three"}'); // the same time, another size
  utimesSync(json, 2_000_000, 2_000_000);
  assert.deepEqual(look(), ['p/panel.json']);
  writeFileSync(`${json}.new`, '{"title":"Seven"}'); // the same time and size, another file
  utimesSync(`${json}.new`, 2_000_000, 2_000_000);
  renameSync(`${json}.new`, json);
  assert.deepEqual(look(), ['p/panel.json']);
  assert.equal(panels.find(({ name }) => name === 'p')?.title, 'Seven');

  rmSync(join(path, 'panel.html'));
  assert.deepEqual(look(), []);
  assert.equal(panels.find(({ name }) => name === 'p')?.problem, 'panel.html is missing');
});

test('one folder can be looked at under another name, as one that is being added', (t) => {
  const w = world(t);
  const path = w.put('.adding-0123456789ab', { title: 'New', program: ['x'] });

  const panel = readPanel(w.files, path, 'new', w.uid);

  assert.deepEqual([panel?.name, panel?.title, panel?.problem], ['new', 'New', null]);
  assert.equal(readPanel(w.files, join(path, 'panel.json'), 'new', w.uid), null);
});

test('the page is read when asked for; one that is not UTF-8, too large or gone is said so', (t) => {
  const w = world(t);
  const path = w.put('p', { title: 'T' }, '<p>ž</p>');
  const page = join(path, 'panel.html');

  assert.deepEqual(readPage(w.files, w.dir, 'p'), { html: '<p>ž</p>' });
  writeFileSync(page, Uint8Array.from([0x3c, 0xff]));
  assert.equal(w.look()[0]?.problem, null, 'a look does not read it');
  assert.deepEqual(readPage(w.files, w.dir, 'p'), { problem: 'panel.html is not UTF-8' });
  writeFileSync(page, Buffer.alloc(MAX_PAGE_BYTES + 1, 'x'));
  assert.deepEqual(readPage(w.files, w.dir, 'p'), { problem: 'panel.html is larger than 2 MB' });
  rmSync(page);
  assert.deepEqual(readPage(w.files, w.dir, 'p'), { problem: 'panel.html is missing' });
  const files: Files = {
    ...w.files,
    lstat: () => {
      throw Object.assign(new Error('no'), { code: 'EACCES' });
    },
  };
  assert.deepEqual(readPage(files, w.dir, 'p'), { problem: 'panel.html cannot be read (EACCES)' });
});
