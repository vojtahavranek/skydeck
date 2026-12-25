// Which panels are on and where they came from (S2 10.2), over a real store and real folders.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { readPanels } from '../../src/panels/folder.ts';
import type { Panel } from '../../src/panels/folder.ts';
import {
  forget,
  originOf,
  originText,
  readRecord,
  revOf,
  setOrigin,
  stateOf,
  turnOff,
  turnOn,
} from '../../src/panels/record.ts';
import type { Origin } from '../../src/panels/record.ts';
import { openStore } from '../../src/store/store.ts';
import type { Store } from '../../src/store/store.ts';
import { T0, testPlatform } from '../helpers/platform.ts';

const COMMIT = '1a2b3c4'.padEnd(40, '0');

interface World {
  store: Store;
  dir: string;
  /** Writes the panel's files (again) and looks at it. */
  put(name: string, json: object, html?: string): Panel;
  look(name: string): Panel;
  state(name: string): string;
}

function world(t: TestContext): World {
  const { platform, places } = testPlatform(t);
  mkdirSync(places.dataDir, { recursive: true });
  const store = openStore(places.dbPath);
  t.after(() => store.close());
  const dir = places.panelsDir;
  const look = (name: string): Panel => {
    const panel = readPanels(platform.files, dir, platform.uid).find((one) => one.name === name);
    assert.ok(panel !== undefined, name);
    return panel;
  };
  return {
    store,
    dir,
    look,
    put(name, json, html = '<p>x</p>') {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'panel.json'), JSON.stringify(json));
      writeFileSync(join(dir, name, 'panel.html'), html);
      return look(name);
    },
    state: (name) => stateOf(look(name), readRecord(store).get(name)),
  };
}

const from = (panel: Panel, more: Partial<Origin> = {}): Origin => ({
  repo: 'owner/repo',
  commit: COMMIT,
  atNs: T0,
  ino: panel.ino,
  ...more,
});

test('new, then on, off and on again; the others keep theirs', (t) => {
  const w = world(t);
  const panel = w.put('tests', { title: 'T', program: ['node', 'a'] });
  const other = w.put('other', { title: 'O' });
  assert.equal(w.state('tests'), 'new');
  assert.equal(turnOff(w.store, 'tests'), false);
  assert.equal(w.store.getKv('panels'), null, 'nothing was written');

  assert.equal(turnOn(w.store, panel, revOf(panel, null)), true);
  assert.equal(turnOn(w.store, other, revOf(other, null)), true);
  assert.equal(w.state('tests'), 'on');
  assert.equal(turnOff(w.store, 'tests'), true);
  assert.equal(turnOff(w.store, 'tests'), false);

  assert.equal(w.state('tests'), 'off');
  assert.equal(w.state('other'), 'on');
  assert.equal(turnOn(w.store, panel, revOf(panel, null)), true);
  assert.equal(w.state('tests'), 'on');
});

test('a rev is of the program, the repository, the commit and the folder; not of the title or the page', (t) => {
  const w = world(t);
  const panel = w.put('p', { title: 'T', program: ['node', 'a'] });
  const origin = from(panel);
  const rev = revOf(panel, origin);

  const words = JSON.stringify([['node', 'a'], 'owner/repo', COMMIT, String(panel.ino)]);
  assert.equal(rev, createHash('sha256').update(words).digest('hex').slice(0, 16));
  assert.equal(revOf(w.put('p', { title: 'Other', program: ['node', 'a'] }, 'other'), origin), rev);
  const others = [
    revOf({ ...panel, program: ['node a'] }, origin),
    revOf({ ...panel, program: ['node', 'b'] }, origin),
    revOf({ ...panel, program: null }, origin),
    revOf(panel, from(panel, { repo: 'owner/other' })),
    revOf(panel, from(panel, { commit: COMMIT.replace('1', '2') })),
    revOf(panel, null),
    revOf({ ...panel, ino: panel.ino + 1n }, { ...origin, ino: panel.ino + 1n }),
  ];
  assert.equal(new Set([rev, ...others]).size, others.length + 1);
});

test('of a folder of a repository: its name and its tree are in the rev, the text and the record', (t) => {
  const w = world(t);
  const panel = w.put('p', { title: 'T' });
  const tree = 'b'.repeat(40);
  const origin = from(panel, { folder: { name: 'tests', tree } });
  const revs = [
    revOf(panel, from(panel)),
    revOf(panel, origin),
    revOf(panel, from(panel, { folder: { name: 'other', tree } })),
    revOf(panel, from(panel, { folder: { name: 'tests', tree: 'c'.repeat(40) } })),
  ];
  assert.equal(new Set(revs).size, revs.length);
  assert.equal(originText(origin), 'owner/repo/tests at 1a2b3c4');
  assert.equal(originText(from(panel)), 'owner/repo at 1a2b3c4');

  setOrigin(w.store, 'p', origin);
  assert.equal(turnOn(w.store, panel, revOf(panel, origin)), true);
  assert.deepEqual(readRecord(w.store).get('p'), { on: revOf(panel, origin), from: origin });
  assert.equal(w.state('p'), 'on');
});

test('another program turns a panel off by itself, a changed page does not', (t) => {
  const w = world(t);
  const panel = w.put('p', { title: 'T', program: ['node', 'a'] });
  turnOn(w.store, panel, revOf(panel, null));

  w.put('p', { title: 'T2', program: ['node', 'a'] }, 'another page');
  assert.equal(w.state('p'), 'on');
  w.put('p', { title: 'T2', program: ['node', 'b'] });
  assert.equal(w.state('p'), 'changed');
  w.put('p', { title: 'T2', program: ['node', 'a'] });
  assert.equal(w.state('p'), 'on');
});

test('a panel is turned on only as what it is now, and never with a problem', (t) => {
  const w = world(t);
  const shown = w.put('p', { title: 'T', program: ['node', 'a'] });
  const now = w.put('p', { title: 'T', program: ['rm', '-r'] });
  assert.equal(turnOn(w.store, now, revOf(shown, null)), false);

  setOrigin(w.store, 'p', from(now));
  assert.equal(turnOn(w.store, now, revOf(now, null)), false, 'shown without where it is from');
  assert.equal(turnOn(w.store, { ...now, problem: 'x' }, revOf(now, from(now))), false);
  assert.equal(w.state('p'), 'off');
  assert.equal(turnOn(w.store, now, revOf(now, from(now))), true);
  assert.equal(w.state('p'), 'on');
});

test('an origin is kept with the panel, turned off, and counts for its own folder only', (t) => {
  const w = world(t);
  const panel = w.put('p', { title: 'T' });
  turnOn(w.store, panel, revOf(panel, null));

  setOrigin(w.store, 'p', from(panel));

  assert.equal(w.state('p'), 'off');
  const entry = readRecord(w.store).get('p');
  assert.deepEqual(entry, { on: null, from: from(panel) });
  assert.deepEqual(originOf(panel, entry), from(panel));
  turnOn(w.store, panel, revOf(panel, from(panel)));
  turnOff(w.store, 'p');
  assert.deepEqual(readRecord(w.store).get('p'), { on: null, from: from(panel) });
  turnOn(w.store, panel, revOf(panel, from(panel)));

  // The same name and words in another folder: the first one stands beside it, with its inode.
  renameSync(join(w.dir, 'p'), join(w.dir, '.previous'));
  const again = w.put('p', { title: 'T' });
  assert.equal(originOf(again, readRecord(w.store).get('p')), null);
  assert.equal(w.state('p'), 'changed');
  assert.equal(revOf(again, from(panel)), revOf(again, null));
  assert.equal(turnOn(w.store, again, revOf(again, null)), true);
  assert.equal(readRecord(w.store).get('p')?.from, null, 'the old origin is gone');
});

test('forget drops the folders that are gone; the last one takes the entry away', (t) => {
  const w = world(t);
  for (const name of ['a', 'b']) {
    const panel = w.put(name, { title: name });
    turnOn(w.store, panel, revOf(panel, null));
  }

  forget(w.store, ['a', 'never']);
  assert.deepEqual([...readRecord(w.store).keys()], ['b']);
  forget(w.store, ['b']);
  assert.equal(w.store.getKv('panels'), null);
});

test('each write is one transaction', (t) => {
  const w = world(t);
  const panel = w.put('p', { title: 'T' });
  const spy = t.mock.method(w.store, 'transaction');

  turnOn(w.store, panel, revOf(panel, null));
  turnOff(w.store, 'p');
  setOrigin(w.store, 'p', from(panel));
  forget(w.store, ['p']);

  assert.equal(spy.mock.callCount(), 4);
});

test('a damaged record: what is malformed is no entry, the rest is read', (t) => {
  const w = world(t);
  for (const text of ['', '{', '[]', 'null', '7']) {
    w.store.setKv('panels', text);
    assert.equal(readRecord(w.store).size, 0, text);
  }
  const rev = '0123456789abcdef';
  const origin = { repo: 'o/r', commit: COMMIT, atNs: '1', ino: '2' };
  w.store.setKv(
    'panels',
    JSON.stringify({
      good: { on: rev, from: origin },
      off: { on: null, from: null },
      'Bad Name': { on: rev, from: null },
      'no-from': { on: rev },
      'on-true': { on: true, from: null },
      'on-short': { on: 'abc', from: null },
      'no-entry': 7,
      repo: { on: rev, from: { ...origin, repo: 'https://x/o/r' } },
      commit: { on: rev, from: { ...origin, commit: 'main' } },
      time: { on: rev, from: { ...origin, atNs: 1 } },
      ino: { on: rev, from: { ...origin, ino: '-2' } },
      folder: { on: rev, from: { ...origin, folder: 'tests' } },
      'folder-name': { on: rev, from: { ...origin, folder: { name: '../x', tree: COMMIT } } },
      'folder-tree': { on: rev, from: { ...origin, folder: { name: 'x', tree: 'HEAD' } } },
    }),
  );

  const record = readRecord(w.store);

  assert.deepEqual(
    [...record],
    [
      ['good', { on: rev, from: { repo: 'o/r', commit: COMMIT, atNs: 1n, ino: 2n } }],
      ['off', { on: null, from: null }],
    ],
  );
});
